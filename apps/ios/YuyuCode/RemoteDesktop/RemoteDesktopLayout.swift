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

}
