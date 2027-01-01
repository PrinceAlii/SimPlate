import Foundation
import SimPlateCore
import SwiftUI

@MainActor
final class WorkspaceModel: ObservableObject {
    @Published private(set) var charts: [LocalChart] = []
    @Published private(set) var selectedChartID: UUID?
    @Published private(set) var selectedChartURL: URL?
    @Published private(set) var readerPosition: ChartReaderPosition?
    @Published private(set) var annotationCache: [UUID: [Int: Data]] = [:]
    @Published private(set) var calibrationSummaries: [UUID: [ChartCalibrationSummary]] = [:]
    @Published private(set) var isLoading = true
    @Published private(set) var libraryLoadFailed = false
    @Published private(set) var chartOpenFailed = false
    @Published private(set) var chartOpenMessage = "This PDF can’t be opened on this device."
    @Published private(set) var importErrorMessage = "The PDF couldn’t be added. Check available storage and try again."

    private let store: ChartLibraryStore
    private let activeChartKey = "workspace.activeChartID"
    private var positionSaveTasks: [UUID: Task<Void, Never>] = [:]
    private var annotationSaveTasks: [String: Task<Void, Never>] = [:]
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
            let savedID = UserDefaults.standard.string(forKey: activeChartKey).flatMap(UUID.init(uuidString:))
            if let savedID, charts.contains(where: { $0.id == savedID }) {
                await openChart(id: savedID)
            }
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

    func select(_ chart: LocalChart) async {
        await openChart(id: chart.id)
    }

    func importPDF(from url: URL) async -> Bool {
        do {
            let chart = try await store.importPDF(from: url)
            let loadedCharts = try await store.charts()
            charts = loadedCharts.sorted { $0.importedAt > $1.importedAt }
            await openChart(id: chart.id)
            return !chartOpenFailed
        } catch {
            importErrorMessage = importMessage(for: error)
            return false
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
        if selectedChartID == chartID { readerPosition = position }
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

    func annotation(for pageIndex: Int, chartID: UUID) -> Data? {
        annotationCache[chartID]?[pageIndex]
    }

    func save(annotation: Data, for pageIndex: Int, chartID: UUID) {
        if selectedChartID == chartID {
            var pages = annotationCache[chartID] ?? [:]
            pages[pageIndex] = annotation
            annotationCache[chartID] = pages
        }
        let taskKey = "\(chartID.uuidString):\(pageIndex)"
        annotationSaveTasks[taskKey]?.cancel()
        annotationSaveTasks[taskKey] = Task { [weak self, store] in
            do {
                try await Task.sleep(for: .milliseconds(160))
                try await store.savePageInk(annotation, for: chartID, pageIndex: pageIndex)
            } catch is CancellationError {
                return
            } catch {
                // Keep the current drawing in the reader if the device cannot persist it.
            }
            self?.annotationSaveTasks[taskKey] = nil
        }
    }

    private func openChart(id: UUID) async {
        guard let chart = charts.first(where: { $0.id == id }) else { return }
        openGeneration += 1
        let generation = openGeneration
        selectedChartID = chart.id
        selectedChartURL = nil
        readerPosition = nil
        chartOpenFailed = false
        chartOpenMessage = "This PDF can’t be opened on this device."
        UserDefaults.standard.set(chart.id.uuidString, forKey: activeChartKey)

        do {
            let url = try await store.pdfURL(for: chart.id)
            guard generation == openGeneration else { return }
            let position = try? await store.readerPosition(for: chart.id)
            guard generation == openGeneration else { return }
            let ink = (try? await store.pageInk(for: chart.id)) ?? [:]
            guard generation == openGeneration else { return }
            selectedChartURL = url
            readerPosition = position
            annotationCache[chart.id] = ink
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
