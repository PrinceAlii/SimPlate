import UIKit
import XCTest

/// Drives the synthetic plates through calibration and the coordinate preview and saves a screenshot at each
/// state, for the rendered review in `docs/reviews/wp4-ios`. It needs the library that
/// `ReviewFixtureSeeding` creates, and it skips unless `TEST_RUNNER_SIMPLATE_REVIEW_DIR` names the folder for
/// screenshots. `TEST_RUNNER_SIMPLATE_REVIEW_CONFIG` prefixes each file name, and
/// `TEST_RUNNER_SIMPLATE_REVIEW_ORIENTATION` can be `portrait` or `landscape` on iPad.
final class ReviewFlowUITests: XCTestCase {
    private var app: XCUIApplication!
    private var directory: URL!
    private var config = "run"
    private var pageOptionsShown = false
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
        if isPad {
            XCUIDevice.shared.orientation =
                environment["SIMPLATE_REVIEW_ORIENTATION"] == "portrait" ? .portrait : .landscapeLeft
        }
        app = XCUIApplication()
        app.launchForReview()
    }

    // MARK: Calibrate a plate through the editor

    func testCalibrateThroughEditor() throws {
        try openWorkspace()
        try chooseChart("Synthetic plate")
        shot("01-reader")

        try openCalibrationEditor()
        shot("02-editor-empty")

        enter("Edition", "SYN-1")
        enter("Chart class", "synthetic plate")
        dismissKeyboard()
        // Five points first: the editor selects the next unplaced one after each tap.
        let page = pickerPage()
        for spot in ReviewPlate.references + [ReviewPlate.check] {
            tap(spot, on: page)
        }
        reveal(app.buttons["Plan-view outline, 0 corners"])
        app.buttons["Plan-view outline, 0 corners"].coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        Thread.sleep(forTimeInterval: 0.2)
        for corner in ReviewPlate.outline {
            tap(ReviewPlate.Spot(label: "", x: corner.x, y: corner.y), on: page)
        }
        shot("03-editor-placed")

        let approval = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "Excludes insets and profiles")
        ).firstMatch
        reveal(approval)
        approval.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        Thread.sleep(forTimeInterval: 0.2)
        shot("03b-outline-confirmed")
        let points = ReviewPlate.references + [ReviewPlate.check]
        let names = ["Reference point 1", "Reference point 2", "Reference point 3", "Reference point 4", "Check point"]
        for (spot, name) in zip(points, names) {
            let coordinate = ReviewPlate.coordinate(spot)
            enter("\(name) latitude", ReviewPlate.decimal(coordinate.latitude))
            enter("\(name) longitude", ReviewPlate.decimal(coordinate.longitude))
        }
        enter("Maximum error (m)", "50")
        enter("Minimum spread (% of page)", "30")
        dismissKeyboard()
        shot("04-editor-ready")

        let save = app.buttons["Save calibration"]
        XCTAssertTrue(save.isEnabled, "the fit should pass with the synthetic points")
        save.tap()
        XCTAssertTrue(app.buttons["Library"].appears(10))
        shot("05-after-save")

        // Reopen: the saved calibration fills the editor.
        try openCalibrationEditor()
        XCTAssertTrue(app.textFields["Edition"].appears(10))
        XCTAssertEqual(app.textFields["Edition"].value as? String, "SYN-1")
        shot("06-editor-reopened")
        app.buttons["Cancel"].tap()
    }

    // MARK: Coordinate preview on calibrated plates

    func testPreviewOnCalibratedPlate() throws {
        try openWorkspace()
        try chooseChart("Synthetic plate calibrated")
        try openPreview()
        shot("20-preview-open")

        try showPreview(ReviewPlate.previewSpot)
        shot("21-preview-marker")

        try showPreview(ReviewPlate.insetSpot)
        shot("22-preview-outside")

        app.textFields["Preview latitude"].replaceText("95")
        app.textFields["Preview longitude"].replaceText("120.03")
        app.buttons["Show on plate"].tap()
        shot("23-preview-invalid")

        app.buttons["Close preview"].tap()
        shot("24-preview-closed")
    }

    // MARK: Steps

    /// Resumes the seeded flight when the app starts on the flight list, then waits for the workspace.
    private func openWorkspace() throws {
        app.openReviewFlight("YSSY to YMML")
    }

    private func chooseChart(_ name: String) throws {
        app.buttons["Library"].tap()
        // The library opens at half height. Pull it up so every row is in reach.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.52))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)))
        // A row reads as the plate name and its size. The strip tab behind the sheet has the name alone, and a longer
        // name that starts the same way must not match.
        let row = app.buttons.matching(
            NSPredicate(
                format: "label MATCHES %@", "^" + NSRegularExpression.escapedPattern(for: name) + "[, ]+[0-9].*")
        ).firstMatch
        // At large text, rows further down load only as the list scrolls to them.
        _ = row.appears(2)
        for _ in 0..<6 where !(row.exists && row.isHittable) { app.swipeUp() }
        XCTAssertTrue(row.appears(5), "library row \(name)")
        row.tap()
        XCTAssertTrue(app.buttons["Page options"].appears(10))
    }

    private func openPreview() throws {
        app.buttons["Page options"].tap()
        app.buttons["Coordinate preview"].tap()
        XCTAssertTrue(app.textFields["Preview latitude"].appears(10))
    }

    private func showPreview(_ spot: ReviewPlate.Spot) throws {
        let coordinate = ReviewPlate.coordinate(spot)
        app.textFields["Preview latitude"].replaceText(ReviewPlate.decimal(coordinate.latitude))
        app.textFields["Preview longitude"].replaceText(ReviewPlate.decimal(coordinate.longitude))
        app.buttons["Show on plate"].tap()
        // The preview checks the file again before it draws.
        Thread.sleep(forTimeInterval: 1.0)
    }

    private func openCalibrationEditor() throws {
        if isPad {
            if !app.buttons["Calibrate page 1"].exists && app.buttons["Plate details"].exists {
                app.buttons["Plate details"].tap()
            }
            let action = app.buttons.matching(
                NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", "Calibrate page", "Recalibrate page")
            ).firstMatch
            XCTAssertTrue(action.appears(10))
            action.tap()
        } else {
            app.buttons["Page options"].tap()
            XCTAssertTrue(app.buttons["Calibrate page 1"].appears(5), "menu item missing")
            if !pageOptionsShown {
                pageOptionsShown = true
                shot("00-page-options")
            }
            app.buttons["Calibrate page 1"].tap()
        }
        XCTAssertTrue(
            app.navigationBars["Calibrate page 1"].appears(15), "the editor should open")
    }

    private func pickerPage() -> XCUIElement {
        let page = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "Chart page 1")
        ).firstMatch
        XCTAssertTrue(page.appears(15), "the picker page")
        return page
    }

    private func tap(_ spot: ReviewPlate.Spot, on page: XCUIElement) {
        page.coordinate(withNormalizedOffset: CGVector(dx: spot.x, dy: spot.y)).tap()
        Thread.sleep(forTimeInterval: 0.15)
    }

    /// Form rows load as they scroll into view, so drag the lower part of the screen until the element exists.
    private func reveal(_ element: XCUIElement) {
        // The result bar sits over the bottom of the form, so rows below its message are out of reach.
        var lowerLimit: CGFloat {
            let bar = app.buttons["Save calibration"]
            return bar.exists ? bar.frame.minY - 60 : app.frame.height * 0.66
        }
        // A row under the result bar reports itself hittable, so require it to sit in the middle band.
        func isInBand() -> Bool {
            guard element.exists else { return false }
            // On iPad the form sits beside the page, so its rows start near the top.
            return element.frame.midY > app.frame.height * (isPad ? 0.1 : 0.3) && element.frame.midY < lowerLimit
        }
        if isInBand() { return }
        dismissKeyboard()
        // Start the drag on the form, above the result bar. A drag that starts on the bar does not scroll.
        let start = lowerLimit / app.frame.height
        let end = max(start - 0.28, 0.35)
        func drag(up: Bool) {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: up ? end : start))
            let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: up ? start : end))
            // Holding at the end stops the form from coasting past the row.
            from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0.1)
        }
        // A loaded row says which way it lies. An unloaded one is looked for below, then from the top.
        for step in 0..<30 where !isInBand() {
            if element.exists {
                drag(up: element.frame.midY < app.frame.height * 0.5)
            } else {
                drag(up: (6..<18).contains(step))
            }
        }
        if !element.exists { add(XCTAttachment(string: app.debugDescription)) }
    }

    /// Types into the named form field, then closes the keyboard so the next field starts from a settled form.
    private func enter(_ label: String, _ text: String) {
        field(label).replaceText(text)
        dismissKeyboard()
    }

    private func field(_ label: String) -> XCUIElement {
        let element = app.textFields[label]
        reveal(element)
        return element
    }

    private func dismissKeyboard() {
        guard app.keyboards.count > 0 else { return }
        let keys = app.keyboards.buttons.matching(
            NSPredicate(format: "label IN[c] %@", ["return", "done", "go", "next"]))
        if keys.count > 0 {
            keys.firstMatch.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        }
        _ = eventually(3) { !app.keyboards.firstMatch.exists }
    }

    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "\(config)-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
        let url = directory.appendingPathComponent("\(config)-\(name).png")
        try? screenshot.pngRepresentation.write(to: url)
    }
}

// MARK: Waiting, shared by the review tests

extension XCUIApplication {
    /// Launches with the app's transitions off.
    func launchForReview() {
        launchEnvironment["SIMPLATE_UI_TESTING"] = "1"
        launch()
    }

    /// Resumes the named flight if the app is on the list, or goes back to the list first when another is open. Returns
    /// as soon as the workspace shows, without waiting out a timeout for the screen the app did not open on.
    func openReviewFlight(_ title: String, fromList: Bool = false) {
        let resume = buttons["Resume \(title)"]
        let library = buttons["Library"]
        _ = eventually(20) { resume.exists || library.exists }
        if !resume.exists {
            if !fromList && title == "YSSY to YMML" { return }
            buttons["Flights"].tap()
        }
        XCTAssertTrue(resume.appears(20), "flight \(title)")
        resume.tap()
        XCTAssertTrue(library.appears(20))
    }
}

/// `waitForExistence` checks once a second. This checks ten times as often.
func eventually(_ timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while !condition() {
        if Date() > deadline { return false }
        Thread.sleep(forTimeInterval: 0.1)
    }
    return true
}

extension XCUIElement {
    func appears(_ timeout: TimeInterval = 10) -> Bool {
        eventually(timeout) { exists }
    }

    var hasFocus: Bool { (value(forKey: "hasKeyboardFocus") as? Bool) ?? false }

    /// Waits until the element stops moving. A sheet exists before it has finished rising.
    func waitUntilStill(timeout: TimeInterval = 5) {
        var previous = CGRect.null
        _ = eventually(timeout) {
            let frame = self.frame
            defer { previous = frame }
            return frame == previous
        }
    }

    /// Focuses the field and replaces its text.
    fileprivate func replaceText(_ text: String) {
        if !appears() { XCTFail("Missing field: \(self)") }
        var attempts = 0
        repeat {
            tap()
            attempts += 1
        } while !eventually(1, { self.hasFocus }) && attempts < 4
        if let current = value as? String, !current.isEmpty, current != (placeholderValue ?? "") {
            let clear = String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count)
            XCUIApplication().typeText(clear)
        }
        XCUIApplication().typeText(text)
    }
}
