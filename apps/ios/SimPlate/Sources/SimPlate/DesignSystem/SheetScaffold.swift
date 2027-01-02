import SwiftUI

/// The frame of a sheet: a navigation stack, an inline title and the button that closes it. Add other toolbar
/// items to the content.
struct SheetScaffold<Content: View>: View {
    let title: String
    let closeTitle: String
    let closePlacement: ToolbarItemPlacement
    let closeDisabled: Bool
    let onClose: () -> Void
    let content: Content

    init(
        _ title: String, closeTitle: String, closePlacement: ToolbarItemPlacement = .topBarTrailing,
        closeDisabled: Bool = false, onClose: @escaping () -> Void, @ViewBuilder content: () -> Content
    ) {
        self.title = title
        self.closeTitle = closeTitle
        self.closePlacement = closePlacement
        self.closeDisabled = closeDisabled
        self.onClose = onClose
        self.content = content()
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: closePlacement) {
                        Button(closeTitle, action: onClose).disabled(closeDisabled)
                    }
                }
        }
    }
}

extension View {
    /// A sheet where the pilot types or pairs. It opens at full height, so the keyboard leaves room and the
    /// controls do not move under a finger.
    func entrySheet() -> some View {
        presentationDetents([.large]).presentationDragIndicator(.visible)
    }

    /// A sheet where the pilot looks something up. It opens at half height, over the plate.
    func browseSheet() -> some View {
        presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }
}

private func closePreview() {}

#Preview {
    SheetScaffold("Annotation sets", closeTitle: "Done", onClose: closePreview) {
        List { Text("Main") }
    }
}
