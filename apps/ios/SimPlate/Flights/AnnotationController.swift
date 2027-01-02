import Foundation
import SimPlateCore

/// Private PDFs carry no catalog edition. Notes are pinned to the file's SHA-256 and this label, the same label
/// the web workspace uses, so both clients name the same document revision.
let privateEdition = "private"

/// The annotation state of one flight on this device. Every change is a shared-domain step (an operation, undo,
/// redo, a set name or a visibility switch). It is applied in memory, then appended to the flight's log, so a
/// restart replays to the same state. A failed write goes to `onStorageError` and the mark stays on screen.
@MainActor
final class AnnotationController: ObservableObject {
    static let defaultSetID = "set_default"

    @Published private(set) var state: AnnotationState
    @Published private(set) var activeSetID: String

    let flightID: String
    let deviceID: String
    private let store: FlightStore
    private let now: () -> Date
    private let onStorageError: () -> Void
    private var writeChain: Task<Void, Never> = Task {}

    init(
        flightID: String,
        deviceID: String,
        steps: [AnnotationStep],
        store: FlightStore,
        now: @escaping () -> Date = Date.init,
        onStorageError: @escaping () -> Void = {}
    ) {
        self.flightID = flightID
        self.deviceID = deviceID
        self.store = store
        self.now = now
        self.onStorageError = onStorageError
        let replayed = AnnotationLog.replay(steps, deviceId: deviceID)
        state = replayed
        let known = replayed.sets.map(\.id)
        activeSetID =
            known.contains(Self.defaultSetID) || known.isEmpty ? Self.defaultSetID : known.first ?? Self.defaultSetID
    }

    // MARK: Scopes and counts

    func scope(assetSHA256: String, page: Int) -> AnnotationScope {
        AnnotationScope(flightId: flightID, assetSha256: assetSHA256, edition: privateEdition, page: page)
    }

    /// Live annotations on any page of this file, shown or not.
    func count(assetSHA256: String) -> Int {
        state.scopeSummaries().filter { exactlyEqual($0.scope.assetSha256, assetSHA256) }.reduce(0) { $0 + $1.count }
    }

    /// Live annotations on this page, shown or not.
    func count(in scope: AnnotationScope) -> Int {
        state.elements(in: scope).count
    }

    func visibleRecords(in scope: AnnotationScope) -> [AnnotationElementRecord] {
        state.visibleElements(in: scope)
    }

    func canUndo(in scope: AnnotationScope) -> Bool { state.canUndo(in: scope) }
    func canRedo(in scope: AnnotationScope) -> Bool { state.canRedo(in: scope) }

    // MARK: Changes

    /// Adds an element to the active set and shows the set and the annotations if they were hidden. Returns false
    /// when the element is not valid.
    @discardableResult
    func add(_ element: AnnotationElement, to scope: AnnotationScope) -> Bool {
        guard AnnotationValidation.validate(element) == nil else { return false }
        if !state.sets.contains(where: { exactlyEqual($0.id, activeSetID) }) {
            run(.setName(setId: activeSetID, name: nil))
        }
        if !state.annotationsVisible { run(.annotationsVisibility(true)) }
        if state.sets.first(where: { exactlyEqual($0.id, activeSetID) })?.visible == false {
            run(.setVisibility(setId: activeSetID, visible: true))
        }
        let op = makeOp(scope, .add, setID: activeSetID, element: element)
        return run(.op(op)) == .applied
    }

    func remove(_ record: AnnotationElementRecord) {
        run(.op(makeOp(record.scope, .remove, setID: record.setId, targetID: record.id)))
    }

    func undo(in scope: AnnotationScope) {
        run(.undo(AnnotationHistoryCommand(scope: scope, opId: newID("op"), clientOpId: newID("cl"), at: timestamp())))
    }

    func redo(in scope: AnnotationScope) {
        run(.redo(AnnotationHistoryCommand(scope: scope, opId: newID("op"), clientOpId: newID("cl"), at: timestamp())))
    }

    func setVisible(_ setID: String, _ visible: Bool) {
        run(.setVisibility(setId: setID, visible: visible))
    }

    func setAllVisible(_ visible: Bool) {
        run(.annotationsVisibility(visible))
    }

    func rename(_ setID: String, to name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        run(.setName(setId: setID, name: trimmed.isEmpty ? nil : String(trimmed.prefix(40))))
    }

    func setActive(_ setID: String) {
        activeSetID = setID
    }

    /// Creates a set, makes it the one new marks go to, and returns its id.
    @discardableResult
    func newSet(named name: String) -> String {
        let id = newID("set")
        run(.setName(setId: id, name: name))
        activeSetID = id
        return id
    }

    // MARK: Internals

    @discardableResult
    private func run(_ step: AnnotationStep) -> AnnotationOutcome {
        let result = state.apply(step)
        // Steps that change nothing (a duplicate, a missing target) are not kept in the log.
        guard result.outcome == .applied || result.outcome == .tombstonedEarly else { return result.outcome }
        let previous = writeChain
        let flightID = flightID
        let store = store
        let failed = onStorageError
        writeChain = Task {
            await previous.value
            do {
                try await store.appendAnnotationStep(step, flightId: flightID)
            } catch {
                await MainActor.run { failed() }
            }
        }
        return result.outcome
    }

    /// Waits for the writes started so far. Tests use it to read the log back.
    func flush() async {
        await writeChain.value
    }

    private func makeOp(
        _ scope: AnnotationScope,
        _ kind: AnnotationOpKind,
        setID: String,
        targetID: String? = nil,
        element: AnnotationElement? = nil
    ) -> AnnotationOp {
        AnnotationOp(
            scope: scope, deviceId: deviceID, setId: setID, opId: newID("op"), clientOpId: newID("cl"),
            at: timestamp(), op: kind, targetId: targetID, element: element)
    }

    private func newID(_ prefix: String) -> String {
        "\(prefix)_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(20))"
    }

    private func timestamp() -> String {
        FlightClock.timestamp(now())
    }
}

enum FlightClock {
    /// RFC 3339 with milliseconds and a `Z` offset, as the contracts write times.
    static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}
