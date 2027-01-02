import SwiftUI
import UIKit
import YuyuKit

/// Shared payload carried by an in-app drag session so drops only land among matching peers and
/// rapid boundary crossings do not ping-pong during the reorder spring animation.
/// Snapshot of the dragged row's enclosing section slots for layout-based scroll compensation.
struct DragAnchorSnapshot {
  let slots: [HomeSectionSlot]
  let version: Int
  let isCollapsed: Bool
}

@MainActor
private final class DragReorderPayload {
  let scope: String
  let id: String
  private var lastTarget: String?
  private var lastSwap: ContinuousClock.Instant?
  private var travelOrigin: CGPoint?
  private var minimumTravel: Double = 0
  var isEnded = false
  weak var anchorList: UICollectionView?
  var anchorSection: Int?

  var hasTravelGate: Bool { travelOrigin != nil && minimumTravel > 0 }

  init(scope: String, id: String) {
    self.scope = scope
    self.id = id
  }

  func gateSwapUntilTravel(from origin: CGPoint, distance: Double = 20) {
    travelOrigin = origin
    minimumTravel = distance
  }

  func clearTravelGate() {
    travelOrigin = nil
    minimumTravel = 0
  }

  /// Guards against accidental swaps after collapsing a short list and rapid ping-ponging across
  /// the same pair during the reorder spring animation.
  func shouldSwap(with target: String, at location: CGPoint? = nil) -> Bool {
    guard target != id else { return false }
    if let origin = travelOrigin, minimumTravel > 0 {
      guard let location,
        HomeDragCompensation.clearedTravel(
          dx: Double(location.x - origin.x), dy: Double(location.y - origin.y), minimumDistance: minimumTravel)
      else { return false }
      clearTravelGate()
    }
    let now = ContinuousClock.now
    if lastTarget == target, let lastSwap, now - lastSwap < .milliseconds(180) {
      return false
    }
    lastTarget = target
    lastSwap = now
    return true
  }
}

/// List-wide fallback drop interaction installed once per `UICollectionView` so releasing a finger
/// over inter-card gaps, footers, headers, or blank list space still commits `.move` instead of
/// reporting `.cancel`. Only accepts in-app `DragReorderPayload` sessions and never alters order.
@MainActor
private final class ListDropCatcher: NSObject, UIDropInteractionDelegate {
  private static let installed = NSMapTable<UICollectionView, ListDropCatcher>.weakToStrongObjects()
  private lazy var interaction = UIDropInteraction(delegate: self)

  static func ensureInstalled(on list: UICollectionView) {
    guard installed.object(forKey: list) == nil else { return }
    let catcher = ListDropCatcher()
    list.addInteraction(catcher.interaction)
    installed.setObject(catcher, forKey: list)
  }

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
    session.localDragSession?.items.first?.localObject is DragReorderPayload
  }

  func dropInteraction(
    _ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession
  ) -> UIDropProposal {
    UIDropProposal(operation: .move)
  }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: any UIDropSession) {}
}

/// Attaches UIKit drag-and-drop (and an optional native context menu) to the enclosing `List` or
/// `Form` `UICollectionReusableView` (cell or section header).
///
/// SwiftUI's `.onDrag`/`.onDrop` inside `List` fails to deliver drops reliably on iOS and leaves
/// drag state stuck when a long press opens a context menu or cancels; `List` section headers also
/// ignore SwiftUI `.contextMenu`. Putting the UIKit interactions on the reusable view lets UIKit
/// coordinate taps, context menus, swipes, and live drag reordering cleanly, and guarantees
/// `didEndWith` clears state even if the cell scrolls away or is recycled mid-drag.
struct ListDragReorder: UIViewRepresentable {
  let scope: String
  let id: String
  let enabled: Bool
  var onDragging: (Bool) -> Void = { _ in }
  var onStart: (() -> Void)? = nil
  var onEnd: ((_ isForegroundActive: Bool) -> Void)? = nil
  var stabilizesAnchorOnStart: Bool = false
  var anchorLookup: (@MainActor () -> DragAnchorSnapshot?)? = nil
  var isDraggingNow: (@MainActor () -> Bool)? = nil
  var previewCornerRadius: CGFloat? = nil
  var previewInsets: UIEdgeInsets = .zero
  var contextMenu: (() -> UIMenu?)? = nil
  let onReorder: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Anchor {
    let view = Anchor()
    view.isUserInteractionEnabled = false
    context.coordinator.syncInteractions(on: view)
    return view
  }

  func updateUIView(_ view: Anchor, context: Context) {
    context.coordinator.parent = self
    context.coordinator.drag.isEnabled = enabled
    context.coordinator.syncInteractions(on: view)
  }

  static func dismantleUIView(_ view: Anchor, coordinator: Coordinator) { view.detach() }

  final class Anchor: UIView {
    var interactionsToAttach: [any UIInteraction] = [] {
      didSet { syncHost() }
    }
    private weak var host: UIView?
    private var attached: [any UIInteraction] = []

    override func didMoveToSuperview() {
      super.didMoveToSuperview()
      attach()
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      attach()
    }

    private func attach() {
      guard window != nil else { return detach() }
      var next = superview
      while let view = next, !(view is UICollectionReusableView) { next = view.superview }
      if let reusable = next {
        var ancestor = reusable.superview
        while let view = ancestor, !(view is UICollectionView) { ancestor = view.superview }
        if let list = ancestor as? UICollectionView {
          ListDropCatcher.ensureInstalled(on: list)
        }
      }
      guard next !== host else {
        syncHost()
        return
      }
      detach()
      host = next
      syncHost()
    }

    private func syncHost() {
      guard let host else { return }
      let desired = interactionsToAttach
      if attached.count == desired.count, zip(attached, desired).allSatisfy({ $0 === $1 }) {
        return
      }
      attached.forEach { host.removeInteraction($0) }
      attached = desired
      desired.forEach { host.addInteraction($0) }
    }

    func detach() {
      attached.forEach { host?.removeInteraction($0) }
      attached = []
      host = nil
    }
  }

  final class Coordinator: NSObject, UIDragInteractionDelegate, UIDropInteractionDelegate,
    UIContextMenuInteractionDelegate
  {
    var parent: ListDragReorder
    private(set) lazy var drag = UIDragInteraction(delegate: self)
    private(set) lazy var drop = UIDropInteraction(delegate: self)
    private lazy var menu = UIContextMenuInteraction(delegate: self)

    init(_ parent: ListDragReorder) { self.parent = parent }

    func syncInteractions(on anchor: Anchor) {
      var list: [any UIInteraction] = [drag, drop]
      if parent.contextMenu != nil { list.append(menu) }
      anchor.interactionsToAttach = list
    }

    // MARK: Drag

    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: any UIDragSession) -> [UIDragItem]
    {
      guard parent.enabled else { return [] }
      let item = UIDragItem(itemProvider: NSItemProvider())
      item.localObject = DragReorderPayload(scope: parent.scope, id: parent.id)
      return [item]
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, previewForLifting item: UIDragItem, session: any UIDragSession
    ) -> UITargetedDragPreview? {
      guard let view = interaction.view, view.window != nil, let params = dragPreviewParams(for: view) else {
        return nil
      }
      return UITargetedDragPreview(view: view, parameters: params)
    }

    func dragInteraction(_ interaction: UIDragInteraction, sessionWillBegin session: any UIDragSession) {
      // Retain self on the session so `didEndWith` always runs even if the cell is recycled or
      // scrolled off-screen mid-drag.
      session.localContext = self
      guard parent.stabilizesAnchorOnStart,
        let lookup = parent.anchorLookup,
        let cell = interaction.view as? UICollectionViewCell,
        let list = enclosingCollectionView(of: cell),
        let beforeIndexPath = list.indexPath(for: cell)
      else {
        parent.onStart?()
        parent.onDragging(true)
        return
      }
      let beforeMinY =
        list.layoutAttributesForItem(at: beforeIndexPath).map { Double($0.frame.minY) }
        ?? Double(cell.convert(cell.bounds, to: list).minY)
      let beforeRelativeY = beforeMinY - Double(list.contentOffset.y)
      let section = beforeIndexPath.section
      let beforeTotalItems = list.numberOfItems(inSection: section)
      let beforeVersion = lookup()?.version ?? 0
      let payload = session.items.first?.localObject as? DragReorderPayload
      payload?.anchorList = list
      payload?.anchorSection = section
      let startLocation = session.location(in: list.window ?? list)
      let id = parent.id
      // Hold off swaps while sibling groups collapse so a layout shift cannot cause an accidental move.
      payload?.gateSwapUntilTravel(from: startLocation, distance: 20)
      UIView.performWithoutAnimation {
        parent.onStart?()
        parent.onDragging(true)
      }
      Task { @MainActor [weak list] in
        guard let list,
          let snap = await Self.waitForLayoutSync(
            list: list,
            section: section,
            beforeTotalItems: beforeTotalItems,
            afterVersion: beforeVersion,
            expectCollapsed: true,
            lookup: lookup,
            shouldAbort: { payload?.isEnded == true }
          )
        else { return }
        let outcome = Self.compensateScroll(
          list: list, section: section, slots: snap.slots, targetId: id, beforeRelativeY: beforeRelativeY)
        if !outcome.keepTravelGate {
          payload?.clearTravelGate()
        }
      }
    }

    @MainActor
    private static func waitForLayoutSync(
      list: UICollectionView,
      section: Int,
      beforeTotalItems: Int,
      afterVersion beforeVersion: Int,
      expectCollapsed: Bool,
      lookup: @MainActor () -> DragAnchorSnapshot?,
      shouldAbort: @MainActor () -> Bool
    ) async -> DragAnchorSnapshot? {
      for attempt in 0..<8 {
        if attempt == 0 {
          await Task.yield()
        } else {
          try? await Task.sleep(for: .milliseconds(16))
        }
        if shouldAbort() || list.window == nil { return nil }
        guard let snap = lookup(),
          snap.version > beforeVersion,
          snap.isCollapsed == expectCollapsed,
          section >= 0, section < list.numberOfSections
        else { continue }
        let expectedTotal = HomeDragAnchor.totalItems(in: snap.slots)
        if list.numberOfItems(inSection: section) == expectedTotal {
          return snap
        }
      }
      guard !shouldAbort(), list.window != nil,
        let snap = lookup(),
        snap.version > beforeVersion,
        snap.isCollapsed == expectCollapsed,
        section >= 0, section < list.numberOfSections
      else { return nil }
      let expectedTotal = HomeDragAnchor.totalItems(in: snap.slots)
      let actualTotal = list.numberOfItems(inSection: section)
      guard actualTotal == expectedTotal || (expectedTotal != beforeTotalItems && actualTotal != beforeTotalItems)
      else { return nil }
      return snap
    }

    @discardableResult
    private static func compensateScroll(
      list: UICollectionView,
      section: Int,
      slots: [HomeSectionSlot],
      targetId: String,
      beforeRelativeY: Double
    ) -> HomeDragIterativeOutcome {
      guard let item = HomeDragAnchor.itemIndex(in: slots, targetId: targetId) else {
        return HomeDragIterativeOutcome(passes: 0, finalOffsetY: nil, keepTravelGate: true)
      }
      UIView.performWithoutAnimation {
        list.layoutIfNeeded()
      }
      return HomeDragCompensation.stabilize(
        beforeRelativeY: beforeRelativeY,
        maxPasses: 5,
        tolerance: 1,
        measure: {
          guard item >= 0, section >= 0, section < list.numberOfSections,
            item < list.numberOfItems(inSection: section),
            let attrs = list.layoutAttributesForItem(at: IndexPath(item: item, section: section))
          else { return nil }
          let minOffsetY = Double(-list.adjustedContentInset.top)
          let maxOffsetY = Double(list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height)
          return HomeDragScrollMeasurement(
            itemMinY: Double(attrs.frame.minY),
            currentOffsetY: Double(list.contentOffset.y),
            minOffsetY: minOffsetY,
            maxOffsetY: maxOffsetY
          )
        },
        applyOffset: { targetOffsetY in
          UIView.performWithoutAnimation {
            list.setContentOffset(CGPoint(x: list.contentOffset.x, y: targetOffsetY), animated: false)
            list.layoutIfNeeded()
          }
        }
      )
    }

    private func enclosingCollectionView(of view: UIView) -> UICollectionView? {
      var ancestor = view.superview
      while let current = ancestor, !(current is UICollectionView) { ancestor = current.superview }
      return ancestor as? UICollectionView
    }

    private func isAppForegroundActive(view: UIView?, fallbackList: UICollectionView?) -> Bool {
      if let scene = view?.window?.windowScene ?? fallbackList?.window?.windowScene {
        return scene.activationState == .foregroundActive
      }
      return UIApplication.shared.applicationState == .active
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, session: any UIDragSession, didEndWith operation: UIDropOperation
    ) {
      let payload = session.items.first?.localObject as? DragReorderPayload
      payload?.isEnded = true
      let isForegroundActive = isAppForegroundActive(view: interaction.view, fallbackList: payload?.anchorList)

      var dropAnchorBefore:
        (list: UICollectionView, section: Int, beforeTotalItems: Int, beforeRelativeY: Double, beforeVersion: Int)?
      if isForegroundActive,
        parent.stabilizesAnchorOnStart,
        let lookup = parent.anchorLookup,
        let list = payload?.anchorList,
        list.window != nil,
        let section = payload?.anchorSection,
        let beforeSnap = lookup(),
        beforeSnap.isCollapsed,
        let beforeItem = HomeDragAnchor.itemIndex(in: beforeSnap.slots, targetId: parent.id),
        section >= 0, section < list.numberOfSections,
        beforeItem < list.numberOfItems(inSection: section),
        let attrs = list.layoutAttributesForItem(at: IndexPath(item: beforeItem, section: section))
      {
        dropAnchorBefore = (
          list: list,
          section: section,
          beforeTotalItems: list.numberOfItems(inSection: section),
          beforeRelativeY: Double(attrs.frame.minY - list.contentOffset.y),
          beforeVersion: beforeSnap.version
        )
      }

      if dropAnchorBefore != nil {
        UIView.performWithoutAnimation {
          parent.onEnd?(isForegroundActive)
          parent.onDragging(false)
        }
      } else {
        parent.onEnd?(isForegroundActive)
        parent.onDragging(false)
      }

      if let dropAnchorBefore, let lookup = parent.anchorLookup {
        let id = parent.id
        let isDraggingNow = parent.isDraggingNow
        let section = dropAnchorBefore.section
        let beforeTotalItems = dropAnchorBefore.beforeTotalItems
        let beforeRelativeY = dropAnchorBefore.beforeRelativeY
        let beforeVersion = dropAnchorBefore.beforeVersion
        Task { @MainActor [weak list = dropAnchorBefore.list] in
          guard let list,
            let snap = await Self.waitForLayoutSync(
              list: list,
              section: section,
              beforeTotalItems: beforeTotalItems,
              afterVersion: beforeVersion,
              expectCollapsed: false,
              lookup: lookup,
              shouldAbort: { isDraggingNow?() == true }
            )
          else { return }
          Self.compensateScroll(
            list: list, section: section, slots: snap.slots, targetId: id, beforeRelativeY: beforeRelativeY)
        }
      }
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: any UIDragSession
    ) -> Bool { true }

    // MARK: Drop

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
      guard parent.enabled, let payload = payload(session) else { return false }
      return payload.scope == parent.scope
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
      guard parent.enabled, let payload = payload(session), payload.scope == parent.scope else { return }
      let location = (interaction.view?.window ?? interaction.view).map { session.location(in: $0) }
      guard payload.shouldSwap(with: parent.id, at: location) else { return }
      parent.onReorder(payload.id)
    }

    func dropInteraction(
      _ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession
    ) -> UIDropProposal {
      if parent.enabled, let payload = payload(session), payload.scope == parent.scope, payload.hasTravelGate {
        let location = (interaction.view?.window ?? interaction.view).map { session.location(in: $0) }
        if payload.shouldSwap(with: parent.id, at: location) {
          parent.onReorder(payload.id)
        }
      }
      return UIDropProposal(operation: .move)
    }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: any UIDropSession) {}

    private func payload(_ session: any UIDropSession) -> DragReorderPayload? {
      session.localDragSession?.items.first?.localObject as? DragReorderPayload
    }

    // MARK: Context menu (for List section headers)

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard let build = parent.contextMenu, let built = build() else { return nil }
      return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in built }
    }

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction,
      previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration
    ) -> UITargetedPreview? {
      guard let view = interaction.view, view.window != nil, let params = menuPreviewParams(for: view) else {
        return nil
      }
      return UITargetedPreview(view: view, parameters: params)
    }

    private func previewPath(for view: UIView) -> UIBezierPath? {
      guard let radius = parent.previewCornerRadius else { return nil }
      let rect = view.bounds.inset(by: parent.previewInsets)
      guard rect.width > 1, rect.height > 1 else { return nil }
      return UIBezierPath(roundedRect: rect, cornerRadius: radius)
    }

    private func dragPreviewParams(for view: UIView) -> UIDragPreviewParameters? {
      guard let path = previewPath(for: view) else { return nil }
      let params = UIDragPreviewParameters()
      params.backgroundColor = .clear
      params.visiblePath = path
      return params
    }

    private func menuPreviewParams(for view: UIView) -> UIPreviewParameters? {
      guard let path = previewPath(for: view) else { return nil }
      let params = UIPreviewParameters()
      params.backgroundColor = .clear
      params.visiblePath = path
      return params
    }
  }
}

/// Transparent overlay for non-`List` items (`VStack` / `HStack`, such as the computer switcher
/// drawer and horizontal computer chips) that coordinates tap, native context menu, and UIKit
/// drag-to-reorder on the same view with a pixel-accurate rounded lift preview.
struct DirectDragReorder: UIViewRepresentable {
  let scope: String
  let id: String
  let enabled: Bool
  var cornerRadius: CGFloat = 14
  var onPressChange: (Bool) -> Void = { _ in }
  var onDragging: (Bool) -> Void = { _ in }
  let onTap: () -> Void
  var contextMenu: (() -> UIMenu?)? = nil
  let onReorder: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Surface {
    let view = Surface()
    view.backgroundColor = .clear
    view.isAccessibilityElement = false
    view.onPressChange = { [weak coordinator = context.coordinator] pressed in
      coordinator?.parent.onPressChange(pressed)
    }
    view.addGestureRecognizer(context.coordinator.tap)
    view.addInteraction(context.coordinator.drag)
    view.addInteraction(context.coordinator.drop)
    if contextMenu != nil { view.addInteraction(context.coordinator.menu) }
    context.coordinator.drag.isEnabled = enabled
    return view
  }

  func updateUIView(_ view: Surface, context: Context) {
    context.coordinator.parent = self
    context.coordinator.drag.isEnabled = enabled
    let hasMenu = contextMenu != nil
    let attached = view.interactions.contains { $0 === context.coordinator.menu }
    if hasMenu, !attached {
      view.addInteraction(context.coordinator.menu)
    } else if !hasMenu, attached {
      view.removeInteraction(context.coordinator.menu)
    }
  }

  final class Surface: UIView {
    var onPressChange: ((Bool) -> Void)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
      super.touchesBegan(touches, with: event)
      onPressChange?(true)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
      super.touchesEnded(touches, with: event)
      onPressChange?(false)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
      super.touchesCancelled(touches, with: event)
      onPressChange?(false)
    }
  }

  final class Coordinator: NSObject, UIDragInteractionDelegate, UIDropInteractionDelegate,
    UIContextMenuInteractionDelegate
  {
    var parent: DirectDragReorder
    private(set) lazy var drag = UIDragInteraction(delegate: self)
    private(set) lazy var drop = UIDropInteraction(delegate: self)
    private(set) lazy var menu = UIContextMenuInteraction(delegate: self)
    private(set) lazy var tap: UITapGestureRecognizer = {
      let recognizer = UITapGestureRecognizer(target: self, action: #selector(handleTap))
      recognizer.cancelsTouchesInView = false
      return recognizer
    }()

    init(_ parent: DirectDragReorder) { self.parent = parent }

    @objc private func handleTap() {
      parent.onPressChange(false)
      parent.onTap()
    }

    // MARK: Drag

    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: any UIDragSession) -> [UIDragItem]
    {
      guard parent.enabled else { return [] }
      let item = UIDragItem(itemProvider: NSItemProvider())
      item.localObject = DragReorderPayload(scope: parent.scope, id: parent.id)
      return [item]
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, previewForLifting item: UIDragItem, session: any UIDragSession
    ) -> UITargetedDragPreview? {
      guard let view = interaction.view, let snapshot = snapshot(of: view) else { return nil }
      let params = UIDragPreviewParameters()
      params.backgroundColor = .clear
      params.visiblePath = UIBezierPath(roundedRect: snapshot.bounds, cornerRadius: parent.cornerRadius)
      let target = UIDragPreviewTarget(container: view, center: CGPoint(x: view.bounds.midX, y: view.bounds.midY))
      return UITargetedDragPreview(view: snapshot, parameters: params, target: target)
    }

    func dragInteraction(_ interaction: UIDragInteraction, sessionWillBegin session: any UIDragSession) {
      session.localContext = self
      parent.onPressChange(false)
      parent.onDragging(true)
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, session: any UIDragSession, didEndWith operation: UIDropOperation
    ) {
      parent.onDragging(false)
    }

    func dragInteraction(
      _ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: any UIDragSession
    ) -> Bool { true }

    // MARK: Drop

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
      guard parent.enabled, let payload = payload(session) else { return false }
      return payload.scope == parent.scope
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
      guard parent.enabled, let payload = payload(session), payload.scope == parent.scope,
        payload.shouldSwap(with: parent.id)
      else { return }
      parent.onReorder(payload.id)
    }

    func dropInteraction(
      _ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession
    ) -> UIDropProposal { UIDropProposal(operation: .move) }

    private func payload(_ session: any UIDropSession) -> DragReorderPayload? {
      session.localDragSession?.items.first?.localObject as? DragReorderPayload
    }

    // MARK: Context menu

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard let build = parent.contextMenu, let built = build() else { return nil }
      return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in built }
    }

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction,
      previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration
    ) -> UITargetedPreview? {
      guard let view = interaction.view, let snapshot = snapshot(of: view) else { return nil }
      let params = UIPreviewParameters()
      params.backgroundColor = .clear
      params.visiblePath = UIBezierPath(roundedRect: snapshot.bounds, cornerRadius: parent.cornerRadius)
      let target = UIPreviewTarget(container: view, center: CGPoint(x: view.bounds.midX, y: view.bounds.midY))
      return UITargetedPreview(view: snapshot, parameters: params, target: target)
    }

    private func snapshot(of view: UIView) -> UIView? {
      guard let window = view.window, view.bounds.width > 1, view.bounds.height > 1 else { return nil }
      let rect = view.convert(view.bounds, to: window)
      return window.resizableSnapshotView(from: rect, afterScreenUpdates: false, withCapInsets: .zero)
    }
  }
}
