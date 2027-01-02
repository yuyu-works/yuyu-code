import Observation
import SwiftUI
import UIKit
import YuyuKit

/// Per-row drag-and-drop configuration passed from Home into reusable row components.
struct HomeRowDrag {
  let scope: String
  let id: String
  let enabled: Bool
  var stabilizesAnchorOnStart: Bool = false
  var anchorLookup: (@MainActor () -> DragAnchorSnapshot?)? = nil
  var isDraggingNow: (@MainActor () -> Bool)? = nil
  var previewCornerRadius: CGFloat? = 18
  var previewInsets: UIEdgeInsets = UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 12)
  var moveUp: (() -> Void)? = nil
  var moveDown: (() -> Void)? = nil
  let onStart: () -> Void
  let onEnd: (_ isForegroundActive: Bool) -> Void
  let onReorder: (_ sourceId: String) -> Void
}

/// Page-owned state for live drag reordering on Home so recyclable List rows never lose drag state,
/// and no network or persistence writes fire until drop.
@MainActor
@Observable
final class HomeDragState {
  enum CollapseMode: Equatable {
    case none, bots, projects
  }

  private(set) var session = HomeDragSession()
  private(set) var collapseMode: CollapseMode = .none
  @ObservationIgnored private var activeHostId: String?
  @ObservationIgnored private var sectionSlots: [String: [HomeSectionSlot]] = [:]
  @ObservationIgnored private var sectionCollapsed = false
  @ObservationIgnored private var sectionSnapshotVersion = 0

  var activeScope: String? { session.activeScope }
  var activeId: String? { session.activeId }
  var liveOrder: [String] { session.liveOrder }
  var isDragging: Bool { session.isDragging }

  func isDragging(_ id: String, in scope: String) -> Bool {
    session.isDragging(id, in: scope)
  }

  func collapsesOtherBots(for id: String) -> Bool {
    (collapseMode == .bots || collapseMode == .projects) && activeId != id
  }

  func collapsesOtherProjects(for id: String) -> Bool {
    (collapseMode == .bots || collapseMode == .projects) && activeId != id
  }

  func begin(scope: String, id: String, ids: [String], hostId: String?, collapse: CollapseMode = .none) {
    session.begin(scope: scope, id: id, ids: ids)
    activeHostId = hostId
    collapseMode = collapse
  }

  func hover(scope: String, source: String, over target: String, currentIds: [String]) {
    var next = session
    guard next.hover(scope: scope, source: source, over: target, currentIds: currentIds) else { return }
    withAnimation(.snappy(duration: 0.2)) {
      session = next
    }
  }

  func ordered<T>(_ items: [T], scopePrefix: String, id: (T) -> String) -> [T] {
    guard let activeScope = session.activeScope, activeScope.hasPrefix(scopePrefix) else { return items }
    return session.ordered(items, scope: activeScope, id: id)
  }

  func ordered<T>(_ items: [T], scope: String, id: (T) -> String) -> [T] {
    session.ordered(items, scope: scope, id: id)
  }

  func end(
    scope: String,
    id: String,
    isForegroundActive: Bool = true,
    onCommit: (_ movedId: String, _ finalOrder: [String]) -> Void
  ) {
    guard session.isDragging(id, in: scope) else { return }
    let result = session.end(scope: scope, id: id, isForegroundActive: isForegroundActive)
    collapseMode = .none
    activeHostId = nil
    if let result {
      onCommit(result.moved, result.finalOrder)
    }
  }

  func cancel() {
    guard session.isDragging else { return }
    withAnimation(.snappy(duration: 0.2)) {
      session.cancel()
      collapseMode = .none
      activeHostId = nil
    }
  }

  func cancelIfHostDisconnected(_ hostId: String) {
    guard activeHostId == hostId else { return }
    cancel()
  }

  /// Stores the latest rendered Home section slot layout (non-observed) so layout-based scroll
  /// compensation can compute exact post-collapse / post-expand item indices.
  func recordSections(_ sections: [String: [HomeSectionSlot]]) {
    sectionSlots = sections
    sectionCollapsed = collapseMode != .none
    sectionSnapshotVersion &+= 1
  }

  func anchorSnapshot(forSection sectionKey: String) -> DragAnchorSnapshot? {
    guard let slots = sectionSlots[sectionKey] else { return nil }
    return DragAnchorSnapshot(
      slots: slots, version: sectionSnapshotVersion, isCollapsed: sectionCollapsed)
  }

  /// Resolves the target index inside the latest `ids` array from `(moved, prev, next)` at drop time.
  static func targetIndex(in ids: [String], moved: String, prev: String?, next: String?) -> Int? {
    guard let from = ids.firstIndex(of: moved) else { return nil }
    let rest = ids.filter { $0 != moved }
    let insertAt: Int
    if let prev {
      guard let prevIndex = rest.firstIndex(of: prev) else { return nil }
      insertAt = prevIndex + 1
    } else if let next {
      guard let nextIndex = rest.firstIndex(of: next) else { return nil }
      insertAt = nextIndex
    } else {
      return nil
    }
    guard insertAt != from, insertAt >= 0, insertAt < ids.count else { return nil }
    return insertAt
  }
}

extension View {
  /// Attaches either a UIKit `ListDragReorder` + `UIMenu` (on Home) or keeps the SwiftUI `.contextMenu`
  /// when `drag` is nil (outside Home or for non-draggable sections).
  @ViewBuilder func homeRowInteraction<MenuContent: View>(
    drag: HomeRowDrag?,
    uiMenu: @escaping () -> UIMenu?,
    @ViewBuilder swiftUIMenu: () -> MenuContent
  ) -> some View {
    if let drag {
      self
        .background {
          ListDragReorder(
            scope: drag.scope,
            id: drag.id,
            enabled: drag.enabled,
            onStart: drag.onStart,
            onEnd: drag.onEnd,
            stabilizesAnchorOnStart: drag.stabilizesAnchorOnStart,
            anchorLookup: drag.anchorLookup,
            isDraggingNow: drag.isDraggingNow,
            previewCornerRadius: drag.previewCornerRadius,
            previewInsets: drag.previewInsets,
            contextMenu: uiMenu,
            onReorder: drag.onReorder
          )
        }
        .modifier(HomeMoveAccessibility(moveUp: drag.moveUp, moveDown: drag.moveDown))
    } else {
      self.contextMenu { swiftUIMenu() }
    }
  }
}

private struct HomeMoveAccessibility: ViewModifier {
  let moveUp: (() -> Void)?
  let moveDown: (() -> Void)?

  func body(content: Content) -> some View {
    content.accessibilityActions {
      if let moveUp {
        Button("Move up", action: moveUp)
      }
      if let moveDown {
        Button("Move down", action: moveDown)
      }
    }
  }
}
