import SwiftUI
import UIKit

extension Animation {
  static let homeFold = Animation.spring(response: 0.29, dampingFraction: 0.96).logicallyComplete(after: 0.38)
}

/// The tail is on screen when tapped, even if List has recycled the heading above it.
/// Each preview item occupies one list cell, including a whole family or a pile of Bot work.
@MainActor
final class HomeFoldMotion {
  weak var anchor: UIView?

  func revealHeading(rows: Int, reduceMotion: Bool) {
    var ancestor = anchor?.superview
    while let view = ancestor, !(view is UICollectionViewCell) { ancestor = view.superview }
    guard let cell = ancestor as? UICollectionViewCell else { return }
    while let view = ancestor, !(view is UICollectionView) { ancestor = view.superview }
    guard let list = ancestor as? UICollectionView, list.window != nil,
      let tail = list.indexPath(for: cell), tail.item > rows
    else { return }

    let title = IndexPath(item: tail.item - rows - 1, section: tail.section)
    guard let frame = list.layoutAttributesForItem(at: title)?.frame else { return }
    let header = list.collectionViewLayout.layoutAttributesForElements(in: list.bounds)?.first {
      $0.representedElementCategory == .supplementaryView && $0.indexPath.section == tail.section
        && $0.frame.minY < cell.frame.minY
    }
    let inset = list.adjustedContentInset.top
    let target = max(-inset, frame.minY - inset - (header?.frame.height ?? 0))
    guard target < list.contentOffset.y - 0.5 else { return }

    // Set the final scroll position before List removes any rows. Use the same spring as
    // the fold so the rows below the tail travel just the net distance in one movement.
    let position = CGPoint(x: list.contentOffset.x, y: target)
    if reduceMotion {
      list.setContentOffset(position, animated: false)
    } else {
      let pinned = header.flatMap { attributes in
        attributes.representedElementKind.flatMap {
          list.supplementaryView(forElementKind: $0, at: attributes.indexPath)
        }
      }
      UIView.animate(.homeFold) {
        list.contentOffset = position
        // The pinned title lives in content space: move it on this spring, not on List's later one.
        pinned?.frame.origin.y = position.y + inset
      }
    }
  }
}

struct HomeTailAnchor: UIViewRepresentable {
  let motion: HomeFoldMotion

  func makeUIView(context: Context) -> UIView {
    let view = UIView()
    view.isUserInteractionEnabled = false
    return view
  }

  func updateUIView(_ view: UIView, context: Context) { motion.anchor = view }
}

/// The stack follows the rows below it, sliding into its own bounds from the title side. A
/// clipped translation keeps its size constant, even for multi-line accessibility labels.
struct HomeTailTransition: Transition {
  func body(content: Content, phase: TransitionPhase) -> some View {
    content.modifier(Slide(progress: phase.isIdentity ? 0 : 1)).clipped()
  }

  private struct Slide: GeometryEffect {
    var progress: CGFloat
    var animatableData: CGFloat {
      get { progress }
      set { progress = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
      ProjectionTransform(CGAffineTransform(translationX: 0, y: -size.height * min(1, max(0, progress))))
    }
  }
}
