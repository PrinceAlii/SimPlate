import SwiftUI

/// A symbol one tap target square, with the selection fill when it is on. Use it as the label of a `Menu`;
/// use `IconButton` for a button.
struct IconLabel: View {
    let systemImage: String
    var selected = false

    var body: some View {
        Image(systemName: systemImage)
            .font(.body.weight(selected ? .semibold : .regular))
            .frame(minWidth: DesignMetrics.minTapTarget, minHeight: DesignMetrics.minTapTarget)
            .selectionBackground(selected, inset: 3)
            .contentShape(Rectangle())
    }
}

/// A button that shows a symbol only. The title is its accessible name and pointer help. The caller's button
/// style applies.
struct IconButton: View {
    let title: String
    let systemImage: String
    var selected = false
    var role: ButtonRole? = nil
    let action: () -> Void

    init(
        _ title: String, systemImage: String, selected: Bool = false, role: ButtonRole? = nil,
        action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.selected = selected
        self.role = role
        self.action = action
    }

    var body: some View {
        Button(role: role, action: action) {
            IconLabel(systemImage: systemImage, selected: selected)
        }
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .help(title)
    }
}

#Preview {
    HStack {
        IconButton("Fit page", systemImage: "viewfinder") {}
        IconButton("Markup", systemImage: "pencil.tip", selected: true) {}
        IconButton("Undo", systemImage: "arrow.uturn.backward") {}.disabled(true)
    }
    .buttonStyle(.plain)
    .padding()
}
