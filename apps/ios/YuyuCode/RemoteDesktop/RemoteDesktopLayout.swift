import CoreGraphics
import YuyuKit

/// Where Remote Desktop puts its controls. They take the black around the picture first and float
/// over the picture only where the black is too small. The picture stays where it is whatever is
/// shown: in the middle of the screen, or as near to it as the toolbar's place allows. A tablet's
/// also gets smaller until the toolbar covers none of it, such as a Dock. Everything is
/// placed from the screen's own measures, so the areas a finger can hit never overlap and never get
/// smaller than `Self.touch`.
struct RemoteDesktopLayout: Equatable {
  enum Form {
    /// A phone held upright: the toolbar along the bottom, the panel above it.
    case upright
    /// A phone held sideways: the toolbar down the right side, the panel to its left.
    case sideways
    /// A tablet: the toolbar in the middle of the bottom, the panel at the right.
    case roomy
  }

  struct Insets: Equatable {
    var top: CGFloat = 0
    var left: CGFloat = 0
    var bottom: CGFloat = 0
    var right: CGFloat = 0
  }

  /// The smallest side of anything a finger taps.
  static let touch: CGFloat = 48
  /// A mouse button's circle, and the square around it that takes the finger.
  static let key: CGFloat = 52
  static let keyArea: CGFloat = 64
  /// The scroll wheel's strip and slider, and how wide the finger may miss it.
  static let wheel = CGSize(width: 28, height: 112)
  static let wheelSlider = CGSize(width: 24, height: 32)
  static let wheelArea: CGFloat = 48
  /// The most room the delay takes, with its longest words as large as they get.
  static let latencyWidth: CGFloat = 212
  /// How much of it is around the words, for a finger.
  static let latencyMargin = CGSize(width: 8, height: 13)
  /// How high its two lines may get in the toolbar of a phone held sideways.
  static let latencyHeight: CGFloat = 40

  let size: CGSize
  let safe: Insets
  let video: CGSize
  let form: Form
  let toolbar: CGRect
  /// The part of the toolbar its buttons keep to, clear of a camera cutout and of the delay.
  let toolbarContent: CGRect
  /// The screen without its cutouts and the toolbar.
  let free: CGRect
  let leftKey: CGPoint
  let rightKey: CGPoint
  let middleKey: CGPoint
  let wheelStrip: CGRect
  /// The delay's own place: the top of the toolbar on a phone held sideways, or a corner of the
  /// screen, where it is only as wide as its words.
  let latency: CGRect
  /// The most room the panel may take; upright it is only as tall as what it holds.
  let panel: CGRect

  /// - Parameters:
  ///   - size: The whole screen, cutouts and all.
  ///   - cutoutOnRight: Whether a camera cutout is on the right of a phone held sideways. iOS keeps
  ///     both sides clear of one that is only on the left.
  ///   - showsLatency: Whether the delay has its place, even while there is none to show.
  init(size: CGSize, safe: Insets, video: CGSize, cutoutOnRight: Bool, showsLatency: Bool) {
    self.size = size
    self.safe = safe
    self.video = video
    let form: Form = min(size.width, size.height) >= 600 ? .roomy : size.width > size.height ? .sideways : .upright
    self.form = form

    let toolbar: CGRect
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
    let right = form == .sideways ? toolbar.minX : size.width - safe.right
    let bottom = form == .sideways ? size.height - safe.bottom : toolbar.minY
    let free = CGRect(x: safe.left, y: safe.top, width: right - safe.left, height: bottom - safe.top)
    self.free = free
    let picture = Self.picture(
      of: video, in: size, clearOf: Self.covers(of: size, around: free, shrinksVideo: form == .roomy))

    let middle = size.width / 2
    let edge = size.width - safe.right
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
      let middleY = row + Self.key / 2
      let pairY = stacked ? max(toolbar.minY - 60, middleY + Self.keyArea) : toolbar.minY - 60
      leftKey = CGPoint(x: middle - 48, y: pairY)
      rightKey = CGPoint(x: middle + 48, y: pairY)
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
  static func area(around center: CGPoint) -> CGRect {
    CGRect(x: center.x - keyArea / 2, y: center.y - keyArea / 2, width: keyArea, height: keyArea)
  }

  /// What the picture keeps clear of.
  var covers: RemoteDesktopViewport.Covers { Self.covers(of: size, around: free, shrinksVideo: form == .roomy) }

  /// Where the picture is as it is zoomed.
  func picture(in viewport: RemoteDesktopViewport) -> CGRect {
    Self.picture(of: video, in: size, clearOf: covers, viewport: viewport)
  }

  /// The toolbar covers some of the picture as it is zoomed, so it needs a ground of its own. A hair
  /// under it does not matter: rounding alone can leave one.
  func toolbarCoversPicture(in viewport: RemoteDesktopViewport) -> Bool {
    let covered = toolbar.intersection(picture(in: viewport))
    return covered.width > 1 && covered.height > 1
  }

  /// The most the delay's words and their ground take of its place in the toolbar.
  var latencyWords: CGRect {
    CGRect(
      x: latency.minX + 2, y: latency.maxY - 4 - Self.latencyHeight, width: latency.width - 4,
      height: Self.latencyHeight)
  }

  /// The wheel's strip as wide as a finger needs.
  var wheelHit: CGRect { wheelStrip.insetBy(dx: -(Self.wheelArea - Self.wheel.width) / 2, dy: 0) }

  /// How far the picture moves up while the keyboard and its keys start at `top`: all of it while it
  /// fits above them, else just enough to keep the pointer in sight.
  static func lift(above top: CGFloat, below safeTop: CGFloat, pointer: CGFloat, picture: CGRect) -> CGFloat {
    let whole = max(0, picture.maxY + 8 - top)
    let room = max(0, picture.minY - safeTop - 4)
    let near = min(56, max(16, (top - safeTop) / 3))
    return min(whole, max(room, pointer + near - top))
  }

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
