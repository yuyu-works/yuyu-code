import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadReply, ThreadRequest } from './protocol'
import { ThreadStore } from './store'

function fixture() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const shrinks: string[] = []
  let writer: (message: ThreadReply) => void
  let readerReady: () => void
  let release: () => void
  let hold: ThreadRequest['op'] | undefined
  const store = new ThreadStore({
    file: 'test',
    log: () => {},
    createWorker({ reader }) {
      let reply: (message: ThreadReply) => void
      return {
        onMessage(listener) {
          reply = listener
          if (reader) readerReady = () => reply({ type: 'ready', status: 'ok' })
          else writer = listener
        },
        onExit() {},
        async terminate() {},
        postMessage({ id, op }) {
          if (op === 'shrinkMemory') shrinks.push(reader ? 'reader' : 'writer')
          const done = () =>
            reply({ type: 'result', id, value: op === 'shrinkMemory' ? true : null })
          if (hold === op) release = done
          else queueMicrotask(done)
        },
      }
    },
  })
  return {
    store,
    shrinks,
    writer: (message: ThreadReply) => writer(message),
    attach: () => readerReady(),
    hold: (op: ThreadRequest['op']) => {
      hold = op
    },
    release: () => {
      hold = undefined
      release()
    },
  }
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function opened() {
  const f = fixture()
  f.writer({ type: 'ready', status: 'ok' })
  await f.store.ready
  f.attach()
  await advance(0)
  return f
}

afterEach(() => {
  vi.useRealTimers()
})

it('waits a full minute after the last read or write and releases each cache only once', async () => {
  const f = await opened()
  await advance(59_999)
  await f.store.page('s')
  await advance(59_999)
  f.hold('remove')
  const writing = f.store.remove(['s'])
  await advance(90_000)
  f.release()
  await writing
  await advance(59_999)
  expect(f.shrinks).toEqual([])
  await advance(1)
  expect(f.shrinks).toEqual(['writer', 'reader'])
  await advance(120_000)
  expect(f.shrinks).toHaveLength(2)
  await f.store.close()
})

it('does not reclaim while opening, replacing a reader, maintaining the database or closing', async () => {
  const f = fixture()
  await advance(90_000)
  f.writer({ type: 'ready', status: 'created' })
  await f.store.ready
  f.attach()
  await advance(50_000)
  f.writer({ type: 'recovered' })
  await advance(90_000)
  f.attach()
  await advance(50_000)
  f.writer({ type: 'maintenance', active: true })
  await advance(90_000)
  f.writer({ type: 'maintenance', active: false })
  await advance(59_999)
  expect(f.shrinks).toEqual([])
  await advance(1)
  expect(f.shrinks).toEqual(['writer', 'reader'])
  await f.store.page('s')
  await f.store.close()
  await advance(90_000)
  expect(f.shrinks).toHaveLength(2)
})

it('leaves the reader alone if a request arrived while the writer was releasing pages', async () => {
  const f = await opened()
  f.hold('shrinkMemory')
  await advance(60_000)
  await f.store.page('s')
  f.release()
  await advance(59_999)
  expect(f.shrinks).toEqual(['writer'])
  await advance(1)
  expect(f.shrinks).toEqual(['writer', 'writer', 'reader'])
  await f.store.close()
})

it('starts the minute at the end of an explicit search rebuild', async () => {
  const f = await opened()
  f.hold('rebuildSearchIndex')
  const rebuilding = f.store.rebuildSearchIndex()
  await advance(90_000)
  f.release()
  await rebuilding
  await advance(59_999)
  expect(f.shrinks).toEqual([])
  await advance(1)
  expect(f.shrinks).toEqual(['writer', 'reader'])
  await f.store.close()
})
