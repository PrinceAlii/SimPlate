import SwiftUI

/// A label and a value that the pilot reads but does not edit. VoiceOver reads them together.
struct InfoRow: View {
    enum Layout {
        /// Value at the trailing edge, for forms.
        case inline
        /// Value under a small label, for narrow panes and long values. The value can be selected.
        case stacked
    }

    let label: String
    let value: String
    var layout = Layout.inline

    init(_ label: String, _ value: String, layout: Layout = .inline) {
        self.label = label
        self.value = value
        self.layout = layout
    }

    var body: some View {
        Group {
            switch layout {
            case .inline:
                LabeledContent(label) {
                    Text(value).monospacedDigit().multilineTextAlignment(.trailing)
                }
            case .stacked:
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.caption).foregroundStyle(.secondary)
                    Text(value)
                        .font(.body)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

#Preview {
    Form {
        InfoRow("Departure", "YSSY")
        InfoRow("File", "Synthetic plate.pdf", layout: .stacked)
    }
}
