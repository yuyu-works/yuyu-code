import CoreGraphics
import Foundation

/// Pure layout rules shared by `SetRow`, `SetValue`, `MenuValue`, and `BotChoiceRow` so
/// accessibility text sizes stack and wrap values cleanly without clipping words mid-token.
public enum SettingsRowLayoutMath {
  public struct RowPlan: Equatable, Sendable {
    public var stackedUnder: Bool
    public var wordsWidth: CGFloat
    public var endX: CGFloat
    public var endWidth: CGFloat
    public var constrainEndWidth: Bool

    public init(
      stackedUnder: Bool,
      wordsWidth: CGFloat,
      endX: CGFloat,
      endWidth: CGFloat,
      constrainEndWidth: Bool
    ) {
      self.stackedUnder = stackedUnder
      self.wordsWidth = wordsWidth
      self.endX = endX
      self.endWidth = endWidth
      self.constrainEndWidth = constrainEndWidth
    }
  }

  /// Line limit for settings row values and menu labels: single line at regular text sizes,
  /// unlimited wrapping at accessibility sizes so long labels never clip to half a word.
  public static func valueLineLimit(isAccessibilitySize: Bool) -> Int? {
    isAccessibilitySize ? nil : 1
  }

  /// Line limit for `MenuValue`: single line by default so horizontal `FormValueStyle` rows keep
  /// their existing layout across other pages, wrapping at accessibility sizes only when a
  /// vertically stacked container (such as `BotChoiceRow`) opts in.
  public static func menuValueLineLimit(
    wrapsAtAccessibilitySize: Bool,
    isAccessibilitySize: Bool
  ) -> Int? {
    valueLineLimit(isAccessibilitySize: wrapsAtAccessibilitySize && isAccessibilitySize)
  }

  /// Computes horizontal vs. stacked placement for `SetRowLayout`.
  public static func arrange(
    totalWidth: CGFloat,
    wordsIdealWidth: CGFloat,
    endIdealWidth: CGFloat,
    leadingInset: CGFloat = 0,
    spacing: CGFloat = 12,
    large: Bool
  ) -> RowPlan {
    let total = clean(totalWidth)
    let wordsIdeal = clean(wordsIdealWidth)
    let endIdeal = clean(endIdealWidth)
    let gap = clean(spacing)
    let stackedUnder =
      large && endIdeal > 0 && (endIdeal > total / 4 || wordsIdeal + gap + endIdeal > total)
    if stackedUnder {
      let inset = min(clean(leadingInset), total)
      let available = max(0, total - inset)
      let taken = min(endIdeal, available)
      return RowPlan(
        stackedUnder: true,
        wordsWidth: total,
        endX: inset,
        endWidth: taken,
        constrainEndWidth: endIdeal > available
      )
    }
    let room = max(total / 2, total - wordsIdeal - gap)
    let taken = min(endIdeal, room)
    let wordsWidth = endIdeal == 0 ? total : max(0, total - taken - gap)
    return RowPlan(
      stackedUnder: false,
      wordsWidth: wordsWidth,
      endX: total - taken,
      endWidth: taken,
      constrainEndWidth: endIdeal > room
    )
  }

  private static func clean(_ value: CGFloat) -> CGFloat {
    value.isFinite && value > 0 ? value : 0
  }
}
