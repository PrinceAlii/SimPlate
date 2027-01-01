import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct WorkspaceView: View {
    @ObservedObject var model: WorkspaceModel
    @State private var isImporterPresented = false
    @State private var isLibraryPresented = false
    @State private var isImportErrorPresented = false
    @State private var associationEditorChart: LocalChart?
    @StateObject private var coordinatePreview = ChartCoordinatePreviewModel()

    var body: some View {
        NavigationStack {
            Group {
                if isIPad {
                    IPadWorkspaceView(
                        model: model,
                        canImport: canImport,
                        onImport: { isImporterPresented = true },
                        onOpenLibrary: { isLibraryPresented = true },
                        plateContent: { platePane }
                    )
                    .toolbar(.hidden, for: .navigationBar)
                } else {
                    phoneWorkspace
                }
            }
            .fileImporter(
                isPresented: $isImporterPresented,
                allowedContentTypes: [.pdf],
                allowsMultipleSelection: false,
                onCompletion: handleImport
            )
            .sheet(isPresented: $isLibraryPresented) {
                librarySheet
            }
            .alert("Couldn't add PDF", isPresented: $isImportErrorPresented) {
                Button("Try another PDF") {
                    isImporterPresented = true
                }
                Button("Done", role: .cancel) { }
            } message: {
                Text(model.importErrorMessage)
            }
            .task {
                await model.load()
            }
        }
    }

    private var isIPad: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    private var canImport: Bool {
        !model.isLoading && !model.charts.isEmpty && !model.chartOpenFailed
    }

    private var phoneWorkspace: some View {
        platePane
            .background(Color(uiColor: .systemBackground))
            .navigationTitle(model.selectedChart?.displayName ?? "SimPlate")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        isLibraryPresented = true
                    } label: {
                        Label("Charts", systemImage: "doc.on.doc")
                    }
                    .accessibilityHint("Choose a local plate")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if canImport {
                        Button {
                            isImporterPresented = true
                        } label: {
                            Image(systemName: "plus")
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Import PDF")
                        .accessibilityHint("Choose a PDF from Files")
                    }
                }
            }
    }

    private var platePane: some View {
        Group {
            if model.isLoading {
                ProgressView("Loading charts")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.libraryLoadFailed {
                ContentUnavailableView {
                    Label("Charts unavailable", systemImage: "doc.badge.exclamationmark")
                } description: {
                    Text("Try again to reload your local charts.")
                } actions: {
                    Button("Try again") {
                        Task { await model.retryLoad() }
                    }
                    .buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.chartOpenFailed {
                ContentUnavailableView {
                    Label("Plate unavailable", systemImage: "doc.badge.exclamationmark")
                } description: {
                    Text(model.chartOpenMessage)
                } actions: {
                    Button("Choose another plate") {
                        isLibraryPresented = true
                    }
                    .buttonStyle(.bordered)
                    importActionButton
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let chart = model.selectedChart, let url = model.selectedChartURL {
                let previewIsOpen = isIPad && coordinatePreview.isOpen && coordinatePreview.chartID == chart.id
                VStack(spacing: 0) {
                    if previewIsOpen {
                        ChartCoordinatePreviewPanel(
                            model: coordinatePreview,
                            pageNumber: model.currentPageNumber,
                            onClose: { coordinatePreview.close() }
                        )
                        Divider()
                    }
                    ChartReaderView(
                        url: url,
                        position: model.readerPosition,
                        onPositionChange: { position in
                            model.save(position: position, for: chart.id)
                        },
                        annotationForPage: { pageIndex in
                            model.annotation(for: pageIndex, chartID: chart.id)
                        },
                        onAnnotationChange: { pageIndex, data in
                            model.save(annotation: data, for: pageIndex, chartID: chart.id)
                        },
                        header: isIPad ? ChartReaderHeader(title: chart.displayName, source: "Imported PDF") : nil,
                        snapshot: previewIsOpen ? coordinatePreview.snapshot : nil,
                        previewMarker: previewIsOpen ? coordinatePreview.readerMarker : nil,
                        onCoordinatePreview: isIPad ? { openCoordinatePreview(for: chart) } : nil
                    )
                    .id(chart.id)
                    .accessibilityIdentifier("active-plate-reader")
                }
            } else if model.selectedChart != nil {
                ProgressView("Opening plate")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView {
                    Label("No plates", systemImage: "doc.text")
                } actions: {
                    importActionButton
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .onChange(of: model.selectedChartID) { _, _ in coordinatePreview.close() }
    }

    private func openCoordinatePreview(for chart: LocalChart) {
        guard !(coordinatePreview.isOpen && coordinatePreview.chartID == chart.id) else { return }
        Task {
            await coordinatePreview.open(chart: chart, pageNumber: model.currentPageNumber, workspace: model)
        }
    }

    private var librarySheet: some View {
        NavigationStack {
            Group {
                if model.charts.isEmpty {
                    ContentUnavailableView {
                        Label("No plates", systemImage: "doc.text")
                    } actions: {
                        importPDFButton {
                            isLibraryPresented = false
                            Task {
                                try? await Task.sleep(for: .milliseconds(250))
                                isImporterPresented = true
                            }
                        }
                    }
                } else {
                    List(model.charts) { chart in
                        HStack(spacing: 12) {
                            Button {
                                Task { await model.select(chart) }
                                isLibraryPresented = false
                            } label: {
                                chartListLabel(chart)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(model.selectedChartID == chart.id ? [.isSelected] : [])

                            NavigationLink {
                                ChartContextPane(
                                    chart: model.charts.first(where: { $0.id == chart.id }) ?? chart,
                                    onEditProcedureAssociation: { associationEditorChart = $0 }
                                )
                                .navigationBarTitleDisplayMode(.inline)
                            } label: {
                                Image(systemName: "info.circle")
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Details for \(chart.displayName)")
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle("Charts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { isLibraryPresented = false }
                }
            }
            .sheet(item: $associationEditorChart) { chart in
                ChartProcedureAssociationEditor(
                    model: model,
                    chart: chart,
                    onClose: { associationEditorChart = nil }
                )
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func chartListLabel(_ chart: LocalChart) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(chart.displayName)
                .font(.body)
                .foregroundStyle(.primary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text(chart.byteCount, format: .byteCount(style: .file))
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func handleImport(_ result: Result<[URL], Error>) {
        switch result {
        case .success(let urls):
            guard let url = urls.first else { return }
            Task {
                if !(await model.importPDF(from: url)) {
                    isImportErrorPresented = true
                }
            }
        case .failure(let error):
            let foundationError = error as NSError
            guard !(foundationError.domain == NSCocoaErrorDomain && foundationError.code == NSUserCancelledError) else {
                return
            }
            model.reportImportFailure(error)
            isImportErrorPresented = true
        }
    }

    private var importActionButton: some View {
        importPDFButton {
            isImporterPresented = true
        }
    }

    private func importPDFButton(action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label("Import PDF", systemImage: "plus")
                .frame(minHeight: 44)
                .padding(.horizontal, 8)
        }
        .buttonStyle(.borderedProminent)
    }
}
