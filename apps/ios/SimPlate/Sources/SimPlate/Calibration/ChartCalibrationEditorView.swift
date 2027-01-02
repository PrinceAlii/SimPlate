import SimPlateCore
import SwiftUI
import UIKit

struct ChartCalibrationRequest: Identifiable, Equatable {
    let chart: LocalChart
    /// One-based page chosen when calibration was opened.
    let pageNumber: Int

    var id: String { "\(chart.id.uuidString)-\(pageNumber)" }
}

struct ChartCalibrationEditorView: View {
    @StateObject private var model: ChartCalibrationEditorModel
    let onClose: () -> Void

    @State private var isDiscardPresented = false
    @State private var isKeyboardVisible = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focusedField: PointField?

    private enum PointField: Hashable {
        case latitude(UUID)
        case longitude(UUID)
        case edition
        case chartClass
        case maximumError
        case minimumSpread

        var pointID: UUID? {
            switch self {
            case .latitude(let id), .longitude(let id): id
            default: nil
            }
        }
    }

    init(workspace: WorkspaceModel, request: ChartCalibrationRequest, onClose: @escaping () -> Void) {
        _model = StateObject(
            wrappedValue: ChartCalibrationEditorModel(
                chart: request.chart,
                pageNumber: request.pageNumber,
                workspace: workspace
            ))
        self.onClose = onClose
    }

    var body: some View {
        NavigationStack {
            Group {
                switch model.phase {
                case .loading:
                    ProgressView("Checking PDF")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                case .unavailable(let message):
                    ContentUnavailableView {
                        Label("Can’t calibrate", systemImage: "scope")
                    } description: {
                        Text(message)
                    } actions: {
                        Button("Close", action: onClose)
                            .buttonStyle(.borderedProminent)
                    }
                case .ready:
                    editor
                }
            }
            .background(Color(uiColor: .systemBackground))
            .navigationTitle("Calibrate page \(model.pageNumber)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel", action: cancel)
                        .disabled(model.isSaving)
                }
            }
            .confirmationDialog("Discard calibration?", isPresented: $isDiscardPresented, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive, action: onClose)
                Button("Keep editing", role: .cancel) {}
            }
        }
        .task { await model.load() }
        .interactiveDismissDisabled(model.isDirty || model.isSaving)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isKeyboardVisible = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            isKeyboardVisible = false
        }
        .onChange(of: focusedField) { _, field in
            if let id = field?.pointID { model.selection = .point(id) }
        }
    }

    private func cancel() {
        if model.isDirty { isDiscardPresented = true } else { onClose() }
    }

    // MARK: Layout

    private var editor: some View {
        GeometryReader { geometry in
            if geometry.size.width >= 820 {
                HStack(spacing: 0) {
                    picker
                    Divider()
                    form.frame(width: 400)
                }
            } else {
                // An iPhone needs most of its height for the form, so the page gets less there.
                let isCompact = geometry.size.width < 500
                let pageShare = isCompact ? 0.34 : 0.42
                VStack(spacing: 0) {
                    // While the keyboard is up on an iPhone, the form needs the room more than the page does.
                    // The page view stays in place and collapses, so its zoom and markers survive.
                    let collapsed = isCompact && isKeyboardVisible
                    picker
                        .frame(height: collapsed ? 0 : max(geometry.size.height * pageShare, isCompact ? 200 : 260))
                        .clipped()
                        .accessibilityHidden(collapsed)
                    if !collapsed { Divider() }
                    form
                }
            }
        }
    }

    @ViewBuilder
    private var picker: some View {
        if let page = model.page, let pageGeometry = model.geometry {
            CalibrationPagePicker(
                page: page,
                geometry: pageGeometry,
                pageNumber: model.pageNumber,
                markers: model.markers,
                outline: model.draft.outline,
                outlineIsSelected: model.selection == .outline,
                onPick: { model.place($0) }
            )
            .accessibilityIdentifier("calibration-page-picker")
        }
    }

    private var form: some View {
        Form {
            chartSection
            outlineSection
            pointsSection(
                title: "Reference points",
                points: model.referencePoints,
                addLabel: "Add reference point",
                role: .reference,
                footer: "Decimal degrees. South and west are negative."
            )
            pointsSection(
                title: "Check point",
                points: model.checkPoints,
                addLabel: "Add check point",
                role: .check,
                footer: nil
            )
            limitsSection
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { resultBar }
    }

    private var chartSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 2) {
                Text(model.chart.displayName)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                Text("Page \(model.pageNumber)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            textRow("Edition", text: $model.draft.edition, prompt: "As printed on the chart", field: .edition)
            textRow(
                "Chart class", text: $model.draft.chartClass, prompt: "For example, approach plate",
                field: .chartClass)
        }
    }

    private var outlineSection: some View {
        Section("Plan-view outline") {
            selectionRow(
                title: "Outline",
                value: model.draft.outline.isEmpty ? "Tap corners" : "\(model.draft.outline.count) corners",
                isSelected: model.selection == .outline,
                accessibleName: "Plan-view outline, \(model.draft.outline.count) corners"
            ) { model.selection = .outline }

            HStack(spacing: 12) {
                Button("Undo corner") { model.removeLastOutlineCorner() }
                    .disabled(model.draft.outline.isEmpty)
                Button("Clear outline", role: .destructive) { model.clearOutline() }
                    .disabled(model.draft.outline.isEmpty)
            }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)

            Toggle(
                "Excludes insets and profiles",
                isOn: Binding(
                    get: { model.draft.outlineApproved },
                    set: { model.setOutlineApproved($0) }
                )
            )
            .frame(minHeight: 44)
            .disabled(model.draft.outline.count < 4)
        }
    }

    private func pointsSection(
        title: String,
        points: [ChartCalibrationEditorModel.PointDraft],
        addLabel: String,
        role: ChartCalibrationEditorModel.PointDraft.Role,
        footer: String?
    ) -> some View {
        Section {
            ForEach(points) { point in pointRow(point) }
            Button {
                model.addPoint(role)
            } label: {
                Label(addLabel, systemImage: "plus")
                    .frame(minHeight: 44, alignment: .leading)
            }
        } header: {
            Text(title)
        } footer: {
            if let footer { Text(footer) }
        }
    }

    private func pointRow(_ point: ChartCalibrationEditorModel.PointDraft) -> some View {
        let name = model.accessibleName(for: point)
        let isSelected = model.selection == .point(point.id)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                selectionRow(
                    title: name,
                    value: point.page == nil ? "Tap chart" : "Placed",
                    isSelected: isSelected,
                    accessibleName: "\(name), \(point.page == nil ? "not placed" : "placed")"
                ) { model.selection = .point(point.id) }

                if model.canRemove(point) {
                    Button(role: .destructive) {
                        model.removePoint(point.id)
                    } label: {
                        Image(systemName: "minus.circle")
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove \(name.lowercased())")
                }
            }
            HStack(spacing: 8) {
                TextField("Latitude", text: pointBinding(point.id, \.latitude))
                    .focused($focusedField, equals: .latitude(point.id))
                    .accessibilityLabel("\(name) latitude")
                TextField("Longitude", text: pointBinding(point.id, \.longitude))
                    .focused($focusedField, equals: .longitude(point.id))
                    .accessibilityLabel("\(name) longitude")
            }
            .textFieldStyle(.roundedBorder)
            .keyboardType(.numbersAndPunctuation)
            .autocorrectionDisabled()
            .frame(minHeight: 44)
        }
    }

    private var limitsSection: some View {
        Section {
            textRow(
                "Maximum error (m)", text: $model.draft.maximumErrorText, prompt: "Meters", numeric: true,
                field: .maximumError)
            textRow(
                "Minimum spread (% of page)",
                text: $model.draft.minimumSpreadText,
                prompt: "Percent",
                numeric: true,
                field: .minimumSpread
            )
        } header: {
            Text("Your limits")
        } footer: {
            Text("Not validated for navigation. Simulation use only.")
        }
    }

    private var resultBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if dynamicTypeSize.isAccessibilitySize {
                // Large text can make the message taller than the form can spare, so it scrolls past 130 points.
                ViewThatFits(in: .vertical) {
                    resultMessages
                    ScrollView { resultMessages }
                }
                .frame(maxHeight: 130)
            } else {
                resultMessages
            }
            Button {
                Task {
                    if await model.save() { onClose() }
                }
            } label: {
                Text(model.isSaving ? "Saving" : "Save calibration")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .disabled(!model.evaluation.isReady || model.isSaving)
            .accessibilityIdentifier("calibration-save")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .systemBackground))
        .overlay(alignment: .top) { Divider() }
    }

    private var resultMessages: some View {
        VStack(alignment: .leading, spacing: 6) {
            resultLabel
            if let saveError = model.saveError {
                Label(saveError, systemImage: "exclamationmark.triangle")
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var resultLabel: some View {
        switch model.evaluation {
        case .ready(let worst, let limit):
            Label(
                "Fits within the limit. Worst error \(meters(worst)) of \(meters(limit)).",
                systemImage: "checkmark.circle"
            )
            .font(.subheadline)
        case .incomplete(let message):
            Label(message, systemImage: "circle.dashed")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        case .failed(let message):
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.subheadline)
        }
    }

    // MARK: Pieces

    private func textRow(
        _ title: String, text: Binding<String>, prompt: String, numeric: Bool = false, field: PointField
    ) -> some View {
        LabeledContent(title) {
            TextField(title, text: text, prompt: Text(prompt))
                .focused($focusedField, equals: field)
                .multilineTextAlignment(.trailing)
                .keyboardType(numeric ? .numbersAndPunctuation : .default)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .frame(minHeight: 44)
        }
        // A tap on the label focuses the field too, including when the label sits above a narrow field.
        .contentShape(Rectangle())
        .onTapGesture { focusedField = field }
    }

    private func selectionRow(
        title: String,
        value: String,
        isSelected: Bool,
        accessibleName: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                Text(title)
                    .font(.body.weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                Text(value)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibleName)
        .accessibilityHint("Then tap the chart")
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }

    private func pointBinding(
        _ id: UUID,
        _ keyPath: WritableKeyPath<ChartCalibrationEditorModel.PointDraft, String>
    ) -> Binding<String> {
        Binding(
            get: { model.draft.points.first { $0.id == id }?[keyPath: keyPath] ?? "" },
            set: { value in
                if let index = model.draft.points.firstIndex(where: { $0.id == id }) {
                    model.draft.points[index][keyPath: keyPath] = value
                }
            }
        )
    }

    private func meters(_ value: Double) -> String {
        Measurement(value: value, unit: UnitLength.meters)
            .formatted(
                .measurement(
                    width: .abbreviated, usage: .asProvided,
                    numberFormatStyle: .number.precision(.fractionLength(0...1))))
    }
}
