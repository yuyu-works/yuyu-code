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
struct Field { var stringValue: String? }
struct Page { var entries: [[String: Field]] = [] }

final class Model {
  var session: Int? = 1, older: Int? = 1440, cachedAt: Int?
  var rowCount = 20
  func makeWaitingRows() {}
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

test('one early drag loads one page and only a verified return resumes streaming', () => {
  const screen = read('Session/SessionScreen')
  const scroller = read('Session/ThreadListScroller')
  // Run the app's callbacks against a virtual clock and a synthetic list. Stay inside
  // the prefetch range after insertion so layout cannot hide a second page request.
  const input = `
import Foundation
import Observation
enum ScrollPhase { case idle, interacting, decelerating }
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
  static func tick() async {
    now += .milliseconds(10)
    let due = waiting.filter { $0.0 <= now }
    waiting.removeAll { $0.0 <= now }
    for (_, task) in due { task.resume() }
    await Task { @MainActor in }.value
  }
}

typealias UICollectionView = ThreadListScroller
final class ThreadListScroller {
  var isTracking = false, isDragging = false, isDecelerating = false
  var hasUncommittedUpdates = false, visible = false
  var numberOfSections = 1, distance = 0.0, nearTop = true
  func numberOfItems(inSection: Int) -> Int { 21 }
  var indexPathsForVisibleItems: [(section: Int, item: Int)] { [(0, visible ? 20 : 19)] }
  func resolveLiveCollectionView() -> UICollectionView? { self }
${scroller.match(/^  private static let (maxRetries|retryInterval|settleTolerance)\b.*$/gm).join('\n')}
  func remainingToBottom(_ list: UICollectionView) -> Double { list.distance }
  var fitsViewport = false, isTakenElsewhere = false
  func isNearTop(_ screens: CGFloat) -> Bool { nearTop }
${between(scroller, '  func confirmEnd(', '  private func remainingToBottom')}
}

struct ThreadOutlineScroll {
  var toEnd: Double
  var contentHeight = 4000.0, viewportHeight = 800.0
  var offset: Double { contentHeight - viewportHeight - toEnd }
${method('../Packages/YuyuKit/Sources/YuyuKit/ThreadOutlineTracker', 'movedUp')}
}

private final class Replay {
  let model = Model(), listScroller = ThreadListScroller(), scrollState = ScrollTracking()
  var hiddenAbove: Int?, windowGeneration = 0, follows = 0
  func insertingAbove(_ action: () -> Void) { action() }
  func scrollToEnd(animated: Bool) { follows += 1 }
  func scrollToEnd(_ animated: Bool, _ idle: Bool) { follows += 1 }
  func follow() { follows += 1 }
${method('Session/SessionScreen', 'draw')}
${between(screen, '  static let firstDrawn', '  /// When a message of the user')}
${between(screen, '  private func reachUp()', '  /// Takes the items far above')}
${method('Session/SessionScreen', 'restOrNearTop')}
${method('Session/SessionScreen', 'sentByUser')}
${method('Session/SessionScreen', 'olderOnly')}
${method('Session/SessionScreen', 'finishedScrolling')}

  func move(to distance: Double) {
    let old = ThreadOutlineScroll(toEnd: listScroller.distance)
    let scroll = ThreadOutlineScroll(toEnd: distance)
    listScroller.distance = distance
${between(screen, '        let new = CGFloat(scroll.toEnd)', '        track.setFollowing(scrollState.following)')}
    reachUp()
  }

  func output(_ edits: Int) {
    let old = EntriesMark(edits: edits - 1, rows: model.rowCount)
    let new = EntriesMark(edits: edits, rows: model.rowCount)
${between(screen, '          keepWindow(old, new)', '        },\n        onSessionStatusChange:')}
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
for name in ["local", "remote", "reverse early", "cancel", "leave", "jump", "outside", "switch during read"] {
  await Replay().run(name)
}
for name in ["immediate", "batch", "sentinel", "reverse", "estimate", "timeout", "touch",
  "leave during check", "switch during check"] {
  await Replay().run(name, returnToEnd: true)
}
`
  // First drawn index, host reads, prepends, following, requests to follow output.
  assert.deepEqual(runSwift(input.replaceAll('Task.sleep(', 'Clock.sleep(')), [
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
