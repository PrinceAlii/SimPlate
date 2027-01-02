import CryptoKit
import Foundation
import PDFKit
import SimPlateCore

struct ChartProcedureAssociation: Codable, Hashable, Sendable {
    static let maximumLabelLength = 120

    let airportICAO: String
    let procedureLabel: String

    init(airportICAO: String, procedureLabel: String) throws {
        let airport = airportICAO.trimmingCharacters(in: .whitespacesAndNewlines)
        guard airport.utf8.count == 4, airport.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) })
        else {
            throw ChartLibraryError.invalidAirportICAO
        }

        let label = procedureLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        let disallowed = CharacterSet.controlCharacters.union(.newlines)
        guard !label.isEmpty,
            label.utf8.count <= Self.maximumLabelLength * 4,
            label.count <= Self.maximumLabelLength,
            label.rangeOfCharacter(from: disallowed) == nil
        else {
            throw ChartLibraryError.invalidProcedureLabel
        }

        self.airportICAO = airport.uppercased()
        self.procedureLabel = label
    }

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            airportICAO: values.decode(String.self, forKey: .airportICAO),
            procedureLabel: values.decode(String.self, forKey: .procedureLabel)
        )
    }
}

struct LocalChart: Codable, Hashable, Identifiable, Sendable {
    let id: UUID
    let originalFilename: String
    let displayName: String
    let importedAt: Date
    let byteCount: Int64
    let pageCount: Int
    let sha256: String?
    let pdfTitle: String?
    let pdfAuthor: String?
    let pdfSubject: String?
    var procedureAssociation: ChartProcedureAssociation? = nil

    var supportsPDFMetadata: Bool {
        pageCount > 0
    }
}

extension LocalChart {
    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(UUID.self, forKey: .id)
        originalFilename = try values.decode(String.self, forKey: .originalFilename)
        displayName = try values.decode(String.self, forKey: .displayName)
        importedAt = try values.decode(Date.self, forKey: .importedAt)
        byteCount = try values.decode(Int64.self, forKey: .byteCount)
        pageCount = try values.decode(Int.self, forKey: .pageCount)
        sha256 = try values.decodeIfPresent(String.self, forKey: .sha256)
        pdfTitle = try values.decodeIfPresent(String.self, forKey: .pdfTitle)
        pdfAuthor = try values.decodeIfPresent(String.self, forKey: .pdfAuthor)
        pdfSubject = try values.decodeIfPresent(String.self, forKey: .pdfSubject)
        // A damaged association should not invalidate the PDF record or the catalog.
        procedureAssociation = try? values.decodeIfPresent(
            ChartProcedureAssociation.self, forKey: .procedureAssociation)
    }
}

enum ChartLibraryError: LocalizedError {
    case unsupportedURL
    case unsupportedFormat
    case invalidPDF
    case lockedPDF
    case chartNotFound
    case missingPDF
    case invalidPageIndex
    case invalidPosition
    case invalidAirportICAO
    case invalidProcedureLabel

    var errorDescription: String? {
        switch self {
        case .unsupportedURL:
            "Choose a PDF from Files."
        case .unsupportedFormat:
            "Choose a PDF file."
        case .invalidPDF:
            "This file can’t be opened as a PDF."
        case .lockedPDF:
            "This PDF is locked."
        case .chartNotFound:
            "Chart details are unavailable."
        case .missingPDF:
            "The original PDF is missing from this device."
        case .invalidPageIndex:
            "Page numbers must start at zero."
        case .invalidPosition:
            "The saved chart view is invalid."
        case .invalidAirportICAO:
            "Enter a four-letter ICAO airport code."
        case .invalidProcedureLabel:
            "Enter a procedure name on one line, up to 120 characters."
        }
    }
}

/// Stores private chart PDFs, saved reader positions, and per-page annotation data.
/// The PDFs are copied byte for byte into Application Support and never edited in place.
actor ChartLibraryStore {
    private struct Catalog: Codable {
        static let currentVersion = 1

        var version = currentVersion
        var charts: [LocalChart] = []
    }

    private let rootDirectory: URL
    private let fileManager: FileManager

    init(rootDirectory: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        if let rootDirectory {
            self.rootDirectory = rootDirectory
        } else {
            let appSupport =
                fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? fileManager.temporaryDirectory
            self.rootDirectory =
                appSupport
                .appendingPathComponent("SimPlate", isDirectory: true)
                .appendingPathComponent("Library", isDirectory: true)
        }
    }

    func charts() throws -> [LocalChart] {
        let catalog = try loadCatalog()
        return catalog.charts.sorted {
            if $0.importedAt != $1.importedAt {
                return $0.importedAt > $1.importedAt
            }
            return $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending
        }
    }

    /// Copies a Files URL while its security-scoped access is active.
    /// The source name and PDF metadata are retained as catalog data; the stored filename is an ID.
    func importPDF(from sourceURL: URL) throws -> LocalChart {
        guard sourceURL.isFileURL else { throw ChartLibraryError.unsupportedURL }
        guard sourceURL.pathExtension.caseInsensitiveCompare("pdf") == .orderedSame else {
            throw ChartLibraryError.unsupportedFormat
        }

        let hasScopedAccess = sourceURL.startAccessingSecurityScopedResource()
        defer {
            if hasScopedAccess {
                sourceURL.stopAccessingSecurityScopedResource()
            }
        }

        try ensureDirectories()
        var catalog = try loadCatalog()

        let chartID = UUID()
        let chartsDirectory = directory("Charts")
        let stagedURL = chartsDirectory.appendingPathComponent("\(chartID.uuidString).importing.pdf")
        let finalURL = storedPDFURL(for: chartID)
        try? fileManager.removeItem(at: stagedURL)

        do {
            try copyCoordinatedFile(from: sourceURL, to: stagedURL)
            guard let document = PDFDocument(url: stagedURL) else {
                throw ChartLibraryError.invalidPDF
            }
            guard !document.isLocked else { throw ChartLibraryError.lockedPDF }
            guard document.pageCount > 0 else { throw ChartLibraryError.invalidPDF }

            let attributes = try fileManager.attributesOfItem(atPath: stagedURL.path)
            let byteCount = (attributes[.size] as? NSNumber)?.int64Value ?? 0
            guard byteCount > 0 else { throw ChartLibraryError.invalidPDF }

            let sourceName = sourceURL.lastPathComponent
            let sourceDisplayName = sourceURL.deletingPathExtension().lastPathComponent
            let record = LocalChart(
                id: chartID,
                originalFilename: sourceName,
                displayName: sourceDisplayName.isEmpty ? "Imported PDF" : sourceDisplayName,
                importedAt: Date(),
                byteCount: byteCount,
                pageCount: document.pageCount,
                sha256: try sha256(of: stagedURL),
                pdfTitle: metadata(document, key: PDFDocumentAttribute.titleAttribute),
                pdfAuthor: metadata(document, key: PDFDocumentAttribute.authorAttribute),
                pdfSubject: metadata(document, key: PDFDocumentAttribute.subjectAttribute)
            )

            try fileManager.moveItem(at: stagedURL, to: finalURL)
            catalog.charts.removeAll { $0.id == chartID }
            catalog.charts.append(record)
            do {
                try persist(catalog)
            } catch {
                try? fileManager.removeItem(at: finalURL)
                throw error
            }
            return record
        } catch {
            try? fileManager.removeItem(at: stagedURL)
            throw error
        }
    }

    func setProcedureAssociation(airportICAO: String, procedureLabel: String, for chartID: UUID) throws -> LocalChart {
        let association = try ChartProcedureAssociation(airportICAO: airportICAO, procedureLabel: procedureLabel)
        return try updateProcedureAssociation(association, for: chartID)
    }

    func removeProcedureAssociation(for chartID: UUID) throws -> LocalChart {
        try updateProcedureAssociation(nil, for: chartID)
    }

    private func updateProcedureAssociation(_ association: ChartProcedureAssociation?, for chartID: UUID) throws
        -> LocalChart
    {
        var catalog = try loadCatalog()
        guard let index = catalog.charts.firstIndex(where: { $0.id == chartID }) else {
            throw ChartLibraryError.chartNotFound
        }

        if catalog.charts[index].procedureAssociation != association {
            catalog.charts[index].procedureAssociation = association
            try persist(catalog)
        }
        return catalog.charts[index]
    }

    // MARK: Chart calibration

    /// Reads the stored PDF into memory and checks its SHA-256 against the catalog record. The returned
    /// `Data` is an independent copy, not a file mapping, so replacing or truncating the file afterwards
    /// can't change the bytes that were hashed and then rendered.
    func verifiedPDF(for chartID: UUID) throws -> VerifiedChartFile {
        let chart = try requireRecord(chartID)
        guard let recorded = chart.sha256?.lowercased(), ChartCalibrationSupport.isSHA256Hex(recorded) else {
            throw ChartCalibrationError.fileIdentityUnavailable
        }
        let url = storedPDFURL(for: chartID)
        guard fileManager.fileExists(atPath: url.path) else { throw ChartLibraryError.missingPDF }
        let data = try Data(contentsOf: url, options: [.uncached])
        let actual = ChartCalibrationSupport.sha256Hex(of: data)
        guard actual == recorded else { throw ChartCalibrationError.fileChanged }
        return VerifiedChartFile(data: data, sha256: actual)
    }

    /// Throws `ChartCalibrationStorageError.inputsUnreadable` when the file exists but can't be read.
    /// Saving a new calibration is still allowed in that state: the unreadable file is kept as a backup.
    func calibrationInputs(for chartID: UUID) throws -> [ChartCalibrationInputs] {
        try requireChart(chartID)
        switch calibrationFile(for: chartID).load() {
        case .none: return []
        case .records(let records): return records
        case .unreadable: throw ChartCalibrationStorageError.inputsUnreadable
        }
    }

    /// Re-fits the stored inputs and reports whether each one still matches the file on this device.
    func calibrationSummaries(for chartID: UUID) throws -> [ChartCalibrationSummary] {
        let records = try calibrationInputs(for: chartID)
        guard !records.isEmpty else { return [] }
        let verified = try? verifiedPDF(for: chartID)
        return ChartCalibrationSupport.summaries(for: records, verifiedSHA256: verified?.sha256)
    }

    /// Verifies the file, the page and the fit again, then replaces the calibration for the same
    /// revision, edition and page. The previous file stays in place if anything fails.
    func saveCalibration(_ inputs: ChartCalibrationInputs, for chartID: UUID) throws -> [ChartCalibrationSummary] {
        let verified = try verifiedPDF(for: chartID)
        guard inputs.binding.assetSHA256 == verified.sha256 else { throw ChartCalibrationError.fileChanged }
        guard let document = PDFDocument(data: verified.data) else { throw ChartLibraryError.invalidPDF }
        _ = try ChartCalibrationPageGate.geometry(for: document, pageNumber: inputs.binding.page)
        do {
            _ = try inputs.validated()
        } catch let error as CalibrationError {
            throw ChartCalibrationError.invalid(error)
        } catch ChartCalibrationInputsError.regionNotApproved {
            throw ChartCalibrationError.regionNotApproved
        } catch {
            throw ChartCalibrationError.unsupportedVersion
        }

        let file = calibrationFile(for: chartID)
        var records: [ChartCalibrationInputs] = []
        if case .records(let existing) = file.load() { records = existing }
        records.removeAll { $0.scopeKey == inputs.scopeKey }
        records.append(inputs)
        try file.save(records)
        return ChartCalibrationSupport.summaries(for: records, verifiedSHA256: verified.sha256)
    }

    func pdfURL(for chartID: UUID) throws -> URL {
        let catalog = try loadCatalog()
        guard catalog.charts.contains(where: { $0.id == chartID }) else {
            throw ChartLibraryError.chartNotFound
        }
        let url = storedPDFURL(for: chartID)
        guard fileManager.fileExists(atPath: url.path) else { throw ChartLibraryError.missingPDF }
        return url
    }

    func readerPosition(for chartID: UUID) throws -> ChartReaderPosition? {
        try requireChart(chartID)
        let url = positionURL(for: chartID)
        guard fileManager.fileExists(atPath: url.path) else { return nil }
        guard let data = try? Data(contentsOf: url),
            let position = try? JSONDecoder().decode(ChartReaderPosition.self, from: data),
            isValid(position)
        else {
            return nil
        }
        return position
    }

    func saveReaderPosition(_ position: ChartReaderPosition, for chartID: UUID) throws {
        try requireChart(chartID)
        guard isValid(position) else { throw ChartLibraryError.invalidPosition }
        try ensureDirectories()
        let data = try makeEncoder().encode(position)
        try data.write(to: positionURL(for: chartID), options: .atomic)
    }

    func pageInk(for chartID: UUID, pageIndex: Int) throws -> Data? {
        try requireChart(chartID)
        guard pageIndex >= 0 else { throw ChartLibraryError.invalidPageIndex }
        let url = inkURL(for: chartID, pageIndex: pageIndex)
        guard fileManager.fileExists(atPath: url.path) else { return nil }
        return try Data(contentsOf: url)
    }

    func pageInk(for chartID: UUID) throws -> [Int: Data] {
        try requireChart(chartID)
        let chartDirectory = directory("Annotations").appendingPathComponent(chartID.uuidString, isDirectory: true)
        guard fileManager.fileExists(atPath: chartDirectory.path) else { return [:] }

        let files = try fileManager.contentsOfDirectory(
            at: chartDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        var result: [Int: Data] = [:]
        for url in files where url.pathExtension == "ink" {
            let stem = url.deletingPathExtension().lastPathComponent
            guard stem.hasPrefix("page-"),
                let pageIndex = Int(stem.dropFirst("page-".count)),
                pageIndex >= 0
            else { continue }
            result[pageIndex] = try Data(contentsOf: url)
        }
        return result
    }

    func savePageInk(_ ink: Data?, for chartID: UUID, pageIndex: Int) throws {
        try requireChart(chartID)
        guard pageIndex >= 0 else { throw ChartLibraryError.invalidPageIndex }
        try ensureDirectories()
        let url = inkURL(for: chartID, pageIndex: pageIndex)
        guard let ink else {
            if fileManager.fileExists(atPath: url.path) {
                try fileManager.removeItem(at: url)
            }
            return
        }
        try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try ink.write(to: url, options: .atomic)
    }

    private var catalogURL: URL {
        rootDirectory.appendingPathComponent("catalog.json", isDirectory: false)
    }

    private var backupCatalogURL: URL {
        rootDirectory.appendingPathComponent("catalog.backup.json", isDirectory: false)
    }

    private func directory(_ name: String) -> URL {
        rootDirectory.appendingPathComponent(name, isDirectory: true)
    }

    private func storedPDFURL(for chartID: UUID) -> URL {
        directory("Charts").appendingPathComponent("\(chartID.uuidString).pdf", isDirectory: false)
    }

    private func calibrationFile(for chartID: UUID) -> ChartCalibrationFile {
        ChartCalibrationFile(
            url: directory("Calibrations").appendingPathComponent("\(chartID.uuidString).json", isDirectory: false),
            fileManager: fileManager
        )
    }

    private func requireRecord(_ chartID: UUID) throws -> LocalChart {
        guard let chart = try loadCatalog().charts.first(where: { $0.id == chartID }) else {
            throw ChartLibraryError.chartNotFound
        }
        return chart
    }

    private func positionURL(for chartID: UUID) -> URL {
        directory("Positions").appendingPathComponent("\(chartID.uuidString).json", isDirectory: false)
    }

    private func inkURL(for chartID: UUID, pageIndex: Int) -> URL {
        directory("Annotations")
            .appendingPathComponent(chartID.uuidString, isDirectory: true)
            .appendingPathComponent("page-\(pageIndex).ink", isDirectory: false)
    }

    private func requireChart(_ chartID: UUID) throws {
        guard try loadCatalog().charts.contains(where: { $0.id == chartID }) else {
            throw ChartLibraryError.chartNotFound
        }
    }

    private func ensureDirectories() throws {
        try fileManager.createDirectory(at: rootDirectory, withIntermediateDirectories: true)
        try fileManager.createDirectory(at: directory("Charts"), withIntermediateDirectories: true)
        try fileManager.createDirectory(at: directory("Positions"), withIntermediateDirectories: true)
        try fileManager.createDirectory(at: directory("Annotations"), withIntermediateDirectories: true)

        var chartDirectoryValues = URLResourceValues()
        chartDirectoryValues.isExcludedFromBackup = true
        var chartDirectory = directory("Charts")
        try chartDirectory.setResourceValues(chartDirectoryValues)
    }

    private func loadCatalog() throws -> Catalog {
        try ensureDirectories()

        var catalog: Catalog
        var needsWrite = false
        if fileManager.fileExists(atPath: catalogURL.path) {
            let data = try Data(contentsOf: catalogURL)
            if let decoded = decodeCatalog(data) {
                catalog = decoded
            } else if let backup = readValidBackup() {
                catalog = backup
                needsWrite = true
            } else {
                catalog = Catalog(charts: try recoverPDFRecords())
                needsWrite = true
            }
        } else if let backup = readValidBackup() {
            catalog = backup
            needsWrite = true
        } else {
            catalog = Catalog(charts: try recoverPDFRecords())
            needsWrite = !catalog.charts.isEmpty
        }

        let knownIDs = Set(catalog.charts.map(\.id))
        let orphaned = try recoverPDFRecords(excluding: knownIDs)
        if !orphaned.isEmpty {
            catalog.charts.append(contentsOf: orphaned)
            needsWrite = true
        }

        if needsWrite {
            try persist(catalog, keepBackup: false)
        }
        return catalog
    }

    private func readValidBackup() -> Catalog? {
        guard let data = try? Data(contentsOf: backupCatalogURL) else { return nil }
        return decodeCatalog(data)
    }

    private func decodeCatalog(_ data: Data) -> Catalog? {
        guard let catalog = try? JSONDecoder().decode(Catalog.self, from: data),
            catalog.version == Catalog.currentVersion
        else { return nil }
        return catalog
    }

    private func recoverPDFRecords(excluding knownIDs: Set<UUID> = []) throws -> [LocalChart] {
        let urls = try fileManager.contentsOfDirectory(
            at: directory("Charts"),
            includingPropertiesForKeys: [.fileSizeKey, .creationDateKey],
            options: [.skipsHiddenFiles]
        )
        return urls.compactMap { url in
            guard url.pathExtension.caseInsensitiveCompare("pdf") == .orderedSame,
                let id = UUID(uuidString: url.deletingPathExtension().lastPathComponent),
                !knownIDs.contains(id),
                let values = try? url.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
            else {
                return nil
            }
            let byteCount = Int64(values.fileSize ?? 0)
            guard byteCount > 0 else { return nil }
            let name = url.lastPathComponent
            return LocalChart(
                id: id,
                originalFilename: name,
                displayName: url.deletingPathExtension().lastPathComponent,
                importedAt: values.creationDate ?? .distantPast,
                byteCount: byteCount,
                pageCount: 0,
                sha256: try? sha256(of: url),
                pdfTitle: nil,
                pdfAuthor: nil,
                pdfSubject: nil
            )
        }
    }

    private func persist(_ catalog: Catalog, keepBackup: Bool = true) throws {
        try ensureDirectories()
        if keepBackup,
            fileManager.fileExists(atPath: catalogURL.path),
            let previous = try? Data(contentsOf: catalogURL),
            decodeCatalog(previous) != nil
        {
            try? previous.write(to: backupCatalogURL, options: .atomic)
        }
        let data = try makeEncoder().encode(catalog)
        try data.write(to: catalogURL, options: .atomic)
    }

    private func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }

    private func metadata(_ document: PDFDocument, key: PDFDocumentAttribute) -> String? {
        guard let value = document.documentAttributes?[key] as? String else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func copyCoordinatedFile(from sourceURL: URL, to destinationURL: URL) throws {
        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinationError: NSError?
        var copyError: Error?
        coordinator.coordinate(
            readingItemAt: sourceURL,
            options: .withoutChanges,
            error: &coordinationError
        ) { coordinatedURL in
            do {
                try fileManager.copyItem(at: coordinatedURL, to: destinationURL)
            } catch {
                copyError = error
            }
        }
        if let copyError { throw copyError }
        if let coordinationError { throw coordinationError }
    }

    private func isValid(_ position: ChartReaderPosition) -> Bool {
        position.pageIndex >= 0 && position.scale.isFinite && position.scale > 0 && position.x.isFinite
            && position.y.isFinite
    }

    private func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let data = try handle.read(upToCount: 1_048_576), !data.isEmpty {
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}
