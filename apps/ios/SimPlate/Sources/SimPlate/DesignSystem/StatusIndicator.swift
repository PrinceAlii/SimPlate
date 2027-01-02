import SimPlateCore
import SwiftUI

extension BridgeReadoutState.Tone {
    /// A shape as well as a color, so the state never depends on hue alone.
    var symbol: String {
        switch self {
        case .neutral: "circle.dashed"
        case .live: "circle.fill"
        case .caution: "clock.fill"
        case .problem: "exclamationmark.triangle.fill"
        }
    }

    var color: Color {
        switch self {
        case .neutral: Color.secondary
        case .live: Color(uiColor: .systemGreen)
        case .caution: Color(uiColor: .systemOrange)
        case .problem: Color(uiColor: .systemRed)
        }
    }
}

/// The symbol for a connection state. It is hidden from VoiceOver because the state text beside it says the same.
struct StatusSymbol: View {
    let tone: BridgeReadoutState.Tone

    var body: some View {
        Image(systemName: tone.symbol)
            .foregroundStyle(tone.color)
            .imageScale(.small)
            .accessibilityHidden(true)
    }
}

#Preview {
    VStack(alignment: .leading, spacing: 12) {
        ForEach([BridgeReadoutState.Tone.neutral, .live, .caution, .problem], id: \.symbol) { tone in
            HStack(spacing: DesignMetrics.symbolSpacing) {
                StatusSymbol(tone: tone)
                Text(tone.symbol)
            }
        }
    }
    .padding()
}
