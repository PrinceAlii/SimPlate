import SimPlateCore
import SwiftUI

/// Route, runway and procedure choices with their history, cycles and notes for the open flight.
struct FlightDetailsView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    @ObservedObject var bridge: BridgeConnectionModel
    let onClose: () -> Void

    var body: some View {
        SheetScaffold(FlightText.flightDetails, closeTitle: FlightText.done, onClose: onClose) {
            if let flight = flights.flight {
                Form {
                    routeSection(flight)
                    BridgeDetailsSection(bridge: bridge)
                    Section(FlightText.runwaysAndProcedures) {
                        ForEach(ChoiceKey.allCases, id: \.self) { key in
                            ChoiceRow(flights: flights, key: key, choice: flight.choices?[key])
                        }
                    }
                    CyclesSection(flights: flights, flight: flight)
                    NotesSection(flights: flights, notes: flight.notes ?? "")
                }
            }
        }
    }

    private func routeSection(_ flight: Flight) -> some View {
        Section(FlightText.route) {
            InfoRow(FlightText.source, FlightText.routeSource(flight.route.source))
            InfoRow(FlightText.departure, flight.route.departure)
            InfoRow(FlightText.destination, flight.route.destination)
            if let alternates = flight.route.alternates, !alternates.isEmpty {
                InfoRow(FlightText.alternatesLabel, alternates.joined(separator: ", "))
            }
            if let waypoints = flight.route.waypoints {
                InfoRow(FlightText.waypoints, waypoints.count.formatted())
            }
            if flight.route.source != .manual, let imported = flight.route.importedAt,
                let date = InstantParser.epochMilliseconds(imported).map({
                    Date(timeIntervalSince1970: Double($0) / 1000)
                })
            {
                InfoRow(FlightText.imported, date.formatted(date: .abbreviated, time: .shortened))
            }
        }
    }

    private struct ChoiceRow: View {
        @ObservedObject var flights: FlightWorkspaceModel
        let key: ChoiceKey
        let choice: RevisionedChoice?
        @State private var draft = ""
        @State private var error: String?
        @Environment(\.dynamicTypeSize) private var dynamicTypeSize

        private var label: String { FlightText.choiceLabel(key) }
        private var isRunway: Bool { key == .departureRunway || key == .arrivalRunway }

        private var history: [ChoiceHistoryEntry] {
            Array((choice?.history ?? []).filter { $0.rev != choice?.rev }.reversed().prefix(5))
        }

        var body: some View {
            VStack(alignment: .leading, spacing: DesignMetrics.fieldSpacing) {
                LabeledField(label, problem: error) {
                    HStack(spacing: 8) {
                        TextField("", text: $draft)
                            .textInputAutocapitalization(isRunway ? .characters : .never)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .onSubmit(submit)
                            .accessibilityLabel(label)
                        ActionButton(FlightText.set, action: submit)
                            .accessibilityLabel(FlightText.setChoice(label))
                    }
                }
                if !history.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(history, id: \.rev) { entry in
                            historyRow(entry)
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(FlightText.earlierValues(label))
                }
            }
            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            .onAppear { draft = choice?.value ?? "" }
            // A restore, or a change from another place, updates the value shown in the field.
            .onChange(of: choice?.rev) { _, _ in
                draft = choice?.value ?? ""
                error = nil
            }
        }

        /// An earlier value, when it was set, and Restore. Large text puts Restore on its own line, so its word
        /// is never broken.
        private func historyRow(_ entry: ChoiceHistoryEntry) -> some View {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
            let date = InstantParser.epochMilliseconds(entry.at).map {
                Date(timeIntervalSince1970: Double($0) / 1000)
            }
            return layout {
                Text(entry.value).font(.subheadline.weight(.medium))
                if let date {
                    Text(date.formatted(date: .abbreviated, time: .shortened))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }
                if entry.value != choice?.value {
                    ActionButton(FlightText.restore) { flights.restoreChoice(key, fromRev: entry.rev) }
                        .accessibilityLabel(FlightText.restoreChoice(entry.value, for: label))
                }
            }
            .frame(maxWidth: .infinity, minHeight: DesignMetrics.minTapTarget, alignment: .leading)
        }

        private func submit() {
            if let problem = flights.setChoice(key, to: draft) {
                error = problem == .runwayInvalid ? FlightText.runwayInvalid : FlightText.valueEmpty
                return
            }
            error = nil
            draft = choice?.value ?? draft
        }
    }

    private struct CyclesSection: View {
        @ObservedObject var flights: FlightWorkspaceModel
        let flight: Flight
        @State private var drafts: [CycleName: String] = [:]
        @State private var errors: [CycleName: String] = [:]

        var body: some View {
            let comparison = flight.compareCycles()
            Section(FlightText.cycles) {
                ForEach(CycleName.allCases, id: \.self) { name in
                    LabeledField(FlightText.cycleLabel(name), problem: errors[name]) {
                        TextField("2613", text: binding(name))
                            .keyboardType(.numberPad)
                            .autocorrectionDisabled()
                            .accessibilityLabel(FlightText.cycleLabel(name))
                            .onSubmit { commit(name) }
                            .onChange(of: drafts[name] ?? "") { _, new in
                                // Commit as soon as a whole cycle is typed, and when the field is emptied.
                                if new.count == 4 || new.isEmpty { commit(name) }
                            }
                    }
                }
                let statements = comparison.pairs.compactMap(FlightText.cycleStatement)
                if !statements.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(statements, id: \.self) { statement in
                            Label(statement, systemImage: "exclamationmark.triangle")
                                .font(.subheadline)
                                .foregroundStyle(Color.caution)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(FlightText.cycleMismatch)
                } else if comparison.pairs.contains(where: { $0.relation == .same }) {
                    Label(FlightText.cyclesMatch, systemImage: "checkmark.circle")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .onAppear {
                for name in CycleName.allCases { drafts[name] = flight.cycles?[name] ?? "" }
            }
        }

        private func binding(_ name: CycleName) -> Binding<String> {
            Binding(
                get: { drafts[name] ?? "" },
                set: {
                    drafts[name] = String($0.filter(\.isASCII).prefix(4))
                    errors[name] = nil
                })
        }

        private func commit(_ name: CycleName) {
            let text = drafts[name] ?? ""
            if flights.setCycle(name, to: text) != nil {
                errors[name] = FlightText.cycleInvalid
            } else {
                errors[name] = nil
            }
        }
    }

    private struct NotesSection: View {
        @ObservedObject var flights: FlightWorkspaceModel
        let notes: String
        @State private var draft = ""

        var body: some View {
            Section(FlightText.notes) {
                TextEditor(text: $draft)
                    .frame(minHeight: 120)
                    .accessibilityLabel(FlightText.notes)
                    // Saves a moment after typing stops, and again when the sheet closes.
                    .task(id: draft) {
                        try? await Task.sleep(for: .milliseconds(400))
                        if !Task.isCancelled { flights.setNotes(draft) }
                    }
            }
            .onAppear { draft = notes }
            .onDisappear { flights.setNotes(draft) }
        }
    }
}
