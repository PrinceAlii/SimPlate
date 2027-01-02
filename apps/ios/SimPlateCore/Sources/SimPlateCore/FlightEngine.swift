import Foundation

// The flight logic a workspace calls on top of the domain model. It follows apps/web/src/flight/engine.ts, so
// the iOS and web workspaces name slots, restore choices and clean typed text the same way. Phases, choices,
// pins and cycles go through the model in FlightModel.swift, FlightChoiceEdits.swift and AiracCycles.swift, and
// routes come from the importers. Every function returns a new value. Nothing here is user-facing text.

/// The kind of flight file a pilot picked.
public enum FlightFileKind: String, Sendable {
    case simbrief
    case pln
}

/// The device and time of one choice edit.
public struct ChoiceEditMeta: Equatable, Sendable {
    public var at: String
    public var deviceId: String

    public init(at: String, deviceId: String) {
        self.at = at
        self.deviceId = deviceId
    }
}

public struct ChoiceChange: Equatable, Sendable {
    public var flight: Flight
    /// False when the edit repeated the current value.
    public var changed: Bool
}

public enum FlightEngine {
    // MARK: Typed input

    /// A four-letter ICAO code in either case, or nil.
    public static func parseICAO(_ input: String) -> String? {
        ImportFields.normaliseICAO(input)
    }

    /// Splits a comma, space or semicolon separated list. Nil if any entry is not an ICAO code.
    public static func parseICAOList(_ input: String) -> [String]? {
        var codes: [String] = []
        for part in split(input, where: { isJavaScriptWhitespace($0) || $0 == "," || $0 == ";" }) {
            guard let code = parseICAO(part) else { return nil }
            codes.append(code)
        }
        return codes
    }

    /// A runway such as `34L`. `RWY 4` and `4` become `04`. Nil when the text is not a runway.
    public static func parseRunway(_ input: String) -> String? {
        ImportFields.normaliseRunway(input)
    }

    /// A four-digit AIRAC cycle such as `2613` with a cycle number from 01 to 14, or nil.
    public static func parseCycle(_ input: String) -> String? {
        let text = trimmedAsJavaScript(input)
        return AiracCycles.parse(text) == nil ? nil : text
    }

    public static let maxChoiceCharacters = 64

    /// Procedure and approach names are free text. Control characters are dropped, runs of white space become
    /// one space and the length is capped at 64 code points.
    public static func cleanChoiceText(_ input: String) -> String? {
        var replaced = String.UnicodeScalarView()
        for scalar in input.unicodeScalars {
            let isControl = scalar.value <= 0x1F || (0x7F...0x9F).contains(scalar.value)
            replaced.append(isControl ? " " : scalar)
        }
        let collapsed = split(String(replaced), where: { isJavaScriptWhitespace($0) }).joined(separator: " ")
        if collapsed.isEmpty { return nil }
        return String(String.UnicodeScalarView(collapsed.unicodeScalars.prefix(maxChoiceCharacters)))
    }

    private static func split(_ text: String, where isSeparator: (Unicode.Scalar) -> Bool) -> [String] {
        var parts: [String] = []
        var current = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if isSeparator(scalar) {
                if !current.isEmpty { parts.append(String(current)) }
                current = String.UnicodeScalarView()
            } else {
                current.append(scalar)
            }
        }
        if !current.isEmpty { parts.append(String(current)) }
        return parts
    }

    // MARK: Creating and importing

    /// Chooses the parser from the file content. A `.pln` is AceXML, and an OFP is JSON or other XML.
    public static func sniffFlightFile(_ text: String) -> FlightFileKind {
        let head = String(decoding: Array(text.utf16.prefix(4096)), as: UTF16.self)
        guard let range = head.range(of: "<SimBase.Document") else { return .simbrief }
        let after = head[range.upperBound...].unicodeScalars.first
        // `<SimBase\.Document[\s>]`
        guard let after else { return .simbrief }
        return after == ">" || isJavaScriptWhitespace(after) ? .pln : .simbrief
    }

    /// Imports the text of a SimBrief OFP (JSON or XML) or an MSFS .PLN.
    public static func importFlightText(_ kind: FlightFileKind, _ text: String, context: ImportContext) -> ImportResult
    {
        switch kind {
        case .pln: return PLNImporter.importPLN(text, context: context)
        case .simbrief: return SimbriefImporter.importOFP(text, context: context)
        }
    }

    // MARK: Choices and the slots they create

    /// The phase whose chart strip shows the named slot for a procedure choice. Runways have no plate.
    public static func procedurePhase(for key: ChoiceKey) -> FlightPhase? {
        switch key {
        case .departureProcedure: return .departure
        case .arrivalProcedure: return .arrival
        case .approach: return .approach
        case .departureRunway, .arrivalRunway: return nil
        }
    }
}

extension Flight {
    /// Sets a runway, procedure or approach. An edit that repeats the current value changes nothing. A procedure
    /// or approach names a slot in the chart strip. The slot stays unlinked until the pilot confirms a plate.
    /// When the choice changes, the old slot goes away unless a plate is linked to it.
    public func settingChoice(
        _ key: ChoiceKey,
        to value: String,
        meta: ChoiceEditMeta
    ) -> Result<ChoiceChange, ChoiceEditError> {
        applyingChoiceEdit(key, ChoiceEdit(value: value, at: meta.at, deviceId: meta.deviceId))
    }

    /// Brings back the value of an earlier revision as a new revision.
    public func restoringChoice(
        _ key: ChoiceKey,
        fromRev rev: Int,
        meta: ChoiceEditMeta
    ) -> Result<ChoiceChange, ChoiceEditError> {
        applyingChoiceEdit(key, ChoiceEdit(value: "", at: meta.at, deviceId: meta.deviceId, restoreFromRev: rev))
    }

    private func applyingChoiceEdit(_ key: ChoiceKey, _ edit: ChoiceEdit) -> Result<ChoiceChange, ChoiceEditError> {
        let previous = choices?[key]?.value
        let (next, result) = editingChoice(key, edit)
        switch result {
        case .failure(let error):
            return .failure(error)
        case .success(let applied):
            let synced = applied.changed ? next.syncingProcedureSlot(key, previous: previous) : next
            return .success(ChoiceChange(flight: synced, changed: applied.changed))
        }
    }

    private func syncingProcedureSlot(_ key: ChoiceKey, previous: String?) -> Flight {
        guard let phase = FlightEngine.procedurePhase(for: key)?.rawValue, let value = choices?[key]?.value else {
            return self
        }
        var pins = self.pins ?? []
        if let previous, !exactlyEqual(previous, value) {
            pins.removeAll {
                exactlyEqual($0.phase, phase) && exactlyEqual($0.slotLabel, previous) && $0.linkState != .linked
            }
        }
        if !pins.contains(where: { exactlyEqual($0.phase, phase) && exactlyEqual($0.slotLabel, value) }) {
            pins.append(FlightPin(phase: phase, slotLabel: value, linkState: .unlinked))
        }
        var flight = self
        flight.pins = pins
        return flight
    }

    // MARK: Open plate, notes, cycles

    public func openingPlate(_ plate: OpenPlate) -> Flight {
        var next = self
        next.openPlate = plate
        return next
    }

    public func settingOpenPage(_ page: Int) -> Flight {
        guard var plate = openPlate, plate.page != page else { return self }
        plate.page = page
        var next = self
        next.openPlate = plate
        return next
    }

    /// An empty note removes the field.
    public func settingNotes(_ text: String) -> Flight {
        if (notes ?? "") == text { return self }
        var next = self
        next.notes = text.isEmpty ? nil : text
        return next
    }

    /// Sets or clears one cycle. The caller checks the value with ``FlightEngine/parseCycle(_:)``.
    public func settingCycle(_ name: CycleName, to value: String?) -> Flight {
        if cycles?[name] == value { return self }
        var updated = cycles ?? FlightCycles()
        updated[name] = value
        var next = self
        next.cycles = updated.route == nil && updated.chart == nil && updated.simulator == nil ? nil : updated
        return next
    }

    // MARK: Pins

    /// Pins a chart to a phase as a new slot named after the plate. Pinning it again changes nothing.
    public func pinningChart(phase: FlightPhase, chartId: String, slotLabel: String) -> Flight {
        var next = self
        var pins = self.pins ?? []
        if pins.contains(where: {
            exactlyEqual($0.phase, phase.rawValue) && $0.chartId.map { exactlyEqual($0, chartId) } == true
                && $0.linkState == .linked
        }) {
            return self
        }
        pins.append(FlightPin(phase: phase.rawValue, slotLabel: slotLabel, chartId: chartId, linkState: .linked))
        next.pins = pins
        return next
    }

    /// Unpins a chart. A slot named by a procedure choice keeps its label and becomes unlinked. A slot the pilot
    /// made by pinning a plate is removed.
    public func unpinningChart(phase: FlightPhase, chartId: String) -> Flight {
        guard
            let pin = (pins ?? []).first(where: {
                exactlyEqual($0.phase, phase.rawValue) && $0.chartId.map { exactlyEqual($0, chartId) } == true
                    && $0.linkState == .linked
            })
        else { return self }
        let named = ChoiceKey.allCases.contains { key in
            FlightEngine.procedurePhase(for: key) == phase
                && choices?[key].map { exactlyEqual($0.value, pin.slotLabel) } == true
        }
        if named { return unlinkingPin(PinRef(phase: phase.rawValue, slotLabel: pin.slotLabel)) }
        var next = self
        next.pins = (pins ?? []).filter { $0 != pin }
        return next
    }
}
