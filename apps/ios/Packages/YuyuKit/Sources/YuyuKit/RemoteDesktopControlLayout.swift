import CoreGraphics

/// Hit targets and the uncovered part of the remote desktop share the same coordinate system.
/// Keep the toolbar and mouse controls where they are when the shortcuts are hidden.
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

  public let size: CGSize
  public let safe: Insets
  public let video: CGSize
  public let form: Form
  public let toolbar: CGRect
  /// The part of the toolbar its buttons keep to, clear of a camera cutout and of the delay.
  public let toolbarContent: CGRect
  /// The screen clear of the cutouts, toolbar and any space set aside above a shortcut row.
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

  /// Bounds of the scrolling row or column, already inset from the screen edges.
  public let shortcuts: CGRect?
  public let shortcutsEnabled: Bool

  public init(
    size: CGSize, safe: Insets, video: CGSize, cutoutOnRight: Bool, showsLatency: Bool,
    showsShortcuts: Bool = false, viewport: RemoteDesktopViewport = .init(), shortcutHeight: CGFloat = 44,
    showsMouseKeys: Bool = true, panelOpen: Bool = false, eligible: Bool = true
  ) {
    shortcutsEnabled = showsShortcuts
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
      // With shortcuts enabled, keep the same four targets while the first picture
      // arrives, the host changes resolution or the latency reading disappears.
      let width: CGFloat
      if showsShortcuts {
        width = 76
      } else {
        let black = (size.width - Self.picture(of: video, in: size).width) / 2 - clear
        width = min(76, max(64, black))
      }
      toolbar = CGRect(x: size.width - clear - width, y: 0, width: width + clear, height: size.height)
      // The delay goes above the buttons, low enough to clear the screen's round corner. When the
      // toolbar hugs the round right edge, reserve the full bottom safe inset so the bottom label
      // clears the corner curve under display zoom and large text.
      let reserveLatency = showsShortcuts || showsLatency
      let preferredTop = reserveLatency ? max(8, safe.right / 2) + Self.latencyHeight + 4 : 0
      let bottom = cutoutOnRight ? (reserveLatency ? safe.bottom / 2 : 0) : safe.bottom
      let top = showsShortcuts && size.height - bottom - preferredTop < 4 * 44 ? 0 : preferredTop
      toolbarContent = CGRect(x: toolbar.minX, y: top, width: width, height: size.height - top - bottom)
    case .roomy:
      let width = min(480, size.width - safe.left - safe.right - 32)
      let centered = (size.width - width) / 2
      let left = showsShortcuts ? max(centered, safe.left + 112) : centered
      let room = showsShortcuts ? min(width, size.width - safe.right - left - 16) : width
      // Leave space for a large-text row even while Actions covers it.
      let bottom = size.height - max(safe.bottom, 8) - (showsShortcuts ? 8 : 0)
      toolbar = CGRect(x: left, y: bottom - 64, width: room, height: 64)
      toolbarContent = toolbar
    }
    let edge = size.width - safe.right
    let middle = size.width / 2
    let right = form == .sideways ? toolbar.minX : edge
    let bottom = form == .sideways ? size.height - safe.bottom : toolbar.minY
    var free = CGRect(x: safe.left, y: safe.top, width: right - safe.left, height: bottom - safe.top)
    let covers = Self.covers(of: size, around: free, shrinksVideo: form == .roomy)
    let picture = Self.picture(of: video, in: size, clearOf: covers)
    let mayShow = showsShortcuts && eligible && !panelOpen
    let hasRow = showsShortcuts && form != .sideways
    let reserveRow = hasRow && (viewport.scale == 1 ? mayShow : viewport.covers.reservesShortcutRow ?? true)
    var strip: CGRect?
    if mayShow || reserveRow {
      let height = max(44, shortcutHeight)
      switch form {
      case .upright:
        let row = CGRect(x: safe.left + 8, y: toolbar.minY - 10 - height, width: free.width - 16, height: height)
        let room = (showsLatency ? Self.touch : 0) + (showsMouseKeys ? Self.wheel.height + 12 : 0)
        if row.width >= 44, row.minY >= safe.top + room {
          strip = row
        }
      case .sideways:
        // Only use black to the left of the actual picture, even when zoomed or panned.
        let current = Self.picture(of: video, in: size, clearOf: covers, viewport: viewport)
        let left = cutoutOnRight ? min(safe.left, 8) : safe.left
        let firstButton = min(middle - 48, toolbar.minX - 88) - Self.keyArea / 2
        let space = min(current.minX, showsMouseKeys ? firstButton : toolbar.minX) - left
        let inset = max(8, safe.top, safe.bottom)
        if space >= 66, size.height - 2 * inset >= 48 {
          strip = CGRect(
            x: left + min(5, (space - 58) / 2), y: inset, width: 58, height: size.height - 2 * inset)
        }
      case .roomy:
        // Even a narrow tablet window gets room to scroll beside the four toolbar buttons.
        let row = CGRect(
          x: safe.left + 8, y: toolbar.midY - height / 2, width: toolbar.minX - safe.left - 16, height: height)
        if row.minY > safe.top { strip = row }
      }
    }
    self.toolbar = toolbar
    self.toolbarContent = toolbarContent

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
      var pairY = stacked ? max(toolbar.minY - 60, row + Self.key / 2 + Self.keyArea) : toolbar.minY - 60
      var pairX = middle
      var middleY = row + Self.key / 2
      if form == .upright, let strip {
        pairY -= strip.height + 8
        // Keep each of the other controls still unless its own hit area would meet the strip.
        let limit = strip.minY - 2
        row = min(row, limit - Self.wheel.height)
        middleY = min(middleY, limit - Self.keyArea / 2)
        let reach = 48 + Self.keyArea / 2
        if pairY - Self.keyArea / 2 < row + Self.wheel.height {
          pairX = min(pairX, edge - 32 - Self.wheelArea / 2 - reach)
        }
        if pairY - middleY < Self.keyArea {
          // Shift the pair left on narrow phones. In a still narrower window, stack the rows.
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

    if reserveRow, let strip {
      var end = min(strip.minY - 6, toolbar.minY)
      if showsMouseKeys {
        let top = min(leftKey.y, middleKey.y) - Self.keyArea / 2
        end = min(end, top - 6, wheelStrip.minY - 6)
      }
      free.size.height = max(0, end - free.minY)
    }
    self.free = free
    var fitted = Self.covers(of: size, around: free, shrinksVideo: form == .roomy || (reserveRow && strip != nil))
    if hasRow { fitted.reservesShortcutRow = reserveRow }
    self.covers = fitted

    if !mayShow {
      strip = nil
    } else if let row = strip, form != .sideways, viewport.scale > 1 {
      // A pinch can start while typing, with no space set aside for the row.
      let current = Self.picture(of: video, in: size, clearOf: fitted, viewport: viewport)
      if current.height > free.height || current.maxY > row.minY { strip = nil }
    }
    self.shortcuts = strip

    // The delay goes into the black at the top left. A wide tablet has black beside the toolbar. A phone
    // held sideways has none that is wide enough for most computers, so there it is in the toolbar.
    if form == .sideways {
      latency = CGRect(x: toolbar.minX, y: 0, width: toolbarContent.width, height: toolbarContent.minY)
    } else {
      let isBeside = strip == nil && form == .roomy && toolbar.minX - safe.left >= Self.latencyWidth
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

  /// How far the picture moves up while the keyboard and its keys start at `top`: all of it while it
  /// fits above them, else just enough to keep the pointer in sight.
  public static func lift(above top: CGFloat, below safeTop: CGFloat, pointer: CGFloat, picture: CGRect) -> CGFloat {
    let whole = max(0, picture.maxY + 8 - top)
    let room = max(0, picture.minY - safeTop - 4)
    let near = min(56, max(16, (top - safeTop) / 3))
    return min(whole, max(room, pointer + near - top))
  }

  /// Without shortcuts, keep the original hit area around the text, minus the computer's picture.
  public func pictureUnderLatency(in viewport: RemoteDesktopViewport, typing: Bool) -> CGRect? {
    var picture = self.picture(in: viewport)
    if form == .sideways {
      guard typing else { return nil }
      picture = picture.union(CGRect(x: picture.minX, y: 0, width: picture.width, height: 0))
    }
    return picture.offsetBy(dx: -latency.minX, dy: -latency.minY)
  }

  /// Space for the complete latency button, including padding. Keep the toolbar's cells
  /// reserved even when a panel hides the other controls. The canvas uses the same lift.
  public func latencyRoom(
    in viewport: RemoteDesktopViewport, mouseVisible: Bool, keyboardTop: CGFloat? = nil, cursorY: Double = 0.5
  ) -> CGRect? {
    guard shortcutsEnabled else { return latency }
    var picture = self.picture(in: viewport)
    if let keyboardTop {
      let y = cursorY.isFinite ? min(1, max(0, cursorY)) : 0.5
      let lift = Self.lift(
        above: keyboardTop, below: free.minY, pointer: picture.minY + CGFloat(y) * picture.height, picture: picture)
      picture = picture.offsetBy(dx: 0, dy: -lift)
    }
    var room = latency
    if form != .sideways { room.size.width = size.width - safe.right - room.minX }
    var obstacles = [picture, toolbarContent]
    if let shortcuts { obstacles.append(shortcuts) }
    if mouseVisible {
      obstacles.append(wheelHit)
      obstacles += [leftKey, rightKey, middleKey].map { Self.area(around: $0) }
    }
    for obstacle in obstacles {
      let overlap = room.intersection(obstacle)
      guard overlap.width > 0, overlap.height > 0 else { continue }
      if form == .sideways { return nil }
      room.size.width = obstacle.minX - room.minX - 1
      if room.size.width < 44 { return nil }
    }
    guard room.width >= 44, room.height >= 44, room.maxY <= (keyboardTop ?? size.height) else { return nil }
    return room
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
