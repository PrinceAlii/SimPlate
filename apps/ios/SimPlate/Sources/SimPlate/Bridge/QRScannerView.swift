import AVFoundation
import SimPlateCore
import SwiftUI
import UIKit

/// Scans the QR code SimBridge shows. Without a camera, or without permission, it says so and offers the typed code.
/// The simulator has no camera, so this screen's camera path runs only on a device.
struct QRScannerScreen: View {
    @ObservedObject var bridge: BridgeConnectionModel
    @Environment(\.openURL) private var openURL
    @State private var access = Access.checking
    @State private var notice: String?

    private enum Access {
        case checking, granted, denied, unavailable
    }

    var body: some View {
        Group {
            switch access {
            case .checking:
                Color(uiColor: .systemBackground)
            case .granted:
                ZStack(alignment: .bottom) {
                    QRCameraView { text in
                        if !bridge.pair(scanned: text) { notice = BridgeText.notPairingCode }
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .accessibilityLabel(BridgeText.scanningLabel)
                    if let notice {
                        Text(notice)
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
                            .padding(.bottom, 24)
                            .accessibilityIdentifier("scan-notice")
                            .task(id: notice) {
                                try? await Task.sleep(for: .seconds(3))
                                self.notice = nil
                            }
                    }
                }
            case .denied:
                unavailable(
                    title: BridgeText.cameraOff, symbol: "camera.fill",
                    action: (AuthoredMessages.label(for: .openSettings) ?? "Open settings", openSettings))
            case .unavailable:
                unavailable(title: BridgeText.cameraUnavailable, symbol: "camera.fill", action: nil)
            }
        }
        .navigationTitle(BridgeText.scanQR)
        .navigationBarTitleDisplayMode(.inline)
        .task { await determineAccess() }
        #if DEBUG && targetEnvironment(simulator)
            .task { await injectTestInvite() }
        #endif
    }

    private func unavailable(title: String, symbol: String, action: (String, () -> Void)?) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: symbol)
        } actions: {
            if let action {
                Button(action: action.1) { Text(action.0).frame(minHeight: 44).padding(.horizontal, 8) }
                    .buttonStyle(.borderedProminent)
            }
            NavigationLink {
                ManualPairingView(bridge: bridge)
            } label: {
                Text(BridgeText.enterCode).frame(minHeight: 44).padding(.horizontal, 8)
            }
            .buttonStyle(.bordered)
        }
        .accessibilityIdentifier("scanner-unavailable")
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    }

    private func determineAccess() async {
        guard AVCaptureDevice.default(for: .video) != nil else {
            access = .unavailable
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: access = .granted
        case .notDetermined: access = await AVCaptureDevice.requestAccess(for: .video) ? .granted : .denied
        default: access = .denied
        }
    }

    #if DEBUG && targetEnvironment(simulator)
        /// The simulator cannot scan. For the end-to-end check against a real host, a test can launch the app with the text a
        /// QR code would carry in `SIMPLATE_TEST_INVITE`. It is handled as a scanned code once this screen is open. Not built
        /// for devices or release builds.
        private func injectTestInvite() async {
            guard let text = ProcessInfo.processInfo.environment["SIMPLATE_TEST_INVITE"], !text.isEmpty else { return }
            _ = bridge.pair(scanned: text)
        }
    #endif
}

/// The camera preview and the metadata output that reads QR codes. Each code is reported once a second at most.
private struct QRCameraView: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> QRCameraController {
        let controller = QRCameraController()
        controller.onCode = onCode
        return controller
    }

    func updateUIViewController(_ controller: QRCameraController, context: Context) {
        controller.onCode = onCode
    }
}

private final class QRCameraController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "simplate.qr-scanner")
    private var preview: AVCaptureVideoPreviewLayer?
    private var lastCode: String?
    private var lastAt = Date.distantPast

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input)
        else { return }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        preview = layer
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let session = session
        queue.async { if !session.isRunning { session.startRunning() } }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        let session = session
        queue.async { if session.isRunning { session.stopRunning() } }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection
    ) {
        guard let code = objects.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first else {
            return
        }
        // The same code stays in view for many frames.
        if code == lastCode, Date().timeIntervalSince(lastAt) < 1 { return }
        lastCode = code
        lastAt = Date()
        onCode?(code)
    }
}
