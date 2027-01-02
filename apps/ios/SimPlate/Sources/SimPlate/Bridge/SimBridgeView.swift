import SimPlateCore
import SwiftUI

/// The SimBridge sheet: pair with a computer, see the connection, reconnect and unpair.
struct SimBridgeSheet: View {
    @ObservedObject var bridge: BridgeConnectionModel
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            SimBridgeView(bridge: bridge)
                .navigationTitle(BridgeText.bridge)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(BridgeText.done, action: onClose)
                    }
                }
        }
    }
}

/// What to do next, by state: choose how to pair, confirm a code, or manage the pairing.
struct SimBridgeView: View {
    @ObservedObject var bridge: BridgeConnectionModel
    @State private var confirmingUnpair = false
    @State private var method: Method?

    /// How to pair. The destination belongs to this view, which stays in place while the screen under it changes.
    private enum Method: Hashable { case scan, manual }

    var body: some View {
        Group {
            switch bridge.phase {
            case .unpaired: unpaired
            case .pairing(let stage): PairingProgressView(bridge: bridge, stage: stage)
            case .paired: paired
            }
        }
        .accessibilityIdentifier("simbridge-screen")
        .navigationDestination(item: $method) { method in
            switch method {
            case .scan: QRScannerScreen(bridge: bridge)
            case .manual: ManualPairingView(bridge: bridge)
            }
        }
        // A request that has gone out is confirmed on this view, so the entry screens close.
        .onChange(of: bridge.phase) { _, phase in
            if case .pairing = phase { method = nil }
        }
    }

    // MARK: Not paired

    private var unpaired: some View {
        Form {
            Section {
                Button {
                    method = .scan
                } label: {
                    Label(BridgeText.scanQR, systemImage: "qrcode.viewfinder").frame(minHeight: 44)
                }
                .accessibilityIdentifier("bridge-scan")
                Button {
                    method = .manual
                } label: {
                    Label(BridgeText.enterCode, systemImage: "keyboard").frame(minHeight: 44)
                }
                .accessibilityIdentifier("bridge-manual")
            }
            if let error = bridge.pairingError {
                Section { PairingErrorView(error: error) { bridge.dismissPairingError() } }
            } else if bridge.saveFailed {
                Section {
                    Label(BridgeText.saveFailed, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                }
            }
        }
    }

    // MARK: Paired

    private var paired: some View {
        let readout = bridge.readout
        return Form {
            if let issue = bridge.issue {
                Section {
                    Label(AuthoredMessages.message(for: issue.errorCode), systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                    Button {
                        bridge.pairAgain()
                    } label: {
                        Text(AuthoredMessages.label(for: issue.remedy) ?? BridgeText.pair).frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("bridge-pair-again")
                }
            } else if bridge.canReconnect {
                Section {
                    Button {
                        bridge.reconnect()
                    } label: {
                        Text(BridgeText.reconnect).frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("bridge-reconnect")
                }
            }
            Section {
                StatusRow(readout: readout)
                if let simulator = bridge.telemetry.snapshot?.simulator, bridge.telemetry.display != nil {
                    LabeledContent(BridgeText.simulator, value: BridgeText.simulatorName(simulator))
                }
                if let record = bridge.record {
                    LabeledContent(BridgeText.computer, value: Self.address(record.endpoint))
                    LabeledContent(BridgeText.deviceName, value: record.deviceName)
                }
            }
            Section {
                Button(role: .destructive) {
                    confirmingUnpair = true
                } label: {
                    Text(BridgeText.unpair).frame(minHeight: 44)
                }
                .accessibilityIdentifier("bridge-unpair")
            }
        }
        .confirmationDialog(BridgeText.unpairTitle, isPresented: $confirmingUnpair, titleVisibility: .visible) {
            Button(BridgeText.unpair, role: .destructive) { bridge.unpair() }
            Button(BridgeText.cancel, role: .cancel) {}
        } message: {
            Text(BridgeText.unpairBody)
        }
    }

    /// `192.168.1.20:47651` from the stored endpoint.
    static func address(_ endpoint: URL) -> String {
        let host = endpoint.host ?? endpoint.absoluteString
        guard let port = endpoint.port else { return host }
        return "\(host):\(port)"
    }
}

/// The connection state, with a shape as well as a color.
struct StatusRow: View {
    let readout: BridgeReadoutState

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(BridgeText.status)
            Spacer(minLength: 8)
            Image(systemName: readout.tone.symbol)
                .foregroundStyle(readout.tone.color)
                .imageScale(.small)
                .accessibilityHidden(true)
            Text(readout.text).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(BridgeText.status), \(readout.text)")
        .accessibilityIdentifier("bridge-status")
    }
}

/// A failed pairing in words, with the action the error contract names.
struct PairingErrorView: View {
    let error: BridgeClientError
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(Self.message(for: error), systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .accessibilityIdentifier("pairing-error")
            if error.errorCode == .bridgeUnreachable {
                Text(BridgeText.unreachableHelp).font(.subheadline).foregroundStyle(.secondary)
            }
            if let reference = error.supportReference {
                Text(AuthoredMessages.supportReference(reference)).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    static func message(for error: BridgeClientError) -> String {
        switch error {
        case .invalidInvite(.notJSON), .invalidInvite(.invalidMember): BridgeText.notPairingCode
        default: AuthoredMessages.message(for: error.errorCode)
        }
    }
}

// MARK: Pairing in progress

/// The six digits the pilot compares with SimBridge, or a wait while the request goes out.
struct PairingProgressView: View {
    @ObservedObject var bridge: BridgeConnectionModel
    let stage: BridgeConnectionModel.PairingStage

    var body: some View {
        VStack(spacing: 24) {
            Spacer(minLength: 0)
            switch stage {
            case .contacting:
                ProgressView(BridgeText.contacting)
            case .confirming(let code):
                Text(BridgeText.confirmHeading)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Text(code)
                    .font(.system(size: 48, weight: .semibold, design: .monospaced))
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .accessibilityLabel(code.filter(\.isNumber).map(String.init).joined(separator: " "))
                    .accessibilityIdentifier("pairing-code")
                Text(BridgeText.confirmBody)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Button(role: .cancel) {
                bridge.cancelPairing()
            } label: {
                Text(BridgeText.cancel).frame(minWidth: 120, minHeight: 44)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("pairing-cancel")
            Spacer(minLength: 0)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: Manual pairing

/// The code shown in SimBridge, and the computer's address, because the code does not say where the computer is.
struct ManualPairingView: View {
    @ObservedObject var bridge: BridgeConnectionModel
    @State private var address = ""
    @State private var code = ""
    @State private var problem: BridgeConnectionModel.ManualInputProblem?
    @FocusState private var focus: Field?

    private enum Field { case address, code }

    var body: some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(BridgeText.computerAddress).font(.footnote).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    TextField("", text: $address)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .focused($focus, equals: .address)
                        .onSubmit { focus = .code }
                        .frame(minHeight: 44)
                        .accessibilityLabel(BridgeText.computerAddress)
                        .accessibilityIdentifier("manual-address")
                    if problem == .address {
                        Label(BridgeText.addressInvalid, systemImage: "exclamationmark.circle")
                            .font(.footnote).foregroundStyle(.red)
                    }
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(BridgeText.pairingCode).font(.footnote).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    TextField("", text: $code)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                        .submitLabel(.go)
                        .focused($focus, equals: .code)
                        .onSubmit(submit)
                        .frame(minHeight: 44)
                        .accessibilityLabel(BridgeText.pairingCode)
                        .accessibilityIdentifier("manual-code")
                    if problem == .code {
                        Label(BridgeText.codeInvalid, systemImage: "exclamationmark.circle")
                            .font(.footnote).foregroundStyle(.red)
                    }
                }
            }
            Section {
                Button(action: submit) {
                    Text(BridgeText.pair).frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("manual-pair")
            }
        }
        .navigationTitle(BridgeText.enterCode)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: address) { _, _ in if problem == .address { problem = nil } }
        .onChange(of: code) { _, _ in if problem == .code { problem = nil } }
    }

    private func submit() {
        problem = bridge.pairManually(code: code, address: address)
    }
}
