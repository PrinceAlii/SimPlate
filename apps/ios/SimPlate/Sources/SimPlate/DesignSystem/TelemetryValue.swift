import SwiftUI

/// A labelled reading. The label is small and the value keeps its digits aligned.
struct TelemetryValue: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label).font(.caption2).foregroundStyle(.secondary)
            Text(value).font(.subheadline.monospacedDigit())
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(value)")
    }
}

#Preview {
    HStack(spacing: 14) {
        TelemetryValue(label: "Altitude", value: "1,500 ft")
        TelemetryValue(label: "Ground speed", value: "120 kt")
    }
    .padding()
}
