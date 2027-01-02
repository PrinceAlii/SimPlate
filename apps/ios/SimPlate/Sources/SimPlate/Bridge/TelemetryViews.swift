import SimPlateCore
import SwiftUI

/// The SimBridge state in the iPad header. It opens the pairing and connection sheet.
struct BridgeReadout: View {
    @ObservedObject var bridge: BridgeConnectionModel
    let onOpen: () -> Void

    var body: some View {
        let readout = bridge.readout
        Button(action: onOpen) {
            HStack(spacing: DesignMetrics.symbolSpacing) {
                Text(BridgeText.bridge).foregroundStyle(.secondary)
                StatusSymbol(tone: readout.tone)
                Text(readout.text)
            }
            .font(.caption)
            .lineLimit(1)
            .frame(minHeight: DesignMetrics.minTapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(BridgeText.bridge), \(readout.text)")
        .accessibilityIdentifier("bridge-readout")
    }
}

/// The aircraft readings and how the aircraft relates to the open plate. The readings are the only place the values
/// appear outside Details, and they stay visible for a plate that is not calibrated, for a position outside the
/// calibrated area and when the position is not drawn.
struct TelemetryStripView: View {
    @ObservedObject var bridge: BridgeConnectionModel
    @ObservedObject var overlay: AircraftOverlayModel
    /// The phone has no header readout, so its strip carries the state too.
    let showsState: Bool
    let onOpen: () -> Void

    var body: some View {
        let telemetry = bridge.telemetry
        let readout = bridge.readout
        let hasReadings = bridge.isPaired && bridge.issue == nil && telemetry.position != nil
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                if showsState {
                    Button(action: onOpen) {
                        HStack(spacing: DesignMetrics.symbolSpacing) {
                            StatusSymbol(tone: readout.tone)
                            Text(readout.text).lineLimit(1).fixedSize(horizontal: true, vertical: false)
                        }
                        .frame(minHeight: DesignMetrics.minTapTarget, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .layoutPriority(1)
                    .accessibilityLabel("\(BridgeText.bridge), \(readout.text)")
                    .accessibilityIdentifier("bridge-readout")
                    Spacer(minLength: 0)
                }
                if hasReadings, let position = telemetry.position {
                    ViewThatFits(in: .horizontal) {
                        values(position, telemetry, count: 5)
                        values(position, telemetry, count: 3)
                        values(position, telemetry, count: 1)
                        // The state text has priority. With no room left, the readings are in Details.
                        Color.clear.frame(width: 0, height: 0)
                    }
                    .frame(maxWidth: showsState ? nil : .infinity, alignment: showsState ? .trailing : .leading)
                } else if !showsState {
                    Spacer(minLength: 0)
                }
            }
            if let note = plateNote(telemetry) {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .accessibilityIdentifier("aircraft-plate-note")
            }
        }
        .font(.subheadline)
        .padding(.horizontal, DesignMetrics.edgeInset)
        // Readings and the plate note stand clear of the strips around them. The state button alone does not
        // need the room, and an empty strip takes none.
        .padding(.vertical, hasReadings || plateNote(telemetry) != nil ? 6 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemGroupedBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("telemetry-strip")
    }

    /// What to say about the plate. Only a current position has anything to say: a stale or missing one is already
    /// described by the state.
    private func plateNote(_ telemetry: BridgeTelemetryView) -> String? {
        guard bridge.isPaired, bridge.issue == nil, telemetry.canPlotPosition else { return nil }
        switch overlay.plate {
        case .outsideCalibratedArea: return BridgeText.outsideCalibratedArea
        case .notCalibrated: return BridgeText.pageNotCalibrated
        case .fileChanged: return AuthoredMessages.message(for: .assetHashMismatch)
        case .none, .plotted, .waitingForPosition: return nil
        }
    }

    private func values(_ position: BridgeTelemetrySnapshot.Position, _ telemetry: BridgeTelemetryView, count: Int)
        -> some View
    {
        // A stale position is shown, dimmed, with its age in the state text.
        let current = telemetry.canPlotPosition
        return HStack(spacing: 14) {
            if let altitude = position.altitudeFtMsl, count >= 1 {
                TelemetryValue(label: BridgeText.altitude, value: BridgeText.altitude(altitude))
            }
            if let heading = position.headingDegTrue, count >= 3 {
                TelemetryValue(label: BridgeText.heading, value: BridgeText.bearing(heading))
            }
            if let speed = position.groundSpeedKt, count >= 3 {
                TelemetryValue(label: BridgeText.groundSpeed, value: BridgeText.speed(speed))
            }
            if let track = position.trackDegTrue, count >= 5 {
                TelemetryValue(label: BridgeText.track, value: BridgeText.bearing(track))
            }
            if let vertical = position.verticalSpeedFpm, count >= 5 {
                TelemetryValue(label: BridgeText.verticalSpeed, value: BridgeText.verticalSpeed(vertical))
            }
        }
        .foregroundStyle(current ? Color.primary : Color.secondary)
        .fixedSize(horizontal: true, vertical: false)
    }
}

/// The SimBridge section of Details: the state, the simulator and every reading the bridge sent.
struct BridgeDetailsSection: View {
    @ObservedObject var bridge: BridgeConnectionModel

    var body: some View {
        let telemetry = bridge.telemetry
        let readout = bridge.readout
        Section(BridgeText.bridge) {
            StatusRow(readout: readout)
            if bridge.isPaired, bridge.issue == nil {
                if let snapshot = telemetry.snapshot, telemetry.display != nil {
                    InfoRow(BridgeText.simulator, BridgeText.simulatorName(snapshot.simulator))
                }
                if let position = telemetry.position {
                    InfoRow(
                        BridgeText.position,
                        "\(BridgeText.latitude(position.lat)), \(BridgeText.longitude(position.lon))")
                    if let altitude = position.altitudeFtMsl {
                        InfoRow(BridgeText.altitude, BridgeText.altitude(altitude))
                    }
                    if let heading = position.headingDegTrue {
                        InfoRow(BridgeText.heading, BridgeText.bearing(heading))
                    }
                    if let track = position.trackDegTrue { InfoRow(BridgeText.track, BridgeText.bearing(track)) }
                    if let speed = position.groundSpeedKt { InfoRow(BridgeText.groundSpeed, BridgeText.speed(speed)) }
                    if let vertical = position.verticalSpeedFpm {
                        InfoRow(BridgeText.verticalSpeed, BridgeText.verticalSpeed(vertical))
                    }
                    if let seconds = telemetry.reading?.ageSeconds, telemetry.display != .live {
                        InfoRow(BridgeText.positionAge, BridgeText.age(seconds: seconds))
                    }
                }
            }
            NavigationLink(BridgeText.manage) {
                SimBridgeView(bridge: bridge)
                    .navigationTitle(BridgeText.bridge)
                    .navigationBarTitleDisplayMode(.inline)
            }
            .frame(minHeight: DesignMetrics.minTapTarget)
        }
    }
}
