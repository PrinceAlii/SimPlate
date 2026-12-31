# Review: Task 1.4 (Swift and C# golden consumers)

Verdict: APPROVED. No blockers.

## Evidence checked
- `git status --porcelain` against baseline: the new paths are `apps/` and `tools/`. Everything else was already untracked. `git diff --cached --name-only` is empty and the repo has no tracked files, so nothing is staged or committed.
- Recorded runs (results-1-4.md, not re-run): `swift test` exit 0, 14 tests and 89 cases. `dotnet test` exit 0, 89 of 89 passed. `npm test` and `npm run typecheck` exit 0. The .NET SDK 10.0.405 exists at /usr/local/share/dotnet/sdk and the test project has built output and `obj/project.assets.json` that includes xunit. This is consistent with the coder's account that the SDK arrived during the run and the C# code was executed.
- Golden coverage: 22 valid and 31 invalid files on disk. This equals the 22 and 31 cases recorded for both stacks. Both consumers enumerate `contracts/golden/<schema>/{valid,invalid}` by directory at test time, and the case counts match the file counts. Guard tests require at least 2 valid and 2 invalid per schema and require the folder set to equal the schema names, so a missing directory cannot pass silently.
- No copies: `Contracts.dir` (Swift, walks up from `#filePath`) and `ContractFiles.Dir` (C#, walks up from `AppContext.BaseDirectory`) both resolve to the repo `contracts/` or to `SIMPLATE_CONTRACTS_DIR`. No golden or schema file exists under `apps/`.
- Unsupported major: both suites check 2.0, 0.9, 10.1 and an overflowing major and require `unsupported_schema_version`. Invalid goldens must give `invalid_document`. A higher minor (1.7) is accepted.
- C# compilability: it was compiled and run, so this is no longer an inference. The csproj files, the ProjectReference path, the package versions (Microsoft.NET.Test.Sdk 17.14.1, xunit 2.9.3, xunit.runner.visualstudio 3.1.4), the namespaces and the .sln GUIDs are consistent with the matrix.
- Matrix and tasks: VC-CONTRACT-3 is `passed (Swift and C#)`. This claim is backed by actual C# execution and states what was not covered (iOS simulator or device, Windows). tasks.md 1.4 states the same scope. The matrix claims no run on target hardware.
- Decision record: DR-0013 exists and has a README index row. It records the options, the evidence, the known Ajv differences (`date-time` forms) and a change trigger. DR-0010 carries a cross-reference line.
- AGENTS.md and UI_AND_COPY_RULES: no user-facing strings or rendered surface were added. The validator error strings are developer diagnostics. The coder recorded this, and the code agrees.
- Layout follows design.md: `apps/ios` with `SimPlateCore`, and `apps/simbridge` as a .NET solution.

## Residual, not blocking
- `date-time` is stricter than Ajv-formats (needs `T` and a `+hh:mm` offset). No golden file depends on it, and DR-0013 records it.
- Swift ran as a macOS SwiftPM test only, and C# ran on macOS only. Both are stated as not covered in the matrix.
