import UIKit
import XCTest

/// Drives the flight workspace on synthetic fixtures and saves a screenshot at each state, for the rendered
/// review in `docs/reviews/wp3-ios`. It needs the library and flights that `ReviewFixtureSeeding` creates, and it
/// skips unless `TEST_RUNNER_SIMPLATE_REVIEW_DIR` names the folder for screenshots. `TEST_RUNNER_SIMPLATE_REVIEW_CONFIG`
/// prefixes each file name. `TEST_RUNNER_SIMPLATE_REVIEW_APPEARANCE` can be `dark`.
final class WP3ReviewUITests: XCTestCase {
    private var app: XCUIApplication!
    private var directory: URL!
    private var config = "run"
    private let isPad = UIDevice.current.userInterfaceIdiom == .pad

    override func setUpWithError() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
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
        app.launch()
    }

    // MARK: Flight list

    func testFlightList() throws {
        // The app resumes the flight left open. Go back to the list.
        returnToList()
        XCTAssertTrue(app.buttons["Resume YSSY to YMML"].waitForExistence(timeout: 20))
        shot("10-list")

        app.buttons["New flight"].tap()
        XCTAssertTrue(app.textFields["Departure"].waitForExistence(timeout: 10))
        app.textFields["Departure"].tap()
        app.textFields["Departure"].typeText("SYD")
        app.buttons["Create flight"].tap()
        XCTAssertTrue(app.staticTexts["Enter a four-letter ICAO code, such as YSSY."].waitForExistence(timeout: 5))
        shot("11-new-flight-invalid")
        app.buttons["Cancel"].tap()
    }

    func testEmptyList() throws {
        returnToList()
        XCTAssertTrue(app.staticTexts["No saved flights"].waitForExistence(timeout: 20))
        shot("12-list-empty")
    }

    // MARK: Workspace

    func testWorkspaceApproach() throws {
        try openFlight("YSSY to YMML")
        app.buttons["Approach"].tap()
        XCTAssertTrue(
            app.buttons["Find plate for ILS RWY 34L"].waitForExistence(timeout: 10)
                || app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "ILS RWY 34L")).firstMatch.exists)
        shot("20-approach-strip")

        // Find, with the suggested plate first.
        openSlotActions("ILS RWY 34L")
        if !isPad { shot("20b-slot-actions") }
        let find = app.buttons["Find plate for ILS RWY 34L"]
        XCTAssertTrue(find.waitForExistence(timeout: 10))
        find.tap()
        XCTAssertTrue(app.navigationBars["Find plate"].waitForExistence(timeout: 10))
        shot("21-find")
        app.buttons["Cancel"].tap()

        // Phase change keeps the plate open.
        app.buttons["Arrival"].tap()
        shot("22-arrival-plate-open")
    }

    func testDetails() throws {
        try openFlight("YSSY to YMML")
        app.buttons[isPad ? "Details" : "Details"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Flight details"].waitForExistence(timeout: 10))
        shot("30-details-top")
        app.swipeUp()
        shot("31-details-choices")
        app.swipeUp()
        shot("32-details-cycles-notes")
        app.buttons["Done"].tap()
    }

    func testMarkup() throws {
        try openFlight("YSSY to YMML")
        app.buttons["Markup"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Pen"].waitForExistence(timeout: 10))
        shot("40-markup-toolbar")
        // The page itself is the element with the "Page 1" name. Marks are drawn relative to it.
        let reader = app.images["Page 1"]
        XCTAssertTrue(reader.waitForExistence(timeout: 10))
        draw(in: reader, from: CGVector(dx: 0.25, dy: 0.30), to: CGVector(dx: 0.55, dy: 0.34))
        app.buttons["Highlighter"].tap()
        draw(in: reader, from: CGVector(dx: 0.25, dy: 0.45), to: CGVector(dx: 0.60, dy: 0.45))
        app.buttons["Rectangle"].tap()
        draw(in: reader, from: CGVector(dx: 0.30, dy: 0.55), to: CGVector(dx: 0.50, dy: 0.70))
        app.buttons["Arrow"].tap()
        draw(in: reader, from: CGVector(dx: 0.65, dy: 0.60), to: CGVector(dx: 0.80, dy: 0.40))
        app.buttons["Pin marker"].tap()
        reader.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.25)).tap()
        shot("41-markup-marks")
        app.buttons["Undo"].tap()
        shot("42-markup-after-undo")
        app.buttons["Sets"].tap()
        XCTAssertTrue(app.navigationBars["Annotation sets"].waitForExistence(timeout: 10))
        shot("43-sets")
        app.buttons["Done"].tap()
    }

    func testMissingPlate() throws {
        try openFlight("YPAD to YPPH")
        XCTAssertTrue(app.buttons["Locate PDF"].waitForExistence(timeout: 20))
        shot("50-missing-plate")
    }

    // MARK: Steps

    private func returnToList() {
        let back = app.buttons["Flights"]
        if back.waitForExistence(timeout: 20) { back.tap() }
    }

    private func openFlight(_ title: String) throws {
        let resume = app.buttons["Resume \(title)"]
        if !resume.waitForExistence(timeout: 5) { returnToList() }
        XCTAssertTrue(resume.waitForExistence(timeout: 20), "flight \(title)")
        resume.tap()
        XCTAssertTrue(app.buttons["Library"].waitForExistence(timeout: 20))
    }

    /// On a phone the strip shows a slot's label and state. Tapping it opens its actions.
    private func openSlotActions(_ label: String) {
        guard !isPad else { return }
        let slot = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        XCTAssertTrue(slot.waitForExistence(timeout: 10))
        slot.tap()
    }

    private func draw(in element: XCUIElement, from: CGVector, to: CGVector) {
        let start = element.coordinate(withNormalizedOffset: from)
        let end = element.coordinate(withNormalizedOffset: to)
        start.press(forDuration: 0.1, thenDragTo: end)
        Thread.sleep(forTimeInterval: 0.4)
    }

    private func shot(_ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "\(config)-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
        try? screenshot.pngRepresentation.write(to: directory.appendingPathComponent("\(config)-\(name).png"))
    }
}
