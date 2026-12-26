import CoreGraphics
import Foundation

/// Pure geometry for wrapping badge chips (`BotChipFlow`) and grant header rows (`ViewThatFits`
/// single-line vs. stacked title + wrapped chips), kept in `YuyuKit` so large-text layout can be
/// unit-tested directly on real widths without UI-host dependencies.
public enum BotGrantRowLayout {
  public struct FlowResult: Hashable, Sendable {
    public var frames: [CGRect]
    public var totalSize: CGSize

    public init(frames: [CGRect], totalSize: CGSize) {
      self.frames = frames
      self.totalSize = totalSize
    }
  }

  public struct HeaderArrangement: Hashable, Sendable {
    public var wrapsBadges: Bool
    public var titleFrame: CGRect
    public var badgeFrames: [CGRect]
    public var totalSize: CGSize

    public init(wrapsBadges: Bool, titleFrame: CGRect, badgeFrames: [CGRect], totalSize: CGSize) {
      self.wrapsBadges = wrapsBadges
      self.titleFrame = titleFrame
      self.badgeFrames = badgeFrames
      self.totalSize = totalSize
    }
  }

  private static func clean(_ value: CGFloat) -> CGFloat {
    value.isFinite && value > 0 ? value : 0
  }

  /// Places chip sizes left-to-right, wrapping onto a new line whenever the next chip would exceed
  /// `maxWidth`, and clamping any single chip wider than `maxWidth` to `maxWidth`.
  public static func arrangeChips(
    sizes: [CGSize],
    maxWidth: CGFloat,
    spacing: CGFloat = 6,
    origin: CGPoint = .zero
  ) -> FlowResult {
    let limit = maxWidth.isFinite && maxWidth > 0 ? maxWidth : CGFloat.infinity
    let gap = clean(spacing)
    var frames: [CGRect] = []
    frames.reserveCapacity(sizes.count)
    var x: CGFloat = 0
    var y: CGFloat = 0
    var rowHeight: CGFloat = 0
    var widest: CGFloat = 0

    for raw in sizes {
      let width = min(clean(raw.width), limit)
      let height = clean(raw.height)
      if x > 0 && x + width > limit {
        x = 0
        y += rowHeight + gap
        rowHeight = 0
      }
      frames.append(CGRect(x: origin.x + x, y: origin.y + y, width: width, height: height))
      rowHeight = max(rowHeight, height)
      x += width + gap
      widest = max(widest, x - gap)
    }

    let finalWidth = limit.isFinite ? limit : widest
    let finalHeight = sizes.isEmpty ? 0 : y + rowHeight
    return FlowResult(frames: frames, totalSize: CGSize(width: finalWidth, height: finalHeight))
  }

  /// True when the single-line `HStack` (`title + spacing + Spacer(minLength:) + badges`) fits
  /// within `availableWidth` without clipping or pushing any badge off-screen.
  public static func fitsSingleLine(
    titleWidth: CGFloat,
    badgeWidths: [CGFloat],
    availableWidth: CGFloat,
    titleSpacing: CGFloat = 6,
    minGap: CGFloat = 4,
    badgeSpacing: CGFloat = 4
  ) -> Bool {
    guard availableWidth.isFinite, availableWidth > 0 else { return false }
    let titleW = clean(titleWidth)
    let badgesTotal: CGFloat
    if badgeWidths.isEmpty {
      badgesTotal = 0
    } else {
      badgesTotal =
        badgeWidths.reduce(0) { $0 + clean($1) }
        + clean(badgeSpacing) * CGFloat(badgeWidths.count - 1)
    }
    let gap = badgeWidths.isEmpty ? 0 : clean(titleSpacing) * 2 + clean(minGap)
    return titleW + gap + badgesTotal <= availableWidth
  }

  /// Computes exact frames matching `ViewThatFits(in: .horizontal)` on `BotChangeGrantsSection.grantRow`:
  /// single-line `HStack` when all items fit, or `VStack` with wrapped title above `BotChipFlow`
  /// badges when they do not.
  public static func arrangeHeader(
    titleSize: CGSize,
    wrappedTitleSize: CGSize,
    badgeSizes: [CGSize],
    availableWidth: CGFloat,
    titleSpacing: CGFloat = 6,
    minGap: CGFloat = 4,
    badgeSpacing: CGFloat = 4,
    rowSpacing: CGFloat = 3
  ) -> HeaderArrangement {
    let width = clean(availableWidth)
    let gap = clean(badgeSpacing)
    if fitsSingleLine(
      titleWidth: titleSize.width,
      badgeWidths: badgeSizes.map(\.width),
      availableWidth: width,
      titleSpacing: titleSpacing,
      minGap: minGap,
      badgeSpacing: badgeSpacing
    ) {
      let badgesTotal =
        badgeSizes.isEmpty
        ? 0
        : badgeSizes.reduce(0) { $0 + clean($1.width) } + gap * CGFloat(badgeSizes.count - 1)
      let badgesStartX = max(clean(titleSize.width) + clean(titleSpacing), width - badgesTotal)
      var x = badgesStartX
      var badgeFrames: [CGRect] = []
      var maxBadgeHeight: CGFloat = 0
      for size in badgeSizes {
        let w = clean(size.width)
        let h = clean(size.height)
        badgeFrames.append(CGRect(x: x, y: 0, width: w, height: h))
        maxBadgeHeight = max(maxBadgeHeight, h)
        x += w + gap
      }
      let titleFrame = CGRect(x: 0, y: 0, width: clean(titleSize.width), height: clean(titleSize.height))
      let totalHeight = max(titleFrame.height, maxBadgeHeight)
      return HeaderArrangement(
        wrapsBadges: false,
        titleFrame: titleFrame,
        badgeFrames: badgeFrames,
        totalSize: CGSize(width: width, height: totalHeight)
      )
    }

    let clampedTitleW = min(clean(wrappedTitleSize.width), width)
    let titleH = clean(wrappedTitleSize.height)
    let titleFrame = CGRect(x: 0, y: 0, width: clampedTitleW, height: titleH)
    let badgesY = titleH + (badgeSizes.isEmpty ? 0 : clean(rowSpacing))
    let flow = arrangeChips(
      sizes: badgeSizes,
      maxWidth: width,
      spacing: badgeSpacing,
      origin: CGPoint(x: 0, y: badgesY)
    )
    let totalHeight = badgeSizes.isEmpty ? titleH : badgesY + flow.totalSize.height
    return HeaderArrangement(
      wrapsBadges: true,
      titleFrame: titleFrame,
      badgeFrames: flow.frames,
      totalSize: CGSize(width: width, height: totalHeight)
    )
  }
}
