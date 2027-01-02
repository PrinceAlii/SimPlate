import SwiftUI

/// The app's button with a title: the system bordered styles at exactly one tap target tall. It grows with larger
/// text. Modifiers such as `disabled` and `accessibilityLabel` apply to it as they do to a `Button`.
struct ActionButton: View {
    enum Emphasis {
        /// The one action the screen or state is about.
        case primary
        case secondary
    }

    let title: String
    var systemImage: String? = nil
    var emphasis = Emphasis.secondary
    var role: ButtonRole? = nil
    /// Shows the symbol alone. The title stays the accessible name.
    var iconOnly = false
    var fillsWidth = false
    let action: () -> Void

    init(
        _ title: String, systemImage: String? = nil, emphasis: Emphasis = .secondary, role: ButtonRole? = nil,
        iconOnly: Bool = false, fillsWidth: Bool = false, action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.emphasis = emphasis
        self.role = role
        self.iconOnly = iconOnly
        self.fillsWidth = fillsWidth
        self.action = action
    }

    var body: some View {
        styled
            // Empty states and toolbars pick a smaller control size, which would undercut the tap target.
            .controlSize(.regular)
    }

    @ViewBuilder
    private var styled: some View {
        switch emphasis {
        case .primary: button.buttonStyle(.borderedProminent)
        case .secondary: button.buttonStyle(.bordered)
        }
    }

    private var button: some View {
        Button(role: role, action: action) {
            label
                .frame(
                    maxWidth: fillsWidth ? .infinity : nil,
                    minHeight: DesignMetrics.minTapTarget - DesignMetrics.borderedPadding * 2
                )
                .padding(.horizontal, iconOnly ? 0 : 4)
        }
    }

    @ViewBuilder
    private var label: some View {
        if let systemImage {
            if iconOnly {
                Label(title, systemImage: systemImage).labelStyle(.iconOnly)
            } else {
                Label(title, systemImage: systemImage)
            }
        } else {
            Text(title)
        }
    }
}

#Preview {
    VStack(spacing: 12) {
        ActionButton("New flight", emphasis: .primary) {}
        ActionButton("Import flight plan") {}
        ActionButton("Import PDF", systemImage: "plus", emphasis: .primary, fillsWidth: true) {}
        ActionButton("Library", systemImage: "books.vertical", iconOnly: true) {}
        ActionButton("Clear outline", role: .destructive) {}.disabled(true)
    }
    .padding()
}
