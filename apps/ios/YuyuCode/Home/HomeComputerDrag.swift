import SwiftUI
import UIKit

/// Lets a computer's heading be held and moved among the other computers' headings. A `List` takes
/// no `onDrag` on a section's header, so the drag and the drop are put on the header's own view,
/// where the system tells a hold for the heading's menu from a drag.
struct HomeComputerDrag: UIViewRepresentable {
  let hostId: String
  let enabled: Bool
  /// Whether a heading is in the air.
  @Binding var moving: Bool
  /// Gets the moved computer's id each time it passes this one.
  let onReorder: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Anchor {
    let view = Anchor()
    view.isUserInteractionEnabled = false
    view.headingInteractions = [context.coordinator.drag, context.coordinator.drop]
    return view
  }

  func updateUIView(_ view: Anchor, context: Context) {
    context.coordinator.parent = self
    context.coordinator.drag.isEnabled = enabled
  }

  static func dismantleUIView(_ view: Anchor, coordinator: Coordinator) { view.detach() }

  /// Keeps the interactions on the list's header this stands in, which the list may use again for
  /// another section.
  final class Anchor: UIView {
    var headingInteractions: [any UIInteraction] = []
    private weak var header: UIView?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return detach() }
      var next = superview
      while let view = next, !(view is UICollectionReusableView) { next = view.superview }
      guard next !== header else { return }
      detach()
      header = next
      headingInteractions.forEach { next?.addInteraction($0) }
    }

    func detach() {
      headingInteractions.forEach { header?.removeInteraction($0) }
      header = nil
    }
  }

  final class Coordinator: NSObject, UIDragInteractionDelegate, UIDropInteractionDelegate {
    /// What a heading's drag carries, so nothing else dropped here counts.
    private struct Computer { let id: String }

    var parent: HomeComputerDrag
    private(set) lazy var drag = UIDragInteraction(delegate: self)
    private(set) lazy var drop = UIDropInteraction(delegate: self)

    init(_ parent: HomeComputerDrag) { self.parent = parent }

    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: any UIDragSession) -> [UIDragItem]
    {
      let item = UIDragItem(itemProvider: NSItemProvider())
      item.localObject = Computer(id: parent.hostId)
      return [item]
    }

    func dragInteraction(_ interaction: UIDragInteraction, sessionWillBegin session: any UIDragSession) {
      // The list takes a heading down with its drag still on when it scrolls away or its computer
      // goes. The interaction holds its delegate weakly, so the session keeps this for `didEndWith`.
      session.localContext = self
      withAnimation(.snappy(duration: 0.22)) { parent.moving = true }
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, session: any UIDragSession, didEndWith operation: UIDropOperation
    ) {
      withAnimation(.snappy(duration: 0.22)) { parent.moving = false }
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: any UIDragSession
    ) -> Bool { true }

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
      computer(session) != nil
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
      guard let id = computer(session), id != parent.hostId else { return }
      parent.onReorder(id)
    }

    func dropInteraction(
      _ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession
    ) -> UIDropProposal { UIDropProposal(operation: .move) }

    private func computer(_ session: any UIDropSession) -> String? {
      (session.localDragSession?.items.first?.localObject as? Computer)?.id
    }
  }
}
