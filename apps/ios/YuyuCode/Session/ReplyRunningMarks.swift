import UIKit
import YuyuKit

/// Kept only by replies with running references. The views are siblings of the selection
/// overlay, so hiding the paragraph layers for a touch leaves their animations alone.
final class ReplyRunningMarks: NSObject {
  private var offsets: [Int]
  private var views: [LoopDots.DotsView] = []

  private init(offsets: [Int]) {
    self.offsets = offsets
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(motionChanged(_:)), name: UIAccessibility.reduceMotionStatusDidChangeNotification,
      object: nil)
  }

  static func updating(_ current: ReplyRunningMarks?, for text: NSAttributedString) -> ReplyRunningMarks? {
    let offsets = ThreadRefs.runningOffsets(in: text)
    guard !offsets.isEmpty else {
      current?.trim(to: 0)
      return nil
    }
    guard let current else { return ReplyRunningMarks(offsets: offsets) }
    current.offsets = offsets
    current.trim(to: offsets.count)
    return current
  }

  private func trim(to count: Int) {
    while views.count > count { views.removeLast().removeFromSuperview() }
  }

  private var loop: LoopDots { DotMatrix().loop(reduceMotion: UIAccessibility.isReduceMotionEnabled) }

  @objc private func motionChanged(_ notification: Notification) {
    let loop = self.loop
    for view in views { view.show(loop) }
  }

  func place(in parent: UIView, content: NSTextContentStorage, layout: NSTextLayoutManager) {
    let start = content.documentRange.location
    var used = 0
    for offset in offsets {
      guard let location = content.location(start, offsetBy: offset),
        let fragment = layout.textLayoutFragment(for: location)
      else { continue }
      let origin = fragment.layoutFragmentFrame.origin
      let frame = fragment.frameForTextAttachment(at: location).offsetBy(dx: origin.x, dy: origin.y)
      guard GeometrySafety.isValidRect(frame), !frame.isEmpty else { continue }
      if used == views.count {
        let view = LoopDots.DotsView()
        view.show(loop)
        parent.addSubview(view)
        views.append(view)
      }
      views[used].frame = frame
      used += 1
    }
    trim(to: used)
  }
}
