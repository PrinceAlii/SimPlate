# DR-0013 Swift and C# contract validation
Status: accepted (2026-12-31)
## Context
DR-0010 has Swift and C# read the same JSON Schemas and golden files as TypeScript (R1.5). TypeScript uses Ajv. Neither Swift nor .NET ships a JSON Schema 2020-12 validator in its standard library. The nine schemas use these keywords: `$ref`, `$defs`, `type`, `properties`, `required`, `additionalProperties`, `enum`, `const`, the numeric and length bounds, `pattern`, `format` (`date`, `date-time`), `items`, `prefixItems`, `minItems`, `maxItems`, `allOf`, `oneOf`, `if` and `then`.
## Options
1. A third-party JSON Schema package in each stack (SwiftPM and NuGet).
2. Hand-written typed models per schema (Codable and System.Text.Json records) with per-field checks.
3. A small interpreter for the keywords the schemas use, in `SimPlateCore` and `SimPlate.Contracts`. It refuses to load a schema with any other keyword, an unresolvable `$ref`, or an invalid `pattern`.
## Evidence
Option 3 reproduces every TypeScript golden result. Swift 6.4.4 on macOS 27.2.1: 89 cases, all pass. .NET SDK 10.0.405 on macOS 27.2.1: 89 tests, all pass. Both read `contracts/golden` in place.
Behavior checked beyond the golden files in both stacks: a boolean is not a number, `10.0` is an integer, `$` anchors do not match before a trailing newline (ICU and .NET differ from ECMA-262 here, so a trailing `$` becomes `\z`), impossible calendar dates fail, string length counts code points, and an unknown keyword stops loading.
Known differences from Ajv: `date-time` here requires `T` or `t`, and an offset written as `+hh:mm`. Ajv with ajv-formats also accepts a space separator and an offset without a colon. No golden file uses either form, so the golden suite cannot tell the stacks apart there.
## Decision
Option 3. It adds no package dependency to the iOS app or the bridge, behaves the same in both stacks, and fails loudly when a schema outgrows it. Option 1 was not evaluated against specific packages. Each would be a new supply-chain dependency in the iOS app and the bridge for a fixed set of nine schemas, and the interpreter was small enough to write and test. Option 2 duplicates the schemas by hand and does not check the schema files themselves.
Both interpreters reject a document with an unknown major version before any structural check, with `unsupported_schema_version`, as the TypeScript validator does.
The Swift package reads schemas from a directory. Bundling them in the app target is decided when the app is built (task WP3).
## Change trigger
A schema needs a keyword outside the list above, or a golden result differs between stacks and cannot be fixed in the interpreter. Then adopt a library for that stack and keep the golden files as the judge.
