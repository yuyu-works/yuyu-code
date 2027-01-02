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
  public static func accessibilityMoveAnchors(
    rows: [String],
    follows: [String: String],
    moved: String,
    delta: Int
  ) -> (prev: String?, next: String?)? {
    guard delta == -1 || delta == 1, rows.contains(moved) else { return nil }
    if follows[moved] != nil {
      guard let index = rows.firstIndex(of: moved) else { return nil }
      if delta < 0 {
        guard index > 0 else { return nil }
        return (prev: index >= 2 ? rows[index - 2] : nil, next: rows[index - 1])
      } else {
        guard index + 1 < rows.count else { return nil }
        return (prev: rows[index + 1], next: index + 2 < rows.count ? rows[index + 2] : nil)
      }
    }
    var blocks: [[String]] = []
    for id in rows {
      if let leader = follows[id], let blockIndex = blocks.lastIndex(where: { $0.first == leader }) {
        blocks[blockIndex].append(id)
      } else {
        blocks.append([id])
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

/// Scroll compensation math when collapsing sibling groups at the start of a Bot or project drag.
public struct HomeDragCompensation: Equatable, Sendable {
  /// Clamped content offset Y to apply immediately after sibling groups collapse.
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

  /// Whether finger movement `(dx, dy)` has cleared the required minimum distance.
  public static func clearedTravel(dx: Double, dy: Double, minimumDistance: Double = 20) -> Bool {
    (dx * dx + dy * dy) >= (minimumDistance * minimumDistance)
  }
}
