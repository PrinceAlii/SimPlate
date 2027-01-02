import PDFKit
import SimPlateCore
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

/// PDF bytes whose SHA-256 was checked against the catalog. While a snapshot is set the reader shows
/// this document instead of reopening the file, so a marker can only sit on verified pages.
struct ChartReaderSnapshot: Equatable {
    let document: PDFDocument
    let sha256: String

    static func == (lhs: ChartReaderSnapshot, rhs: ChartReaderSnapshot) -> Bool {
        lhs.document === rhs.document && lhs.sha256 == rhs.sha256
    }
}

/// A coordinate preview marker. It is drawn on the page surface, so the reader's zoom and rotation move it
/// with the chart. It is never an aircraft position.
struct ChartReaderPreviewMarker: Equatable {
    /// Zero-based index of the page the marker belongs to.
    let pageIndex: Int
    let point: CalibrationPagePoint
    let geometry: CalibrationPageGeometry
    let accessibilityLabel: String
}

struct ChartReaderView: View {
    let url: URL
    let position: ChartReaderPosition?
    let onPositionChange: (ChartReaderPosition) -> Void
    /// The flight's annotations. Marks are pinned to the file's SHA-256 and the page.
    @ObservedObject var annotations: AnnotationController
    /// The SHA-256 of the open file. Without it there is nothing to pin marks to, so markup is off.
    let assetSHA256: String?
    /// Ink saved with PencilKit before annotations used the shared vector format, by zero-based page.
    let earlierInk: (Int) -> Data?
    var header: ChartReaderHeader? = nil
    var snapshot: ChartReaderSnapshot? = nil
    var previewMarker: ChartReaderPreviewMarker? = nil
    /// The live aircraft. It is drawn only over the verified snapshot with the same SHA-256.
    var aircraftMarker: ChartReaderAircraftMarker? = nil
    var onCoordinatePreview: (() -> Void)? = nil
    /// Starts calibration for the one-based page on screen. The iPhone shows it in Page options.
    var onCalibratePage: ((Int) -> Void)? = nil

    @State private var document: PDFDocument?
    @State private var loadFailed = false
    @State private var pageIndex = 0
    @State private var fitRequest = 0
    @State private var rotateRequest = 0
    @State private var markup = false
    @State private var tool = AnnotationTool.pen
    @State private var style = MarkupStyle()
    @State private var setsPresented = false
    @State private var labelPoint: NormalizedPoint?
    @State private var labelText = ""

    private var notesVisible: Bool { annotations.state.annotationsVisible }

    private func scope(forPageIndex pageIndex: Int) -> AnnotationScope? {
        assetSHA256.map { annotations.scope(assetSHA256: $0, page: pageIndex + 1) }
    }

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
                        previewMarker: showsSnapshot(document) ? previewMarker : nil,
                        aircraftMarker: showsSnapshot(document) && aircraftMarker?.assetSHA256 == snapshot?.sha256
                            ? aircraftMarker : nil,
                        tool: tool,
                        style: style,
                        records: scope(forPageIndex: pageIndex).map(annotations.visibleRecords) ?? [],
                        earlierInk: earlierInk(pageIndex),
                        annotationsLabel: scope(forPageIndex: pageIndex).map {
                            FlightText.annotations(annotations.count(in: $0))
                        },
                        onAddElement: { element in
                            if let scope = scope(forPageIndex: pageIndex) { annotations.add(element, to: scope) }
                        },
                        onEraseElement: { annotations.remove($0) },
                        onLabelRequest: { point in
                            labelText = ""
                            labelPoint = point
                        },
                        onPositionChange: onPositionChange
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
        .task(id: DocumentSource(url: url, snapshot: snapshot)) {
            loadFailed = false
            let loaded = snapshot?.document ?? PDFDocument(url: url)
            guard let loaded, !loaded.isLocked, loaded.pageCount > 0 else {
                document = nil
                loadFailed = true
                return
            }
            // Switching between the file and a verified snapshot keeps the page on screen. The saved
            // position and the cached annotations are applied again when the page loads.
            let requestedPage = document == nil ? (position?.pageIndex ?? 0) : pageIndex
            pageIndex = min(max(requestedPage, 0), loaded.pageCount - 1)
            document = loaded
        }
        .sheet(isPresented: $setsPresented) {
            MarkupSetsView(annotations: annotations) { setsPresented = false }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .alert(
            FlightText.annotationText,
            isPresented: Binding(get: { labelPoint != nil }, set: { if !$0 { labelPoint = nil } })
        ) {
            TextField(FlightText.annotationText, text: $labelText)
            Button(FlightText.add) { commitLabel() }
            Button(FlightText.cancel, role: .cancel) {}
        }
    }

    private func commitLabel() {
        defer { labelPoint = nil }
        let text = labelText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let point = labelPoint, !text.isEmpty, let scope = scope(forPageIndex: pageIndex) else { return }
        annotations.add(
            AnnotationElement(
                kind: .label, points: [point],
                text: String(String.UnicodeScalarView(text.unicodeScalars.prefix(AnnotationSchema.maxTextCodePoints))),
                color: style.color),
            to: scope)
    }

    private struct DocumentSource: Equatable {
        let url: URL
        let snapshot: ChartReaderSnapshot?
    }

    private func showsSnapshot(_ document: PDFDocument) -> Bool {
        snapshot?.document === document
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
                Button {
                    rotateRequest += 1
                } label: {
                    Label("Rotate page right", systemImage: "rotate.right")
                }
                Button(action: toggleNotes) {
                    Label(
                        notesVisible ? FlightText.hideAnnotations : FlightText.showAnnotations,
                        systemImage: notesVisible ? "eye.slash" : "eye")
                }
                if let onCoordinatePreview {
                    Button(action: onCoordinatePreview) {
                        Label("Coordinate preview", systemImage: "scope")
                    }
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
            iconButton(
                notesVisible ? FlightText.hideAnnotations : FlightText.showAnnotations,
                icon: notesVisible ? "eye" : "eye.slash",
                action: toggleNotes)
            markupButton
            if onCalibratePage != nil || onCoordinatePreview != nil {
                phoneOptionsMenu
            }
        }
    }

    private var phoneOptionsMenu: some View {
        Menu {
            if let onCalibratePage {
                Button {
                    onCalibratePage(pageIndex + 1)
                } label: {
                    Label("Calibrate page \(pageIndex + 1)", systemImage: "ruler")
                }
            }
            if let onCoordinatePreview {
                Button(action: onCoordinatePreview) {
                    Label("Coordinate preview", systemImage: "scope")
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Page options")
        .help("Page options")
    }

    private var markupButton: some View {
        iconButton(FlightText.markup, icon: "pencil.tip", selected: markup) {
            markup.toggle()
            if markup { annotations.setAllVisible(true) }
        }
        .disabled(assetSHA256 == nil)
    }

    private func toggleNotes() {
        annotations.setAllVisible(!notesVisible)
        if notesVisible { markup = false }
    }

    private var markupControls: some View {
        MarkupToolbar(
            annotations: annotations, scope: scope(forPageIndex: pageIndex), tool: $tool, style: $style,
            onSets: { setsPresented = true }
        )
        .buttonStyle(.plain)
        .padding(.horizontal, 4)
        .background {
            if header != nil { headerBackground } else { Rectangle().fill(.bar) }
        }
    }

    private func iconButton(_ label: String, icon: String, selected: Bool = false, action: @escaping () -> Void)
        -> some View
    {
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
