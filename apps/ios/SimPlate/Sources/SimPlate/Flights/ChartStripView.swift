import SimPlateCore
import SwiftUI

/// What the pilot asked a slot to do. The workspace view performs it, because it owns the file importer and
/// the Find sheet.
enum SlotRequest: Equatable {
    case find(PinRef)
    case importPlate(PinRef)
}

/// The chart shortcuts for the current phase. A linked slot opens its plate. A slot with no plate stays in the
/// strip with its original label, and offers Find and Import. A suggestion waits for the pilot's confirmation.
struct ChartStripView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    let compact: Bool
    let onSlotRequest: (SlotRequest) -> Void
    let onLibrary: () -> Void
    @State private var actionSlot: SlotSelection?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private struct SlotSelection: Identifiable {
        let slot: ChartSlot
        var id: String { "\(slot.phase):\(slot.slotLabel)" }
    }

    private enum Item: Identifiable {
        case plate(ChartSlot, LocalChart)
        case slot(ChartSlot)
        case openPlate(LocalChart)

        var id: String {
            switch self {
            case .plate(let slot, _), .slot(let slot): "slot:\(slot.phase):\(slot.slotLabel)"
            case .openPlate(let chart): "plate:\(chart.id.uuidString)"
            }
        }
    }

    private var phase: FlightPhase { flights.flight?.phase ?? .preflight }

    private var items: [Item] {
        guard let flight = flights.flight else { return [] }
        var result: [Item] = []
        for slot in flight.chartSlots() {
            if slot.state == .linked, let chart = flights.slotChart(slot) {
                result.append(.plate(slot, chart))
            } else {
                result.append(.slot(slot))
            }
        }
        // The open plate stays reachable even when it is not pinned to this phase.
        if let open = flights.openChart,
            !result.contains(where: {
                if case .plate(_, let chart) = $0 { chart.flightChartID == open.flightChartID } else { false }
            })
        {
            result.append(.openPlate(open))
        }
        return result
    }

    var body: some View {
        stripContent
            .padding(.horizontal, DesignMetrics.edgeInset)
            .padding(.vertical, 4)
            .background(Color(uiColor: .secondarySystemGroupedBackground))
            .sheet(item: $actionSlot) { selection in
                SlotActionsSheet(flights: flights, slot: selection.slot) { request in
                    actionSlot = nil
                    if let request { onSlotRequest(request) }
                }
                .presentationDragIndicator(.visible)
            }
    }

    @ViewBuilder
    private var stripContent: some View {
        if items.isEmpty {
            HStack(spacing: 8) {
                Text(FlightText.nothingPinned(phase))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                libraryButton(labelled: true)
            }
        } else if compact && dynamicTypeSize.isAccessibilitySize {
            HStack(alignment: .bottom, spacing: 8) {
                stackedTabs
                libraryButton(labelled: false)
                    .padding(.vertical, 6)
            }
        } else if compact {
            // A tab is never cut in half beside the Library button. The strip uses the first layout that shows every tab
            // whole: with the Library label, then with the icon alone, then scrolling with a fade at the edge.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    tabs
                    Spacer(minLength: 0)
                    libraryButton(labelled: true)
                }
                HStack(spacing: 8) {
                    tabs
                    Spacer(minLength: 0)
                    libraryButton(labelled: false)
                }
                HStack(spacing: 8) {
                    scrollingTabs
                    libraryButton(labelled: false)
                }
            }
        } else {
            HStack(spacing: 8) {
                scrollingTabs
                libraryButton(labelled: true)
            }
        }
    }

    private var tabs: some View {
        HStack(spacing: 8) {
            ForEach(items) { item in
                view(for: item)
            }
        }
        .padding(.vertical, 6)
        .fixedSize(horizontal: true, vertical: false)
    }

    /// Large text gives each tab a full line, so no name is cut off beside the next tab. Past two tabs the
    /// stack scrolls, starting at the open plate.
    @ViewBuilder
    private var stackedTabs: some View {
        let stack = VStack(alignment: .leading, spacing: 6) {
            ForEach(items) { item in
                view(for: item).id(item.id)
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        if items.count > 2 {
            ScrollViewReader { proxy in
                ScrollView { stack }
                    .frame(height: 150)
                    .onAppear {
                        if let open = items.first(where: isOpen) { proxy.scrollTo(open.id) }
                    }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(FlightText.charts)
        } else {
            stack
        }
    }

    private func isOpen(_ item: Item) -> Bool {
        switch item {
        case .plate(_, let chart), .openPlate(let chart): flights.openChart?.flightChartID == chart.flightChartID
        case .slot: false
        }
    }

    private var scrollingTabs: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(items) { item in
                    view(for: item)
                }
            }
            .padding(.vertical, 6)
            // Room for the last tab to scroll clear of the fade.
            .padding(.trailing, compact ? 20 : 0)
        }
        .scrollIndicators(.visible)
        .mask {
            if compact {
                HStack(spacing: 0) {
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: 20)
                }
            } else {
                Rectangle()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(FlightText.charts)
    }

    private func libraryButton(labelled: Bool) -> some View {
        ActionButton(FlightText.library, systemImage: "books.vertical", iconOnly: !labelled, action: onLibrary)
            .fixedSize()
    }

    @ViewBuilder
    private func view(for item: Item) -> some View {
        switch item {
        case .plate(let slot, let chart):
            plateButton(title: slot.slotLabel, plate: chart)
        case .openPlate(let chart):
            plateButton(title: chart.displayName, plate: chart)
        case .slot(let slot):
            slotCard(slot)
        }
    }

    private func plateButton(title: String, plate: LocalChart) -> some View {
        let isOpen = flights.openChart?.flightChartID == plate.flightChartID
        return Button {
            Task { await flights.openPlate(plate) }
        } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.subheadline.weight(isOpen ? .semibold : .regular))
                    .foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                if plate.displayName != title {
                    Text(plate.displayName)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .selectionBackground(isOpen, unselected: Color(uiColor: .secondarySystemBackground))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOpen ? [.isSelected] : [])
    }

    /// The text under a slot's label: what state it is in, in words.
    private func status(_ slot: ChartSlot) -> String {
        switch slot.state {
        case .suggested:
            if let chart = flights.suggestedChart(slot) { return FlightText.suggested(chart.displayName) }
            return FlightText.noPlateLinked
        case .linked: return FlightText.notOnThisDevice
        case .unlinked: return FlightText.noPlateLinked
        }
    }

    @ViewBuilder
    private func slotCard(_ slot: ChartSlot) -> some View {
        let ref = PinRef(phase: slot.phase, slotLabel: slot.slotLabel)
        let suggestion = slot.state == .suggested ? flights.suggestedChart(slot) : nil
        if compact {
            Button {
                actionSlot = SlotSelection(slot: slot)
            } label: {
                slotText(slot)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(
                        RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius).fill(
                            Color(uiColor: .secondarySystemBackground))
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius).strokeBorder(
                            Color.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(slot.slotLabel), \(status(slot))")
            .accessibilityHint(FlightText.findPlate(for: slot.slotLabel))
        } else {
            HStack(spacing: 6) {
                slotText(slot)
                    .padding(.leading, 12)
                    .accessibilityElement(children: .combine)
                if let suggestion {
                    ActionButton(FlightText.usePlate, emphasis: .primary) {
                        Task { await flights.confirmSuggestion(for: ref) }
                    }
                    .accessibilityLabel(FlightText.use(suggestion.displayName, for: slot.slotLabel))
                }
                ActionButton(FlightText.find) { onSlotRequest(.find(ref)) }
                    .accessibilityLabel(FlightText.findPlate(for: slot.slotLabel))
                ActionButton(FlightText.importShort) { onSlotRequest(.importPlate(ref)) }
                    .accessibilityLabel(FlightText.importPlate(for: slot.slotLabel))
            }
            .padding(.trailing, 6)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius).fill(
                    Color(uiColor: .secondarySystemBackground))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius).strokeBorder(
                    Color.secondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
        }
    }

    private func slotText(_ slot: ChartSlot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(slot.slotLabel)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
            Text(status(slot))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
}

/// The actions for a slot on a narrow screen, where the strip shows only its label and state. The sheet is as
/// tall as its actions.
struct SlotActionsSheet: View {
    @ObservedObject var flights: FlightWorkspaceModel
    let slot: ChartSlot
    let onFinish: (SlotRequest?) -> Void
    @State private var actionsHeight: CGFloat = 132

    /// The sheet's title bar and grabber, above the actions.
    private static let barHeight: CGFloat = 76

    var body: some View {
        let ref = PinRef(phase: slot.phase, slotLabel: slot.slotLabel)
        let suggestion = slot.state == .suggested ? flights.suggestedChart(slot) : nil
        SheetScaffold(slot.slotLabel, closeTitle: FlightText.cancel, onClose: { onFinish(nil) }) {
            ScrollView {
                VStack(spacing: 0) {
                    if let suggestion {
                        row(accessibilityLabel: FlightText.use(suggestion.displayName, for: slot.slotLabel)) {
                            Task {
                                await flights.confirmSuggestion(for: ref)
                                onFinish(nil)
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(FlightText.usePlate)
                                Text(suggestion.displayName).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Divider()
                    }
                    row(accessibilityLabel: FlightText.findPlate(for: slot.slotLabel)) {
                        onFinish(.find(ref))
                    } label: {
                        Label(FlightText.find, systemImage: "magnifyingglass")
                    }
                    Divider()
                    row(accessibilityLabel: FlightText.importPlate(for: slot.slotLabel)) {
                        onFinish(.importPlate(ref))
                    } label: {
                        Label(FlightText.importShort, systemImage: "square.and.arrow.down")
                    }
                }
                .padding(.horizontal, DesignMetrics.edgeInset)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: {
                    actionsHeight = $0
                }
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .presentationDetents([.height(actionsHeight + Self.barHeight)])
    }

    private func row(
        accessibilityLabel: String, action: @escaping () -> Void, @ViewBuilder label: () -> some View
    ) -> some View {
        Button(action: action) {
            label()
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(accessibilityLabel)
    }
}
