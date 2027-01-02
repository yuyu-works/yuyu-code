// node --test tools/history-insertion.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The app target defaults to MainActor, unlike YuyuKit. Compile the actual predicate and
// loader together, with a host that can invalidate the request at each suspension point.
function read(file) {
  return readFileSync(new URL(`../YuyuCode/${file}.swift`, import.meta.url), 'utf8')
}

function method(file, name) {
  const source = read(file)
  const match = source.match(new RegExp(`^( +)[^\\n]*\\bfunc ${name}\\([\\s\\S]*?^\\1}`, 'm'))
  assert.ok(match, `Missing ${name} in ${file}`)
  return match[0]
}

function runSwift(input) {
  const result = spawnSync(
    'swift',
    [
      '-swift-version', '6',
      '-default-isolation', 'MainActor',
      '-enable-upcoming-feature', 'NonisolatedNonsendingByDefault',
      '-enable-upcoming-feature', 'InferIsolatedConformances',
      '-',
    ],
    { input, encoding: 'utf8', timeout: 60000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split('\n')
}

const host = `
struct ConversationItem { let id: String }
struct Field { var stringValue: String? }
struct Page { var entries: [[String: Field]] = [] }

final class Model {
  struct Session { var isActivelyRunning = true }
  var session: Session? = Session(), older: Int? = 1440, cachedAt: Int?
  var finding = false
  var rowCount = 20
  var thread: Int? = 1
  var items: [ConversationItem] {
    (0..<rowCount).map { ConversationItem(id: String(97201 + $0 - (rowCount - 20))) }
  }
  var didInsert: () -> Void = {}
  var hasWaitingRows = false
  func makeWaitingRows(atLeastRows: Int? = nil) -> Int { 0 }
  var loadingOlder = false, pageEntryChanged = false
  var threadGeneration = 0, reads = 0, inserts = 0
  var pageEntries = Set<String>()
  var onRead: @MainActor (Int) async -> Void = { _ in }

  func readPage(before: Int, from: Int?) async -> Page? {
    reads += 1
    await onRead(reads)
    return Page()
  }

  func prepend(_ page: Page, before: Int) -> Bool {
    inserts += 1
    didInsert()
    return true
  }

${method('App/SessionModel', 'loadOlder')}
}
`

test('history insertion rechecks the current thread on the main actor after each wait', () => {
  const input = `
${host}
final class State {
  var visit = 0, hurried = false, allowed = true
  var waits = 0
}

struct Screen {
  let model = Model()
  let scrollState = State()
  var canExtend: Bool { scrollState.allowed }

  func load(
    _ name: String, cancelAtRead: Int? = nil, reread: Bool = false,
    ready: @escaping @MainActor (State) -> Void = { _ in }
  ) async {
    let visit = scrollState.visit
    model.onRead = { [scrollState] read in
      await Task.yield()
      if read == cancelAtRead { scrollState.allowed = false }
    }
    await Task {
${method('Session/SessionScreen', 'shouldInsert')}
      _ = await model.loadOlder(ready: {
        scrollState.waits += 1
        await Task.yield()
        model.pageEntryChanged = reread
        ready(scrollState)
      }, shouldInsert: shouldInsert)
    }.value
    print(name, model.reads, scrollState.waits, model.inserts)
  }
}

await Screen().load("none")
await Screen().load("first", cancelAtRead: 1)
await Screen().load("wait") { $0.allowed = false }
await Screen().load("before retry", reread: true) { $0.allowed = false }
await Screen().load("second", cancelAtRead: 2, reread: true)
await Screen().load("reread", reread: true)
await Screen().load("leave") { $0.visit += 1 }
await Screen().load("reveal") {
  $0.allowed = false
  $0.hurried = true
}
`
  // Each case reports host reads, waits for the reader and actual prepends.
  assert.deepEqual(runSwift(input), [
    'none 1 1 1',
    'first 1 0 0',
    'wait 1 1 0',
    'before retry 1 1 0',
    'second 2 1 0',
    'reread 2 1 1',
    'leave 1 1 0',
    'reveal 1 1 1',
  ])
})

function between(source, start, end) {
  const first = source.indexOf(start)
  const last = source.indexOf(end, first)
  assert.ok(first >= 0 && last > first, `Missing ${start} ... ${end}`)
  return source.slice(first, last)
}

function replay(scenarios) {
  const screen = read('Session/SessionScreen')
  const scroller = read('Session/ThreadListScroller')
  // Run the app's callbacks against a virtual clock and a synthetic list. Stay inside
  // the prefetch range after insertion so layout cannot hide a second page request.
  const input = `
import Foundation
import CoreGraphics
import Observation
enum ScrollPhase { case idle, interacting, decelerating, animating }
${between(screen, '@Observable', 'struct SessionScreen:')}
${between(read('App/SessionModel'), 'struct EntriesMark:', '/// A request of the session')}
${host}

enum Clock {
  static var now = Duration.zero
  static var waiting: [(Duration, CheckedContinuation<Void, Never>)] = []
  static func sleep(for delay: Duration) async throws {
    await withCheckedContinuation { waiting.append((now + delay, $0)) }
    try Task.checkCancellation()
  }
  static func tick(_ ms: Int = 10) async {
    now += .milliseconds(ms)
    let due = waiting.filter { $0.0 <= now }
    waiting.removeAll { $0.0 <= now }
    for (_, task) in due { task.resume() }
    await Task { @MainActor in }.value
  }
}

extension IndexPath {
  init(item: Int, section: Int) { self.init(indexes: [section, item]) }
  var section: Int { self[0] }
  var item: Int { self[1] }
}
enum ThreadListScrollPlan {
  enum Target { case item(rowIndex: Int, expectedMinimumRows: Int), bottom(expectedMinimumRows: Int) }
  static func bottomContentOffsetY(
    contentHeight: Double, boundsHeight: Double, topInset: Double, bottomInset: Double
  ) -> Double { max(-topInset, contentHeight + bottomInset - boundsHeight) }
${between(read('../Packages/YuyuKit/Sources/YuyuKit/ThreadListScrollPlan'), '  public static func leadingRowCount', '  /// Validates a scroll target')}
${method('../Packages/YuyuKit/Sources/YuyuKit/ThreadListScrollPlan', 'remainingToBottom')}
}
typealias UICollectionView = ThreadListScroller
// A size notification is synchronous. The next passive update can come after display.
final class NSKeyValueObservation {
  enum Option { case old, new }
  struct Change { let oldValue, newValue: CGSize }
  var active = true
  func invalidate() { active = false }
}
@MainActor class UIView {
  @MainActor init() {}
  final class Layer {
    var animating = false
    var moving = false
    func removeAllAnimations() { animating = false; moving = false }
    func removeAnimation(forKey key: String) {
      if key == "position" { moving = false }
    }
  }
  let layer = Layer()
  static func performWithoutAnimation(_ action: () -> Void) { action() }
}
final class UICollectionViewCell: UIView {}
final class UIUpdateLink {
  var isEnabled = false
  init(view: UICollectionView, actionHandler: @escaping (UIUpdateLink, Void) -> Void) {
    view.update = { [weak self] in
      if let self, self.isEnabled { actionHandler(self, ()) }
    }
  }
}
final class ThreadListScroller {
${between(scroller, '  var shouldPinBottom:', '  private weak var containerProbeView:')}
  init() { observeContentSize(of: self) }
  struct Pan {
    enum State { case possible, began, changed }
    var state = State.possible
  }
  var panGestureRecognizer = Pan()
  var update: () -> Void = {}
  var subviews: [UIView] = []
  let layer = UIView.Layer()
  var window: Int? = 1
  var isTracking = false, isDragging = false, isDecelerating = false
  var hasUncommittedUpdates = false, visible = false
  var numberOfSections = 1, distance: Double? = 0, nearTop: Bool? = true
  var requestGeneration: UInt64 = 0
  var added = 0, correction = 0.0, atTop = false
  func numberOfItems(inSection: Int) -> Int { 21 + added + (atTop ? 1 : 0) }
  var indexPathsForVisibleItems: [IndexPath] {
    [IndexPath(item: atTop ? 1 : numberOfItems(inSection: 0) - (visible ? 1 : 2), section: 0)]
  }
  struct Attributes { let frame: CGRect }
  func layoutAttributesForItem(at path: IndexPath) -> Attributes? {
    let y = 197.0 + Double(path.item - 1) * 70 + correction
    return Attributes(frame: CGRect(x: 0, y: y, width: 400, height: 70))
  }
  func setContentOffset(_ point: CGPoint, animated: Bool) {
    contentOffset = point
    correction = 21 // The inserted rows acquire their measured heights.
  }
${between(scroller, '  var waitingAtTop:', '  /// Only a thread that still fits')}
  func resolveLiveCollectionView() -> UICollectionView? { self }
${scroller.match(/^  private static let (maxRetries|retryInterval|settleTolerance|requiredSettledChecks|synchronousPinTolerance)\b.*$/gm).join('\n')}
  var gap: Double {
    contentSize.height - bounds.height + adjustedContentInset.bottom - contentOffset.y
  }
  func remainingToBottom(_ list: UICollectionView) -> Double { list.distance ?? list.gap }
  var fitsViewport = false, isScrollAnimating = false
  var collectionView: UICollectionView? { self }
  var contentOffset = CGPoint.zero
  var contentSize = CGSize(width: 400, height: 9716) {
    didSet { resized?(oldValue, contentSize) }
  }
  private var resized: ((CGSize, CGSize) -> Void)?
  func observe(_ key: KeyPath<UICollectionView, CGSize>, options: [NSKeyValueObservation.Option],
               changeHandler: @escaping (UICollectionView, NSKeyValueObservation.Change) -> Void) -> NSKeyValueObservation {
    let observation = NSKeyValueObservation()
    resized = { [weak self, weak observation] old, new in
      if let self, observation?.active == true { changeHandler(self, .init(oldValue: old, newValue: new)) }
    }
    return observation
  }
  var adjustedContentInset = (top: CGFloat.zero, bottom: CGFloat.zero)
  var bounds = CGRect(x: 0, y: 0, width: 400, height: 800)
  typealias CFTimeInterval = Double
${scroller.match(/^  private var sent: .*$/m)[0]}
  var animationSent: Bool { sent != nil }
  var settles = 0
  func scrollToBottom(
    animated: Bool, stopIfUserDragging: Bool, settle: Bool, landing: Bool = false,
    onlyIf: () -> Bool, onSettled: () -> Void = {}, resolveTarget: () -> ThreadListScrollPlan.Target?
  ) {
    guard onlyIf(), resolveTarget() != nil, !stopIfUserDragging || !(isTracking || isDragging) else { return }
    if settle { settles += 1 }
    scrollCollectionToBottom(self, animated: animated)
    onSettled()
  }
  func animateOutput() { scrollCollectionToBottom(self, animated: true) }
${method('Session/ThreadListScroller', 'scrollCollectionToBottom')}
  func CACurrentMediaTime() -> Double { 0 }
${between(scroller, '  var isTakenElsewhere:', '  /// Cancels any pending scroll')}
  func isNearTop(_ screens: CGFloat) -> Bool {
    if let nearTop { return screens == 1 ? atTop : nearTop }
    return contentOffset.y + adjustedContentInset.top < bounds.height * screens
  }
${between(scroller, '  func confirmEnd(', '  private func remainingToBottom')}
}

${read('../Packages/YuyuKit/Sources/YuyuKit/GeometrySafety')}
${between(read('../Packages/YuyuKit/Sources/YuyuKit/ThreadOutlineTracker'), 'public struct ThreadOutlineScroll:', '/// Resolved reading position')}

private final class Replay {
  let model = Model(), listScroller = ThreadListScroller(), scrollState = ScrollTracking()
  var hiddenAbove: Int?, windowGeneration = 0, follows = 0
  var entered = false, outlineOpen = false, outlineHeld = false
  func insertingAbove(_ action: () -> Void) { action() }
  func scrollToEnd(animated: Bool, requireIdle: Bool = false) { scrollToEnd(animated, requireIdle) }
  func scrollToEnd(_ animated: Bool, _ idle: Bool) {
    follows += 1
    listScroller.scrollToBottom(animated: animated, stopIfUserDragging: true, settle: false,
                                onlyIf: { true }, resolveTarget: { bottomScrollTarget() })
  }
  func follow() { follows += 1 }
  struct Pace { func pause(for duration: Duration) {} }
  let followPace = Pace(), reduceMotion = false
  var revealTask: Task<Void, Never>?
${method('Session/SessionScreen', 'jump')}
${method('Session/SessionScreen', 'landAtEnd')}
${method('Session/SessionScreen', 'bottomScrollTarget')}
  func stopped() {
    struct Session { var isActivelyRunning = false }
    let session = Session()
    model.session?.isActivelyRunning = false
${between(screen, '        onSessionStatusChange: {\n', '        }\n      )').split('onSessionStatusChange: {')[1]}
  }
${method('Session/SessionScreen', 'draw')}
${between(screen, '  static let firstDrawn', '  /// When a message of the user')}
${between(screen, '  private func reachUp()', '  /// At the top, wait out')}
  var hasStepSentBack = false
${method('Session/SessionScreen', 'entryScrollTarget')}
${between(screen, '  private var waitingAtTop:', '  /// Whether the user')}
${method('Session/SessionScreen', 'sentByUser')}
${method('Session/SessionScreen', 'olderOnly')}
${method('Session/SessionScreen', 'finishedScrolling')}

  var lastScroll = ThreadOutlineScroll()
  func move(to distance: Double, top: Double? = nil) {
    let old = lastScroll
    let scroll: ThreadOutlineScroll
    if let top {
      let list = listScroller, inset = list.adjustedContentInset
      list.contentOffset.y = top - inset.top
      list.contentSize.height = top + distance + list.bounds.height - inset.top - inset.bottom
      scroll = .quantized(contentOffsetY: list.contentOffset.y, contentHeight: list.contentSize.height,
                          containerHeight: list.bounds.height, topInset: inset.top, bottomInset: inset.bottom)
    } else {
      scroll = ThreadOutlineScroll(offset: 3200 - distance, toEnd: distance, viewportHeight: 800, contentHeight: 4000)
    }
    lastScroll = scroll
    listScroller.distance = top == nil ? distance : nil
${between(screen, '        let new = CGFloat(scroll.toEnd)', '        track.setFollowing(scrollState.following)')}
    reachUp()
  }

  func output(_ edits: Int) {
    let old = EntriesMark(edits: edits - 1, rows: model.rowCount)
    let new = EntriesMark(edits: edits, rows: model.rowCount)
${between(screen, '          keepWindow(old, new)', '        },\n        onSessionStatusChange:')}
  }

  func localBounce() async {
    model.rowCount = 140
    let list = listScroller, state = scrollState
    state.landed = true
    state.follow(false)
    state.phase = .decelerating
    list.atTop = true
    list.contentOffset.y = -132
    state.panned(283, began: true)
    move(to: 4240)
    for _ in 0..<20 { await Clock.tick() }
    let before = drawnStart(model.rowCount)
    list.contentOffset.y = 0
    state.phase = .idle
    finishedScrolling()
    list.added = 60
    for _ in 0..<40 { await Clock.tick() }
    let y = list.layoutAttributesForItem(at: IndexPath(item: 61, section: 0))!.frame.minY
    print("local bounce", before, drawnStart(model.rowCount), Int(y - list.contentOffset.y))
  }

  func bounce(reverse: Bool = false, leave: Bool = false) async {
    let state = scrollState, list = listScroller
    state.landed = true
    state.follow(false)
    state.phase = .decelerating
    list.isDecelerating = true
    list.atTop = true
    model.didInsert = { [weak model] in
      model?.rowCount += 94
      list.hasUncommittedUpdates = true
    }
    state.panned(283, began: true)
    model.onRead = { _ in try? await Clock.sleep(for: .milliseconds(250)) }
    list.contentOffset.y = -132
    move(to: 4240)
    for ms in stride(from: 0, through: 1200, by: 10) {
      if ms == 400 {
        if !reverse && !leave { print("during bounce", model.inserts) }
        list.contentOffset.y = -87
        move(to: 10816)
      }
      if ms == 410 && reverse { state.panned(-8, began: true) }
      if ms == 530 && leave { state.endVisit() }
      if ms == 500 {
        list.contentOffset.y = 0
        list.isDecelerating = false
        state.phase = .idle
        finishedScrolling()
      }
      if ms == 560 {
        list.added = model.rowCount - 20
        list.hasUncommittedUpdates = false
      }
      if ms.isMultiple(of: 50) { output(ms) }
      await Clock.tick()
    }
    if reverse { print("reverse during bounce", model.reads, model.inserts); return }
    if leave { print("left before commit", model.inserts, Int(list.contentOffset.y)); return }
    print("after bounce", model.reads, model.inserts)
    let row = IndexPath(item: 95, section: 0)
    let y = list.layoutAttributesForItem(at: row)!.frame.minY - list.contentOffset.y
    print("anchor", model.items[row.item - 1].id, Int(y))
    list.atTop = false
    model.didInsert = {}
    state.panned(120, began: true)
    finishedScrolling()
    for _ in 0..<50 { await Clock.tick() }
    print("continue", model.reads, model.inserts)
  }

  func tail(_ path: String) {
    let state = scrollState, list = listScroller
    state.landed = true
    state.follow(false)
    list.visible = true
    if path == "tap" {
      jump()
    } else {
      state.panned(-3200, began: true)
      finishedScrolling()
    }
    // A segmented reply returns to zero, then its last part grows during our animation.
    state.phase = .animating
    list.isScrollAnimating = true
    list.contentOffset.y = 8254
    list.animateOutput()
    list.contentOffset.y = 8874
    move(to: 78)
    follows = 0
    for remaining in [212.0, 275, 301, 369] {
      output(Int(remaining))
      move(to: remaining)
    }
    state.phase = .idle
    list.isScrollAnimating = false
    finishedScrolling()
    list.contentOffset.y = 9007
    list.contentSize.height = 9007 + 800 + 369
    list.settles = 0
    stopped()
    print(path, state.following, follows > 0, list.settles, Int(list.contentSize.height - 800 - list.contentOffset.y))
    state.dragging = true
    state.phase = .interacting
    state.panned(80, began: true)
    move(to: 449)
    stopped()
    print("drag away", state.following, list.settles)
  }

  func run(_ name: String, returnToEnd: Bool = false) async {
    let list = listScroller, state = scrollState
    if name == "local" { model.rowCount = 140 }
    model.onRead = { _ in try? await Clock.sleep(for: .milliseconds(250)) }
    settleLanding()
    for ms in stride(from: 0, through: 1500, by: 10) {
      switch ms {
      case 350:
        state.phase = .interacting
        state.dragging = true
        state.panned(80, began: true)
        move(to: name == "reverse" ? 46 : 3200)
        follows = 0
      case 420 where name == "reverse early":
        state.panned(72, began: false)
        move(to: 3192)
      case 420 where name == "cancel":
        state.cancelMotion()
      case 450:
        state.phase = .idle
        state.dragging = false
        finishedScrolling()
      case 500 where name == "leave":
        state.endVisit()
        settleLanding()
      case 500 where name == "jump":
        state.follow(true)
      case 500 where name == "outside":
        list.nearTop = false
      case 700 where name == "outside":
        list.nearTop = true
      case 700 where name == "switch during read", 710 where name == "switch during check":
        state.reset()
        list.visible = true
        state.follow(false)
        settleLanding()
      case 700 where returnToEnd:
        state.phase = .interacting
        state.dragging = true
        state.panned(name == "reverse" ? -8 : -3200, began: true)
        list.hasUncommittedUpdates = name == "batch"
        list.visible = ["batch", "immediate", "reverse"].contains(name)
        move(to: name == "reverse" ? 38 : 0)
        state.phase = .idle
        state.dragging = false
        finishedScrolling()
        if name != "immediate" && state.following { print("premature", name) }
      case 710 where returnToEnd:
        if name == "touch" { state.panned(0, began: true) }
        if name == "leave during check" { state.endVisit() }
        list.hasUncommittedUpdates = false
        list.visible = name != "timeout"
        // A transient estimate at the end can disappear, or appear after a short reversal.
        if name == "estimate" { move(to: 38) }
        if name == "reverse" { move(to: 0) }
      case 1000 where name == "timeout":
        list.visible = true
      default: break
      }
      if ms.isMultiple(of: 50) {
        output(ms)
        reachUp()
      }
      await Clock.tick()
    }
    print(name, hiddenAbove ?? -1, model.reads, model.inserts, state.following, follows > 0)
  }
}
${scenarios}
`
  return runSwift(input.replaceAll('Task.sleep(', 'Clock.sleep('))
}

test('history preserves the reading position and follows output only after a real return', () => {
  const results = replay(`
await Replay().localBounce()
await Replay().bounce()
await Replay().bounce(reverse: true)
await Replay().bounce(leave: true)
Replay().tail("tap")
Replay().tail("manual")
for name in ["local", "remote", "reverse early", "cancel", "leave", "jump", "outside", "switch during read"] {
  await Replay().run(name)
}
for name in ["immediate", "batch", "sentinel", "reverse", "estimate", "timeout", "touch",
  "leave during check", "switch during check"] {
  await Replay().run(name, returnToEnd: true)
}
`)
  // Check the viewport before and after insertion, then both ways to return to the end.
  assert.deepEqual(results, [
    'local bounce 120 60 197',
    'during bounce 0',
    'after bounce 1 1',
    'anchor 97201 197',
    'continue 2 2',
    'reverse during bounce 1 0',
    'left before commit 1 0',
    'tap true true 1 0',
    'drag away false 1',
    'manual true true 1 0',
    'drag away false 1',
    // First drawn index, host reads, prepends, following, requests to follow output.
    'local 60 0 0 false false',
    'remote 0 1 1 false false',
    'reverse early 0 0 0 false false',
    'cancel 0 0 0 false false',
    'leave 0 0 0 false false',
    'jump 0 0 0 true true',
    'outside 0 0 0 false false',
    'switch during read 0 1 0 false false',
    'immediate 0 1 0 true true',
    'batch 0 1 0 true true',
    'sentinel 0 1 0 true true',
    'reverse 0 1 0 false false',
    'estimate 0 1 0 false false',
    'timeout 0 1 0 false false',
    'touch 0 1 0 false false',
    'leave during check 0 1 0 false false',
    'switch during check 0 1 0 false false',
  ])
})

test('live output grows past a manual return before the fling comes to rest', () => {
  const results = replay(`
extension Replay {
  func liveReturn() async {
    let state = scrollState, list = listScroller
    list.bounds.size.height = 874
    list.adjustedContentInset = (116, 162)
    list.nearTop = nil
    model.older = 2160
    model.rowCount = 27
    model.onRead = { _ in try? await Clock.sleep(for: .milliseconds(250)) }
    model.didInsert = { [weak model] in
      model?.older = 1912
      model?.rowCount += 94
    }
    settleLanding()
    var time = 0, edit = 0
    // Selected live frames: time, inferred phase, distances from top and bottom, edit, sentinel.
    @MainActor func frame(_ ms: Int, _ phase: ScrollPhase, _ top: Double, _ end: Double,
                          _ edits: Int, _ visible: Bool, pan: CGFloat? = nil) async {
      while time < ms {
        let step = min(10, ms - time)
        time += step
        await Clock.tick(step)
      }
      let previous = state.phase
      state.phase = phase
      state.dragging = phase == .interacting
      list.isTracking = state.dragging
      // UIKit still reported dragging during the first fling and deceleration on the next touch.
      list.isDragging = state.dragging || (12972...14255).contains(ms)
      list.isDecelerating = phase == .decelerating || ms == 14472
      let extraRows = ms < 20028 ? 3 : 2
      list.added = model.rowCount + extraRows - 21 - drawnStart(model.rowCount)
      list.visible = visible
      if let pan { state.panned(pan, began: previous != .interacting) }
      move(to: end, top: top)
      if phase == .idle && previous != .idle { finishedScrolling() }
      if edit != edits { output(edits); edit = edits }
    }
    await frame(127, .idle, 4333.3, 0, 1, false)
    model.rowCount = 28
    await frame(4089, .idle, 3594.7, 0, 12, true)
    model.rowCount = 29
    await frame(4172, .interacting, 3555.7, 111, 13, true, pan: 48)
    await frame(4506, .interacting, 3438.7, 228, 13, false, pan: 166)
    model.rowCount = 31
    await frame(4526, .idle, 3438.7, 332, 14, false)
    await frame(5139, .interacting, 3836, 350.7, 15, false, pan: 28)
    await frame(5655, .interacting, 3728, 462.3, 16, false, pan: 136)
    await frame(5672, .idle, 3728, 462.3, 16, false)
    await frame(5735, .idle, 8616, 462.3, 16, false)
    print("remote page", model.older ?? -1, model.rowCount)
    await frame(9989, .interacting, 8618.7, 459.7, 28, false, pan: -12)
    await frame(10322, .interacting, 8690, 384.3, 28, false, pan: -84)
    await frame(10339, .idle, 8690, 384.3, 28, false)
    print("short reversal", model.older ?? -1, model.reads, model.inserts, state.following)

    model.rowCount = 127
    await frame(12739, .interacting, 8697.3, 481, 58, false, pan: -17)
    await frame(12955, .interacting, 9125, 437, 58, false, pan: -444)
    await frame(12972, .decelerating, 9134, 428, 58, false)
    await frame(13355, .decelerating, 9626.3, -6.3, 59, true)
    await frame(14255, .decelerating, 9736.7, 235.3, 62, false)
    await frame(14472, .interacting, 10014, -5, 63, true, pan: -290)
    await frame(14489, .decelerating, 10026.7, -17.7, 63, true)
    await frame(14589, .decelerating, 10065.7, -56.7, 63, true)
    await frame(14767, .decelerating, 10034.3, 30.3, 64, true)
    await frame(15757, .decelerating, 10065.7, 184, 67, false)
    print("still coasting", state.following)
    await frame(15764, .idle, 10066, 183.7, 67, false)
    await frame(15888, .idle, 10066, 221, 70, false)
    // The list reaches zero after the only idle transition. No more touches or phase changes.
    await frame(15955, .idle, 10035.3, 0, 71, true)
    follows = 0
    await frame(16005, .idle, 10035.3, 0, 72, true)
    print("next edit", state.following, follows > 0)
    await frame(16040, .idle, 10035.3, 27, 73, true)
    model.rowCount = 128
    await frame(18354, .idle, 8300.3, 650.3, 116, false)
    model.rowCount = 130
    await frame(20028, .idle, 8300.3, 916.3, 145, false)
    stopped()
    // The last layout adds another 52 pt after the status change.
    let top = list.contentOffset.y + list.adjustedContentInset.top
    var gap: Double {
      list.contentSize.height - list.bounds.height + list.adjustedContentInset.bottom - list.contentOffset.y
    }
    move(to: gap, top: top)
    await frame(20039, .idle, top, gap + 52, 145, false)
    print("finished", model.reads, model.inserts, list.settles, (gap * 10).rounded() / 10)
  }

  func missedReturn(_ reason: String) {
    let state = scrollState, list = listScroller
    state.landed = true
    state.follow(false)
    state.panned(-84, began: true)
    state.phase = .decelerating
    list.isDecelerating = true
    move(to: 38, top: 4000)
    list.visible = reason != "estimate"
    list.hasUncommittedUpdates = reason == "batch"
    list.isTracking = reason == "tracking"
    list.isDragging = list.isTracking || reason == "pan"
    if reason == "pan" { list.panGestureRecognizer.state = .changed }
    // 2.3 pt rounds to 2 in the outline. A shrinking row can also make it read zero.
    move(to: reason == "near" ? 2.3 : 0, top: reason == "shrink" ? 4000 : 4038)
    if reason == "touch" { state.panned(0, began: true) }
    if reason == "leave" { state.endVisit() }
    list.isTracking = false
    list.isDragging = false
    list.panGestureRecognizer.state = .possible
    list.isDecelerating = false
    list.hasUncommittedUpdates = false
    list.visible = true
    state.phase = .idle
    move(to: 38, top: 4038)
    finishedScrolling()
    move(to: 0, top: 4038)
    output(72)
    print(reason, state.following, follows)
  }
}
await Replay().liveReturn()
for reason in ["near", "shrink", "estimate", "batch", "tracking", "pan", "touch", "leave"] {
  Replay().missedReturn(reason)
}
`)
  assert.deepEqual(results, [
    'remote page 1912 125',
    'short reversal 1912 1 1 false',
    'still coasting false',
    'next edit true true',
    'finished 1 1 1 0.0',
    'near false 0',
    'shrink false 0',
    'estimate false 0',
    'batch false 0',
    'tracking false 0',
    'pan false 0',
    'touch false 0',
    'leave false 0',
  ])
})

test('manual returns follow live rows through overlapping drag and deceleration', () => {
  const results = replay(`
extension Replay {
  // Last swipe after one page and a short reversal. SwiftUI phase is inferred separately
  // from the recorded UIKit flags. The last row is visible only at the actual crossing.
  func phone(_ phase: ScrollPhase, _ release: (Double, Double), _ hit: (Double, Double),
             _ rest: (Double, Double), _ final: (Double, Double), _ edit: Int) {
    let state = scrollState, list = listScroller
    state.landed = true
    state.follow(false)
    model.older = 1912
    model.rowCount = 127
    hiddenAbove = 0
    list.added = 109
    list.nearTop = nil
    list.bounds.size.height = 874
    list.adjustedContentInset = (116, 162)
    state.panned(-315, began: true)
    state.phase = phase
    state.dragging = phase == .interacting
    list.isTracking = false
    list.isDragging = true
    list.isDecelerating = true
    move(to: release.1, top: release.0)
    list.visible = true
    move(to: hit.1, top: hit.0)
    list.update()
    let held = !state.following && list.contentOffset.y == hit.0 - 116
    list.visible = false
    move(to: rest.1, top: rest.0)
    list.update()
    let caughtGrowth = abs(list.gap) < 0.1
    list.isDragging = false
    list.isDecelerating = false
    state.dragging = false
    state.phase = .idle
    finishedScrolling()
    let landed = abs(list.gap) < 0.1
    follows = 0
    output(edit + 1)
    model.rowCount = 130
    move(to: final.1, top: final.0)
    list.update()
    stopped()
    // The last row grows again after the running status goes away. No further edits.
    move(to: list.gap + 52, top: list.contentOffset.y + 116)
    list.update()
    print("phone", held, caughtGrowth, landed, follows > 0, list.settles, (list.gap * 10).rounded() / 10)
  }

  func tablet() {
    let state = scrollState, list = listScroller
    state.landed = true
    state.follow(false)
    list.bounds.size.height = 1210
    list.adjustedContentInset = (86, 162)
    state.panned(-281, began: true)
    state.phase = .interacting
    list.isTracking = true
    list.isDragging = true
    list.isDecelerating = true
    list.visible = true
    move(to: -19.5, top: 8817)
    state.phase = .decelerating
    list.isTracking = false
    list.isDragging = false
    move(to: -37, top: 8834.5)
    move(to: 33, top: 8820)
    list.update()
    let caughtGrowth = abs(list.gap) < 0.1
    list.isDecelerating = false
    state.phase = .idle
    move(to: 0, top: 8749.5)
    finishedScrolling()
    list.update()
    func grow(_ height: Double) -> Bool {
      list.contentSize.height += height
      list.update()
      return abs(list.gap) < 0.1
    }
    // Measured gaps before the next geometry callback, including the history window trim.
    let beforeTrim = [27.0, 10, 37.5, 37.5, 37.5, 37.5, 41].filter(grow).count
    move(to: 0, top: 4491)
    list.update()
    let afterTrim = [146.5, 24, 10.5, 27, 10, 27, 40, 10, 26, 25.5].filter(grow).count
    print("tablet", caughtGrowth, state.following, beforeTrim + afterTrim)
    list.hasUncommittedUpdates = true
    let movedDuringBatch = grow(27)
    list.hasUncommittedUpdates = false
    list.update()
    let caughtBatch = abs(list.gap) < 0.1
    list.isTracking = true
    let movedOnTouch = grow(27)
    list.isTracking = false
    state.endVisit()
    let movedAfterLeaving = grow(27)
    print("guards", movedDuringBatch, caughtBatch, movedOnTouch, movedAfterLeaving)
  }
}
Replay().phone(.decelerating, (9967.3, 4.7), (9974, -2), (10012.7, 70.7), (8277.7, 939), 66)
Replay().phone(.interacting, (9968.3, 3.7), (9983, -11), (10031.3, 70.3), (8296.3, 920.3), 66)
Replay().phone(.decelerating, (9964.3, 7.7), (9985.7, -13.7), (9992.3, 35.3), (8257.3, 959.3), 54)
Replay().tablet()
`)
  assert.deepEqual(results, [
    'phone true true true true 1 0.0',
    'phone true true true true 1 0.0',
    'phone true true true true 1 0.0',
    'tablet true true 17',
    'guards false true false false',
  ])
})

// Layout time (ms), measured body heights, distance before the next update and
// any upward offset adjustment made by the list in that same layout.
// The status and end rows occupy 36 + 6 pt. No frame may borrow the next one's offset.
const growth = [
  ['phone coasting', 13158, 198, 283, 54.3],
  ['tablet coasting', 14124, 276, 436.5, 144],
  ['phone code', 14728, 582, 730, 148],
  ['tablet code', 15650, 658.5, 788, 129.5],
  ['phone prose', 17452, 1047.7, 1113.7, 66],
  ['tablet prose', 17281, 839, 904, 65],
  ['phone reflow', 18647, 699, 710, 27, 16],
  ['phone placeholder', 16672, 0, 33, 33],
  ['tablet placeholder', 16550, 0, 33, 33],
  ['phone image', 17961, 33, 163, 130],
  ['tablet image', 17886, 33, 163, 130],
  ['phone decoded', 18037, 163, 352.3, 0],
  ['tablet decoded', 17967, 163, 352, 0],
]

// Static timing checks can run without the Swift toolchain. The replay below runs the
// actual callbacks with the same samples, including a display before the next update.
test('frame contract: measured growth needs a synchronous offset correction', () => {
  const watch = method('Session/ThreadListScroller', 'watchEndGrowth')
  const observe = method('Session/ThreadListScroller', 'observeContentSize')
  const handler = method('Session/ThreadListScroller', 'handleContentSizeChange')
  const observer = observe.match(/list\.observe\(\\\.contentSize[^\n]+\n([\s\S]*?)^    }/m)?.[1]
  const synchronous =
    read('Session/ThreadListScroller').includes('observeContentSize(of: collectionView)') &&
    observer?.includes('self?.handleContentSizeChange(') &&
    handler.includes('correctEndGrowth()') &&
    watch.includes('correctEndGrowth = correctGrowth') &&
    !/async|Task|await/.test(observer + handler)
  const misses = []
  for (const [label, ms, before, after, gap, shift = 0] of growth) {
    const delta = after - before + (watch.includes('previousOffset - list.contentOffset.y') ? shift : 0)
    const remaining = gap - (synchronous && gap <= delta + 2 ? Math.min(delta, gap) : 0)
    const over = remaining - 42
    if (over > 6 || remaining >= 6) misses.push([label, ms, over, remaining])
  }
  assert.deepEqual(misses, [], 'body overflow or missing sentinel before the next update')
  assert.match(watch, /contentOffset\.y \+= min\(growth, gap\)/)
})

test('frame contract: keep the live row in place until output stops', () => {
  const trim = method('Session/SessionScreen', 'trimAbove')
  // At 14183 / 15171 ms the list dropped from 130 rows to 43. The body stayed at
  // 582 / 658.5 pt for another 11 / 9 edits, painting over the following status.
  const delayed = between(trim, 'Task.sleep', 'draw(from:')
  assert.match(delayed, /model\.session\?\.isActivelyRunning == false/)
  const screen = read('Session/SessionScreen')
  assert.match(between(screen, '        onSessionStatusChange: {', '        }\n      )'), /landAtEnd\(\)\s+trimAbove\(\)/)
})

test('a manual return keeps every measured resize visible before the next update', () => {
  const results = replay(`
extension Replay {
  func resize(_ before: Double, _ after: Double, _ gap: Double, _ coasting: Bool) {
    let list = listScroller, state = scrollState
    state.follow(false)
    state.panned(-315, began: true)
    list.visible = true
    list.distance = nil
    list.contentOffset.y = list.gap
    if coasting {
      state.phase = .decelerating
      list.isDragging = true
      list.isDecelerating = true
      move(to: 38, top: 8878)
      move(to: 0, top: 8916)
    } else {
      finishedScrolling()
    }
    list.update()
    list.contentOffset.y += after - before - gap
    list.contentSize.height += after - before
    print("display", abs(list.gap) < 0.1, list.gap - 42 <= 6)
    list.update()
    print("next", abs(list.gap) < 0.1)
  }

  func reading(pan: Bool) {
    let list = listScroller
    list.distance = nil
    list.contentOffset.y = list.gap
    scrollState.watchEndGrowth(list)
    list.contentOffset.y -= 80
    if pan {
      // A new upward reading gesture in this layout, before SwiftUI reports its phase.
      scrollState.panned(80, began: true)
    } else {
      // The gap existed a frame before the resize.
      list.update()
    }
    let reading = list.contentOffset.y
    list.contentSize.height += 130
    list.update()
    print("reading", list.contentOffset.y == reading)
  }

  func trim() async {
    scrollState.underBar = true
    model.rowCount = 127
    hiddenAbove = 0
    trimAbove()
    await Clock.tick()
    await Clock.tick(1000)
    print("live", drawnStart(model.rowCount))
    stopped()
    await Clock.tick()
    await Clock.tick(1000)
    print("stopped", drawnStart(model.rowCount))
  }
}
${growth.map(([name, , before, after, gap]) =>
    `Replay().resize(${before}, ${after}, ${gap}, ${name.includes('coasting')})`).join('\n')}
Replay().reading(pan: false)
Replay().reading(pan: true)
await Replay().trim()
`)
  assert.deepEqual(results, [
    ...growth.flatMap(() => ['display true true', 'next true']),
    'reading true',
    'reading true',
    'live 0',
    'stopped 87',
  ])
})

test('repeated manual returns follow a growing reply before display', () => {
  const results = replay(`
extension Replay {
  func secondSwipe() {
    let state = scrollState, list = listScroller
    state.landed = true
    list.visible = true
    list.adjustedContentInset = (116, 162)
    list.bounds.size.height = 874
    // A second swipe begins while already following, cancelling the previous observer.
    state.phase = .interacting
    state.dragging = true
    state.panned(-59, began: true)
    list.isTracking = true
    list.isDragging = true
    move(to: -8.7, top: 9720.7)
    move(to: -126, top: 9838)
    list.isTracking = false
    list.isDragging = false
    list.isDecelerating = true
    state.phase = .decelerating
    state.dragging = false
    move(to: -127.3, top: 9839.3)
    list.update()
    // The bounce is already returning when 149 pt of new output arrives.
    list.contentOffset.y = 9671
    list.contentSize.height = 10457
    print("coasting", abs(list.gap) < 0.1)
    list.isDecelerating = false
    state.phase = .idle
    finishedScrolling()
    list.contentOffset.y += list.gap
    list.update()
    // A one-point resize followed by a paced scroll used to start an animation.
    // While it was active, a 66 pt resize left the text under the composer.
    list.contentSize.height += 1
    list.animateOutput()
    list.isScrollAnimating = list.animationSent
    list.contentSize.height += 66
    print("paced", abs(list.gap) < 0.1)
    list.isScrollAnimating = false
    list.contentOffset.y += list.gap
    list.update()
    list.contentSize.height += 27
    print("next line", abs(list.gap) < 0.1)
  }
}
Replay().secondSwipe()
`)
  assert.deepEqual(results, ['coasting true', 'paced true', 'next line true'])
})

test('only a manual return lays out new tail rows in the insertion transaction', () => {
  const screen = read('Session/SessionScreen')
  const modifier = between(screen, 'private struct SessionListScrollModifier:', '      .onChange(of: botHeader')
  const transaction = modifier.match(/\.transaction\(value: model\.rowCount\) \{ transaction in([\s\S]*?)\n      }/)?.[1] ?? ''
  const results = replay(`
import struct SwiftUI.Animation
import struct SwiftUI.Transaction
extension Replay {
  func insert() -> Animation? {
    var transaction = Transaction()
    func apply(_ transaction: inout Transaction) {
${transaction}
    }
    apply(&transaction)
    return transaction.animation
  }
  func insertedRows() {
    let list = listScroller
    list.added = 110
    print("opening", insert() == nil)
    list.visible = true
    scrollState.watchEndGrowth(list)
    print("caption", insert() == .linear(duration: 0))
    // The outgoing status still belongs to the list, but is no longer a visible
    // data-source row. Its fade must end before the summary is painted over it.
    let status = UICollectionViewCell(), summary = UICollectionViewCell(), indicator = UIView()
    list.subviews = [status, summary, indicator]
    for view in list.subviews { view.layer.animating = true }
    list.update()
    print("same rows", status.layer.animating)
    list.hasUncommittedUpdates = true
    list.added += 1
    list.update()
    print("batch", status.layer.animating)
    list.hasUncommittedUpdates = false
    list.update()
    print("swap", status.layer.animating, summary.layer.animating, indicator.layer.animating)
    // Trimming 90 history rows moves both the cells and the list bounds by
    // 4,680 pt. Ending just one side briefly leaves the screen empty.
    list.added -= 90
    list.layer.animating = true
    summary.layer.animating = true
    // The scroll edge is pinned to the viewport. Letting its position animate
    // after the bounds snap back sends a band of blur across the whole reply.
    let edge = UIView()
    edge.layer.moving = true
    list.subviews.append(edge)
    list.update()
    print("trim", list.layer.animating, summary.layer.animating, edge.layer.moving, indicator.layer.animating)
    // The next streamed attachment replaces two footer rows with one placeholder.
    list.added -= 1
    status.layer.animating = true
    summary.layer.animating = true
    list.update()
    print("placeholder", status.layer.animating, summary.layer.animating)
    list.isTracking = true
    list.added += 1
    status.layer.animating = true
    list.update()
    print("touch", status.layer.animating)
    scrollState.dragging = true
    print("dragging", insert() == nil)
    scrollState.dragging = false
    scrollState.follow(false)
    print("reading", insert() == nil)
  }
}
Replay().insertedRows()
`)
  assert.deepEqual(results, [
    'opening true',
    'caption true',
    'same rows true',
    'batch true',
    'swap false false true',
    'trim false false false true',
    'placeholder false false',
    'touch true',
    'dragging true',
    'reading true',
  ])
})
