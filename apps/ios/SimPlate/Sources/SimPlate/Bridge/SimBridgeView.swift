import SimPlateCore
import SwiftUI

/// The SimBridge sheet: pair with a computer, see the connection, reconnect and unpair.
struct SimBridgeSheet: View {
    @ObservedObject var bridge: BridgeConnectionModel
    let onClose: () -> Void

    var body: some View {
        SheetScaffold(BridgeText.bridge, closeTitle: BridgeText.done, onClose: onClose) {
            SimBridgeView(bridge: bridge)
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
            case .scan: QRScannerScreen(bridge: bridge) { self.method = .manual }
            case .manual: ManualPairingView(bridge: bridge)
            }
        }
        // A scanned request is confirmed on this view, so the scanner closes. Manual entry stays open while it
        // pairs, so a failure leaves the typed address and code there to correct.
        .onChange(of: bridge.phase) { _, phase in
            switch phase {
            case .pairing: if method == .scan { method = nil }
            case .paired: method = nil
            case .unpaired: break
            }
        }
    }

    // MARK: Not paired

    private var unpaired: some View {
        Form {
            Section {
                Button {
                    method = .scan
                } label: {
                    Label(BridgeText.scanQR, systemImage: "qrcode.viewfinder").frame(
                        minHeight: DesignMetrics.minTapTarget)
                }
                .accessibilityIdentifier("bridge-scan")
                Button {
                    method = .manual
                } label: {
                    Label(BridgeText.enterCode, systemImage: "keyboard").frame(minHeight: DesignMetrics.minTapTarget)
                }
                .accessibilityIdentifier("bridge-manual")
            }
            PairingProblemSection(bridge: bridge)
        }
    }

    // MARK: Paired

    private var paired: some View {
        let readout = bridge.readout
        return Form {
            if let issue = bridge.issue {
                Section {
                    Label(AuthoredMessages.message(for: issue.errorCode), systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(Color.problem)
                    Button {
                        bridge.pairAgain()
                    } label: {
                        Text(AuthoredMessages.label(for: issue.remedy) ?? BridgeText.pair).frame(
                            minHeight: DesignMetrics.minTapTarget)
                    }
                    .accessibilityIdentifier("bridge-pair-again")
                }
            } else if bridge.canReconnect {
                Section {
                    Button {
                        bridge.reconnect()
                    } label: {
                        Text(BridgeText.reconnect).frame(minHeight: DesignMetrics.minTapTarget)
                    }
                    .accessibilityIdentifier("bridge-reconnect")
                }
            }
            Section {
                StatusRow(readout: readout)
                if let simulator = bridge.telemetry.snapshot?.simulator, bridge.telemetry.display != nil {
                    InfoRow(BridgeText.simulator, BridgeText.simulatorName(simulator))
                }
                if let record = bridge.record {
                    InfoRow(BridgeText.computer, Self.address(record.endpoint))
                    InfoRow(BridgeText.deviceName, record.deviceName)
                }
            }
            Section {
                Button(role: .destructive) {
                    confirmingUnpair = true
                } label: {
                    Text(BridgeText.unpair).frame(minHeight: DesignMetrics.minTapTarget)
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
            StatusSymbol(tone: readout.tone)
            Text(readout.text).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
        }
        .frame(minHeight: DesignMetrics.minTapTarget)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(BridgeText.status), \(readout.text)")
        .accessibilityIdentifier("bridge-status")
    }
}

/// Why the last pairing did not finish, if it did not.
private struct PairingProblemSection: View {
    @ObservedObject var bridge: BridgeConnectionModel

    var body: some View {
        if let error = bridge.pairingError {
            Section { PairingErrorView(error: error) { bridge.dismissPairingError() } }
        } else if bridge.saveFailed {
            Section {
                ProblemText(BridgeText.saveFailed, systemImage: "exclamationmark.triangle.fill")
            }
        }
    }
}

/// A failed pairing in words, with the action the error contract names.
struct PairingErrorView: View {
    let error: BridgeClientError
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(Self.message(for: error), systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(Color.problem)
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
            ActionButton(BridgeText.cancel, role: .cancel) { bridge.cancelPairing() }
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
        Group {
            if case .pairing(let stage) = bridge.phase {
                PairingProgressView(bridge: bridge, stage: stage)
            } else {
                form
            }
        }
        .navigationTitle(BridgeText.enterCode)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: address) { _, _ in if problem == .address { problem = nil } }
        .onChange(of: code) { _, _ in if problem == .code { problem = nil } }
    }

    private var form: some View {
        Form {
            // Above the fields, where it is seen before the next try.
            PairingProblemSection(bridge: bridge)
            Section {
                LabeledField(
                    BridgeText.computerAddress, problem: problem == .address ? BridgeText.addressInvalid : nil
                ) {
                    TextField("", text: $address)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .focused($focus, equals: .address)
                        .onSubmit { focus = .code }
                        .accessibilityLabel(BridgeText.computerAddress)
                        .accessibilityIdentifier("manual-address")
                }
                LabeledField(BridgeText.pairingCode, problem: problem == .code ? BridgeText.codeInvalid : nil) {
                    TextField("", text: $code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                        .submitLabel(.go)
                        .focused($focus, equals: .code)
                        .onSubmit(submit)
                        .accessibilityLabel(BridgeText.pairingCode)
                        .accessibilityIdentifier("manual-code")
                }
            }
            Section {
                Button(action: submit) {
                    Text(BridgeText.pair).frame(maxWidth: .infinity, minHeight: DesignMetrics.minTapTarget)
                }
                .accessibilityIdentifier("manual-pair")
            }
        }
    }

    private func submit() {
        problem = bridge.pairManually(code: code, address: address)
    }
}
