import CoreGraphics
import YuyuKit

/// The outline of the pointer the phone draws over the picture, in a 32-point square.
struct RemoteDesktopPointer {
  static let side: CGFloat = 32

  let path: CGPath
  /// Where in the square the pointer points.
  let hotspot: CGPoint
  /// A solid shape is dark with a light edge. A bare line is dark over a wider light one, so it shows
  /// on a white page and on a dark one.
  let solid: Bool

  init(_ shape: RemoteDesktopCursorState.Shape) {
    let center = CGPoint(x: Self.side / 2, y: Self.side / 2)
    switch shape {
    case .arrow:
      path = Self.lines([
        [(6, 5), (6, 24), (11.2, 19.4), (14.5, 26), (17.4, 24.6), (14.2, 18.2), (20.4, 18.2), (6, 5)]
      ])
      hotspot = CGPoint(x: 6, y: 5)
      solid = true

    case .pointingHand:
      path = Self.hand
      hotspot = CGPoint(x: 13, y: 4)
      solid = true

    case .ibeam:
      path = Self.lines([
        [(12, 6), (14.6, 6), (16, 7.4), (17.4, 6), (20, 6)], [(16, 7.4), (16, 24.6)],
        [(12, 26), (14.6, 26), (16, 24.6), (17.4, 26), (20, 26)],
      ])
      hotspot = center
      solid = false

    case .crosshair:
      path = Self.lines([[(16, 6), (16, 26)], [(6, 16), (26, 16)]])
      hotspot = center
      solid = false

    case .resizeHorizontal:
      path = Self.lines([[(6, 16), (26, 16)], [(10, 12), (6, 16), (10, 20)], [(22, 12), (26, 16), (22, 20)]])
      hotspot = center
      solid = false

    case .resizeVertical:
      path = Self.lines([[(16, 6), (16, 26)], [(12, 10), (16, 6), (20, 10)], [(12, 22), (16, 26), (20, 22)]])
      hotspot = center
      solid = false
    }
  }

  private static func lines(_ runs: [[(CGFloat, CGFloat)]]) -> CGPath {
    let path = CGMutablePath()
    for run in runs {
      path.addLines(between: run.map { CGPoint(x: $0.0, y: $0.1) })
      if let first = run.first, let last = run.last, run.count > 2, first == last { path.closeSubpath() }
    }
    return path
  }

  /// One raised finger over a closed fist, its thumb out to the left.
  private static let hand: CGPath = {
    func bar(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ radius: CGFloat) -> CGPath {
      CGPath(
        roundedRect: CGRect(x: x, y: y, width: width, height: height), cornerWidth: radius, cornerHeight: radius,
        transform: nil)
    }
    var tilt = CGAffineTransform(translationX: 9.6, y: 19.4).rotated(by: -.pi / 4.4)
    let thumb = CGPath(
      roundedRect: CGRect(x: -2.2, y: -5.4, width: 4.4, height: 11), cornerWidth: 2.2, cornerHeight: 2.2,
      transform: &tilt)
    return bar(10.8, 4, 4.4, 16, 2.2)
      .union(bar(14.8, 11, 4.4, 9, 2.2))
      .union(bar(18.8, 12, 4.2, 9, 2.1))
      .union(bar(22.6, 13.6, 3.8, 9, 1.9))
      .union(bar(10.8, 15.6, 15.6, 11.8, 4.6))
      .union(thumb)
  }()
}
