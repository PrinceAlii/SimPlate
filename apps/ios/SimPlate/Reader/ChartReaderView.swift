import PDFKit
import SwiftUI

struct ChartReaderPosition: Codable, Equatable, Sendable {
    var pageIndex: Int
    var scale: Double
    var x: Double
    var y: Double
    var rotation: Int? = nil
}

struct ChartReaderHeader {
    let title: String
    let source: String
    var edition: String? = nil
}

struct ChartReaderView: View {
    let url: URL
    let position: ChartReaderPosition?
    let onPositionChange: (ChartReaderPosition) -> Void
    let annotationForPage: (Int) -> Data?
    let onAnnotationChange: (Int, Data) -> Void
    var header: ChartReaderHeader? = nil

    @State private var document: PDFDocument?
    @State private var loadFailed = false
    @State private var pageIndex = 0
    @State private var fitRequest = 0
    @State private var rotateRequest = 0
    @State private var markup = false
    @State private var notesVisible = true
    @State private var tool = ChartInkTool.pen
    @State private var undoRequest = 0
    @State private var redoRequest = 0
    @State private var canUndo = false
    @State private var canRedo = false

    var body: some View {
        Group {
            if let document, let page = document.page(at: pageIndex) {
                VStack(spacing: 0) {
                    if let header {
                        plateHeader(header, pageCount: document.pageCount)
                    } else {
                        controls(pageCount: document.pageCount)
                    }
                    if markup {
                        Divider()
                        markupControls
                    }
                    Divider()
                    ChartPageRepresentable(
                        page: page,
                        pageIndex: pageIndex,
                        initialPosition: position,
                        fitRequest: fitRequest,
                        rotateRequest: rotateRequest,
                        markup: markup,
                        notesVisible: notesVisible,
                        tool: tool,
                        undoRequest: undoRequest,
                        redoRequest: redoRequest,
                        annotationForPage: annotationForPage,
                        onAnnotationChange: onAnnotationChange,
                        onPositionChange: onPositionChange,
                        onHistoryChange: { undo, redo in
                            canUndo = undo
                            canRedo = redo
                        }
                    )
                }
            } else {
                VStack(spacing: 0) {
                    if let header {
                        plateIdentity(header)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(headerBackground)
                        Divider()
                    }
                    Group {
                        if loadFailed {
                            ContentUnavailableView("Can’t open PDF", systemImage: "doc.badge.exclamationmark")
                        } else {
                            ProgressView("Opening PDF")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .task(id: url) {
            loadFailed = false
            document = nil
            guard let loaded = PDFDocument(url: url), !loaded.isLocked, loaded.pageCount > 0 else {
                loadFailed = true
                return
            }
            pageIndex = min(max(position?.pageIndex ?? 0, 0), loaded.pageCount - 1)
            document = loaded
        }
    }

    private var headerBackground: Color { Color(uiColor: .systemBackground) }

    private func plateHeader(_ header: ChartReaderHeader, pageCount: Int) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                plateIdentity(header)
                    .frame(minWidth: 140)
                    .layoutPriority(1)
                tabletControls(pageCount: pageCount)
                    .fixedSize(horizontal: true, vertical: false)
            }
            VStack(spacing: 0) {
                plateIdentity(header)
                ViewThatFits(in: .horizontal) {
                    tabletControls(pageCount: pageCount)
                        .fixedSize(horizontal: true, vertical: false)
                    VStack(spacing: 0) {
                        pageControls(pageCount: pageCount, showsNavigation: pageCount > 1)
                        tabletViewControls
                    }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .buttonStyle(.plain)
        .background(headerBackground)
    }

    private func plateIdentity(_ header: ChartReaderHeader) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(header.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(2)
            Text(header.edition.map { "\(header.source) · \($0)" } ?? header.source)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tabletControls(pageCount: Int) -> some View {
        HStack(spacing: 4) {
            pageControls(pageCount: pageCount, showsNavigation: pageCount > 1)
            tabletViewControls
        }
    }

    private var tabletViewControls: some View {
        HStack(spacing: 0) {
            iconButton("Fit page", icon: "viewfinder") { fitRequest += 1 }
            markupButton
            Menu {
                Button { rotateRequest += 1 } label: {
                    Label("Rotate page right", systemImage: "rotate.right")
                }
                Button(action: toggleNotes) {
                    Label(notesVisible ? "Hide annotations" : "Show annotations", systemImage: notesVisible ? "eye.slash" : "eye")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Page options")
            .help("Page options")
        }
    }

    private func controls(pageCount: Int) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 2) {
                pageControls(pageCount: pageCount)
                Spacer(minLength: 0)
                viewControls
            }
            VStack(spacing: 0) {
                pageControls(pageCount: pageCount)
                viewControls
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 4)
        .background(.bar)
    }

    private func pageControls(pageCount: Int, showsNavigation: Bool = true) -> some View {
        HStack(spacing: 0) {
            if showsNavigation {
                iconButton("Previous page", icon: "chevron.left") { pageIndex -= 1 }
                    .disabled(pageIndex == 0)
            }
            Text("\(pageIndex + 1) of \(pageCount)")
                .font(.subheadline.monospacedDigit())
                .fixedSize()
                .accessibilityLabel("Page \(pageIndex + 1) of \(pageCount)")
            if showsNavigation {
                iconButton("Next page", icon: "chevron.right") { pageIndex += 1 }
                    .disabled(pageIndex + 1 >= pageCount)
            }
        }
    }

    private var viewControls: some View {
        HStack(spacing: 0) {
            iconButton("Fit page", icon: "arrow.up.left.and.arrow.down.right") { fitRequest += 1 }
            iconButton("Rotate page right", icon: "rotate.right") { rotateRequest += 1 }
            iconButton(notesVisible ? "Hide annotations" : "Show annotations", icon: notesVisible ? "eye" : "eye.slash", action: toggleNotes)
            markupButton
        }
    }

    private var markupButton: some View {
        iconButton("Markup", icon: "pencil.tip", selected: markup) {
            markup.toggle()
            if markup { notesVisible = true }
        }
    }

    private func toggleNotes() {
        notesVisible.toggle()
        if !notesVisible { markup = false }
    }

    private var markupControls: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                toolControls
                Spacer(minLength: 0)
                historyControls
            }
            VStack(spacing: 0) {
                toolControls
                historyControls
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 4)
        .background {
            if header != nil { headerBackground } else { Rectangle().fill(.bar) }
        }
    }

    private var toolControls: some View {
        HStack(spacing: 0) {
            iconButton("Pen", icon: "pencil", selected: tool == .pen) { tool = .pen }
            iconButton("Highlighter", icon: "highlighter", selected: tool == .highlighter) { tool = .highlighter }
            iconButton("Eraser", icon: "eraser", selected: tool == .eraser) { tool = .eraser }
        }
    }

    private var historyControls: some View {
        HStack(spacing: 0) {
            iconButton("Undo", icon: "arrow.uturn.backward") { undoRequest += 1 }
                .disabled(!canUndo)
            iconButton("Redo", icon: "arrow.uturn.forward") { redoRequest += 1 }
                .disabled(!canRedo)
        }
    }

    private func iconButton(_ label: String, icon: String, selected: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.body.weight(selected ? .semibold : .regular))
                .frame(minWidth: 44, minHeight: 44)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 7)
                            .fill(Color.accentColor.opacity(0.16))
                            .padding(3)
                    }
                }
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .help(label)
    }
}
