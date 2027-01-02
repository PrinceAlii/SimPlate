import SimPlateCore
import SwiftUI

/// Starts a flight from typed airports. Problems show beside the field that has them.
struct ManualFlightView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    let onClose: () -> Void

    @State private var departure = ""
    @State private var destination = ""
    @State private var alternates = ""
    @State private var departureError: String?
    @State private var destinationError: String?
    @State private var alternatesError: String?
    @State private var isCreating = false
    @FocusState private var focus: Field?

    private enum Field { case departure, destination, alternates }

    var body: some View {
        NavigationStack {
            Form {
                field(FlightText.departure, text: $departure, error: departureError, id: .departure, prompt: "YSSY")
                field(
                    FlightText.destination, text: $destination, error: destinationError, id: .destination,
                    prompt: "YMML")
                field(
                    FlightText.alternates, text: $alternates, error: alternatesError, id: .alternates,
                    prompt: "YMAV, YSCB")
            }
            .navigationTitle(FlightText.newFlight)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(FlightText.cancel, action: onClose)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(FlightText.createFlight) { Task { await create() } }
                        .disabled(isCreating)
                }
            }
        }
        .interactiveDismissDisabled(isCreating)
    }

    private func field(
        _ label: String, text: Binding<String>, error: String?, id: Field, prompt: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField(prompt, text: text)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .keyboardType(.asciiCapable)
                .textFieldStyle(.roundedBorder)
                .frame(minHeight: 44)
                .focused($focus, equals: id)
                .submitLabel(id == .alternates ? .done : .next)
                .onSubmit { focus = id == .departure ? .destination : id == .destination ? .alternates : nil }
                .accessibilityLabel(label)
                .onChange(of: text.wrappedValue) { _, _ in clearErrors() }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func clearErrors() {
        departureError = nil
        destinationError = nil
        alternatesError = nil
    }

    private func create() async {
        guard !isCreating else { return }
        isCreating = true
        defer { isCreating = false }
        var valid = true
        if FlightEngine.parseICAO(departure) == nil {
            departureError = FlightText.airportInvalid
            valid = false
        }
        if FlightEngine.parseICAO(destination) == nil {
            destinationError = FlightText.airportInvalid
            valid = false
        }
        if FlightEngine.parseICAOList(alternates) == nil {
            alternatesError = FlightText.alternatesInvalid
            valid = false
        }
        guard valid else { return }
        if let message = await flights.createManual(
            departure: departure, destination: destination, alternates: alternates)
        {
            departureError = message
            return
        }
        onClose()
    }
}
