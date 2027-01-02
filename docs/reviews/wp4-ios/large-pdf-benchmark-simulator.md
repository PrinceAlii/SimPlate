# Large PDF timing, simulator only

**Simulator result, not a device measurement.** The timings below come from the host Mac (Mac17,3, 10 cores, 24 GiB) running the iPad Pro 11-inch (M5) simulator, iPadOS 27.2. They say nothing about an iPad's speed. They do not close VC-IOS-1 or any case that names a device. The harness had no live telemetry and no Pencil input.

Raw report: [large-pdf-benchmark-simulator.json](large-pdf-benchmark-simulator.json). Harness: `SimPlateTests/LargePDFBenchmarkTests.swift` (task 4.6).

## Document

Built in Swift by the harness, 240 A4 pages, one 400 x 400 incompressible 8-bit image per page. 38,569,035 bytes (36.8 MiB), SHA-256 `1205cde0…2482`. It meets the DR-0012 indicative limits (at least 25 MiB and 200 pages). It is not byte-identical to the repository's generated fixture, and it has no chart content.

## Result

Test bundle built optimized, thermal state nominal, 2027-01-01.

| Measurement | Result (ms) |
| --- | --- |
| Private import (copy, open check, SHA-256, catalog write), 3 runs | 28.6, 20.2, 19.1 |
| Read and verify stored file (SHA-256), 5 runs | 15.1 to 15.3 |
| `PDFDocument(url:)`, 5 runs | 0.3, then 0.1 |
| `PDFDocument(data:)`, 5 runs | 0.1 |
| New document, then page 1 drawn at the iPad fit size, 5 runs | 4.2 to 4.5 |
| Middle page (120), fresh draw | 4.4 |
| Last page (240), fresh draw | 4.0 |
| 40 pages drawn in order | median 3.4, p95 3.6, max 3.6 |

"Drawn at the iPad fit size" means `PDFPageSurface.draw`, the call the reader's tiled layer makes, into one bitmap the size of the page fitted to 834 x 1100 points at 2x. Each draw also checks the bitmap is not blank.

`PDFDocument` opens lazily, so the open time is small and the first draw carries the parse cost.

## Not covered

A physical iPad, including the oldest supported iPad. Live telemetry. Apple Pencil. Memory use and thermal behavior under load. The reader's `CATiledLayer` tile scheduling, zoom and scrolling. The official Airservices PDFs.

## Run it again

```sh
TEST_RUNNER_SIMPLATE_BENCHMARK=1 \
TEST_RUNNER_SIMPLATE_BENCHMARK_OUTPUT=/path/report.json \
xcodebuild test -project apps/ios/SimPlate/SimPlate.xcodeproj -scheme SimPlate \
  -destination 'platform=iOS Simulator,name=<device>' \
  -only-testing:SimPlateTests/LargePDFBenchmarkTests -parallel-testing-enabled NO
```

On a physical device the same harness labels its report `DEVICE RESULT`. Run it on the oldest supported iPad to start VC-IOS-1.
