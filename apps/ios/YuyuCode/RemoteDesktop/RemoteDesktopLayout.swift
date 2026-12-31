import CoreGraphics
import YuyuKit

typealias RemoteDesktopLayout = RemoteDesktopControlLayout

extension RemoteDesktopControlLayout {
  static let wheelSlider = CGSize(width: 24, height: 32)
  static let latencyMargin = CGSize(width: 8, height: 13)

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

  /// How far the picture moves up while the keyboard and its keys start at `top`: all of it while it
  /// fits above them, else just enough to keep the pointer in sight.
  static func lift(above top: CGFloat, below safeTop: CGFloat, pointer: CGFloat, picture: CGRect) -> CGFloat {
    let whole = max(0, picture.maxY + 8 - top)
    let room = max(0, picture.minY - safeTop - 4)
    let near = min(56, max(16, (top - safeTop) / 3))
    return min(whole, max(room, pointer + near - top))
  }
}
