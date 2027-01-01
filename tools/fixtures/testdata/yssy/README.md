# YSSY test set

Three synthetic PDFs for plate matching and manual calibration tests. Every page carries "SYNTHETIC FIXTURE - NOT FOR NAVIGATION" in the banner, a diagonal SYNTHETIC watermark, and the PDF subject. Test use only. Do not add these files to an app bundle, catalog, or the matching corpus.

| File | Content | Scale (m per point) | Edition label |
| --- | --- | --- | --- |
| `yssy-diagram.pdf` | Runway diagram: 07/25, 16L/34R, 16R/34L | 8 | test-1 |
| `yssy-plate-a.pdf` | Straight invented leg to the 34L end, three invented fixes, runway inset bottom left | 28 | 2026-A |
| `yssy-plate-b.pdf` | Offset invented leg with one turn, two invented fixes, north end of the runways cropped, inset bottom right | 16 | 2026-B |

Plates A and B are not ILS plates and have no altitudes, minima, tracks, frequencies, or real fix names. Fixes SYN01 to SYN05 are invented, placed by bearing and distance from the 34L runway end (rules in `yssy-test-set.json`). Their editions reuse the labels 2026-A and 2026-B of the existing `contracts/fixtures/plates/editions/yssy-ils-rwy-34l-2026-*.pdf`, which are unchanged and not copied.

## Source

- Data: OurAirports `runways.csv`, Public Domain, "no guarantee of accuracy or fitness for use". Terms: https://ourairports.com/data/ (read 2027-01-01).
- Pinned to commit `e47cce32ae8be0f132f3d74359b99f08858ae134` of `davidmegginson/ourairports-data` (2027-01-01T02:53:15Z). Full file: 4,094,557 bytes, SHA-256 `7784b0c2a70de324c79cc2d9f7a3a7f3702984c740d37f49e0ef2f38dbf2c6fb`. Only this file was retrieved.
- `source/runways-yssy.csv` is the header plus the three `"YSSY"` rows, verbatim. The generator reads only this file.
- Verified: each runway's coordinate length is within 3% of `length_ft` and its bearing within 3 degrees of `le_heading_degT`. The generator stops if not.
- Not used: any Airservices AIP or DAP content, ChartFox, Navigraph, or other chart. Nothing was sent outside the machine. The coordinates are drawing points, not surveyed thresholds.

To re-check the extract:

```sh
curl -sSL https://raw.githubusercontent.com/davidmegginson/ourairports-data/e47cce32ae8be0f132f3d74359b99f08858ae134/runways.csv | (head -1; grep '"YSSY"') | diff - tools/fixtures/testdata/yssy/source/runways-yssy.csv
```

## Regenerate and verify

```sh
npm run yssy:generate -w @simplate/fixtures
npm run yssy:check -w @simplate/fixtures
npx vitest run --root tools/fixtures
```

Output is byte-stable. `yssy-test-set.json` holds hashes, sizes, regions, calibration documents, and provenance. It is separate from `contracts/fixtures/fixtures.manifest.json`, which is unchanged.

## Calibration

Region `plan` is calibrated. Region `runway inset` on each plate is excluded: it redraws the runways at 24 m per point with no grid, so it will mislead a calibrator that picks points outside the plan area.

Convention matches the existing fixtures: row-major 2x3 matrix over normalized page coordinates (x right, y down), `lat = m0*x + m1*y + m2`, `lon = m3*x + m4*y + m5`. Page points are 595 x 842. The calibration documents validate against `contracts/schemas/calibration.schema.json`.

Reference pairs are graticule crossings, labelled P1 to P4 on the page with their coordinates. Check points are runway ends from the source rows. Both are exact by construction, so residuals are under 0.02 m. They test the calibration pipeline and the region rules, not the accuracy of a pilot's tap.

| File | P1 (lat, lon) | P2 | P3 | P4 | Check points |
| --- | --- | --- | --- | --- | --- |
| `yssy-diagram.pdf` | -33.93, 151.16 | -33.93, 151.20 | -33.97, 151.20 | -33.97, 151.16 | six runway ends |
| `yssy-plate-a.pdf` | -33.94, 151.12 | -33.94, 151.24 | -34.04, 151.24 | -34.04, 151.12 | 34L, 07, 25, 16L |
| `yssy-plate-b.pdf` | -33.96, 151.14 | -33.96, 151.21 | -34.02, 151.21 | -34.02, 151.14 | 34L, 34R |

Normalized page positions and matrices are in `yssy-test-set.json`.

## Limits

- Runway polygons use true width or 3 points, whichever is wider. Widths are not to scale at these zooms.
- The projection is a flat lat/lon grid (north up), not a real chart projection.
- Suited to filename, title, and layout matching and to affine calibration checks. Not suited to text recognition of real plate content.

## UI and copy review record

- Strings: all page text inventoried (titles, edition line, grid labels, reference labels, legend, inset labels, footer attribution). No instructions, prompts, or procedure wording. The label and attribution appear on every page.
- Rendered: all three PDFs rendered with macOS `sips` at 144 dpi and inspected. Fixed overlaps of north arrow, scale bar, and reference labels, and reference labels running past the frame.
- Not verified: opening in the iOS app, PDFKit, or the Windows viewer; the matcher and calibration UI against these files; light and dark appearance.
