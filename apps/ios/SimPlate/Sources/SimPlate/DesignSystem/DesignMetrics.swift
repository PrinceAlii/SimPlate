import CoreGraphics

/// Sizes shared by every screen. Add a value here when a second screen needs it.
enum DesignMetrics {
    /// The smallest height of anything the pilot can tap.
    static let minTapTarget: CGFloat = 44
    /// Between a symbol and the text it belongs to.
    static let symbolSpacing: CGFloat = 6
    /// Between a field, its label and its problem text.
    static let fieldSpacing: CGFloat = 6
}
