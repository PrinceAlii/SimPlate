# Web design system (`apps/web`)

Follow [UI and copy rules](UI_AND_COPY_RULES.md) for every string. This file covers how the laptop web app is put together visually. Use these blocks before writing new markup or CSS.

## Where things live

| File in `apps/web/src` | Holds |
| --- | --- |
| `styles.css` | Imports only, in order |
| `styles/tokens.css` | Every colour, size, space and radius, light and dark |
| `styles/base.css` | Element defaults, form controls, selection, caret, focus |
| `styles/components.css` | Styles for `ui/` |
| `styles/shell.css`, `reader.css`, `map.css`, `screens.css` | Layout and screen-specific styles |
| `styles/forced-colors.css` | High contrast outlines for selected state |
| `ui/` | Shared React components |

## Tokens

- Type: `--text-xs` 12, `--text-sm` 14 (body), `--text-md` 16, `--text-lg` 20. One family, `--font`.
- Space: `--space-1` to `--space-5` are 4, 8, 12, 16, 24.
- Radius: `--radius-sm` 4 (inside controls), `--radius` 6 (controls), `--radius-lg` 8 (panes, dialogs).
- Control height: `--control` 36, `--control-sm` 28.
- Colour: `--bg`, `--surface`, `--surface-2`, `--viewer-bg`, `--map-bg`, `--text`, `--text-2`, `--border` (between regions), `--border-strong` (around controls, 3:1), `--accent`, `--accent-soft`, `--accent-text`, `--danger`, `--danger-soft`, `--focus`, `--selection`.
- The plate, marks on it, airport markers and route colours are fixed and do not follow the theme. Dark appearance darkens the map canvas with a filter.

## Rules

- Selected or pressed: `--accent-soft` fill with an `--accent` border. Underlines mean tabs (the phase strip) and nothing else.
- Accent fill is for the primary action of one group: a form, a dialog, an empty state or a list row (Resume). One per group.
- `quiet` is for buttons in a bar of tools (header, pane head, reader tool bars, chart strip, mode switch) and for icon-only buttons, which is the `IconButton` default. A text button anywhere else is `secondary`.
- No side stripes, gradients, glows or eyebrows. Only dialogs have a shadow, plus the plate sheet.
- The reader keeps at least `--reader-min` when panes stack.

## Breakpoints

| Query | Width | Change |
| --- | --- | --- |
| `@container reader` | 1060 px | Mark up actions with `collapse` show icons. Sets keeps its label |
| `@container reader` | 860 px | Plate title stacks, tighter tool bars, Width caption hidden |
| `@container reader` | 520 px | Plate actions show icons, and the row wraps above this |
| `@container reader` | 480 px | Page caption hidden |
| `@media` | 860 px | Panes and the flights screen stack |
| `@media` | 600 px | Header and chart strip show icons, calibration stacks |

## Components

| Component | Use it for | Notes |
| --- | --- | --- |
| `Button` | Any text action | `variant`: `secondary` (default), `primary`, `quiet`, `danger`. `size="sm"` in toolbars, rows, banners. `icon`. `collapse` allows icon only (see below). `selected` draws the pressed look when `aria-pressed` does not fit |
| `IconButton` | An action shown as an icon only | `label` is the accessible name and tooltip |
| `SegmentedControl` | One choice among two to four short options | Native radios. Use tabs for navigation and a `select` for long lists |
| `Field` | A labelled input with an optional error | Spread the render argument onto the control |
| `StatusText` | A line of supporting (`muted`) or actionable (`problem`) text | Pass `role` when it must be announced |
| `PaneHeader` | Title row of a pane, panel or dialog | Tools go in as children |
| `Section` | A titled group in a dialog or panel | Names the region from its heading |
| `ListRow` | A named item with meta and actions in a `ul` | Flights, library, stored files |
| `Readout` | A label and value inside a `dl` | Route facts, weather |
| `Banner` | A notice under the header | `tone="error"` alerts. Do not repeat an action the pane already offers |
| `EmptyState` | A pane with nothing to show | Title states the fact, actions give the way forward. `cover` overlays the viewer |
| `Modal` | A task that needs protected focus | Native `dialog` |
| `ConfirmDialog` | Confirming removal or discard | Body names what is lost |
| `Icon` | The icon set | Add a path to `PATHS`: 24 px grid, 1.75 stroke, no fill |
| `AppearanceControl` | System, Light, Dark | |

The header readouts, phase tabs, chart strip items, colour swatches and calibration point rows have one use each and stay where they are.

## Collapsing to icons

`collapse` does nothing by itself. A container opts in by setting `--collapse-labels: 0` inside its own breakpoint:

```css
@container reader (max-width: 520px) {
  .plate-actions { --collapse-labels: 0; }
}
```

The one rule that reads it is in `styles/components.css`. The label stays the accessible name and becomes the tooltip. A toggle that collapses must still show its state through `aria-pressed` or `selected`.

## Adding a component

1. Check the table. Prefer a prop on an existing component.
2. Add one only when three or more call sites share one intent. Things that only look alike stay separate.
3. Put the TSX in `ui/`, its styles in `styles/components.css` using tokens, and take strings as props from `i18n/strings.ts`.
4. Cover hover, focus, disabled and selected, in light, dark and forced colours, at 390 px and 1440 px.
5. Add a row above.
6. Run `npm run typecheck`, `npm run lint`, `npm run test -w @simplate/web` and `npm run test:e2e -w @simplate/web`.
