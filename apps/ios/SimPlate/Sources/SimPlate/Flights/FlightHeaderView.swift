import SimPlateCore
import SwiftUI

extension Flight {
    var displayTitle: String {
        title ?? "\(route.departure) to \(route.destination)"
    }

    /// Source, route, alternates and cycles, in the order the web header lists them. The route is left out when
    /// the title already carries it.
    var headerDetails: [String] {
        var parts = [FlightText.routeSource(route.source)]
        let routeText = "\(route.departure) to \(route.destination)"
        if displayTitle != routeText { parts.append(routeText) }
        if let alternates = route.alternates, !alternates.isEmpty {
            parts.append("\(FlightText.alternatesLabel) \(alternates.joined(separator: ", "))")
        }
        let comparison = compareCycles()
        for name in CycleName.allCases {
            if let value = comparison.cycles[name] { parts.append("\(FlightText.cycleLabel(name)) \(value)") }
        }
        return parts
    }
}

/// The flight's name, where it came from and which cycles it uses. A cycle mismatch is flagged in words.
struct FlightIdentityView: View {
    let flight: Flight
    var showsDetails = true
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        // Large text wraps the iPad header's name and details instead of cutting them short.
        let wraps = showsDetails && dynamicTypeSize.isAccessibilitySize
        let layout =
            wraps
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        VStack(alignment: .leading, spacing: 2) {
            Text(flight.displayTitle)
                .font(.headline)
                .lineLimit(wraps ? nil : 1)
                .accessibilityAddTraits(.isHeader)
            if !showsDetails, flight.compareCycles().mismatch {
                Text(FlightText.cycleMismatch)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.caution)
                    .lineLimit(1)
            }
            if showsDetails {
                layout {
                    Text(flight.headerDetails.joined(separator: " · "))
                        .lineLimit(wraps ? nil : 1)
                    if flight.compareCycles().mismatch {
                        Text(FlightText.cycleMismatch)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.caution)
                            .lineLimit(1)
                            .layoutPriority(1)
                    }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
        }
    }
}

/// One phase is active at a time. Changing it updates the chart shortcuts and leaves the open plate as it is.
struct PhaseStrip: View {
    let phase: FlightPhase
    let onChange: (FlightPhase) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(FlightPhase.allCases, id: \.self) { candidate in
                        let selected = candidate == phase
                        Button {
                            onChange(candidate)
                        } label: {
                            Text(FlightText.phase(candidate))
                                .font(.subheadline.weight(selected ? .semibold : .regular))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                                .padding(.horizontal, 12)
                                .frame(minWidth: 44, minHeight: 44)
                                .selectionBackground(selected)
                                .overlay {
                                    if selected {
                                        RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius)
                                            .stroke(Color.accentColor, lineWidth: 1.5)
                                    }
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .id(candidate)
                        .accessibilityAddTraits(selected ? [.isSelected] : [])
                    }
                }
                .padding(.horizontal, DesignMetrics.edgeInset)
            }
            .onChange(of: phase) { _, newPhase in
                withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(newPhase, anchor: .center) }
            }
            .onAppear { proxy.scrollTo(phase, anchor: .center) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(FlightText.flightPhase)
    }
}
