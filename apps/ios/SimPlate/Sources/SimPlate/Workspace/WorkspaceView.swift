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
    @State private var associationEditorChart: LocalChart?
    @State private var calibrationRequest: ChartCalibrationRequest?
    @State private var pendingCalibrationRequest: ChartCalibrationRequest?
    @StateObject private var coordinatePreview = ChartCoordinatePreviewModel()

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
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $isDetailsPresented) {
                FlightDetailsView(flights: flights, bridge: bridge) { isDetailsPresented = false }
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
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
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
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
            .alert("Couldn't add PDF", isPresented: $isImportErrorPresented) {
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
            PhaseStrip(phase: flights.flight?.phase ?? .preflight) { flights.setPhase($0) }
            TelemetryStripView(bridge: bridge, overlay: aircraft, showsState: true) { isBridgePresented = true }
            if let banner = flights.banner {
                FlightBannerView(banner: banner) { flights.banner = nil }
            }
            Divider()
            platePane
            Divider()
            ChartStripView(
                flights: flights, compact: true, onSlotRequest: handle, onLibrary: { isLibraryPresented = true })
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
                Button {
                    isDetailsPresented = true
                } label: {
                    Image(systemName: "info.circle").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(FlightText.details)
                Menu {
                    if canImport {
                        Button {
                            requestImport(.plate)
                        } label: {
                            Label(FlightText.importPDF, systemImage: "plus")
                        }
                    }
                    Picker(FlightText.appearance, selection: appearanceBinding) {
                        ForEach(AppearanceSetting.allCases) { setting in
                            Text(setting.name).tag(setting)
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(FlightText.appearance)
            }
        }
    }

    @AppStorage(AppearanceSetting.storageKey) private var appearance = AppearanceSetting.system

    private var appearanceBinding: Binding<AppearanceSetting> { $appearance }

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
                    Button("Try again") {
                        Task { await model.retryLoad() }
                    }
                    .buttonStyle(.borderedProminent)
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
                    Button("Choose another plate") {
                        isLibraryPresented = true
                    }
                    .buttonStyle(.bordered)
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
                            onClose: { coordinatePreview.close() }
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
                }
            } else if model.selectedChart != nil {
                ProgressView("Opening plate")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView {
                    Label(FlightText.noPlateOpen, systemImage: "doc.text")
                } actions: {
                    Button {
                        isLibraryPresented = true
                    } label: {
                        Text(FlightText.openFromLibrary).frame(minHeight: 44).padding(.horizontal, 8)
                    }
                    .buttonStyle(.bordered)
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
            Button {
                requestImport(.locate)
            } label: {
                Text(AuthoredMessages.label(for: .locatePDF) ?? FlightText.locatePDF)
                    .frame(minHeight: 44).padding(.horizontal, 8)
            }
            .buttonStyle(.borderedProminent)
            Button {
                isLibraryPresented = true
            } label: {
                Text(FlightText.openFromLibrary).frame(minHeight: 44).padding(.horizontal, 8)
            }
            .buttonStyle(.bordered)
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
        NavigationStack {
            Group {
                if model.charts.isEmpty {
                    ContentUnavailableView {
                        Label("No plates", systemImage: "doc.text")
                    } actions: {
                        importPDFButton {
                            isLibraryPresented = false
                            requestImport(.plate)
                        }
                    }
                } else {
                    List(model.charts) { chart in
                        HStack(spacing: 12) {
                            Button {
                                Task { await flights.openPlate(chart) }
                                isLibraryPresented = false
                            } label: {
                                chartListLabel(chart)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(model.selectedChartID == chart.id ? [.isSelected] : [])

                            NavigationLink {
                                ChartContextPane(
                                    chart: model.charts.first(where: { $0.id == chart.id }) ?? chart,
                                    onEditProcedureAssociation: { associationEditorChart = $0 },
                                    calibrations: model.calibrationSummaries[chart.id] ?? [],
                                    calibrationPage: model.currentPageNumber,
                                    // Calibration applies to the page on screen, so only the open plate offers it.
                                    onCalibrate: chart.id == model.selectedChartID ? beginCalibration : nil
                                )
                                .navigationBarTitleDisplayMode(.inline)
                            } label: {
                                Image(systemName: "info.circle")
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Details for \(chart.displayName)")
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle("Charts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { isLibraryPresented = false }
                }
            }
            .sheet(item: $associationEditorChart) { chart in
                ChartProcedureAssociationEditor(
                    model: model,
                    chart: chart,
                    onClose: { associationEditorChart = nil }
                )
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func chartListLabel(_ chart: LocalChart) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(chart.displayName)
                .font(.body)
                .foregroundStyle(.primary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text(chart.byteCount, format: .byteCount(style: .file))
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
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
        importPDFButton {
            requestImport(.plate)
        }
    }

    private func importPDFButton(action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label("Import PDF", systemImage: "plus")
                .frame(minHeight: 44)
                .padding(.horizontal, 8)
        }
        .buttonStyle(.borderedProminent)
    }
}
