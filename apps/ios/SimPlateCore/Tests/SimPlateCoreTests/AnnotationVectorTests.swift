import Foundation
import Testing

@testable import SimPlateCore

private struct ScopeFixture: Decodable {
    let flightId: String
    let assetSha256: String
    let edition: String
    let page: Int

    var value: AnnotationScope {
        AnnotationScope(flightId: flightId, assetSha256: assetSha256, edition: edition, page: page)
    }
}

private struct AnnotationFixture: Decodable {
    struct Vector: Decodable, CustomTestStringConvertible {
        let id: String
        let localDeviceId: String
        let steps: [JSONValue]
        let expected: JSONValue

        var testDescription: String { id }
    }

    let scopes: [String: ScopeFixture]
    let base: JSONValue
    let vectors: [Vector]

    static let shared = DomainVectors.load(
        AnnotationFixture.self,
        "testdata/annotation/annotation-vectors.synthetic.json"
    )

    /// Scope names in the order the vectors list them.
    var scopeNames: [String] { scopes.keys.sorted() }

    func scope(named name: String) throws -> AnnotationScope {
        guard let scope = scopes[name] else { throw VectorError.unknownScope(name) }
        return scope.value
    }

    func name(of scope: AnnotationScope) throws -> String {
        guard let name = scopeNames.first(where: { scopes[$0]?.value == scope }) else {
            throw VectorError.unknownScope(scope.edition)
        }
        return name
    }

    /// The wire operation of an `op` step: the step's fields laid over `base`.
    func operation(merging fields: [String: JSONValue]) throws -> AnnotationOp {
        guard case .object(var merged) = base else { throw VectorError.malformed("base") }
        for (key, value) in fields { merged[key] = value }
        let data = try JSONSerialization.data(withJSONObject: DomainVectors.foundationObject(.object(merged)))
        return try JSONDecoder().decode(AnnotationOp.self, from: data)
    }

    func step(_ raw: JSONValue) throws -> AnnotationStep {
        guard case .object(let fields) = raw, case .string(let type)? = fields["type"] else {
            throw VectorError.malformed("step")
        }
        switch type {
        case "op":
            guard case .object(let op)? = fields["op"] else { throw VectorError.malformed("op") }
            return .op(try operation(merging: op))
        case "undo", "redo":
            guard case .string(let scopeName)? = fields["scope"], case .string(let opId)? = fields["opId"],
                case .string(let clientOpId)? = fields["clientOpId"], case .string(let at)? = fields["at"]
            else { throw VectorError.malformed(type) }
            let command = AnnotationHistoryCommand(
                scope: try scope(named: scopeName),
                opId: opId,
                clientOpId: clientOpId,
                at: at
            )
            return type == "undo" ? .undo(command) : .redo(command)
        case "setVisibility":
            guard case .string(let setId)? = fields["setId"], case .bool(let visible)? = fields["visible"] else {
                throw VectorError.malformed(type)
            }
            return .setVisibility(setId: setId, visible: visible)
        case "annotationsVisibility":
            guard case .bool(let visible)? = fields["visible"] else { throw VectorError.malformed(type) }
            return .annotationsVisibility(visible)
        case "setName":
            guard case .string(let setId)? = fields["setId"] else { throw VectorError.malformed(type) }
            if case .string(let name)? = fields["name"] { return .setName(setId: setId, name: name) }
            return .setName(setId: setId, name: nil)
        default:
            throw VectorError.malformed(type)
        }
    }

    /// The state projection the vectors define under `expected.state`.
    func project(_ state: AnnotationState) throws -> JSONValue {
        func number(_ value: Int) -> JSONValue { .number(Double(value)) }
        let elements: [JSONValue] = try state.elements.map { record in
            var out: [String: JSONValue] = [
                "id": .string(record.id),
                "setId": .string(record.setId),
                "scope": .string(try name(of: record.scope)),
                "kind": .string(record.element.kind.rawValue),
                "points": .array((record.element.points ?? []).map { .array([.number($0.x), .number($0.y)]) }),
                "rotation": number(record.rotation),
                "removed": .bool(record.removed),
                "updates": number(record.updates),
            ]
            if let text = record.element.text { out["text"] = .string(text) }
            if let color = record.element.color { out["color"] = .string(color) }
            if let width = record.element.width { out["width"] = .number(width) }
            if let crop = record.crop { out["crop"] = .array(crop.map { .number($0) }) }
            return .object(out)
        }
        var visible: [String: JSONValue] = [:]
        var history: [String: JSONValue] = [:]
        for name in scopeNames {
            let scope = try scope(named: name)
            visible[name] = .array(state.visibleElements(in: scope).map { .string($0.id) })
            let entries = state.history(for: scope)
            history[name] = .object(["undo": number(entries.undo.count), "redo": number(entries.redo.count)])
        }
        let sets: [JSONValue] = state.sets.map { set in
            let name = set.name.map(JSONValue.string) ?? .null
            return .object(["id": .string(set.id), "name": name, "visible": .bool(set.visible)])
        }
        let summaries: [JSONValue] = try state.scopeSummaries().map { summary in
            .object(["scope": .string(try name(of: summary.scope)), "count": number(summary.count)])
        }
        return .object([
            "annotationsVisible": .bool(state.annotationsVisible),
            "sets": .array(sets),
            "elements": .array(elements),
            "visible": .object(visible),
            "history": .object(history),
            "scopeSummaries": .array(summaries),
        ])
    }

    /// `expected.outcomes` and `expected.emitted` of a run.
    func project(_ results: [AnnotationStepResult]) -> (outcomes: JSONValue, emitted: JSONValue) {
        (
            .array(results.map { .string($0.outcome.rawValue) }),
            .array(
                results.map { result in
                    guard let op = result.emitted else { return .null }
                    var out: [String: JSONValue] = ["op": .string(op.op.rawValue)]
                    if let targetId = op.targetId { out["targetId"] = .string(targetId) }
                    return .object(out)
                }
            )
        )
    }
}

private enum VectorError: Error {
    case malformed(String)
    case unknownScope(String)
}

@Suite("Annotation reducer (golden sequences, VC-ANN-1)")
struct AnnotationVectorTests {
    private static let fixture = AnnotationFixture.shared

    @Test("has the shared scopes and at least one vector per rule")
    func shape() {
        #expect(Self.fixture.scopeNames == ["A1", "A2", "B1"])
        #expect(Self.fixture.vectors.count >= 16)
    }

    @Test("reduces to the expected outcomes, emitted operations and state", arguments: AnnotationFixture.shared.vectors)
    fileprivate func reduces(_ vector: AnnotationFixture.Vector) throws {
        let fixture = Self.fixture
        let steps = try vector.steps.map(fixture.step)
        var state = AnnotationState(localDeviceId: vector.localDeviceId)
        let results = state.apply(steps)

        guard case .object(let expected) = vector.expected else { throw VectorError.malformed("expected") }
        let projected = fixture.project(results)
        #expect(projected.outcomes == expected["outcomes"])
        #expect(projected.emitted == expected["emitted"])
        #expect(try fixture.project(state) == expected["state"])

        // Emitted operations carry the step's ids and are valid wire documents.
        for (step, result) in zip(steps, results) {
            guard let emitted = result.emitted else { continue }
            let command: AnnotationHistoryCommand
            switch step {
            case .undo(let value), .redo(let value): command = value
            default:
                Issue.record("only undo and redo emit")
                continue
            }
            #expect(emitted.opId == command.opId)
            #expect(emitted.clientOpId == command.clientOpId)
            #expect(emitted.deviceId == vector.localDeviceId)
            #expect(try DomainVectors.validate(.annotation, emitted) == .valid)
        }
    }

    @Test("applying one step at a time gives the same state", arguments: AnnotationFixture.shared.vectors)
    fileprivate func stepwise(_ vector: AnnotationFixture.Vector) throws {
        let fixture = Self.fixture
        var state = AnnotationState(localDeviceId: vector.localDeviceId)
        for raw in vector.steps { state.apply(try fixture.step(raw)) }
        guard case .object(let expected) = vector.expected else { throw VectorError.malformed("expected") }
        #expect(try fixture.project(state) == expected["state"])
    }

    @Test("replaying the operations changes nothing", arguments: AnnotationFixture.shared.vectors)
    fileprivate func replay(_ vector: AnnotationFixture.Vector) throws {
        let fixture = Self.fixture
        let steps = try vector.steps.map(fixture.step)
        var state = AnnotationState(localDeviceId: vector.localDeviceId)
        state.apply(steps)
        let first = try fixture.project(state)
        state.apply(
            operations: steps.compactMap {
                if case .op(let op) = $0 { return op }
                return nil
            }
        )
        #expect(try fixture.project(state) == first)
    }

    @Test(
        "wire operations match the annotation schema unless the vector tests invalid input",
        arguments: AnnotationFixture.shared.vectors.filter { $0.id != "invalid-elements-are-rejected" }
    )
    fileprivate func wireOperationsAreValid(_ vector: AnnotationFixture.Vector) throws {
        for raw in vector.steps {
            guard case .op(let op) = try Self.fixture.step(raw) else { continue }
            #expect(try DomainVectors.validate(.annotation, op) == .valid, "\(op.opId)")
        }
    }
}

@Suite("Annotation reducer (unit)")
struct AnnotationReducerTests {
    private let scope = AnnotationScope(
        flightId: "flt_000001",
        assetSha256: String(repeating: "a", count: 64),
        edition: "2026-A",
        page: 1
    )
    private let device = "dev_000001"

    private func pen(_ x: Double) -> AnnotationElement {
        AnnotationElement(kind: .pen, points: [NormalizedPoint(x: x, y: 0.5)])
    }

    private func addOp(
        _ number: Int,
        device: String = "dev_000001",
        element: AnnotationElement? = nil,
        scope: AnnotationScope? = nil
    ) -> AnnotationOp {
        let label = String(format: "%06d", number)
        return AnnotationOp(
            scope: scope ?? self.scope,
            deviceId: device,
            setId: "set_000001",
            opId: "op_\(label)",
            clientOpId: "cop_\(label)",
            at: "2026-12-30T00:00:00Z",
            op: .add,
            element: element ?? pen(0.1)
        )
    }

    private func command(_ id: String) -> AnnotationHistoryCommand {
        AnnotationHistoryCommand(scope: scope, opId: "op_\(id)", clientOpId: "cop_\(id)", at: "2026-12-30T00:01:00Z")
    }

    private func undoStep(_ id: String) -> AnnotationStep {
        .undo(command(id))
    }

    private func redoStep(_ id: String) -> AnnotationStep {
        .redo(command(id))
    }

    @Test("a copy of the state is independent of the original")
    func valueSemantics() {
        let empty = AnnotationState(localDeviceId: device)
        var state = empty
        state.apply(.op(addOp(1)))
        #expect(empty.elements.isEmpty)
        #expect(state.elements.count == 1)
        var undone = state
        undone.apply(undoStep("000002"))
        #expect(state.history(for: scope).undo.count == 1)
        #expect(undone.history(for: scope).undo.isEmpty)
        #expect(state.elements(in: scope).count == 1)
        #expect(undone.elements(in: scope).isEmpty)
        #expect(undone.elements(in: scope, includeRemoved: true).count == 1)
    }

    @Test("caps undo history per scope and drops the oldest entries")
    func historyCap() {
        let total = AnnotationSchema.maxHistory + 20
        var state = AnnotationState(localDeviceId: device)
        state.apply(operations: (1...total).map { addOp($0, element: pen(Double($0 - 1) / Double(total))) })
        #expect(state.history(for: scope).undo.count == AnnotationSchema.maxHistory)
        #expect(state.canUndo(in: scope))
        #expect(!state.canRedo(in: scope))
        for index in 0..<AnnotationSchema.maxHistory {
            let id = String(format: "9%05d", index)
            #expect(state.apply(undoStep(id)).outcome == .applied)
        }
        #expect(state.apply(undoStep("999999")).outcome == .nothingToUndo)
        #expect(state.visibleElements(in: scope).count == 20)
    }

    @Test("reports nothing to redo and refuses a reused undo id")
    func reusedUndoId() {
        var state = AnnotationState(localDeviceId: device)
        state.apply(operations: [addOp(1), addOp(2)])
        #expect(state.apply(redoStep("000003")).outcome == .nothingToRedo)
        let reused = state.apply(
            .undo(
                AnnotationHistoryCommand(
                    scope: scope,
                    opId: "op_000001",
                    clientOpId: "cop_000009",
                    at: "2026-12-30T00:01:00Z"
                )
            )
        )
        #expect(reused.outcome == .opIdConflict)
        #expect(reused.emitted == nil)
        #expect(state.canUndo(in: scope), "a failed undo keeps the entry")
        state.apply(undoStep("000003"))
        #expect(state.canRedo(in: scope))
    }

    @Test("keeps ids that look like object keys, and compares ids by scalar values")
    func idsAreExact() {
        var state = AnnotationState(localDeviceId: device)
        var op = addOp(1)
        op.opId = "__proto__"
        op.clientOpId = "constructor"
        state.apply(operations: [op])
        #expect(state.elements.first?.id == "__proto__")

        // "é" composed and decomposed are different ids, as they are in the TypeScript reducer.
        var composed = addOp(2)
        composed.opId = "op_caf\u{00E9}"
        var decomposed = addOp(3)
        decomposed.opId = "op_cafe\u{0301}"
        state.apply(operations: [composed, decomposed])
        #expect(state.elements.count == 3)
        #expect(state.elements.map(\.id).filter { $0.hasPrefix("op_caf") }.count == 2)
    }

    @Test("rejects malformed operations without trapping")
    func malformed() {
        let good = addOp(1)
        var cases: [AnnotationOp] = []
        func variant(_ change: (inout AnnotationOp) -> Void) {
            var op = good
            change(&op)
            cases.append(op)
        }
        variant { $0.opId = "" }
        variant { $0.page = 0 }
        variant { $0.rotation = 45 }
        variant { $0.op = .remove }
        variant {
            $0.op = .update
            $0.targetId = "op_000009"
            $0.element = nil
        }
        variant { $0.crop = [0, 0, 1] }
        variant { $0.crop = [0, 0, 1, .nan] }
        variant { $0.element = nil }
        for op in cases {
            #expect(AnnotationValidation.validate(op) != nil, "\(op)")
            var state = AnnotationState(localDeviceId: device)
            #expect(state.apply(.op(op)).outcome == .invalid)
        }
        #expect(AnnotationValidation.validate(good) == nil)
    }

    @Test("validates elements by kind")
    func elements() {
        let point = NormalizedPoint(x: 0.5, y: 0.5)
        let ok: [AnnotationElement] = [
            AnnotationElement(kind: .pen, points: [point]),
            AnnotationElement(kind: .highlight, points: [point, point, point]),
            AnnotationElement(kind: .line, points: [point, point]),
            AnnotationElement(kind: .arrow, points: [point, point], color: "#AbCdEf", width: 0.5),
            AnnotationElement(kind: .circle, points: [point, point]),
            AnnotationElement(kind: .rect, points: [point, point]),
            AnnotationElement(kind: .label, points: [point], text: "A"),
            AnnotationElement(kind: .pin, points: [point], text: "Hold"),
            AnnotationElement(kind: .label, points: [point], text: String(repeating: "😀", count: 500)),
        ]
        for element in ok { #expect(AnnotationValidation.validate(element) == nil, "\(element)") }
        let bad: [AnnotationElement] = [
            AnnotationElement(kind: .pen),
            AnnotationElement(kind: .pen, points: []),
            AnnotationElement(kind: .pen, points: [NormalizedPoint(x: 0.5, y: -0.1)]),
            AnnotationElement(kind: .pen, points: [NormalizedPoint(x: .nan, y: 0.1)]),
            AnnotationElement(kind: .pen, points: [NormalizedPoint(x: 1.0000001, y: 0.1)]),
            AnnotationElement(kind: .line, points: [point]),
            AnnotationElement(kind: .rect, points: [point, point, point]),
            AnnotationElement(kind: .label, points: [point]),
            AnnotationElement(kind: .label, points: [point], text: "  "),
            AnnotationElement(kind: .label, points: [point], text: "\u{00A0}\u{FEFF}"),
            AnnotationElement(kind: .pen, points: [point], color: "#fff"),
            AnnotationElement(kind: .pen, points: [point], color: "#ggggggg"),
            AnnotationElement(kind: .pen, points: [point], color: "#12345g"),
            AnnotationElement(kind: .pen, points: [point], color: "#12345\u{0661}"),
            AnnotationElement(kind: .pen, points: [point], width: -1),
            AnnotationElement(kind: .pen, points: [point], width: 0),
            AnnotationElement(kind: .pen, points: [point], width: .infinity),
            AnnotationElement(kind: .pin, points: [point, point]),
            AnnotationElement(kind: .label, points: [point], text: String(repeating: "😀", count: 501)),
        ]
        for element in bad { #expect(AnnotationValidation.validate(element) != nil, "\(element)") }
    }

    @Test("offers one tool per element kind plus the eraser")
    func tools() {
        #expect(AnnotationTool.allCases.map(\.rawValue) == AnnotationElementKind.allCases.map(\.rawValue) + ["eraser"])
        #expect(AnnotationTool.eraser.elementKind == nil)
        #expect(AnnotationTool.rect.elementKind == .rect)
    }

    @Test("a remembered removal for another scope does not remove the element")
    func earlyTombstoneInOtherScope() {
        var state = AnnotationState(localDeviceId: device)
        var other = scope
        other.page = 2
        let remove = AnnotationOp(
            scope: other,
            deviceId: "dev_000002",
            setId: "set_000001",
            opId: "op_000002",
            clientOpId: "cop_000002",
            at: "2026-12-30T00:00:00Z",
            op: .remove,
            targetId: "op_000001"
        )
        #expect(state.apply(.op(remove)).outcome == .tombstonedEarly)
        #expect(state.apply(.op(addOp(1, device: "dev_000002"))).outcome == .applied)
        #expect(state.elements.first?.removed == false)
    }

    @Test("decodes and encodes the wire form")
    func wireRoundTrip() throws {
        let op = AnnotationOp(
            scope: scope,
            deviceId: device,
            setId: "set_000001",
            opId: "op_000001",
            clientOpId: "cop_000001",
            at: "2026-12-30T00:00:00Z",
            op: .add,
            rotation: 90,
            crop: [0, 0, 0.5, 0.5],
            element: AnnotationElement(
                kind: .line,
                points: [NormalizedPoint(x: 0.1, y: 0.2), NormalizedPoint(x: 0.3, y: 0.4)],
                width: 2
            )
        )
        let data = try JSONEncoder().encode(op)
        #expect(try JSONDecoder().decode(AnnotationOp.self, from: data) == op)
        #expect(try DomainVectors.validate(.annotation, op) == .valid)
        let text = String(decoding: data, as: UTF8.self)
        #expect(text.contains("[0.1,0.2]"))
        #expect(!text.contains("frame"))
    }
}
