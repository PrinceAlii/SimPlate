import SwiftUI

@main
struct SimPlateApp: App {
    @StateObject private var charts: WorkspaceModel
    @StateObject private var flights: FlightWorkspaceModel
    @StateObject private var bridge = BridgeConnectionModel()
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(AppearanceSetting.storageKey) private var appearance = AppearanceSetting.system

    init() {
        #if DEBUG
            // UI tests wait for the app to be still after each step, so transitions cost them time.
            if ProcessInfo.processInfo.environment["SIMPLATE_UI_TESTING"] == "1" {
                UIView.setAnimationsEnabled(false)
            }
        #endif
        let charts = WorkspaceModel()
        _charts = StateObject(wrappedValue: charts)
        _flights = StateObject(wrappedValue: FlightWorkspaceModel(charts: charts))
    }

    var body: some Scene {
        WindowGroup {
            RootView(flights: flights, charts: charts, bridge: bridge)
                // Follows the system on first launch. The plate keeps its own colors in either appearance.
                .preferredColorScheme(appearance.colorScheme)
                .task { bridge.start() }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { bridge.appBecameActive() }
                }
        }
    }
}

/// The flight list, or the workspace of the flight the pilot opened.
struct RootView: View {
    @ObservedObject var flights: FlightWorkspaceModel
    @ObservedObject var charts: WorkspaceModel
    /// Not observed here: the views that show the connection observe it, so a new reading does not redraw the workspace.
    let bridge: BridgeConnectionModel

    var body: some View {
        Group {
            if flights.flight != nil {
                WorkspaceView(model: charts, flights: flights, bridge: bridge)
            } else {
                FlightListView(flights: flights)
            }
        }
        .task { await flights.load() }
    }
}
