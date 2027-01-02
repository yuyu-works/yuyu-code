import Observation
import SwiftUI
import UIKit

/// Per-row drag-and-drop configuration passed from Home into reusable row components.
struct HomeRowDrag {
  let scope: String
  let id: String
  let enabled: Bool
  var stabilizesAnchorOnStart: Bool = false
  var previewCornerRadius: CGFloat? = 18
  var previewInsets: UIEdgeInsets = UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 12)
  var moveUp: (() -> Void)? = nil
  var moveDown: (() -> Void)? = nil
  let onStart: () -> Void
  let onEnd: (_ committed: Bool) -> Void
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

  private(set) var activeScope: String?
  private(set) var activeId: String?
  private(set) var collapseMode: CollapseMode = .none
  private(set) var liveOrder: [String] = []
  @ObservationIgnored private var initialOrder: [String] = []
  @ObservationIgnored private var activeHostId: String?

  var isDragging: Bool { activeId != nil }

  func isDragging(_ id: String, in scope: String) -> Bool {
    activeScope == scope && activeId == id
  }

  func collapsesOtherBots(for id: String) -> Bool {
    (collapseMode == .bots || collapseMode == .projects) && activeId != id
  }

  func collapsesOtherProjects(for id: String) -> Bool {
    (collapseMode == .bots || collapseMode == .projects) && activeId != id
  }

  func begin(scope: String, id: String, ids: [String], hostId: String?, collapse: CollapseMode = .none) {
    activeScope = scope
    activeId = id
    initialOrder = ids
    liveOrder = ids
    activeHostId = hostId
    collapseMode = collapse
  }

  func hover(scope: String, source: String, over target: String, currentIds: [String]) {
    guard activeScope == scope, activeId == source, source != target else { return }
    let existing = Set(currentIds)
    var next = liveOrder.filter { existing.contains($0) }
    for id in currentIds where !next.contains(id) {
      next.append(id)
    }
    guard let from = next.firstIndex(of: source), let to = next.firstIndex(of: target), from != to else {
      return
    }
    let moved = next.remove(at: from)
    next.insert(moved, at: to)
    withAnimation(.snappy(duration: 0.2)) {
      liveOrder = next
    }
  }

  func ordered<T>(_ items: [T], scopePrefix: String, id: (T) -> String) -> [T] {
    guard let activeScope, activeScope.hasPrefix(scopePrefix), !liveOrder.isEmpty else { return items }
    return ordered(items, scope: activeScope, id: id)
  }

  func ordered<T>(_ items: [T], scope: String, id: (T) -> String) -> [T] {
    guard activeScope == scope, !liveOrder.isEmpty else { return items }
    var rank: [String: Int] = [:]
    for (index, itemId) in liveOrder.enumerated() where rank[itemId] == nil {
      rank[itemId] = index
    }
    return items.enumerated().sorted { a, b in
      let ra = rank[id(a.element)]
      let rb = rank[id(b.element)]
      switch (ra, rb) {
      case (let x?, let y?): return x < y
      case (_?, nil): return true
      case (nil, _?): return false
      case (nil, nil): return a.offset < b.offset
      }
    }.map(\.element)
  }

  func end(
    scope: String,
    id: String,
    committed: Bool,
    onCommit: (_ movedId: String, _ prevId: String?, _ nextId: String?) -> Void
  ) {
    guard activeScope == scope, activeId == id else { return }
    let finalOrder = liveOrder
    let didMove = finalOrder != initialOrder
    clear()
    guard committed, didMove, let index = finalOrder.firstIndex(of: id) else { return }
    let prev = index > 0 ? finalOrder[index - 1] : nil
    let next = index + 1 < finalOrder.count ? finalOrder[index + 1] : nil
    onCommit(id, prev, next)
  }

  func cancel() {
    guard activeId != nil else { return }
    withAnimation(.snappy(duration: 0.2)) {
      clear()
    }
  }

  func cancelIfHostDisconnected(_ hostId: String) {
    guard activeHostId == hostId else { return }
    cancel()
  }

  private func clear() {
    activeScope = nil
    activeId = nil
    collapseMode = .none
    liveOrder = []
    initialOrder = []
    activeHostId = nil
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
    content
      .modifier(OptionalMoveAction(title: Text("Move up"), action: moveUp))
      .modifier(OptionalMoveAction(title: Text("Move down"), action: moveDown))
  }

  private struct OptionalMoveAction: ViewModifier {
    let title: Text
    let action: (() -> Void)?

    func body(content: Content) -> some View {
      if let action {
        content.accessibilityAction(named: title, action)
      } else {
        content
      }
    }
  }
}
