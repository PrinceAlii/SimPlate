import SwiftUI

/// The pilot's appearance choice. It follows the system until the pilot picks light or dark, and it applies
/// to SimPlate's own screens only. Chart pages keep the colors of the source PDF.
enum AppearanceSetting: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    static let storageKey = "appearance.setting"

    var id: String { rawValue }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    var name: String {
        switch self {
        case .system: FlightText.system
        case .light: FlightText.light
        case .dark: FlightText.dark
        }
    }
}

struct AppearanceMenu: View {
    @AppStorage(AppearanceSetting.storageKey) private var appearance = AppearanceSetting.system

    var body: some View {
        Menu {
            Picker(FlightText.appearance, selection: $appearance) {
                ForEach(AppearanceSetting.allCases) { setting in
                    Text(setting.name).tag(setting)
                }
            }
        } label: {
            Image(systemName: "circle.lefthalf.filled")
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(FlightText.appearance)
        .accessibilityValue(appearance.name)
    }
}
