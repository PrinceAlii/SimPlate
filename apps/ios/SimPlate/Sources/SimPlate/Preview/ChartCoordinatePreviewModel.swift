import Foundation
import PDFKit
import SimPlateCore
import SwiftUI

/// Drives the coordinate preview in the chart reader. A preview is a typed position drawn on a
/// calibrated page. It is not an aircraft position and nothing here reads a simulator feed.
///
/// The reader shows `snapshot`, the PDF bytes whose SHA-256 matched the catalog record, for as long as
/// a preview is open. A marker is created only from that snapshot and a calibration that fits again
/// against the same SHA-256. The file is checked again before each marker and when the app returns to
/// the foreground. Any mismatch clears the marker and closes the preview.
@MainActor
final class ChartCoordinatePreviewModel: ObservableObject {
    enum Phase: Equatable {
        case closed
        case loading
        case ready
        case unavailable(Unavailable)
    }

    enum Unavailable: Equatable {
        case fileChanged
        case cannotVerify
        case missingPDF
        case savedCalibrationsUnreadable
        case cannotOpen
    }

    enum Feedback: Equatable {
        case invalidLatitude
        case invalidLongitude
        case outsideCalibratedArea
        case unsupportedPage
        case chooseCalibration
        case notCalibrated
    }

    struct Marker: Equatable {
        let pageNumber: Int
        let point: CalibrationPagePoint
        let coordinate: CalibrationGeoPoint
        let geometry: CalibrationPageGeometry
        let calibrationID: String
    }

    @Published private(set) var phase = Phase.closed
    @Published private(set) var snapshot: ChartReaderSnapshot?
    @Published private(set) var marker: Marker?
    @Published private(set) var feedback: Feedback?
    @Published private(set) var isChecking = false
    @Published private(set) var chartID: UUID?
    /// One-based page the reader is showing.
    @Published private(set) var pageNumber = 1

    @Published var latitudeText = "" {
        didSet { if latitudeText != oldValue { entryChanged() } }
    }
    @Published var longitudeText = "" {
        didSet { if longitudeText != oldValue { entryChanged() } }
    }
    @Published var selectedCalibrationID: String? {
        didSet { if selectedCalibrationID != oldValue { entryChanged() } }
    }

    private var candidates: [CoordinatePreviewCandidate] = []
    private var workspace: WorkspaceModel?
    private var generation = 0

    var isOpen: Bool { phase != .closed }

    /// Calibrations saved for the verified revision and the page on screen.
    var pageCandidates: [CoordinatePreviewCandidate] {
        candidates.filter { $0.page == pageNumber }
    }

    /// The calibration a marker would use: the only one for the page, or the one the pilot chose.
    var activeCandidate: CoordinatePreviewCandidate? {
        let available = pageCandidates
        if available.count == 1 { return available.first }
        return available.first { $0.id == selectedCalibrationID }
    }

    var visibleMarker: Marker? {
        guard let marker, marker.pageNumber == pageNumber, snapshot != nil else { return nil }
        return marker
    }

    /// The marker as the reader draws it. Nil unless a verified snapshot is on screen.
    var readerMarker: ChartReaderPreviewMarker? {
        guard let marker = visibleMarker else { return nil }
        return ChartReaderPreviewMarker(
            pageIndex: marker.pageNumber - 1,
            point: marker.point,
            geometry: marker.geometry,
            accessibilityLabel:
                "Preview position \(ChartCoordinatePreviewPanel.format(marker.coordinate)). Not aircraft position."
        )
    }

    // MARK: Lifecycle

    func open(chart: LocalChart, pageNumber: Int, workspace: WorkspaceModel) async {
        generation += 1
        let current = generation
        reset()
        self.workspace = workspace
        chartID = chart.id
        self.pageNumber = max(pageNumber, 1)
        phase = .loading
        do {
            let verified = try await workspace.verifiedPDF(for: chart.id)
            guard current == generation else { return }
            guard let document = PDFDocument(data: verified.data), !document.isLocked, document.pageCount > 0 else {
                throw ChartLibraryError.invalidPDF
            }
            let stored = try await workspace.calibrationInputs(for: chart.id)
            guard current == generation else { return }
            candidates = CoordinatePreview.candidates(from: stored, verifiedSHA256: verified.sha256)
            snapshot = ChartReaderSnapshot(document: document, sha256: verified.sha256)
            phase = .ready
        } catch {
            guard current == generation else { return }
            fail(Self.unavailable(for: error))
        }
    }

    func close() {
        generation += 1
        reset()
    }

    func setPage(_ number: Int) {
        let next = max(number, 1)
        guard next != pageNumber else { return }
        pageNumber = next
        feedback = nil
    }

    /// Checks the stored file against the snapshot. Any difference clears the marker.
    @discardableResult
    func reverify() async -> Bool {
        guard phase == .ready, let workspace, let chartID, let expected = snapshot?.sha256 else { return false }
        let current = generation
        do {
            let verified = try await workspace.verifiedPDF(for: chartID)
            guard current == generation else { return false }
            guard verified.sha256 == expected else {
                fail(.fileChanged)
                return false
            }
            return true
        } catch {
            guard current == generation else { return false }
            fail(Self.unavailable(for: error))
            return false
        }
    }

    // MARK: Marker

    func show() async {
        guard phase == .ready, !isChecking else { return }
        marker = nil
        feedback = nil
        isChecking = true
        defer { isChecking = false }
        guard await reverify(), let snapshot else { return }

        if pageCandidates.isEmpty {
            feedback = .notCalibrated
            return
        }
        guard let candidate = activeCandidate else {
            feedback = .chooseCalibration
            return
        }
        let geometry: CalibrationPageGeometry
        do {
            geometry = try ChartCalibrationPageGate.geometry(for: snapshot.document, pageNumber: pageNumber)
        } catch {
            feedback = .unsupportedPage
            return
        }
        let document = CalibrationDocumentBinding(
            assetSHA256: snapshot.sha256,
            edition: candidate.edition,
            page: pageNumber,
            frame: candidate.frame
        )
        switch CoordinatePreview.locate(
            latitudeText: latitudeText,
            longitudeText: longitudeText,
            calibration: candidate.calibration,
            document: document,
            geometry: geometry
        ) {
        case .located(let point, let coordinate):
            marker = Marker(
                pageNumber: pageNumber,
                point: point,
                coordinate: coordinate,
                geometry: geometry,
                calibrationID: candidate.id
            )
        case .invalidEntry(.latitude):
            feedback = .invalidLatitude
        case .invalidEntry(.longitude):
            feedback = .invalidLongitude
        case .outsideCalibratedArea, .documentMismatch:
            feedback = .outsideCalibratedArea
        }
    }

    // MARK: Private

    private func entryChanged() {
        // The marker always matches the typed values and the chosen calibration.
        marker = nil
        feedback = nil
    }

    private func fail(_ reason: Unavailable) {
        marker = nil
        feedback = nil
        snapshot = nil
        candidates = []
        phase = .unavailable(reason)
    }

    private func reset() {
        phase = .closed
        snapshot = nil
        marker = nil
        feedback = nil
        candidates = []
        chartID = nil
        workspace = nil
        isChecking = false
        pageNumber = 1
        latitudeText = ""
        longitudeText = ""
        selectedCalibrationID = nil
    }

    private static func unavailable(for error: Error) -> Unavailable {
        if let error = error as? ChartCalibrationError {
            switch error {
            case .fileChanged: return .fileChanged
            case .fileIdentityUnavailable: return .cannotVerify
            default: return .cannotOpen
            }
        }
        if let error = error as? ChartLibraryError, error == .missingPDF { return .missingPDF }
        if error is ChartCalibrationStorageError { return .savedCalibrationsUnreadable }
        return .cannotOpen
    }
}
