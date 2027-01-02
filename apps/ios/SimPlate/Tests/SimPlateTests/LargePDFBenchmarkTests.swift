import Foundation
import PDFKit
import SimPlateCore
import Testing
import UIKit

@testable import SimPlate

/// Task 4.6: a harness that times opening and rendering a large PDF.
///
/// The numbers it records describe whatever machine ran it. On the iOS Simulator that is the host Mac, so
/// every report says so and none of it counts as a device result. VC-IOS-1 needs the oldest supported iPad,
/// with live telemetry and Pencil active, and this harness has neither.
///
/// The smoke test always runs on a short document to keep the harness working. The full run builds a
/// document that meets DR-0012 (at least 25 MiB and 200 pages) and is off unless `SIMPLATE_BENCHMARK=1` is set.
/// With `xcodebuild`, pass it as `TEST_RUNNER_SIMPLATE_BENCHMARK=1`. Set `TEST_RUNNER_SIMPLATE_BENCHMARK_OUTPUT`
/// to a file path to keep the JSON report.
@Suite("Large PDF open and render timing")
@MainActor
struct LargePDFBenchmarkTests {
    nonisolated static let fullRunEnabled = ProcessInfo.processInfo.environment["SIMPLATE_BENCHMARK"] == "1"

    @Test("the harness runs on a short document")
    func smoke() async throws {
        let report = try await BenchmarkHarness.run(
            document: SyntheticPDF.largeDocument(pages: 6), description: "smoke, 6 pages", renderedPages: 6)
        #expect(report.document.pages == 6)
        #expect(report.importMs.count == BenchmarkHarness.importRuns)
        #expect(report.sequentialRender.samples == 6)
        #expect(report.environment.label.contains("NOT A DEVICE"))
        #expect(report.firstRenderMs.allSatisfy { $0 > 0 })
    }

    @Test("times the 240-page large document (set SIMPLATE_BENCHMARK=1)", .enabled(if: fullRunEnabled))
    func fullRun() async throws {
        let data = SyntheticPDF.largeDocument(pages: 240)
        let report = try await BenchmarkHarness.run(
            document: data, description: "240 pages, one 400 x 400 incompressible image each", renderedPages: 40)
        #expect(report.document.pages >= 200)
        #expect(report.document.bytes >= 25 * 1_048_576)
        try BenchmarkHarness.write(report)
    }
}

struct BenchmarkReport: Codable {
    struct Environment: Codable {
        var label: String
        var kind: String
        var simulatorDevice: String?
        var simulatorModelIdentifier: String?
        var simulatorRuntime: String?
        var systemVersion: String
        var hostMachineModel: String
        var physicalMemoryBytes: UInt64
        var activeProcessors: Int
        var thermalState: String
        var lowPowerMode: Bool
        /// Whether the test bundle was built with assertions on (unoptimized) or optimized.
        var testBundleBuild: String
    }

    struct Document: Codable {
        var description: String
        var pages: Int
        var bytes: Int
        var sha256: String
    }

    struct Stats: Codable {
        var samples: Int
        var minMs: Double
        var medianMs: Double
        var p95Ms: Double
        var maxMs: Double
    }

    var environment: Environment
    var generatedAt: String
    var document: Document
    /// What each measurement covers, so a reader does not have to read the harness.
    var method: [String: String]
    /// `ChartLibraryStore.importPDF`: copy, open check, SHA-256 and catalog write.
    var importMs: [Double]
    /// `ChartLibraryStore.verifiedPDF`: read the stored file and check its SHA-256.
    var verifyMs: [Double]
    var openFromFileMs: [Double]
    var openFromDataMs: [Double]
    /// A new document, then page 1 drawn at the iPad fit size.
    var firstRenderMs: [Double]
    var lastPageRenderMs: Double
    var middlePageRenderMs: Double
    /// Pages drawn one after another from one open document.
    var sequentialRender: Stats
    var notCovered: [String]
}

enum BenchmarkHarness {
    static let importRuns = 3
    private static let openRuns = 5

    /// The reader on an 11-inch iPad shows a page in about this area, at 2x.
    private static let viewport = CGSize(width: 834, height: 1_100)
    private static let pixelScale: CGFloat = 2

    @MainActor
    static func run(document data: Data, description: String, renderedPages: Int) async throws -> BenchmarkReport {
        let sandbox = try Sandbox()
        defer { sandbox.remove() }
        let source = try sandbox.file(named: "Large synthetic document.pdf", data)
        var importTimes: [Double] = []
        var recordID: UUID?
        var sha = ""
        for _ in 0..<importRuns {
            let store = sandbox.makeStore(folder: "Library-\(importTimes.count)")
            let (record, ms) = try await timedAsync { try await store.importPDF(from: source) }
            importTimes.append(ms)
            recordID = record.id
            sha = record.sha256 ?? ""
        }
        let store = sandbox.makeStore(folder: "Library-\(importRuns - 1)")
        let id = try #require(recordID)
        let storedURL = try await store.pdfURL(for: id)

        var verifyTimes: [Double] = []
        var verified: VerifiedChartFile?
        for _ in 0..<openRuns {
            let (file, ms) = try await timedAsync { try await store.verifiedPDF(for: id) }
            verifyTimes.append(ms)
            verified = file
        }
        let bytes = try #require(verified).data

        var openFile: [Double] = []
        var pageCount = 0
        for _ in 0..<openRuns {
            let (document, ms) = timed { PDFDocument(url: storedURL) }
            openFile.append(ms)
            pageCount = try #require(document).pageCount
        }
        var openData: [Double] = []
        for _ in 0..<openRuns {
            let (document, ms) = timed { PDFDocument(data: bytes) }
            openData.append(ms)
            _ = try #require(document)
        }

        var firstRender: [Double] = []
        for _ in 0..<openRuns {
            let (_, ms) = try timed {
                let document = try #require(PDFDocument(url: storedURL))
                try renderFit(try #require(document.page(at: 0)))
            }
            firstRender.append(ms)
        }

        let document = try #require(PDFDocument(url: storedURL))
        let (_, middle) = try timed { try renderFit(try #require(document.page(at: pageCount / 2))) }
        let (_, last) = try timed { try renderFit(try #require(document.page(at: pageCount - 1))) }
        var sequential: [Double] = []
        for index in 0..<min(renderedPages, pageCount) {
            let (_, ms) = try timed { try renderFit(try #require(document.page(at: index))) }
            sequential.append(ms)
        }

        return BenchmarkReport(
            environment: environment(),
            generatedAt: ISO8601DateFormatter().string(from: Date()),
            document: .init(description: description, pages: pageCount, bytes: data.count, sha256: sha),
            method: [
                "import": "ChartLibraryStore.importPDF from a file in a temporary folder, new store each run",
                "verify": "ChartLibraryStore.verifiedPDF, the read and hash the calibration editor and preview use",
                "open": "PDFDocument(url:) on the stored file, and PDFDocument(data:) on the verified bytes",
                "render":
                    "PDFPageSurface.draw, the call the reader's tiled layer makes, into one bitmap the size of the page fitted to \(Int(viewport.width)) x \(Int(viewport.height)) points at \(Int(pixelScale))x",
                "firstRender": "open a new PDFDocument, then render page 1",
                "sequentialRender": "pages 1 to N drawn in order from one open document",
                "clock": "monotonic, milliseconds, process already warm for the first import",
            ],
            importMs: importTimes.map(round1),
            verifyMs: verifyTimes.map(round1),
            openFromFileMs: openFile.map(round1),
            openFromDataMs: openData.map(round1),
            firstRenderMs: firstRender.map(round1),
            lastPageRenderMs: round1(last),
            middlePageRenderMs: round1(middle),
            sequentialRender: stats(sequential),
            notCovered: [
                "Any physical iPad or iPhone, including the oldest supported iPad",
                "Live telemetry",
                "Apple Pencil input",
                "Memory use and thermal behavior under load",
                "The reader's CATiledLayer tile scheduling, zoom and scrolling",
                "The official chart PDFs",
            ]
        )
    }

    @MainActor
    static func write(_ report: BenchmarkReport) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(report)
        let path =
            ProcessInfo.processInfo.environment["SIMPLATE_BENCHMARK_OUTPUT"]
            ?? NSTemporaryDirectory() + "simplate-large-pdf-benchmark.json"
        try data.write(to: URL(fileURLWithPath: path))
        print("SIMPLATE_BENCHMARK_REPORT \(path)")
        print(String(decoding: data, as: UTF8.self))
    }

    // MARK: Measurement

    private static func environment() -> BenchmarkReport.Environment {
        let env = ProcessInfo.processInfo.environment
        #if targetEnvironment(simulator)
            let kind = "simulator"
            let label = "SIMULATOR RESULT, NOT A DEVICE MEASUREMENT. Timings come from the host Mac."
        #else
            let kind = "device"
            let label = "DEVICE RESULT"
        #endif
        let build = _isDebugAssertConfiguration() ? "unoptimized, assertions on" : "optimized"
        let thermal: String
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: thermal = "nominal"
        case .fair: thermal = "fair"
        case .serious: thermal = "serious"
        case .critical: thermal = "critical"
        @unknown default: thermal = "unknown"
        }
        return .init(
            label: label,
            kind: kind,
            simulatorDevice: env["SIMULATOR_DEVICE_NAME"],
            simulatorModelIdentifier: env["SIMULATOR_MODEL_IDENTIFIER"],
            simulatorRuntime: env["SIMULATOR_RUNTIME_VERSION"],
            systemVersion: UIDevice.current.systemVersion,
            hostMachineModel: sysctlString("hw.model") ?? "unknown",
            physicalMemoryBytes: ProcessInfo.processInfo.physicalMemory,
            activeProcessors: ProcessInfo.processInfo.activeProcessorCount,
            thermalState: thermal,
            lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled,
            testBundleBuild: build
        )
    }

    private static func sysctlString(_ name: String) -> String? {
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
        return String(cString: buffer)
    }

    /// Draws one page fitted to the viewport into a fresh bitmap and reads a pixel back so the work is done.
    private static func renderFit(_ page: PDFPage) throws {
        let pageRef = try #require(page.pageRef)
        let surface = PDFPageSurface.size(for: pageRef)
        let fit = min(viewport.width / surface.width, viewport.height / surface.height)
        let scale = fit * pixelScale
        let width = max(Int((surface.width * scale).rounded(.up)), 1)
        let height = max(Int((surface.height * scale).rounded(.up)), 1)
        let context = try #require(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 1, y: -1)
        context.scaleBy(x: scale, y: scale)
        PDFPageSurface.draw(pageRef, in: context, surface: CGRect(origin: .zero, size: surface))
        _ = try #require(context.makeImage())
        // The timing means nothing if the page came out blank.
        let bytes = try #require(context.data).assumingMemoryBound(to: UInt8.self)
        let sampled = stride(from: 0, to: context.bytesPerRow * height, by: 997 * 4)
        #expect(sampled.contains { bytes[$0] < 250 || bytes[$0 + 1] < 250 }, "a rendered page came out blank")
    }

    private static func timed<T>(_ body: () throws -> T) rethrows -> (T, Double) {
        let start = DispatchTime.now().uptimeNanoseconds
        let value = try body()
        return (value, Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000)
    }

    private static func timedAsync<T>(_ body: () async throws -> T) async rethrows -> (T, Double) {
        let start = DispatchTime.now().uptimeNanoseconds
        let value = try await body()
        return (value, Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000)
    }

    private static func round1(_ value: Double) -> Double { (value * 10).rounded() / 10 }

    private static func stats(_ samples: [Double]) -> BenchmarkReport.Stats {
        let sorted = samples.sorted()
        guard !sorted.isEmpty else { return .init(samples: 0, minMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0) }
        func percentile(_ fraction: Double) -> Double {
            sorted[min(sorted.count - 1, Int((Double(sorted.count - 1) * fraction).rounded(.up)))]
        }
        return .init(
            samples: sorted.count, minMs: round1(sorted[0]), medianMs: round1(percentile(0.5)),
            p95Ms: round1(percentile(0.95)), maxMs: round1(sorted[sorted.count - 1]))
    }
}
