# Task 1.4 results: Swift and C# golden-file consumers

Date: 2026-12-31. Nothing staged or committed.

## Environment
- macOS 27.2.1, arm64
- Swift 6.4.4 (swiftlang-6.4.4.3.6), Xcode 27.3 (27C47)
- .NET SDK 10.0.405, runtime 10.0.16, at /usr/local/share/dotnet. It was not installed when the task started and was added by the caller during the run. PATH was set per command, nothing installed by this task.
- Node 24.22.2 for the TypeScript regression run

## Runs
| Command | Exit | Result |
| --- | --- | --- |
| `swift test` in apps/ios/SimPlateCore | 0 | 14 tests in 2 suites passed, 89 test cases (9 has-examples, 9 unsupported-major, 9 higher-minor, 22 valid golden, 31 invalid golden, 9 other) |
| `dotnet test SimPlate.SimBridge.sln` in apps/simbridge | 0 | 89 total, 89 passed, 0 failed |
| `npm test` at repo root | 0 | 80 contract tests and 36 fixture tests passed |
| `npm run typecheck` at repo root | 0 | tsc --noEmit clean |

Before the dotnet SDK was available, the C# code was not compiled. The first compile and test run happened after the SDK arrived and passed without code changes after the one-pass writing, apart from two edits made before the first run (manual leap-year check, simpler `$ref` scope).

## Approach
Golden files and schemas are read in place from /Users/ali/dev/SimPlate/contracts at test time (found by walking up from the test file or binary, or from SIMPLATE_CONTRACTS_DIR). Both stacks use a keyword-subset JSON Schema interpreter that refuses to load a schema with an unsupported keyword (DR-0013). Same cases as the TypeScript suite: valid accepted, invalid rejected, unknown major (2.0, 0.9, 10.1, an overflowing major) gives `unsupported_schema_version`, higher minor 1.7 accepted. Extra validator-behavior tests (bool vs number, 10.0 as integer, trailing newline against `$`, impossible date, non-object, non-JSON, unknown keyword at load, unresolvable `$ref`).

No schema or golden file was changed. The existing schemas needed no fix.

## Not run
- Swift on an iOS simulator or device (the package ran as a macOS SwiftPM test).
- C# on Windows. WPF, tray and SimConnect projects do not exist yet.
- No user-facing strings were introduced. Error strings in the validators are developer diagnostics and are not displayed (UI_AND_COPY_RULES review: no rendered surface changed).

## Paths added
- apps/ios/SimPlateCore/Package.swift
- apps/ios/SimPlateCore/Sources/SimPlateCore/JSONValue.swift
- apps/ios/SimPlateCore/Sources/SimPlateCore/ContractValidator.swift
- apps/ios/SimPlateCore/Tests/SimPlateCoreTests/GoldenTests.swift
- apps/simbridge/SimPlate.SimBridge.sln
- apps/simbridge/src/SimPlate.Contracts/SimPlate.Contracts.csproj
- apps/simbridge/src/SimPlate.Contracts/ContractValidator.cs
- apps/simbridge/tests/SimPlate.Contracts.Tests/SimPlate.Contracts.Tests.csproj
- apps/simbridge/tests/SimPlate.Contracts.Tests/ContractFiles.cs
- apps/simbridge/tests/SimPlate.Contracts.Tests/GoldenTests.cs
- docs/decisions/DR-0013-swift-csharp-schema-validation.md
- .agents/tasks/simplate-1-3-to-1-6/results-1-4.md

## Paths changed
- docs/ACCEPTANCE_MATRIX.md (VC-CONTRACT-3 passed with environment; last-updated line)
- .kiro/specs/simplate-release/tasks.md (item 1.4 checked)
- docs/decisions/README.md (DR-0013 row)
- docs/decisions/DR-0010-contract-format.md (evidence line)
- .gitignore (.build/, .swiftpm/, bin/, obj/)

Build output directories (apps/ios/SimPlateCore/.build, apps/simbridge/**/bin and obj) are generated and ignored.
