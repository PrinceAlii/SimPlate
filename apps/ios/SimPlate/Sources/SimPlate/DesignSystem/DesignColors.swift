import SwiftUI
import UIKit

extension Color {
    /// The fill behind the selected phase, tool, plate tab or toggle.
    static let selectionFill = Color.accentColor.opacity(0.16)

    /// A mismatch, a paused or an old reading. Dark enough to read as text on light backgrounds.
    static let caution = adaptive(light: 0xA14E00, dark: 0xFF9F0A)

    /// A field problem or a failed connection. Dark enough to read as text on light backgrounds.
    static let problem = adaptive(light: 0xB8151B, dark: 0xFF6961)

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(
            uiColor: UIColor { traits in
                let hex = traits.userInterfaceStyle == .dark ? dark : light
                return UIColor(
                    red: CGFloat((hex >> 16) & 0xFF) / 255,
                    green: CGFloat((hex >> 8) & 0xFF) / 255,
                    blue: CGFloat(hex & 0xFF) / 255,
                    alpha: 1)
            })
    }
}

extension View {
    /// The shared selection fill. `inset` keeps neighbouring fills apart without shrinking the tap target.
    func selectionBackground(_ selected: Bool, inset: CGFloat = 0, unselected: Color = .clear) -> some View {
        background {
            RoundedRectangle(cornerRadius: DesignMetrics.cornerRadius)
                .fill(selected ? Color.selectionFill : unselected)
                .padding(inset)
        }
    }
}

#Preview {
    VStack(alignment: .leading, spacing: 12) {
        Text("Selected").padding(12).selectionBackground(true)
        Text("Cycle mismatch").foregroundStyle(Color.caution)
        Text("Enter a four-letter ICAO code, such as YSSY.").foregroundStyle(Color.problem)
    }
    .padding()
}
