import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_METHODS } from '@shared/agent-host'
import { hostRequestLimit } from '@shared/host-request-limits'
import { isOtherHostMethod } from '@shared/host-sessions'
import type { HostConnection, HostStatus } from '@shared/remote/hosts'
import { QUEUE_REORDER_FEATURE } from '@shared/remote/protocol'
import type { QueuedPrompt, SessionView } from '@shared/thread'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { onHost } from '@renderer/lib/host-paths'
import { useAgentsStore } from '@renderer/stores/agents'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import {
  applyQueueMove,
  computeQueueMenuMove,
  computeQueueMoveBeforeId,
  computeQueueSettleOffsets,
  hostConnectionSupportsQueueReorder,
  hostSupportsQueueReorder,
  isDndAccessibilityPlugin,
  isFocusWithinQueue,
  isQueueReorderOnly,
  nextQueueListFocusAfterMenuChange,
  queueIdsKey,
  reconcileActiveDrag,
  reconcileMovedHighlight,
  reconcileOpenQueueMenuId,
  reconcileOptimisticQueue,
  reconcileOptimisticState,
  resolveDragOverlayIndex,
  resolveQueueDropAtPoint,
  resolveQueueDropPlan,
  resolveQueueReorderShortcut,
  runQueueMove,
  settleOptimisticState,
  type MovedQueueHighlight,
  type MoveQueuedRpc,
  type OptimisticQueueState,
} from './queue-reorder'
import { QueueStack } from './queue-stack'

const mockPlatform = vi.hoisted(() => ({ isWeb: false }))

vi.mock('@renderer/lib/platform', () => ({
  platform: 'darwin',
  isMac: true,
  isWindows: false,
  get isWeb() {
    return mockPlatform.isWeb
  },
  isHosted: false,
  isRelayPage: false,
  webMode: null,
  webVersion: null,
  windowFrame: 'mac',
  hasBand: false,
  menuCollisionPadding: { top: 40, right: 5, bottom: 5, left: 5 },
  hostPlatform: () => 'darwin',
  modLabel: '⌘',
  shortcutKeys: (shortcut: string) => shortcut.split('+'),
  formatShortcut: (shortcut: string) => shortcut,
  isMod: () => false,
  fileManagerName: () => 'Finder',
}))

vi.mock('@renderer/features/shell/narrow', () => ({
  usePhoneWindow: () => false,
}))

const REMOTE_HOST_ID = '0123456789abcdef0123456789abcdef'
const initialLocale = currentLocale()
const initialHostsState = { ...useHostsStore.getInitialState() }
const initialWebHostState = { ...useWebHostStore.getInitialState() }
const initialAgentsState = { ...useAgentsStore.getInitialState() }

function makePrompt(id: string, text: string): QueuedPrompt {
  return {
    id,
    content: [{ type: 'text', text }],
    at: 1000,
  }
}

function makeHostStatus(id: string, connection: HostConnection): HostStatus {
  return {
    id,
    publicKey: 'pk',
    name: 'Remote Mac',
    platform: 'darwin',
    version: '0.2.5',
    addresses: [],
    deviceName: 'My Mac',
    addedAt: 1,
    lastOnlineAt: 1,
    removed: false,
    connection,
  }
}

function makeSession(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: 'session-1',
    agentId: 'fake-agent',
    projectPath: '/tmp/project',
    acpSessionId: 'acp-1',
    status: 'running',
    title: 'Queue test',
    config: [],
    commands: [],
    usage: null,
    error: null,
    turnStartedAt: 1000,
    turnStartUsed: null,
    createdAt: 1000,
    updatedAt: 1000,
    parentId: null,
    origin: 'user',
    subagent: null,
    routine: null,
    queue: [makePrompt('q1', 'First'), makePrompt('q2', 'Second'), makePrompt('q3', 'Third')],
    queuePaused: false,
    ...overrides,
  }
}

function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n, children: element }))
}

beforeEach(() => {
  mockPlatform.isWeb = false
  applyLanguage('en')
  Object.assign(useHostsStore.getInitialState(), initialHostsState, { status: null })
  Object.assign(useWebHostStore.getInitialState(), initialWebHostState, { host: null })
  Object.assign(useAgentsStore.getInitialState(), initialAgentsState, { byId: {}, byHost: {} })
  useHostsStore.setState(useHostsStore.getInitialState(), true)
  useWebHostStore.setState(useWebHostStore.getInitialState(), true)
  useAgentsStore.setState(useAgentsStore.getInitialState(), true)
})

afterEach(() => {
  mockPlatform.isWeb = false
  applyLanguage(initialLocale)
  Object.assign(useHostsStore.getInitialState(), initialHostsState)
  Object.assign(useWebHostStore.getInitialState(), initialWebHostState)
  Object.assign(useAgentsStore.getInitialState(), initialAgentsState)
})

describe('queue reorder protocol contract', () => {
  it('registers sessions.moveQueued in HOST_METHODS, remote allowlist, limits, and feature bit', () => {
    expect(QUEUE_REORDER_FEATURE).toBe('queue-reorder')
    expect(HOST_METHODS).toContain('sessions.moveQueued')
    expect(isOtherHostMethod('sessions.moveQueued')).toBe(true)
    expect(hostRequestLimit('sessions.moveQueued')).toBe(hostRequestLimit('sessions.unqueue'))
  })
})

describe('queue reorder drag beforeItemId calculation', () => {
  const ids = ['q1', 'q2', 'q3', 'q4']

  it('computes beforeItemId when dragging earlier in the queue', () => {
    expect(resolveQueueDropPlan(ids, 'q3', 'q1', 'before')).toEqual({
      itemId: 'q3',
      beforeItemId: 'q1',
      toIndex: 0,
      targetItemId: 'q1',
      position: 'before',
    })
    expect(resolveQueueDropPlan(ids, 'q4', 'q2', 'before')).toEqual({
      itemId: 'q4',
      beforeItemId: 'q2',
      toIndex: 1,
      targetItemId: 'q2',
      position: 'before',
    })
    expect(resolveQueueDropPlan(ids, 'q4', 'q1', 'after')).toEqual({
      itemId: 'q4',
      beforeItemId: 'q2',
      toIndex: 1,
      targetItemId: 'q1',
      position: 'after',
    })
  })

  it('computes beforeItemId when dragging later in the queue', () => {
    expect(resolveQueueDropPlan(ids, 'q1', 'q2', 'after')).toEqual({
      itemId: 'q1',
      beforeItemId: 'q3',
      toIndex: 1,
      targetItemId: 'q2',
      position: 'after',
    })
    expect(resolveQueueDropPlan(ids, 'q1', 'q3', 'before')).toEqual({
      itemId: 'q1',
      beforeItemId: 'q3',
      toIndex: 1,
      targetItemId: 'q3',
      position: 'before',
    })
    expect(resolveQueueDropPlan(ids, 'q1', 'q3', 'after')).toEqual({
      itemId: 'q1',
      beforeItemId: 'q4',
      toIndex: 2,
      targetItemId: 'q3',
      position: 'after',
    })
  })

  it('computes beforeItemId: null when dragging to the end of the queue', () => {
    expect(resolveQueueDropPlan(ids, 'q1', 'q4', 'after')).toEqual({
      itemId: 'q1',
      beforeItemId: null,
      toIndex: 3,
      targetItemId: 'q4',
      position: 'after',
    })
    expect(resolveQueueDropPlan(ids, 'q2', 'q4', 'after')).toEqual({
      itemId: 'q2',
      beforeItemId: null,
      toIndex: 3,
      targetItemId: 'q4',
      position: 'after',
    })
    expect(computeQueueMoveBeforeId(ids, 'q1', 3)).toEqual({
      itemId: 'q1',
      beforeItemId: null,
      toIndex: 3,
    })
  })

  it('returns null for no-op drops adjacent to the dragged item', () => {
    expect(resolveQueueDropPlan(ids, 'q2', 'q1', 'after')).toBeNull()
    expect(resolveQueueDropPlan(ids, 'q2', 'q2', 'before')).toBeNull()
    expect(resolveQueueDropPlan(ids, 'q2', 'q2', 'after')).toBeNull()
    expect(resolveQueueDropPlan(ids, 'q2', 'q3', 'before')).toBeNull()
  })

  it('resolves pointer coordinates to insertion slots and cancels outside drop bounds', () => {
    const listRect = { top: 100, bottom: 260, left: 20, right: 320, height: 160, width: 300 }
    const rows = [
      { id: 'q1', top: 100, bottom: 140, height: 40 },
      { id: 'q2', top: 140, bottom: 180, height: 40 },
      { id: 'q3', top: 180, bottom: 220, height: 40 },
      { id: 'q4', top: 220, bottom: 260, height: 40 },
    ]
    // Drag q3 onto upper half of q1 -> before q1.
    expect(
      resolveQueueDropAtPoint({ ids, draggedId: 'q3', point: { x: 100, y: 110 }, listRect, rows }),
    ).toMatchObject({ itemId: 'q3', beforeItemId: 'q1', toIndex: 0, position: 'before' })
    // Drag q1 onto lower half of q4 -> after q4 (end, beforeItemId: null).
    expect(
      resolveQueueDropAtPoint({ ids, draggedId: 'q1', point: { x: 100, y: 250 }, listRect, rows }),
    ).toMatchObject({ itemId: 'q1', beforeItemId: null, toIndex: 3, position: 'after' })
    // Drag far outside horizontal bounds -> canceled (null).
    expect(
      resolveQueueDropAtPoint({ ids, draggedId: 'q1', point: { x: 500, y: 250 }, listRect, rows }),
    ).toBeNull()
  })
})

describe('queue reorder menu items and keyboard shortcuts', () => {
  const ids = ['q1', 'q2', 'q3']

  it('computes move up, move down, and move to front menu plans', () => {
    expect(computeQueueMenuMove(ids, 'q1', 'up')).toBeNull()
    expect(computeQueueMenuMove(ids, 'q2', 'up')).toEqual({
      itemId: 'q2',
      beforeItemId: 'q1',
      toIndex: 0,
    })
    expect(computeQueueMenuMove(ids, 'q3', 'up')).toEqual({
      itemId: 'q3',
      beforeItemId: 'q2',
      toIndex: 1,
    })

    expect(computeQueueMenuMove(ids, 'q1', 'down')).toEqual({
      itemId: 'q1',
      beforeItemId: 'q3',
      toIndex: 1,
    })
    expect(computeQueueMenuMove(ids, 'q2', 'down')).toEqual({
      itemId: 'q2',
      beforeItemId: null,
      toIndex: 2,
    })
    expect(computeQueueMenuMove(ids, 'q3', 'down')).toBeNull()

    expect(computeQueueMenuMove(ids, 'q1', 'front')).toBeNull()
    expect(computeQueueMenuMove(ids, 'q2', 'front')).toEqual({
      itemId: 'q2',
      beforeItemId: 'q1',
      toIndex: 0,
    })
    expect(computeQueueMenuMove(ids, 'q3', 'front')).toEqual({
      itemId: 'q3',
      beforeItemId: 'q1',
      toIndex: 0,
    })
    expect(computeQueueMenuMove(['q1'], 'q1', 'front')).toBeNull()
  })

  it('recognizes Option+Up/Down and Alt+Up/Down while ignoring plain arrows and IME', () => {
    expect(
      resolveQueueReorderShortcut({
        key: 'ArrowUp',
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBe('up')
    expect(
      resolveQueueReorderShortcut({
        key: 'ArrowDown',
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBe('down')
    expect(
      resolveQueueReorderShortcut({
        key: 'ArrowUp',
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBeNull()
    expect(
      resolveQueueReorderShortcut({
        key: 'ArrowUp',
        altKey: true,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
      }),
    ).toBeNull()
    expect(
      resolveQueueReorderShortcut({
        key: 'ArrowDown',
        altKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        isComposing: true,
      }),
    ).toBeNull()
  })

  it('produces concise localized labels and screen-reader announcements in English and Simplified Chinese', () => {
    expect(i18n.t('yuyu:queueReorder.moreActions', { lng: 'en' })).toBe('Reorder')
    expect(i18n.t('yuyu:queueReorder.moveUp', { lng: 'en' })).toBe('Move up')
    expect(i18n.t('yuyu:queueReorder.moveDown', { lng: 'en' })).toBe('Move down')
    expect(i18n.t('yuyu:queueReorder.moveToFront', { lng: 'en' })).toBe('Move to front')
    expect(i18n.t('yuyu:queueReorder.movedTo', { lng: 'en', position: 2 })).toBe(
      'Moved to position 2',
    )
    expect(i18n.t('yuyu:queueReorder.restoredAt', { lng: 'en', position: 3 })).toBe(
      "Couldn't move. Still at position 3.",
    )
    expect(i18n.t('yuyu:queueReorder.restored', { lng: 'en' })).toBe('Order restored.')
    expect(i18n.t('yuyu:queueReorder.failed', { lng: 'en', reason: 'Timed out' })).toBe(
      "Couldn't reorder: Timed out",
    )

    expect(i18n.t('yuyu:queueReorder.moreActions', { lng: 'zh-CN' })).toBe('调整顺序')
    expect(i18n.t('yuyu:queueReorder.moveUp', { lng: 'zh-CN' })).toBe('上移')
    expect(i18n.t('yuyu:queueReorder.moveDown', { lng: 'zh-CN' })).toBe('下移')
    expect(i18n.t('yuyu:queueReorder.moveToFront', { lng: 'zh-CN' })).toBe('移到最前')
    expect(i18n.t('yuyu:queueReorder.movedTo', { lng: 'zh-CN', position: 2 })).toBe('已移到第 2 条')
    expect(i18n.t('yuyu:queueReorder.restoredAt', { lng: 'zh-CN', position: 3 })).toBe(
      '未能移动，仍在第 3 条',
    )
    expect(i18n.t('yuyu:queueReorder.restored', { lng: 'zh-CN' })).toBe('已恢复原顺序')
    expect(i18n.t('yuyu:queueReorder.failed', { lng: 'zh-CN', reason: '请求超时' })).toBe(
      '没能调整顺序：请求超时',
    )
  })

  it('filters out dnd-kit Accessibility plugins regardless of function name and computes overlay/settle positions', () => {
    function MinifiedA11y(el: Element) {
      el.setAttribute('aria-describedby', 'desc')
      el.setAttribute('aria-roledescription', 'draggable')
    }
    function MinifiedFeedback(el: Element) {
      el.setAttribute('data-dragging', 'true')
    }
    expect(isDndAccessibilityPlugin(MinifiedA11y)).toBe(true)
    expect(isDndAccessibilityPlugin({ plugin: MinifiedA11y })).toBe(true)
    expect(isDndAccessibilityPlugin(MinifiedFeedback)).toBe(false)
    expect(isDndAccessibilityPlugin({ plugin: MinifiedFeedback })).toBe(false)
    expect(isDndAccessibilityPlugin(null)).toBe(false)

    const dropToTop = resolveQueueDropPlan(['q1', 'q2', 'q3', 'q4'], 'q4', 'q1', 'before')
    expect(resolveDragOverlayIndex(3, dropToTop)).toBe(0)
    expect(resolveDragOverlayIndex(3, null)).toBe(3)

    // Keyboard / menu reorder: q4 moves from slot 3 (top 120) to slot 0 (top 0), shifting q1..q3 down by 40.
    const prevTops = new Map([
      ['q1', 0],
      ['q2', 40],
      ['q3', 80],
      ['q4', 120],
    ])
    const nextTops = new Map([
      ['q4', 0],
      ['q1', 40],
      ['q2', 80],
      ['q3', 120],
      ['q5', 160],
    ])
    expect(Object.fromEntries(computeQueueSettleOffsets({ prevTops, nextTops }))).toEqual({
      q4: 120,
      q1: -40,
      q2: -40,
      q3: -40,
    })

    // Pointer drop: q4 slides from overlay release point (-18) into slot 0 (0), while siblings shift by 40.
    expect(
      Object.fromEntries(
        computeQueueSettleOffsets({
          prevTops,
          nextTops,
          dropOrigin: { itemId: 'q4', top: -18 },
        }),
      ),
    ).toEqual({
      q4: -18,
      q1: -40,
      q2: -40,
      q3: -40,
    })

    // Settle guard: only true when the exact same IDs changed order (never on dispatch/remove/add).
    expect(isQueueReorderOnly(['q1', 'q2', 'q3'], ['q3', 'q1', 'q2'])).toBe(true)
    expect(isQueueReorderOnly(['q1', 'q2', 'q3', 'q4'], ['q2', 'q3', 'q4'])).toBe(false)
    expect(isQueueReorderOnly(['q1', 'q2'], ['q1', 'q2', 'q3'])).toBe(false)
    expect(isQueueReorderOnly(['q1', 'q2'], ['q1', 'q3'])).toBe(false)
    expect(isQueueReorderOnly(['q1', 'q2'], ['q1', 'q2'])).toBe(false)
    expect(isQueueReorderOnly(['q1'], ['q1'])).toBe(false)
  })
})

describe('queue reorder optimistic updates and fake host RPC', () => {
  it('applies optimistic moves and reconciles with host queue updates', () => {
    const queue = [makePrompt('q1', 'A'), makePrompt('q2', 'B'), makePrompt('q3', 'C')]
    const moved = applyQueueMove(queue, 'q3', 'q1')
    expect(moved?.queue.map((item) => item.id)).toEqual(['q3', 'q1', 'q2'])
    expect(moved?.toIndex).toBe(0)

    const toEnd = applyQueueMove(queue, 'q1', null)
    expect(toEnd?.queue.map((item) => item.id)).toEqual(['q2', 'q3', 'q1'])
    expect(toEnd?.toIndex).toBe(2)

    expect(applyQueueMove(queue, 'q1', 'q1')).toBeNull()
    expect(applyQueueMove(queue, 'q1', 'missing')).toBeNull()
    expect(applyQueueMove(queue, 'q1', 'q2')).toBeNull()

    // Reconciling drops an item already sent by the host and appends a newly queued item.
    const nextServer = [makePrompt('q2', 'B'), makePrompt('q3', 'C'), makePrompt('q4', 'D')]
    expect(reconcileOptimisticQueue(nextServer, ['q3', 'q1', 'q2']).map((i) => i.id)).toEqual([
      'q3',
      'q2',
      'q4',
    ])
  })

  it('clears optimistic state once the server order changes so returning to an earlier order never resurrects it', () => {
    const initial = [makePrompt('q1', 'A'), makePrompt('q2', 'B'), makePrompt('q3', 'C')]
    const movedServer = [makePrompt('q1', 'A'), makePrompt('q3', 'C'), makePrompt('q2', 'B')]
    let stored: OptimisticQueueState | null = {
      sessionId: 's1',
      baseIds: null,
      order: ['q1', 'q3', 'q2'],
      token: 1,
      inFlight: true,
    }

    // Subcase A: RPC resolves before the host push arrives -> arms baseIds, then clears on push.
    stored = settleOptimisticState(stored, 1, initial)
    expect(stored).toEqual({
      sessionId: 's1',
      baseIds: queueIdsKey(initial),
      order: ['q1', 'q3', 'q2'],
      token: 1,
      inFlight: false,
    })
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(initial))
    expect(stored).not.toBeNull()
    expect(reconcileOptimisticQueue(initial, stored!.order).map((i) => i.id)).toEqual([
      'q1',
      'q3',
      'q2',
    ])

    // Host confirms and pushes [q1, q3, q2]: stored optimistic state is cleared permanently.
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(movedServer))
    expect(stored).toBeNull()

    // Later, another client moves q3 back to the end ([q1, q2, q3]): old optimistic order stays dead.
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(initial))
    expect(stored).toBeNull()
    const displayed = stored ? reconcileOptimisticQueue(initial, stored.order) : initial
    expect(displayed.map((i) => i.id)).toEqual(['q1', 'q2', 'q3'])

    // Subcase B: Host push arrives before RPC resolves -> settleOptimisticState clears immediately.
    const pushedFirst: OptimisticQueueState = {
      sessionId: 's1',
      baseIds: null,
      order: ['q1', 'q3', 'q2'],
      token: 2,
      inFlight: true,
    }
    expect(settleOptimisticState(pushedFirst, 2, movedServer)).toBeNull()

    // Switching sessions also permanently clears stored optimistic state, even while in flight.
    let switched: OptimisticQueueState | null = {
      sessionId: 's1',
      baseIds: null,
      order: ['q3', 'q1', 'q2'],
      token: 3,
      inFlight: true,
    }
    switched = reconcileOptimisticState(switched, 's2', queueIdsKey(initial))
    expect(switched).toBeNull()
    expect(reconcileOptimisticState(switched, 's1', queueIdsKey(initial))).toBeNull()
  })

  it('keeps optimistic order across earlier host pushes during rapid slow-host moves so no keypress is lost', () => {
    const serverQueue0 = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'].map((id) => makePrompt(id, id))
    let serverQueue = serverQueue0
    let stored: OptimisticQueueState | null = null
    let token = 0
    const sentAnchors: Array<string | null> = []

    const pressUp = () => {
      const display = stored ? reconcileOptimisticQueue(serverQueue, stored.order) : serverQueue
      const plan = computeQueueMenuMove(
        display.map((item) => item.id),
        'q6',
        'up',
      )
      expect(plan).not.toBeNull()
      sentAnchors.push(plan!.beforeItemId)
      const applied = applyQueueMove(display, plan!.itemId, plan!.beforeItemId)!
      stored = {
        sessionId: 's1',
        baseIds: null,
        order: applied.queue.map((item) => item.id),
        token: ++token,
        inFlight: true,
      }
      return applied.toIndex
    }

    // Press 1 and 2 before any slow-host reply arrives -> slot 5, then slot 4.
    expect(pressUp()).toBe(4)
    expect(pressUp()).toBe(3)

    // Slow host finishes move #1 and pushes [q1, q2, q3, q4, q6, q5] while move #2 is still in flight.
    serverQueue = ['q1', 'q2', 'q3', 'q4', 'q6', 'q5'].map((id) => makePrompt(id, id))
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(serverQueue))
    stored = settleOptimisticState(stored, 1, serverQueue)
    // Optimistic state MUST survive move #1's push & reply so q6 stays at slot 4 (index 3).
    expect(stored).not.toBeNull()
    expect(reconcileOptimisticQueue(serverQueue, stored!.order).map((i) => i.id)).toEqual([
      'q1',
      'q2',
      'q3',
      'q6',
      'q4',
      'q5',
    ])

    // Press 3, 4, 5 step cleanly 3 -> 2 -> 1 without snapping back or repeating beforeItemId: 'q4'.
    expect(pressUp()).toBe(2)
    serverQueue = ['q1', 'q2', 'q3', 'q6', 'q4', 'q5'].map((id) => makePrompt(id, id))
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(serverQueue))
    stored = settleOptimisticState(stored, 2, serverQueue)
    expect(pressUp()).toBe(1)
    expect(pressUp()).toBe(0)
    expect(sentAnchors).toEqual(['q5', 'q4', 'q3', 'q2', 'q1'])

    // Earlier replies (3, 4) still do not drop token 5; final reply (5) clears optimistic cleanly.
    serverQueue = ['q1', 'q2', 'q6', 'q3', 'q4', 'q5'].map((id) => makePrompt(id, id))
    stored = settleOptimisticState(stored, 3, serverQueue)
    expect(stored?.token).toBe(5)
    serverQueue = ['q6', 'q1', 'q2', 'q3', 'q4', 'q5'].map((id) => makePrompt(id, id))
    stored = reconcileOptimisticState(stored, 's1', queueIdsKey(serverQueue))
    stored = settleOptimisticState(stored, 5, serverQueue)
    expect(stored).toBeNull()
  })

  it('clears active drag state immediately when the dragged item is removed mid-drag', () => {
    const initialIds = ['q1', 'q2', 'q3']
    const initialDrop = resolveQueueDropPlan(initialIds, 'q1', 'q2', 'after')
    expect(initialDrop).toMatchObject({ itemId: 'q1', beforeItemId: 'q3', targetItemId: 'q2' })

    // q1 is sent/dequeued while dragging; two items still remain so canReorder stays true.
    const nextIds = ['q2', 'q3']
    expect(reconcileActiveDrag(nextIds, 'q1', initialDrop)).toEqual({
      draggingId: null,
      dropTarget: null,
    })
  })

  it('reconciles active drag target when a sibling item is removed mid-drag', () => {
    // Case 1: removing q2 while dragging q3 after q1 turns the slot into a no-op.
    const dropAfterQ1 = resolveQueueDropPlan(['q1', 'q2', 'q3'], 'q3', 'q1', 'after')
    expect(dropAfterQ1).toMatchObject({ itemId: 'q3', beforeItemId: 'q2', targetItemId: 'q1' })
    expect(reconcileActiveDrag(['q1', 'q3'], 'q3', dropAfterQ1)).toEqual({
      draggingId: 'q3',
      dropTarget: null,
    })

    // Case 2: removing the target sibling q2 itself clears the stale target before re-resolving.
    const dropAfterQ2 = resolveQueueDropPlan(['q1', 'q2', 'q3', 'q4'], 'q1', 'q2', 'after')
    expect(dropAfterQ2).toMatchObject({ itemId: 'q1', beforeItemId: 'q3', targetItemId: 'q2' })
    expect(reconcileActiveDrag(['q1', 'q3', 'q4'], 'q1', dropAfterQ2)).toEqual({
      draggingId: 'q1',
      dropTarget: null,
    })
  })

  it('recomputes beforeItemId when siblings are reordered mid-drag so drop matches the insertion line', () => {
    // Dragging q1 right below q2 in [q1, q2, q3, q4] initially targets beforeItemId: 'q3'.
    const initialDrop = resolveQueueDropPlan(['q1', 'q2', 'q3', 'q4'], 'q1', 'q2', 'after')
    expect(initialDrop).toEqual({
      itemId: 'q1',
      beforeItemId: 'q3',
      toIndex: 1,
      targetItemId: 'q2',
      position: 'after',
    })

    // Before pointer release, another client moves q3 to the end -> [q1, q2, q4, q3].
    // The painted line below q2 now corresponds to beforeItemId: 'q4', not stale 'q3'.
    const reconciled = reconcileActiveDrag(['q1', 'q2', 'q4', 'q3'], 'q1', initialDrop)
    expect(reconciled).toEqual({
      draggingId: 'q1',
      dropTarget: {
        itemId: 'q1',
        beforeItemId: 'q4',
        toIndex: 1,
        targetItemId: 'q2',
        position: 'after',
      },
    })
    const applied = applyQueueMove(
      [makePrompt('q1', 'A'), makePrompt('q2', 'B'), makePrompt('q4', 'D'), makePrompt('q3', 'C')],
      reconciled.dropTarget!.itemId,
      reconciled.dropTarget!.beforeItemId,
    )
    expect(applied?.queue.map((item) => item.id)).toEqual(['q2', 'q1', 'q4', 'q3'])
  })

  it('keeps moved-row highlight across host confirmation pushes and clears it on session switch, collapse, or removal', () => {
    const highlight: MovedQueueHighlight = {
      sessionId: 's1',
      itemId: 'q3',
      seq: 1,
      token: 1,
    }
    // Survives server queue order changing after host confirms the move.
    expect(reconcileMovedHighlight(highlight, 's1', ['q3', 'q1', 'q2'], true)).toBe(highlight)
    // Clears when the tray closes or reordering is no longer available.
    expect(reconcileMovedHighlight(highlight, 's1', ['q3', 'q1', 'q2'], false)).toBeNull()
    expect(reconcileMovedHighlight(highlight, 's1', ['q3'], true)).toBeNull()
    // Clears when switching sessions or when the moved item leaves the queue.
    expect(reconcileMovedHighlight(highlight, 's2', ['q3', 'q1', 'q2'], true)).toBeNull()
    expect(reconcileMovedHighlight(highlight, 's1', ['q1', 'q2'], true)).toBeNull()
  })

  it('closes an open row reorder menu when its row is sent/removed or reordering turns off', () => {
    // Stays open while the owning row remains in a reorderable queue.
    expect(reconcileOpenQueueMenuId('q2', ['q1', 'q2', 'q3'], true)).toBe('q2')
    // Survives another sibling leaving as long as >= 2 items remain and the owning row is still present.
    expect(reconcileOpenQueueMenuId('q2', ['q2', 'q3'], true)).toBe('q2')
    // Clears immediately when the owning row is sent out or removed.
    expect(reconcileOpenQueueMenuId('q2', ['q1', 'q3'], true)).toBeNull()
    // Clears when the queue shrinks to one item or reordering becomes unavailable (e.g. collapsed/disabled).
    expect(reconcileOpenQueueMenuId('q2', ['q2'], true)).toBeNull()
    expect(reconcileOpenQueueMenuId('q2', ['q1', 'q2', 'q3'], false)).toBeNull()
    expect(reconcileOpenQueueMenuId(null, ['q1', 'q2', 'q3'], true)).toBeNull()
  })

  it('treats focus inside the portaled queue popover as within the queue for unmount handoff', () => {
    const insideRow = { closest: () => null }
    const ownPopover = {
      getAttribute: (name: string) => (name === 'data-queue-popover' ? 'q-a' : null),
    }
    const otherPopover = {
      getAttribute: (name: string) => (name === 'data-queue-popover' ? 'q-b' : null),
    }
    const ownMenuItem = {
      closest: (selector: string) => (selector === '[data-tray-popover]' ? ownPopover : null),
    }
    const ownMenuTextNode = {
      parentElement: {
        closest: (selector: string) => (selector === '[data-tray-popover]' ? ownPopover : null),
      },
    }
    const otherMenuItem = {
      closest: (selector: string) => (selector === '[data-tray-popover]' ? otherPopover : null),
    }
    const outsideComposer = { closest: () => null }
    const root = { contains: (node: unknown) => node === insideRow }

    // Focus inside queue root or inside this queue's portaled [data-tray-popover] hands focus to composer.
    expect(isFocusWithinQueue(root, insideRow, 'q-a')).toBe(true)
    expect(isFocusWithinQueue(root, ownMenuItem, 'q-a')).toBe(true)
    expect(isFocusWithinQueue(root, ownMenuTextNode, 'q-a')).toBe(true)
    // Without an owner ID, any [data-tray-popover] matches.
    expect(isFocusWithinQueue(root, otherMenuItem)).toBe(true)
    // Another queue's portaled popover, outside elements, and null do not steal focus.
    expect(isFocusWithinQueue(root, otherMenuItem, 'q-a')).toBe(false)
    expect(isFocusWithinQueue(root, outsideComposer, 'q-a')).toBe(false)
    expect(isFocusWithinQueue(root, null, 'q-a')).toBe(false)
    expect(isFocusWithinQueue(null, ownMenuItem, 'q-a')).toBe(true)
  })

  it('syncs list focus tracking when a row menu opens (Safari) or closes on focus-out (Tab)', () => {
    // WebKit/Safari: clicking the menu trigger button does not fire focus inside listRef, so
    // opening the menu must mark the list as owning focus even from false.
    expect(nextQueueListFocusAfterMenuChange(false, true, 'trigger-press')).toBe(true)
    expect(nextQueueListFocusAfterMenuChange(true, true, 'trigger-press')).toBe(true)

    // Tabbing out of the portaled popover closes with focus-out before the next tabbable element
    // receives focus; clearing the flag prevents later queue shrinks from hijacking focus when Tab
    // lands outside listRef (while an inside-list target restores it via onFocusCapture).
    expect(nextQueueListFocusAfterMenuChange(true, false, 'focus-out')).toBe(false)
    expect(nextQueueListFocusAfterMenuChange(false, false, 'focus-out')).toBe(false)

    // Escape, item selection, and trigger toggle keep list focus so the row regains focus.
    expect(nextQueueListFocusAfterMenuChange(true, false, 'escape-key')).toBe(true)
    expect(nextQueueListFocusAfterMenuChange(true, false, 'item-press')).toBe(true)
    expect(nextQueueListFocusAfterMenuChange(true, false, 'trigger-press')).toBe(true)

    // Outside click preserves whatever pointerdown already recorded (false for outside, true for inside list).
    expect(nextQueueListFocusAfterMenuChange(false, false, 'outside-press')).toBe(false)
    expect(nextQueueListFocusAfterMenuChange(true, false, 'outside-press')).toBe(true)
  })

  it('keeps optimistic order on moved:true, silently reverts without error on moved:false, and surfaces real errors', async () => {
    const calls: Array<{ sessionId: string; itemId: string; beforeItemId: string | null }> = []
    let nextReply: { moved: boolean } | Error = { moved: true }
    const fakeHost: MoveQueuedRpc = async (params) => {
      calls.push(params)
      if (nextReply instanceof Error) throw nextReply
      return nextReply
    }

    const onSettledOk = vi.fn()
    const onRevertOk = vi.fn()
    const onErrorOk = vi.fn()
    const ok = await runQueueMove({
      sessionId: 's1',
      itemId: 'q3',
      beforeItemId: 'q1',
      moveQueued: fakeHost,
      onSettled: onSettledOk,
      onRevert: onRevertOk,
      onError: onErrorOk,
    })
    expect(ok).toBe(true)
    expect(calls[0]).toEqual({ sessionId: 's1', itemId: 'q3', beforeItemId: 'q1' })
    expect(onSettledOk).toHaveBeenCalledTimes(1)
    expect(onRevertOk).not.toHaveBeenCalled()
    expect(onErrorOk).not.toHaveBeenCalled()

    // Host returns moved: false (e.g. item already sent): revert silently, never show an error.
    nextReply = { moved: false }
    const onRevertNoop = vi.fn()
    const onErrorNoop = vi.fn()
    const noop = await runQueueMove({
      sessionId: 's1',
      itemId: 'q1',
      beforeItemId: null,
      moveQueued: fakeHost,
      onRevert: onRevertNoop,
      onError: onErrorNoop,
    })
    expect(noop).toBe(false)
    expect(calls[1]).toEqual({ sessionId: 's1', itemId: 'q1', beforeItemId: null })
    expect(onRevertNoop).toHaveBeenCalledTimes(1)
    expect(onRevertNoop).toHaveBeenCalledWith('rejected')
    expect(onErrorNoop).not.toHaveBeenCalled()

    // Real RPC error reverts and reports via onError.
    nextReply = new Error('host disconnected')
    const onRevertErr = vi.fn()
    const onErrorErr = vi.fn()
    const failed = await runQueueMove({
      sessionId: 's1',
      itemId: 'q2',
      beforeItemId: 'q1',
      moveQueued: fakeHost,
      onRevert: onRevertErr,
      onError: onErrorErr,
    })
    expect(failed).toBe(false)
    expect(onRevertErr).toHaveBeenCalledTimes(1)
    expect(onRevertErr).toHaveBeenCalledWith('error')
    expect(onErrorErr).toHaveBeenCalledWith('host disconnected')
  })
})

describe('queue reorder capability gating and QueueStack rendering', () => {
  it('checks queue-reorder feature on remote host and web host connections', () => {
    expect(
      hostConnectionSupportsQueueReorder({
        state: 'online',
        relay: 'main',
        features: [QUEUE_REORDER_FEATURE],
      }),
    ).toBe(true)
    expect(
      hostConnectionSupportsQueueReorder({
        state: 'online',
        relay: 'main',
        features: [],
      }),
    ).toBe(false)
    expect(hostConnectionSupportsQueueReorder({ state: 'offline' })).toBe(false)

    const remoteWith = makeHostStatus(REMOTE_HOST_ID, {
      state: 'online',
      relay: 'main',
      features: [QUEUE_REORDER_FEATURE],
    })
    const remoteWithout = makeHostStatus(REMOTE_HOST_ID, {
      state: 'online',
      relay: 'main',
      features: ['load'],
    })
    expect(hostSupportsQueueReorder(REMOTE_HOST_ID, { isWeb: false, hosts: [remoteWith] })).toBe(
      true,
    )
    expect(hostSupportsQueueReorder(REMOTE_HOST_ID, { isWeb: false, hosts: [remoteWithout] })).toBe(
      false,
    )
    expect(hostSupportsQueueReorder(REMOTE_HOST_ID, { isWeb: false, hosts: [] })).toBe(false)

    expect(
      hostSupportsQueueReorder(null, {
        isWeb: true,
        webConnection: { state: 'online', relay: 'main', features: [QUEUE_REORDER_FEATURE] },
      }),
    ).toBe(true)
    expect(
      hostSupportsQueueReorder(null, {
        isWeb: true,
        webConnection: { state: 'online', relay: 'main', features: [] },
      }),
    ).toBe(false)
    expect(hostSupportsQueueReorder(null, { isWeb: true, webConnection: null })).toBe(false)
  })

  it('hides drag handle and reorder menu when remote host lacks queue-reorder capability', () => {
    Object.assign(useHostsStore.getInitialState(), {
      status: {
        self: { name: 'Local', platform: 'darwin', version: '0.2.5', model: 'Mac' },
        hosts: [
          makeHostStatus(REMOTE_HOST_ID, {
            state: 'online',
            relay: 'main',
            features: ['load'],
          }),
        ],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    const html = render(
      createElement(QueueStack, {
        session: makeSession({ projectPath: onHost(REMOTE_HOST_ID, '/repo') }),
        open: true,
        onOpenChange: () => {},
        error: null,
        onError: () => {},
      }),
    )
    expect(html).not.toContain('data-reorderable')
    expect(html).not.toContain('ks-qi__drag')
    expect(html).not.toContain('data-tray-menu-trigger')
    expect(html).not.toContain('aria-keyshortcuts')
  })

  it('shows drag handle and reorder menu when remote host advertises queue-reorder, including paused and Bot sessions', () => {
    Object.assign(useHostsStore.getInitialState(), {
      status: {
        self: { name: 'Local', platform: 'darwin', version: '0.2.5', model: 'Mac' },
        hosts: [
          makeHostStatus(REMOTE_HOST_ID, {
            state: 'online',
            relay: 'main',
            features: [QUEUE_REORDER_FEATURE],
          }),
        ],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    const pausedBotHtml = render(
      createElement(QueueStack, {
        session: makeSession({
          projectPath: onHost(REMOTE_HOST_ID, '/repo'),
          queuePaused: true,
          origin: 'bot_main',
        }),
        open: true,
        onOpenChange: () => {},
        error: null,
        onError: () => {},
      }),
    )
    expect(pausedBotHtml).toContain('data-reorderable')
    expect(pausedBotHtml).toContain('ks-qi__drag')
    expect(pausedBotHtml).toContain('aria-hidden="true"')
    expect(pausedBotHtml).toContain('aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"')
    expect(pausedBotHtml).toContain('data-tray-menu-trigger')
    expect(pausedBotHtml).toContain('aria-live="polite"')
  })

  it('hides drag handle and reorder menu when the queue has only one item', () => {
    Object.assign(useHostsStore.getInitialState(), {
      status: {
        self: { name: 'Local', platform: 'darwin', version: '0.2.5', model: 'Mac' },
        hosts: [
          makeHostStatus(REMOTE_HOST_ID, {
            state: 'online',
            relay: 'main',
            features: [QUEUE_REORDER_FEATURE],
          }),
        ],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    const singleHtml = render(
      createElement(QueueStack, {
        session: makeSession({
          projectPath: onHost(REMOTE_HOST_ID, '/repo'),
          queue: [makePrompt('q1', 'Only one')],
        }),
        open: true,
        onOpenChange: () => {},
        error: null,
        onError: () => {},
      }),
    )
    expect(singleHtml).not.toContain('data-reorderable')
    expect(singleHtml).not.toContain('ks-qi__drag')
    expect(singleHtml).not.toContain('data-tray-menu-trigger')
    expect(singleHtml).not.toContain('aria-keyshortcuts')
  })

  it('gates web client sessions on useWebHostStore connection features', () => {
    mockPlatform.isWeb = true
    Object.assign(useWebHostStore.getInitialState(), {
      host: {
        id: 'web-host',
        name: 'Mac mini',
        platform: 'darwin',
        version: '0.2.5',
        address: null,
        connection: { state: 'online', relay: 'main', features: [] },
        lastOnlineAt: 1,
        device: { id: 'dev-1', name: 'Browser' },
      },
    })
    const withoutFeature = render(
      createElement(QueueStack, {
        session: makeSession(),
        open: true,
        onOpenChange: () => {},
        error: null,
        onError: () => {},
      }),
    )
    expect(withoutFeature).not.toContain('data-reorderable')
    expect(withoutFeature).not.toContain('ks-qi__drag')

    Object.assign(useWebHostStore.getInitialState(), {
      host: {
        id: 'web-host',
        name: 'Mac mini',
        platform: 'darwin',
        version: '0.2.5',
        address: null,
        connection: { state: 'online', relay: 'main', features: [QUEUE_REORDER_FEATURE] },
        lastOnlineAt: 1,
        device: { id: 'dev-1', name: 'Browser' },
      },
    })
    const withFeature = render(
      createElement(QueueStack, {
        session: makeSession(),
        open: true,
        onOpenChange: () => {},
        error: null,
        onError: () => {},
      }),
    )
    expect(withFeature).toContain('data-reorderable')
    expect(withFeature).toContain('ks-qi__drag')
    expect(withFeature).toContain('data-tray-menu-trigger')
  })
})
