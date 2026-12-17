import YuyuKit
import SwiftUI

struct FoxMark: View {
  @ScaledMetric private var size: CGFloat

  init(size: CGFloat = 34, relativeTo style: Font.TextStyle = .largeTitle) {
    _size = ScaledMetric(wrappedValue: size, relativeTo: style)
  }

  var body: some View {
    ZStack {
      ForEach(Array(YuyuFish.parts.enumerated()), id: \.offset) { _, part in
        VectorShape(path: part.path, viewBox: YuyuFish.viewBox).fill(Color(hex: part.color))
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
