import SwiftUI

/// What is wrong with an entry or a request, beside the thing that has the problem. A symbol and words, so it
/// never depends on the color.
struct ProblemText: View {
    let message: String
    var systemImage = "exclamationmark.circle"

    init(_ message: String, systemImage: String = "exclamationmark.circle") {
        self.message = message
        self.systemImage = systemImage
    }

    var body: some View {
        Label(message, systemImage: systemImage)
            .font(.footnote)
            .foregroundStyle(Color.problem)
            .fixedSize(horizontal: false, vertical: true)
    }
}

#Preview {
    Form {
        ProblemText("Enter a four-letter ICAO code, such as YSSY.")
        ProblemText("SimPlate cannot reach SimBridge.", systemImage: "exclamationmark.triangle.fill")
    }
}
