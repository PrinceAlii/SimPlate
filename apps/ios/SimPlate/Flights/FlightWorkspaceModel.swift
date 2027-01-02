import Foundation
import SimPlateCore
import SwiftUI

extension LocalChart {
    /// The id a flight uses for this plate. Private PDFs are matched by file hash, so the same file has the same id
    /// on every device: `pdf_` and the first 24 characters of the SHA-256, as the web workspace writes it.
    var flightChartID: String {
        if let sha256, sha256.utf8.count >= 24 { return "pdf_\(sha256.prefix(24))" }
        return "pdf_\(id.uuidString.replacingOccurrences(of: "-", with: "").lowercased())"
    }
}

/// What a typed runway, procedure, cycle or airport entry got wrong. The view maps each case to authored text.
enum FlightInputError: Equatable {
    case runwayInvalid
    case valueEmpty
    case cycleInvalid
}

/// A line above the workspace that the pilot can dismiss. It reports the result of something they just did.
struct FlightBanner: Equatable, Identifiable {
    enum Tone { case info, failure }

    let id = UUID()
    var tone: Tone
    var message: String
}

/// The flight workspace state: the saved flights, the open flight and what it points at. Phase, choices, notes,
/// pins and cycles go through the shared flight model in SimPlateCore. Routes come from its importers. Chart
/// files and reader positions stay in `WorkspaceModel`.
@MainActor
final class FlightWorkspaceModel: ObservableObject {
    @Published private(set) var flights: [StoredFlight] = []
    @Published private(set) var unreadableCount = 0
    @Published private(set) var isLoading = true
    @Published private(set) var flight: Flight?
    @Published private(set) var annotations: AnnotationController?
    @Published var banner: FlightBanner?

    let deviceID: String
    let charts: WorkspaceModel

    private let store: FlightStore
    private let defaults: UserDefaults
    private let now: () -> Date
    private var saveChain: Task<Void, Never> = Task {}
    static let activeFlightKey = "flights.activeID"
    static let deviceKey = "flights.deviceID"
    static let maxImportBytes = 16 * 1024 * 1024

    init(
        charts: WorkspaceModel,
        store: FlightStore = FlightStore(),
        defaults: UserDefaults = .standard,
        now: @escaping () -> Date = Date.init
    ) {
        self.charts = charts
        self.store = store
        self.defaults = defaults
        self.now = now
        if let saved = defaults.string(forKey: Self.deviceKey) {
            deviceID = saved
        } else {
            let created = "ios_\(Self.randomToken())"
            defaults.set(created, forKey: Self.deviceKey)
            deviceID = created
        }
        charts.onPageChange = { [weak self] chartID, pageIndex in
            self?.chartPageChanged(chartID: chartID, pageIndex: pageIndex)
        }
    }

    // MARK: Loading

    /// Loads the chart library and the saved flights, then reopens the flight the pilot left open.
    func load() async {
        guard isLoading else { return }
        await charts.load()
        let listing = await store.listing()
        flights = listing.flights
        unreadableCount = listing.unreadable
        isLoading = false
        if let id = defaults.string(forKey: Self.activeFlightKey), flights.contains(where: { $0.id == id }) {
            await open(id)
        }
    }

    /// Waits for every save started so far. Tests use it to read the files back.
    func flush() async {
        await saveChain.value
        await annotations?.flush()
    }

    // MARK: Opening and closing

    func open(_ id: String) async {
        guard let stored = flights.first(where: { $0.id == id }) else { return }
        let steps = await store.annotationSteps(flightId: id)
        annotations = AnnotationController(
            flightID: id, deviceID: deviceID, steps: steps, store: store, now: now,
            onStorageError: { [weak self] in self?.reportSaveFailure() })
        flight = stored.flight
        defaults.set(id, forKey: Self.activeFlightKey)
        banner = nil
        if let plate = stored.flight.openPlate, let chart = chart(forChartID: plate.chartId) {
            await charts.select(chart, fallbackPageIndex: max(plate.page - 1, 0))
        } else {
            charts.deselect()
        }
    }

    /// Returns to the flight list. The flight stays saved.
    func close() {
        flight = nil
        annotations = nil
        charts.deselect()
        defaults.removeObject(forKey: Self.activeFlightKey)
    }

    func delete(_ id: String) {
        if flight?.flightId == id { close() }
        flights.removeAll { $0.id == id }
        let store = store
        chain { [weak self] in
            do { try await store.delete(flightId: id) } catch { await self?.reportSaveFailure() }
        }
    }

    // MARK: Creating

    /// Builds a flight from typed airports. Returns the reason text when nothing was created.
    @discardableResult
    func createManual(departure: String, destination: String, alternates: String) async -> String? {
        guard FlightEngine.parseICAO(departure) != nil else { return FlightText.airportInvalid }
        guard FlightEngine.parseICAO(destination) != nil else { return FlightText.airportInvalid }
        guard let codes = FlightEngine.parseICAOList(alternates) else { return FlightText.alternatesInvalid }
        let input = ManualRouteInput(departure: departure, destination: destination, alternates: codes)
        let result = ManualRouteImporter.importRoute(input, context: newContext())
        return await adopt(result)
    }

    /// Reads a SimBrief OFP or an MSFS flight plan the pilot picked in Files.
    func importFlight(from url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let text: String
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            if size > Self.maxImportBytes {
                banner = FlightBanner(tone: .failure, message: FlightText.importTooLarge)
                return
            }
            let data = try Data(contentsOf: url)
            guard let decoded = String(data: data, encoding: .utf8) else {
                banner = FlightBanner(tone: .failure, message: FlightText.importUnreadable)
                return
            }
            text = decoded
        } catch {
            banner = FlightBanner(tone: .failure, message: FlightText.importFailed)
            return
        }
        await importFlight(text: text)
    }

    func importFlight(text: String) async {
        let result = FlightEngine.importFlightText(FlightEngine.sniffFlightFile(text), text, context: newContext())
        if let message = await adopt(result) { banner = FlightBanner(tone: .failure, message: message) }
    }

    /// Saves and opens an imported flight. Returns authored text when the importer refused the input.
    private func adopt(_ result: ImportResult) async -> String? {
        switch result {
        case .failure(let errors, _):
            return FlightText.importMessage(for: errors)
        case .success(let created, let warnings):
            let stored = StoredFlight(flight: created, updatedAt: now())
            flights.insert(stored, at: 0)
            persist(stored)
            await open(created.flightId)
            if let message = FlightText.importWarningMessage(for: warnings) {
                banner = FlightBanner(tone: .info, message: message)
            }
            return nil
        }
    }

    private func newContext() -> ImportContext {
        ImportContext(flightId: "flt_\(Self.randomToken())", importedAt: FlightClock.timestamp(now()))
    }

    static func randomToken() -> String {
        String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(20))
    }

    // MARK: Phase, choices, cycles, notes

    func setPhase(_ phase: FlightPhase) {
        update { $0.settingPhase(phase) }
    }

    /// Sets a runway, procedure or approach from typed text. Returns what is wrong with the text, if anything.
    @discardableResult
    func setChoice(_ key: ChoiceKey, to input: String) -> FlightInputError? {
        let isRunway = key == .departureRunway || key == .arrivalRunway
        guard let value = isRunway ? FlightEngine.parseRunway(input) : FlightEngine.cleanChoiceText(input) else {
            return isRunway ? .runwayInvalid : .valueEmpty
        }
        let meta = ChoiceEditMeta(at: FlightClock.timestamp(now()), deviceId: deviceID)
        update { flight in
            guard case .success(let change) = flight.settingChoice(key, to: value, meta: meta) else { return flight }
            return change.flight
        }
        return nil
    }

    func restoreChoice(_ key: ChoiceKey, fromRev rev: Int) {
        let meta = ChoiceEditMeta(at: FlightClock.timestamp(now()), deviceId: deviceID)
        update { flight in
            guard case .success(let change) = flight.restoringChoice(key, fromRev: rev, meta: meta) else {
                return flight
            }
            return change.flight
        }
    }

    /// Sets a cycle from typed text. An empty entry clears it.
    @discardableResult
    func setCycle(_ name: CycleName, to input: String) -> FlightInputError? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            update { $0.settingCycle(name, to: nil) }
            return nil
        }
        guard let cycle = FlightEngine.parseCycle(trimmed) else { return .cycleInvalid }
        update { $0.settingCycle(name, to: cycle) }
        return nil
    }

    func setNotes(_ text: String) {
        update { $0.settingNotes(String(text.prefix(4000))) }
    }

    // MARK: Plates and slots

    func chart(forChartID id: String) -> LocalChart? {
        charts.charts.first { exactlyEqual($0.flightChartID, id) }
    }

    /// The plate the flight has open, when the PDF is on this device.
    var openChart: LocalChart? {
        flight?.openPlate.flatMap { chart(forChartID: $0.chartId) }
    }

    /// True when the flight has a plate open whose PDF is not in the library.
    var openPlateIsMissing: Bool {
        guard let plate = flight?.openPlate else { return false }
        return chart(forChartID: plate.chartId) == nil
    }

    func openPlate(_ chart: LocalChart) async {
        guard flight != nil else { return }
        let keepsPage = flight?.openPlate.map { exactlyEqual($0.chartId, chart.flightChartID) } ?? false
        let page = keepsPage ? flight?.openPlate?.page ?? 1 : 1
        update {
            $0.openingPlate(OpenPlate(chartId: chart.flightChartID, assetSha256: chart.sha256, page: page))
        }
        await charts.select(chart, fallbackPageIndex: max(page - 1, 0))
    }

    /// The pilot's confirmation of a suggested plate.
    func confirmSuggestion(for ref: PinRef) async {
        guard
            let pin = flight?.pins?.first(where: {
                exactlyEqual($0.phase, ref.phase) && exactlyEqual($0.slotLabel, ref.slotLabel)
            }),
            let id = pin.suggestedChartIds?.first
        else { return }
        update { $0.linkingPin(ref, to: id) }
        if let chart = chart(forChartID: id) { await openPlate(chart) }
    }

    /// The pilot chose this plate for the slot. It links, and the plate opens.
    func link(_ chart: LocalChart, to ref: PinRef) async {
        update { $0.linkingPin(ref, to: chart.flightChartID) }
        await openPlate(chart)
    }

    /// A PDF the pilot imported. It opens. When it was imported for a slot, or the matcher supports it for one
    /// open slot, it is suggested for that slot. Nothing links until the pilot confirms.
    func adoptImported(_ chart: LocalChart, for slot: PinRef?) async {
        guard flight != nil else { return }
        await openPlate(chart)
        guard let current = flight else { return }
        let target = slot ?? FlightSlotLinking.suggestedSlot(for: chart.originalFilename, in: current)
        if let target { update { $0.suggestingPin(target, chartIds: [chart.flightChartID]) } }
    }

    /// Imports a PDF that must be the file a flight already refers to. It is kept in the library either way.
    /// Returns authored text when the file is a different one.
    func locateOpenPlate(from url: URL) async -> String? {
        guard let expected = flight?.openPlate?.assetSha256 else { return nil }
        guard let chart = await charts.importedChart(from: url, opening: false) else {
            return charts.importErrorMessage
        }
        guard let sha = chart.sha256, exactlyEqual(sha, expected) else {
            return AuthoredMessages.message(for: .assetHashMismatch)
        }
        await openPlate(chart)
        return nil
    }

    func slotChart(_ slot: ChartSlot) -> LocalChart? {
        slot.chartId.flatMap { chart(forChartID: $0) }
    }

    func suggestedChart(_ slot: ChartSlot) -> LocalChart? {
        slot.suggestedChartIds.first.flatMap { chart(forChartID: $0) }
    }

    // MARK: Reader page

    private func chartPageChanged(chartID: UUID, pageIndex: Int) {
        guard let chart = charts.charts.first(where: { $0.id == chartID }), let plate = flight?.openPlate,
            exactlyEqual(plate.chartId, chart.flightChartID)
        else { return }
        update { $0.settingOpenPage(pageIndex + 1) }
    }

    // MARK: Saving

    private func update(_ change: (Flight) -> Flight) {
        guard let current = flight else { return }
        let next = change(current)
        guard next != current else { return }
        flight = next
        let stored = StoredFlight(flight: next, updatedAt: now())
        if let index = flights.firstIndex(where: { $0.id == stored.id }) {
            flights.remove(at: index)
        }
        flights.insert(stored, at: 0)
        persist(stored)
    }

    private func persist(_ stored: StoredFlight) {
        let store = store
        chain { [weak self] in
            do { try await store.save(stored) } catch { await self?.reportSaveFailure() }
        }
    }

    private func chain(_ work: @escaping @Sendable () async -> Void) {
        let previous = saveChain
        saveChain = Task {
            await previous.value
            await work()
        }
    }

    private func reportSaveFailure() {
        banner = FlightBanner(tone: .failure, message: FlightText.saveFailed)
    }
}
