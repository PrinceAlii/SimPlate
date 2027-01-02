import SwiftUI

/// A visible label above a text field, and the problem with the entry below it. The caller sets the field's
/// `accessibilityLabel` to the same label, because the visible one is hidden from VoiceOver.
struct LabeledField<Field: View>: View {
    let label: String
    let problem: String?
    let field: Field

    init(_ label: String, problem: String? = nil, @ViewBuilder field: () -> Field) {
        self.label = label
        self.problem = problem
        self.field = field()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesignMetrics.fieldSpacing) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            field
                .textFieldStyle(.roundedBorder)
                .frame(minHeight: DesignMetrics.minTapTarget)
            if let problem {
                ProblemText(problem)
            }
        }
        // The row separator starts at the row's edge, not at the text of the problem.
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }
}

#Preview {
    Form {
        LabeledField("Computer address") { TextField("", text: .constant("192.168.1.20")) }
        LabeledField("Pairing code", problem: "Enter the 8-character code shown in SimBridge.") {
            TextField("", text: .constant("AB"))
        }
    }
}
