import Foundation

// Swift port of the reducer in packages/domain-ts/src/annotation.ts (R10.1, R10.2, task 4.11).
// Given the same steps, every client must end in the same state. The shared golden sequences are
// in contracts/testdata/annotation.
//
// Rules:
// - An element id is the `opId` of the `add` that created it.
// - A retried op reuses `clientOpId`. Ops are deduplicated on `(deviceId, clientOpId)`.
// - `remove` is a terminal tombstone. A later `update` cannot revive the element. A `remove` that
//   arrives before its `add` is remembered, so the element is created already removed.
// - `update` replaces the whole element. Set, page, edition, rotation and crop stay as created.
// - Undo and redo act on the local device's own operations in one scope (flight, asset hash,
//   edition, page, frame). They emit ordinary operations, so other devices converge through the
//   normal log. Undoing an erase adds a new element with a new id, because tombstones are final.
// - Set names and visibility are local view state. The contract has no operation for them.
//
// No clock and no random ids: the caller supplies ids and timestamps for generated operations.

// MARK: - Records

public struct AnnotationElementRecord: Equatable, Sendable {
    /// The `opId` of the `add` that created the element.
    public var id: String
    public var setId: String
    public var scope: AnnotationScope
    public var rotation: Int
    public var crop: [Double]?
    public var element: AnnotationElement
    public var createdBy: String
    public var createdAt: String
    /// Number of applied `update` operations.
    public var updates: Int
    public var removed: Bool
    public var removedBy: String?
    public var removedAt: String?
}

public struct AnnotationSetRecord: Equatable, Sendable {
    public var id: String
    /// Local label. Not part of the wire contract.
    public var name: String?
    public var visible: Bool
}

public struct AnnotationHistoryEntry: Equatable, Sendable {
    public enum Kind: String, Sendable {
        case added
        case removed
        case updated
    }

    public var kind: Kind
    public var elementId: String
    public var setId: String
    public var rotation: Int
    public var crop: [Double]?
    /// Element before the action. Present for `removed` and `updated`.
    public var before: AnnotationElement?
    /// Element after the action. Present for `added` and `updated`.
    public var after: AnnotationElement?
}

public struct AnnotationScopeHistory: Equatable, Sendable {
    public var scope: AnnotationScope
    public var undo: [AnnotationHistoryEntry]
    public var redo: [AnnotationHistoryEntry]
}

public struct AnnotationScopeSummary: Equatable, Sendable {
    public var scope: AnnotationScope
    /// Live elements, regardless of visibility.
    public var count: Int
}

// MARK: - Steps and outcomes

/// Undo or redo the latest local action in `scope`. The ids and time name the operation it emits.
public struct AnnotationHistoryCommand: Equatable, Sendable {
    public var scope: AnnotationScope
    public var opId: String
    public var clientOpId: String
    public var at: String

    public init(scope: AnnotationScope, opId: String, clientOpId: String, at: String) {
        self.scope = scope
        self.opId = opId
        self.clientOpId = clientOpId
        self.at = at
    }
}

/// An entry of the local annotation log: a wire operation or a local command.
public enum AnnotationStep: Equatable, Sendable {
    case op(AnnotationOp)
    case undo(AnnotationHistoryCommand)
    case redo(AnnotationHistoryCommand)
    /// Show or hide one set. The set must exist.
    case setVisibility(setId: String, visible: Bool)
    /// Show or hide all annotations.
    case annotationsVisibility(Bool)
    /// Name a set, creating it when absent. `nil` clears the name.
    case setName(setId: String, name: String?)
}

public enum AnnotationOutcome: String, Sendable {
    case applied
    /// A remove arrived before its add and is remembered.
    case tombstonedEarly = "tombstoned_early"
    /// The same `(deviceId, clientOpId)` was applied before. Nothing changed.
    case duplicate
    /// A different op already used this `opId`.
    case opIdConflict = "op_id_conflict"
    case invalid
    case unknownTarget = "unknown_target"
    case scopeMismatch = "scope_mismatch"
    /// An update arrived for a tombstoned element and was ignored.
    case targetRemoved = "target_removed"
    /// A remove arrived for an element already tombstoned.
    case alreadyRemoved = "already_removed"
    case nothingToUndo = "nothing_to_undo"
    case nothingToRedo = "nothing_to_redo"
    case unknownSet = "unknown_set"
}

public struct AnnotationStepResult: Equatable, Sendable {
    public var outcome: AnnotationOutcome
    /// The operation an undo or redo produced. Send it to other devices like any other op.
    public var emitted: AnnotationOp?
}

// MARK: - State

/// Document state folded from the annotation log, plus the local device's view state and history.
public struct AnnotationState: Sendable {
    private struct EarlyTombstone: Sendable {
        var scopeKey: ExactKey
        var by: String
        var at: String
    }

    private enum Direction {
        case undo
        case redo
    }

    /// Only this device's own operations feed the undo and redo stacks.
    public let localDeviceId: String
    /// Insertion order is draw order. Removed elements stay as tombstones.
    public private(set) var elements: [AnnotationElementRecord] = []
    /// Creation order.
    public private(set) var sets: [AnnotationSetRecord] = []
    /// Master visibility toggle for all annotations on this device.
    public private(set) var annotationsVisible = true

    private var elementIndex: [ExactKey: Int] = [:]
    private var setIndex: [ExactKey: Int] = [:]
    /// Removals received before their add: element id to the removal.
    private var earlyTombstones: [ExactKey: EarlyTombstone] = [:]
    private var appliedClientOps: Set<ExactKey> = []
    private var usedOpIds: Set<ExactKey> = []
    private var histories: [ExactKey: AnnotationScopeHistory] = [:]

    public init(localDeviceId: String) {
        self.localDeviceId = localDeviceId
    }

    // MARK: Applying steps

    /// Applies one step.
    @discardableResult
    public mutating func apply(_ step: AnnotationStep) -> AnnotationStepResult {
        switch step {
        case .op(let op):
            return AnnotationStepResult(outcome: applyOp(op, recordHistory: true))
        case .undo(let command):
            return applyHistoryStep(command, direction: .undo)
        case .redo(let command):
            return applyHistoryStep(command, direction: .redo)
        case .setVisibility(let setId, let visible):
            guard let index = setIndex[ExactKey(setId)] else { return AnnotationStepResult(outcome: .unknownSet) }
            sets[index].visible = visible
            return AnnotationStepResult(outcome: .applied)
        case .annotationsVisibility(let visible):
            annotationsVisible = visible
            return AnnotationStepResult(outcome: .applied)
        case .setName(let setId, let name):
            ensureSet(setId)
            if let index = setIndex[ExactKey(setId)] { sets[index].name = name }
            return AnnotationStepResult(outcome: .applied)
        }
    }

    /// Applies steps in order and returns every step's result.
    @discardableResult
    public mutating func apply(_ steps: [AnnotationStep]) -> [AnnotationStepResult] {
        steps.map { apply($0) }
    }

    /// Folds wire operations only, in log order. Local history is recorded for the local device's ops.
    public mutating func apply(operations: [AnnotationOp]) {
        for op in operations { apply(.op(op)) }
    }

    // MARK: Selectors

    /// Elements of one document scope in draw order. Tombstones are excluded unless asked for.
    public func elements(in scope: AnnotationScope, includeRemoved: Bool = false) -> [AnnotationElementRecord] {
        let key = scope.key
        return elements.filter { $0.scope.key == key && (includeRemoved || !$0.removed) }
    }

    /// Elements to draw: live, in a visible set, with the master toggle on.
    public func visibleElements(in scope: AnnotationScope) -> [AnnotationElementRecord] {
        guard annotationsVisible else { return [] }
        return elements(in: scope).filter { record in
            setIndex[ExactKey(record.setId)].map { sets[$0].visible } ?? true
        }
    }

    /// Scopes that hold live annotations, in first-seen order. Use it to show that notes exist for a plate.
    public func scopeSummaries() -> [AnnotationScopeSummary] {
        var summaries: [AnnotationScopeSummary] = []
        var positions: [ExactKey: Int] = [:]
        for record in elements where !record.removed {
            let key = record.scope.key
            if let position = positions[key] {
                summaries[position].count += 1
            } else {
                positions[key] = summaries.count
                summaries.append(AnnotationScopeSummary(scope: record.scope, count: 1))
            }
        }
        return summaries
    }

    /// The undo and redo stacks of a scope, oldest first.
    public func history(for scope: AnnotationScope) -> AnnotationScopeHistory {
        histories[scope.key] ?? AnnotationScopeHistory(scope: scope, undo: [], redo: [])
    }

    public func canUndo(in scope: AnnotationScope) -> Bool {
        !(histories[scope.key]?.undo.isEmpty ?? true)
    }

    public func canRedo(in scope: AnnotationScope) -> Bool {
        !(histories[scope.key]?.redo.isEmpty ?? true)
    }

    // MARK: Sets

    private mutating func ensureSet(_ setId: String) {
        let key = ExactKey(setId)
        if setIndex[key] == nil {
            setIndex[key] = sets.count
            sets.append(AnnotationSetRecord(id: setId, name: nil, visible: true))
        }
    }

    // MARK: History stacks

    private mutating func putHistory(
        _ scope: AnnotationScope,
        undo: [AnnotationHistoryEntry],
        redo: [AnnotationHistoryEntry]
    ) {
        let cap = AnnotationSchema.maxHistory
        histories[scope.key] = AnnotationScopeHistory(
            scope: scope,
            undo: Array(undo.suffix(cap)),
            redo: Array(redo.suffix(cap))
        )
    }

    /// A new local action: push it on the undo stack and discard the redo stack.
    private mutating func recordLocalAction(_ scope: AnnotationScope, _ entry: AnnotationHistoryEntry) {
        putHistory(scope, undo: history(for: scope).undo + [entry], redo: [])
    }

    // MARK: Operations

    private mutating func consume(_ op: AnnotationOp) {
        appliedClientOps.insert(ExactKey(parts: [op.deviceId, op.clientOpId]))
        usedOpIds.insert(ExactKey(op.opId))
    }

    private mutating func applyOp(_ op: AnnotationOp, recordHistory: Bool) -> AnnotationOutcome {
        if AnnotationValidation.validate(op) != nil { return .invalid }
        if appliedClientOps.contains(ExactKey(parts: [op.deviceId, op.clientOpId])) { return .duplicate }
        if usedOpIds.contains(ExactKey(op.opId)) { return .opIdConflict }

        let scope = op.scope
        let scopeKey = scope.key
        let local = recordHistory && exactlyEqual(op.deviceId, localDeviceId)

        switch op.op {
        case .add:
            guard let element = op.element else { return .invalid }
            return applyAdd(op, element: element, scope: scope, local: local)
        case .remove:
            guard let targetId = op.targetId else { return .invalid }
            guard let index = elementIndex[ExactKey(targetId)] else {
                earlyTombstones[ExactKey(targetId)] = EarlyTombstone(scopeKey: scopeKey, by: op.deviceId, at: op.at)
                consume(op)
                return .tombstonedEarly
            }
            let target = elements[index]
            if target.scope.key != scopeKey { return .scopeMismatch }
            consume(op)
            if target.removed { return .alreadyRemoved }
            elements[index].removed = true
            elements[index].removedBy = op.deviceId
            elements[index].removedAt = op.at
            if local {
                recordLocalAction(
                    scope,
                    AnnotationHistoryEntry(
                        kind: .removed,
                        elementId: target.id,
                        setId: target.setId,
                        rotation: target.rotation,
                        crop: target.crop,
                        before: target.element
                    )
                )
            }
            return .applied
        case .update:
            guard let targetId = op.targetId, let element = op.element else { return .invalid }
            guard let index = elementIndex[ExactKey(targetId)] else { return .unknownTarget }
            let target = elements[index]
            if target.scope.key != scopeKey { return .scopeMismatch }
            consume(op)
            if target.removed { return .targetRemoved }
            elements[index].element = element
            elements[index].updates += 1
            if local {
                recordLocalAction(
                    scope,
                    AnnotationHistoryEntry(
                        kind: .updated,
                        elementId: target.id,
                        setId: target.setId,
                        rotation: target.rotation,
                        crop: target.crop,
                        before: target.element,
                        after: element
                    )
                )
            }
            return .applied
        }
    }

    private mutating func applyAdd(
        _ op: AnnotationOp,
        element: AnnotationElement,
        scope: AnnotationScope,
        local: Bool
    ) -> AnnotationOutcome {
        let early = earlyTombstones[ExactKey(op.opId)]
        // A removal remembered for another scope does not apply, and is forgotten.
        let removedEarly = early.map { $0.scopeKey == scope.key } ?? false
        var record = AnnotationElementRecord(
            id: op.opId,
            setId: op.setId,
            scope: scope,
            rotation: op.rotation,
            crop: op.crop,
            element: element,
            createdBy: op.deviceId,
            createdAt: op.at,
            updates: 0,
            removed: removedEarly
        )
        if removedEarly, let early {
            record.removedBy = early.by
            record.removedAt = early.at
        }
        earlyTombstones[ExactKey(op.opId)] = nil
        ensureSet(op.setId)
        elementIndex[ExactKey(op.opId)] = elements.count
        elements.append(record)
        consume(op)
        if local && !removedEarly {
            recordLocalAction(
                scope,
                AnnotationHistoryEntry(
                    kind: .added,
                    elementId: op.opId,
                    setId: op.setId,
                    rotation: op.rotation,
                    crop: op.crop,
                    after: element
                )
            )
        }
        return .applied
    }

    // MARK: Undo and redo

    /// The operation that performs an entry in a direction, and the entry to push on the opposite stack.
    private func planHistoryOp(
        _ entry: AnnotationHistoryEntry,
        direction: Direction,
        command: AnnotationHistoryCommand
    ) -> (op: AnnotationOp, opposite: AnnotationHistoryEntry)? {
        let live = elementIndex[ExactKey(entry.elementId)].map { elements[$0] }
        let isLive = live.map { !$0.removed } ?? false

        func make(
            _ kind: AnnotationOpKind,
            targetId: String? = nil,
            element: AnnotationElement? = nil
        ) -> AnnotationOp {
            AnnotationOp(
                scope: command.scope,
                deviceId: localDeviceId,
                setId: entry.setId,
                opId: command.opId,
                clientOpId: command.clientOpId,
                at: command.at,
                op: kind,
                rotation: entry.rotation,
                crop: entry.crop,
                targetId: targetId,
                element: element
            )
        }

        // Undo of `added` removes the element. Redo of `added` adds it again under a new id.
        // Undo of `removed` adds it again under a new id. Redo of `removed` removes it.
        // Undo and redo of `updated` write `before` and `after`.
        if entry.kind == .updated {
            guard isLive, let element = direction == .undo ? entry.before : entry.after else { return nil }
            return (make(.update, targetId: entry.elementId, element: element), entry)
        }
        let adds = (direction == .undo) == (entry.kind == .removed)
        if adds {
            guard let element = entry.kind == .removed ? entry.before : entry.after else { return nil }
            var opposite = entry
            opposite.elementId = command.opId
            return (make(.add, element: element), opposite)
        }
        guard isLive else { return nil }
        return (make(.remove, targetId: entry.elementId), entry)
    }

    private mutating func applyHistoryStep(
        _ command: AnnotationHistoryCommand,
        direction: Direction
    ) -> AnnotationStepResult {
        let current = history(for: command.scope)
        let source = direction == .undo ? current.undo : current.redo
        let oppositeStack = direction == .undo ? current.redo : current.undo
        // Entries that no longer apply (the element was removed elsewhere) are discarded.
        for index in source.indices.reversed() {
            guard let plan = planHistoryOp(source[index], direction: direction, command: command) else { continue }
            let outcome = applyOp(plan.op, recordHistory: false)
            if outcome != .applied { return AnnotationStepResult(outcome: outcome) }
            let remaining = Array(source[..<index])
            let pushed = oppositeStack + [plan.opposite]
            if direction == .undo {
                putHistory(command.scope, undo: remaining, redo: pushed)
            } else {
                putHistory(command.scope, undo: pushed, redo: remaining)
            }
            return AnnotationStepResult(outcome: .applied, emitted: plan.op)
        }
        if !source.isEmpty {
            if direction == .undo {
                putHistory(command.scope, undo: [], redo: current.redo)
            } else {
                putHistory(command.scope, undo: current.undo, redo: [])
            }
        }
        return AnnotationStepResult(outcome: direction == .undo ? .nothingToUndo : .nothingToRedo)
    }
}
