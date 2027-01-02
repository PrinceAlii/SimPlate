import SwiftUI

struct IPadWorkspaceView<PlateContent: View>: View {
    @ObservedObject var model: WorkspaceModel
    @ObservedObject var flights: FlightWorkspaceModel
    let bridge: BridgeConnectionModel
    @ObservedObject var aircraft: AircraftOverlayModel
    let onBridge: () -> Void
    let canImport: Bool
    let onImport: () -> Void
    let onOpenLibrary: () -> Void
    let onDetails: () -> Void
    let onSlotRequest: (SlotRequest) -> Void
    /// Only the plate and what sits over it are shown, for coordinate entry at large text.
    let hidesChrome: Bool
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var isContextPaneVisible = true
    @State private var presentedSheet: IPadSheet?
    @State private var returnToDetailsAfterEdit = false
    @State private var calibrationRequest: ChartCalibrationRequest?
    @State private var pendingCalibrationRequest: ChartCalibrationRequest?

    private let plateContent: () -> PlateContent

    init(
        model: WorkspaceModel,
        flights: FlightWorkspaceModel,
        bridge: BridgeConnectionModel,
        aircraft: AircraftOverlayModel,
        onBridge: @escaping () -> Void,
        canImport: Bool,
        onImport: @escaping () -> Void,
        onOpenLibrary: @escaping () -> Void,
        onDetails: @escaping () -> Void,
        onSlotRequest: @escaping (SlotRequest) -> Void,
        hidesChrome: Bool,
        @ViewBuilder plateContent: @escaping () -> PlateContent
    ) {
        self.model = model
        self.flights = flights
        self.bridge = bridge
        self.aircraft = aircraft
        self.onBridge = onBridge
        self.canImport = canImport
        self.onImport = onImport
        self.onOpenLibrary = onOpenLibrary
        self.onDetails = onDetails
        self.onSlotRequest = onSlotRequest
        self.hidesChrome = hidesChrome
        self.plateContent = plateContent
    }

    var body: some View {
        GeometryReader { geometry in
            let showsContextPane = geometry.size.width >= 820 && geometry.size.width > geometry.size.height

            VStack(spacing: 0) {
                if !hidesChrome {
                    workspaceHeader(showsContextPane: showsContextPane)
                    PhaseStrip(phase: flights.flight?.phase ?? .preflight) { flights.setPhase($0) }
                    TelemetryStripView(bridge: bridge, overlay: aircraft, showsState: false, onOpen: onBridge)
                    if let banner = flights.banner {
                        FlightBannerView(banner: banner) { flights.banner = nil }
                    }
                    Divider()
                }

                HStack(spacing: 0) {
                    plateContent()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .layoutPriority(1)
                    if showsContextPane && isContextPaneVisible && model.selectedChart != nil {
                        Divider()
                        contextPane
                            .frame(width: min(max(geometry.size.width * 0.29, 280), 360))
                    }
                }

                if !hidesChrome {
                    Divider()
                    ChartStripView(
                        flights: flights, compact: false, onSlotRequest: onSlotRequest, onLibrary: onOpenLibrary)
                }
            }
            .background(Color(uiColor: .systemBackground))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .sheet(item: $presentedSheet, onDismiss: presentPendingCalibration) { sheet in
            switch sheet {
            case .details:
                contextPane
                    .browseSheet()
            case .editProcedure(let chart):
                ChartProcedureAssociationEditor(
                    model: model,
                    chart: chart,
                    onClose: closeProcedureEditor
                )
                .entrySheet()
            }
        }
        .fullScreenCover(item: $calibrationRequest) { request in
            ChartCalibrationEditorView(workspace: model, request: request) {
                calibrationRequest = nil
            }
        }
    }

    private var contextPane: some View {
        ChartContextPane(
            chart: model.selectedChart,
            onEditProcedureAssociation: editProcedureAssociation,
            calibrations: model.selectedChartID.flatMap { model.calibrationSummaries[$0] } ?? [],
            calibrationPage: model.currentPageNumber,
            onCalibrate: beginCalibration
        )
    }

    private func beginCalibration(for chart: LocalChart) {
        let request = ChartCalibrationRequest(chart: chart, pageNumber: model.currentPageNumber)
        if presentedSheet != nil {
            // Present the editor once the details sheet has finished dismissing.
            pendingCalibrationRequest = request
            presentedSheet = nil
        } else {
            calibrationRequest = request
        }
    }

    private func presentPendingCalibration() {
        guard let request = pendingCalibrationRequest else { return }
        pendingCalibrationRequest = nil
        calibrationRequest = request
    }

    /// One row, or two at large text so the flight's name and details stay readable.
    private func workspaceHeader(showsContextPane: Bool) -> some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            HStack(spacing: 12) {
                Button {
                    flights.close()
                } label: {
                    headerLabel(FlightText.flights, systemImage: "chevron.left")
                }
                .buttonStyle(.borderless)

                if let flight = flights.flight {
                    FlightIdentityView(flight: flight)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Spacer(minLength: 8)
                }
            }
            HStack(spacing: 12) {
                BridgeReadout(bridge: bridge, onOpen: onBridge)
                    .fixedSize()

                if dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }

                Button(action: onDetails) {
                    headerLabel(FlightText.details, systemImage: "info.circle")
                }
                .buttonStyle(.borderless)

                if canImport {
                    Button(action: onImport) {
                        headerLabel(FlightText.importPDF, systemImage: "plus")
                    }
                    .buttonStyle(.borderless)
                }

                HStack(spacing: 0) {
                    if model.selectedChart != nil {
                        plateDetailsButton(showsContextPane: showsContextPane)
                            .buttonStyle(.borderless)
                    }
                    MoreMenu()
                }
            }
        }
        .padding(.horizontal, DesignMetrics.edgeInset)
        .padding(.vertical, 2)
    }

    private func headerLabel(_ title: String, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .lineLimit(1)
            .fixedSize()
            .frame(minHeight: DesignMetrics.minTapTarget)
            .contentShape(Rectangle())
    }

    /// Shows or hides the pane beside the plate, or opens it as a sheet when there is no room beside it.
    @ViewBuilder
    private func plateDetailsButton(showsContextPane: Bool) -> some View {
        if showsContextPane {
            IconButton(
                isContextPaneVisible ? "Hide plate details" : "Show plate details", systemImage: "sidebar.trailing",
                selected: isContextPaneVisible
            ) { isContextPaneVisible.toggle() }
        } else {
            IconButton("Plate details", systemImage: "sidebar.trailing") { presentedSheet = .details }
        }
    }

    private func editProcedureAssociation(for chart: LocalChart) {
        if case .details? = presentedSheet {
            returnToDetailsAfterEdit = true
        } else {
            returnToDetailsAfterEdit = false
        }
        presentedSheet = .editProcedure(chart)
    }

    private func closeProcedureEditor() {
        presentedSheet = returnToDetailsAfterEdit ? .details : nil
        returnToDetailsAfterEdit = false
    }
}

private enum IPadSheet: Identifiable {
    case details
    case editProcedure(LocalChart)

    var id: String {
        switch self {
        case .details:
            return "details"
        case .editProcedure(let chart):
            return "procedure-\(chart.id.uuidString)"
        }
    }
}
