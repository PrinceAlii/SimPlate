import Foundation
import SimPlateCore

/// Authored strings for SimBridge pairing and live telemetry. State wording that the contract defines (live, paused, stale,
/// simulator disconnected, SimBridge unreachable) comes from `AuthoredMessages`. Errors come from the error contract through
/// `AuthoredMessages.message(for:)`. `BridgeTextTests` runs the copy lint over every entry.
enum BridgeText {
    // MARK: Status

    static let bridge = "SimBridge"
    static let notPaired = "Not paired"
    static let pairing = "Pairing"
    static let connecting = "Connecting"
    /// The link is up and no snapshot has arrived. The bridge is reachable and nothing is known about the simulator.
    static let awaitingData = "Connected, waiting for data"
    /// A short status for a pairing that SimBridge no longer accepts. The sheet says which and offers the action.
    static let pairingNeeded = "Pairing needed"

    // MARK: Pairing

    static let scanQR = "Scan QR code"
    static let enterCode = "Enter code manually"
    static let computerAddress = "Computer address"
    static let pairingCode = "Pairing code"
    static let pair = "Pair"
    static let contacting = "Contacting SimBridge"
    static let confirmHeading = "Confirm in SimBridge"
    static let confirmBody = "Approve this device in SimBridge when it shows the same code."
    static let cancel = "Cancel"
    static let done = "Done"
    static let addressInvalid = "Enter the computer’s address, such as 192.168.1.20."
    static let codeInvalid = "Enter the 8-character code shown in SimBridge."
    static let notPairingCode = "This QR code is not from SimBridge."
    static let unreachableHelp =
        "Check the address, that SimBridge is running, and that SimPlate can use the local network."
    static let saveFailed = "SimPlate could not save the pairing on this device."
    static let cameraOff = "Camera access is off"
    static let cameraUnavailable = "No camera available"
    static let scanningLabel = "Camera view for scanning the SimBridge QR code"

    // MARK: Connection

    static let status = "Status"
    static let simulator = "Simulator"
    static let computer = "Computer"
    static let deviceName = "Device name"
    static let reconnect = "Reconnect"
    static let unpair = "Unpair"
    static let unpairTitle = "Unpair from SimBridge?"
    static let unpairBody =
        "This device stops receiving aircraft data. SimBridge keeps listing it until you remove it there."
    static let manage = "Pairing and connection"

    // MARK: Telemetry

    static let position = "Position"
    static let altitude = "Altitude"
    static let heading = "Heading"
    static let track = "Track"
    static let groundSpeed = "Ground speed"
    static let verticalSpeed = "Vertical speed"
    static let positionAge = "Position age"
    static let outsideCalibratedArea = "Aircraft is outside the calibrated area"
    static let pageNotCalibrated = "This page is not calibrated"
    static let aircraft = "Aircraft"

    static func simulatorName(_ simulator: BridgeTelemetrySnapshot.Simulator) -> String {
        switch simulator {
        case .msfs2020: "MSFS 2020"
        case .msfs2024: "MSFS 2024"
        }
    }

    // MARK: Values

    static func latitude(_ degrees: Double) -> String {
        "\(coordinate(abs(degrees)))° \(degrees < 0 ? "S" : "N")"
    }

    static func longitude(_ degrees: Double) -> String {
        "\(coordinate(abs(degrees)))° \(degrees < 0 ? "W" : "E")"
    }

    private static func coordinate(_ degrees: Double) -> String {
        String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), degrees)
    }

    static func altitude(_ feet: Double) -> String {
        "\(Int(feet.rounded()).formatted()) ft"
    }

    static func bearing(_ degrees: Double) -> String {
        "\(Int(degrees.rounded()) % 360)° true"
    }

    static func speed(_ knots: Double) -> String {
        "\(Int(knots.rounded()).formatted()) kt"
    }

    static func verticalSpeed(_ feetPerMinute: Double) -> String {
        "\(Int(feetPerMinute.rounded()).formatted()) fpm"
    }

    static func age(seconds: Int) -> String {
        "\(seconds) s"
    }

    /// The accessible name of the aircraft marker on a plate.
    static func markerLabel(heading: Double?) -> String {
        guard let heading else { return "Aircraft position" }
        return "Aircraft position, heading \(Int(heading.rounded()) % 360) degrees true"
    }

    /// Every fixed string, for the copy lint test.
    static var allFixed: [String] {
        [
            bridge, notPaired, pairing, connecting, awaitingData, pairingNeeded, scanQR, enterCode, computerAddress,
            pairingCode, pair, contacting, confirmHeading, confirmBody, cancel, done, addressInvalid, codeInvalid,
            notPairingCode, unreachableHelp, saveFailed, cameraOff, cameraUnavailable, scanningLabel, status, simulator,
            computer, deviceName, reconnect, unpair, unpairTitle, unpairBody, manage, position, altitude, heading,
            track, groundSpeed, verticalSpeed, positionAge, outsideCalibratedArea, pageNotCalibrated, aircraft,
            simulatorName(.msfs2020), simulatorName(.msfs2024),
        ]
    }
}
