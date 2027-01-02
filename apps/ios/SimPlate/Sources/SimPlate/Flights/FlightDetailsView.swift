import SimPlateCore
import SwiftUI

/// Route, runway and procedure choices with their history, cycles and notes for the open flight.
struct FlightDetailsView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    @ObservedObject var bridge: BridgeConnectionModel
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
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
                .navigationTitle(FlightText.flightDetails)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(FlightText.done, action: onClose)
                    }
                }
            }
        }
    }

    private func routeSection(_ flight: Flight) -> some View {
        Section(FlightText.route) {
            row(FlightText.source, FlightText.routeSource(flight.route.source))
            row(FlightText.departure, flight.route.departure)
            row(FlightText.destination, flight.route.destination)
            if let alternates = flight.route.alternates, !alternates.isEmpty {
                row(FlightText.alternatesLabel, alternates.joined(separator: ", "))
            }
            if let waypoints = flight.route.waypoints {
                row(FlightText.waypoints, waypoints.count.formatted())
            }
            if flight.route.source != .manual, let imported = flight.route.importedAt,
                let date = InstantParser.epochMilliseconds(imported).map({
                    Date(timeIntervalSince1970: Double($0) / 1000)
                })
            {
                row(FlightText.imported, date.formatted(date: .abbreviated, time: .shortened))
            }
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        LabeledContent(label) {
            Text(value).multilineTextAlignment(.trailing)
        }
        .accessibilityElement(children: .combine)
    }

    private struct ChoiceRow: View {
        @ObservedObject var flights: FlightWorkspaceModel
        let key: ChoiceKey
        let choice: RevisionedChoice?
        @State private var draft = ""
        @State private var error: String?

        private var label: String { FlightText.choiceLabel(key) }
        private var isRunway: Bool { key == .departureRunway || key == .arrivalRunway }

        private var history: [ChoiceHistoryEntry] {
            Array((choice?.history ?? []).filter { $0.rev != choice?.rev }.reversed().prefix(5))
        }

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                Text(label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                HStack(spacing: 8) {
                    TextField("", text: $draft)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(isRunway ? .characters : .never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit(submit)
                        .frame(minHeight: 44)
                        .accessibilityLabel(label)
                    Button(FlightText.set, action: submit)
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                        .accessibilityLabel(FlightText.setChoice(label))
                }
                if let error {
                    Label(error, systemImage: "exclamationmark.circle")
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !history.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(history, id: \.rev) { entry in
                            HStack(spacing: 8) {
                                Text(entry.value).font(.subheadline.weight(.medium))
                                if let date = InstantParser.epochMilliseconds(entry.at).map({
                                    Date(timeIntervalSince1970: Double($0) / 1000)
                                }) {
                                    Text(date.formatted(date: .abbreviated, time: .shortened))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 0)
                                if entry.value != choice?.value {
                                    Button(FlightText.restore) { flights.restoreChoice(key, fromRev: entry.rev) }
                                        .buttonStyle(.bordered)
                                        .frame(minHeight: 44)
                                        .accessibilityLabel(FlightText.restoreChoice(entry.value, for: label))
                                }
                            }
                            .frame(minHeight: 44)
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(FlightText.earlierValues(label))
                }
            }
            .onAppear { draft = choice?.value ?? "" }
            // A restore, or a change from another place, updates the value shown in the field.
            .onChange(of: choice?.rev) { _, _ in
                draft = choice?.value ?? ""
                error = nil
            }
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
                    VStack(alignment: .leading, spacing: 6) {
                        Text(FlightText.cycleLabel(name))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        TextField("2613", text: binding(name))
                            .textFieldStyle(.roundedBorder)
                            .keyboardType(.numberPad)
                            .autocorrectionDisabled()
                            .frame(minHeight: 44)
                            .accessibilityLabel(FlightText.cycleLabel(name))
                            .onSubmit { commit(name) }
                            .onChange(of: drafts[name] ?? "") { _, new in
                                // Commit as soon as a whole cycle is typed, and when the field is emptied.
                                if new.count == 4 || new.isEmpty { commit(name) }
                            }
                        if let message = errors[name] {
                            Label(message, systemImage: "exclamationmark.circle")
                                .font(.footnote)
                                .foregroundStyle(.red)
                        }
                    }
                }
                let statements = comparison.pairs.compactMap(FlightText.cycleStatement)
                if !statements.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(statements, id: \.self) { statement in
                            Label(statement, systemImage: "exclamationmark.triangle")
                                .font(.subheadline)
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
