import SimPlateCore
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What the next file the pilot picks in Files is for.
private enum ImportIntent: Equatable {
    case plate
    /// A plate for a named slot. It is suggested for that slot, and the pilot confirms.
    case slot(PinRef)
    /// The original PDF a flight's open plate refers to.
    case locate
}

private struct FindRequest: Identifiable {
    let slot: PinRef
    var id: String { "\(slot.phase):\(slot.slotLabel)" }
}

struct WorkspaceView: View {
    @ObservedObject var model: WorkspaceModel
    @ObservedObject var flights: FlightWorkspaceModel
    /// Not observed here. The strip, the readout and the sheets observe it, and the overlay model gets each reading.
    let bridge: BridgeConnectionModel
    @StateObject private var aircraft = AircraftOverlayModel()
    @State private var isPaired = false
    @State private var isBridgePresented = false
    @Environment(\.scenePhase) private var scenePhase
    @State private var isImporterPresented = false
    @State private var importIntent = ImportIntent.plate
    @State private var isLibraryPresented = false
    @State private var isDetailsPresented = false
    @State private var findRequest: FindRequest?
    @State private var isImportErrorPresented = false
    @State private var calibrationRequest: ChartCalibrationRequest?
    @State private var pendingCalibrationRequest: ChartCalibrationRequest?
    @StateObject private var coordinatePreview = ChartCoordinatePreviewModel()
    /// A coordinate field of the preview has the keyboard.
    @State private var isEnteringCoordinates = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// Large text and the keyboard leave no room for both the preview panel and the rest of the workspace, so
    /// the workspace steps aside until the entry is done. The reader stays in place.
    private var panelTakesWorkspace: Bool {
        isEnteringCoordinates && coordinatePreview.isOpen && dynamicTypeSize.isAccessibilitySize
    }

    var body: some View {
        NavigationStack {
            Group {
                if isIPad {
                    IPadWorkspaceView(
                        model: model,
                        flights: flights,
                        bridge: bridge,
                        aircraft: aircraft,
                        onBridge: { isBridgePresented = true },
                        canImport: canImport,
                        onImport: { requestImport(.plate) },
                        onOpenLibrary: { isLibraryPresented = true },
                        onDetails: { isDetailsPresented = true },
                        onSlotRequest: handle,
                        hidesChrome: panelTakesWorkspace,
                        plateContent: { platePane }
                    )
                    .toolbar(.hidden, for: .navigationBar)
                } else {
                    phoneWorkspace
                }
            }
            .fileImporter(
                isPresented: $isImporterPresented,
                allowedContentTypes: [.pdf],
                allowsMultipleSelection: false,
                onCompletion: handleImport
            )
            .sheet(isPresented: $isLibraryPresented, onDismiss: presentPendingCalibration) {
                librarySheet
            }
            .sheet(isPresented: $isBridgePresented) {
                SimBridgeSheet(bridge: bridge) { isBridgePresented = false }
                    .entrySheet()
            }
            .sheet(isPresented: $isDetailsPresented) {
                FlightDetailsView(flights: flights, bridge: bridge) { isDetailsPresented = false }
                    .entrySheet()
            }
            .sheet(item: $findRequest) { request in
                FindPlateView(
                    flights: flights,
                    slot: request.slot,
                    onImport: {
                        findRequest = nil
                        requestImport(.slot(request.slot))
                    },
                    onClose: { findRequest = nil }
                )
                .browseSheet()
            }
            .fullScreenCover(item: $calibrationRequest) { request in
                ChartCalibrationEditorView(workspace: model, request: request) {
                    calibrationRequest = nil
                }
            }
            .task {
                for await phase in bridge.$phase.values { isPaired = phase == .paired }
            }
            .task {
                for await view in bridge.$telemetry.values { aircraft.apply(view) }
            }
            .task(id: OverlayKey(chartID: model.selectedChartID, summaries: calibrationSummaries, isPaired: isPaired)) {
                await aircraft.load(chart: model.selectedChart, workspace: model, isPaired: isPaired)
                aircraft.apply(bridge.telemetry)
            }
            .onChange(of: model.currentPageNumber, initial: true) { _, page in aircraft.setPage(page) }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await aircraft.reverify() } }
            }
            .alert("Couldn’t add PDF", isPresented: $isImportErrorPresented) {
                Button("Try another PDF") {
                    requestImport(importIntent)
                }
                Button("Done", role: .cancel) {}
            } message: {
                Text(model.importErrorMessage)
            }
        }
    }

    /// What the aircraft overlay is built from. It loads again when any of these change.
    private struct OverlayKey: Equatable {
        let chartID: UUID?
        let summaries: [ChartCalibrationSummary]
        let isPaired: Bool
    }

    private var calibrationSummaries: [ChartCalibrationSummary] {
        model.selectedChartID.flatMap { model.calibrationSummaries[$0] } ?? []
    }

    private func requestImport(_ intent: ImportIntent) {
        importIntent = intent
        // A sheet that is closing must finish before the file picker can open.
        Task {
            try? await Task.sleep(for: .milliseconds(250))
            isImporterPresented = true
        }
    }

    private func handle(_ request: SlotRequest) {
        switch request {
        case .find(let slot): findRequest = FindRequest(slot: slot)
        case .importPlate(let slot): requestImport(.slot(slot))
        }
    }

    private var isIPad: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    private var canImport: Bool {
        !model.isLoading && !model.charts.isEmpty && !model.chartOpenFailed
    }

    private var phoneWorkspace: some View {
        VStack(spacing: 0) {
            if !panelTakesWorkspace {
                PhaseStrip(phase: flights.flight?.phase ?? .preflight) { flights.setPhase($0) }
                TelemetryStripView(bridge: bridge, overlay: aircraft, showsState: true) { isBridgePresented = true }
                if let banner = flights.banner {
                    FlightBannerView(banner: banner) { flights.banner = nil }
                }
                Divider()
            }
            platePane
            if !panelTakesWorkspace {
                Divider()
                ChartStripView(
                    flights: flights, compact: true, onSlotRequest: handle,
                    onLibrary: { isLibraryPresented = true })
            }
        }
        .background(Color(uiColor: .systemBackground))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    flights.close()
                } label: {
                    Label(FlightText.flights, systemImage: "chevron.left")
                }
            }
            ToolbarItem(placement: .principal) {
                if let flight = flights.flight {
                    FlightIdentityView(flight: flight, showsDetails: false)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                IconButton(FlightText.details, systemImage: "info.circle") { isDetailsPresented = true }
                MoreMenu(onImport: canImport ? { requestImport(.plate) } : nil)
            }
        }
    }

    private var platePane: some View {
        Group {
            if model.isLoading {
                ProgressView("Loading charts")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.libraryLoadFailed {
                ContentUnavailableView {
                    Label("Charts unavailable", systemImage: "doc.badge.exclamationmark")
                } description: {
                    Text("Try again to reload your local charts.")
                } actions: {
                    ActionButton("Try again", emphasis: .primary) {
                        Task { await model.retryLoad() }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if flights.openPlateIsMissing {
                missingPlate
            } else if model.chartOpenFailed {
                ContentUnavailableView {
                    Label("Plate unavailable", systemImage: "doc.badge.exclamationmark")
                } description: {
                    Text(model.chartOpenMessage)
                } actions: {
                    ActionButton("Choose another plate") { isLibraryPresented = true }
                    importActionButton
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let chart = model.selectedChart, let url = model.selectedChartURL,
                let annotations = flights.annotations
            {
                let previewIsOpen = coordinatePreview.isOpen && coordinatePreview.chartID == chart.id
                VStack(spacing: 0) {
                    if previewIsOpen {
                        ChartCoordinatePreviewPanel(
                            model: coordinatePreview,
                            pageNumber: model.currentPageNumber,
                            onClose: { coordinatePreview.close() },
                            isEditing: $isEnteringCoordinates
                        )
                        Divider()
                    }
                    ChartReaderView(
                        url: url,
                        position: model.readerPosition,
                        onPositionChange: { position in
                            model.save(position: position, for: chart.id)
                        },
                        annotations: annotations,
                        assetSHA256: chart.sha256,
                        earlierInk: { pageIndex in
                            model.legacyInk(for: pageIndex, chartID: chart.id)
                        },
                        header: isIPad ? ChartReaderHeader(title: chart.displayName, source: "Imported PDF") : nil,
                        snapshot: previewIsOpen ? coordinatePreview.snapshot : aircraft.snapshot,
                        previewMarker: previewIsOpen ? coordinatePreview.readerMarker : nil,
                        aircraftMarker: aircraft.marker,
                        onCoordinatePreview: { openCoordinatePreview(for: chart) },
                        onCalibratePage: isIPad || chart.sha256 == nil
                            ? nil
                            : { pageNumber in
                                coordinatePreview.close()
                                calibrationRequest = ChartCalibrationRequest(chart: chart, pageNumber: pageNumber)
                            }
                    )
                    .id(chart.id)
                    .accessibilityIdentifier("active-plate-reader")
                    // Collapsed, not removed, so zoom and position survive.
                    .frame(maxHeight: panelTakesWorkspace ? 0 : .infinity)
                    .clipped()
                    .allowsHitTesting(!panelTakesWorkspace)
                    .accessibilityHidden(panelTakesWorkspace)
                }
            } else if model.selectedChart != nil {
                ProgressView("Opening plate")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView {
                    Label(FlightText.noPlateOpen, systemImage: "doc.text")
                } actions: {
                    ActionButton(FlightText.openFromLibrary) { isLibraryPresented = true }
                    importActionButton
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .onChange(of: model.selectedChartID) { _, _ in coordinatePreview.close() }
    }

    /// The flight's open plate is a PDF this device does not have. Notes drawn on it stay saved.
    private var missingPlate: some View {
        let sha = flights.flight?.openPlate?.assetSha256
        let noteCount = sha.flatMap { flights.annotations?.count(assetSHA256: $0) } ?? 0
        return ContentUnavailableView {
            Label(AuthoredMessages.message(for: .assetMissing), systemImage: "doc.badge.exclamationmark")
        } description: {
            if noteCount > 0 { Text(FlightText.notesSavedLocate) }
        } actions: {
            ActionButton(AuthoredMessages.label(for: .locatePDF) ?? FlightText.locatePDF, emphasis: .primary) {
                requestImport(.locate)
            }
            ActionButton(FlightText.openFromLibrary) { isLibraryPresented = true }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func beginCalibration(for chart: LocalChart) {
        // A preview would keep the calibrations it loaded, so close it. The editor opens once the library
        // has finished dismissing.
        coordinatePreview.close()
        pendingCalibrationRequest = ChartCalibrationRequest(chart: chart, pageNumber: model.currentPageNumber)
        isLibraryPresented = false
    }

    private func presentPendingCalibration() {
        guard let request = pendingCalibrationRequest else { return }
        pendingCalibrationRequest = nil
        calibrationRequest = request
    }

    private func openCoordinatePreview(for chart: LocalChart) {
        guard !(coordinatePreview.isOpen && coordinatePreview.chartID == chart.id) else { return }
        Task {
            await coordinatePreview.open(chart: chart, pageNumber: model.currentPageNumber, workspace: model)
        }
    }

    private var librarySheet: some View {
        ChartLibrarySheet(
            model: model,
            onOpen: { chart in
                Task { await flights.openPlate(chart) }
                isLibraryPresented = false
            },
            onImport: {
                isLibraryPresented = false
                requestImport(.plate)
            },
            onCalibrate: beginCalibration,
            onClose: { isLibraryPresented = false }
        )
    }

    private func handleImport(_ result: Result<[URL], Error>) {
        switch result {
        case .success(let urls):
            guard let url = urls.first else { return }
            let intent = importIntent
            Task {
                switch intent {
                case .locate:
                    if let message = await flights.locateOpenPlate(from: url) {
                        flights.banner = FlightBanner(tone: .failure, message: message)
                    }
                case .plate, .slot:
                    var slot: PinRef?
                    if case .slot(let target) = intent { slot = target }
                    guard let chart = await model.importedChart(from: url, opening: false) else {
                        isImportErrorPresented = true
                        return
                    }
                    await flights.adoptImported(chart, for: slot)
                }
            }
        case .failure(let error):
            let foundationError = error as NSError
            guard !(foundationError.domain == NSCocoaErrorDomain && foundationError.code == NSUserCancelledError) else {
                return
            }
            model.reportImportFailure(error)
            isImportErrorPresented = true
        }
    }

    private var importActionButton: some View {
        ActionButton("Import PDF", systemImage: "plus", emphasis: .primary) { requestImport(.plate) }
    }
}
