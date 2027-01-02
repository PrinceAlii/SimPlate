import Foundation
import SimPlateCore
import SwiftUI

@MainActor
final class WorkspaceModel: ObservableObject {
    @Published private(set) var charts: [LocalChart] = []
    @Published private(set) var selectedChartID: UUID?
    @Published private(set) var selectedChartURL: URL?
    @Published private(set) var readerPosition: ChartReaderPosition?
    @Published private(set) var legacyInkCache: [UUID: [Int: Data]] = [:]
    @Published private(set) var calibrationSummaries: [UUID: [ChartCalibrationSummary]] = [:]
    @Published private(set) var isLoading = true
    @Published private(set) var libraryLoadFailed = false
    @Published private(set) var chartOpenFailed = false
    @Published private(set) var chartOpenMessage = "This PDF can’t be opened on this device."
    @Published private(set) var importErrorMessage = "The PDF couldn’t be added. Check available storage and try again."

    /// Called when the reader reports a new position, with the zero-based page index. The flight workspace keeps
    /// the open page of the flight current through it.
    var onPageChange: ((UUID, Int) -> Void)?

    private let store: ChartLibraryStore
    private var positionSaveTasks: [UUID: Task<Void, Never>] = [:]
    private var openGeneration = 0

    init(store: ChartLibraryStore = ChartLibraryStore()) {
        self.store = store
    }

    var selectedChart: LocalChart? {
        guard let selectedChartID else { return nil }
        return charts.first { $0.id == selectedChartID }
    }

    func load() async {
        guard isLoading else { return }
        libraryLoadFailed = false
        do {
            let loadedCharts = try await store.charts()
            charts = loadedCharts.sorted { $0.importedAt > $1.importedAt }
        } catch {
            libraryLoadFailed = true
        }
        isLoading = false
    }

    func retryLoad() async {
        isLoading = true
        selectedChartID = nil
        selectedChartURL = nil
        chartOpenFailed = false
        await load()
    }

    /// Opens a plate. When the chart has no saved position, the reader starts on `fallbackPageIndex`.
    func select(_ chart: LocalChart, fallbackPageIndex: Int = 0) async {
        await openChart(id: chart.id, fallbackPageIndex: fallbackPageIndex)
    }

    /// Closes the open plate. The PDF and its saved position stay in the library.
    func deselect() {
        openGeneration += 1
        selectedChartID = nil
        selectedChartURL = nil
        readerPosition = nil
        chartOpenFailed = false
    }

    func importPDF(from url: URL) async -> Bool {
        await importedChart(from: url, opening: true) != nil && !chartOpenFailed
    }

    /// Imports a PDF into the library. It opens in the reader when `opening` is set. Returns the library record, or
    /// nil after setting `importErrorMessage`.
    func importedChart(from url: URL, opening: Bool) async -> LocalChart? {
        do {
            let chart = try await store.importPDF(from: url)
            let loadedCharts = try await store.charts()
            charts = loadedCharts.sorted { $0.importedAt > $1.importedAt }
            if opening { await openChart(id: chart.id) }
            return chart
        } catch {
            importErrorMessage = importMessage(for: error)
            return nil
        }
    }

    func reportImportFailure(_ error: Error) {
        importErrorMessage = importMessage(for: error)
    }

    func setProcedureAssociation(airportICAO: String, procedureLabel: String, for chartID: UUID) async throws {
        let updated = try await store.setProcedureAssociation(
            airportICAO: airportICAO,
            procedureLabel: procedureLabel,
            for: chartID
        )
        updateChart(updated)
    }

    func removeProcedureAssociation(for chartID: UUID) async throws {
        let updated = try await store.removeProcedureAssociation(for: chartID)
        updateChart(updated)
    }

    /// One-based page the reader is showing for the selected chart.
    var currentPageNumber: Int {
        let page = (readerPosition?.pageIndex ?? 0) + 1
        guard let count = selectedChart?.pageCount, count > 0 else { return max(page, 1) }
        return min(max(page, 1), count)
    }

    func verifiedPDF(for chartID: UUID) async throws -> VerifiedChartFile {
        try await store.verifiedPDF(for: chartID)
    }

    func calibrationInputs(for chartID: UUID) async throws -> [ChartCalibrationInputs] {
        try await store.calibrationInputs(for: chartID)
    }

    /// Published calibration state changes only after the store has written the new file.
    func saveCalibration(_ inputs: ChartCalibrationInputs, for chartID: UUID) async throws {
        calibrationSummaries[chartID] = try await store.saveCalibration(inputs, for: chartID)
    }

    func refreshCalibrationSummaries(for chartID: UUID) async {
        calibrationSummaries[chartID] = (try? await store.calibrationSummaries(for: chartID)) ?? []
    }

    func save(position: ChartReaderPosition, for chartID: UUID) {
        if selectedChartID == chartID {
            readerPosition = position
            onPageChange?(chartID, position.pageIndex)
        }
        positionSaveTasks[chartID]?.cancel()
        positionSaveTasks[chartID] = Task { [weak self, store] in
            do {
                try await Task.sleep(for: .milliseconds(350))
                try await store.saveReaderPosition(position, for: chartID)
            } catch is CancellationError {
                return
            } catch {
                // Reader state remains available in memory if local persistence fails.
            }
            self?.positionSaveTasks[chartID] = nil
        }
    }

    /// Ink drawn with PencilKit before annotations used the shared vector format. It is shown as it was drawn and is
    /// not edited. The files stay on disk.
    func legacyInk(for pageIndex: Int, chartID: UUID) -> Data? {
        legacyInkCache[chartID]?[pageIndex]
    }

    private func openChart(id: UUID, fallbackPageIndex: Int = 0) async {
        guard let chart = charts.first(where: { $0.id == id }) else { return }
        openGeneration += 1
        let generation = openGeneration
        selectedChartID = chart.id
        selectedChartURL = nil
        readerPosition = nil
        chartOpenFailed = false
        chartOpenMessage = "This PDF can’t be opened on this device."

        do {
            let url = try await store.pdfURL(for: chart.id)
            guard generation == openGeneration else { return }
            let position = try? await store.readerPosition(for: chart.id)
            guard generation == openGeneration else { return }
            let ink = (try? await store.pageInk(for: chart.id)) ?? [:]
            guard generation == openGeneration else { return }
            selectedChartURL = url
            if position == nil, fallbackPageIndex > 0 {
                readerPosition = ChartReaderPosition(
                    pageIndex: min(fallbackPageIndex, max(chart.pageCount - 1, 0)), scale: 1, x: 0.5, y: 0.5)
            } else {
                readerPosition = position
            }
            legacyInkCache[chart.id] = ink
            Task { await refreshCalibrationSummaries(for: chart.id) }
        } catch {
            if generation == openGeneration {
                chartOpenFailed = true
                if let libraryError = error as? ChartLibraryError, libraryError == .missingPDF {
                    chartOpenMessage = "The PDF is missing from this device."
                }
            }
        }
    }

    private func updateChart(_ updated: LocalChart) {
        if let index = charts.firstIndex(where: { $0.id == updated.id }) {
            charts[index] = updated
        } else {
            charts.append(updated)
            charts.sort { $0.importedAt > $1.importedAt }
        }
    }

    private func importMessage(for error: Error) -> String {
        guard let libraryError = error as? ChartLibraryError else {
            return "The PDF couldn’t be added. Check available storage and try again."
        }
        switch libraryError {
        case .unsupportedURL, .unsupportedFormat:
            return "Choose a PDF file."
        case .invalidPDF:
            return "This file can’t be opened as a PDF."
        case .lockedPDF:
            return "This PDF is locked. Choose an unlocked PDF."
        case .missingPDF:
            return "The PDF couldn’t be found. Choose it again in Files."
        case .chartNotFound, .invalidPageIndex, .invalidPosition, .invalidAirportICAO, .invalidProcedureLabel:
            return "The PDF couldn’t be added. Check available storage and try again."
        }
    }
}
