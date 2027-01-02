import assert from 'node:assert/strict'
import { resolve, dirname } from 'node:path'
import { Worker } from 'node:worker_threads'
import { ThreadStore, nodeThreadWorker } from '../../src/agent-host/threads/store'

export async function open(file) {
  const counters = new Int32Array(new SharedArrayBuffer(8))
  const store = new ThreadStore({
    file,
    deferSearchIndex: true,
    log: (level, message) => {
      if (level === 'error') console.error(message)
    },
    createWorker(data) {
      return nodeThreadWorker(
        new Worker(resolve(dirname(__filename), 'thread-worker.cjs'), {
          workerData: { ...data, counters },
          execArgv: ['--import', resolve('tools/memory/shrink.mjs')],
        }),
      )
    },
  })
  assert.equal(await store.ready, 'ok')
  while (!store.reader) await new Promise((r) => setTimeout(r, 10))
  async function read(id) {
    const start = performance.now()
    const page = await store.page(id, null, null, 'refs', true)
    const middle = performance.now()
    const window = await store.window(id, false)
    const end = performance.now()
    assert.ok(page && window)
    return { page: middle - start, window: end - middle, total: end - start }
  }
  return {
    read,
    window: (id) => store.window(id, false),
    async cold() {
      const [writer, reader] = counters
      await store.shrinkMemory()
      assert.deepEqual([...counters], [writer + 1, reader + 1])
    },
    close: () => store.close(),
  }
}
