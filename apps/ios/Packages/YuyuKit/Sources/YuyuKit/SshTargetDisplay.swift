import Foundation

/// Pure folding policy for SSH target lists: counts as whole only when every target is visible
/// (not collapsed by count) and either expanded to full wrapped rows or every compact target chip
/// has been measured and fits without horizontal truncation.
public enum SshTargetDisplay {
  /// Measured horizontal widths of one compact target chip (`shown` in layout vs `ideal` unwrapped).
  public struct ChipWidth: Hashable, Sendable {
    public var shown: Double
    public var ideal: Double

    public init(shown: Double, ideal: Double) {
      self.shown = shown
      self.ideal = ideal
    }

    /// True when the compact chip is horizontally truncated.
    public var isClipped: Bool {
      guard shown.isFinite, ideal.isFinite, shown > 0, ideal > 0 else { return false }
      return ideal > shown + 1
    }
  }

  /// True only when all targets are visible and none are clipped or unmeasured.
  public static func isWhole(
    targets: [SshEntryTarget],
    collapseLimit: Int,
    expanded: Bool,
    chipWidths: [String: ChipWidth]
  ) -> Bool {
    if targets.isEmpty || expanded { return true }
    guard targets.count <= collapseLimit else { return false }
    for target in targets {
      guard let width = chipWidths[target.id],
        width.shown.isFinite, width.ideal.isFinite,
        width.shown > 0, width.ideal > 0
      else { return false }
      if width.ideal > width.shown + 1 { return false }
    }
    return true
  }

  /// True when any measured compact chip was horizontally clipped.
  public static func hasClippedChip(targets: [SshEntryTarget], chipWidths: [String: ChipWidth]) -> Bool {
    targets.contains { chipWidths[$0.id]?.isClipped == true }
  }
}
