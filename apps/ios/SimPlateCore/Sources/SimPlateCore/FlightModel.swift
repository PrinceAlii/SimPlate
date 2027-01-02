import Foundation

// Swift port of the flight model in packages/domain-ts/src/flight.ts: the flight document,
// phases, and chart-strip slots with pin linking. Choice revisions are in FlightChoiceEdits.swift
// and AIRAC cycles are in AiracCycles.swift. The data shape is contracts/schemas/flight.schema.json.
// Golden vectors: contracts/testdata/flight.
//
// Functions return new values and never change their input. Nothing here is user-facing text.
// Callers map states and actions to authored strings.

public enum FlightSchema {
    public static let version = "1.0"
}

public enum FlightPhase: String, Codable, CaseIterable, Sendable {
    case preflight
    case taxi
    case departure
    case enroute
    case arrival
    case approach
    case landing
    case parking
}

public enum ChoiceKey: String, CaseIterable, Sendable {
    case departureRunway
    case departureProcedure
    case arrivalRunway
    case arrivalProcedure
    case approach
}

/// The runway, procedure and approach choices of a flight.
public struct FlightChoices: Codable, Equatable, Sendable {
    public var departureRunway: RevisionedChoice?
    public var departureProcedure: RevisionedChoice?
    public var arrivalRunway: RevisionedChoice?
    public var arrivalProcedure: RevisionedChoice?
    public var approach: RevisionedChoice?

    public init(
        departureRunway: RevisionedChoice? = nil,
        departureProcedure: RevisionedChoice? = nil,
        arrivalRunway: RevisionedChoice? = nil,
        arrivalProcedure: RevisionedChoice? = nil,
        approach: RevisionedChoice? = nil
    ) {
        self.departureRunway = departureRunway
        self.departureProcedure = departureProcedure
        self.arrivalRunway = arrivalRunway
        self.arrivalProcedure = arrivalProcedure
        self.approach = approach
    }

    public subscript(key: ChoiceKey) -> RevisionedChoice? {
        get {
            switch key {
            case .departureRunway: return departureRunway
            case .departureProcedure: return departureProcedure
            case .arrivalRunway: return arrivalRunway
            case .arrivalProcedure: return arrivalProcedure
            case .approach: return approach
            }
        }
        set {
            switch key {
            case .departureRunway: departureRunway = newValue
            case .departureProcedure: departureProcedure = newValue
            case .arrivalRunway: arrivalRunway = newValue
            case .arrivalProcedure: arrivalProcedure = newValue
            case .approach: approach = newValue
            }
        }
    }
}

public enum PinLinkState: String, Codable, Sendable {
    case linked
    case unlinked
    case suggested
}

public struct FlightPin: Codable, Equatable, Sendable {
    public var phase: String
    public var slotLabel: String
    public var chartId: String?
    public var linkState: PinLinkState
    public var suggestedChartIds: [String]?

    public init(
        phase: String,
        slotLabel: String,
        chartId: String? = nil,
        linkState: PinLinkState,
        suggestedChartIds: [String]? = nil
    ) {
        self.phase = phase
        self.slotLabel = slotLabel
        self.chartId = chartId
        self.linkState = linkState
        self.suggestedChartIds = suggestedChartIds
    }
}

public struct OpenPlate: Codable, Equatable, Sendable {
    public var chartId: String
    public var assetSha256: String?
    public var page: Int

    public init(chartId: String, assetSha256: String? = nil, page: Int) {
        self.chartId = chartId
        self.assetSha256 = assetSha256
        self.page = page
    }
}

public struct FlightCycles: Codable, Equatable, Sendable {
    public var route: String?
    public var chart: String?
    public var simulator: String?

    public init(route: String? = nil, chart: String? = nil, simulator: String? = nil) {
        self.route = route
        self.chart = chart
        self.simulator = simulator
    }

    public subscript(name: CycleName) -> String? {
        get {
            switch name {
            case .route: return route
            case .chart: return chart
            case .simulator: return simulator
            }
        }
        set {
            switch name {
            case .route: route = newValue
            case .chart: chart = newValue
            case .simulator: simulator = newValue
            }
        }
    }
}

public struct FlightWaypoint: Codable, Equatable, Sendable {
    public var ident: String
    public var lat: Double
    public var lon: Double

    public init(ident: String, lat: Double, lon: Double) {
        self.ident = ident
        self.lat = lat
        self.lon = lon
    }
}

public enum FlightRouteSource: String, Codable, Sendable {
    case simbrief
    case pln
    case manual
    case pack
}

public struct FlightRoute: Codable, Equatable, Sendable {
    public var source: FlightRouteSource
    public var importedAt: String?
    public var airacCycle: String?
    public var departure: String
    public var destination: String
    public var alternates: [String]?
    public var waypoints: [FlightWaypoint]?

    public init(
        source: FlightRouteSource,
        importedAt: String? = nil,
        airacCycle: String? = nil,
        departure: String,
        destination: String,
        alternates: [String]? = nil,
        waypoints: [FlightWaypoint]? = nil
    ) {
        self.source = source
        self.importedAt = importedAt
        self.airacCycle = airacCycle
        self.departure = departure
        self.destination = destination
        self.alternates = alternates
        self.waypoints = waypoints
    }
}

public struct Flight: Codable, Equatable, Sendable {
    public var schemaVersion: String
    public var flightId: String
    public var title: String?
    public var route: FlightRoute
    public var cycles: FlightCycles?
    public var phase: FlightPhase
    public var choices: FlightChoices?
    public var pins: [FlightPin]?
    public var notes: String?
    public var openPlate: OpenPlate?

    public init(
        schemaVersion: String = FlightSchema.version,
        flightId: String,
        title: String? = nil,
        route: FlightRoute,
        cycles: FlightCycles? = nil,
        phase: FlightPhase,
        choices: FlightChoices? = nil,
        pins: [FlightPin]? = nil,
        notes: String? = nil,
        openPlate: OpenPlate? = nil
    ) {
        self.schemaVersion = schemaVersion
        self.flightId = flightId
        self.title = title
        self.route = route
        self.cycles = cycles
        self.phase = phase
        self.choices = choices
        self.pins = pins
        self.notes = notes
        self.openPlate = openPlate
    }

    /// Changes the phase. The open plate, its page and every pin stay as they are.
    public func settingPhase(_ phase: FlightPhase) -> Flight {
        var next = self
        next.phase = phase
        return next
    }

    /// Sets or restores one choice. The flight is unchanged when the edit changes nothing.
    public func editingChoice(
        _ key: ChoiceKey,
        _ edit: ChoiceEdit
    ) -> (flight: Flight, result: Result<ChoiceEditApplication, ChoiceEditError>) {
        let result = FlightChoiceEdits.apply(edit, to: choices?[key])
        guard case .success(let applied) = result, applied.changed else { return (self, result) }
        var next = self
        var updated = next.choices ?? FlightChoices()
        updated[key] = applied.choice
        next.choices = updated
        return (next, result)
    }
}

// MARK: - Chart strip

/// Actions the chart strip offers for a slot. Callers map them to authored labels.
public enum ChartSlotAction: String, Codable, Sendable {
    case open
    case confirmSuggestion = "confirm_suggestion"
    case find
    case `import`
}

/// One entry of the chart strip.
public struct ChartSlot: Codable, Equatable, Sendable {
    public var phase: String
    /// The label the pilot saw on import. It does not change when a plate is linked.
    public var slotLabel: String
    public var state: PinLinkState
    /// Reported for linked slots only.
    public var chartId: String?
    public var suggestedChartIds: [String]
    public var actions: [ChartSlotAction]

    public init(
        phase: String,
        slotLabel: String,
        state: PinLinkState,
        chartId: String? = nil,
        suggestedChartIds: [String],
        actions: [ChartSlotAction]
    ) {
        self.phase = phase
        self.slotLabel = slotLabel
        self.state = state
        self.chartId = chartId
        self.suggestedChartIds = suggestedChartIds
        self.actions = actions
    }
}

/// Names a slot. The first pin with the same phase and slot label is the match.
public struct PinRef: Codable, Equatable, Sendable {
    public var phase: String
    public var slotLabel: String

    public init(phase: String, slotLabel: String) {
        self.phase = phase
        self.slotLabel = slotLabel
    }
}

extension Flight {
    /// The chart strip for the flight's phase, in pin order. Unlinked and suggested slots stay listed.
    public func chartSlots() -> [ChartSlot] {
        chartSlots(forPhase: phase.rawValue)
    }

    /// The chart strip for a phase, in pin order. Unlinked and suggested slots stay listed.
    public func chartSlots(forPhase phase: String) -> [ChartSlot] {
        (pins ?? []).filter { exactlyEqual($0.phase, phase) }.map { pin in
            let suggested = pin.suggestedChartIds ?? []
            // A link without its chart id, or a suggestion without candidates, is not usable.
            // Show it as unlinked.
            var state = pin.linkState
            if state == .linked && pin.chartId == nil { state = .unlinked }
            if state == .suggested && suggested.isEmpty { state = .unlinked }
            let actions: [ChartSlotAction]
            switch state {
            case .linked: actions = [.open]
            case .suggested: actions = [.confirmSuggestion, .find, .import]
            case .unlinked: actions = [.find, .import]
            }
            return ChartSlot(
                phase: pin.phase,
                slotLabel: pin.slotLabel,
                state: state,
                chartId: state == .linked ? pin.chartId : nil,
                suggestedChartIds: suggested,
                actions: actions
            )
        }
    }

    /// Records candidate charts for a slot. Nothing is linked until the pilot confirms with
    /// ``linkingPin(_:to:)``. A linked slot is not changed. An empty list leaves the slot unlinked.
    public func suggestingPin(_ ref: PinRef, chartIds: [String]) -> Flight {
        replacingPin(ref) { pin in
            if pin.linkState == .linked { return pin }
            var next = pin
            next.chartId = nil
            next.linkState = chartIds.isEmpty ? .unlinked : .suggested
            next.suggestedChartIds = chartIds
            return next
        }
    }

    /// The pilot's confirmation. Only this links a plate to a slot. The slot keeps its label.
    public func linkingPin(_ ref: PinRef, to chartId: String) -> Flight {
        replacingPin(ref) { pin in
            var next = pin
            next.chartId = chartId
            next.linkState = .linked
            next.suggestedChartIds = nil
            return next
        }
    }

    public func unlinkingPin(_ ref: PinRef) -> Flight {
        replacingPin(ref) { pin in
            var next = pin
            next.chartId = nil
            next.suggestedChartIds = nil
            next.linkState = .unlinked
            return next
        }
    }

    private func replacingPin(_ ref: PinRef, _ change: (FlightPin) -> FlightPin) -> Flight {
        guard var next = pins,
            let index = next.firstIndex(where: {
                exactlyEqual($0.phase, ref.phase) && exactlyEqual($0.slotLabel, ref.slotLabel)
            })
        else { return self }
        next[index] = change(next[index])
        var flight = self
        flight.pins = next
        return flight
    }
}
