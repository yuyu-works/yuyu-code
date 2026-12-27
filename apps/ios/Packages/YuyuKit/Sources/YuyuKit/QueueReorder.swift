import Foundation

/// Response returned by `sessions.moveQueued`.
public struct MoveQueuedResult: Codable, Hashable, Sendable {
  public var moved: Bool

  public init(moved: Bool) {
    self.moved = moved
  }
}

/// User-initiated reorder action on a queued prompt.
public enum QueueReorderAction: Equatable, Sendable {
  /// Moves the item one slot earlier toward the front of the queue.
  case moveUp
  /// Moves the item one slot later toward the end of the queue.
  case moveDown
  /// Moves the item to the front of the queue (index 0).
  case moveToFront
  /// Moves the item to a zero-based target index in the resulting host-confirmed queue order.
  case moveToIndex(Int)
}

/// Resolved wire arguments and resulting position for a `sessions.moveQueued` request.
public struct QueueMovePlan: Equatable, Sendable {
  /// The queued item being moved.
  public let itemId: String
  /// The host item ID to insert `itemId` before, or `nil` to move `itemId` to the end.
  public let beforeItemId: String?
  /// Zero-based index where `itemId` lands in the reordered host-confirmed queue.
  public let destinationIndex: Int

  /// One-based queue position for screen-reader announcements ("Moved to position N").
  public var position: Int { destinationIndex + 1 }

  public init(itemId: String, beforeItemId: String?, destinationIndex: Int) {
    self.itemId = itemId
    self.beforeItemId = beforeItemId
    self.destinationIndex = destinationIndex
  }
}

/// Pure queue reordering logic translating drag gestures and row menu actions into
/// `sessions.moveQueued` parameters (`beforeItemId`), local optimistic ordering, locked-item
/// protection, and periscope drag preview geometry.
public enum QueueReorder {
  /// Welcome feature name advertised by hosts that implement `sessions.moveQueued`.
  public static let feature = queueReorderFeature

  /// Whether the connected host advertises support for reordering queued messages.
  public static func isSupported(features: Set<String>) -> Bool {
    features.contains(feature)
  }

  /// Whether reordering controls should be offered for `itemIds` on a host with `features`.
  /// Requires the `queue-reorder` capability, at least two host-confirmed items, and at least one
  /// adjacent unlocked pair so a legal move exists without displacing a locked (sending/editing)
  /// item.
  public static func canReorder(
    itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> Bool {
    guard isSupported(features: features) else { return false }
    let movable = hostConfirmedIds(in: itemIds)
    guard movable.count > 1 else { return false }
    if lockedItemIds.isEmpty { return true }
    return zip(movable, movable.dropFirst()).contains {
      !lockedItemIds.contains($0.0) && !lockedItemIds.contains($0.1)
    }
  }

  /// Whether reordering controls should be offered for `queue` on a host with `features`.
  public static func canReorder(
    queue: [QueuedPrompt],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> Bool {
    canReorder(itemIds: queue.map(\.id), features: features, lockedItemIds: lockedItemIds)
  }

  /// Whether `itemId` itself has at least one legal move destination (not optimistic-pending, not
  /// locked, and not boxed in on both sides by locked items or queue boundaries).
  public static func canReorderItem(
    _ itemId: String,
    in itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> Bool {
    guard isSupported(features: features),
      !PendingQueuedPrompt.isOptimistic(id: itemId),
      !lockedItemIds.contains(itemId)
    else { return false }
    let movable = hostConfirmedIds(in: itemIds)
    guard movable.count > 1,
      let index = movable.firstIndex(of: itemId),
      let bounds = unlockedBounds(around: index, in: movable, lockedItemIds: lockedItemIds)
    else { return false }
    return bounds.lowerBound < bounds.upperBound
  }

  /// Convenience overload accepting `[QueuedPrompt]`.
  public static func canReorderItem(
    _ itemId: String,
    in queue: [QueuedPrompt],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> Bool {
    canReorderItem(itemId, in: queue.map(\.id), features: features, lockedItemIds: lockedItemIds)
  }

  /// Returns the contiguous range of movable indices around `index` that does not include or cross
  /// any item in `lockedItemIds`, or `nil` if `index` is out of bounds or itself locked.
  public static func unlockedBounds(
    around index: Int,
    in movable: [String],
    lockedItemIds: Set<String>
  ) -> ClosedRange<Int>? {
    guard movable.indices.contains(index), !lockedItemIds.contains(movable[index]) else { return nil }
    var lo = index
    while lo > 0 && !lockedItemIds.contains(movable[lo - 1]) {
      lo -= 1
    }
    var hi = index
    while hi + 1 < movable.count && !lockedItemIds.contains(movable[hi + 1]) {
      hi += 1
    }
    return lo...hi
  }

  /// Computes the `beforeItemId` wire parameter and destination index for applying `action` to
  /// `itemId` within `itemIds`. Returns `nil` when the host lacks `queue-reorder`, the queue has
  /// fewer than two confirmed items, `itemId` is absent/pending/locked, the move crosses any item
  /// in `lockedItemIds` (mirroring the host's in-flight delivery range guard), or the move would
  /// leave the order unchanged.
  public static func plan(
    _ action: QueueReorderAction,
    for itemId: String,
    in itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> QueueMovePlan? {
    guard isSupported(features: features) else { return nil }
    guard !PendingQueuedPrompt.isOptimistic(id: itemId), !lockedItemIds.contains(itemId) else { return nil }

    let movable = hostConfirmedIds(in: itemIds)
    guard movable.count > 1, let currentIndex = movable.firstIndex(of: itemId) else { return nil }

    let targetIndex: Int
    switch action {
    case .moveUp:
      guard currentIndex > 0 else { return nil }
      targetIndex = currentIndex - 1
    case .moveDown:
      guard currentIndex + 1 < movable.count else { return nil }
      targetIndex = currentIndex + 1
    case .moveToFront:
      guard currentIndex > 0 else { return nil }
      targetIndex = 0
    case .moveToIndex(let rawTarget):
      let clamped = min(max(0, rawTarget), movable.count - 1)
      guard clamped != currentIndex else { return nil }
      targetIndex = clamped
    }

    let lo = min(currentIndex, targetIndex)
    let hi = max(currentIndex, targetIndex)
    if !lockedItemIds.isEmpty {
      for idx in lo...hi where lockedItemIds.contains(movable[idx]) {
        return nil
      }
    }

    var remaining = movable
    remaining.remove(at: currentIndex)
    let beforeItemId: String? = targetIndex < remaining.count ? remaining[targetIndex] : nil
    return QueueMovePlan(
      itemId: itemId,
      beforeItemId: beforeItemId,
      destinationIndex: targetIndex
    )
  }

  /// Convenience overload accepting `[QueuedPrompt]`.
  public static func plan(
    _ action: QueueReorderAction,
    for itemId: String,
    in queue: [QueuedPrompt],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> QueueMovePlan? {
    plan(action, for: itemId, in: queue.map(\.id), features: features, lockedItemIds: lockedItemIds)
  }

  /// Returns `itemIds` with `plan` applied locally for optimistic UI updates.
  /// If `plan.beforeItemId` is non-nil but missing from `itemIds`, returns `itemIds` unchanged
  /// rather than moving the item to the end.
  public static func reorderedIds(applying plan: QueueMovePlan, to itemIds: [String]) -> [String] {
    var result = itemIds
    guard let fromIndex = result.firstIndex(of: plan.itemId) else { return itemIds }
    result.remove(at: fromIndex)

    if let beforeId = plan.beforeItemId {
      guard let insertIndex = result.firstIndex(of: beforeId) else { return itemIds }
      result.insert(plan.itemId, at: insertIndex)
    } else if let firstPending = result.firstIndex(where: { PendingQueuedPrompt.isOptimistic(id: $0) }) {
      result.insert(plan.itemId, at: firstPending)
    } else {
      result.append(plan.itemId)
    }
    return result
  }

  /// Applies a preferred optimistic ID order to `queue` while keeping any newly arrived host items
  /// and dropping any items no longer present in `queue`.
  public static func applyingOrder(_ preferredIds: [String], to queue: [QueuedPrompt]) -> [QueuedPrompt] {
    guard queue.count > 1, !preferredIds.isEmpty else { return queue }
    var byId: [String: QueuedPrompt] = [:]
    byId.reserveCapacity(queue.count)
    for item in queue {
      byId[item.id] = item
    }

    var ordered: [QueuedPrompt] = []
    ordered.reserveCapacity(queue.count)
    var placed: Set<String> = []
    placed.reserveCapacity(queue.count)

    for id in preferredIds {
      if let item = byId[id], placed.insert(id).inserted {
        ordered.append(item)
      }
    }
    for item in queue where placed.insert(item.id).inserted {
      ordered.append(item)
    }
    return ordered
  }

  /// Computes the target zero-based index for a vertical drag in the bottom-up periscope stack,
  /// where index `0` sits closest to the composer and higher indices stack upward (`-rowStep`).
  /// Dragging downward (`translationY > 0`) moves toward index `0`; dragging upward
  /// (`translationY < 0`) moves toward `count - 1`.
  public static func dragTargetIndex(
    from startIndex: Int,
    translationY: Double,
    rowStep: Double = ComposerQueueStackLayout.rowStep,
    count: Int
  ) -> Int {
    guard count > 0 else { return 0 }
    let clampedStart = min(max(0, startIndex), count - 1)
    guard translationY.isFinite, rowStep.isFinite, rowStep > 0 else { return clampedStart }
    let raw = Double(clampedStart) - translationY / rowStep
    return GeometrySafety.safeInt(raw, rounding: .toNearestOrAwayFromZero, in: 0...(count - 1))
  }

  /// Computes the preview index for the card at `index` while the item at `draggingIndex` hovers
  /// over `targetIndex`.
  public static func previewIndex(
    for index: Int,
    draggingIndex: Int,
    targetIndex: Int
  ) -> Int {
    if index == draggingIndex { return targetIndex }
    if draggingIndex < targetIndex {
      if index > draggingIndex && index <= targetIndex { return index - 1 }
    } else if draggingIndex > targetIndex {
      if index >= targetIndex && index < draggingIndex { return index + 1 }
    }
    return index
  }

  /// Computes the visual ID order of the full rendered `itemIds` array (including any optimistic
  /// pending items that sit ahead of trailing auto-report items) while dragging `draggingItemId`
  /// to `targetMovableIndex` among host-confirmed items. Optimistic pending items stay pinned at
  /// their visual slots so confirmed indices never diverge from rendered indices.
  public static func visualPreviewOrder(
    in itemIds: [String],
    draggingItemId: String,
    targetMovableIndex: Int
  ) -> [String] {
    var movable = hostConfirmedIds(in: itemIds)
    guard let from = movable.firstIndex(of: draggingItemId) else { return itemIds }
    let clampedTarget = min(max(0, targetMovableIndex), movable.count - 1)
    let moved = movable.remove(at: from)
    movable.insert(moved, at: clampedTarget)

    var cursor = 0
    return itemIds.map { id in
      if PendingQueuedPrompt.isOptimistic(id: id) {
        return id
      }
      defer { cursor += 1 }
      return movable[cursor]
    }
  }

  private static func hostConfirmedIds(in itemIds: [String]) -> [String] {
    itemIds.filter { !PendingQueuedPrompt.isOptimistic(id: $0) }
  }
}

/// Tracks an in-flight local optimistic queue reorder for a single session so the UI responds
/// immediately without ever resurrecting a stale order once the host queue or session changes.
public struct OptimisticQueueReorder: Equatable, Sendable {
  /// Monotonic token distinguishing sequential reorder requests.
  public private(set) var token: UInt64 = 0
  /// Session ID that owns the current pending optimistic order, if any.
  public private(set) var sessionId: String?
  /// Host-observed queue IDs at the moment the optimistic move started.
  public private(set) var baseIds: [String]?
  /// Optimistic queue IDs overlaid while waiting for the host's authoritative update.
  public private(set) var preferredIds: [String]?

  public init() {}

  public var isActive: Bool { preferredIds != nil }

  /// Records a new local optimistic order for `sessionId` anchored to `hostQueueIds`, applying
  /// `plan` onto `displayedIds`, and returns the token scoping its RPC completion callbacks.
  @discardableResult
  public mutating func begin(
    sessionId: String,
    hostQueueIds: [String],
    displayedIds: [String],
    plan: QueueMovePlan
  ) -> UInt64 {
    token &+= 1
    self.sessionId = sessionId
    self.baseIds = hostQueueIds
    self.preferredIds = QueueReorder.reorderedIds(applying: plan, to: displayedIds)
    return token
  }

  /// Clears any pending optimistic order as soon as the session changes or the host's queue IDs
  /// diverge from the baseline recorded when the move started (so a later return to the prior
  /// server order can never resurrect stale optimistic state).
  @discardableResult
  public mutating func reconcile(sessionId: String, hostQueueIds: [String]) -> Bool {
    guard preferredIds != nil else { return false }
    if self.sessionId != sessionId || self.baseIds != hostQueueIds {
      clear()
      return true
    }
    return false
  }

  /// Resolves a completed `sessions.moveQueued` RPC for `token`.
  /// Clears immediately on `moved == false`, session change, or once `currentHostQueueIds` has
  /// already moved past the baseline.
  @discardableResult
  public mutating func finish(
    token expectedToken: UInt64,
    moved: Bool,
    sessionId: String,
    currentHostQueueIds: [String]
  ) -> Bool {
    guard preferredIds != nil, token == expectedToken else { return false }
    if !moved || self.sessionId != sessionId || self.baseIds != currentHostQueueIds {
      clear()
      return true
    }
    return false
  }

  /// Clears the pending optimistic order only if it still belongs to `expectedToken`.
  @discardableResult
  public mutating func clearIfMatching(token expectedToken: UInt64) -> Bool {
    guard preferredIds != nil, token == expectedToken else { return false }
    clear()
    return true
  }

  /// Unconditionally discards any optimistic reorder state.
  public mutating func clear() {
    sessionId = nil
    baseIds = nil
    preferredIds = nil
  }

  /// Applies the active optimistic order to `queue` only while `sessionId` and `baseIds` still
  /// match `queue`.
  public func applying(to queue: [QueuedPrompt], sessionId: String) -> [QueuedPrompt] {
    guard let preferred = preferredIds,
      self.sessionId == sessionId,
      self.baseIds == queue.map(\.id)
    else {
      return queue
    }
    return QueueReorder.applyingOrder(preferred, to: queue)
  }
}

/// Pure state machine for an active vertical drag-to-reorder gesture in `ComposerQueue`.
/// Reconciles live queue mutations and locked (in-flight sending/editing) items during drag, and
/// re-validates against the live queue before submitting `sessions.moveQueued`.
public struct QueueDragSession: Equatable, Sendable {
  /// The queued prompt currently being dragged.
  public let itemId: String
  /// Current zero-based index of `itemId` in the host-confirmed queue.
  public private(set) var startIndex: Int
  /// Current zero-based preview destination index in the host-confirmed queue.
  public private(set) var targetIndex: Int
  /// Latest vertical drag translation in deck coordinates.
  public private(set) var translationY: Double

  // The model can advance before the view displays a reconciled preview.
  private let previewIds: [String]
  private let previewLocks: Set<String>

  /// Begins a drag session for `itemId` in `itemIds` when `features` supports `queue-reorder`,
  /// `itemId` is host-confirmed and not locked, and it has at least one legal move destination.
  public static func begin(
    itemId: String,
    in itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = []
  ) -> QueueDragSession? {
    guard QueueReorder.canReorderItem(itemId, in: itemIds, features: features, lockedItemIds: lockedItemIds) else {
      return nil
    }
    let movable = itemIds.filter { !PendingQueuedPrompt.isOptimistic(id: $0) }
    guard let startIndex = movable.firstIndex(of: itemId) else { return nil }
    return QueueDragSession(
      itemId: itemId,
      startIndex: startIndex,
      targetIndex: startIndex,
      translationY: 0,
      previewIds: itemIds,
      previewLocks: lockedItemIds
    )
  }

  /// Updates `translationY` and recomputes `targetIndex` against the live `itemIds`, clamped to
  /// the contiguous unlocked segment containing `itemId` so the drop preview never crosses a
  /// sending or editing prompt. Returns `nil` when `itemId` disappeared, became locked, or has no
  /// legal move destinations left.
  public func updated(
    translationY: Double,
    in itemIds: [String],
    rowStep: Double = ComposerQueueStackLayout.rowStep,
    lockedItemIds: Set<String> = []
  ) -> (session: QueueDragSession, targetChanged: Bool)? {
    let movable = itemIds.filter { !PendingQueuedPrompt.isOptimistic(id: $0) }
    guard movable.count > 1,
      let liveStart = movable.firstIndex(of: itemId),
      let bounds = QueueReorder.unlockedBounds(around: liveStart, in: movable, lockedItemIds: lockedItemIds),
      bounds.lowerBound < bounds.upperBound
    else { return nil }
    let unclampedTarget = QueueReorder.dragTargetIndex(
      from: liveStart,
      translationY: translationY,
      rowStep: rowStep,
      count: movable.count
    )
    let nextTarget = min(max(bounds.lowerBound, unclampedTarget), bounds.upperBound)
    let next = QueueDragSession(
      itemId: itemId,
      startIndex: liveStart,
      targetIndex: nextTarget,
      translationY: translationY,
      previewIds: itemIds,
      previewLocks: lockedItemIds
    )
    return (next, nextTarget != targetIndex)
  }

  /// Reconciles an active drag when the live queue, capabilities, or locked items change while
  /// the pointer stays stationary. Ends the drag (`nil`) if `itemId` disappeared, became locked,
  /// or reordering is unavailable; otherwise recomputes `startIndex` and `targetIndex` from the
  /// latest `translationY`.
  public func reconciled(
    with itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = [],
    rowStep: Double = ComposerQueueStackLayout.rowStep
  ) -> QueueDragSession? {
    guard QueueReorder.canReorderItem(itemId, in: itemIds, features: features, lockedItemIds: lockedItemIds) else {
      return nil
    }
    return updated(translationY: translationY, in: itemIds, rowStep: rowStep, lockedItemIds: lockedItemIds)?.session
  }

  /// The lift can be the first sample past a row boundary. Keep the same snapshot so
  /// commitPlan still rejects a queue or lock change that the preview never saw.
  public func ending(translationY: Double) -> QueueDragSession? {
    updated(translationY: translationY, in: previewIds, lockedItemIds: previewLocks)?.session
  }

  /// Re-validates the drop against the live `itemIds`, `features`, and `lockedItemIds` right
  /// before committing. Only a preview already reconciled with this order and these locks
  /// may move the item. A drop must never silently choose a different neighbor.
  public func commitPlan(
    in itemIds: [String],
    features: Set<String>,
    lockedItemIds: Set<String> = [],
    rowStep: Double = ComposerQueueStackLayout.rowStep
  ) -> QueueMovePlan? {
    guard itemIds == previewIds, lockedItemIds == previewLocks,
      let live = reconciled(with: itemIds, features: features, lockedItemIds: lockedItemIds, rowStep: rowStep),
      live.targetIndex != live.startIndex
    else { return nil }
    return QueueReorder.plan(
      .moveToIndex(live.targetIndex),
      for: live.itemId,
      in: itemIds,
      features: features,
      lockedItemIds: lockedItemIds
    )
  }
}

/// A row chooses one operation at the first directional sample. Only the recognizer that took the
/// touch can update it or consume its release, even if the same row is lifted again.
public struct QueueRowGesture: Equatable, Sendable {
  public enum Start: Sendable { case hold, handle, pan }
  public enum Owner: Equatable, Sendable { case reorder, pending(canRemove: Bool), stack, swipe }
  public enum Finish: Sendable { case drop, stack, remove }

  public private(set) var itemId: String?
  public private(set) var owner: Owner?
  private var generation: UInt64 = 0

  public init() {}

  public mutating func begin(
    _ start: Start, itemId: String, dx: Double, dy: Double, canReorder: Bool, canRemove: Bool
  ) -> UInt64? {
    guard owner == nil else { return nil }
    switch start {
    case .hold, .handle:
      guard canReorder else { return nil }
      owner = .reorder
    case .pan:
      owner = Self.panOwner(dx: dx, dy: dy, canRemove: canRemove)
      guard owner != nil else { return nil }
    }
    self.itemId = itemId
    generation &+= 1
    return generation
  }

  public func owns(_ token: UInt64) -> Bool { owner != nil && generation == token }

  private static func panOwner(dx: Double, dy: Double, canRemove: Bool) -> Owner? {
    if abs(dy) > abs(dx) * 1.25 { return .stack }
    if abs(dx) > abs(dy) * 1.3 { return canRemove && dx < 0 ? .swipe : nil }
    return .pending(canRemove: canRemove)
  }

  public mutating func update(token: UInt64, dx: Double, dy: Double) -> Owner? {
    guard owns(token) else { return nil }
    if case .pending(let canRemove) = owner {
      owner = Self.panOwner(dx: dx, dy: dy, canRemove: canRemove)
      if owner == nil { cancel() }
    }
    return owner
  }

  public mutating func finish(token: UInt64, dx: Double, dy: Double) -> Finish? {
    guard let owner = update(token: token, dx: dx, dy: dy) else { return nil }
    defer { cancel() }
    switch owner {
    case .reorder: return .drop
    case .stack: return abs(dy) > abs(dx) * 1.25 ? .stack : nil
    case .swipe: return dx < -90 && -dx > abs(dy) * 1.3 ? .remove : nil
    case .pending: return nil
    }
  }

  public mutating func cancel() {
    owner = nil
    itemId = nil
  }
}

/// Latches per-touch ownership between the queue deck's vertical scroll/collapse gesture and a
/// card's reorder drag handle so a downward reorder drop or mid-drag cancellation can never
/// collapse or scroll the stack on the same touch.
public struct QueueStackGestureLatch: Equatable, Sendable {
  public private(set) var touchActive = false
  public private(set) var stackOwnsTouch = false
  public private(set) var reorderClaimedTouch = false
  public private(set) var reorderGeneration: UInt64 = 0

  public init() {}

  /// Marks that a card's reorder handle claimed the current touch, revoking any stack ownership
  /// for the remainder of the touch and returning the claim generation token.
  @discardableResult
  public mutating func claimForReorder() -> UInt64 {
    reorderGeneration &+= 1
    reorderClaimedTouch = true
    stackOwnsTouch = false
    return reorderGeneration
  }

  /// Clears a reorder claim when the handle drag ended short of the deck gesture's threshold (so
  /// `finishStackDrag` never fired) and neither a reorder nor a stack touch is active.
  public mutating func releaseReorderClaimIfIdle(generation: UInt64, reorderActive: Bool) {
    guard !reorderActive, !touchActive, reorderGeneration == generation else { return }
    reorderClaimedTouch = false
  }

  /// Evaluates `verticalStackDragGesture.onChanged`. Returns `true` only when the stack gesture
  /// legitimately owns this touch and no reorder drag is active or previously claimed this touch.
  public mutating func beginOrContinueStackDrag(reorderActive: Bool) -> Bool {
    if reorderActive || reorderClaimedTouch {
      touchActive = true
      stackOwnsTouch = false
      return false
    }
    if !touchActive {
      touchActive = true
      stackOwnsTouch = true
    }
    return stackOwnsTouch
  }

  /// Evaluates `verticalStackDragGesture.onEnded`, returning `true` only if the stack gesture
  /// owned this touch from start to finish without reorder interference, then resets per-touch
  /// state.
  public mutating func finishStackDrag(reorderActive: Bool) -> Bool {
    let allowed = touchActive && stackOwnsTouch && !reorderActive && !reorderClaimedTouch
    touchActive = false
    stackOwnsTouch = false
    reorderClaimedTouch = false
    return allowed
  }
}
