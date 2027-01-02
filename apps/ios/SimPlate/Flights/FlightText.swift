import Foundation
import SimPlateCore

/// Authored strings for the flight workspace. The wording matches apps/web/src/i18n/strings.ts, so the two
/// clients use the same phase names, labels and sentences. Imported names, file names and airport codes are
/// inserted as data. `FlightTextTests` runs the copy lint over every entry.
enum FlightText {
    // MARK: Flights

    static let flights = "Flights"
    static let newFlight = "New flight"
    static let importFlightPlan = "Import flight plan"
    static let noSavedFlights = "No saved flights"
    static let departure = "Departure"
    static let destination = "Destination"
    static let alternates = "Alternates (optional)"
    static let createFlight = "Create flight"
    static let cancel = "Cancel"
    static let done = "Done"
    static let dismiss = "Dismiss"
    static let deleteFlight = "Delete flight"
    static let loadingFlights = "Loading flights"
    static let airportInvalid = "Enter a four-letter ICAO code, such as YSSY."
    static let alternatesInvalid = "Enter four-letter ICAO codes separated by commas."
    static let deleteBody =
        "This removes the route, pinned charts, annotations and notes from this device. Imported PDFs stay in the library."
    static let unreadableFlights = "Some saved flights can’t be read."
    static let saveFailed = "SimPlate could not save this change on this device."
    static let importFailed = "This file could not be imported."

    static func resume(_ title: String) -> String { "Resume \(title)" }
    static func delete(_ title: String) -> String { "Delete \(title)" }
    static func deleteTitle(_ title: String) -> String { "Delete \(title)?" }
    static func updated(_ date: String) -> String { "Updated \(date)" }

    static func routeSource(_ source: FlightRouteSource) -> String {
        switch source {
        case .manual: "Manual route"
        case .simbrief: "SimBrief route"
        case .pln: "MSFS flight plan"
        case .pack: "Saved pack"
        }
    }

    // MARK: Importing

    static let importTooLarge = "This file is too large to import."
    static let importEmpty = "This file is empty."
    static let importNoDeparture = "The file has no valid departure airport."
    static let importNoDestination = "The file has no valid destination airport."
    static let importTooMany = "This route has too many waypoints or alternates to import."
    static let importBlocked = "This file contains markup that SimPlate does not read."
    static let importUnreadable = "SimPlate cannot read this file as a SimBrief OFP or an MSFS flight plan."
    static let importNoCycle = "The file has no route cycle."

    /// Maps the first importer error to authored text. The importers carry codes only, so file content is never
    /// shown as a message.
    static func importMessage(for errors: [ImportIssue]) -> String {
        switch errors.first?.code {
        case .inputTooLarge: importTooLarge
        case .inputEmpty: importEmpty
        case .departureMissing, .departureInvalid: importNoDeparture
        case .destinationMissing, .destinationInvalid: importNoDestination
        case .tooManyWaypoints, .tooManyAlternates: importTooMany
        case .xmlDoctypeNotAllowed, .xmlEntityNotAllowed, .xmlLimitExceeded: importBlocked
        case .inputNotText, .jsonInvalid, .xmlInvalid, .xmlInvalidCharacter, .formatUnrecognised, .notSimbriefOFP,
            .notPLN:
            importUnreadable
        default: importFailed
        }
    }

    /// A short sentence listing what the importer skipped, or nil when it skipped nothing.
    static func importWarningMessage(for warnings: [ImportIssue]) -> String? {
        func count(_ code: ImportIssueCode) -> Int { warnings.filter { $0.code == code }.count }
        var parts: [String] = []
        if count(.waypointSkipped) > 0 { parts.append("Skipped waypoints: \(count(.waypointSkipped)).") }
        if count(.alternateSkipped) > 0 { parts.append("Skipped alternates: \(count(.alternateSkipped)).") }
        if count(.runwaySkipped) > 0 { parts.append("Skipped runways: \(count(.runwaySkipped)).") }
        if count(.cycleMissing) > 0 { parts.append(importNoCycle) }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    // MARK: Header and phases

    static let details = "Details"
    static let more = "More"
    static let deleteShort = "Delete"
    static let library = "Library"
    static let appearance = "Appearance"
    static let system = "System"
    static let light = "Light"
    static let dark = "Dark"
    static let cycleMismatch = "Cycle mismatch"
    static let cyclesMatch = "Cycles match"
    static let flightPhase = "Flight phase"

    static func phase(_ phase: FlightPhase) -> String {
        switch phase {
        case .preflight: "Preflight"
        case .taxi: "Taxi"
        case .departure: "Departure"
        case .enroute: "En route"
        case .arrival: "Arrival"
        case .approach: "Approach"
        case .landing: "Landing"
        case .parking: "Parking"
        }
    }

    // MARK: Chart strip

    static let charts = "Charts"
    static let importPDF = "Import PDF"
    static let noPlateLinked = "No plate linked"
    static let notOnThisDevice = "Not on this device"
    static let usePlate = "Use this plate"
    static let find = "Find"
    static let importShort = "Import"
    static let noPlateOpen = "No plate open"
    static let openFromLibrary = "Open from library"

    static func nothingPinned(_ phase: FlightPhase) -> String { "Nothing pinned for \(self.phase(phase))" }
    static func suggested(_ name: String) -> String { "Suggested: \(name)" }
    static func use(_ plate: String, for slot: String) -> String { "Use \(plate) for \(slot)" }
    static func findPlate(for slot: String) -> String { "Find plate for \(slot)" }
    static func importPlate(for slot: String) -> String { "Import plate for \(slot)" }

    // MARK: Find

    static let findPlateTitle = "Find plate"
    static let searchLibrary = "Search library"
    static let noImportedPDFs = "No imported PDFs"
    static let noPDFsMatch = "No PDFs match"
    static let suggestedMatch = "Suggested match"

    static func link(_ plate: String, to slot: String) -> String { "Link \(plate) to \(slot)" }

    static func pages(_ count: Int) -> String { count == 1 ? "1 page" : "\(count) pages" }

    // MARK: Missing plate

    static let locatePDF = "Locate PDF"
    static let notesSavedLocate = "Notes saved. Locate the original PDF to view them."

    // MARK: Flight details

    static let flightDetails = "Flight details"
    static let route = "Route"
    static let source = "Source"
    static let waypoints = "Waypoints"
    static let imported = "Imported"
    static let alternatesLabel = "Alternates"
    static let runwaysAndProcedures = "Runways and procedures"
    static let cycles = "Cycles"
    static let notes = "Notes"
    static let set = "Set"
    static let restore = "Restore"
    static let runwayInvalid = "Enter a runway such as 34L."
    static let valueEmpty = "Enter a value."
    static let cycleInvalid = "Enter a four-digit AIRAC cycle, such as 2613."

    static func choiceLabel(_ key: ChoiceKey) -> String {
        switch key {
        case .departureRunway: "Departure runway"
        case .departureProcedure: "Departure procedure"
        case .arrivalRunway: "Arrival runway"
        case .arrivalProcedure: "Arrival procedure"
        case .approach: "Approach"
        }
    }

    static func setChoice(_ label: String) -> String { "Set \(label)" }
    static func restoreChoice(_ value: String, for label: String) -> String { "Restore \(value) for \(label)" }
    static func earlierValues(_ label: String) -> String { "Earlier values for \(label)" }

    static func cycleLabel(_ name: CycleName) -> String {
        switch name {
        case .route: "Route cycle"
        case .chart: "Chart cycle"
        case .simulator: "Simulator cycle"
        }
    }

    static func cycleName(_ name: CycleName) -> String {
        switch name {
        case .route: "Route"
        case .chart: "Chart"
        case .simulator: "Simulator"
        }
    }

    /// One sentence for a pair of cycles that differ, or nil when they are the same or cannot be compared.
    static func cycleStatement(_ pair: CyclePair) -> String? {
        switch pair.relation {
        case .newer: "\(cycleName(pair.a)) cycle is newer than \(cycleName(pair.b).lowercased()) cycle."
        case .older: "\(cycleName(pair.a)) cycle is older than \(cycleName(pair.b).lowercased()) cycle."
        case .same, .unknown: nil
        }
    }

    // MARK: Markup

    static let markup = "Markup"
    static let markupTools = "Markup tools"
    static let undo = "Undo"
    static let redo = "Redo"
    static let hideAnnotations = "Hide annotations"
    static let showAnnotations = "Show annotations"
    static let sets = "Sets"
    static let annotationSets = "Annotation sets"
    static let newSet = "New set"
    static let setMain = "Main"
    static let setShow = "Show"
    static let setName = "Set name"
    static let setDraw = "Draw here"
    static let color = "Color"
    static let width = "Width"
    static let annotationText = "Annotation text"
    static let add = "Add"
    static let earlierInk = "Earlier ink"

    static func setNumbered(_ number: Int) -> String { "Set \(number)" }
    static func annotations(_ count: Int) -> String { "Annotations: \(count)" }

    static func tool(_ tool: AnnotationTool) -> String {
        switch tool {
        case .pen: "Pen"
        case .highlight: "Highlighter"
        case .line: "Line"
        case .arrow: "Arrow"
        case .circle: "Circle"
        case .rect: "Rectangle"
        case .label: "Text"
        case .pin: "Pin marker"
        case .eraser: "Eraser"
        }
    }

    /// Named colors, so no choice depends on hue alone. All have 3:1 contrast or better on a white chart.
    static let colors: [(name: String, hex: String)] = [
        ("Red", "#d62828"), ("Blue", "#1d4ed8"), ("Green", "#15803d"), ("Black", "#111111"), ("Yellow", "#ffd60a"),
    ]

    static let widths: [(name: String, value: Double)] = [("Thin", 1.5), ("Medium", 3), ("Thick", 6)]

    /// Every fixed string, for the copy lint test.
    static var allFixed: [String] {
        [
            flights, newFlight, importFlightPlan, noSavedFlights, departure, destination, alternates, createFlight,
            cancel, done, dismiss, deleteFlight, loadingFlights, airportInvalid, alternatesInvalid, deleteBody,
            unreadableFlights, saveFailed, importFailed, importTooLarge, importEmpty, importNoDeparture,
            importNoDestination, importTooMany, importBlocked, importUnreadable, importNoCycle,
            details, more, deleteShort, library, appearance, system, light, dark, cycleMismatch, cyclesMatch,
            flightPhase, charts, importPDF, noPlateLinked, notOnThisDevice, usePlate, find, importShort, noPlateOpen,
            openFromLibrary, searchLibrary, noImportedPDFs, noPDFsMatch, suggestedMatch, locatePDF, notesSavedLocate,
            flightDetails, route, source, waypoints, imported, alternatesLabel, runwaysAndProcedures, cycles, notes,
            set, restore, runwayInvalid, valueEmpty, cycleInvalid, markup, markupTools, undo, redo, hideAnnotations,
            showAnnotations, sets, annotationSets, newSet, setMain, setShow, setName, setDraw, color, width,
            annotationText, add, earlierInk, findPlateTitle,
        ]
            + FlightPhase.allCases.map(phase) + ChoiceKey.allCases.map(choiceLabel)
            + CycleName.allCases.map(cycleLabel) + AnnotationTool.allCases.map(tool)
            + colors.map(\.name) + widths.map(\.name)
            + [FlightRouteSource.manual, .simbrief, .pln, .pack].map(routeSource)
    }
}
