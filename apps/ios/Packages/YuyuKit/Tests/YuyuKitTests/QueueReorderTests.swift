import Foundation
import Testing

@testable import YuyuKit

@Suite struct QueueReorderTests {
  private let supported: Set<String> = [queueReorderFeature]

  private func prompt(_ id: String, text: String = "msg") -> QueuedPrompt {
    QueuedPrompt(id: id, content: [.text(text)], at: 1_000)
  }

  @Test func movesEarlierInQueueAndToFront() {
    let ids = ["q1", "q2", "q3", "q4"]

    let moveUp = QueueReorder.plan(.moveUp, for: "q3", in: ids, features: supported)
    #expect(moveUp == QueueMovePlan(itemId: "q3", beforeItemId: "q2", destinationIndex: 1))
    #expect(moveUp?.position == 2)
    #expect(QueueReorder.reorderedIds(applying: moveUp!, to: ids) == ["q1", "q3", "q2", "q4"])

    let dragEarlier = QueueReorder.plan(.moveToIndex(0), for: "q3", in: ids, features: supported)
    #expect(dragEarlier == QueueMovePlan(itemId: "q3", beforeItemId: "q1", destinationIndex: 0))
    #expect(dragEarlier?.position == 1)
    #expect(QueueReorder.reorderedIds(applying: dragEarlier!, to: ids) == ["q3", "q1", "q2", "q4"])

    let moveToFront = QueueReorder.plan(.moveToFront, for: "q4", in: ids, features: supported)
    #expect(moveToFront == QueueMovePlan(itemId: "q4", beforeItemId: "q1", destinationIndex: 0))
    #expect(moveToFront?.position == 1)
    #expect(QueueReorder.reorderedIds(applying: moveToFront!, to: ids) == ["q4", "q1", "q2", "q3"])
  }

  @Test func movesLaterWithoutReachingEnd() {
    let ids = ["q1", "q2", "q3", "q4"]

    // Moving q1 down one slot places it before q3 (not before q2, which would be a no-op).
    let moveDown = QueueReorder.plan(.moveDown, for: "q1", in: ids, features: supported)
    #expect(moveDown == QueueMovePlan(itemId: "q1", beforeItemId: "q3", destinationIndex: 1))
    #expect(moveDown?.position == 2)
    #expect(QueueReorder.reorderedIds(applying: moveDown!, to: ids) == ["q2", "q1", "q3", "q4"])

    let dragLater = QueueReorder.plan(.moveToIndex(2), for: "q1", in: ids, features: supported)
    #expect(dragLater == QueueMovePlan(itemId: "q1", beforeItemId: "q4", destinationIndex: 2))
    #expect(dragLater?.position == 3)
    #expect(QueueReorder.reorderedIds(applying: dragLater!, to: ids) == ["q2", "q3", "q1", "q4"])
  }

  @Test func movesToEndWithNilBeforeItemId() {
    let ids = ["q1", "q2", "q3", "q4"]

    let moveDownToEnd = QueueReorder.plan(.moveDown, for: "q3", in: ids, features: supported)
    #expect(moveDownToEnd == QueueMovePlan(itemId: "q3", beforeItemId: nil, destinationIndex: 3))
    #expect(moveDownToEnd?.position == 4)
    #expect(QueueReorder.reorderedIds(applying: moveDownToEnd!, to: ids) == ["q1", "q2", "q4", "q3"])

    let dragFrontToEnd = QueueReorder.plan(.moveToIndex(3), for: "q1", in: ids, features: supported)
    #expect(dragFrontToEnd == QueueMovePlan(itemId: "q1", beforeItemId: nil, destinationIndex: 3))
    #expect(dragFrontToEnd?.position == 4)
    #expect(QueueReorder.reorderedIds(applying: dragFrontToEnd!, to: ids) == ["q2", "q3", "q4", "q1"])

    // Out-of-bounds target index clamps to the last slot.
    let clamped = QueueReorder.plan(.moveToIndex(99), for: "q2", in: ids, features: supported)
    #expect(clamped == QueueMovePlan(itemId: "q2", beforeItemId: nil, destinationIndex: 3))
  }

  @Test func returnsNilForBoundaryNoOpsAndSingleItemQueue() {
    let ids = ["q1", "q2", "q3"]
    #expect(QueueReorder.plan(.moveUp, for: "q1", in: ids, features: supported) == nil)
    #expect(QueueReorder.plan(.moveToFront, for: "q1", in: ids, features: supported) == nil)
    #expect(QueueReorder.plan(.moveDown, for: "q3", in: ids, features: supported) == nil)
    #expect(QueueReorder.plan(.moveToIndex(1), for: "q2", in: ids, features: supported) == nil)
    #expect(QueueReorder.plan(.moveUp, for: "missing", in: ids, features: supported) == nil)

    let single = [prompt("q1")]
    #expect(!QueueReorder.canReorder(queue: single, features: supported))
    #expect(QueueReorder.plan(.moveUp, for: "q1", in: single, features: supported) == nil)
    #expect(QueueReorder.plan(.moveDown, for: "q1", in: single, features: supported) == nil)
    #expect(QueueReorder.plan(.moveToFront, for: "q1", in: single, features: supported) == nil)
    #expect(QueueReorder.plan(.moveToIndex(0), for: "q1", in: single, features: supported) == nil)
    #expect(!QueueReorder.canReorder(queue: [], features: supported))
  }

  @Test func requiresQueueReorderFeatureCapability() {
    let queue = [prompt("q1"), prompt("q2"), prompt("q3")]

    #expect(!QueueReorder.isSupported(features: []))
    #expect(!QueueReorder.isSupported(features: [sessionListDeltaFeature, dataLaneFeature]))
    #expect(!QueueReorder.canReorder(queue: queue, features: []))
    #expect(!QueueReorder.canReorder(queue: queue, features: [sessionListDeltaFeature]))
    #expect(QueueReorder.plan(.moveUp, for: "q2", in: queue, features: []) == nil)
    #expect(QueueReorder.plan(.moveDown, for: "q1", in: queue, features: [dataLaneFeature]) == nil)
    #expect(QueueReorder.plan(.moveToFront, for: "q3", in: queue, features: []) == nil)
    #expect(QueueReorder.plan(.moveToIndex(0), for: "q3", in: queue, features: []) == nil)

    #expect(QueueReorder.feature == "queue-reorder")
    #expect(QueueReorder.isSupported(features: supported))
    #expect(QueueReorder.canReorder(queue: queue, features: supported))
  }

  @Test func ignoresOptimisticPendingItemsAsSourceOrTarget() {
    let pendingId = "\(PendingQueuedPrompt.idPrefix)1"

    // One confirmed item + one optimistic pending item cannot be reordered on the host.
    let oneConfirmed = ["q1", pendingId]
    #expect(!QueueReorder.canReorder(itemIds: oneConfirmed, features: supported))
    #expect(QueueReorder.plan(.moveDown, for: "q1", in: oneConfirmed, features: supported) == nil)
    #expect(QueueReorder.plan(.moveUp, for: pendingId, in: oneConfirmed, features: supported) == nil)

    // Two confirmed items + trailing optimistic pending item: moving q1 after q2 uses nil beforeItemId
    // and keeps the pending item at the tail.
    let twoConfirmed = ["q1", "q2", pendingId]
    #expect(QueueReorder.canReorder(itemIds: twoConfirmed, features: supported))
    #expect(QueueReorder.plan(.moveUp, for: pendingId, in: twoConfirmed, features: supported) == nil)
    let moveToEnd = QueueReorder.plan(.moveDown, for: "q1", in: twoConfirmed, features: supported)
    #expect(moveToEnd == QueueMovePlan(itemId: "q1", beforeItemId: nil, destinationIndex: 1))
    #expect(QueueReorder.reorderedIds(applying: moveToEnd!, to: twoConfirmed) == ["q2", "q1", pendingId])
  }

  @Test func applyingOptimisticOrderPreservesNewItemsAndDropsRemovedOnes() {
    let hostQueue = [prompt("q1"), prompt("q2"), prompt("q3"), prompt("q4")]
    let reordered = QueueReorder.applyingOrder(["q3", "removed", "q1"], to: hostQueue)
    #expect(reordered.map(\.id) == ["q3", "q1", "q2", "q4"])
  }

  @Test func computesBottomUpPeriscopeDragTargetAndPreviewIndices() {
    // Card at index 2 dragged downward (+88pt across two 44pt rows) moves to front (index 0).
    #expect(QueueReorder.dragTargetIndex(from: 2, translationY: 88, rowStep: 44, count: 4) == 0)
    // Card at index 0 dragged upward (-132pt across three rows) moves to end (index 3).
    #expect(QueueReorder.dragTargetIndex(from: 0, translationY: -132, rowStep: 44, count: 4) == 3)
    // Overshoot clamps cleanly within bounds.
    #expect(QueueReorder.dragTargetIndex(from: 1, translationY: 500, rowStep: 44, count: 4) == 0)
    #expect(QueueReorder.dragTargetIndex(from: 1, translationY: -500, rowStep: 44, count: 4) == 3)

    // Preview slots when dragging index 2 to target 0: [0->1, 1->2, 2->0, 3->3].
    #expect((0..<4).map { QueueReorder.previewIndex(for: $0, draggingIndex: 2, targetIndex: 0) } == [1, 2, 0, 3])
    // Preview slots when dragging index 0 to target 2: [0->2, 1->0, 2->1, 3->3].
    #expect((0..<4).map { QueueReorder.previewIndex(for: $0, draggingIndex: 0, targetIndex: 2) } == [2, 0, 1, 3])
  }

  @Test func optimisticOrderClearsOnHostUpdateAndNeverResurrectsWhenPriorOrderReturns() {
    let initial = [prompt("q1"), prompt("q2"), prompt("q3")]
    let moved = [prompt("q1"), prompt("q3"), prompt("q2")]
    let plan = QueueReorder.plan(.moveUp, for: "q3", in: initial, features: supported)!

    var optimistic = OptimisticQueueReorder()
    let token = optimistic.begin(
      sessionId: "s1",
      hostQueueIds: ["q1", "q2", "q3"],
      displayedIds: ["q1", "q2", "q3"],
      plan: plan
    )
    // While the host queue still equals the baseline, the optimistic order overlays cleanly.
    #expect(optimistic.applying(to: initial, sessionId: "s1").map(\.id) == ["q1", "q3", "q2"])

    // Once the host pushes the updated order, reconciliation clears the optimistic state.
    let reconciledMoved = optimistic.reconcile(sessionId: "s1", hostQueueIds: ["q1", "q3", "q2"])
    #expect(reconciledMoved)
    #expect(!optimistic.isActive)
    #expect(optimistic.applying(to: moved, sessionId: "s1").map(\.id) == ["q1", "q3", "q2"])

    // Even when the RPC finishes with moved: true afterward and another client later restores
    // [q1, q2, q3], the old optimistic order must stay cleared and never resurrect.
    _ = optimistic.finish(token: token, moved: true, sessionId: "s1", currentHostQueueIds: ["q1", "q3", "q2"])
    #expect(optimistic.applying(to: initial, sessionId: "s1").map(\.id) == ["q1", "q2", "q3"])
  }

  @Test func optimisticOrderClearsOnSessionChangeMovedFalseAndIgnoresStaleTokens() {
    let initial = [prompt("q1"), prompt("q2"), prompt("q3")]
    let plan1 = QueueReorder.plan(.moveUp, for: "q3", in: initial, features: supported)!

    var optimistic = OptimisticQueueReorder()
    let token1 = optimistic.begin(
      sessionId: "s1",
      hostQueueIds: ["q1", "q2", "q3"],
      displayedIds: ["q1", "q2", "q3"],
      plan: plan1
    )
    // Switching sessions clears the pending optimistic order.
    let clearedOnSessionSwitch = optimistic.reconcile(sessionId: "s2", hostQueueIds: ["q1", "q2", "q3"])
    #expect(clearedOnSessionSwitch)
    #expect(!optimistic.isActive)

    // Chained rapid moves: stale token completion does not clobber the newer optimistic order.
    let tokenA = optimistic.begin(
      sessionId: "s1",
      hostQueueIds: ["q1", "q2", "q3"],
      displayedIds: ["q1", "q2", "q3"],
      plan: plan1
    )
    let afterA = optimistic.applying(to: initial, sessionId: "s1")
    #expect(afterA.map(\.id) == ["q1", "q3", "q2"])
    let plan2 = QueueReorder.plan(.moveUp, for: "q3", in: afterA, features: supported)!
    let tokenB = optimistic.begin(
      sessionId: "s1",
      hostQueueIds: ["q1", "q2", "q3"],
      displayedIds: afterA.map(\.id),
      plan: plan2
    )
    #expect(optimistic.applying(to: initial, sessionId: "s1").map(\.id) == ["q3", "q1", "q2"])

    let ignoredStale = optimistic.finish(
      token: tokenA, moved: false, sessionId: "s1", currentHostQueueIds: ["q1", "q2", "q3"]
    )
    #expect(!ignoredStale)
    #expect(optimistic.isActive)

    // Matching token returning moved: false clears immediately back to host order.
    let clearedOnMovedFalse = optimistic.finish(
      token: tokenB, moved: false, sessionId: "s1", currentHostQueueIds: ["q1", "q2", "q3"]
    )
    #expect(clearedOnMovedFalse)
    #expect(!optimistic.isActive)
    #expect(optimistic.applying(to: initial, sessionId: "s1").map(\.id) == ["q1", "q2", "q3"])
    _ = token1
  }

  @Test func dragSessionEndsImmediatelyWhenDraggedItemIsDispatchedOrRemovedMidDrag() {
    let initial = ["q1", "q2", "q3"]
    let started = QueueDragSession.begin(itemId: "q1", in: initial, features: supported)!
    let dragging = started.updated(translationY: -44, in: initial)!.session
    #expect(dragging.targetIndex == 1)

    // Host dispatches or unqueues q1 while queue still has >= 2 items ([q2, q3]).
    #expect(dragging.reconciled(with: ["q2", "q3"], features: supported) == nil)
    #expect(dragging.commitPlan(in: ["q2", "q3"], features: supported) == nil)
    // Also cancels if queue shrinks to 1 item or capability disappears.
    #expect(dragging.reconciled(with: ["q1"], features: supported) == nil)
    #expect(dragging.reconciled(with: initial, features: []) == nil)
  }

  @Test func dropCannotRetargetAnUnchangedFingerAfterQueueRefreshOrLock() throws {
    let ids = ["first", "second", "third"]
    let start = try #require(QueueDragSession.begin(itemId: "second", in: ids, features: supported))
    let drag = try #require(start.updated(translationY: 44, in: ids)?.session)
    #expect(
      drag.commitPlan(in: ids, features: supported)
        == QueueMovePlan(itemId: "second", beforeItemId: "first", destinationIndex: 0)
    )

    // A refresh can reach the model before the view has cancelled its lift.
    let refreshed = ["third", "second", "first"]
    #expect(drag.commitPlan(in: refreshed, features: supported) == nil)
    #expect(drag.commitPlan(in: ids, features: supported, lockedItemIds: ["third"]) == nil)
  }

  @Test func dragSessionRecomputesTargetAndBeforeItemIdWhenSiblingsMutateMidDrag() {
    // 1. Sibling reordered while pointer stays stationary:
    // Queue [q1, q2, q3, q4]; user drags q1 upward by -44pt to slot 1 (between q2 and q3).
    let initial = ["q1", "q2", "q3", "q4"]
    let started = QueueDragSession.begin(itemId: "q1", in: initial, features: supported)!
    let dragging = started.updated(translationY: -44, in: initial)!.session
    #expect(dragging.startIndex == 0 && dragging.targetIndex == 1)

    // Another client moves q3 to the end -> [q1, q2, q4, q3].
    let siblingReordered = ["q1", "q2", "q4", "q3"]
    let reconciledReorder = dragging.reconciled(with: siblingReordered, features: supported)!
    #expect(reconciledReorder.startIndex == 0 && reconciledReorder.targetIndex == 1)
    // Committing against live queue resolves beforeItemId == "q4" (not stale "q3").
    let planAfterSiblingReorder = reconciledReorder.commitPlan(in: siblingReordered, features: supported)
    #expect(planAfterSiblingReorder == QueueMovePlan(itemId: "q1", beforeItemId: "q4", destinationIndex: 1))

    // 2. Sibling removed while pointer stays stationary:
    // User drags q1 upward by -88pt to slot 2; q2 is removed -> [q1, q3, q4] (3 items).
    let draggingFurther = started.updated(translationY: -88, in: initial)!.session
    let siblingRemoved = ["q1", "q3", "q4"]
    let reconciledRemove = draggingFurther.reconciled(with: siblingRemoved, features: supported)!
    #expect(reconciledRemove.startIndex == 0 && reconciledRemove.targetIndex == 2)
    // Slot 2 in a 3-item queue is now the end -> beforeItemId == nil.
    let planAfterSiblingRemove = reconciledRemove.commitPlan(in: siblingRemoved, features: supported)
    #expect(planAfterSiblingRemove == QueueMovePlan(itemId: "q1", beforeItemId: nil, destinationIndex: 2))

    // 3. Head item dispatched while dragging a later item:
    // User drags q4 (index 3) downward +88pt -> target 1; q1 drains -> [q2, q3, q4], q4 is now index 2,
    // +88pt from index 2 resolves target 0 (front, before q2).
    let dragTail = QueueDragSession.begin(itemId: "q4", in: initial, features: supported)!
      .updated(translationY: 88, in: initial)!.session
    let headDrained = ["q2", "q3", "q4"]
    let reconciledDrain = dragTail.reconciled(with: headDrained, features: supported)!
    #expect(reconciledDrain.startIndex == 2 && reconciledDrain.targetIndex == 0)
    #expect(
      reconciledDrain.commitPlan(in: headDrained, features: supported)
        == QueueMovePlan(itemId: "q4", beforeItemId: "q2", destinationIndex: 0)
    )

    // 4. Sibling reorder makes current drop a no-op -> commitPlan returns nil.
    let dragLastUp = QueueDragSession.begin(itemId: "q3", in: ["q1", "q2", "q3"], features: supported)!
      .updated(translationY: 44, in: ["q1", "q2", "q3"])!.session
    let alreadyAtFront = ["q3", "q1", "q2"]
    let reconciledNoOp = dragLastUp.reconciled(with: alreadyAtFront, features: supported)!
    #expect(reconciledNoOp.startIndex == 0 && reconciledNoOp.targetIndex == 0)
    #expect(reconciledNoOp.commitPlan(in: alreadyAtFront, features: supported) == nil)
  }

  @Test func protectsLockedSendingOrEditingItemFromMovingOrBeingCrossed() {
    let ids = ["q1", "q2", "q3", "q4"]

    // Locked middle item q2: q2 itself cannot move, and neither q1 nor q3/q4 can cross q2.
    let midLocked: Set<String> = ["q2"]
    #expect(!QueueReorder.canReorderItem("q2", in: ids, features: supported, lockedItemIds: midLocked))
    #expect(!QueueReorder.canReorderItem("q1", in: ids, features: supported, lockedItemIds: midLocked))
    #expect(QueueReorder.canReorderItem("q3", in: ids, features: supported, lockedItemIds: midLocked))
    #expect(QueueReorder.canReorderItem("q4", in: ids, features: supported, lockedItemIds: midLocked))
    #expect(QueueReorder.plan(.moveUp, for: "q2", in: ids, features: supported, lockedItemIds: midLocked) == nil)
    #expect(QueueReorder.plan(.moveDown, for: "q2", in: ids, features: supported, lockedItemIds: midLocked) == nil)
    #expect(QueueReorder.plan(.moveDown, for: "q1", in: ids, features: supported, lockedItemIds: midLocked) == nil)
    #expect(QueueReorder.plan(.moveUp, for: "q3", in: ids, features: supported, lockedItemIds: midLocked) == nil)
    #expect(QueueReorder.plan(.moveToFront, for: "q3", in: ids, features: supported, lockedItemIds: midLocked) == nil)
    #expect(
      QueueReorder.plan(.moveToIndex(0), for: "q4", in: ids, features: supported, lockedItemIds: midLocked) == nil)

    // Siblings on the unlocked side of q2 can still reorder without crossing q2.
    let unlockedMove = QueueReorder.plan(.moveUp, for: "q4", in: ids, features: supported, lockedItemIds: midLocked)
    #expect(unlockedMove == QueueMovePlan(itemId: "q4", beforeItemId: "q3", destinationIndex: 2))

    // In [q1, q2(locked), q3], no legal move exists at all.
    #expect(!QueueReorder.canReorder(itemIds: ["q1", "q2", "q3"], features: supported, lockedItemIds: ["q2"]))
    #expect(!QueueReorder.canReorder(itemIds: ["q1", "q2"], features: supported, lockedItemIds: ["q1"]))

    // Locked head item q1 in [q1, q2, q3]: drag on q3 clamps to slot 1 (never crosses q1).
    let headLocked: Set<String> = ["q1"]
    #expect(
      QueueDragSession.begin(itemId: "q1", in: ["q1", "q2", "q3"], features: supported, lockedItemIds: headLocked)
        == nil)
    let dragQ3 = QueueDragSession.begin(
      itemId: "q3", in: ["q1", "q2", "q3"], features: supported, lockedItemIds: headLocked)!
    let draggedPastHead = dragQ3.updated(translationY: 120, in: ["q1", "q2", "q3"], lockedItemIds: headLocked)!.session
    #expect(draggedPastHead.targetIndex == 1)
    #expect(
      draggedPastHead.commitPlan(in: ["q1", "q2", "q3"], features: supported, lockedItemIds: headLocked)
        == QueueMovePlan(itemId: "q3", beforeItemId: "q2", destinationIndex: 1)
    )

    // If the dragged item itself becomes locked mid-drag, reconciliation cancels immediately.
    #expect(draggedPastHead.reconciled(with: ["q1", "q2", "q3"], features: supported, lockedItemIds: ["q3"]) == nil)
    #expect(draggedPastHead.commitPlan(in: ["q1", "q2", "q3"], features: supported, lockedItemIds: ["q3"]) == nil)
  }

  @Test func reorderedIdsDoesNotMoveToEndWhenNonNilBeforeItemIdIsMissing() {
    let liveIds = ["q1", "q2", "q4"]
    let stalePlan = QueueMovePlan(itemId: "q1", beforeItemId: "q3", destinationIndex: 1)
    // Missing non-nil beforeItemId must leave order unchanged rather than appending q1 at the end.
    #expect(QueueReorder.reorderedIds(applying: stalePlan, to: liveIds) == liveIds)
  }

  @Test func visualPreviewOrderPinsMidQueueOptimisticPendingItems() {
    let pendingId = "\(PendingQueuedPrompt.idPrefix)1"
    let ids = ["q1", "q2", pendingId, "auto-report"]
    // Moving confirmed auto-report (movable index 2) to movable index 0 leaves pendingId at slot 2.
    let preview = QueueReorder.visualPreviewOrder(in: ids, draggingItemId: "auto-report", targetMovableIndex: 0)
    #expect(preview == ["auto-report", "q1", pendingId, "q2"])
  }

  @Test func rowHoldAndDirectHandleOwnTheWholeDragEvenAfterChangingDirection() throws {
    let ids = ["first", "second"]
    for start in [QueueRowGesture.Start.hold, .handle] {
      var gesture = QueueRowGesture()
      let tokenClaim = gesture.begin(start, itemId: "second", dx: 0, dy: 0, canReorder: true, canRemove: true)
      let token = try #require(tokenClaim)
      #expect(gesture.owner == .reorder)
      let conflict = gesture.begin(.pan, itemId: "second", dx: -120, dy: 2, canReorder: true, canRemove: true)
      #expect(conflict == nil)
      let drag = try #require(QueueDragSession.begin(itemId: "second", in: ids, features: supported))
      let preview = try #require(drag.updated(translationY: 44, in: ids)?.session)
      let result = gesture.finish(token: token, dx: -120, dy: 44)
      #expect(result == .drop)
      #expect(preview.commitPlan(in: ids, features: supported)?.beforeItemId == "first")
      let duplicate = gesture.finish(token: token, dx: 0, dy: 44)
      #expect(duplicate == nil)
    }
  }

  @Test func quickPanScrollsOrSwipesWithoutLiftingAndCannotSwitchAxis() throws {
    var gesture = QueueRowGesture()
    let verticalClaim = gesture.begin(.pan, itemId: "second", dx: 2, dy: 14, canReorder: true, canRemove: true)
    let vertical = try #require(verticalClaim)
    #expect(gesture.owner == .stack)
    let turned = gesture.finish(token: vertical, dx: -120, dy: 14)
    #expect(turned == nil)
    let swipeClaim = gesture.begin(.pan, itemId: "second", dx: -16, dy: 1, canReorder: true, canRemove: true)
    let swipe = try #require(swipeClaim)
    #expect(gesture.owner == .swipe)
    let remove = gesture.finish(token: swipe, dx: -100, dy: 4)
    #expect(remove == .remove)
    let scrollClaim = gesture.begin(.pan, itemId: "second", dx: 1, dy: 12, canReorder: true, canRemove: true)
    let scroll = try #require(scrollClaim)
    let settle = gesture.finish(token: scroll, dx: 0, dy: 90)
    #expect(settle == .stack)
  }

  @Test func quickPanCanFirstShowItsDirectionAtRelease() throws {
    for (dx, dy) in [(0.0, 0.0), (9.0, 10.0)] {
      var gesture = QueueRowGesture()
      let claim = gesture.begin(.pan, itemId: "third", dx: dx, dy: dy, canReorder: true, canRemove: true)
      let token = try #require(claim)
      let lift = gesture.begin(.hold, itemId: "third", dx: 0, dy: 0, canReorder: true, canRemove: true)
      #expect(lift == nil)
      let result = gesture.finish(token: token, dx: 0, dy: 86)
      #expect(result == .stack)
      #expect(!gesture.owns(token))
    }
  }

  @Test func delayedPanDirectionCannotSwitchOrSurviveCancellation() throws {
    var gesture = QueueRowGesture()
    for canRemove in [true, false] {
      let claim = gesture.begin(.pan, itemId: "q3", dx: 0, dy: 0, canReorder: true, canRemove: canRemove)
      let token = try #require(claim)
      let scroll = gesture.update(token: token, dx: 0, dy: 20)
      #expect(scroll == .stack)
      let turn = gesture.finish(token: token, dx: -122, dy: 20)
      #expect(turn == nil)

      let next = gesture.begin(.pan, itemId: "q3", dx: 0, dy: 0, canReorder: true, canRemove: canRemove)
      let current = try #require(next)
      let stale = gesture.update(token: token, dx: 0, dy: 46)
      #expect(stale == nil)
      let swipe = gesture.finish(token: current, dx: -122, dy: 0)
      #expect(swipe == (canRemove ? .remove : nil))
    }
    let claim = gesture.begin(.pan, itemId: "q3", dx: 0, dy: 0, canReorder: true, canRemove: true)
    let token = try #require(claim)
    gesture.cancel()
    let late = gesture.finish(token: token, dx: -122, dy: 0)
    #expect(late == nil)
  }

  @Test func lastDragSampleCanCrossOrReturnWithoutRetargetingAStalePreview() throws {
    let ids = ["first", "second", "third"]
    let drag = try #require(QueueDragSession.begin(itemId: "second", in: ids, features: supported))
    let drop = try #require(drag.ending(translationY: 46))
    #expect(drop.commitPlan(in: ids, features: supported)?.beforeItemId == "first")
    #expect(drop.commitPlan(in: ids.reversed(), features: supported) == nil)
    #expect(drop.commitPlan(in: ids, features: supported, lockedItemIds: ["third"]) == nil)
    let returned = try #require(drop.ending(translationY: 0))
    #expect(returned.commitPlan(in: ids, features: supported) == nil)
  }

  @Test func cancelledLiftCannotFinishOrTakeOverANewTouch() throws {
    var gesture = QueueRowGesture()
    let oldClaim = gesture.begin(.hold, itemId: "second", dx: 0, dy: 0, canReorder: true, canRemove: true)
    let old = try #require(oldClaim)
    gesture.cancel()
    #expect(gesture.owner == nil)
    let currentClaim = gesture.begin(.pan, itemId: "first", dx: 0, dy: -14, canReorder: true, canRemove: true)
    let current = try #require(currentClaim)
    let stale = gesture.finish(token: old, dx: -120, dy: 0)
    #expect(stale == nil)
    #expect(gesture.itemId == "first")
    let fresh = gesture.finish(token: current, dx: 0, dy: -44)
    #expect(fresh == .stack)
    for start in [QueueRowGesture.Start.hold, .handle, .pan] {
      let denied = gesture.begin(start, itemId: "pending", dx: -22, dy: 0, canReorder: false, canRemove: false)
      #expect(denied == nil)
    }
  }

  @Test func stackGestureLatchPreventsCollapseOrScrollHijackDuringAndAfterReorderDrag() {
    // 1. Downward reorder drop: handle claims touch, stack gesture starts simultaneously, handle
    // ends first (setting reorderActive = false), then stack onEnded fires on the same touch.
    var latch = QueueStackGestureLatch()
    let gen1 = latch.claimForReorder()
    let stackMid = latch.beginOrContinueStackDrag(reorderActive: true)
    #expect(!stackMid)
    let stackOnDrop = latch.finishStackDrag(reorderActive: false)
    #expect(!stackOnDrop)
    latch.releaseReorderClaimIfIdle(generation: gen1, reorderActive: false)

    // 2. Subsequent normal stack swipe without reorder succeeds.
    let normalStart = latch.beginOrContinueStackDrag(reorderActive: false)
    #expect(normalStart)
    let normalEnd = latch.finishStackDrag(reorderActive: false)
    #expect(normalEnd)

    // 3. Mid-drag cancellation while finger stays down: reorderActive flips false mid-touch,
    // stack gesture must still be blocked for the rest of that touch.
    _ = latch.claimForReorder()
    let blockedWhileDragging = latch.beginOrContinueStackDrag(reorderActive: true)
    #expect(!blockedWhileDragging)
    let stillBlockedAfterCancel = latch.beginOrContinueStackDrag(reorderActive: false)
    #expect(!stillBlockedAfterCancel)
    let blockedOnTouchUp = latch.finishStackDrag(reorderActive: false)
    #expect(!blockedOnTouchUp)

    // 4. Short handle drag (<10pt so stack gesture never runs): deferred release clears claim so
    // the next normal swipe still works.
    let shortGen = latch.claimForReorder()
    latch.releaseReorderClaimIfIdle(generation: shortGen, reorderActive: false)
    let nextSwipeStart = latch.beginOrContinueStackDrag(reorderActive: false)
    #expect(nextSwipeStart)
    let nextSwipeEnd = latch.finishStackDrag(reorderActive: false)
    #expect(nextSwipeEnd)
  }
}

@Suite struct QueueReorderRequestTests {
  @Test func encodesMoveQueuedWithBeforeItemIdAndDecodesMovedTrue() async throws {
    let channel = CallRecorder(["sessions.moveQueued": ["moved": true]])
    let client = HostClient(channel: channel)

    let result = try await client.moveQueued("s1", itemId: "q3", beforeItemId: "q1")
    #expect(result == MoveQueuedResult(moved: true))
    #expect(channel.requests.count == 1)
    #expect(channel.last?.method == "sessions.moveQueued")
    #expect(channel.last?.params == ["sessionId": "s1", "itemId": "q3", "beforeItemId": "q1"])
  }

  @Test func encodesMoveQueuedToEndWithExplicitNullBeforeItemIdAndDecodesMovedFalse() async throws {
    let channel = CallRecorder(["sessions.moveQueued": ["moved": false]])
    let client = HostClient(channel: channel)

    let result = try await client.moveQueued("s1", itemId: "q1", beforeItemId: nil)
    #expect(result == MoveQueuedResult(moved: false))
    #expect(channel.last?.method == "sessions.moveQueued")
    #expect(channel.last?.params == ["sessionId": "s1", "itemId": "q1", "beforeItemId": .null])
    // Ensure `beforeItemId` is explicitly present as JSON null, not omitted.
    if case .object(let obj)? = channel.last?.params {
      #expect(obj["beforeItemId"] == .null)
    } else {
      Issue.record("Expected object params for sessions.moveQueued")
    }
  }

  @Test func sampleChannelTreatsMoveQueuedAsMutatingAction() {
    #expect(SampleChannel.acts("sessions.moveQueued"))
  }
}
