import SimPlateCore
import Testing

@testable import SimPlate

/// The copy lint over every authored string of the flight workspace, and over the sentences built from data.
@Suite("Flight workspace copy")
struct FlightTextTests {
    @Test("every fixed string passes the copy lint", arguments: FlightText.allFixed)
    func fixedStrings(_ text: String) {
        // A string that ends in a period is a complete message. The rest are labels.
        #expect(CopyLint.lint(text, kind: text.hasSuffix(".") ? .message : .label) == [], "\(text)")
    }

    @Test("sentences built from data pass the copy lint")
    func builtStrings() {
        let samples = [
            FlightText.resume("YSSY to YMML"), FlightText.delete("YSSY to YMML"),
            FlightText.deleteTitle("YSSY to YMML"),
            FlightText.updated("1 Jan 2027"), FlightText.nothingPinned(.approach), FlightText.suggested("ILS 34L"),
            FlightText.use("ILS 34L", for: "ILS RWY 34L"), FlightText.findPlate(for: "ILS RWY 34L"),
            FlightText.importPlate(for: "ILS RWY 34L"), FlightText.link("ILS 34L", to: "ILS RWY 34L"),
            FlightText.pages(1), FlightText.pages(12), FlightText.setChoice("Approach"),
            FlightText.restoreChoice("34L", for: "Departure runway"), FlightText.earlierValues("Approach"),
            FlightText.setNumbered(2), FlightText.annotations(3),
            FlightText.importWarningMessage(
                for: [ImportIssue(.waypointSkipped), ImportIssue(.alternateSkipped), ImportIssue(.runwaySkipped)])
                ?? "",
            FlightText.cycleStatement(CyclePair(a: .route, b: .chart, relation: .newer)) ?? "",
            FlightText.cycleStatement(CyclePair(a: .chart, b: .simulator, relation: .older)) ?? "",
        ]
        for sample in samples { #expect(CopyLint.lint(sample, kind: .message) == [], "\(sample)") }
    }

    @Test("an importer code maps to authored text and never to the file's own words")
    func importMessages() {
        for code in ImportIssueCode.allCases {
            let message = FlightText.importMessage(for: [ImportIssue(code, path: "a.b", detail: "<script>")])
            #expect(CopyLint.lint(message) == [], "\(code)")
            #expect(!message.contains("<script>") && !message.contains("a.b"), "\(code)")
        }
        #expect(FlightText.importWarningMessage(for: []) == nil)
    }

    @Test("the phase names match the web workspace")
    func phaseNames() {
        #expect(
            FlightPhase.allCases.map(FlightText.phase) == [
                "Preflight", "Taxi", "Departure", "En route", "Arrival", "Approach", "Landing", "Parking",
            ])
    }
}
