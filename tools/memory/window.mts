// Keep one live desktop conversation focused. Drive the same store, layout and run selectors
// without retaining a simulated DOM or a second copy of the transcript in the fake host.
import { setImmediate as tick } from 'node:timers/promises'
import { writeHeapSnapshot } from 'node:v8'
import { it, vi } from 'vitest'
import { buildItems, estimateOf, signatureOf } from '@renderer/features/session/thread-items'
import {
  runSnapshotCacheKey,
  selectCachedRunSnapshot,
} from '@renderer/features/session/entries/run-group-model'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores } from '@renderer/smoke/fixtures'
import { flushFrame } from '@renderer/stores/frame-batch'
import { focusSession, keepWatched, receiveBatch, useThreadsStore } from '@renderer/stores/threads'
import type { ThreadEntry } from '@shared/thread'

const sessionId = 'running'
const projectPath = '/project'
const replica = () => useThreadsStore.getState().replicas[sessionId]!
let count = 0
let bytes = 0

function entry(i: number): ThreadEntry {
  const id = `message-${i}`
  switch (i % 20) {
    case 0:
      return { kind: 'user', id, at: i, content: [{ type: 'text', text: `Check ${i}` }] }
    case 1:
      return { kind: 'thought', id, markdown: `Check files ${i}`, streaming: false }
    case 18:
      return { kind: 'agent', id, markdown: `Finished ${i}`, attachments: [], streaming: false }
    case 19:
      return { kind: 'turn_end', id, stopReason: 'end_turn', durationMs: 800 }
    default:
      return {
        kind: 'tool',
        id,
        toolKind: 'execute',
        title: 'Run tests',
        status: 'completed',
        locations: [],
        permission: null,
        permissionResult: null,
        content: [{ type: 'markdown', markdown: `result-${i} `.padEnd(2660, 'x') }],
      }
  }
}
function range(start: number, end: number) {
  return Array.from({ length: end - start }, (_, i) => entry(start + i))
}

vi.mock('@renderer/lib/host', async (original) => ({
  ...(await original<typeof import('@renderer/lib/host')>()),
  host: async (method: string, params: { before: number; entryId?: string; from?: number }) => {
    if (method === 'sessions.watch') return
    if (method === 'sessions.open' || method === 'sessions.snapshot') {
      const start = Math.max(0, count - 500)
      return {
        session: {
          id: sessionId,
          agentId: 'codex',
          projectPath,
          status: 'running',
          title: 'Memory',
          config: [],
          commands: [],
          usage: null,
          queue: [],
          createdAt: 1,
          updatedAt: 5,
          origin: 'user',
          parentId: null,
          routine: null,
          subagent: null,
          turnStartedAt: Date.now(),
        },
        seq: count / 20,
        epoch: 'probe',
        entries: range(start, count),
        older: start || null,
        plan: null,
      }
    }
    if (method === 'sessions.pageWindow' || method === 'sessions.page') {
      const before = Math.min(count, params.before)
      const start = params.entryId
        ? Number(params.entryId.slice(8))
        : (params.from ?? Math.max(0, before - 500))
      const end = Math.min(before, start + 500)
      return { entries: range(start, end), older: start || null, newer: end < before ? end : null }
    }
    return new Promise(() => {})
  },
}))

function addTurn() {
  const json = JSON.stringify(range(count, count + 20))
  bytes += Buffer.byteLength(json)
  const entries: ThreadEntry[] = JSON.parse(json)
  count += entries.length
  receiveBatch({
    sessionId,
    epoch: 'probe',
    seq: count / 20,
    patches: entries.map((entry) => ({ op: 'entry.add', entry })),
  })
  flushFrame()
  const byId = replica().state!.byId
  const entryIds = entries.slice(1, 18).map((item) => item.id)
  selectCachedRunSnapshot({
    key: runSnapshotCacheKey(sessionId, projectPath, false, entryIds),
    sessionId,
    projectPath,
    latest: false,
    entryIds,
    byId,
  })
}

it('measures a focused live transcript', async () => {
  applyLanguage('en')
  seedStores()
  await focusSession(sessionId)
  keepWatched([sessionId])
  for (const target of [0, 1000, 5000, 15000]) {
    while (count < target) {
      addTurn()
      const current = replica().state!
      const items = buildItems(current.order, signatureOf(current), true, true, -1)
      for (const item of items.slice(-20)) estimateOf(item, current.byId)
      await tick()
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    for (let i = 0; i < 3; i++) {
      await tick()
      globalThis.gc!()
    }
    const { heapUsed } = process.memoryUsage()
    const { state, older, seq } = replica()
    if (seq * 20 !== count || (count && !state?.byId[`message-${count - 1}`]))
      throw new Error('Missing live update')
    console.log(JSON.stringify({ count, bytes, heapUsed, loaded: state?.order.length, older }))
  }
  if (process.env.MEMORY_SNAPSHOT) writeHeapSnapshot(process.env.MEMORY_SNAPSHOT)
})
