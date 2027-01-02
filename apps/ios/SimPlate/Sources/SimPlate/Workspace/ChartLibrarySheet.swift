import SwiftUI

/// The plates on this device. A row opens its plate, and the button at its end shows the plate's details.
struct ChartLibrarySheet: View {
    @ObservedObject var model: WorkspaceModel
    let onOpen: (LocalChart) -> Void
    let onImport: () -> Void
    let onCalibrate: (LocalChart) -> Void
    let onClose: () -> Void

    @State private var detailChartID: UUID?
    @State private var associationEditorChart: LocalChart?

    var body: some View {
        SheetScaffold("Charts", closeTitle: "Done", onClose: onClose) {
            Group {
                if model.charts.isEmpty {
                    ContentUnavailableView {
                        Label("No plates", systemImage: "doc.text")
                    } actions: {
                        ActionButton("Import PDF", systemImage: "plus", emphasis: .primary, action: onImport)
                    }
                } else {
                    List(model.charts) { chart in
                        row(chart)
                    }
                    .listStyle(.plain)
                }
            }
            .navigationDestination(item: $detailChartID) { id in
                ChartContextPane(
                    chart: model.charts.first { $0.id == id },
                    onEditProcedureAssociation: { associationEditorChart = $0 },
                    calibrations: model.calibrationSummaries[id] ?? [],
                    calibrationPage: model.currentPageNumber,
                    // Calibration applies to the page on screen, so only the open plate offers it.
                    onCalibrate: id == model.selectedChartID ? onCalibrate : nil
                )
                .navigationBarTitleDisplayMode(.inline)
            }
            .sheet(item: $associationEditorChart) { chart in
                ChartProcedureAssociationEditor(
                    model: model,
                    chart: chart,
                    onClose: { associationEditorChart = nil }
                )
                .entrySheet()
            }
        }
        .browseSheet()
    }

    private func row(_ chart: LocalChart) -> some View {
        let isOpen = model.selectedChartID == chart.id
        return HStack(spacing: 12) {
            Button {
                onOpen(chart)
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(chart.displayName)
                        .font(.body.weight(isOpen ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(chart.byteCount, format: .byteCount(style: .file))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, minHeight: DesignMetrics.minTapTarget, alignment: .leading)
                .contentShape(Rectangle())
                .accessibilityElement(children: .combine)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isOpen ? [.isSelected] : [])

            // A button, not a `NavigationLink`, which would take over half of the row.
            IconButton("Details for \(chart.displayName)", systemImage: "info.circle") {
                detailChartID = chart.id
            }
            .buttonStyle(.borderless)
        }
        .listRowBackground(isOpen ? Color.selectionFill : nil)
    }
}
