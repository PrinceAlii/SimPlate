import CoreGraphics

/// Sizes shared by every screen. Add a value here when a second screen needs it.
enum DesignMetrics {
    /// The smallest height of anything the pilot can tap.
    static let minTapTarget: CGFloat = 44
    /// Between a symbol and the text it belongs to.
    static let symbolSpacing: CGFloat = 6
    /// Between a field, its label and its problem text.
    static let fieldSpacing: CGFloat = 6
    /// The leading and trailing inset of the workspace header and strips.
    static let edgeInset: CGFloat = 16
    /// The corner radius of selection fills and chart tabs.
    static let cornerRadius: CGFloat = 8
    /// The vertical padding the system bordered styles add around a label. `ActionButton` subtracts it, so the
    /// whole button is one tap target tall.
    static let borderedPadding: CGFloat = 7
}
