# DR-0010 Contract format

Status: accepted (2026-12-30)

## Context
Three client stacks (Swift, TypeScript, C#) and a Worker must agree on wire and storage formats (R1, R5).

## Options
1. JSON Schema 2020-12 with shared golden files, each stack validates or decodes the same files.
2. Protobuf or similar IDL with generated code.
3. OpenAPI only.

## Evidence
Option 1 validated on the TypeScript side: 80 tests over 53 golden files (macOS 27.2.1, Node 24.22.2, ajv 8.21.0, rerun 2026-12-31). Swift and C# consumers reproduce the same results (VC-CONTRACT-3, DR-0013).

## Decision
Option 1. JSON is already the manifest and relay-envelope format in the architecture, and browsers and the Worker read it without a code generator. OpenAPI will describe HTTP routes and reference these schemas.

## Change trigger
Swift or C# decoding cannot reproduce the golden results without custom per-schema code, or relay frame size or CPU cost at 5 Hz makes JSON unacceptable on measured devices.
