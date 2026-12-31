import CoreGraphics

/// Resolved vertical sizing for a floating menu card against its maximum allowed height.
public struct FloatingMenuFit: Equatable, Sendable {
  /// The final card height, never exceeding the available space.
  public let height: CGFloat
  /// Whether the content exceeds the available space and requires scrolling.
  public let scrolls: Bool

  public init(height: CGFloat, scrolls: Bool) {
    self.height = height
    self.scrolls = scrolls
  }
}

/// Resolved vertical direction, available height, and viewport bounds for a button-anchored
/// popover menu, accounting for safe areas and an active software keyboard.
public struct PopoverVerticalPlacement: Equatable, Sendable {
  /// True when the menu opens upward above the trigger button; false when opening downward.
  public let opensUpward: Bool
  /// Maximum height available for the menu card in its chosen direction.
  public let availableHeight: CGFloat
  /// Upper vertical clamp inside the container (below top safe area and margin).
  public let minY: CGFloat
  /// Lower vertical clamp inside the container (above bottom safe area or active keyboard).
  public let maxY: CGFloat

  public init(opensUpward: Bool, availableHeight: CGFloat, minY: CGFloat, maxY: CGFloat) {
    self.opensUpward = opensUpward
    self.availableHeight = availableHeight
    self.minY = minY
    self.maxY = maxY
  }
}

/// Pure geometric sizing and placement rules for custom floating menu overlays.
///
/// Bottom-anchored menus expand upward from a trigger button and must stop below the page's top
/// safe area (status bar and navigation bar). Top-anchored menus expand downward and must stop
/// above the bottom safe area. When content is short, menus hug their natural height without extra
/// blank space; when content overflows, the list scrolls inside the bounded card.
public enum FloatingMenuLayout {
  /// Breathing room kept below the top safe area / navigation bar for upward menus.
  public static let defaultTopMargin: CGFloat = 8
  /// Breathing room kept above the bottom safe area for downward menus.
  public static let defaultBottomMargin: CGFloat = 16
  /// Conservative top chrome inset (status bar + navigation bar) used before geometry settles.
  public static let fallbackTopInset: CGFloat = 116
  /// Default cap used on the first layout pass before container coordinates are measured.
  public static let unmeasuredFallbackHeight: CGFloat = 320
  /// Vertical padding inside `MenuCard` (6 pt top + 6 pt bottom).
  public static let defaultCardVerticalPadding: CGFloat = 12
  /// Minimum list height required to keep fixed header/footer chrome pinned outside the scroll view.
  public static let minimumPinnedListHeight: CGFloat = 88
  /// Minimum height of a floating menu's secondary level (such as More models) so pushing from a
  /// short main level does not collapse the card.
  public static let secondaryLevelMinimumHeight: CGFloat = 360
  /// Height a card above the composer leaves the conversation: a few lines of it.
  public static let conversationReserve: CGFloat = 88
  /// What the find bar takes on top of the conversation, with its margin.
  public static let findBarReserve: CGFloat = 48
  /// Least height of a card above the composer, which still shows its title and scrolls.
  public static let minimumDockedCardHeight: CGFloat = 64

  /// Maximum height for a floating menu growing upward from `anchorY` in global coordinates.
  ///
  /// - Parameters:
  ///   - anchorY: Global Y coordinate of the menu's bottom edge (just above its trigger button).
  ///   - containerTop: Global Y coordinate of the enclosing page's top safe-area boundary, or `nil`
  ///     if not yet measured.
  ///   - topMargin: Extra clearance kept below `containerTop`.
  ///   - fallbackTopInset: Top boundary used when `containerTop` is `nil`.
  ///   - unmeasuredFallback: Safe height returned when `anchorY` has not been measured yet (`<= 0`).
  ///   - maxCap: Optional upper bound on the card's visual height.
  public static func maxHeightAbove(
    anchorY: CGFloat,
    containerTop: CGFloat?,
    topMargin: CGFloat = defaultTopMargin,
    fallbackTopInset: CGFloat = fallbackTopInset,
    unmeasuredFallback: CGFloat = unmeasuredFallbackHeight,
    maxCap: CGFloat? = nil
  ) -> CGFloat {
    let safeFallback = max(0, unmeasuredFallback.isFinite ? unmeasuredFallback : unmeasuredFallbackHeight)
    guard anchorY.isFinite, anchorY > 0 else {
      return applyCap(safeFallback, cap: maxCap)
    }
    let resolvedTop: CGFloat
    if let containerTop, containerTop.isFinite {
      resolvedTop = max(0, containerTop)
    } else {
      resolvedTop = max(0, fallbackTopInset.isFinite ? fallbackTopInset : Self.fallbackTopInset)
    }
    let safeMargin = max(0, topMargin.isFinite ? topMargin : 0)
    let room = max(0, anchorY - (resolvedTop + safeMargin))
    return applyCap(room, cap: maxCap)
  }

  /// Maximum height for a floating menu growing downward from `topOffset` within a container.
  ///
  /// - Parameters:
  ///   - containerHeight: Height of the container hosting the overlay.
  ///   - topOffset: Distance from the container's top edge to the menu's top edge.
  ///   - bottomInset: Additional bottom safe-area inset when the container ignores safe areas.
  ///   - bottomMargin: Extra clearance kept above the container's bottom boundary.
  ///   - unmeasuredFallback: Safe height returned before `containerHeight` is measured (`<= 0`).
  ///   - maxCap: Optional upper bound on the card's visual height.
  public static func maxHeightBelow(
    containerHeight: CGFloat,
    topOffset: CGFloat,
    bottomInset: CGFloat = 0,
    bottomMargin: CGFloat = defaultBottomMargin,
    unmeasuredFallback: CGFloat = unmeasuredFallbackHeight,
    maxCap: CGFloat? = nil
  ) -> CGFloat {
    let safeFallback = max(0, unmeasuredFallback.isFinite ? unmeasuredFallback : unmeasuredFallbackHeight)
    guard containerHeight.isFinite, containerHeight > 0 else {
      return applyCap(safeFallback, cap: maxCap)
    }
    let safeTopOffset = max(0, topOffset.isFinite ? topOffset : 0)
    let safeBottomInset = max(0, bottomInset.isFinite ? bottomInset : 0)
    let safeBottomMargin = max(0, bottomMargin.isFinite ? bottomMargin : 0)
    let room = max(0, containerHeight - safeTopOffset - safeBottomInset - safeBottomMargin)
    return applyCap(room, cap: maxCap)
  }

  /// Fits a menu's natural content height within `maxHeight`: hugs content when it fits and
  /// switches to scrolling only when it overflows.
  public static func fit(contentHeight: CGFloat, maxHeight: CGFloat) -> FloatingMenuFit {
    let safeContent = contentHeight.isFinite ? max(0, contentHeight) : 0
    let safeMax = maxHeight.isFinite ? max(0, maxHeight) : 0
    if safeContent <= safeMax {
      return FloatingMenuFit(height: safeContent, scrolls: false)
    }
    return FloatingMenuFit(height: safeMax, scrolls: true)
  }

  /// Available height for the scrollable body inside a bounded menu card after subtracting card
  /// padding and any pinned header/footer chrome.
  public static func scrollRegionMaxHeight(
    cardMaxHeight: CGFloat,
    verticalPadding: CGFloat = defaultCardVerticalPadding,
    fixedHeaderHeight: CGFloat = 0,
    fixedFooterHeight: CGFloat = 0
  ) -> CGFloat {
    guard cardMaxHeight.isFinite, cardMaxHeight > 0 else { return 0 }
    let padding = verticalPadding.isFinite ? max(0, verticalPadding) : 0
    let header = fixedHeaderHeight.isFinite ? max(0, fixedHeaderHeight) : 0
    let footer = fixedFooterHeight.isFinite ? max(0, fixedFooterHeight) : 0
    return max(0, cardMaxHeight - padding - header - footer)
  }

  /// Whether there is enough vertical room to keep header/footer rows pinned while leaving a usable
  /// scrolling list between them. Under extreme vertical compression (such as landscape with the
  /// keyboard open), scrolling the entire card keeps rows readable.
  public static func keepsPinnedChrome(
    cardMaxHeight: CGFloat,
    verticalPadding: CGFloat = defaultCardVerticalPadding,
    fixedChromeHeight: CGFloat,
    minimumListHeight: CGFloat = minimumPinnedListHeight
  ) -> Bool {
    let minList = minimumListHeight.isFinite ? max(0, minimumListHeight) : minimumPinnedListHeight
    return scrollRegionMaxHeight(
      cardMaxHeight: cardMaxHeight,
      verticalPadding: verticalPadding,
      fixedHeaderHeight: fixedChromeHeight
    ) >= minList
  }

  /// Clamps a floating menu's width between `minWidth` and `maxWidth` while staying inside the
  /// container's horizontal margins, handling an unmeasured (`<= 0`) container cleanly.
  public static func clampedWidth(
    naturalWidth: CGFloat,
    minWidth: CGFloat,
    maxWidth: CGFloat,
    containerWidth: CGFloat,
    horizontalMargin: CGFloat = 12
  ) -> CGFloat {
    let safeMin = minWidth.isFinite ? max(0, minWidth) : 0
    let safeMax = maxWidth.isFinite ? max(safeMin, maxWidth) : safeMin
    let safeNatural = naturalWidth.isFinite ? max(0, naturalWidth) : 0
    let target = min(safeMax, max(safeMin, safeNatural))
    guard containerWidth.isFinite, containerWidth > 0 else { return target }
    let margin = horizontalMargin.isFinite ? max(0, horizontalMargin) : 0
    let available = max(0, containerWidth - margin * 2)
    return min(target, available)
  }

  /// Computes a menu's leading padding so it stays near its anchor button without overflowing
  /// either horizontal margin of the container.
  public static func leadingOffset(
    anchorMinX: CGFloat,
    anchorLeadInset: CGFloat,
    menuWidth: CGFloat,
    containerWidth: CGFloat,
    horizontalMargin: CGFloat = 12
  ) -> CGFloat {
    let margin = horizontalMargin.isFinite ? max(0, horizontalMargin) : 0
    guard containerWidth.isFinite, containerWidth > 0 else { return margin }
    let safeAnchorX = anchorMinX.isFinite ? anchorMinX : margin
    let safeLeadInset = anchorLeadInset.isFinite ? anchorLeadInset : 0
    let safeWidth = menuWidth.isFinite ? max(0, menuWidth) : 0
    let maxLeading = max(margin, containerWidth - margin - safeWidth)
    return max(margin, min(safeAnchorX - safeLeadInset, maxLeading))
  }

  /// Shares a row's `room` between its title and the value at its end. Both are whole when they fit.
  /// Otherwise the title is cut short and the value, such as a time, stays whole, until the title
  /// is down to a third of the room; only a value longer than the rest is cut as well.
  public static func rowWidths(title: CGFloat, value: CGFloat, room: CGFloat) -> (title: CGFloat, value: CGFloat) {
    let safeTitle = title.isFinite ? max(0, title) : 0
    let safeValue = value.isFinite ? max(0, value) : 0
    let safeRoom = room.isFinite ? max(0, room) : 0
    // A text offered a hair less than it needs is cut, so a rounding error does not count.
    guard safeTitle + safeValue > safeRoom + 0.01 else { return (safeTitle, safeValue) }
    let shownValue = min(safeValue, safeRoom - min(safeTitle, safeRoom / 3))
    return (safeRoom - shownValue, shownValue)
  }

  /// Resolved fixed height for a secondary menu level (`More models`).
  ///
  /// When presented inside a resizable container such as a bottom sheet (`fillsContainer == true`),
  /// returns `nil` so the level expands and shrinks with the live sheet detent (`.medium`, `.large`,
  /// or keyboard-adjusted height) rather than locking the scrollable list viewport to `mainHeight`.
  /// In floating cards, anchors the secondary level to `mainHeight` (at least `minimumHeight`)
  /// clamped by `maxHeight`.
  public static func secondaryLevelHeight(
    fillsContainer: Bool,
    mainHeight: CGFloat,
    maxHeight: CGFloat,
    minimumHeight: CGFloat = secondaryLevelMinimumHeight
  ) -> CGFloat? {
    if fillsContainer { return nil }
    let safeMax = maxHeight.isFinite ? max(0, maxHeight) : 0
    let safeMain = mainHeight.isFinite ? max(0, mainHeight) : 0
    let safeMin = minimumHeight.isFinite ? max(0, minimumHeight) : 0
    return min(safeMax, max(safeMain, safeMin))
  }

  /// Resolved vertical cap for a menu level (`nil` when filling a resizable sheet container).
  public static func levelMaxHeight(fillsContainer: Bool, maxHeight: CGFloat) -> CGFloat? {
    if fillsContainer { return nil }
    return maxHeight.isFinite ? max(0, maxHeight) : 0
  }

  /// Maximum height of a card between the conversation and the composer, so that a small screen with
  /// the keyboard up keeps a few lines of the conversation, and the find bar over them, in view. Zero
  /// where even the least card would cover the find bar's place, as with the largest text.
  ///
  /// - Parameters:
  ///   - cardBottom: Global Y coordinate of the card's bottom edge, which its height does not move.
  ///   - containerTop: Global Y coordinate of the page's top safe-area boundary, or `nil` if not yet
  ///     measured.
  ///   - finding: Whether the find bar is open.
  public static func dockedCardMaxHeight(cardBottom: CGFloat, containerTop: CGFloat?, finding: Bool) -> CGFloat {
    let room = maxHeightAbove(anchorY: cardBottom, containerTop: containerTop, topMargin: 0)
    guard room >= minimumDockedCardHeight + findBarReserve else { return 0 }
    return max(minimumDockedCardHeight, room - conversationReserve - (finding ? findBarReserve : 0))
  }

  /// Resolves whether a button-anchored popover should expand upward or downward and how much
  /// vertical height is available after deducting top/bottom safe areas and any docked soft keyboard.
  public static func popoverVerticalPlacement(
    anchorMinY: CGFloat,
    anchorMaxY: CGFloat,
    containerHeight: CGFloat,
    topInset: CGFloat = 0,
    bottomInset: CGFloat = 0,
    keyboardOverlap: CGFloat = 0,
    gap: CGFloat = 6,
    topMargin: CGFloat = defaultTopMargin,
    bottomMargin: CGFloat = defaultTopMargin
  ) -> PopoverVerticalPlacement {
    let safeHeight = containerHeight.isFinite ? max(0, containerHeight) : 0
    let safeTopInset = topInset.isFinite ? max(0, topInset) : 0
    let safeBottomInset = bottomInset.isFinite ? max(0, bottomInset) : 0
    let safeKeyboard = keyboardOverlap.isFinite ? max(0, keyboardOverlap) : 0
    let safeGap = gap.isFinite ? max(0, gap) : 0
    let safeTopMargin = topMargin.isFinite ? max(0, topMargin) : 0
    let safeBottomMargin = bottomMargin.isFinite ? max(0, bottomMargin) : 0

    let minY = min(safeHeight, safeTopInset + safeTopMargin)
    let bottomObstruction = max(safeBottomInset, safeKeyboard)
    let maxY = max(minY, safeHeight - bottomObstruction - safeBottomMargin)

    let safeAnchorMinY = anchorMinY.isFinite ? anchorMinY : safeHeight / 2
    let safeAnchorMaxY = anchorMaxY.isFinite ? max(safeAnchorMinY, anchorMaxY) : safeAnchorMinY

    let roomAbove = max(0, safeAnchorMinY - safeGap - minY)
    let roomBelow = max(0, maxY - (safeAnchorMaxY + safeGap))
    let opensUpward = safeKeyboard > 0 ? roomAbove >= roomBelow : roomAbove > roomBelow
    let available = opensUpward ? roomAbove : roomBelow
    return PopoverVerticalPlacement(
      opensUpward: opensUpward,
      availableHeight: available,
      minY: minY,
      maxY: maxY
    )
  }

  /// Clamps a popover's top-leading Y coordinate within `[minY, maxY - menuHeight]` so the menu
  /// stays below top chrome and strictly above any active software keyboard.
  public static func popoverOriginY(
    anchorMinY: CGFloat,
    anchorMaxY: CGFloat,
    menuHeight: CGFloat,
    opensUpward: Bool,
    minY: CGFloat,
    maxY: CGFloat,
    gap: CGFloat = 6
  ) -> CGFloat {
    let safeMinY = minY.isFinite ? minY : 0
    let safeMaxY = maxY.isFinite ? max(safeMinY, maxY) : safeMinY
    let safeHeight = menuHeight.isFinite ? max(0, menuHeight) : 0
    let safeGap = gap.isFinite ? max(0, gap) : 0
    let rawY: CGFloat =
      if opensUpward {
        (anchorMinY.isFinite ? anchorMinY : safeMinY) - safeGap - safeHeight
      } else {
        (anchorMaxY.isFinite ? anchorMaxY : safeMinY) + safeGap
      }
    let maxOrigin = max(safeMinY, safeMaxY - safeHeight)
    return min(max(rawY, safeMinY), maxOrigin)
  }

  private static func applyCap(_ value: CGFloat, cap: CGFloat?) -> CGFloat {
    guard let cap, cap.isFinite else { return value }
    return min(value, max(0, cap))
  }
}
