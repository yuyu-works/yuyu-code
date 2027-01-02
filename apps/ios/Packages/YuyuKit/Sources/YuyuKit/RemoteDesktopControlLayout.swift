import CoreGraphics

/// Hit targets and the uncovered part of the remote desktop share the same coordinate system.
/// The bottom four buttons and video geometry never shift for shortcuts; when nothing is kept at
/// hand every rect matches the base layout bit-for-bit.
public struct RemoteDesktopControlLayout: Equatable, Sendable {
  public enum Form: Equatable, Sendable {
    case upright
    case sideways
    case roomy
  }

  public struct Insets: Equatable, Sendable {
    public var top: CGFloat
    public var left: CGFloat
    public var bottom: CGFloat
    public var right: CGFloat

    public init(top: CGFloat = 0, left: CGFloat = 0, bottom: CGFloat = 0, right: CGFloat = 0) {
      self.top = top
      self.left = left
      self.bottom = bottom
      self.right = right
    }
  }

  public static let touch: CGFloat = 48
  public static let key: CGFloat = 52
  public static let keyArea: CGFloat = 64
  public static let wheel = CGSize(width: 28, height: 112)
  public static let wheelArea: CGFloat = 48
  public static let latencyWidth: CGFloat = 212
  public static let latencyHeight: CGFloat = 40
  public static let shortcutRowHeight: CGFloat = 44
  public static let shortcutRowGap: CGFloat = 8
  public static let shortcutSideWidth: CGFloat = 64

  public let size: CGSize
  public let safe: Insets
  public let video: CGSize
  public let form: Form
  public let toolbar: CGRect
  /// The part of the toolbar its buttons keep to, clear of a camera cutout and of the delay.
  public let toolbarContent: CGRect
  /// The screen clear of the cutouts and toolbar.
  public let free: CGRect
  public let covers: RemoteDesktopViewport.Covers
  public let leftKey: CGPoint
  public let rightKey: CGPoint
  public let middleKey: CGPoint
  public let wheelStrip: CGRect
  /// The delay's own place: the top of the toolbar on a phone held sideways, or a corner of the
  /// screen, where it is only as wide as its words.
  public let latency: CGRect
  /// The most room the panel may take; upright it is only as tall as what it holds.
  public let panel: CGRect
  /// Bounds of the on-screen at-hand shortcut strip, or nil when hidden or empty.
  public let shortcuts: CGRect?

  public init(
    size: CGSize,
    safe: Insets,
    video: CGSize,
    cutoutOnRight: Bool,
    showsLatency: Bool,
    hasShortcuts: Bool = false,
    shortcutHeight: CGFloat = 44,
    panelOpen: Bool = false,
    eligible: Bool = true
  ) {
    self.size = size
    self.safe = safe
    self.video = video
    let form: Form = min(size.width, size.height) >= 600 ? .roomy : size.width > size.height ? .sideways : .upright
    self.form = form

    let toolbar: CGRect
    let toolbarContent: CGRect
    switch form {
    case .upright:
      toolbar = CGRect(
        x: safe.left, y: size.height - safe.bottom - 64, width: size.width - safe.left - safe.right, height: 64)
      toolbarContent = toolbar
    case .sideways:
      let clear = cutoutOnRight ? safe.right : min(safe.right, 8)
      let black = (size.width - Self.picture(of: video, in: size).width) / 2 - clear
      let width = min(76, max(64, black))
      toolbar = CGRect(x: size.width - clear - width, y: 0, width: width + clear, height: size.height)
      // The delay goes above the buttons, low enough to clear the screen's round corner. When the
      // toolbar hugs the round right edge, reserve the full bottom safe inset so the bottom label
      // clears the corner curve under display zoom and large text.
      let top = showsLatency ? max(8, safe.right / 2) + Self.latencyHeight + 4 : 0
      let bottom = cutoutOnRight ? (showsLatency ? safe.bottom / 2 : 0) : safe.bottom
      toolbarContent = CGRect(x: toolbar.minX, y: top, width: width, height: size.height - top - bottom)
    case .roomy:
      let width = min(480, size.width - safe.left - safe.right - 32)
      toolbar = CGRect(
        x: (size.width - width) / 2, y: size.height - max(safe.bottom, 8) - 64, width: width, height: 64)
      toolbarContent = toolbar
    }
    self.toolbar = toolbar
    self.toolbarContent = toolbarContent

    let edge = size.width - safe.right
    let middle = size.width / 2
    let right = form == .sideways ? toolbar.minX : edge
    let bottom = form == .sideways ? size.height - safe.bottom : toolbar.minY
    let free = CGRect(x: safe.left, y: safe.top, width: right - safe.left, height: bottom - safe.top)
    self.free = free
    let covers = Self.covers(of: size, around: free, shrinksVideo: form == .roomy)
    self.covers = covers
    let picture = Self.picture(of: video, in: size, clearOf: covers)

    var strip: CGRect?
    if hasShortcuts && eligible && !panelOpen {
      switch form {
      case .upright, .roomy:
        let height = max(Self.shortcutRowHeight, shortcutHeight)
        let row = CGRect(
          x: toolbar.minX, y: toolbar.minY - Self.shortcutRowGap - height, width: toolbar.width, height: height)
        if row.width >= Self.shortcutRowHeight, row.minY >= safe.top {
          strip = row
        }
      case .sideways:
        let width = Self.shortcutSideWidth
        let leftClear = cutoutOnRight ? min(safe.left, 8) : safe.left
        let topInset = max(8, safe.top, safe.bottom)
        let bottomInset = max(8, safe.bottom)
        let height = size.height - topInset - bottomInset
        if height >= Self.shortcutRowHeight, leftClear + width <= toolbar.minX {
          strip = CGRect(x: leftClear, y: topInset, width: width, height: height)
        }
      }
    }
    self.shortcuts = strip

    if form == .sideways {
      leftKey = CGPoint(x: middle - 48, y: size.height - 64)
      rightKey = CGPoint(x: middle + 48, y: size.height - 64)
      middleKey = CGPoint(x: toolbar.minX - 88, y: size.height / 2)
      wheelStrip = CGRect(
        x: toolbar.minX - Self.wheelArea / 2 - Self.wheel.width / 2, y: (size.height - Self.wheel.height) / 2,
        width: Self.wheel.width, height: Self.wheel.height)
    } else if form == .roomy, edge - toolbar.maxX >= 88 + 80 * 2 + Self.keyArea / 2 {
      // A wide tablet has room for them beside the toolbar, off the picture.
      leftKey = CGPoint(x: edge - 88 - 80 * 2, y: toolbar.midY)
      rightKey = CGPoint(x: edge - 88 - 80, y: toolbar.midY)
      middleKey = CGPoint(x: edge - 88, y: toolbar.midY)
      wheelStrip = CGRect(
        x: edge - 32 - Self.wheel.width / 2, y: toolbar.maxY - Self.wheel.height, width: Self.wheel.width,
        height: Self.wheel.height)
    } else {
      // The middle button and the wheel share a row right under the picture. On a narrow phone that
      // button stands above the right one, which then gives way downwards, and what still does not
      // fit moves up over the picture.
      let middleX = edge - 88
      let stacked = middle + 48 + Self.keyArea / 2 > middleX - Self.keyArea / 2
      let lowestPair = toolbar.minY - Self.keyArea / 2 - 2
      var row = min(picture.maxY + 12, toolbar.minY - 8 - Self.wheel.height)
      if stacked { row = min(row, lowestPair - Self.keyArea - Self.key / 2) }
      var middleY = row + Self.key / 2
      var pairY = stacked ? max(toolbar.minY - 60, middleY + Self.keyArea) : toolbar.minY - 60
      var pairX = middle
      if let strip {
        pairY -= strip.height + Self.shortcutRowGap
        let limit = strip.minY - 2
        row = min(row, limit - Self.wheel.height)
        middleY = min(middleY, limit - Self.keyArea / 2)
        let reach = 48 + Self.keyArea / 2
        if pairY - Self.keyArea / 2 < row + Self.wheel.height {
          pairX = min(pairX, edge - 32 - Self.wheelArea / 2 - reach)
        }
        if pairY - middleY < Self.keyArea {
          let beside = middleX - Self.keyArea / 2 - reach
          if beside - reach >= safe.left {
            pairX = min(pairX, beside)
          } else {
            middleY = pairY - Self.keyArea
          }
        }
      }
      leftKey = CGPoint(x: pairX - 48, y: pairY)
      rightKey = CGPoint(x: pairX + 48, y: pairY)
      middleKey = CGPoint(x: middleX, y: middleY)
      wheelStrip = CGRect(
        x: edge - 32 - Self.wheel.width / 2, y: row, width: Self.wheel.width, height: Self.wheel.height)
    }

    // The delay goes into the black at the top left. A wide tablet has black beside the toolbar. A phone
    // held sideways has none that is wide enough for most computers, so there it is in the toolbar.
    if form == .sideways {
      latency = CGRect(x: toolbar.minX, y: 0, width: toolbarContent.width, height: toolbarContent.minY)
    } else {
      let isBeside = form == .roomy && toolbar.minX - safe.left >= Self.latencyWidth
      latency = CGRect(
        x: safe.left + 4, y: isBeside ? toolbar.midY - Self.touch / 2 : safe.top,
        width: Self.latencyWidth, height: Self.touch)
    }

    switch form {
    case .upright:
      let height = min(size.height * 0.45, toolbar.minY - safe.top - 8)
      panel = CGRect(x: 0, y: toolbar.minY - height, width: size.width, height: height)
    case .sideways:
      let width = min(330, toolbar.minX - safe.left)
      panel = CGRect(x: toolbar.minX - width, y: 0, width: width, height: size.height)
    case .roomy:
      let top = max(safe.top, 12) + 12
      panel = CGRect(x: edge - 12 - 360, y: top, width: 360, height: toolbar.minY - 12 - top)
    }
  }

  /// The square a finger may hit around a mouse button.
  public static func area(around center: CGPoint) -> CGRect {
    CGRect(x: center.x - keyArea / 2, y: center.y - keyArea / 2, width: keyArea, height: keyArea)
  }

  /// Where the picture is as it is zoomed.
  public func picture(in viewport: RemoteDesktopViewport) -> CGRect {
    Self.picture(of: video, in: size, clearOf: covers, viewport: viewport)
  }

  /// The shortcut strip covers some of the picture as it is zoomed (or on a narrow landscape margin),
  /// so it needs a dark backdrop just like the toolbar.
  public func shortcutsCoversPicture(in viewport: RemoteDesktopViewport) -> Bool {
    guard let shortcuts else { return false }
    let covered = shortcuts.intersection(picture(in: viewport))
    return covered.width > 1 && covered.height > 1
  }

  /// Where a finger around the delay is the computer's, from where the delay stands: nowhere while it is
  /// in the toolbar.
  public func pictureUnderLatency(in viewport: RemoteDesktopViewport, typing: Bool) -> CGRect? {
    var picture = self.picture(in: viewport)
    if form == .sideways {
      guard typing else { return nil }
      picture = picture.union(CGRect(x: picture.minX, y: 0, width: picture.width, height: 0))
    }
    return picture.offsetBy(dx: -latency.minX, dy: -latency.minY)
  }

  /// The wheel's strip as wide as a finger needs.
  public var wheelHit: CGRect { wheelStrip.insetBy(dx: -(Self.wheelArea - Self.wheel.width) / 2, dy: 0) }

  private static func covers(
    of size: CGSize, around free: CGRect, shrinksVideo: Bool
  ) -> RemoteDesktopViewport.Covers {
    .init(
      top: free.minY, left: free.minX, bottom: size.height - free.maxY, right: size.width - free.maxX,
      shrinksVideo: shrinksVideo)
  }

  private static func picture(
    of video: CGSize, in size: CGSize, clearOf covers: RemoteDesktopViewport.Covers = .init(),
    viewport: RemoteDesktopViewport = .init()
  ) -> CGRect {
    var viewport = viewport
    viewport.covers = covers
    let rect = viewport.videoRect(
      videoSize: .init(width: video.width, height: video.height),
      containerSize: .init(width: size.width, height: size.height))
    return CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
  }
}


/// Pure layout solver for compact unnamed keycaps in the 64pt landscape shortcut column.
public enum RemoteDesktopShortcutCapLayout {
  public struct MacPlan: Equatable, Sendable {
    public let twoLines: Bool
    public let iconSize: CGFloat
    public let mainScale: CGFloat

    public init(twoLines: Bool, iconSize: CGFloat, mainScale: CGFloat) {
      self.twoLines = twoLines
      self.iconSize = iconSize
      self.mainScale = mainScale
    }
  }

  public struct WindowsPlan: Equatable, Sendable {
    /// Index of the first segment on the second line, or `nil` when everything stays on one line.
    public let breakAt: Int?
    public let scale: CGFloat

    public init(breakAt: Int?, scale: CGFloat) {
      self.breakAt = breakAt
      self.scale = scale
    }
  }

  /// Mac: try one row (modifier icons + main key); if it overflows, place modifiers on top and
  /// main key below, shrinking modifier icons (down to `minIconSize`) and main key (down to `minMainScale`).
  public static func mac(
    modifierWidths: [CGFloat],
    mainWidth: CGFloat,
    spacing: CGFloat = 1.5,
    availableWidth: CGFloat,
    iconSize: CGFloat,
    minIconSize: CGFloat = 11,
    minMainScale: CGFloat = 0.75
  ) -> MacPlan {
    let limit = max(0, availableWidth)
    let clampedMainScale =
      mainWidth <= limit || mainWidth <= 0 ? 1 : max(minMainScale, min(1, limit / mainWidth))
    guard !modifierWidths.isEmpty else {
      return MacPlan(twoLines: false, iconSize: iconSize, mainScale: clampedMainScale)
    }
    let modsSum = modifierWidths.reduce(0, +)
    let modGaps = spacing * CGFloat(max(0, modifierWidths.count - 1))
    let modsRow = modsSum + modGaps
    if modsRow + spacing + mainWidth <= limit {
      return MacPlan(twoLines: false, iconSize: iconSize, mainScale: 1)
    }
    let fittedIconSize: CGFloat
    if modsRow <= limit || modsSum <= 0 || iconSize <= 0 {
      fittedIconSize = iconSize
    } else {
      let target = iconSize * max(0, limit - modGaps) / modsSum
      fittedIconSize = max(minIconSize, min(iconSize, target))
    }
    return MacPlan(twoLines: true, iconSize: fittedIconSize, mainScale: clampedMainScale)
  }

  /// Splits a Windows chord into segments keeping each `+` attached to the preceding modifier.
  public static func windowsSegments(for key: RemoteDesktopShortcut.Key, space: String) -> [String] {
    if key.code == "MetaLeft" { return [RemoteDesktopModifier.meta.shortcutSymbol(isMac: false)] }
    let main = RemoteDesktopShortcut.Key(code: key.code).symbol(isMac: false, space: space)
    guard !key.modifiers.isEmpty else { return [main] }
    return key.modifiers.map { $0.shortcutSymbol(isMac: false) + "+" } + [main]
  }

  /// Windows: try one line; if it overflows, break after a `+` to minimize the wider of the two
  /// lines, then scale down to `minScale` at most.
  public static func windows(
    segmentWidths: [CGFloat],
    availableWidth: CGFloat,
    minScale: CGFloat = 0.6
  ) -> WindowsPlan {
    guard !segmentWidths.isEmpty else { return WindowsPlan(breakAt: nil, scale: 1) }
    let limit = max(0, availableWidth)
    let total = segmentWidths.reduce(0, +)
    if total <= limit || segmentWidths.count <= 1 {
      let scale = total <= limit || total <= 0 ? 1 : max(minScale, min(1, limit / total))
      return WindowsPlan(breakAt: nil, scale: scale)
    }
    var bestBreak = 1
    var bestMax = CGFloat.greatestFiniteMagnitude
    var left: CGFloat = 0
    for split in 1..<segmentWidths.count {
      left += segmentWidths[split - 1]
      let widest = max(left, total - left)
      if widest < bestMax {
        bestMax = widest
        bestBreak = split
      }
    }
    let scale = bestMax <= limit || bestMax <= 0 ? 1 : max(minScale, min(1, limit / bestMax))
    return WindowsPlan(breakAt: bestBreak, scale: scale)
  }

  /// Horizontal strip cap placements inside a row container.
  public struct StripRow: Equatable, Sendable {
    public let origins: [CGFloat]
    public let widths: [CGFloat]
    public let totalWidth: CGFloat

    public init(origins: [CGFloat], widths: [CGFloat], totalWidth: CGFloat) {
      self.origins = origins
      self.widths = widths
      self.totalWidth = totalWidth
    }
  }

  /// Computes each cap's leading `x`, resolved width, and total content width for a horizontal row.
  public static func stripRow(
    natural: [CGFloat],
    room: CGFloat,
    gap: CGFloat = 6,
    padding: CGFloat = 8,
    maxExtra: Int = 32
  ) -> StripRow {
    let widths = stripWidths(natural: natural, room: room, gap: gap, padding: padding, maxExtra: maxExtra)
    guard !widths.isEmpty else { return StripRow(origins: [], widths: [], totalWidth: 0) }
    var origins: [CGFloat] = []
    origins.reserveCapacity(widths.count)
    var x = padding
    for width in widths {
      origins.append(x)
      x += width + gap
    }
    return StripRow(origins: origins, widths: widths, totalWidth: x - gap + padding)
  }

  /// Widens every cap uniformly by `0...maxExtra` when a horizontal row overflows so the last
  /// visible cap peeks 30%–70% past the trailing edge as a scroll hint.
  public static func stripWidths(
    natural: [CGFloat],
    room: CGFloat,
    gap: CGFloat = 6,
    padding: CGFloat = 8,
    maxExtra: Int = 32
  ) -> [CGFloat] {
    guard !natural.isEmpty, room > 0 else { return natural }
    let total = natural.reduce(0, +) + gap * CGFloat(natural.count - 1) + 2 * padding
    if total <= room { return natural }
    for step in 0...max(0, maxExtra) {
      let extra = CGFloat(step)
      var x = padding
      for width in natural {
        let widened = width + extra
        guard widened > 0 else { continue }
        let seen = (room - x) / widened
        if (0.3...0.7).contains(seen) { return natural.map { $0 + extra } }
        x += widened + gap
        if x >= room { break }
      }
    }
    return natural
  }

  /// Mirrors HarmonyOS `verticalShortcutCaption`: keeps <= 4 CJK chars on one line when four fit,
  /// splits 5 chars as 2+3 and 6..8 chars as 4+rest, and leaves English, mixed scripts, longer
  /// names, and large text (`fitsFour == false`) untouched for natural wrapping.
  public static func verticalCaption(_ name: String, fitsFour: Bool = true) -> String {
    guard fitsFour, !name.isEmpty else { return name }
    let scalars = name.unicodeScalars
    guard scalars.allSatisfy({ (0x3400...0x9FFF).contains($0.value) }) else { return name }
    let count = scalars.count
    if count <= 4 || count > 8 { return name }
    let split = count == 5 ? 2 : 4
    let index = name.index(name.startIndex, offsetBy: split)
    return "\(name[..<index])\n\(name[index...])"
  }
}
