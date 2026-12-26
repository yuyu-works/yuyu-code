import SwiftUI

extension Animation {
  static let homeFold = Animation.spring(response: 0.29, dampingFraction: 0.96).logicallyComplete(after: 0.38)
}

/// Track only headings crossing the pinned section header. Scrolling does not invalidate Home
/// or cause a new snapshot of any computer.
@MainActor
final class HomeFoldMotion {
  struct Heading: Hashable { let key: String }

  var proxy: ScrollViewProxy?
  var visible = Set<String>()
  private var revision = 0

  func change(
    heading: String? = nil, reduceMotion: Bool, update: @escaping @MainActor () -> Void
  ) {
    revision += 1
    let current = revision
    let apply = {
      guard current == self.revision else { return }
      var transaction = Transaction(animation: reduceMotion ? nil : .homeFold)
      transaction.disablesAnimations = reduceMotion
      withTransaction(transaction, update)
    }
    guard let heading, !visible.contains(heading), let proxy else {
      apply()
      return
    }
    // The trailing control may be a screenful below its title. Locate it before changing row
    // heights, while the scroll target still has its original position.
    if reduceMotion {
      proxy.scrollTo(Heading(key: heading), anchor: .top)
      apply()
    } else {
      withAnimation(.easeOut(duration: 0.18)) {
        proxy.scrollTo(Heading(key: heading), anchor: .top)
      } completion: {
        apply()
      }
    }
  }
}

extension View {
  func homeHeading(_ key: String, motion: HomeFoldMotion) -> some View {
    self.id(HomeFoldMotion.Heading(key: key))
      .onGeometryChange(for: Bool.self) { geometry in
        geometry.frame(in: .scrollView).minY >= 49
      } action: { belowHeader in
        if belowHeader { motion.visible.insert(key) } else { motion.visible.remove(key) }
      }
      .onDisappear { motion.visible.remove(key) }
      .zIndex(1)
  }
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
