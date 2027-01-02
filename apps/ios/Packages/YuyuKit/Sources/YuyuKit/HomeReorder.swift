import Foundation

/// Pure reorder helpers for Home project rows (sessions, workflows, and Bot work folds).
public enum HomeReorder {
  /// Computes the full `order` array to send to `projects.setSessionSort` after dragging `moved`
  /// between `prev` and `next` among visible rows, or nil when nothing changed or an anchor disappeared.
  ///
  /// - Parameters:
  ///   - shown: Every row ID of the group in its full expanded order (wire IDs without host prefix).
  ///   - follows: Workflows attached below a session (`workflowId -> sessionId`); empty in custom order.
  ///   - saved: Existing host custom order when the group was already custom-sorted; nil otherwise.
  ///   - moved: Wire ID of the dragged row.
  ///   - prev: Visible row immediately above the drop slot, or nil when dropped first.
  ///   - next: Visible row immediately below the drop slot, or nil when dropped last.
  public static func reorder(
    shown: [String],
    follows: [String: String] = [:],
    saved: [String]? = nil,
    moved: String,
    prev: String?,
    next: String?
  ) -> [String]? {
    guard shown.contains(moved) else { return nil }
    let lead: (String) -> String = { follows[$0] ?? $0 }
    let block = shown.filter { lead($0) == moved || $0 == moved }
    let blockSet = Set(block)
    let rest = shown.filter { !blockSet.contains($0) }

    let insertAt: Int
    if let prev {
      let anchor = lead(prev)
      var last = -1
      for (index, id) in rest.enumerated() where id == prev || lead(id) == anchor {
        last = index
      }
      guard last >= 0 else { return nil }
      insertAt = last + 1
    } else {
      guard let next, let index = rest.firstIndex(of: next) else { return nil }
      insertAt = index
    }

    var order = Array(rest.prefix(insertAt)) + block + Array(rest.dropFirst(insertAt))
    if order == shown { return nil }

    if let saved {
      var here = Set(order)
      for (index, id) in saved.enumerated() where !here.contains(id) {
        let place: Int
        if index == 0 {
          place = 0
        } else {
          let before = saved[index - 1]
          place = (order.firstIndex(of: before) ?? -1) + 1
        }
        order.insert(id, at: place)
        here.insert(id)
      }
    }
    return order
  }

  /// Whether a project row may be dragged right now (only under custom project order).
  public static func canDragProject(
    customSort: Bool,
    filtered: Bool,
    readOnly: Bool,
    archived: Bool,
    connected: Bool,
    across: Bool,
    movable: Bool,
    peerCount: Int
  ) -> Bool {
    customSort && !filtered && !readOnly && !archived && connected && (across || movable) && peerCount > 1
  }

  /// Resolves `(prev, next)` anchors for Move up (`delta = -1`) or Move down (`delta = +1`),
  /// stepping over a session together with its attached running workflows as one block.
  /// When a workflow moves up among multiple workflows under the same session, it steps above its
  /// own session block so `reorder` always produces a real move.
  public static func accessibilityMoveAnchors(
    rows: [String],
    follows: [String: String],
    moved: String,
    delta: Int
  ) -> (prev: String?, next: String?)? {
    guard delta == -1 || delta == 1, rows.contains(moved) else { return nil }
    var blocks: [[String]] = []
    for id in rows {
      if let leader = follows[id], let blockIndex = blocks.lastIndex(where: { $0.first == leader }) {
        blocks[blockIndex].append(id)
      } else {
        blocks.append([id])
      }
    }
    if follows[moved] != nil {
      guard let blockIndex = blocks.firstIndex(where: { $0.contains(moved) }),
        let index = rows.firstIndex(of: moved)
      else { return nil }
      if delta < 0 {
        if blocks[blockIndex].first != moved {
          let beforeBlock = blockIndex > 0 ? blocks[blockIndex - 1] : nil
          return (prev: beforeBlock?.last, next: blocks[blockIndex].first)
        }
        guard blockIndex > 0 else { return nil }
        let beforeTarget = blockIndex >= 2 ? blocks[blockIndex - 2] : nil
        return (prev: beforeTarget?.last, next: blocks[blockIndex - 1].first)
      } else {
        guard index + 1 < rows.count else { return nil }
        if blocks[blockIndex].last != moved {
          let nextBlock = blockIndex + 1 < blocks.count ? blocks[blockIndex + 1] : nil
          return (prev: blocks[blockIndex].last, next: nextBlock?.first)
        }
        guard blockIndex + 1 < blocks.count else { return nil }
        let target = blocks[blockIndex + 1]
        let afterTarget = blockIndex + 2 < blocks.count ? blocks[blockIndex + 2] : nil
        return (prev: target.last, next: afterTarget?.first)
      }
    }
    guard let blockIndex = blocks.firstIndex(where: { $0.first == moved }) else { return nil }
    if delta < 0 {
      guard blockIndex > 0 else { return nil }
      let beforeTarget = blockIndex >= 2 ? blocks[blockIndex - 2] : nil
      let target = blocks[blockIndex - 1]
      return (prev: beforeTarget?.last, next: target.first)
    } else {
      guard blockIndex + 1 < blocks.count else { return nil }
      let target = blocks[blockIndex + 1]
      let afterTarget = blockIndex + 2 < blocks.count ? blocks[blockIndex + 2] : nil
      return (prev: target.last, next: afterTarget?.first)
    }
  }

  /// Resolves the nearest surviving `(prev, next)` anchors in `latestIds` from the drop-time
  /// `finalOrder`. When the row immediately above `moved` was archived or removed mid-drag,
  /// walks upward to the next surviving row instead of discarding the drag.
  public static func resolveDropAnchors(
    finalOrder: [String],
    moved: String,
    latestIds: [String]
  ) -> (prev: String?, next: String?)? {
    let alive = Set(latestIds)
    guard alive.contains(moved), let index = finalOrder.firstIndex(of: moved) else { return nil }
    let prev = finalOrder[..<index].reversed().first { alive.contains($0) }
    let next = finalOrder[(index + 1)...].first { alive.contains($0) }
    return (prev: prev, next: next)
  }

  /// Whether rows inside a project (or No project) may be dragged right now.
  public static func canDragProjectRows(
    connected: Bool,
    readingLists: Bool,
    readOnly: Bool,
    filtered: Bool,
    archived: Bool,
    hasSessionSort: Bool,
    movableCount: Int
  ) -> Bool {
    connected && !readingLists && !readOnly && !filtered && !archived && hasSessionSort && movableCount > 1
  }
}

/// One contiguous item run inside a Home List section (a draggable Bot or project group, or a
/// non-target notice/pinned-node run), used to compute a row's live `IndexPath.item` after sibling
/// groups collapse or re-expand.
public struct HomeSectionSlot: Equatable, Sendable {
  /// Row identity for draggable Bots or projects, or nil for non-target cells.
  public let id: String?
  /// Number of `UICollectionView` items this entry occupies in the section right now.
  public let cellCount: Int

  public init(id: String? = nil, cellCount: Int) {
    self.id = id
    self.cellCount = max(0, cellCount)
  }
}

/// Resolved `(section, item)` location and total section item count for a Home row.
public struct HomeSectionPath: Equatable, Sendable {
  public let section: Int
  public let item: Int
  public let sectionTotalItems: Int

  public init(section: Int, item: Int, sectionTotalItems: Int) {
    self.section = section
    self.item = item
    self.sectionTotalItems = sectionTotalItems
  }
}

/// Pure index-path locator for Home rows after sibling groups collapse or re-expand.
public enum HomeDragAnchor {
  /// Returns the 0-based `IndexPath.item` of `targetId` within a single section, or nil if absent.
  public static func itemIndex(in slots: [HomeSectionSlot], targetId: String) -> Int? {
    var offset = 0
    for slot in slots {
      if slot.id == targetId { return offset }
      offset += slot.cellCount
    }
    return nil
  }

  /// Returns the total number of `UICollectionView` items in a section.
  public static func totalItems(in slots: [HomeSectionSlot]) -> Int {
    slots.reduce(0) { $0 + $1.cellCount }
  }

  /// Locates `targetId` across ordered sections, returning its `(section, item)` and section count.
  public static func locate(in sections: [[HomeSectionSlot]], targetId: String) -> HomeSectionPath? {
    for (sectionIndex, slots) in sections.enumerated() {
      if let item = itemIndex(in: slots, targetId: targetId) {
        return HomeSectionPath(section: sectionIndex, item: item, sectionTotalItems: totalItems(in: slots))
      }
    }
    return nil
  }

  /// Number of `UICollectionView` cells occupied by one Bot group on Home:
  /// 1 header row, plus (when open) 2 cells per visible chat (card + 8pt spacing row) and any
  /// tail / dispatched-sessions rows.
  public static func botCellCount(
    open: Bool, shownChats: Int, hasTail: Bool, hasDispatch: Bool
  ) -> Int {
    guard open else { return 1 }
    return 1 + max(0, shownChats) * 2 + (hasTail ? 1 : 0) + (hasDispatch ? 1 : 0)
  }

  /// Number of `UICollectionView` cells occupied by one project group on Home:
  /// - Expanded: 1 header + optional workflow notice + visible child cells + optional tail.
  /// - Collapsed and joined below to another collapsed project: 1 header (no gap cell).
  /// - Collapsed and standalone or last before a gap: 2 (header + 8pt spacing cell).
  public static func projectCellCount(
    unfolded: Bool, joinedBelow: Bool, noticeRows: Int, visibleChildCells: Int, hasTail: Bool
  ) -> Int {
    if unfolded {
      return 1 + max(0, noticeRows) + max(0, visibleChildCells) + (hasTail ? 1 : 0)
    }
    return joinedBelow ? 1 : 2
  }
}

/// Current scroll-view geometry snapshot read before and after each compensation pass.
public struct HomeDragScrollMeasurement: Equatable, Sendable {
  /// Target item's current `frame.minY` in content coordinates from layout attributes.
  public let itemMinY: Double
  /// Scroll view's current `contentOffset.y`.
  public let currentOffsetY: Double
  /// Minimum valid `contentOffset.y` (`-adjustedContentInset.top`).
  public let minOffsetY: Double
  /// Maximum valid `contentOffset.y` (`contentSize.height + adjustedContentInset.bottom - bounds.height`).
  public let maxOffsetY: Double

  public init(itemMinY: Double, currentOffsetY: Double, minOffsetY: Double, maxOffsetY: Double) {
    self.itemMinY = itemMinY
    self.currentOffsetY = currentOffsetY
    self.minOffsetY = minOffsetY
    self.maxOffsetY = maxOffsetY
  }
}

/// Result of iterative layout-based scroll compensation across self-sizing row re-measurements.
public struct HomeDragIterativeOutcome: Equatable, Sendable {
  /// Number of `applyOffset` passes performed (`0...maxPasses`).
  public let passes: Int
  /// Final applied `contentOffset.y`, or nil when no valid measurement was ever available.
  public let finalOffsetY: Double?
  /// True when the 20pt finger-travel gate must stay armed (missing layout, clamped at bounds,
  /// or residual drift > tolerance after `maxPasses`).
  public let keepTravelGate: Bool

  public init(passes: Int, finalOffsetY: Double?, keepTravelGate: Bool) {
    self.passes = passes
    self.finalOffsetY = finalOffsetY
    self.keepTravelGate = keepTravelGate
  }
}

/// Result of layout-based scroll compensation after sibling groups collapse or re-expand.
public struct HomeDragCompensationOutcome: Equatable, Sendable {
  /// Target `contentOffset.y` to apply, or nil when the layout position could not be resolved.
  public let targetOffsetY: Double?
  /// True when the 20pt finger-travel gate must stay armed (clamped at bounds OR missing layout).
  public let keepTravelGate: Bool

  public init(targetOffsetY: Double?, keepTravelGate: Bool) {
    self.targetOffsetY = targetOffsetY
    self.keepTravelGate = keepTravelGate
  }
}

/// Scroll compensation math when collapsing sibling groups at the start of a Bot or project drag
/// and when re-expanding them on drop.
public struct HomeDragCompensation: Equatable, Sendable {
  /// Clamped content offset Y to apply immediately after sibling groups collapse or re-expand.
  public let targetOffsetY: Double
  /// True when the list became too short to keep the dragged row at its original screen Y,
  /// requiring extra finger travel before the first swap.
  public let requiresFingerTravel: Bool

  public init(targetOffsetY: Double, requiresFingerTravel: Bool) {
    self.targetOffsetY = targetOffsetY
    self.requiresFingerTravel = requiresFingerTravel
  }

  public static func resolve(
    beforeRelativeY: Double,
    afterMinY: Double,
    minOffsetY: Double,
    maxOffsetY: Double
  ) -> HomeDragCompensation {
    let desired = afterMinY - beforeRelativeY
    let upper = max(minOffsetY, maxOffsetY)
    let clamped = min(upper, max(minOffsetY, desired))
    return HomeDragCompensation(
      targetOffsetY: clamped,
      requiresFingerTravel: abs(clamped - desired) > 1
    )
  }

  /// Resolves scroll compensation by locating `targetId` in the current section `slots` and
  /// querying collection-view layout attributes directly instead of measuring a potentially recycled
  /// cell view. Keeps the travel gate armed whenever the item or layout frame cannot be resolved.
  public static func resolveFromLayout(
    beforeRelativeY: Double,
    slots: [HomeSectionSlot],
    targetId: String,
    minOffsetY: Double,
    maxOffsetY: Double,
    layoutMinY: (_ item: Int) -> Double?
  ) -> HomeDragCompensationOutcome {
    guard let item = HomeDragAnchor.itemIndex(in: slots, targetId: targetId),
      let afterMinY = layoutMinY(item)
    else {
      return HomeDragCompensationOutcome(targetOffsetY: nil, keepTravelGate: true)
    }
    let result = resolve(
      beforeRelativeY: beforeRelativeY,
      afterMinY: afterMinY,
      minOffsetY: minOffsetY,
      maxOffsetY: maxOffsetY
    )
    return HomeDragCompensationOutcome(
      targetOffsetY: result.targetOffsetY,
      keepTravelGate: result.requiresFingerTravel
    )
  }

  /// Iteratively compensates scroll offset after sibling groups collapse or re-expand so
  /// off-screen rows whose real self-sizing heights resolve only after scrolling do not push the
  /// anchored row away. Shared by both collapse (drag start) and re-expand (drop).
  public static func stabilize(
    beforeRelativeY: Double,
    maxPasses: Int = 5,
    tolerance: Double = 1,
    measure: () -> HomeDragScrollMeasurement?,
    applyOffset: (_ targetOffsetY: Double) -> Void
  ) -> HomeDragIterativeOutcome {
    let limit = max(1, maxPasses)
    guard var current = measure() else {
      return HomeDragIterativeOutcome(passes: 0, finalOffsetY: nil, keepTravelGate: true)
    }

    var passes = 0
    var lastAppliedOffset: Double?

    while passes < limit {
      let step = resolve(
        beforeRelativeY: beforeRelativeY,
        afterMinY: current.itemMinY,
        minOffsetY: current.minOffsetY,
        maxOffsetY: current.maxOffsetY
      )
      if passes > 0, abs(step.targetOffsetY - current.currentOffsetY) <= 0.5, step.requiresFingerTravel {
        return HomeDragIterativeOutcome(
          passes: passes, finalOffsetY: lastAppliedOffset ?? current.currentOffsetY, keepTravelGate: true)
      }

      applyOffset(step.targetOffsetY)
      passes += 1
      lastAppliedOffset = step.targetOffsetY

      guard let next = measure() else {
        return HomeDragIterativeOutcome(passes: passes, finalOffsetY: lastAppliedOffset, keepTravelGate: true)
      }
      current = next

      let drift = abs((current.itemMinY - current.currentOffsetY) - beforeRelativeY)
      if drift <= tolerance {
        return HomeDragIterativeOutcome(passes: passes, finalOffsetY: lastAppliedOffset, keepTravelGate: false)
      }

      let recheck = resolve(
        beforeRelativeY: beforeRelativeY,
        afterMinY: current.itemMinY,
        minOffsetY: current.minOffsetY,
        maxOffsetY: current.maxOffsetY
      )
      if recheck.requiresFingerTravel && abs(recheck.targetOffsetY - current.currentOffsetY) <= 0.5 {
        return HomeDragIterativeOutcome(passes: passes, finalOffsetY: lastAppliedOffset, keepTravelGate: true)
      }
    }

    let finalDrift = abs((current.itemMinY - current.currentOffsetY) - beforeRelativeY)
    return HomeDragIterativeOutcome(
      passes: passes, finalOffsetY: lastAppliedOffset, keepTravelGate: finalDrift > tolerance)
  }

  /// Whether finger movement `(dx, dy)` has cleared the required minimum distance.
  public static func clearedTravel(dx: Double, dy: Double, minimumDistance: Double = 20) -> Bool {
    (dx * dx + dy * dy) >= (minimumDistance * minimumDistance)
  }
}

/// Pure in-memory drag session state shared between HomeDragState and unit tests.
/// Reordering hovers mutate only `liveOrder` without emitting requests; a single commit is produced
/// only when `end(scope:id:committed:)` finishes with `committed == true` and a changed order.
public struct HomeDragSession: Equatable, Sendable {
  public private(set) var activeScope: String?
  public private(set) var activeId: String?
  public private(set) var liveOrder: [String] = []
  private var initialOrder: [String] = []

  public init() {}

  public var isDragging: Bool { activeId != nil }

  public func isDragging(_ id: String, in scope: String) -> Bool {
    activeScope == scope && activeId == id
  }

  public mutating func begin(scope: String, id: String, ids: [String]) {
    activeScope = scope
    activeId = id
    initialOrder = ids
    liveOrder = ids
  }

  /// Moves `source` to `target`'s slot in `liveOrder`, syncing against `currentIds` so items added
  /// or removed mid-drag stay consistent. Returns true when `liveOrder` changed.
  @discardableResult
  public mutating func hover(scope: String, source: String, over target: String, currentIds: [String]) -> Bool {
    guard activeScope == scope, activeId == source, source != target else { return false }
    let existing = Set(currentIds)
    var next = liveOrder.filter { existing.contains($0) }
    for id in currentIds where !next.contains(id) {
      next.append(id)
    }
    guard let from = next.firstIndex(of: source), let to = next.firstIndex(of: target), from != to else {
      return false
    }
    let moved = next.remove(at: from)
    next.insert(moved, at: to)
    liveOrder = next
    return true
  }

  public func ordered<T>(_ items: [T], scope: String, id: (T) -> String) -> [T] {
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

  /// Finishes the drag. Returns `(moved, finalOrder)` once whenever the app is still in the active
  /// foreground, the drag was not previously cancelled via `cancel()`, and the order changed
  /// (even when UIKit reports `.cancel` after releasing over a tab bar or navigation bar).
  /// When `isForegroundActive` is false (e.g. incoming call or lock screen arriving before SwiftUI's
  /// `scenePhase` change), clears drag state and discards the move.
  public mutating func end(
    scope: String, id: String, isForegroundActive: Bool = true
  ) -> (moved: String, finalOrder: [String])? {
    guard activeScope == scope, activeId == id else { return nil }
    let finalOrder = liveOrder
    let didMove = finalOrder != initialOrder
    cancel()
    guard isForegroundActive, didMove, finalOrder.contains(id) else { return nil }
    return (moved: id, finalOrder: finalOrder)
  }

  public mutating func cancel() {
    activeScope = nil
    activeId = nil
    liveOrder = []
    initialOrder = []
  }
}
