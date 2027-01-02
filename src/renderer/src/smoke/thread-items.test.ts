import { describe, expect, it } from 'vitest'
import {
  prependEntries,
  type FromYuyuEvent,
  type ThreadEntry,
  type ThreadState,
} from '@shared/thread'
import {
  buildItems,
  estimateOf,
  inheritPrependCaches,
  lastSent,
  replyKeys,
  signatureOf,
} from '../features/session/thread-items'
import {
  buildItemsIncremental,
  planShowMoreWindow,
  PREFETCH_ITEMS,
  shiftWindowOnItemsChange,
  shouldPrefetchOlder,
} from '../features/session/thread-paging'

function threadState(entries: ThreadEntry[]): ThreadState {
  return {
    session: {
      id: 's1',
      agentId: 'antigravity',
      projectPath: '/repo',
      title: 'Test',
      origin: 'user',
      status: 'idle',
      commands: [],
      config: [],
      turnStartedAt: null,
    },
    order: entries.map((entry) => entry.id),
    byId: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    hasOlder: false,
    loadingOlder: false,
  } as unknown as ThreadState
}

function userEntry(
  id: string,
  text: string,
  extra: Partial<Extract<ThreadEntry, { kind: 'user' }>> = {},
): ThreadEntry {
  return {
    kind: 'user',
    id,
    content: [{ type: 'text', text }],
    at: 1,
    ...extra,
  }
}

function dividerEntry(id: string, event: FromYuyuEvent): ThreadEntry {
  return userEntry(id, 'Continue from where you left off.', {
    kettu: true,
    from: { sessionId: '', title: '', report: false, event },
  })
}

function editTool(id: string, path: string): ThreadEntry {
  return {
    kind: 'tool',
    id,
    title: `Edit ${path}`,
    toolKind: 'edit',
    status: 'completed',
    content: [{ type: 'diff', path, oldText: 'a\n', newText: 'b\n' }],
    locations: [{ path }],
    permission: null,
    permissionResult: null,
  }
}

function execTool(id: string, title: string): ThreadEntry {
  return {
    kind: 'tool',
    id,
    title,
    toolKind: 'execute',
    status: 'completed',
    content: [],
    locations: [],
    permission: null,
    permissionResult: null,
  }
}

function agentEntry(id: string, markdown: string): ThreadEntry {
  return {
    kind: 'agent',
    id,
    markdown,
    attachments: [],
    streaming: false,
    at: 2,
  }
}

function thoughtEntry(id: string, markdown: string): ThreadEntry {
  return {
    kind: 'thought',
    id,
    markdown,
    streaming: false,
  }
}

function turnEnd(id: string): ThreadEntry {
  return {
    kind: 'turn_end',
    id,
    stopReason: 'end_turn',
    durationMs: 1000,
  }
}

describe('signatureOf Kettu divider events and multi-round tool accumulation', () => {
  it('keeps pre-restart edits attached to the final reply across update-restart and background-ended rounds', () => {
    const state = threadState([
      userEntry('u1', '按推荐的'),
      editTool('t-edit-1', '/repo/a.ts'),
      editTool('t-edit-2', '/repo/b.ts'),
      dividerEntry('u-resumed', { kind: 'resumed', reason: 'update', version: '0.1.111' }),
      execTool('t-test', 'pnpm test'),
      agentEntry('a1', '正在等待单元测试执行完成'),
      turnEnd('e1'),
      {
        kind: 'notice',
        id: 'n-bg',
        severity: 'info',
        title: '后台任务结束',
        backgroundEnded: true,
      },
      execTool('t-verify', 'chrome verify'),
      agentEntry('a2', '校验全部通过，回我 OK 即可提交'),
      turnEnd('e2'),
    ])

    const signature = signatureOf(state)
    expect(signature).toBe('uttotaebtae')
    expect(lastSent(state.order, signature)).toBe('u1')

    const items = buildItems(state.order, signature, false, true)
    expect(items.filter((item) => item.type === 'entry' && item.id === 'n-bg')).toHaveLength(1)
    const replies = items.filter(
      (item): item is Extract<typeof item, { type: 'reply' }> => item.type === 'reply',
    )
    expect(replies).toMatchObject([
      { agentIds: ['a1'], toolIds: [] },
      { agentIds: ['a2'], toolIds: ['t-edit-1', 't-edit-2', 't-test', 't-verify'] },
    ])
  })

  it('treats all Kettu continuation divider events as non-turn-boundary entries', () => {
    const events: FromYuyuEvent[] = [
      { kind: 'resumed', reason: 'update', version: '0.1.111' },
      { kind: 'resumed', reason: 'restart' },
      { kind: 'resumed', reason: 'crash' },
      { kind: 'retried' },
      { kind: 'file_access_reopened' },
      { kind: 'file_access_allowed', label: 'Documents' },
    ]
    for (const event of events) {
      const state = threadState([
        userEntry('u1', 'fix it'),
        editTool('t1', '/repo/a.ts'),
        dividerEntry('u-div', event),
        agentEntry('a1', 'done'),
        turnEnd('e1'),
      ])
      const signature = signatureOf(state)
      expect(signature).toBe('utoae')
      const replies = buildItems(state.order, signature, false, true).filter(
        (item): item is Extract<typeof item, { type: 'reply' }> => item.type === 'reply',
      )
      expect(replies).toMatchObject([{ agentIds: ['a1'], toolIds: ['t1'] }])
    }
  })
})

describe('mid-turn steer turn_steps grouping (#13477)', () => {
  it('keeps pre-steer partial assistant text in the main stream when tool calls happen after the steer', () => {
    const state = threadState([
      userEntry('u1', 'Inspect the build'),
      thoughtEntry('h1', 'Initial thought'),
      agentEntry('a1', 'Partial answer emitted before steering'),
      userEntry('s1', 'Switch to checking tests', { steered: true }),
      execTool('t1', 'pnpm test'),
      agentEntry('a2', 'Tests pass.'),
      turnEnd('e1'),
    ])

    const signature = signatureOf(state)
    expect(signature).toBe('uhastae')

    const items = buildItems(state.order, signature, false, true)
    expect(items.map((item) => (item.type === 'entry' ? item.id : item.type))).toEqual([
      'u1',
      'turn_steps',
      'a1',
      's1',
      'turn_steps',
      'a2',
      'reply',
    ])
    expect(items[1]).toMatchObject({ type: 'turn_steps', ids: ['h1'] })
    expect(items[4]).toMatchObject({ type: 'turn_steps', ids: ['t1'] })
  })

  it('does not fold pre-steer partial assistant text into turn_steps when a trailing thought precedes the steer', () => {
    const state = threadState([
      userEntry('u1', 'Explain the architecture'),
      agentEntry('a1', 'First part of the answer before steer'),
      thoughtEntry('h1', 'Interleaved trailing thought'),
      userEntry('s1', 'Run the linter too', { steered: true }),
      execTool('t1', 'pnpm lint'),
      agentEntry('a2', 'Lint is clean.'),
      turnEnd('e1'),
    ])

    const signature = signatureOf(state)
    expect(signature).toBe('uahstae')

    const items = buildItems(state.order, signature, false, true)
    expect(items.map((item) => (item.type === 'entry' ? item.id : item.type))).toEqual([
      'u1',
      'a1',
      'turn_steps',
      's1',
      'turn_steps',
      'a2',
      'reply',
    ])
    expect(items[2]).toMatchObject({ type: 'turn_steps', ids: ['h1'] })
    expect(items[4]).toMatchObject({ type: 'turn_steps', ids: ['t1'] })
  })

  it('preserves pre-steer partial text across multiple steers while still folding pre-tool commentary', () => {
    const state = threadState([
      userEntry('u1', 'Audit and fix'),
      thoughtEntry('h1', 'Plan'),
      agentEntry('a0', 'Checking file first'),
      editTool('t0', '/repo/a.ts'),
      agentEntry('a1', 'Updated a.ts, next looking at b.ts'),
      thoughtEntry('h2', 'Considering b.ts'),
      userEntry('s1', 'Also check c.ts', { steered: true }),
      execTool('t1', 'rg foo c.ts'),
      agentEntry('a2', 'Checked c.ts'),
      thoughtEntry('h3', 'Wrapping up'),
      userEntry('s2', 'Run typecheck', { steered: true }),
      execTool('t2', 'pnpm typecheck:fast'),
      agentEntry('a3', 'All clean.'),
      turnEnd('e1'),
    ])

    const signature = signatureOf(state)
    expect(signature).toBe('uhatahstahstae')

    const items = buildItems(state.order, signature, false, true)
    expect(items.map((item) => (item.type === 'entry' ? item.id : item.type))).toEqual([
      'u1',
      'turn_steps',
      'a1',
      'turn_steps',
      's1',
      'turn_steps',
      'a2',
      'turn_steps',
      's2',
      'turn_steps',
      'a3',
      'reply',
    ])
    expect(items[1]).toMatchObject({ type: 'turn_steps', ids: ['h1', 'a0', 't0'] })
    expect(items[3]).toMatchObject({ type: 'turn_steps', ids: ['h2'] })
    expect(items[5]).toMatchObject({ type: 'turn_steps', ids: ['t1'] })
    expect(items[7]).toMatchObject({ type: 'turn_steps', ids: ['h3'] })
    expect(items[9]).toMatchObject({ type: 'turn_steps', ids: ['t2'] })
  })
})

describe('incremental older-page merging and prefetch guards', () => {
  it('reuses existing suffix Item references and matches full buildItems on turn-aligned and mid-turn prepends', () => {
    const tailEntries = [
      userEntry('u2', 'second turn'),
      editTool('t2', '/repo/b.ts'),
      agentEntry('a2', 'second answer'),
      turnEnd('e2'),
      userEntry('u3', 'third turn'),
      agentEntry('a3', 'third answer'),
      turnEnd('e3'),
    ]
    const tailState = threadState(tailEntries)
    const tailSig = signatureOf(tailState)
    const prev = buildItemsIncremental(null, tailState.order, tailSig, false, true, null)

    const olderEntries = [
      userEntry('u1', 'first turn'),
      editTool('t1', '/repo/a.ts'),
      agentEntry('a1', 'first answer'),
      turnEnd('e1'),
    ]
    const mergedState = prependEntries(tailState, olderEntries)
    inheritPrependCaches(tailState, mergedState, olderEntries.length)
    const mergedSig = signatureOf(mergedState)
    expect(mergedSig).toBe(signatureOf(threadState([...olderEntries, ...tailEntries])))

    const next = buildItemsIncremental(prev, mergedState.order, mergedSig, false, true, null)
    const fullItems = buildItems(mergedState.order, mergedSig, false, true, null)
    expect(next.items).toEqual(fullItems)
    expect(next.replies).toEqual(replyKeys(fullItems))
    expect(next.prependDelta).toBe(fullItems.length - prev.items.length)
    for (let i = 0; i < prev.items.length; i++) {
      expect(next.items[next.prependDelta + i]).toBe(prev.items[i])
    }
    // Cached structural estimates stay valid after inheriting caches across prepend.
    const tailReply = prev.items.find((item) => item.type === 'reply')!
    expect(estimateOf(tailReply, mergedState.byId)).toBe(estimateOf(tailReply, tailState.byId))

    // Mid-turn boundary (tail starts with agent/turn_end before first user turn) must still match full build.
    const midTail = [
      agentEntry('a1-late', 'late part of turn 1'),
      turnEnd('e1-late'),
      ...tailEntries,
    ]
    const midTailState = threadState(midTail)
    const midPrev = buildItemsIncremental(
      null,
      midTailState.order,
      signatureOf(midTailState),
      false,
      true,
      null,
    )
    const midPrefix = [userEntry('u1-early', 'turn 1 start'), editTool('t1-early', '/repo/x.ts')]
    const midMerged = prependEntries(midTailState, midPrefix)
    inheritPrependCaches(midTailState, midMerged, midPrefix.length)
    const midNext = buildItemsIncremental(
      midPrev,
      midMerged.order,
      signatureOf(midMerged),
      false,
      true,
      null,
    )
    const midFull = buildItems(midMerged.order, signatureOf(midMerged), false, true, null)
    expect(midNext.items).toEqual(midFull)
    expect(midNext.replies).toEqual(replyKeys(midFull))
    // Suffix starting from `u2` reuses exact previous object references.
    const u2PrevIdx = midPrev.items.findIndex((i) => i.key === 'u2')
    const u2NextIdx = midNext.items.findIndex((i) => i.key === 'u2')
    for (let i = 0; i < midPrev.items.length - u2PrevIdx; i++) {
      expect(midNext.items[u2NextIdx + i]).toBe(midPrev.items[u2PrevIdx + i])
    }
  })

  it('clears latest on prepended replies even when followed by a trailing notice', () => {
    const tailEntries = [
      userEntry('u2', 'second turn'),
      agentEntry('a2', 'second answer'),
      turnEnd('e2'),
    ]
    const tailState = threadState(tailEntries)
    const prev = buildItemsIncremental(
      null,
      tailState.order,
      signatureOf(tailState),
      false,
      true,
      null,
    )

    const olderEntries: ThreadEntry[] = [
      userEntry('u1', 'first turn'),
      agentEntry('a1', 'first answer'),
      turnEnd('e1'),
      {
        kind: 'notice',
        id: 'n1',
        severity: 'warning',
        title: 'Notice emitted after the reply',
      },
    ]
    const mergedState = prependEntries(tailState, olderEntries)
    inheritPrependCaches(tailState, mergedState, olderEntries.length)
    const mergedSig = signatureOf(mergedState)

    const next = buildItemsIncremental(prev, mergedState.order, mergedSig, false, true, null)
    const full = buildItems(mergedState.order, mergedSig, false, true, null)
    expect(next.items).toEqual(full)
    expect(next.replies).toEqual(replyKeys(full))
    const replies = next.items.filter(
      (item): item is Extract<typeof item, { type: 'reply' }> => item.type === 'reply',
    )
    expect(replies.map((r) => [r.key, r.latest])).toEqual([
      ['reply:u1', false],
      ['reply:u2', true],
    ])
  })

  it('shifts virtualized window ranges in O(1) using prependDelta and gates silent prefetch safely', () => {
    const prevItems = [
      { key: 'u2', type: 'entry', id: 'u2', turnStart: true, char: 'u' },
      { key: 'a2', type: 'entry', id: 'a2', turnStart: false, char: 'a' },
      { key: 'u3', type: 'entry', id: 'u3', turnStart: true, char: 'u' },
    ] as const
    const nextItems = [
      { key: 'u1', type: 'entry', id: 'u1', turnStart: true, char: 'u' },
      { key: 'a1', type: 'entry', id: 'a1', turnStart: false, char: 'a' },
      ...prevItems,
    ] as const
    const shifted = shiftWindowOnItemsChange({ items: prevItems, start: 1, end: 2 }, nextItems, 2)
    expect(shifted).toMatchObject({ start: 3, end: 4, items: nextItems })

    const view = { scrollTop: 120, clientHeight: 800 }
    expect(shouldPrefetchOlder(view, true, PREFETCH_ITEMS)).toBe(true)
    expect(shouldPrefetchOlder(view, true, PREFETCH_ITEMS + 1)).toBe(false)
    expect(shouldPrefetchOlder(view, true, 0)).toBe(true)
    expect(shouldPrefetchOlder(view, true, -1)).toBe(false)
    expect(shouldPrefetchOlder(view, false, PREFETCH_ITEMS)).toBe(false)
    expect(shouldPrefetchOlder(null, true, PREFETCH_ITEMS)).toBe(false)
    expect(shouldPrefetchOlder({ scrollTop: 1200, clientHeight: 800 }, true, PREFETCH_ITEMS)).toBe(
      false,
    )

    // Sliding window batches eviction by 32-item hysteresis instead of evicting every 4 items.
    expect(planShowMoreWindow(null, 0, 120, 96, true)).toBeNull()
    expect(planShowMoreWindow(null, 0, 130, 96, true)).toEqual({
      start: 0,
      end: 95,
      measureBeforeEvict: true,
    })
    expect(planShowMoreWindow({ start: 20, end: 115 }, 16, 200, 96, true)).toEqual({
      start: 16,
      end: 115,
      measureBeforeEvict: false,
    })
    expect(planShowMoreWindow({ start: 36, end: 160 }, 32, 200, 96, true)).toEqual({
      start: 32,
      end: 127,
      measureBeforeEvict: true,
    })
    expect(planShowMoreWindow({ start: 36, end: 160 }, 32, 200, 96, false)).toEqual({
      start: 32,
      end: 160,
      measureBeforeEvict: false,
    })
  })
})
