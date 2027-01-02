import SimPlateCore
import SwiftUI

/// Controls for the coordinate preview. The panel sits above the plate and states at all times that the
/// marker is a typed position, not the aircraft.
struct ChartCoordinatePreviewPanel: View {
    @ObservedObject var model: ChartCoordinatePreviewModel
    /// One-based page the reader is showing.
    let pageNumber: Int
    let onClose: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focusedField: Field?

    private enum Field { case latitude, longitude }

    var body: some View {
        adaptiveContent
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .systemBackground))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("coordinate-preview-panel")
            .onChange(of: pageNumber, initial: true) { _, page in model.setPage(page) }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await model.reverify() } }
            }
    }

    /// Large text can make the panel taller than the plate it sits over, so at those sizes it scrolls past
    /// 300 points. Other sizes use the content as it is.
    @ViewBuilder
    private var adaptiveContent: some View {
        if dynamicTypeSize.isAccessibilitySize {
            ViewThatFits(in: .vertical) {
                panelContent
                ScrollView { panelContent }
            }
            .frame(maxHeight: 300)
        } else {
            panelContent
        }
    }

    private var panelContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            content
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Coordinate preview")
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text("Not aircraft position. Simulation use only.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close preview")
            .accessibilityIdentifier("coordinate-preview-close")
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .closed:
            EmptyView()
        case .loading:
            ProgressView("Checking PDF")
                .frame(minHeight: 44)
        case .unavailable(let reason):
            Label(Self.message(for: reason), systemImage: "exclamationmark.triangle")
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.updatesFrequently)
        case .ready:
            entry
        }
    }

    private var entry: some View {
        VStack(alignment: .leading, spacing: 8) {
            if dynamicTypeSize.isAccessibilitySize {
                // Large text needs one control per line, or the fields run past the screen edge.
                VStack(alignment: .leading, spacing: 8) {
                    calibrationPicker
                    fields
                    showButton
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        calibrationPicker
                        fields
                        showButton
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        calibrationPicker
                        HStack(spacing: 8) {
                            fields
                            showButton
                        }
                    }
                }
            }
            if let status {
                Label(status.text, systemImage: status.icon)
                    .font(.subheadline)
                    .foregroundStyle(status.isProblem ? Color.primary : Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
    }

    @ViewBuilder
    private var calibrationPicker: some View {
        let options = model.pageCandidates
        if options.count > 1 {
            Picker("Calibration", selection: $model.selectedCalibrationID) {
                Text("Choose").tag(String?.none)
                ForEach(options) { option in
                    Text(Self.label(for: option)).tag(Optional(option.id))
                }
            }
            .pickerStyle(.menu)
            .frame(minHeight: 44)
            .accessibilityIdentifier("coordinate-preview-calibration")
        }
    }

    @ViewBuilder
    private var fields: some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 8) { coordinateFields }
                .textFieldStyle(.roundedBorder)
                .keyboardType(.numbersAndPunctuation)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
        } else {
            HStack(spacing: 8) { coordinateFields }
                .textFieldStyle(.roundedBorder)
                .keyboardType(.numbersAndPunctuation)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .frame(minWidth: 220, minHeight: 44)
        }
    }

    @ViewBuilder
    private var coordinateFields: some View {
        TextField("Latitude", text: $model.latitudeText)
            .focused($focusedField, equals: .latitude)
            .submitLabel(.next)
            .onSubmit { focusedField = .longitude }
            .accessibilityLabel("Preview latitude")
            .accessibilityIdentifier("coordinate-preview-latitude")
        TextField("Longitude", text: $model.longitudeText)
            .focused($focusedField, equals: .longitude)
            .submitLabel(.go)
            .onSubmit(show)
            .accessibilityLabel("Preview longitude")
            .accessibilityIdentifier("coordinate-preview-longitude")
    }

    private var showButton: some View {
        Button(action: show) {
            Text(model.isChecking ? "Checking" : "Show on plate")
                .frame(minHeight: 44)
                .padding(.horizontal, 6)
        }
        .buttonStyle(.borderedProminent)
        .disabled(model.isChecking || model.pageCandidates.isEmpty)
        .accessibilityIdentifier("coordinate-preview-show")
    }

    private func show() {
        focusedField = nil
        Task { await model.show() }
    }

    // MARK: Status

    private struct Status {
        let text: String
        let icon: String
        let isProblem: Bool
    }

    private var status: Status? {
        if model.pageCandidates.isEmpty {
            return Status(text: "Page \(pageNumber) isn’t calibrated for this PDF.", icon: "scope", isProblem: true)
        }
        if let feedback = model.feedback {
            return Status(text: Self.message(for: feedback), icon: "exclamationmark.triangle", isProblem: true)
        }
        if let marker = model.visibleMarker {
            let edition =
                model.pageCandidates.first { $0.id == marker.calibrationID }.map { " · \(Self.label(for: $0))" } ?? ""
            return Status(
                text: "Preview at \(Self.format(marker.coordinate))\(edition)",
                icon: "mappin.and.ellipse",
                isProblem: false
            )
        }
        if let marker = model.marker {
            return Status(text: "Preview is on page \(marker.pageNumber).", icon: "doc", isProblem: false)
        }
        if model.pageCandidates.count > 1, model.activeCandidate == nil {
            return Status(
                text: Self.message(for: .chooseCalibration), icon: "exclamationmark.triangle", isProblem: true)
        }
        return nil
    }

    static func label(for candidate: CoordinatePreviewCandidate) -> String {
        candidate.frame.map { "\(candidate.edition) · \($0)" } ?? candidate.edition
    }

    static func format(_ coordinate: CalibrationGeoPoint) -> String {
        let style = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(4)).grouping(.never)
        return "\(coordinate.latitude.formatted(style)), \(coordinate.longitude.formatted(style))"
    }

    static func message(for feedback: ChartCoordinatePreviewModel.Feedback) -> String {
        switch feedback {
        case .invalidLatitude: "Enter a latitude from −90 to 90."
        case .invalidLongitude: "Enter a longitude from −180 to 180."
        case .outsideCalibratedArea: "This position is outside the calibrated plan view."
        case .unsupportedPage: "This page can’t be shown in preview."
        case .chooseCalibration: "Choose a calibration."
        case .notCalibrated: "This page isn’t calibrated for this PDF."
        }
    }

    static func message(for reason: ChartCoordinatePreviewModel.Unavailable) -> String {
        switch reason {
        case .fileChanged: "The PDF no longer matches the file that was imported. Preview stopped."
        case .cannotVerify: "This PDF can’t be verified, so it can’t be previewed."
        case .missingPDF: "The PDF is missing from this device."
        case .savedCalibrationsUnreadable: "Saved calibrations can’t be read."
        case .cannotOpen: "Preview can’t start for this PDF."
        }
    }
}
