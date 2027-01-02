import Foundation
import PDFKit
import SimPlateCore
import SwiftUI

/// Where the aircraft is drawn on a plate: the calibrated page point, its direction, and the file it is valid for.
struct ChartReaderAircraftMarker: Equatable {
    /// The SHA-256 of the verified file. The reader draws the marker only over that file.
    let assetSHA256: String
    /// Zero-based index of the page the marker belongs to.
    let pageIndex: Int
    let point: CalibrationPagePoint
    let geometry: CalibrationPageGeometry
    /// Clockwise angle in radians from straight up on the page surface, or nil when no direction is known.
    let angleRadians: Double?
    let accessibilityLabel: String
}

/// Puts the live aircraft position on the open plate.
///
/// A position is drawn only when all of these hold: the plate file matches its recorded SHA-256 (the reader then shows
/// exactly those verified bytes), a saved calibration for this page fits again against them, the position is current
/// (`BridgeTelemetryView.canPlotPosition`), and it lies inside the calibration's approved outline. In every other case
/// the marker is removed and `plate` says why, and the telemetry strip still carries the readings.
@MainActor
final class AircraftOverlayModel: ObservableObject {
    /// How the open plate relates to the aircraft, for the telemetry strip.
    enum Plate: Equatable {
        /// No plate is open, SimBridge is not paired, or there is nothing to say yet.
        case none
        /// The open page has no usable calibration.
        case notCalibrated
        /// The aircraft is plotted.
        case plotted
        /// The position is current and outside the calibrated area.
        case outsideCalibratedArea
        /// A calibration exists but the position is not current, so nothing is drawn.
        case waitingForPosition
        /// The plate file no longer matches its record, so nothing is drawn.
        case fileChanged
    }

    @Published private(set) var snapshot: ChartReaderSnapshot?
    @Published private(set) var marker: ChartReaderAircraftMarker?
    @Published private(set) var plate = Plate.none

    private var chartID: UUID?
    private var candidates: [CoordinatePreviewCandidate] = []
    private var geometries: [Int: CalibrationPageGeometry] = [:]
    private var pageNumber = 1
    private var telemetry: BridgeTelemetryView?
    private var workspace: WorkspaceModel?
    private var generation = 0

    /// Prepares the overlay for the open plate. Call again when the plate, the calibrations or the pairing change.
    /// With no plate, no SHA-256 or no SimBridge pairing it clears everything and never reads the file.
    func load(chart: LocalChart?, workspace: WorkspaceModel, isPaired: Bool) async {
        generation += 1
        let current = generation
        clear()
        self.workspace = workspace
        guard isPaired, let chart, chart.sha256 != nil else { return }
        chartID = chart.id
        do {
            let stored = try await workspace.calibrationInputs(for: chart.id)
            guard current == generation else { return }
            // The file is read and hashed only when a calibration could apply to it.
            guard !stored.isEmpty else {
                plate = .notCalibrated
                return
            }
            let verified = try await workspace.verifiedPDF(for: chart.id)
            guard current == generation else { return }
            guard let document = PDFDocument(data: verified.data), !document.isLocked, document.pageCount > 0 else {
                plate = .fileChanged
                return
            }
            candidates = CoordinatePreview.candidates(from: stored, verifiedSHA256: verified.sha256)
            snapshot = ChartReaderSnapshot(document: document, sha256: verified.sha256)
            plate = candidates.isEmpty ? .notCalibrated : .waitingForPosition
            recompute()
        } catch {
            guard current == generation else { return }
            // A changed or missing file, or an unreadable calibration file: nothing is plotted.
            clear()
            plate = .fileChanged
        }
    }

    func setPage(_ number: Int) {
        let next = max(number, 1)
        guard next != pageNumber else { return }
        pageNumber = next
        recompute()
    }

    func apply(_ view: BridgeTelemetryView) {
        telemetry = view
        recompute()
    }

    /// Checks the file again, as when the app returns to the foreground. Any difference removes the marker.
    func reverify() async {
        guard let workspace, let chartID, let expected = snapshot?.sha256 else { return }
        do {
            let verified = try await workspace.verifiedPDF(for: chartID)
            if verified.sha256 != expected {
                clear()
                plate = .fileChanged
            }
        } catch {
            clear()
            plate = .fileChanged
        }
    }

    // MARK: Private

    private func clear() {
        snapshot = nil
        marker = nil
        plate = .none
        candidates = []
        geometries = [:]
        chartID = nil
    }

    private func recompute() {
        guard let snapshot, !candidates.isEmpty else {
            if marker != nil { marker = nil }
            return
        }
        guard candidates.contains(where: { $0.page == pageNumber }) else {
            setMarker(nil, plate: .notCalibrated)
            return
        }
        guard let telemetry, telemetry.canPlotPosition, let position = telemetry.position else {
            setMarker(nil, plate: .waitingForPosition)
            return
        }
        guard let geometry = geometry(for: snapshot.document) else {
            setMarker(nil, plate: .notCalibrated)
            return
        }
        switch AircraftPlacer.place(
            position, candidates: candidates, verifiedSHA256: snapshot.sha256, pageNumber: pageNumber,
            geometry: geometry)
        {
        case .plotted(let placement):
            setMarker(
                ChartReaderAircraftMarker(
                    assetSHA256: snapshot.sha256, pageIndex: pageNumber - 1, point: placement.point,
                    geometry: geometry, angleRadians: placement.angleRadians,
                    accessibilityLabel: BridgeText.markerLabel(heading: position.headingDegTrue)),
                plate: .plotted)
        case .outsideCalibratedArea:
            setMarker(nil, plate: .outsideCalibratedArea)
        case .notCalibrated:
            setMarker(nil, plate: .notCalibrated)
        }
    }

    private func setMarker(_ new: ChartReaderAircraftMarker?, plate newPlate: Plate) {
        if marker != new { marker = new }
        if plate != newPlate { plate = newPlate }
    }

    private func geometry(for document: PDFDocument) -> CalibrationPageGeometry? {
        if let known = geometries[pageNumber] { return known }
        guard let made = try? ChartCalibrationPageGate.geometry(for: document, pageNumber: pageNumber) else {
            return nil
        }
        geometries[pageNumber] = made
        return made
    }
}
