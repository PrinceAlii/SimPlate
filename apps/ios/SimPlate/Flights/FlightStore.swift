import Foundation
import SimPlateCore

/// A saved flight and the time of its last local change. The contract has no such field, so it sits beside the
/// document.
struct StoredFlight: Codable, Equatable, Identifiable, Sendable {
    var flight: Flight
    var updatedAt: Date

    var id: String { flight.flightId }
}

struct FlightListing: Equatable, Sendable {
    var flights: [StoredFlight]
    /// Files that exist but could not be decoded. They are left on disk.
    var unreadable: Int
}

enum FlightStoreError: Error, Equatable {
    case invalidFlightID
}

/// Keeps each flight in its own folder under Application Support: `flight.json` for the document and
/// `annotations.jsonl` for the local annotation log, one step per line in the order it was applied. The chart
/// PDFs are not here. They stay in the chart library and are matched by file hash.
actor FlightStore {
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
            self.rootDirectory = appSupport.appendingPathComponent("SimPlate", isDirectory: true)
                .appendingPathComponent("Flights", isDirectory: true)
        }
    }

    // MARK: Flights

    func listing() -> FlightListing {
        guard
            let folders = try? fileManager.contentsOfDirectory(
                at: rootDirectory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
        else { return FlightListing(flights: [], unreadable: 0) }
        var flights: [StoredFlight] = []
        var unreadable = 0
        for folder in folders {
            let file = folder.appendingPathComponent("flight.json", isDirectory: false)
            guard fileManager.fileExists(atPath: file.path) else { continue }
            if let data = try? Data(contentsOf: file),
                let stored = try? Self.decoder.decode(StoredFlight.self, from: data),
                stored.flight.flightId == folder.lastPathComponent
            {
                flights.append(stored)
            } else {
                unreadable += 1
            }
        }
        flights.sort { $0.updatedAt > $1.updatedAt }
        return FlightListing(flights: flights, unreadable: unreadable)
    }

    func save(_ stored: StoredFlight) throws {
        let folder = try directory(for: stored.flight.flightId)
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        let data = try Self.encoder.encode(stored)
        try data.write(to: folder.appendingPathComponent("flight.json", isDirectory: false), options: .atomic)
    }

    /// Removes the flight, its notes and its annotation log.
    func delete(flightId: String) throws {
        let folder = try directory(for: flightId)
        if fileManager.fileExists(atPath: folder.path) { try fileManager.removeItem(at: folder) }
    }

    // MARK: Annotation log

    func annotationSteps(flightId: String) -> [AnnotationStep] {
        guard let folder = try? directory(for: flightId),
            let data = try? Data(contentsOf: folder.appendingPathComponent("annotations.jsonl", isDirectory: false))
        else { return [] }
        // A write cut short by a crash leaves an unreadable last line. It is skipped, and the steps before it stay.
        return data.split(separator: UInt8(ascii: "\n")).compactMap { line in
            try? Self.plainDecoder.decode(AnnotationStep.self, from: Data(line))
        }
    }

    func appendAnnotationStep(_ step: AnnotationStep, flightId: String) throws {
        let folder = try directory(for: flightId)
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent("annotations.jsonl", isDirectory: false)
        var line = try Self.plainEncoder.encode(step)
        line.append(UInt8(ascii: "\n"))
        if !fileManager.fileExists(atPath: url.path) {
            try line.write(to: url, options: .atomic)
            return
        }
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: line)
        try handle.synchronize()
    }

    // MARK: Paths

    /// Flight ids come from the importers and match `^[A-Za-z0-9_-]{6,64}$`, so they are safe as a folder name.
    /// Anything else is refused before it can reach the file system.
    private func directory(for flightId: String) throws -> URL {
        let bytes = Array(flightId.utf8)
        guard (6...64).contains(bytes.count),
            bytes.allSatisfy({
                ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x5F
                    || $0 == 0x2D
            })
        else { throw FlightStoreError.invalidFlightID }
        return rootDirectory.appendingPathComponent(flightId, isDirectory: true)
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()

    private static let plainEncoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }()

    private static let plainDecoder = JSONDecoder()
}
