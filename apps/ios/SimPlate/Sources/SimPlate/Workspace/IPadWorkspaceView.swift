import SwiftUI

struct IPadWorkspaceView<PlateContent: View>: View {
    @ObservedObject var model: WorkspaceModel
    let canImport: Bool
    let onImport: () -> Void
    let onOpenLibrary: () -> Void
    @State private var isContextPaneVisible = true
    @State private var presentedSheet: IPadSheet?
    @State private var returnToDetailsAfterEdit = false
    @State private var calibrationRequest: ChartCalibrationRequest?
    @State private var pendingCalibrationRequest: ChartCalibrationRequest?

    private let plateContent: () -> PlateContent

    init(
        model: WorkspaceModel,
        canImport: Bool,
        onImport: @escaping () -> Void,
        onOpenLibrary: @escaping () -> Void,
        @ViewBuilder plateContent: @escaping () -> PlateContent
    ) {
        self.model = model
        self.canImport = canImport
        self.onImport = onImport
        self.onOpenLibrary = onOpenLibrary
        self.plateContent = plateContent
    }

    var body: some View {
        GeometryReader { geometry in
            let showsContextPane = geometry.size.width >= 820 && geometry.size.width > geometry.size.height

            VStack(spacing: 0) {
                workspaceHeader(showsContextPane: showsContextPane)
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

                if !model.charts.isEmpty {
                    Divider()
                    chartShortcuts
                }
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
            Text("SimPlate")
                .font(.title2.weight(.semibold))
                .foregroundStyle(.primary)
                .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 8)

            if showsContextPane && model.selectedChart != nil {
                Button {
                    isContextPaneVisible.toggle()
                } label: {
                    Image(systemName: "info.circle")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isContextPaneVisible ? "Hide plate details" : "Show plate details")
            } else if model.selectedChart != nil {
                Button {
                    presentedSheet = .details
                } label: {
                    Image(systemName: "info.circle")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Plate details")
            }

            if canImport {
                Button(action: onImport) {
                    Label("Import PDF", systemImage: "plus")
                        .frame(minHeight: 44)
                        .padding(.horizontal, 10)
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
    }

    private var chartShortcuts: some View {
        HStack(spacing: 12) {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(model.charts) { chart in
                        chartShortcut(chart)
                    }
                }
                .padding(.vertical, 6)
            }
            .scrollIndicators(.visible)
            .accessibilityElement(children: .contain)

            Button(action: onOpenLibrary) {
                Label("Chart library", systemImage: "books.vertical")
                    .frame(minHeight: 44)
                    .padding(.horizontal, 8)
            }
            .buttonStyle(.bordered)
            .fixedSize()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
        .background(Color(uiColor: .secondarySystemGroupedBackground))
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

    private func chartShortcut(_ chart: LocalChart) -> some View {
        let isSelected = model.selectedChartID == chart.id
        return Button {
            Task { await model.select(chart) }
        } label: {
            Text(chart.displayName)
                .font(.subheadline.weight(isSelected ? .semibold : .regular))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background {
                    RoundedRectangle(cornerRadius: 8)
                        .fill(isSelected ? Color.accentColor.opacity(0.16) : Color(uiColor: .secondarySystemBackground))
                }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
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
