import UIKit
import XCTest

/// Drives SimBridge pairing and live telemetry in the simulator and saves a screenshot at each state, for the rendered
/// review in `docs/reviews/wp4-pairing`. It needs the library and flights that `ReviewFixtureSeeding` creates and skips
/// unless `TEST_RUNNER_SIMPLATE_REVIEW_DIR` names the folder for screenshots. `TEST_RUNNER_SIMPLATE_REVIEW_CONFIG`
/// prefixes each file name.
///
/// The `testE2E` cases run against a real SimBridge host started with `--developer-control`, and they take their
/// input from the environment (every name below has the `TEST_RUNNER_` prefix on the command line):
/// - `SIMPLATE_E2E_DIR`: a folder shared with the script that plays the pilot at the computer. The test writes the
///   six digits it shows to `device-digits.txt` and waits for the script to write `approved.txt`, as a pilot
///   would approve after comparing the digits.
/// - `SIMPLATE_E2E_ADDRESS` and `SIMPLATE_E2E_MANUAL_CODE`: the computer's address and the code SimBridge shows.
/// - `SIMPLATE_E2E_EXPECT`, `SIMPLATE_E2E_NAME`, `SIMPLATE_E2E_MARKER`: for `testE2EState`.
/// The QR case passes the invite from `invite.txt` in that folder to the app, because the simulator has no camera.
final class WP4PairingUITests: XCTestCase {
    private var app: XCUIApplication!
    private var directory: URL!
    private var config = "run"
    private var environment: [String: String] = [:]
    private let isPad = UIDevice.current.userInterfaceIdiom == .pad

    override func setUpWithError() throws {
        continueAfterFailure = false
        environment = ProcessInfo.processInfo.environment
        guard let path = environment["SIMPLATE_REVIEW_DIR"] else {
            throw XCTSkip("Set TEST_RUNNER_SIMPLATE_REVIEW_DIR to run the rendered review.")
        }
        directory = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        config = environment["SIMPLATE_REVIEW_CONFIG"] ?? config
        if isPad { XCUIDevice.shared.orientation = .landscapeLeft }
        app = XCUIApplication()
        if environment["SIMPLATE_REVIEW_APPEARANCE"] == "dark" {
            app.launchArguments += ["-appearance.setting", "dark"]
        }
        if let text = environment["SIMPLATE_REVIEW_TEXT_SIZE"] {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", text]
        }
        if let folder = environment["SIMPLATE_E2E_DIR"] {
            // The simulator has no camera. The invite text stands in for what the camera would read.
            if let invite = try? String(contentsOfFile: folder + "/invite.txt", encoding: .utf8) {
                app.launchEnvironment["SIMPLATE_TEST_INVITE"] = invite
            }
        }
        app.launchForReview()
    }

    // MARK: Screens that need no host

    func testPairingScreens() throws {
        try openFlight("YSSY to YMML")
        XCTAssertTrue(bridgeReadout.appears(20))
        XCTAssertTrue(bridgeReadout.label.contains("Not paired"), bridgeReadout.label)
        shot("01-workspace-not-paired")

        openBridgeSheet()
        XCTAssertTrue(app.buttons["bridge-scan"].appears(10))
        shot("02-sheet-not-paired")

        app.buttons["bridge-scan"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["scanner-unavailable"].appears(10))
        shot("03-scanner-no-camera")
        app.navigationBars["Scan QR code"].buttons["SimBridge"].tap()

        app.buttons["bridge-manual"].tap()
        XCTAssertTrue(app.textFields["manual-address"].appears(10))
        shot("04-manual-empty")

        tapWhenStill(app.buttons["manual-pair"])
        XCTAssertTrue(
            app.staticTexts["Enter the computer’s address, such as 192.168.1.20."].appears(5))
        shot("05-manual-address-invalid")

        type("127.0.0.1:9", into: "manual-address")
        // On iPad the sheet moves up with the keyboard.
        tapWhenStill(app.buttons["manual-pair"])
        XCTAssertTrue(app.staticTexts["Enter the 8-character code shown in SimBridge."].appears(5))
        shot("06-manual-code-invalid")

        // A closed port: the request fails at once and the screen says so and what to check.
        type("abcd-2345", into: "manual-code")
        tapWhenStill(app.buttons["manual-pair"])
        XCTAssertTrue(app.staticTexts["pairing-error"].appears(30))
        XCTAssertTrue(app.staticTexts["SimPlate cannot reach SimBridge."].exists)
        // The entry screen stays, with what was typed, so the pilot can correct it and try again.
        XCTAssertEqual(app.textFields["manual-address"].value as? String, "127.0.0.1:9")
        XCTAssertEqual((app.textFields["manual-code"].value as? String)?.lowercased(), "abcd-2345")
        shot("07-pairing-unreachable")
    }

    // MARK: End to end against a real host

    func testE2EPairManual() throws {
        try openFlight("YSSY to YMML")
        openBridgeSheet()
        app.buttons["bridge-manual"].tap()
        type(try env("SIMPLATE_E2E_ADDRESS"), into: "manual-address")
        type(try env("SIMPLATE_E2E_MANUAL_CODE"), into: "manual-code")
        shot("10-manual-filled")
        app.buttons["manual-pair"].tap()
        try confirmWithPilot(shotName: "11-confirm-code")
        try waitForLiveInSheet(shotName: "12-paired-live")
    }

    func testE2EPairQR() throws {
        try openFlight("YSSY to YMML")
        openBridgeSheet()
        app.buttons["bridge-scan"].tap()
        // The simulator has no camera. The app reads the invite from the test's file, as if the camera had read the QR
        // code, and the scanner closes onto the six digits.
        try confirmWithPilot(shotName: "21-confirm-code")
        try waitForLiveInSheet(shotName: "22-paired-live")
    }

    /// The open plate is the calibrated Sydney plate and the aircraft is plotted on it.
    func testE2EAircraftOnPlate() throws {
        try openFlight("YSSY to YMML")
        try openLibraryPlate("Synthetic plate Sydney")
        try waitForReadout(contains: "Live")
        Thread.sleep(forTimeInterval: 3)
        shot("30-aircraft-on-plate")
        XCTAssertTrue(marker.waitForExistence(timeout: 20), "aircraft marker")

        app.buttons["Details"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Flight details"].waitForExistence(timeout: 10))
        app.swipeUp()
        shot("31-details-simbridge")
        app.buttons["Done"].tap()
    }

    /// A plate calibrated elsewhere and an uncalibrated plate, with a live aircraft.
    func testE2EAircraftNotOnPlate() throws {
        try openFlight("YSSY to YMML")
        try openLibraryPlate("Synthetic plate calibrated")
        try waitForReadout(contains: "Live")
        XCTAssertTrue(app.staticTexts["Aircraft is outside the calibrated area"].waitForExistence(timeout: 20))
        XCTAssertFalse(marker.exists)
        shot("40-outside-calibrated-area")

        try openLibraryPlate("Synthetic plate")
        XCTAssertTrue(app.staticTexts["This page is not calibrated"].waitForExistence(timeout: 20))
        shot("41-plate-not-calibrated")
    }

    /// Waits for the state text in `SIMPLATE_E2E_EXPECT` and saves a screenshot under `SIMPLATE_E2E_NAME`.
    func testE2EState() throws {
        let expected = try env("SIMPLATE_E2E_EXPECT")
        let name = try env("SIMPLATE_E2E_NAME")
        try openFlight("YSSY to YMML")
        try waitForReadout(contains: expected, timeout: 60)
        Thread.sleep(forTimeInterval: 1)
        switch environment["SIMPLATE_E2E_MARKER"] {
        case "present": XCTAssertTrue(marker.waitForExistence(timeout: 10), "aircraft marker")
        case "absent": XCTAssertFalse(marker.exists, "aircraft marker")
        default: break
        }
        shot(name)
    }

    /// The host is stopped without closing the connection, so the last position ages. Then it runs again.
    func testE2EStaleAndRecover() throws {
        try openFlight("YSSY to YMML")
        try openLibraryPlate("Synthetic plate Sydney")
        try waitForReadout(contains: "Live")
        XCTAssertTrue(marker.waitForExistence(timeout: 20), "aircraft marker while live")
        signal("live-seen")
        try waitForSignal("host-stopped")
        try waitForReadout(contains: "seconds old", timeout: 20)
        XCTAssertFalse(marker.exists, "no aircraft once the position is stale")
        shot("80-stale")
        // From 10 seconds the readings are hidden too.
        Thread.sleep(forTimeInterval: 9)
        shot("81-stale-hidden")
        signal("stale-shot")
        try waitForSignal("host-resumed")
        try waitForReadout(contains: "Live", timeout: 30)
        XCTAssertTrue(marker.waitForExistence(timeout: 20), "aircraft marker again")
        shot("82-recovered")
    }

    /// The simulator side stops while SimBridge stays reachable. The state is the simulator's, not the bridge's.
    func testE2ESimulatorDisconnected() throws {
        try openFlight("YSSY to YMML")
        try waitForReadout(contains: "Live")
        signal("live-seen")
        try waitForReadout(contains: "Simulator disconnected", timeout: 30)
        XCTAssertFalse(marker.exists)
        shot("85-simulator-disconnected")
        openBridgeSheet()
        shot("86-simulator-disconnected-sheet")
        app.buttons["Done"].tap()
        try waitForReadout(contains: "Live", timeout: 60)
        shot("87-simulator-back")
    }

    /// SimBridge is not running when the app starts. It starts later and the pilot reconnects.
    func testE2EReconnect() throws {
        try openFlight("YSSY to YMML")
        try waitForReadout(contains: "SimBridge is unreachable", timeout: 60)
        shot("50-unreachable")
        openBridgeSheet()
        XCTAssertTrue(app.buttons["bridge-reconnect"].waitForExistence(timeout: 10))
        shot("51-unreachable-sheet")
        signal("unreachable-seen")
        try waitForSignal("host-up")
        if app.buttons["bridge-reconnect"].exists { app.buttons["bridge-reconnect"].tap() }
        try waitForLiveInSheet(shotName: "52-reconnected")
    }

    func testE2EPairAgainAfterRevoke() throws {
        try openFlight("YSSY to YMML")
        try waitForReadout(contains: "Pairing needed", timeout: 60)
        openBridgeSheet()
        XCTAssertTrue(app.buttons["bridge-pair-again"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["SimBridge no longer allows this device."].exists)
        shot("60-revoked-sheet")
        app.buttons["bridge-pair-again"].tap()
        XCTAssertTrue(app.buttons["bridge-scan"].waitForExistence(timeout: 10))
        shot("61-pair-again-options")
    }

    func testE2EUnpair() throws {
        try openFlight("YSSY to YMML")
        openBridgeSheet()
        app.buttons["bridge-unpair"].tap()
        shot("70-unpair-confirm")
        // The dialog's button. The row behind it has the same label.
        app.buttons.matching(NSPredicate(format: "label == 'Unpair' AND identifier != 'bridge-unpair'"))
            .firstMatch.tap()
        XCTAssertTrue(app.buttons["bridge-scan"].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()
        XCTAssertTrue(bridgeReadout.label.contains("Not paired"))
        shot("71-unpaired")
    }

    // MARK: Steps

    private var bridgeReadout: XCUIElement { app.buttons["bridge-readout"].firstMatch }

    private var marker: XCUIElement {
        app.descendants(matching: .any)["aircraft-marker"]
    }

    /// A file in the shared folder that tells the script at the computer what the test has seen.
    private func signal(_ name: String) {
        guard let folder = environment["SIMPLATE_E2E_DIR"] else { return }
        try? name.write(toFile: folder + "/" + name + ".txt", atomically: true, encoding: .utf8)
    }

    private func waitForSignal(_ name: String, timeout: TimeInterval = 120) throws {
        let folder = try env("SIMPLATE_E2E_DIR")
        let path = folder + "/" + name + ".txt"
        let deadline = Date().addingTimeInterval(timeout)
        while !FileManager.default.fileExists(atPath: path), Date() < deadline { Thread.sleep(forTimeInterval: 0.3) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: path), name)
    }

    private func env(_ key: String) throws -> String {
        guard let value = environment[key], !value.isEmpty else { throw XCTSkip("Set TEST_RUNNER_\(key).") }
        return value
    }

    private func openFlight(_ title: String) throws {
        app.openReviewFlight(title, fromList: true)
    }

    private func openBridgeSheet() {
        XCTAssertTrue(bridgeReadout.appears(20))
        bridgeReadout.tap()
        if !app.navigationBars["SimBridge"].appears(10) { shot("debug-no-sheet") }
        XCTAssertTrue(app.navigationBars["SimBridge"].exists)
        app.navigationBars["SimBridge"].waitUntilStill()
    }

    private func tapWhenStill(_ element: XCUIElement) {
        element.waitUntilStill()
        element.tap()
    }

    private func openLibraryPlate(_ name: String) throws {
        app.buttons["Library"].tap()
        // A row reads as the plate name and its size. A longer name that starts the same way must not match.
        let row = app.buttons.matching(
            NSPredicate(
                format: "label MATCHES %@", "^" + NSRegularExpression.escapedPattern(for: name) + "[, ]+[0-9].*")
        ).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), name)
        // The sheet opens at half height. Scroll until the row is on screen.
        for _ in 0..<3 where !row.isHittable { app.swipeUp() }
        row.tap()
        Thread.sleep(forTimeInterval: 1.5)
    }

    private func type(_ text: String, into identifier: String) {
        let field = app.textFields[identifier]
        XCTAssertTrue(field.appears(10), identifier)
        field.tap()
        field.typeText(text)
    }

    /// The pilot's side of the comparison: the script reads the digits this device shows, checks them against the
    /// digits SimBridge lists for the request, and approves.
    private func confirmWithPilot(shotName: String) throws {
        let folder = URL(fileURLWithPath: try env("SIMPLATE_E2E_DIR"), isDirectory: true)
        // The digits are read out one by one, so the accessible name is "2 8 9 3 3 6".
        let code = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "^([0-9] ){5}[0-9]$")).firstMatch
        if !code.waitForExistence(timeout: 30) { shot("\(shotName)-missing") }
        XCTAssertTrue(code.exists, "the six digits")
        let digits = code.label.filter(\.isNumber)
        XCTAssertEqual(digits.count, 6)
        shot(shotName)
        try digits.write(to: folder.appendingPathComponent("device-digits.txt"), atomically: true, encoding: .utf8)
        let approved = folder.appendingPathComponent("approved.txt")
        let deadline = Date().addingTimeInterval(90)
        while !FileManager.default.fileExists(atPath: approved.path), Date() < deadline {
            Thread.sleep(forTimeInterval: 0.3)
        }
        let verdict = (try? String(contentsOf: approved, encoding: .utf8)) ?? "no answer"
        XCTAssertEqual(verdict.trimmingCharacters(in: .whitespacesAndNewlines), "approved")
    }

    private func waitForLiveInSheet(shotName: String) throws {
        let status = app.descendants(matching: .any)["bridge-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 60))
        let live = expectation(for: NSPredicate(format: "label CONTAINS %@", "Live"), evaluatedWith: status)
        XCTAssertEqual(XCTWaiter().wait(for: [live], timeout: 45), .completed, "Live: \(status.label)")
        shot(shotName)
        app.buttons["Done"].tap()
    }

    private func waitForReadout(contains text: String, timeout: TimeInterval = 45) throws {
        XCTAssertTrue(bridgeReadout.waitForExistence(timeout: 30))
        let predicate = NSPredicate(format: "label CONTAINS %@", text)
        let wait = expectation(for: predicate, evaluatedWith: bridgeReadout)
        XCTAssertEqual(XCTWaiter().wait(for: [wait], timeout: timeout), .completed, "\(text): \(bridgeReadout.label)")
    }

    private func shot(_ name: String) {
        Thread.sleep(forTimeInterval: 0.2)
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "\(config)-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
        try? screenshot.pngRepresentation.write(to: directory.appendingPathComponent("\(config)-\(name).png"))
    }
}
