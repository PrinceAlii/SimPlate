import Foundation
import PDFKit
import SimPlateCore
import SwiftUI

@MainActor
final class ChartCalibrationEditorModel: ObservableObject {
    static let minimumReferencePoints = 4

    enum Phase: Equatable {
        case loading
        case ready
        case unavailable(String)
    }

    enum Selection: Equatable {
        case point(UUID)
        case outline
    }

    struct PointDraft: Identifiable, Equatable {
        enum Role: Equatable { case reference, check }

        let id: UUID
        var role: Role
        var page: CalibrationPagePoint?
        var latitude = ""
        var longitude = ""

        init(role: Role) {
            id = UUID()
            self.role = role
        }
    }

    struct Draft: Equatable {
        var edition = ""
        var chartClass = ""
        var maximumErrorText = ""
        var minimumSpreadText = ""
        var points: [PointDraft] = []
        var outline: [CalibrationPagePoint] = []
        var outlineApproved = false
    }

    enum Evaluation: Equatable {
        case incomplete(String)
        case failed(String)
        case ready(worstMeters: Double, limitMeters: Double)

        var isReady: Bool {
            if case .ready = self { return true }
            return false
        }
    }

    let chart: LocalChart
    let pageNumber: Int

    @Published private(set) var phase = Phase.loading
    @Published var draft = Draft()
    @Published var selection = Selection.outline
    @Published private(set) var isSaving = false
    @Published private(set) var saveError: String?
    @Published private(set) var loadedExistingCalibration = false

    private(set) var page: PDFPage?
    private(set) var geometry: CalibrationPageGeometry?
    private var document: PDFDocument?
    private var verifiedSHA256: String?
    private var baseline = Draft()
    private let workspace: WorkspaceModel

    init(chart: LocalChart, pageNumber: Int, workspace: WorkspaceModel) {
        self.chart = chart
        self.pageNumber = max(pageNumber, 1)
        self.workspace = workspace
        resetDraft()
    }

    var isDirty: Bool { draft != baseline }

    // MARK: Loading

    func load() async {
        guard phase == .loading else { return }
        do {
            let verified = try await workspace.verifiedPDF(for: chart.id)
            guard let document = PDFDocument(data: verified.data) else { throw ChartLibraryError.invalidPDF }
            let geometry = try ChartCalibrationPageGate.geometry(for: document, pageNumber: pageNumber)
            guard let page = document.page(at: pageNumber - 1) else { throw ChartCalibrationError.pageUnavailable }
            self.document = document
            self.page = page
            self.geometry = geometry
            verifiedSHA256 = verified.sha256

            let stored = (try? await workspace.calibrationInputs(for: chart.id)) ?? []
            if let existing =
                stored
                .filter({
                    $0.binding.assetSHA256 == verified.sha256 && $0.binding.page == pageNumber
                        && $0.binding.frame == nil
                })
                .max(by: { $0.savedAt < $1.savedAt })
            {
                apply(existing)
                loadedExistingCalibration = true
            }
            baseline = draft
            phase = .ready
        } catch {
            phase = .unavailable(Self.unavailableMessage(for: error))
        }
    }

    private func resetDraft() {
        var fresh = Draft()
        fresh.points =
            (0..<Self.minimumReferencePoints).map { _ in PointDraft(role: .reference) } + [PointDraft(role: .check)]
        draft = fresh
        baseline = fresh
        selection = fresh.points.first.map { .point($0.id) } ?? .outline
    }

    private func apply(_ inputs: ChartCalibrationInputs) {
        var next = Draft()
        next.edition = inputs.binding.edition
        next.chartClass = inputs.chartClass
        next.maximumErrorText = "\(inputs.policy.maximumResidualMeters)"
        next.minimumSpreadText = String(
            format: "%g", (inputs.policy.minimumReferencePageSpan * 100).rounded(toPlaces: 4))
        func draftPoint(_ control: CalibrationControlPoint, role: PointDraft.Role) -> PointDraft {
            var point = PointDraft(role: role)
            point.page = control.page
            point.latitude = "\(control.coordinate.latitude)"
            point.longitude = "\(control.coordinate.longitude)"
            return point
        }
        next.points =
            inputs.referencePoints.map { draftPoint($0, role: .reference) }
            + inputs.checkPoints.map { draftPoint($0, role: .check) }
        next.outline = inputs.validRegion
        next.outlineApproved = inputs.regionApprovedAt != nil
        draft = next
        selection = .outline
    }

    // MARK: Editing

    var referencePoints: [PointDraft] { draft.points.filter { $0.role == .reference } }
    var checkPoints: [PointDraft] { draft.points.filter { $0.role == .check } }

    func label(for point: PointDraft) -> String {
        switch point.role {
        case .reference:
            return "\((referencePoints.firstIndex { $0.id == point.id } ?? 0) + 1)"
        case .check:
            let index = checkPoints.firstIndex { $0.id == point.id } ?? 0
            return checkPoints.count > 1 ? "C\(index + 1)" : "C"
        }
    }

    func accessibleName(for point: PointDraft) -> String {
        switch point.role {
        case .reference: "Reference point \(label(for: point))"
        case .check: checkPoints.count > 1 ? "Check point \(label(for: point).dropFirst())" : "Check point"
        }
    }

    func canRemove(_ point: PointDraft) -> Bool {
        switch point.role {
        case .reference: referencePoints.count > Self.minimumReferencePoints
        case .check: checkPoints.count > 1
        }
    }

    func addPoint(_ role: PointDraft.Role) {
        let point = PointDraft(role: role)
        if let last = draft.points.lastIndex(where: { $0.role == role }) {
            draft.points.insert(point, at: last + 1)
        } else {
            draft.points.append(point)
        }
        selection = .point(point.id)
    }

    func removePoint(_ id: UUID) {
        guard let point = draft.points.first(where: { $0.id == id }), canRemove(point) else { return }
        draft.points.removeAll { $0.id == id }
        if selection == .point(id) { selection = .outline }
    }

    func place(_ location: CalibrationPagePoint) {
        switch selection {
        case .outline:
            draft.outline.append(location)
            draft.outlineApproved = false
        case .point(let id):
            guard let index = draft.points.firstIndex(where: { $0.id == id }) else { return }
            draft.points[index].page = location
            if let next = draft.points.first(where: { $0.page == nil }) {
                selection = .point(next.id)
            }
        }
    }

    func removeLastOutlineCorner() {
        guard !draft.outline.isEmpty else { return }
        draft.outline.removeLast()
        draft.outlineApproved = false
    }

    func clearOutline() {
        draft.outline = []
        draft.outlineApproved = false
    }

    func setOutlineApproved(_ approved: Bool) {
        draft.outlineApproved = approved && draft.outline.count >= 4
    }

    var markers: [CalibrationPickerMarker] {
        draft.points.compactMap { point in
            guard let location = point.page else { return nil }
            return CalibrationPickerMarker(
                id: point.id,
                label: label(for: point),
                point: location,
                isCheck: point.role == .check,
                isSelected: selection == .point(point.id)
            )
        }
    }

    // MARK: Result

    var evaluation: Evaluation {
        switch buildInputs(now: Date()) {
        case .failure(let issue):
            return .incomplete(issue.message)
        case .success(let inputs):
            do {
                let calibration = try inputs.validated()
                return .ready(
                    worstMeters: calibration.worstResidualMeters, limitMeters: calibration.maximumResidualMeters)
            } catch let error as CalibrationError {
                return .failed(Self.message(for: error))
            } catch {
                return .failed("These points can’t be saved.")
            }
        }
    }

    private struct Issue: Error {
        let message: String
    }

    private func buildInputs(now: Date) -> Result<ChartCalibrationInputs, Issue> {
        guard let sha = verifiedSHA256 else { return .failure(Issue(message: "The PDF isn’t verified.")) }
        let edition = draft.edition.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !edition.isEmpty else { return .failure(Issue(message: "Enter the chart edition.")) }
        let chartClass = draft.chartClass.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !chartClass.isEmpty else { return .failure(Issue(message: "Enter the chart class.")) }

        guard let maximumError = CalibrationNumberParser.positive(draft.maximumErrorText) else {
            return .failure(Issue(message: "Enter the maximum error in meters."))
        }
        guard let spreadPercent = CalibrationNumberParser.positive(draft.minimumSpreadText), spreadPercent <= 100 else {
            return .failure(Issue(message: "Enter the minimum point spread as a percentage of the page."))
        }

        var references: [CalibrationControlPoint] = []
        var checks: [CalibrationControlPoint] = []
        for point in draft.points {
            guard let location = point.page else {
                return .failure(Issue(message: "Place \(accessibleName(for: point).lowercasedFirst) on the chart."))
            }
            guard let latitude = CalibrationNumberParser.latitude(point.latitude),
                let longitude = CalibrationNumberParser.longitude(point.longitude)
            else {
                return .failure(Issue(message: "Enter coordinates for \(accessibleName(for: point).lowercasedFirst)."))
            }
            let control = CalibrationControlPoint(
                page: location,
                coordinate: CalibrationGeoPoint(latitude: latitude, longitude: longitude)
            )
            switch point.role {
            case .reference: references.append(control)
            case .check: checks.append(control)
            }
        }
        guard references.count >= Self.minimumReferencePoints else {
            return .failure(Issue(message: "Add at least \(Self.minimumReferencePoints) reference points."))
        }
        guard !checks.isEmpty else { return .failure(Issue(message: "Add a check point.")) }
        guard draft.outline.count >= 4 else {
            return .failure(Issue(message: "Outline the plan view with at least 4 corners."))
        }
        guard draft.outlineApproved else {
            return .failure(Issue(message: "Confirm the outline excludes insets and profiles."))
        }

        let inputs = ChartCalibrationInputs(
            binding: CalibrationDocumentBinding(assetSHA256: sha, edition: edition, page: pageNumber),
            kind: .affine,
            chartClass: chartClass,
            policy: CalibrationAcceptancePolicy(
                maximumResidualMeters: maximumError,
                minimumReferencePageSpan: spreadPercent / 100
            ),
            referencePoints: references,
            checkPoints: checks,
            validRegion: draft.outline,
            regionApprovedAt: now,
            savedAt: now
        )
        return .success(inputs)
    }

    // MARK: Saving

    func save() async -> Bool {
        guard !isSaving, evaluation.isReady, case .success(let inputs) = buildInputs(now: Date()) else { return false }
        isSaving = true
        saveError = nil
        defer { isSaving = false }
        do {
            try await workspace.saveCalibration(inputs, for: chart.id)
            baseline = draft
            return true
        } catch {
            saveError = Self.saveMessage(for: error)
            return false
        }
    }

    func clearSaveError() { saveError = nil }

    // MARK: Messages

    static func unavailableMessage(for error: Error) -> String {
        if let error = error as? ChartCalibrationError {
            switch error {
            case .fileIdentityUnavailable:
                return "This PDF can’t be verified, so it can’t be calibrated."
            case .fileChanged:
                return "This PDF no longer matches the file that was imported."
            case .pageUnavailable:
                return "This page isn’t available."
            case .unsupportedPage(.invalidRotation):
                return "This page has a rotation that can’t be shown."
            case .unsupportedPage(.invalidCropRect):
                return "This page has no readable size."
            case .invalid, .regionNotApproved, .unsupportedVersion:
                return "Calibration can’t start for this page."
            }
        }
        if let error = error as? ChartLibraryError, error == .missingPDF {
            return "The PDF is missing from this device."
        }
        return "Calibration can’t start. Try again."
    }

    static func saveMessage(for error: Error) -> String {
        if let error = error as? ChartCalibrationError {
            switch error {
            case .fileChanged, .fileIdentityUnavailable:
                return "The PDF no longer matches the file that was imported. Nothing was saved."
            case .invalid(let calibrationError):
                return message(for: calibrationError)
            default:
                return unavailableMessage(for: error)
            }
        }
        return "The calibration couldn’t be saved. The previous calibration is unchanged."
    }

    static func message(for error: CalibrationError) -> String {
        switch error {
        case .invalidBinding: "Check the edition and page."
        case .invalidCoordinate: "Check the coordinates."
        case .invalidPolicy: "The limits don’t suit these points. Check the maximum error."
        case .invalidRegion: "The outline can’t cross itself or repeat a corner."
        case .insufficientReferencePoints: "Add at least 4 reference points."
        case .insufficientCheckPoints: "Add a check point."
        case .duplicateControlPoint: "Two points share a position or coordinate."
        case .controlOutsideValidRegion: "Every point must be inside the outline."
        case .weakGeometry: "Spread the reference points farther apart."
        case .unsupportedAntimeridian: "Charts that cross the antimeridian aren’t supported."
        case .unsupportedLatitude: "This latitude isn’t supported."
        case .transformInvalid: "These points don’t give a usable fit."
        case .residualExceeded: "A point is off by more than the maximum error. Check its position and coordinates."
        }
    }
}

extension String {
    fileprivate var lowercasedFirst: String {
        guard let first else { return self }
        return first.lowercased() + dropFirst()
    }
}

extension Double {
    fileprivate func rounded(toPlaces places: Int) -> Double {
        let factor = pow(10.0, Double(places))
        return (self * factor).rounded() / factor
    }
}
