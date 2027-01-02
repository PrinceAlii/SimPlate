import Foundation
import PDFKit
import SimPlateCore
import Testing

@testable import SimPlate

/// VC-READ-4 and R8.6: private import stores the original bytes and never changes them.
@Suite("Private PDF import keeps the original bytes")
struct PrivateImportByteIdentityTests {
    struct Sample: Sendable, CustomTestStringConvertible {
        let name: String
        let data: Data
        let pages: Int
        var testDescription: String { name }
    }

    private static func pages(rotate: Int = 0) -> [SyntheticPDF.Page] {
        [
            SyntheticPDF.Page(
                mediaWidth: 200, mediaHeight: 100, rotate: rotate,
                content: "BT /F1 12 Tf 20 40 Td (\(SyntheticPDF.label)) Tj ET")
        ]
    }

    /// Sizes at, just under and just over the 1 MiB chunk the hash reads, plus rotated and multi-page files.
    static let samples: [Sample] = [
        Sample(name: "one page", data: SyntheticPDF.build(pages: pages()), pages: 1),
        Sample(name: "rotated 90", data: SyntheticPDF.build(pages: pages(rotate: 90)), pages: 1),
        Sample(name: "review plate, rotated 270", data: ReviewPlate.pdf(rotate: 270, title: "Plate"), pages: 1),
        Sample(
            name: "two pages",
            data: SyntheticPDF.build(pages: pages() + pages(rotate: 180), title: "Två sidor (test)"), pages: 2),
        Sample(
            name: "1 MiB - 1", data: SyntheticPDF.build(pages: pages(), exactSize: 1_048_575), pages: 1),
        Sample(name: "1 MiB", data: SyntheticPDF.build(pages: pages(), exactSize: 1_048_576), pages: 1),
        Sample(
            name: "1 MiB + 1", data: SyntheticPDF.build(pages: pages(), exactSize: 1_048_577), pages: 1),
        Sample(
            name: "3 MiB + 17", data: SyntheticPDF.build(pages: pages(), exactSize: 3 * 1_048_576 + 17), pages: 1),
    ]

    @Test("stores the same bytes and records their SHA-256", arguments: samples)
    func storesSameBytes(sample: Sample) async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let filename = "Plate – ILS 34L (\(sample.name)).pdf"
        let source = try sandbox.file(named: filename, sample.data)
        let store = sandbox.makeStore()

        let record = try await store.importPDF(from: source)

        let storedURL = try await store.pdfURL(for: record.id)
        #expect(storedURL != source)
        #expect(storedURL.pathExtension == "pdf")
        let stored = try Data(contentsOf: storedURL)
        #expect(stored.count == sample.data.count)
        #expect(stored == sample.data, "stored bytes differ from the source")
        #expect(try Data(contentsOf: source) == sample.data, "the source file changed")

        let expectedDigest = sha256Hex(sample.data)
        #expect(record.sha256 == expectedDigest)
        #expect(record.byteCount == Int64(sample.data.count))
        #expect(record.pageCount == sample.pages)
        #expect(record.originalFilename == filename)
        #expect(record.displayName == "Plate – ILS 34L (\(sample.name))")

        let verified = try await store.verifiedPDF(for: record.id)
        #expect(verified.data == sample.data)
        #expect(verified.sha256 == expectedDigest)
    }

    @Test("leaves the stored file alone through position, ink, link and calibration writes")
    func laterWritesDoNotTouchThePDF() async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let original = ReviewPlate.pdf(rotate: 90, title: "Plate")
        let source = try sandbox.file(named: "plate.pdf", original)
        let store = sandbox.makeStore()
        let record = try await store.importPDF(from: source)
        let storedURL = try await store.pdfURL(for: record.id)
        let before = try FileManager.default.attributesOfItem(atPath: storedURL.path)

        try await store.saveReaderPosition(
            ChartReaderPosition(pageIndex: 0, scale: 2, x: 0.4, y: 0.6, rotation: 1), for: record.id)
        try await store.savePageInk(Data([1, 2, 3]), for: record.id, pageIndex: 0)
        _ = try await store.setProcedureAssociation(
            airportICAO: "YSYD", procedureLabel: "ILS Z RWY 34L", for: record.id)
        let summaries = try await store.saveCalibration(
            ReviewCalibration.inputs(sha: try #require(record.sha256)), for: record.id)
        _ = try await store.removeProcedureAssociation(for: record.id)
        try await store.savePageInk(nil, for: record.id, pageIndex: 0)

        #expect(summaries.count == 1)
        #expect(try Data(contentsOf: storedURL) == original)
        let after = try FileManager.default.attributesOfItem(atPath: storedURL.path)
        #expect(after[.modificationDate] as? Date == before[.modificationDate] as? Date)
        #expect(after[.size] as? NSNumber == before[.size] as? NSNumber)

        // A second store on the same folder sees the same file and digest.
        let reopened = sandbox.makeStore()
        let charts = try await reopened.charts()
        #expect(charts.map(\.sha256) == [sha256Hex(original)])
        #expect(try await reopened.verifiedPDF(for: record.id).data == original)
    }

    @Test("rebuilds a lost catalog from the stored file without changing it")
    func recoversCatalogWithSameDigest() async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let original = SyntheticPDF.build(pages: Self.pages(), exactSize: 1_048_577)
        let store = sandbox.makeStore()
        let record = try await store.importPDF(from: try sandbox.file(named: "plate.pdf", original))

        for name in ["catalog.json", "catalog.backup.json"] {
            try? FileManager.default.removeItem(at: sandbox.storeRoot.appendingPathComponent(name))
        }
        let recovered = try await sandbox.makeStore().charts()

        #expect(recovered.count == 1)
        #expect(recovered.first?.id == record.id)
        #expect(recovered.first?.sha256 == sha256Hex(original))
        #expect(recovered.first?.byteCount == Int64(original.count))
        let storedURL = try await sandbox.makeStore().pdfURL(for: record.id)
        #expect(try Data(contentsOf: storedURL) == original)
    }

    @Test("keeps imported PDFs out of the OS backup")
    func excludesChartsFromBackup() async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let store = sandbox.makeStore()
        let record = try await store.importPDF(
            from: try sandbox.file(named: "plate.pdf", SyntheticPDF.build(pages: Self.pages())))
        let storedURL = try await store.pdfURL(for: record.id)
        let directory = storedURL.deletingLastPathComponent()
        #expect(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    }

    @Test("imports the same bytes twice as two records with one digest")
    func importsTwice() async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let data = SyntheticPDF.build(pages: Self.pages())
        let store = sandbox.makeStore()
        let first = try await store.importPDF(from: try sandbox.file(named: "a.pdf", data))
        let second = try await store.importPDF(from: try sandbox.file(named: "b.pdf", data))
        #expect(first.id != second.id)
        #expect(first.sha256 == second.sha256)
        #expect(try Data(contentsOf: try await store.pdfURL(for: first.id)) == data)
        #expect(try Data(contentsOf: try await store.pdfURL(for: second.id)) == data)
    }

    @Test("a file that isn't a PDF leaves nothing behind")
    func rejectedFilesLeaveNothing() async throws {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let store = sandbox.makeStore()

        let notPDF = try sandbox.file(named: "plate.pdf", Data("not a pdf".utf8))
        await #expect(throws: ChartLibraryError.invalidPDF) { try await store.importPDF(from: notPDF) }
        let wrongType = try sandbox.file(named: "plate.txt", SyntheticPDF.build(pages: Self.pages()))
        await #expect(throws: ChartLibraryError.unsupportedFormat) { try await store.importPDF(from: wrongType) }

        let chartsFolder = sandbox.storeRoot.appendingPathComponent("Charts", isDirectory: true)
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: chartsFolder.path)
        #expect(leftovers.isEmpty, "\(leftovers)")
        #expect(try await store.charts().isEmpty)
        #expect(try Data(contentsOf: notPDF) == Data("not a pdf".utf8))
    }
}
