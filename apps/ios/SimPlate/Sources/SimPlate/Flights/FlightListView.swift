import SimPlateCore
import SwiftUI
import UniformTypeIdentifiers

/// Saved flights, newest change first. Choosing one resumes it where the pilot left it.
struct FlightListView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    @State private var isImporterPresented = false
    @State private var isNewFlightPresented = false
    @State private var pendingDelete: StoredFlight?

    var body: some View {
        NavigationStack {
            Group {
                if flights.isLoading {
                    ProgressView(FlightText.loadingFlights)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if flights.flights.isEmpty {
                    emptyState
                } else {
                    list
                }
            }
            .navigationTitle(FlightText.flights)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    AppearanceMenu()
                    Button {
                        isImporterPresented = true
                    } label: {
                        Label(FlightText.importFlightPlan, systemImage: "square.and.arrow.down")
                    }
                    Button {
                        isNewFlightPresented = true
                    } label: {
                        Label(FlightText.newFlight, systemImage: "plus")
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let banner = flights.banner {
                    FlightBannerView(banner: banner) { flights.banner = nil }
                }
            }
        }
        .fileImporter(
            isPresented: $isImporterPresented,
            allowedContentTypes: Self.flightFileTypes,
            allowsMultipleSelection: false
        ) { result in
            guard case .success(let urls) = result, let url = urls.first else {
                if case .failure(let error) = result, (error as NSError).code != NSUserCancelledError {
                    flights.banner = FlightBanner(tone: .failure, message: FlightText.importFailed)
                }
                return
            }
            Task { await flights.importFlight(from: url) }
        }
        .sheet(isPresented: $isNewFlightPresented) {
            ManualFlightView(flights: flights) { isNewFlightPresented = false }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .confirmationDialog(
            pendingDelete.map { FlightText.deleteTitle($0.displayTitle) } ?? "",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { stored in
            Button(FlightText.deleteFlight, role: .destructive) { flights.delete(stored.id) }
            Button(FlightText.cancel, role: .cancel) {}
        } message: { _ in
            Text(FlightText.deleteBody)
        }
    }

    /// SimBrief OFPs are JSON or XML. MSFS flight plans are `.pln` XML.
    private static let flightFileTypes: [UTType] =
        [.json, .xml, .plainText, UTType(filenameExtension: "pln")].compactMap { $0 }

    private var emptyState: some View {
        ContentUnavailableView {
            Label(FlightText.noSavedFlights, systemImage: "airplane")
        } actions: {
            Button {
                isNewFlightPresented = true
            } label: {
                Text(FlightText.newFlight).frame(minHeight: 44).padding(.horizontal, 8)
            }
            .buttonStyle(.borderedProminent)
            Button {
                isImporterPresented = true
            } label: {
                Text(FlightText.importFlightPlan).frame(minHeight: 44).padding(.horizontal, 8)
            }
            .buttonStyle(.bordered)
        }
    }

    private var list: some View {
        List {
            ForEach(flights.flights) { stored in
                Button {
                    Task { await flights.open(stored.id) }
                } label: {
                    row(stored)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(FlightText.resume(stored.displayTitle))
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button(role: .destructive) {
                        pendingDelete = stored
                    } label: {
                        Label(FlightText.delete(stored.displayTitle), systemImage: "trash")
                    }
                }
                .contextMenu {
                    Button(role: .destructive) {
                        pendingDelete = stored
                    } label: {
                        Label(FlightText.delete(stored.displayTitle), systemImage: "trash")
                    }
                }
            }
            if flights.unreadableCount > 0 {
                Text(FlightText.unreadableFlights)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .listStyle(.plain)
    }

    private func row(_ stored: StoredFlight) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(stored.displayTitle)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                Text("\(FlightText.routeSource(stored.flight.route.source)) · \(FlightText.phase(stored.flight.phase))")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Text(FlightText.updated(stored.updatedAt.formatted(date: .abbreviated, time: .shortened)))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .frame(minHeight: 56)
        .contentShape(Rectangle())
    }
}

extension StoredFlight {
    /// The flight's own title, or its airports when it has none.
    var displayTitle: String { flight.displayTitle }
}

/// A result line above the workspace that the pilot can dismiss.
struct FlightBannerView: View {
    let banner: FlightBanner
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: banner.tone == .failure ? "exclamationmark.triangle" : "info.circle")
                .accessibilityHidden(true)
            Text(banner.message)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(FlightText.dismiss, action: onDismiss)
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 2)
        .background(
            banner.tone == .failure
                ? Color(uiColor: .systemRed).opacity(0.12) : Color(uiColor: .secondarySystemBackground)
        )
        .accessibilityElement(children: .combine)
    }
}
