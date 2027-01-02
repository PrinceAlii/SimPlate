# iOS design system

Shared SwiftUI building blocks live in `apps/ios/SimPlate/Sources/SimPlate/DesignSystem/`. Text and states follow the [UI and copy rules](UI_AND_COPY_RULES.md). Behavior follows the [workspace design](UX_SPEC.md).

## Components

| Use | For |
| --- | --- |
| `ActionButton` | A button with a title: Import, Restore, Save. `.primary` for the one action a screen or state is about. One tap target tall, and grows with text |
| `IconButton`, `IconLabel` | A symbol one tap target square, with a selected state. `IconLabel` is the label of a `Menu` |
| `SheetScaffold` | A sheet's navigation stack, inline title and closing button |
| `.entrySheet()`, `.browseSheet()` | Sheet height. Entry (typing, pairing, forms) opens full. Browse (looking something up beside the plate) opens half |
| `LabeledField` | A text field with a visible label and a problem message below it. Give the field the same `accessibilityLabel` |
| `ProblemText` | A problem that is not under a `LabeledField` |
| `InfoRow` | A label and a read-only value. `.inline` in forms, `.stacked` in narrow panes and for long values |
| `.selectionBackground(_:)` | The fill behind a selected phase, tool, tab or toggle |
| `StatusSymbol` | The symbol beside a connection state. Always show the state text with it |
| `TelemetryValue` | A labelled reading with aligned digits |

Each component file has a `#Preview`; `DesignMetrics.swift` holds only values and has none.

## Tokens

| Token | Value |
| --- | --- |
| `DesignMetrics.minTapTarget` | 44 |
| `DesignMetrics.edgeInset` | 16, the leading and trailing inset of the header and strips |
| `DesignMetrics.cornerRadius` | 8, selection fills and chart tabs |
| `Color.selectionFill` | Accent at 16% |
| `Color.caution` | Mismatch and not-current text. `#A14E00` light, `#FF9F0A` dark |
| `Color.problem` | Field problems and failed connections. `#B8151B` light, `#FF6961` dark |

Use `Color.caution` and `Color.problem` for text, not system orange or red, which are too faint on light backgrounds. Keep a symbol or words beside either color. Destructive buttons keep the system role.

## Layout rules

- A bordered button is an `ActionButton`. Do not add a 44 point frame around or inside `.bordered`.
- In a `List` row that both opens something and shows its details, use two buttons. A `NavigationLink` takes over half of the row.
- At accessibility text sizes, stack what no longer fits on one line. Do not let a word break or a name shrink to one letter.
- A row with a problem under it keeps its separator at the row's edge (`LabeledField` does this).

## Native first

Use the system component where one fits: `Form`, `List`, `NavigationStack`, sheets, `Label`, and `ContentUnavailableView` for empty and unavailable states. Use system text styles, and system colors apart from the two named above, so Dynamic Type and dark appearance keep working.

## Adding a component

1. Add it when a second screen needs it. Until then, keep it with its screen.
2. Pass in text. Do not write user-facing strings inside the component, except in its preview.
3. Add a `#Preview` with the states that differ.
4. Add the file to the Xcode project. The project lists every source file.
5. Review each screen that uses it, rendered, as the UI and copy rules require.

This covers iOS only. The web app has its own CSS and has no shared component list yet.
