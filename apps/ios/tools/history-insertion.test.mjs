// node --test tools/history-insertion.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// The app target defaults to MainActor, unlike YuyuKit. Compile the actual predicate and
// loader together, with a host that can invalidate the request at each suspension point.
function method(file, name) {
  const source = readFileSync(new URL(`../YuyuCode/${file}.swift`, import.meta.url), 'utf8')
  const match = source.match(new RegExp(`^( +)[^\\n]*\\bfunc ${name}\\([\\s\\S]*?^\\1}`, 'm'))
  assert.ok(match, `Missing ${name} in ${file}`)
  return match[0]
}

test('history insertion rechecks the current thread on the main actor after each wait', () => {
  const input = `
struct Field { var stringValue: String? }
struct Page { var entries: [[String: Field]] = [] }

final class Model {
  var older: Int? = 100, cachedAt: Int?
  var loadingOlder = false, pageEntryChanged = false
  var threadGeneration = 0, reads = 0, inserts = 0
  var pageEntries = Set<String>()
  var onRead: @MainActor (Int) -> Void = { _ in }

  func readPage(before: Int, from: Int?) async -> Page? {
    reads += 1
    await Task.yield()
    onRead(reads)
    return Page()
  }

  func prepend(_ page: Page, before: Int) -> Bool {
    inserts += 1
    return true
  }

${method('App/SessionModel', 'loadOlder')}
}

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
  // Each case reports host reads, waits for the reader and actual prepends.
  assert.deepEqual(result.stdout.trim().split('\n'), [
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
