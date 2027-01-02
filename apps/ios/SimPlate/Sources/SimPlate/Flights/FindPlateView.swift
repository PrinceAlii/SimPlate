import SimPlateCore
import SwiftUI

/// The plates on this device, with the ones the file name supports for this slot first. Choosing a row links it.
struct FindPlateView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    let slot: PinRef
    let onImport: () -> Void
    let onClose: () -> Void
    @State private var query = ""

    private var rows: [(chart: LocalChart, suggested: Bool)] {
        guard let flight = flights.flight else { return [] }
        let matching = flights.charts.charts.filter {
            query.isEmpty || $0.displayName.localizedCaseInsensitiveContains(query)
                || $0.originalFilename.localizedCaseInsensitiveContains(query)
        }
        let marked = matching.map {
            (chart: $0, suggested: FlightSlotLinking.filename($0.originalFilename, suggests: slot, in: flight))
        }
        // A stable sort: suggested rows first, then the library's own order.
        return marked.filter(\.suggested) + marked.filter { !$0.suggested }
    }

    var body: some View {
        NavigationStack {
            Group {
                if flights.charts.charts.isEmpty {
                    ContentUnavailableView {
                        Label(FlightText.noImportedPDFs, systemImage: "doc.text")
                    } actions: {
                        Button(action: onImport) {
                            Text(FlightText.importPDF).frame(minHeight: 44).padding(.horizontal, 8)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                } else if rows.isEmpty {
                    ContentUnavailableView(FlightText.noPDFsMatch, systemImage: "magnifyingglass")
                } else {
                    List {
                        Section {
                            ForEach(rows, id: \.chart.id) { row in
                                Button {
                                    Task {
                                        await flights.link(row.chart, to: slot)
                                        onClose()
                                    }
                                } label: {
                                    rowLabel(row.chart, suggested: row.suggested)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(FlightText.link(row.chart.displayName, to: slot.slotLabel))
                            }
                        } header: {
                            Text(slot.slotLabel).font(.headline).foregroundStyle(.primary).textCase(nil)
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle(FlightText.findPlateTitle)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: FlightText.searchLibrary)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(FlightText.importPDF, action: onImport)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(FlightText.cancel, action: onClose)
                }
            }
        }
    }

    private func rowLabel(_ chart: LocalChart, suggested: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(chart.displayName)
                .font(.body)
                .foregroundStyle(.primary)
                .lineLimit(2)
            HStack(spacing: 8) {
                if chart.pageCount > 0 { Text(FlightText.pages(chart.pageCount)) }
                if suggested {
                    Label(FlightText.suggestedMatch, systemImage: "checkmark.circle")
                        .fontWeight(.semibold)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }
}
