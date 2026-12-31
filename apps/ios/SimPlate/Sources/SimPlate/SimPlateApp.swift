import SwiftUI

@main
struct SimPlateApp: App {
    @StateObject private var workspace = WorkspaceModel()

    var body: some Scene {
        WindowGroup {
            WorkspaceView(model: workspace)
        }
    }
}
