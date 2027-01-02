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
        self.plateContent = plateContent
    }

    var body: some View {
        GeometryReader { geometry in
            let showsContextPane = geometry.size.width >= 820 && geometry.size.width > geometry.size.height

            VStack(spacing: 0) {
                workspaceHeader(showsContextPane: showsContextPane)
                PhaseStrip(phase: flights.flight?.phase ?? .preflight) { flights.setPhase($0) }
                TelemetryStripView(bridge: bridge, overlay: aircraft, showsState: false, onOpen: onBridge)
                if let banner = flights.banner {
                    FlightBannerView(banner: banner) { flights.banner = nil }
                }
                Divider()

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

                Divider()
                ChartStripView(
                    flights: flights, compact: false, onSlotRequest: onSlotRequest, onLibrary: onOpenLibrary)
            }
            .background(Color(uiColor: .systemBackground))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .sheet(item: $presentedSheet, onDismiss: presentPendingCalibration) { sheet in
            switch sheet {
            case .details:
                contextPane
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            case .editProcedure(let chart):
                ChartProcedureAssociationEditor(
                    model: model,
                    chart: chart,
                    onClose: closeProcedureEditor
                )
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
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

    private func workspaceHeader(showsContextPane: Bool) -> some View {
        HStack(spacing: 12) {
            Button {
                flights.close()
            } label: {
                Label(FlightText.flights, systemImage: "chevron.left")
                    .lineLimit(1)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            .fixedSize()

            if let flight = flights.flight {
                FlightIdentityView(flight: flight)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Spacer(minLength: 8)
            }

            BridgeReadout(bridge: bridge, onOpen: onBridge)
                .fixedSize()

            Button(action: onDetails) {
                Label(FlightText.details, systemImage: "info.circle")
                    .lineLimit(1)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            .fixedSize()

            if showsContextPane && model.selectedChart != nil {
                Button {
                    isContextPaneVisible.toggle()
                } label: {
                    Image(systemName: "doc.text")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isContextPaneVisible ? "Hide plate details" : "Show plate details")
            } else if model.selectedChart != nil {
                Button {
                    presentedSheet = .details
                } label: {
                    Image(systemName: "doc.text")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Plate details")
            }

            AppearanceMenu()

            if canImport {
                Button(action: onImport) {
                    Label(FlightText.importPDF, systemImage: "plus")
                        .lineLimit(1)
                        .frame(minHeight: 44)
                        .padding(.horizontal, 10)
                }
                .buttonStyle(.bordered)
                .fixedSize()
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 2)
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
