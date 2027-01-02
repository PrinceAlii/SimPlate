import Foundation

@testable import SimPlateCore

/// The .NET SDK and the SimBridge sources, for tests that launch the real host.
struct DotNetToolchain: Sendable {
    let dotnet: URL
    let simbridge: URL

    var hostDLL: URL { simbridge.appendingPathComponent("src/SimPlate.Host/bin/Debug/net10.0/SimPlate.Host.dll") }
    var fakeAdapterDLL: URL {
        simbridge.appendingPathComponent("tests/SimPlate.FakeAdapter/bin/Debug/net10.0/SimPlate.FakeAdapter.dll")
    }

    /// The toolchain, or `nil` when there is no `dotnet` that works for `apps/simbridge` (not installed, or no SDK that
    /// `global.json` accepts, or `SIMPLATE_SKIP_HOST_TESTS` is set). The tests that need it are then skipped.
    static func locate() -> DotNetToolchain? {
        let simbridge = BridgeTestContracts.repositoryRoot.appendingPathComponent("apps/simbridge")
        guard FileManager.default.fileExists(atPath: simbridge.appendingPathComponent("SimPlate.SimBridge.sln").path)
        else {
            return nil
        }
        let environment = ProcessInfo.processInfo.environment
        // For a machine that has .NET but should not run these tests, and to check the skip.
        if environment["SIMPLATE_SKIP_HOST_TESTS"] != nil { return nil }
        var candidates: [String] = []
        candidates += (environment["PATH"] ?? "").split(separator: ":").map { "\($0)/dotnet" }
        if let root = environment["DOTNET_ROOT"] { candidates.append("\(root)/dotnet") }
        candidates += [
            "/usr/local/share/dotnet/dotnet", "/opt/homebrew/bin/dotnet", "/usr/local/bin/dotnet",
            NSHomeDirectory() + "/.dotnet/dotnet",
        ]
        for path in candidates where FileManager.default.isExecutableFile(atPath: path) {
            let toolchain = DotNetToolchain(dotnet: URL(fileURLWithPath: path), simbridge: simbridge)
            if let result = try? toolchain.runSynchronously(["--version"]), result.status == 0 { return toolchain }
        }
        return nil
    }

    private func environment() -> [String: String] {
        var environment = ProcessInfo.processInfo.environment
        environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1"
        environment["DOTNET_NOLOGO"] = "1"
        environment["DOTNET_SKIP_FIRST_TIME_EXPERIENCE"] = "1"
        return environment
    }

    func runSynchronously(_ arguments: [String]) throws -> (status: Int32, output: String) {
        let process = Process()
        process.executableURL = dotnet
        process.arguments = arguments
        process.currentDirectoryURL = simbridge
        process.environment = environment()
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    private static let building = BuildOnce()

    /// Builds the host and the fake adapter once per test run. The build is incremental, so an unchanged tree costs a few seconds.
    func build() async throws {
        try await Self.building.run {
            for project in [
                "src/SimPlate.Host/SimPlate.Host.csproj", "tests/SimPlate.FakeAdapter/SimPlate.FakeAdapter.csproj",
            ] {
                let result = try await Task.detached {
                    try runSynchronously(["build", project, "--nologo", "-v", "q", "-c", "Debug"])
                }
                .value
                guard result.status == 0 else { throw HostError.buildFailed(project, result.output) }
            }
        }
    }

    private actor BuildOnce {
        private var task: Task<Void, Error>?

        func run(_ work: @escaping @Sendable () async throws -> Void) async throws {
            if task == nil { task = Task { try await work() } }
            try await task!.value
        }
    }
}

enum HostError: Error, CustomStringConvertible {
    case buildFailed(String, String)
    case timeout(String, String)
    case startFailed(String)

    var description: String {
        switch self {
        case .buildFailed(let project, let output): "dotnet build \(project) failed:\n\(output)"
        case .timeout(let what, let output): "timed out waiting for \(what). Host output so far:\n\(output)"
        case .startFailed(let output): "the host did not start:\n\(output)"
        }
    }
}

/// The JSON lines the host writes to standard output, minus the per-snapshot `telemetry` lines, which are only counted.
final class HostOutput: @unchecked Sendable {
    private let lock = NSLock()
    private var buffer = Data()
    private var events: [[String: JSONValue]] = []
    private var history: [String] = []
    private(set) var telemetryLines = 0

    func ingest(_ data: Data) {
        lock.withLock {
            buffer.append(data)
            while let newline = buffer.firstIndex(of: 0x0A) {
                let line = buffer[buffer.startIndex..<newline]
                buffer.removeSubrange(buffer.startIndex...newline)
                guard case .object(let object)? = try? JSONValue.parse(Data(line)) else {
                    history.append(String(decoding: line, as: UTF8.self))
                    continue
                }
                if case .string("telemetry")? = object["event"] {
                    telemetryLines += 1
                } else {
                    events.append(object)
                    history.append(String(decoding: line, as: UTF8.self))
                }
            }
        }
    }

    var transcript: String { lock.withLock { history.joined(separator: "\n") } }

    /// Removes and returns the first event with this name that satisfies `predicate`.
    func take(_ name: String, where predicate: ([String: JSONValue]) -> Bool = { _ in true }) -> [String: JSONValue]? {
        lock.withLock {
            guard
                let index = events.firstIndex(where: {
                    if case .string(name)? = $0["event"] { return predicate($0) }
                    return false
                })
            else { return nil }
            return events.remove(at: index)
        }
    }

    func next(
        _ name: String, timeout: Duration = .seconds(20),
        where predicate: @escaping ([String: JSONValue]) -> Bool = { _ in true }
    ) async throws -> [String: JSONValue] {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while clock.now < deadline {
            if let event = take(name, where: predicate) { return event }
            try await Task.sleep(for: .milliseconds(20))
        }
        throw HostError.timeout("host event \(name)", transcript)
    }
}

/// One launched `SimPlate.Host` with the fake adapter, on loopback, with `--developer-control`.
final class BridgeHostProcess: @unchecked Sendable {
    let output: HostOutput
    let port: Int
    let fingerprint: String
    private let process: Process
    private let input: FileHandle
    private let readsStandardInput: Bool

    var endpoint: URL { URL(string: "https://127.0.0.1:\(port)")! }

    private init(
        process: Process, input: FileHandle, output: HostOutput, port: Int, fingerprint: String,
        readsStandardInput: Bool
    ) {
        self.readsStandardInput = readsStandardInput
        self.output = output
        self.process = process
        self.input = input
        self.port = port
        self.fingerprint = fingerprint
    }

    /// A port nothing listens on now, so a restarted host can use the same address.
    static func freePort() throws -> Int {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw HostError.startFailed("no socket") }
        defer { close(descriptor) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = UInt32(0x7F00_0001).bigEndian
        address.sin_port = 0
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let named = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
        }
        guard bound == 0, named == 0 else { throw HostError.startFailed("no free port") }
        return Int(UInt16(bigEndian: address.sin_port))
    }

    static func start(
        _ toolchain: DotNetToolchain, port: Int, dataDirectory: URL, pairingFile: URL, chartFolder: URL?,
        developerControl: Bool = true
    ) async throws -> BridgeHostProcess {
        try await toolchain.build()
        let process = Process()
        process.executableURL = toolchain.dotnet
        var arguments = [
            toolchain.hostDLL.path, "--adapter", toolchain.dotnet.path, "--adapter-arg", toolchain.fakeAdapterDLL.path,
            "--port", String(port), "--data-dir", dataDirectory.path, "--pairing-file", pairingFile.path,
        ]
        if developerControl { arguments.append("--developer-control") }
        if let chartFolder { arguments += ["--folder", chartFolder.path] }
        process.arguments = arguments
        var environment = ProcessInfo.processInfo.environment
        environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1"
        environment["DOTNET_NOLOGO"] = "1"
        process.environment = environment

        let output = HostOutput()
        let outPipe = Pipe()
        let inPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = outPipe
        process.standardInput = inPipe
        outPipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if !data.isEmpty { output.ingest(data) }
        }
        try process.run()

        let certificate = try await output.next("certificate", timeout: .seconds(30))
        guard case .string(let fingerprint)? = certificate["fingerprint"] else {
            throw HostError.startFailed(output.transcript)
        }
        let host = BridgeHostProcess(
            process: process, input: inPipe.fileHandleForWriting, output: output, port: port, fingerprint: fingerprint,
            readsStandardInput: developerControl)
        do {
            _ = try await output.next("server_started", timeout: .seconds(30))
            if developerControl { _ = try await output.next("developer_control", timeout: .seconds(10)) }
        } catch {
            await host.stop()
            throw error
        }
        return host
    }

    private static func render(_ value: JSONValue) -> String {
        switch value {
        case .null: "null"
        case .bool(let flag): flag ? "true" : "false"
        case .number(let number): String(number)
        case .string(let text): "\"\(text)\""
        case .array(let items): "[" + items.map(render).joined(separator: ",") + "]"
        case .object(let object):
            "{" + object.map { "\"\($0.key)\":\(render($0.value))" }.sorted().joined(separator: ",") + "}"
        }
    }

    /// Runs the host with these arguments and waits for it to exit. For arguments the host refuses.
    static func runToExit(_ toolchain: DotNetToolchain, arguments: [String]) async throws -> (
        status: Int32, output: String
    ) {
        try await toolchain.build()
        return try await Task.detached {
            let process = Process()
            process.executableURL = toolchain.dotnet
            process.arguments = [toolchain.hostDLL.path] + arguments
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            process.standardInput = FileHandle.nullDevice
            try process.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return (process.terminationStatus, String(decoding: data, as: UTF8.self))
        }.value
    }

    // MARK: Developer control

    func send(_ command: [String: Any]) throws {
        var data = try JSONSerialization.data(withJSONObject: command, options: [.sortedKeys])
        data.append(0x0A)
        try input.write(contentsOf: data)
    }

    /// Creates the one active invite. Returns the QR code text and the manual code.
    func createInvite() async throws -> (qr: String, manualCode: String) {
        try send(["command": "invite"])
        let event = try await output.next("developer_invite")
        guard case .object(let invite)? = event["invite"], case .string(let code)? = event["manualCode"] else {
            throw HostError.startFailed("no invite in \(event)")
        }
        return (Self.render(.object(invite)), code)
    }

    /// The requests waiting for approval, with the string the bridge shows for each.
    func pending() async throws -> [String: String] {
        try send(["command": "pending"])
        let event = try await output.next("developer_pending")
        guard case .array(let items)? = event["pending"] else { return [:] }
        var result: [String: String] = [:]
        for case .object(let item) in items {
            if case .string(let id)? = item["requestId"], case .string(let text)? = item["authenticationString"] {
                result[id] = text
            }
        }
        return result
    }

    /// Waits until the bridge lists a request, then returns the string it shows.
    func waitForPending(_ requestID: String, timeout: Duration = .seconds(20)) async throws -> String {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while clock.now < deadline {
            if let text = try await pending()[requestID] { return text }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw HostError.timeout("request \(requestID) in the approval list", output.transcript)
    }

    struct Result: Equatable {
        let ok: Bool
        let code: String?
    }

    func command(_ command: [String: Any]) async throws -> Result {
        try send(command)
        let event = try await output.next("developer_result")
        guard case .bool(let ok)? = event["ok"] else { throw HostError.startFailed("no result in \(event)") }
        var code: String?
        if case .string(let text)? = event["code"] { code = text }
        return Result(ok: ok, code: code)
    }

    func approve(_ requestID: String, authenticationString: String) async throws -> Result {
        try await command([
            "command": "approve", "requestId": requestID, "authenticationString": authenticationString,
            "remoteAccess": false,
        ])
    }

    func revoke(_ deviceID: String) async throws -> Result {
        try await command(["command": "revoke", "deviceId": deviceID])
    }

    // MARK: Stopping

    /// Closes standard input, which stops the host, and waits for it. Ends the process if it does not stop.
    func stop() async {
        try? input.close()
        // Without the developer control the host does not read standard input. Ctrl+C is how it stops.
        if !readsStandardInput { process.interrupt() }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(15))
        while process.isRunning && clock.now < deadline { try? await Task.sleep(for: .milliseconds(50)) }
        if process.isRunning {
            process.interrupt()
            try? await Task.sleep(for: .seconds(2))
        }
        if process.isRunning { process.terminate() }
    }

    var exitCode: Int32? { process.isRunning ? nil : process.terminationStatus }
}
