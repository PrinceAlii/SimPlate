# iOS design system

Shared SwiftUI building blocks live in `apps/ios/SimPlate/Sources/SimPlate/DesignSystem/`. Text and states follow the [UI and copy rules](UI_AND_COPY_RULES.md). Behavior follows the [workspace design](UX_SPEC.md).

## Components

| Use | For |
| --- | --- |
| `DesignMetrics` | Minimum tap target and shared spacing |
| `StatusSymbol` | The symbol beside a connection state. Always show the state text with it |
| `LabeledField` | A text field with a visible label and a problem message below it. Give the field the same `accessibilityLabel` |
| `TelemetryValue` | A labelled reading with aligned digits |

Each view has a `#Preview`.

## Native first

Use the system component where one fits: `Form`, `List`, `NavigationStack`, sheets, `Label`, and `ContentUnavailableView` for empty and unavailable states. Use system text styles and system colors, so Dynamic Type and dark appearance keep working.

## Adding a component

1. Add it when a second screen needs it. Until then, keep it with its screen.
2. Pass in text. Do not write user-facing strings inside the component, except in its preview.
3. Add a `#Preview` with the states that differ.
4. Add the file to the Xcode project. The project lists every source file.
5. Review each screen that uses it, rendered, as the UI and copy rules require.

This covers iOS only. The web app has its own CSS and has no shared component list yet.
