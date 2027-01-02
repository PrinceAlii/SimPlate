import SimPlateCore
import SwiftUI

/// The markup tools beside the plate: drawing tools, color and width, undo and redo, and annotation sets.
/// Every button is 44 points square and has a text name for VoiceOver.
struct MarkupToolbar: View {
    @ObservedObject var annotations: AnnotationController
    let scope: AnnotationScope?
    @Binding var tool: AnnotationTool
    @Binding var style: MarkupStyle
    let onSets: () -> Void

    private static let icons: [(AnnotationTool, String)] = [
        (.pen, "pencil"), (.highlight, "highlighter"), (.line, "line.diagonal"), (.arrow, "arrow.up.right"),
        (.circle, "circle"), (.rect, "rectangle"), (.label, "textformat"), (.pin, "mappin"), (.eraser, "eraser"),
    ]

    private var usesWidth: Bool {
        [.pen, .line, .arrow, .circle, .rect].contains(tool)
    }

    private var usesColor: Bool { tool != .eraser }

    private var colorHex: Binding<String> {
        Binding(
            get: { tool == .highlight ? style.highlightColor : style.color },
            set: { newValue in
                if tool == .highlight { style.highlightColor = newValue } else { style.color = newValue }
            })
    }

    var body: some View {
        // One row when it fits. On a phone the tools and the color, width, history and sets controls take a row each.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                tools
                divider
                options
            }
            VStack(spacing: 0) {
                tools
                options
            }
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(FlightText.markupTools)
    }

    private var tools: some View {
        HStack(spacing: 0) {
            ForEach(Self.icons, id: \.0) { entry in
                toolButton(entry.0, icon: entry.1)
            }
        }
    }

    private var options: some View {
        HStack(spacing: 0) {
            colorMenu
            widthMenu
            divider
            button(FlightText.undo, icon: "arrow.uturn.backward", enabled: scope.map(annotations.canUndo) ?? false) {
                if let scope { annotations.undo(in: scope) }
            }
            button(FlightText.redo, icon: "arrow.uturn.forward", enabled: scope.map(annotations.canRedo) ?? false) {
                if let scope { annotations.redo(in: scope) }
            }
            button(FlightText.sets, icon: "square.3.layers.3d", enabled: true, action: onSets)
        }
    }

    private var divider: some View {
        Divider().frame(height: 24).padding(.horizontal, 4)
    }

    private func toolButton(_ candidate: AnnotationTool, icon: String) -> some View {
        let selected = tool == candidate
        return Button {
            tool = candidate
        } label: {
            Image(systemName: icon)
                .font(.body.weight(selected ? .semibold : .regular))
                .frame(minWidth: 44, minHeight: 44)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 7).fill(Color.accentColor.opacity(0.16)).padding(3)
                    }
                }
                .contentShape(Rectangle())
        }
        .accessibilityLabel(FlightText.tool(candidate))
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .help(FlightText.tool(candidate))
    }

    private func button(_ label: String, icon: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .disabled(!enabled)
        .accessibilityLabel(label)
        .help(label)
    }

    private var colorMenu: some View {
        Menu {
            Picker(FlightText.color, selection: colorHex) {
                ForEach(FlightText.colors, id: \.hex) { entry in
                    Text(entry.name).tag(entry.hex)
                }
            }
        } label: {
            Circle()
                .fill(Color(uiColor: UIColor(markupHex: colorHex.wrappedValue)))
                .overlay(Circle().stroke(Color.primary.opacity(0.5), lineWidth: 1))
                .frame(width: 24, height: 24)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .disabled(!usesColor)
        .accessibilityLabel(FlightText.color)
        .accessibilityValue(FlightText.colors.first { $0.hex == colorHex.wrappedValue }?.name ?? "")
    }

    private var widthMenu: some View {
        Menu {
            Picker(FlightText.width, selection: $style.width) {
                ForEach(FlightText.widths, id: \.value) { entry in
                    Text(entry.name).tag(entry.value)
                }
            }
        } label: {
            Image(systemName: "lineweight").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .disabled(!usesWidth)
        .accessibilityLabel(FlightText.width)
        .accessibilityValue(FlightText.widths.first { $0.value == style.width }?.name ?? "")
    }
}

/// Sets group annotations so a pilot can hide a layer without losing it. Names are local. The set that is
/// marked "Draw here" receives new marks.
struct MarkupSetsView: View {
    @ObservedObject var annotations: AnnotationController
    let onClose: () -> Void

    fileprivate struct ListedSet: Identifiable {
        let id: String
        let name: String?
        let visible: Bool
    }

    private var listed: [ListedSet] {
        var sets = annotations.state.sets.map { ListedSet(id: $0.id, name: $0.name, visible: $0.visible) }
        // The default set exists before the first mark, so it is listed and can be hidden.
        if !sets.contains(where: { $0.id == annotations.activeSetID }) {
            sets.insert(ListedSet(id: annotations.activeSetID, name: nil, visible: true), at: 0)
        }
        return sets
    }

    var body: some View {
        NavigationStack {
            List {
                ForEach(Array(listed.enumerated()), id: \.element.id) { index, set in
                    SetRow(
                        annotations: annotations, set: set,
                        defaultName: index == 0 ? FlightText.setMain : FlightText.setNumbered(index + 1))
                }
            }
            .listStyle(.plain)
            .navigationTitle(FlightText.annotationSets)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(FlightText.newSet) {
                        annotations.newSet(named: FlightText.setNumbered(listed.count + 1))
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(FlightText.done, action: onClose)
                }
            }
        }
    }

    private struct SetRow: View {
        @ObservedObject var annotations: AnnotationController
        let set: ListedSet
        let defaultName: String
        @State private var name = ""
        @FocusState private var isEditing: Bool

        var body: some View {
            HStack(spacing: 8) {
                Toggle(
                    FlightText.setShow, isOn: Binding(get: { set.visible }, set: { annotations.setVisible(set.id, $0) })
                )
                .labelsHidden()
                .accessibilityLabel("\(FlightText.setShow) \(set.name ?? defaultName)")
                TextField(FlightText.setName, text: $name)
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.done)
                    .focused($isEditing)
                    .onChange(of: isEditing) { _, editing in
                        if !editing, name != (set.name ?? defaultName) { annotations.rename(set.id, to: name) }
                    }
                    .frame(minHeight: 44)
                Button {
                    annotations.setActive(set.id)
                } label: {
                    Text(FlightText.setDraw)
                        .font(.subheadline.weight(annotations.activeSetID == set.id ? .semibold : .regular))
                        .frame(minHeight: 44)
                        .padding(.horizontal, 8)
                        .background {
                            if annotations.activeSetID == set.id {
                                RoundedRectangle(cornerRadius: 7).fill(Color.accentColor.opacity(0.16))
                            }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(annotations.activeSetID == set.id ? [.isSelected] : [])
            }
            .onAppear { name = set.name ?? defaultName }
        }
    }
}
