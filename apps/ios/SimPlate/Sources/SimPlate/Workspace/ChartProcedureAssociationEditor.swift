import SwiftUI

struct ChartProcedureAssociationEditor: View {
    @ObservedObject var model: WorkspaceModel
    let chart: LocalChart
    let onClose: () -> Void

    @State private var airportICAO: String
    @State private var procedureLabel: String
    @State private var errorMessage: String?
    @State private var isSaving = false
    @State private var isRemoveConfirmationPresented = false

    init(model: WorkspaceModel, chart: LocalChart, onClose: @escaping () -> Void) {
        self.model = model
        self.chart = chart
        self.onClose = onClose
        _airportICAO = State(initialValue: chart.procedureAssociation?.airportICAO ?? "")
        _procedureLabel = State(initialValue: chart.procedureAssociation?.procedureLabel ?? "")
    }

    private var isEditing: Bool {
        chart.procedureAssociation != nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(chart.displayName)
                        .font(.headline)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Airport ICAO")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        TextField("", text: $airportICAO)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .keyboardType(.asciiCapable)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityLabel("Airport ICAO")
                            .accessibilityIdentifier("procedure-airport-icao")
                            .onChange(of: airportICAO) { _, _ in errorMessage = nil }
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Procedure label")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        TextField("", text: $procedureLabel)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .textFieldStyle(.roundedBorder)
                            .accessibilityLabel("Procedure label")
                            .accessibilityIdentifier("procedure-label")
                            .onChange(of: procedureLabel) { _, _ in errorMessage = nil }
                    }
                }

                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.circle")
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                if isEditing {
                    Section {
                        Button("Remove link", role: .destructive) {
                            isRemoveConfirmationPresented = true
                        }
                        .disabled(isSaving)
                    }
                }
            }
            .navigationTitle(isEditing ? "Edit procedure link" : "Link procedure")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel", action: onClose)
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Save") {
                        Task { await saveAssociation() }
                    }
                    .disabled(isSaving)
                }
            }
            .confirmationDialog(
                "Remove procedure link?",
                isPresented: $isRemoveConfirmationPresented,
                titleVisibility: .visible
            ) {
                Button("Remove link", role: .destructive) {
                    Task { await removeAssociation() }
                }
                Button("Cancel", role: .cancel) { }
            }
        }
        .interactiveDismissDisabled(isSaving)
    }

    @MainActor
    private func saveAssociation() async {
        guard !isSaving else { return }
        errorMessage = nil
        isSaving = true
        defer { isSaving = false }

        do {
            let association = try ChartProcedureAssociation(
                airportICAO: airportICAO,
                procedureLabel: procedureLabel
            )
            try await model.setProcedureAssociation(
                airportICAO: association.airportICAO,
                procedureLabel: association.procedureLabel,
                for: chart.id
            )
            onClose()
        } catch {
            errorMessage = associationMessage(for: error)
        }
    }

    @MainActor
    private func removeAssociation() async {
        guard !isSaving else { return }
        errorMessage = nil
        isSaving = true
        defer { isSaving = false }

        do {
            try await model.removeProcedureAssociation(for: chart.id)
            onClose()
        } catch {
            errorMessage = associationMessage(for: error)
        }
    }

    private func associationMessage(for error: Error) -> String {
        guard let libraryError = error as? ChartLibraryError else {
            return "The procedure link couldn’t be saved. Try again."
        }

        switch libraryError {
        case .invalidAirportICAO:
            return "Enter a four-letter ICAO airport code."
        case .invalidProcedureLabel:
            return "Enter a procedure label on one line, up to 120 characters."
        case .chartNotFound:
            return "This plate is no longer available on this device."
        default:
            return "The procedure link couldn’t be saved. Try again."
        }
    }
}
