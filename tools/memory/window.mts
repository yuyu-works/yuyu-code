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
const scenario = process.env.MEMORY_SCENARIO
if (scenario && scenario !== 'code' && scenario !== 'bot') {
  throw new Error('Set MEMORY_SCENARIO to code or bot, or leave it unset for commands only')
}
const replica = () => useThreadsStore.getState().replicas[sessionId]!
let count = 0
let bytes = 0

// Replace the first thought and reply with two settled cards. The worktree still exists.
function botCard(i: number, id: string): ThreadEntry {
  if (i === 1) {
    return {
      kind: 'decision',
      id,
      format: 1,
      version: 1,
      title: 'Choose a layout',
      context: 'Project overview',
      options: ['Grid', 'List'].map((label) => ({
        id: label.toLowerCase(),
        label,
        summary: `${label} view`,
        then: `Use the ${label} layout`,
        preview: { kind: 'artifact', artifactId: 'overview', artifactVersion: 1, frame: label },
      })),
      compare: 'side',
      blocking: false,
      status: 'answered',
      answer: { kind: 'pick', optionId: 'grid', optionLabel: 'Grid', answeredAt: 2 },
      fallbackMarkdown: 'Choose a layout: Grid or List',
      after: null,
      at: i,
    }
  }
  return {
    kind: 'bot_delivery',
    id,
    botId: 'bot',
    requestId: 'request-1',
    title: 'Update overview',
    projectName: 'Project',
    projectPath,
    targetHostId: null,
    branch: 'feature/grid',
    sessionId: 'work-1',
    delivery: {
      summary: 'Updated the overview layout',
      checks: [{ name: 'Tests', ok: true, count: 12 }],
      checksMs: 1200,
      rule: 'Push the branch',
      steps: [{ kind: 'push', state: 'done' }],
      base: 'main',
      added: 9,
      removed: 5,
      files: 1,
      reportedAt: i,
    },
    after: `message-${i - 1}`,
  }
}

function entry(i: number): ThreadEntry {
  const id = `message-${i}`
  if (scenario === 'bot' && (i === 1 || i === 18)) return botCard(i, id)
  if (scenario === 'code') {
    if (i % 200 === 18) {
      return {
        kind: 'artifact',
        id,
        artifactId: `report-${i}`,
        title: `Report ${i}`,
        action: 'create',
        version: 1,
        writes: 1,
        after: `message-${i - 1}`,
      }
    }
    if (i % 20 >= 2 && i % 20 <= 4) {
      const path = `src/file-${i}.ts`
      return {
        kind: 'tool',
        id,
        toolKind: 'edit',
        title: 'Edit file',
        status: 'completed',
        locations: [{ path }],
        permission: null,
        permissionResult: null,
        content: [
          {
            type: 'diff',
            path,
            oldText: `// Before ${i} `.padEnd(1300, 'x'),
            newText: `// After ${i} `.padEnd(1300, 'y'),
          },
        ],
      }
    }
  }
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
          ...(scenario === 'bot'
            ? { origin: 'bot_main', bot: { botId: 'bot', role: 'main' } }
            : { origin: 'user' }),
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
  const entryIds = entries.slice(entries[1]?.kind === 'thought' ? 1 : 2, 18).map((item) => item.id)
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
