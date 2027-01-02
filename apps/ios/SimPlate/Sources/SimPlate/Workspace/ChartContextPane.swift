import SwiftUI

struct ChartContextPane: View {
    let chart: LocalChart?
    var onEditProcedureAssociation: ((LocalChart) -> Void)? = nil
    var calibrations: [ChartCalibrationSummary] = []
    /// One-based page that the calibration action applies to.
    var calibrationPage = 1
    var onCalibrate: ((LocalChart) -> Void)? = nil
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Plate details")
                .font(.headline)
                .foregroundStyle(.primary)
                .padding(.horizontal, 18)
                .padding(.top, 18)
                .padding(.bottom, 16)

            Divider()

            if let chart {
                details(for: chart)
            } else {
                Label("No plate selected", systemImage: "doc.text")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color(uiColor: .secondarySystemBackground))
        .accessibilityIdentifier("chart-context-pane")
    }

    private func details(for chart: LocalChart) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                InfoRow("File", chart.originalFilename, layout: .stacked)

                if chart.pageCount > 0 {
                    InfoRow("Pages", chart.pageCount.formatted(), layout: .stacked)
                }

                procedureAssociationRow(for: chart)

                if onCalibrate != nil {
                    calibrationRow(for: chart)
                }

                InfoRow("Size", chart.byteCount.formatted(.byteCount(style: .file)), layout: .stacked)
                InfoRow("Imported", chart.importedAt.formatted(date: .abbreviated, time: .shortened), layout: .stacked)

                if let title = chart.pdfTitle {
                    InfoRow("PDF title", title, layout: .stacked)
                }
                if let author = chart.pdfAuthor {
                    InfoRow("Author", author, layout: .stacked)
                }
                if let subject = chart.pdfSubject {
                    InfoRow("Subject", subject, layout: .stacked)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollIndicators(.visible)
    }

    @ViewBuilder
    private func procedureAssociationRow(for chart: LocalChart) -> some View {
        let association = chart.procedureAssociation
        let value = association.map { "\($0.airportICAO) · \($0.procedureLabel)" } ?? "Not linked"

        if let onEditProcedureAssociation {
            let actionLabel = association == nil ? "Link procedure" : "Edit procedure link"
            Button {
                onEditProcedureAssociation(chart)
            } label: {
                // Large text leaves no room for the value and the action side by side.
                let stacked = dynamicTypeSize.isAccessibilitySize
                let layout =
                    stacked
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                    : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
                layout {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Procedure")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(value)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if !stacked { Spacer(minLength: 8) }

                    Text(actionLabel)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.tint)
                        .multilineTextAlignment(stacked ? .leading : .trailing)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(actionLabel), \(value)")
            .accessibilityHint("Choose the airport and procedure for this plate")
        } else {
            InfoRow("Procedure", value, layout: .stacked)
        }
    }

    private func calibrationRow(for chart: LocalChart) -> some View {
        let canCalibrate = chart.sha256 != nil
        let hasCurrentPage = calibrations.contains { $0.page == calibrationPage }
        let actionLabel = hasCurrentPage ? "Recalibrate page \(calibrationPage)" : "Calibrate page \(calibrationPage)"
        return VStack(alignment: .leading, spacing: 8) {
            Text("Calibration")
                .font(.caption)
                .foregroundStyle(.secondary)

            if calibrations.isEmpty {
                Text("Not calibrated")
                    .font(.body)
            } else {
                ForEach(calibrations) { summary in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Page \(summary.page) · \(summary.edition)")
                            .font(.body)
                        Text(statusText(summary.state))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            }

            ActionButton(actionLabel) { onCalibrate?(chart) }
                .disabled(!canCalibrate)
                .accessibilityHint(canCalibrate ? "Opens the calibration editor" : "The original PDF can’t be verified")

            if !canCalibrate {
                Text("The original PDF can’t be verified.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statusText(_ state: ChartCalibrationSummary.State) -> String {
        switch state {
        case .valid(let worst, let limit):
            let format = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0...1))
            return "Calibrated. Worst error \(worst.formatted(format)) m, limit \(limit.formatted(format)) m."
        case .needsReview(.fileChanged):
            return "Needs review. The PDF no longer matches."
        case .needsReview(.fitFailed):
            return "Needs review. The saved points no longer fit."
        case .needsReview(.regionNotApproved):
            return "Needs review. The outline isn’t approved."
        case .needsReview(.unsupportedVersion):
            return "Needs review. Saved by a newer version."
        }
    }
}
