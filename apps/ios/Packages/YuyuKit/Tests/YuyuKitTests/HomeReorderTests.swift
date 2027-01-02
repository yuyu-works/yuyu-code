import Foundation
import Testing

@testable import YuyuKit

@Suite struct HomeReorderTests {
  private struct Example: Decodable {
    let name: String
    let input: Input
    let want: [String]?
  }

  private struct Input: Decodable {
    let shown: [String]
    let follows: [String: String]?
    let saved: [String]?
    let moved: String
    let prev: String?
    let next: String?
  }

  @Test(arguments: 0..<14)
  func reorderCases(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "home-reorder-cases", withExtension: "json", subdirectory: "Resources"))
    let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: url))
    try #require(examples.count == 14)
    let example = examples[index]
    let got = HomeReorder.reorder(
      shown: example.input.shown,
      follows: example.input.follows ?? [:],
      saved: example.input.saved,
      moved: example.input.moved,
      prev: example.input.prev,
      next: example.input.next
    )
    #expect(got == example.want, "\(example.name)")
  }

  @Test func blocksProjectDragOutsideCustomSort() {
    #expect(
      HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: false, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: false, filtered: false, readOnly: false, archived: false, connected: true,
        across: true, movable: false, peerCount: 3))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: true, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: false,
        across: false, movable: true, peerCount: 2))
    #expect(
      !HomeReorder.canDragProject(
        customSort: true, filtered: false, readOnly: false, archived: false, connected: true,
        across: false, movable: true, peerCount: 1))
  }

  @Test func blocksDragWhenOfflineReadingReadOnlyFilteredArchivedOrLegacy() {
    #expect(
      HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: false, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: true, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: true, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: true, archived: false,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: true,
        hasSessionSort: true, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: false, movableCount: 2))
    #expect(
      !HomeReorder.canDragProjectRows(
        connected: true, readingLists: false, readOnly: false, filtered: false, archived: false,
        hasSessionSort: true, movableCount: 1))
  }

  private actor RecordingChannel: HostChannel {
    struct Call: Equatable, Sendable {
      let method: String
      let params: JSONValue
    }

    var calls: [Call] = []
    var failNext = false

    func setFailNext(_ fail: Bool) { failNext = fail }

    func recordedCalls() -> [Call] { calls }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      calls.append(Call(method: method, params: params))
      if failNext {
        failNext = false
        throw HostRequestError(code: "internal", message: "refused")
      }
      return .null
    }

    nonisolated func messages() -> AsyncStream<ChannelMessage> {
      AsyncStream { $0.finish() }
    }
  }

  @Test func dragEmitsSingleCommitOnDropOnly() async throws {
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)
    let shown = ["a", "b", "c", "d", "e"]

    var session = HomeDragSession()
    session.begin(scope: "session:p1", id: "e", ids: shown)
    // Hovering across 4 rows mutates only liveOrder and sends zero requests.
    let h1 = session.hover(scope: "session:p1", source: "e", over: "d", currentIds: shown)
    let h2 = session.hover(scope: "session:p1", source: "e", over: "c", currentIds: shown)
    let h3 = session.hover(scope: "session:p1", source: "e", over: "b", currentIds: shown)
    let h4 = session.hover(scope: "session:p1", source: "e", over: "a", currentIds: shown)
    #expect(h1 && h2 && h3 && h4)
    #expect(session.liveOrder == ["e", "a", "b", "c", "d"])
    let beforeDrop = await channel.recordedCalls()
    #expect(beforeDrop.isEmpty)

    let dropped = session.end(scope: "session:p1", id: "e")
    let commit = try #require(dropped)
    let anchors = try #require(
      HomeReorder.resolveDropAnchors(finalOrder: commit.finalOrder, moved: commit.moved, latestIds: shown))
    let order = try #require(
      HomeReorder.reorder(shown: shown, moved: commit.moved, prev: anchors.prev, next: anchors.next))
    try await client.setSessionSort(.custom, for: .project("/p"), order: order)

    let afterDrop = await channel.recordedCalls()
    #expect(afterDrop.count == 1)
    #expect(afterDrop[0].method == "projects.setSessionSort")
    #expect(
      afterDrop[0].params
        == .object([
          "sort": .string("custom"),
          "path": .string("/p"),
          "order": .array([.string("e"), .string("a"), .string("b"), .string("c"), .string("d")]),
        ]))

    // A second end call or dragging away and back to the original slot emits nothing.
    let duplicateEnd = session.end(scope: "session:p1", id: "e")
    #expect(duplicateEnd == nil)
    session.begin(scope: "session:p1", id: "b", ids: shown)
    let movedAway = session.hover(scope: "session:p1", source: "b", over: "c", currentIds: shown)
    let movedBack = session.hover(scope: "session:p1", source: "b", over: "c", currentIds: shown)
    #expect(movedAway && movedBack)
    let backToOrigin = session.end(scope: "session:p1", id: "b")
    #expect(backToOrigin == nil)
  }

  @Test func dropInGapOrOutsideListCommitsWhileExplicitCancelDiscards() throws {
    let shown = ["a", "b", "c", "d"]
    var session = HomeDragSession()
    session.begin(scope: "session:p1", id: "a", ids: shown)
    _ = session.hover(scope: "session:p1", source: "a", over: "b", currentIds: shown)
    _ = session.hover(scope: "session:p1", source: "a", over: "c", currentIds: shown)
    // Releasing over an inter-card gap, footer, tab bar, or nav bar (even if UIKit reports `.cancel`)
    // commits the last yielded order as long as we did not explicitly call `cancel()`.
    let ended = session.end(scope: "session:p1", id: "a")
    let commit = try #require(ended)
    #expect(commit.finalOrder == ["b", "c", "a", "d"])
    let anchors = try #require(
      HomeReorder.resolveDropAnchors(finalOrder: commit.finalOrder, moved: commit.moved, latestIds: shown))
    let order = HomeReorder.reorder(shown: shown, moved: commit.moved, prev: anchors.prev, next: anchors.next)
    #expect(order == ["b", "c", "a", "d"])

    // Explicit `cancel()` (backgrounding, disconnect, leaving Home, filter change) discards the drag,
    // so a subsequent UIKit `didEndWith` callback emits nothing.
    session.begin(scope: "session:p1", id: "a", ids: shown)
    _ = session.hover(scope: "session:p1", source: "a", over: "d", currentIds: shown)
    session.cancel()
    let afterCancel = session.end(scope: "session:p1", id: "a")
    #expect(afterCancel == nil)

    // Incoming call or lock screen where `didEndWith` arrives while the app is no longer in the
    // active foreground clears the drag state and discards the in-flight order without committing.
    session.begin(scope: "session:p1", id: "a", ids: shown)
    _ = session.hover(scope: "session:p1", source: "a", over: "d", currentIds: shown)
    let inactiveEnd = session.end(scope: "session:p1", id: "a", isForegroundActive: false)
    #expect(inactiveEnd == nil)
    #expect(!session.isDragging)
  }

  @Test func sessionSortFailureRollsBackCacheWithoutClobberingNewerOrder() async throws {
    var cache = HostCache()
    let path = "/Users/dev/app"
    cache.load(projects: [
      Project(
        path: path, name: "app", missing: false, lastOpenedAt: 100,
        order: 0, movable: true, sessionSort: .activity, sessionOrder: nil)
    ])
    let channel = RecordingChannel()
    await channel.setFailNext(true)
    let client = HostClient(channel: channel)

    let nextOrder = ["s2", "s1", "s3"]
    let saved = cache.setSessionSort(.custom, order: nextOrder, for: .project(path))
    let prior = try #require(saved)
    #expect(cache.projects[0].sessionSort == .custom)
    #expect(cache.projects[0].sessionOrder == nextOrder)

    var threw = false
    do {
      try await client.setSessionSort(.custom, for: .project(path), order: nextOrder)
    } catch {
      threw = true
      cache.restoreSessionSort(
        prior.sort, order: prior.order, for: .project(path), ifSort: .custom, ifOrder: nextOrder)
    }
    #expect(threw)
    #expect(cache.projects[0].sessionSort == .activity)
    #expect(cache.projects[0].sessionOrder == nil)

    // A concurrent newer update is not clobbered by a stale rollback.
    let saved2 = cache.setSessionSort(.custom, order: ["s2", "s1"], for: .project(path))
    let prior2 = try #require(saved2)
    _ = cache.setSessionSort(.custom, order: ["s3", "s2", "s1"], for: .project(path))
    cache.restoreSessionSort(
      prior2.sort, order: prior2.order, for: .project(path), ifSort: .custom, ifOrder: ["s2", "s1"])
    #expect(cache.projects[0].sessionOrder == ["s3", "s2", "s1"])
  }

  @Test func sessionSortUndoSendsOriginalSortAndOrderOrEmptyArray() async throws {
    var cache = HostCache()
    let path = "/Users/dev/app"
    cache.load(projects: [
      Project(
        path: path, name: "app", missing: false, lastOpenedAt: 100,
        order: 0, movable: true, sessionSort: .activity, sessionOrder: nil)
    ])
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)

    let previousSort = cache.projects[0].sessionSort ?? .activity
    let previousOrder = cache.projects[0].sessionOrder
    let draggedOrder = ["s3", "s1", "s2"]
    _ = cache.setSessionSort(.custom, order: draggedOrder, for: .project(path))
    try await client.setSessionSort(.custom, for: .project(path), order: draggedOrder)

    // Undo restores previous sort and sends empty array when there was no prior order.
    let undoOrder = previousOrder ?? []
    _ = cache.setSessionSort(previousSort, order: undoOrder, for: .project(path))
    try await client.setSessionSort(previousSort, for: .project(path), order: undoOrder)

    let calls = await channel.recordedCalls()
    #expect(calls.count == 2)
    #expect(
      calls[1].params
        == .object([
          "sort": .string("activity"),
          "path": .string(path),
          "order": .array([]),
        ]))
    #expect(cache.projects[0].sessionSort == .activity)
    #expect(cache.projects[0].sessionOrder == [])
  }

  @Test func accessibilityMoveStepsOverSessionAndWorkflowBlock() throws {
    let rows = ["s1", "w1", "s2"]
    let follows = ["w1": "s1"]

    // Moving S1 down steps over S2 as one block [s1, w1].
    let s1Down = try #require(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "s1", delta: 1))
    let afterS1Down = HomeReorder.reorder(
      shown: rows, follows: follows, moved: "s1", prev: s1Down.prev, next: s1Down.next)
    #expect(afterS1Down == ["s2", "s1", "w1"])

    // Moving S2 up steps before the whole [s1, w1] block.
    let s2Up = try #require(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "s2", delta: -1))
    let afterS2Up = HomeReorder.reorder(shown: rows, follows: follows, moved: "s2", prev: s2Up.prev, next: s2Up.next)
    #expect(afterS2Up == ["s2", "s1", "w1"])

    // Moving only the workflow row W1 up/down still works cleanly.
    let w1Up = try #require(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "w1", delta: -1))
    #expect(
      HomeReorder.reorder(shown: rows, follows: follows, moved: "w1", prev: w1Up.prev, next: w1Up.next)
        == ["w1", "s1", "s2"])
    let w1Down = try #require(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "w1", delta: 1))
    #expect(
      HomeReorder.reorder(shown: rows, follows: follows, moved: "w1", prev: w1Down.prev, next: w1Down.next)
        == ["s1", "s2", "w1"])

    #expect(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "s1", delta: -1) == nil)
    #expect(HomeReorder.accessibilityMoveAnchors(rows: rows, follows: follows, moved: "s2", delta: 1) == nil)
  }

  @Test func accessibilityMoveUpStepsLaterWorkflowAboveItsOwnSessionBlock() throws {
    // First block has two workflows attached to s1.
    let rows1 = ["s1", "w1", "w2", "s2"]
    let follows1 = ["w1": "s1", "w2": "s1"]
    let w2Up1 = try #require(
      HomeReorder.accessibilityMoveAnchors(rows: rows1, follows: follows1, moved: "w2", delta: -1))
    #expect(
      HomeReorder.reorder(shown: rows1, follows: follows1, moved: "w2", prev: w2Up1.prev, next: w2Up1.next)
        == ["w2", "s1", "w1", "s2"])

    // Middle block with three workflows attached to s1, preceded by [s0, w0].
    let rows2 = ["s0", "w0", "s1", "w1", "w2", "w3", "s2"]
    let follows2 = ["w0": "s0", "w1": "s1", "w2": "s1", "w3": "s1"]
    let w2Up2 = try #require(
      HomeReorder.accessibilityMoveAnchors(rows: rows2, follows: follows2, moved: "w2", delta: -1))
    #expect(
      HomeReorder.reorder(shown: rows2, follows: follows2, moved: "w2", prev: w2Up2.prev, next: w2Up2.next)
        == ["s0", "w0", "w2", "s1", "w1", "w3", "s2"])
    let w3Up2 = try #require(
      HomeReorder.accessibilityMoveAnchors(rows: rows2, follows: follows2, moved: "w3", delta: -1))
    #expect(
      HomeReorder.reorder(shown: rows2, follows: follows2, moved: "w3", prev: w3Up2.prev, next: w3Up2.next)
        == ["s0", "w0", "w3", "s1", "w1", "w2", "s2"])
    let w1Down2 = try #require(
      HomeReorder.accessibilityMoveAnchors(rows: rows2, follows: follows2, moved: "w1", delta: 1))
    #expect(
      HomeReorder.reorder(shown: rows2, follows: follows2, moved: "w1", prev: w1Down2.prev, next: w1Down2.next)
        == ["s0", "w0", "s1", "w2", "w3", "w1", "s2"])
    let w3Down2 = try #require(
      HomeReorder.accessibilityMoveAnchors(rows: rows2, follows: follows2, moved: "w3", delta: 1))
    #expect(
      HomeReorder.reorder(shown: rows2, follows: follows2, moved: "w3", prev: w3Down2.prev, next: w3Down2.next)
        == ["s0", "w0", "s1", "w1", "w2", "s2", "w3"])
  }

  @Test func dropWalksUpwardWhenRowAboveWasArchivedMidDrag() throws {
    // Dragged D below B -> finalOrder [a, b, d, c], then B was archived mid-drag -> latest [a, c, d].
    let anchors = try #require(
      HomeReorder.resolveDropAnchors(finalOrder: ["a", "b", "d", "c"], moved: "d", latestIds: ["a", "c", "d"]))
    #expect(anchors.prev == "a")
    #expect(anchors.next == "c")
    let order = HomeReorder.reorder(shown: ["a", "c", "d"], moved: "d", prev: anchors.prev, next: anchors.next)
    #expect(order == ["a", "d", "c"])

    // If the dragged item itself disappeared mid-drag, resolveDropAnchors returns nil.
    #expect(
      HomeReorder.resolveDropAnchors(finalOrder: ["a", "b", "d", "c"], moved: "d", latestIds: ["a", "c"]) == nil)
  }

  @Test func scrollCompensationKeepsAnchorOrGatesShortList() {
    // Long list: desired offset stays in bounds -> exact compensation, no travel gate needed.
    let exact = HomeDragCompensation.resolve(beforeRelativeY: 200, afterMinY: 320, minOffsetY: 0, maxOffsetY: 600)
    #expect(exact.targetOffsetY == 120)
    #expect(!exact.requiresFingerTravel)

    // Short list: collapsing sibling groups hits top clamp -> requires finger travel before swap.
    let clamped = HomeDragCompensation.resolve(beforeRelativeY: 350, afterMinY: 120, minOffsetY: 0, maxOffsetY: 80)
    #expect(clamped.targetOffsetY == 0)
    #expect(clamped.requiresFingerTravel)

    #expect(!HomeDragCompensation.clearedTravel(dx: 8, dy: 10, minimumDistance: 20))
    #expect(HomeDragCompensation.clearedTravel(dx: 12, dy: 16, minimumDistance: 20))
  }

  @Test func sectionSlotLocatorFindsIndexAcrossMultiSectionAndSingleSection() {
    let sections: [[HomeSectionSlot]] = [
      [HomeSectionSlot(id: "pin-b1", cellCount: 1), HomeSectionSlot(id: "pin-p1", cellCount: 4)],
      [
        HomeSectionSlot(cellCount: 1),  // gap notice
        HomeSectionSlot(id: "b1", cellCount: 1),
        HomeSectionSlot(id: "b2", cellCount: 1),
        HomeSectionSlot(id: "p1", cellCount: 1),
        HomeSectionSlot(cellCount: 2),  // pinned node (card + gap)
        HomeSectionSlot(id: "p2", cellCount: 7),  // dragged row still expanded
        HomeSectionSlot(id: "p3", cellCount: 1),
      ],
    ]
    let p2 = HomeDragAnchor.locate(in: sections, targetId: "p2")
    #expect(p2 == HomeSectionPath(section: 1, item: 6, sectionTotalItems: 14))
    let p3 = HomeDragAnchor.locate(in: sections, targetId: "p3")
    #expect(p3 == HomeSectionPath(section: 1, item: 13, sectionTotalItems: 14))
    #expect(HomeDragAnchor.locate(in: sections, targetId: "missing") == nil)
  }

  @Test func layoutCompensationIgnoresRecycledCellAndKeepsGateWhenClampedOrMissing() {
    // 1. Four expanded groups of 6 rows collapse above `p5`: `p5` moves from old item 28 to item 4.
    // Even if the old cell view was recycled and still reports stale minY = 2100, layout attributes
    // for item 4 report minY = 340 -> compensates fully to offset 40 and clears the 20pt travel gate.
    let collapsedSlots: [HomeSectionSlot] = [
      HomeSectionSlot(id: "p1", cellCount: 1),
      HomeSectionSlot(id: "p2", cellCount: 1),
      HomeSectionSlot(id: "p3", cellCount: 1),
      HomeSectionSlot(id: "p4", cellCount: 1),
      HomeSectionSlot(id: "p5", cellCount: 13),  // dragged project stays expanded
      HomeSectionSlot(id: "p6", cellCount: 1),
    ]
    let layoutFrames: [Int: Double] = [0: 0, 1: 66, 2: 132, 3: 198, 4: 340, 17: 1300]
    let fullComp = HomeDragCompensation.resolveFromLayout(
      beforeRelativeY: 300,
      slots: collapsedSlots,
      targetId: "p5",
      minOffsetY: 0,
      maxOffsetY: 1200
    ) { item in layoutFrames[item] }
    #expect(fullComp == HomeDragCompensationOutcome(targetOffsetY: 40, keepTravelGate: false))

    // 2. Clamped at top (cannot reach beforeRelativeY = 300 because afterMinY = 264):
    // compensates as far as top (0) and keeps the 20pt travel gate armed.
    let clampedComp = HomeDragCompensation.resolveFromLayout(
      beforeRelativeY: 300,
      slots: collapsedSlots,
      targetId: "p5",
      minOffsetY: 0,
      maxOffsetY: 600
    ) { item in item == 4 ? 264 : nil }
    #expect(clampedComp == HomeDragCompensationOutcome(targetOffsetY: 0, keepTravelGate: true))

    // 3. Missing item or nil layout attributes must NEVER release the 20pt travel gate.
    let missingLayout = HomeDragCompensation.resolveFromLayout(
      beforeRelativeY: 300,
      slots: collapsedSlots,
      targetId: "p5",
      minOffsetY: 0,
      maxOffsetY: 1200
    ) { _ in nil }
    #expect(missingLayout == HomeDragCompensationOutcome(targetOffsetY: nil, keepTravelGate: true))

    let missingItem = HomeDragCompensation.resolveFromLayout(
      beforeRelativeY: 300,
      slots: collapsedSlots,
      targetId: "gone",
      minOffsetY: 0,
      maxOffsetY: 1200
    ) { item in layoutFrames[item] }
    #expect(missingItem == HomeDragCompensationOutcome(targetOffsetY: nil, keepTravelGate: true))

    // 4. On drop, sibling groups re-expand and `p5` now sits after `p1` (item 13, minY = 1020):
    // the same layout-based resolver keeps `p5` at its screen height (beforeRelativeY = 220).
    let reexpandedSlots: [HomeSectionSlot] = [
      HomeSectionSlot(id: "p1", cellCount: 13),
      HomeSectionSlot(id: "p5", cellCount: 13),
      HomeSectionSlot(id: "p2", cellCount: 13),
    ]
    let dropComp = HomeDragCompensation.resolveFromLayout(
      beforeRelativeY: 220,
      slots: reexpandedSlots,
      targetId: "p5",
      minOffsetY: 0,
      maxOffsetY: 2000
    ) { item in item == 13 ? 1020 : nil }
    #expect(dropComp == HomeDragCompensationOutcome(targetOffsetY: 800, keepTravelGate: false))
  }

  @Test func iterativeScrollCompensationReMeasuresUntilSettledOrStopsAtLimit() {
    // 1. Second read shifts +100pt after self-sizing rows materialize -> settles to 0pt drift in 2 passes.
    var offset1 = 1800.0
    var readCount1 = 0
    var applied1: [Double] = []
    let settled = HomeDragCompensation.stabilize(
      beforeRelativeY: 300,
      maxPasses: 5,
      tolerance: 1,
      measure: {
        readCount1 += 1
        let itemMinY = readCount1 == 1 ? 340.0 : 440.0
        return HomeDragScrollMeasurement(
          itemMinY: itemMinY, currentOffsetY: offset1, minOffsetY: 0, maxOffsetY: 1200)
      },
      applyOffset: { target in
        applied1.append(target)
        offset1 = target
      }
    )
    #expect(settled == HomeDragIterativeOutcome(passes: 2, finalOffsetY: 140, keepTravelGate: false))
    #expect(applied1 == [40, 140])
    #expect((440.0 - offset1) - 300.0 == 0)

    // 2. Never converges (itemMinY keeps shifting by +50 each pass) -> stops at 5 passes and keeps gate.
    var offset2 = 500.0
    var itemY2 = 600.0
    var applied2: [Double] = []
    let capped = HomeDragCompensation.stabilize(
      beforeRelativeY: 300,
      maxPasses: 5,
      tolerance: 1,
      measure: {
        HomeDragScrollMeasurement(
          itemMinY: itemY2, currentOffsetY: offset2, minOffsetY: 0, maxOffsetY: 2000)
      },
      applyOffset: { target in
        applied2.append(target)
        offset2 = target
        itemY2 += 50
      }
    )
    #expect(capped.passes == 5)
    #expect(applied2.count == 5)
    #expect(capped.keepTravelGate)

    // 3. Clamped at top (cannot reach beforeRelativeY = 300) -> stops immediately after clamping, keeps gate.
    var offset3 = 200.0
    var applied3: [Double] = []
    let clamped = HomeDragCompensation.stabilize(
      beforeRelativeY: 300,
      maxPasses: 5,
      tolerance: 1,
      measure: {
        HomeDragScrollMeasurement(
          itemMinY: 264, currentOffsetY: offset3, minOffsetY: 0, maxOffsetY: 600)
      },
      applyOffset: { target in
        applied3.append(target)
        offset3 = target
      }
    )
    #expect(clamped == HomeDragIterativeOutcome(passes: 1, finalOffsetY: 0, keepTravelGate: true))
    #expect(applied3 == [0])

    // 4. Exact on first pass -> applies only once and clears the travel gate.
    var offset4 = 1800.0
    var applied4: [Double] = []
    let exact = HomeDragCompensation.stabilize(
      beforeRelativeY: 300,
      maxPasses: 5,
      tolerance: 1,
      measure: {
        HomeDragScrollMeasurement(
          itemMinY: 340, currentOffsetY: offset4, minOffsetY: 0, maxOffsetY: 1200)
      },
      applyOffset: { target in
        applied4.append(target)
        offset4 = target
      }
    )
    #expect(exact == HomeDragIterativeOutcome(passes: 1, finalOffsetY: 40, keepTravelGate: false))
    #expect(applied4 == [40])

    // 5. Missing measurement -> 0 passes, keeps travel gate armed.
    let missing = HomeDragCompensation.stabilize(
      beforeRelativeY: 300,
      measure: { nil },
      applyOffset: { _ in }
    )
    #expect(missing == HomeDragIterativeOutcome(passes: 0, finalOffsetY: nil, keepTravelGate: true))
  }

  @Test func sectionSlotCountsIncludeCardGapCellsForProjectsAndBotChats() {
    // Open Bot with 5 visible chats (2 cells each: card + 8pt gap) + tail + dispatch = 1 + 10 + 1 + 1 = 13.
    #expect(HomeDragAnchor.botCellCount(open: true, shownChats: 5, hasTail: true, hasDispatch: true) == 13)
    #expect(HomeDragAnchor.botCellCount(open: true, shownChats: 3, hasTail: false, hasDispatch: false) == 7)
    #expect(HomeDragAnchor.botCellCount(open: false, shownChats: 5, hasTail: true, hasDispatch: true) == 1)

    // Collapsed project joined below has 1 cell (no gap); standalone / last before an expanded project has 2 cells.
    #expect(
      HomeDragAnchor.projectCellCount(
        unfolded: false, joinedBelow: true, noticeRows: 0, visibleChildCells: 0, hasTail: false) == 1)
    #expect(
      HomeDragAnchor.projectCellCount(
        unfolded: false, joinedBelow: false, noticeRows: 0, visibleChildCells: 0, hasTail: false) == 2)
    // Expanded project has header + notice + child cells + tail (no trailing gap cell on header).
    #expect(
      HomeDragAnchor.projectCellCount(
        unfolded: true, joinedBelow: false, noticeRows: 1, visibleChildCells: 10, hasTail: true) == 13)

    // Combined section: expanded Bot (3 chats + tail = 8 cells), collapsed p1 joined to p2 (1 cell),
    // collapsed p2 followed by expanded dragged p3 (not joined -> 2 cells), expanded p3 (7 cells),
    // trailing collapsed p4 (2 cells).
    let slots: [HomeSectionSlot] = [
      HomeSectionSlot(
        id: "b1", cellCount: HomeDragAnchor.botCellCount(open: true, shownChats: 3, hasTail: true, hasDispatch: false)),
      HomeSectionSlot(
        id: "p1",
        cellCount: HomeDragAnchor.projectCellCount(
          unfolded: false, joinedBelow: true, noticeRows: 0, visibleChildCells: 0, hasTail: false)),
      HomeSectionSlot(
        id: "p2",
        cellCount: HomeDragAnchor.projectCellCount(
          unfolded: false, joinedBelow: false, noticeRows: 0, visibleChildCells: 0, hasTail: false)),
      HomeSectionSlot(
        id: "p3",
        cellCount: HomeDragAnchor.projectCellCount(
          unfolded: true, joinedBelow: false, noticeRows: 0, visibleChildCells: 6, hasTail: false)),
      HomeSectionSlot(
        id: "p4",
        cellCount: HomeDragAnchor.projectCellCount(
          unfolded: false, joinedBelow: false, noticeRows: 0, visibleChildCells: 0, hasTail: false)),
    ]
    #expect(HomeDragAnchor.itemIndex(in: slots, targetId: "p3") == 11)
    #expect(HomeDragAnchor.itemIndex(in: slots, targetId: "p4") == 18)
    #expect(HomeDragAnchor.totalItems(in: slots) == 20)
  }
}
