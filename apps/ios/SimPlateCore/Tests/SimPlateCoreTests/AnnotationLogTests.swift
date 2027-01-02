import Foundation
import Testing

@testable import SimPlateCore

private let scope = AnnotationScope(
    flightId: "flt_test01", assetSha256: String(repeating: "a", count: 64), edition: "private", page: 1)

private func op(_ id: String, _ kind: AnnotationOpKind, target: String? = nil, element: AnnotationElement? = nil)
    -> AnnotationOp
{
    AnnotationOp(
        scope: scope, deviceId: "ios_device_one", setId: "set_default", opId: id, clientOpId: "cl_\(id)",
        at: "2027-01-01T00:00:00.000Z", op: kind, targetId: target, element: element)
}

private func pen(_ points: [(Double, Double)]) -> AnnotationElement {
    AnnotationElement(kind: .pen, points: points.map { NormalizedPoint(x: $0.0, y: $0.1) }, color: "#d62828", width: 2)
}

@Suite("Annotation log storage")
struct AnnotationLogTests {
    private var steps: [AnnotationStep] {
        [
            .setName(setId: "set_default", name: nil),
            .op(op("op_aaaaaa", .add, element: pen([(0.1, 0.1), (0.2, 0.3)]))),
            .op(
                op(
                    "op_bbbbbb", .add,
                    element: AnnotationElement(
                        kind: .label, points: [NormalizedPoint(x: 0.5, y: 0.5)], text: "Hold", color: "#1d4ed8"))),
            .op(op("op_cccccc", .remove, target: "op_aaaaaa")),
            .undo(
                AnnotationHistoryCommand(
                    scope: scope, opId: "op_dddddd", clientOpId: "cl_dddddd", at: "2027-01-01T00:01:00.000Z")),
            .redo(
                AnnotationHistoryCommand(
                    scope: scope, opId: "op_eeeeee", clientOpId: "cl_eeeeee", at: "2027-01-01T00:02:00.000Z")),
            .setVisibility(setId: "set_default", visible: false),
            .annotationsVisibility(false),
            .setName(setId: "set_two", name: "Approach notes"),
        ]
    }

    @Test("every step survives the storage form")
    func roundTrip() throws {
        let data = try JSONEncoder().encode(steps)
        #expect(try JSONDecoder().decode([AnnotationStep].self, from: data) == steps)
    }

    @Test("a replayed log gives the state the steps gave")
    func replayEqualsLive() throws {
        var live = AnnotationState(localDeviceId: "ios_device_one")
        live.apply(steps)
        let stored = try JSONDecoder().decode([AnnotationStep].self, from: JSONEncoder().encode(steps))
        let replayed = AnnotationLog.replay(stored, deviceId: "ios_device_one")
        #expect(replayed.elements == live.elements)
        #expect(replayed.sets == live.sets)
        #expect(replayed.annotationsVisible == live.annotationsVisible)
        #expect(replayed.history(for: scope) == live.history(for: scope))
    }

    @Test("writes the shape the web log uses")
    func webShape() throws {
        let undo = AnnotationStep.undo(
            AnnotationHistoryCommand(
                scope: scope, opId: "op_dddddd", clientOpId: "cl_dddddd", at: "2027-01-01T00:01:00.000Z"))
        let object = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(undo)) as? [String: Any])
        #expect(object["type"] as? String == "undo")
        let written = try #require(object["scope"] as? [String: Any])
        #expect(written["page"] as? Int == 1)
        #expect(written["frame"] is NSNull)

        let fromWeb = """
            {"type":"setName","setId":"set_default","name":null}
            """
        #expect(
            try JSONDecoder().decode(AnnotationStep.self, from: Data(fromWeb.utf8))
                == .setName(setId: "set_default", name: nil))
        let unknown = #"{"type":"teleport"}"#
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(AnnotationStep.self, from: Data(unknown.utf8)) }
    }

    @Test("operations written by iOS satisfy the annotation schema")
    func schema() throws {
        let add = op("op_aaaaaa", .add, element: pen([(0.1, 0.1), (0.2, 0.3)]))
        #expect(try DomainVectors.validate(.annotation, add) == .valid)
        let remove = op("op_cccccc", .remove, target: "op_aaaaaa")
        #expect(try DomainVectors.validate(.annotation, remove) == .valid)
    }
}

@Suite("Annotation drawing rules")
struct AnnotationGeometryTests {
    private let page = (width: 600.0, height: 800.0)

    private func hit(_ element: AnnotationElement, _ x: Double, _ y: Double, turns: Int = 0, slop: Double = 6) -> Bool {
        AnnotationGeometry.hits(
            element, at: (x, y), pageWidth: page.width, pageHeight: page.height, slop: slop, viewQuarterTurns: turns)
    }

    @Test("widths default by kind")
    func widths() {
        #expect(AnnotationGeometry.strokeWidth(of: AnnotationElement(kind: .pen)) == 2)
        #expect(AnnotationGeometry.strokeWidth(of: AnnotationElement(kind: .highlight)) == 14)
        #expect(AnnotationGeometry.strokeWidth(of: AnnotationElement(kind: .rect)) == 2)
        #expect(AnnotationGeometry.strokeWidth(of: AnnotationElement(kind: .pen, width: 6)) == 6)
    }

    @Test("thinning keeps the last point and drops close ones")
    func thinning() {
        let points = (0...100).map { NormalizedPoint(x: Double($0) * 0.0002, y: 0.5) }
        let thinned = AnnotationGeometry.thinned(points)
        #expect(thinned.first == points.first)
        #expect(thinned.last == points.last)
        #expect(thinned.count < points.count / 4)
        #expect(AnnotationGeometry.thinned([]).isEmpty)
    }

    @Test("a stroke is hit near its segments and not far from them")
    func strokeHits() {
        let stroke = pen([(0.1, 0.5), (0.9, 0.5)])
        #expect(hit(stroke, 300, 400))
        #expect(hit(stroke, 300, 404))
        #expect(!hit(stroke, 300, 430))
        #expect(!hit(stroke, 5, 400))
    }

    @Test("a shape is hit on its outline, not in its inside")
    func shapeHits() {
        let rect = AnnotationElement(
            kind: .rect, points: [NormalizedPoint(x: 0.25, y: 0.25), NormalizedPoint(x: 0.75, y: 0.75)])
        #expect(hit(rect, 150, 300))
        #expect(!hit(rect, 300, 400))
        let circle = AnnotationElement(
            kind: .circle, points: [NormalizedPoint(x: 0.5, y: 0.5), NormalizedPoint(x: 0.5, y: 0.6)])
        #expect(
            abs(
                AnnotationGeometry.circleRadius(
                    center: circle.points![0], edge: circle.points![1], pageWidth: 600, pageHeight: 800) - 80) < 1e-9)
        #expect(hit(circle, 300, 480))
        #expect(!hit(circle, 300, 400))
        let pin = AnnotationElement(kind: .pin, points: [NormalizedPoint(x: 0.5, y: 0.5)])
        #expect(hit(pin, 305, 405))
        #expect(!hit(pin, 330, 400))
    }

    @Test("a label box turns with the view so it stays upright on screen")
    func labelBox() {
        let label = AnnotationElement(kind: .label, points: [NormalizedPoint(x: 0.5, y: 0.5)], text: "Hold")
        // Upright: the box is right of the anchor and above it.
        #expect(hit(label, 320, 392))
        #expect(!hit(label, 320, 420))
        // A quarter turn clockwise: the screen's right is the surface's up.
        #expect(hit(label, 292, 380, turns: 1))
        #expect(!hit(label, 320, 392, turns: 1))
    }

    @Test("an element with no points is never hit")
    func empty() {
        #expect(!hit(AnnotationElement(kind: .pen), 0, 0))
    }

    @Test("an arrow head trails the end point")
    func arrow() {
        let head = AnnotationGeometry.arrowHead(from: (0, 0), to: (100, 0), size: 10)
        #expect(head.left.x < 100 && head.right.x < 100)
        #expect(head.left.y == -head.right.y)
        #expect(AnnotationGeometry.arrowHeadSize(forWidth: 1) == 10)
        #expect(AnnotationGeometry.arrowHeadSize(forWidth: 6) == 24)
    }
}
