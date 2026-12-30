import SwiftUI

nonisolated struct QuotaSpan: LayoutValueKey {
  static let defaultValue = false
}

/// Preserve the selected account order. A full-width card always starts a fresh row.
struct QuotaGrid: Layout {
  let single: Bool

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 360
    let frames = rows(width: width, subviews: subviews)
    return CGSize(width: width, height: frames.last?.maxY ?? 0)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let frames = rows(width: bounds.width, subviews: subviews)
    for (view, frame) in zip(subviews, frames) {
      view.place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }

  private func rows(width: CGFloat, subviews: Subviews) -> [CGRect] {
    let gap: CGFloat = 10
    let count = single || width < 298 ? 1 : max(2, Int((min(width, 900) + gap) / 190))
    let narrow = max(0, (width + gap) / CGFloat(count) - gap)
    var frames: [CGRect] = []
    var index = subviews.startIndex
    var y: CGFloat = 0
    while index < subviews.endIndex {
      let wide = subviews[index][QuotaSpan.self]
      let column = wide ? width : narrow
      let first = index
      var height: CGFloat = 0
      repeat {
        height = max(height, subviews[index].sizeThatFits(.init(width: column, height: nil)).height)
        index += 1
      } while !wide && index < subviews.endIndex && index - first < count && !subviews[index][QuotaSpan.self]
      for x in 0..<(index - first) {
        frames.append(CGRect(x: CGFloat(x) * (column + gap), y: y, width: column, height: height))
      }
      y += height + gap
    }
    return frames
  }
}
