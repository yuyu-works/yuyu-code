import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TaskView } from '@shared/workflow'
import { IDLE_DAY_MS, type IdleArchiveHold } from '../sessions/idle-archive'
import { TaskEngine } from './engine'
import { parseWorkflow } from './format'
import type { TaskGit } from './git'
import type { TaskIdleDeps } from './idle-archive'
import { emptyWorkflowsFile, WorkflowLibrary } from './library'
import { taskRecordOf, type LaneRecord, type RoundRecord, type TaskRecord } from './model'

const NOW = 1_750_000_000_000
const WEEK = 7 * IDLE_DAY_MS
const ID = 't-000000000001'
const OTHER = 't-000000000002'
const WINDOW = 'window-1'
const PHONE = 'phone-port'
const SHIP = parseWorkflow(`format: 2
name: Ship
steps:
  - id: build
    name: Build
    prompt: Build it.
    next: check
  - id: check
    name: Check
    prompt: Check it.
    next: done
`).workflow!

let dir: string
let clock: number
let engines: TaskEngine[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'kettu-idle-tasks-'))
  clock = NOW
  engines = []
})

afterEach(() => {
  for (const engine of engines) engine.close()
  rmSync(dir, { recursive: true, force: true })
})

function round(stepId: string, overrides: Partial<RoundRecord> = {}): RoundRecord {
  return {
    id: `r-${stepId}`,
    stepId,
    n: 1,
    state: 'done',
    by: { agentId: 'claude-code', model: null, effort: null },
    pickedBy: { kind: 'first' },
    reason: null,
    sessionId: `s-${stepId}`,
    lane: 'main',
    queuedAt: NOW - 11 * IDLE_DAY_MS,
    startedAt: NOW - 11 * IDLE_DAY_MS,
    endedAt: NOW - 10 * IDLE_DAY_MS,
    outcome: null,
    note: null,
    document: null,
    sentBack: null,
    retryNote: null,
    stuck: null,
    asking: false,
    merge: null,
    reminded: false,
    turned: false,
    picks: null,
    reviewShared: false,
    ...overrides,
  }
}

function lane(overrides: Partial<LaneRecord> = {}): LaneRecord {
  return {
    id: 'main',
    parent: null,
    worktree: null,
    base: null,
    state: 'open',
    createdAt: NOW - 11 * IDLE_DAY_MS,
    ...overrides,
  }
}

const worktree = (name: string): LaneRecord['worktree'] => ({
  path: path.join(dir, name),
  branch: name,
  base: 'main',
  baseOid: 'a'.repeat(40),
})

/** A task that ended ten days ago, with a session for each of its two steps. */
function ended(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: ID,
    projectPath: '/repo',
    title: 'Ship it',
    text: 'Ship it',
    workflowId: 'wf',
    workflowName: SHIP.name,
    workflowSource: 'user',
    workflowHash: 'hash',
    workflow: SHIP,
    first: { agentId: 'claude-code', options: {} },
    outside: false,
    pins: {},
    status: 'done',
    end: 'done',
    rounds: [round('build'), round('check')],
    waiting: [],
    lanes: [lane()],
    arrows: {},
    extra: {},
    ahead: {},
    notes: [],
    ending: null,
    needing: false,
    from: null,
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: NOW - 11 * IDLE_DAY_MS,
    updatedAt: NOW - 10 * IDLE_DAY_MS,
    endedAt: NOW - 10 * IDLE_DAY_MS,
    ...overrides,
  }
}

/** An engine over these stored tasks, with a stand-in for what the host tells of the sessions. */
async function harness(stored: TaskRecord[], idle: Partial<TaskIdleDeps> | null = {}) {
  const store = new Map(stored.map((task) => [task.id, structuredClone(task)]))
  const archived = new Set<string>()
  const changed: TaskView[] = []
  const warnings: string[] = []
  const engine = new TaskEngine({
    store: {
      put: async (task) => {
        store.set(task.id, structuredClone(task))
        return null
      },
      all: async () => [...store.values()].map((task) => structuredClone(task)),
      remove: async (id) => {
        store.delete(id)
        return null
      },
    },
    library: new WorkflowLibrary({
      dir,
      file: { load: async () => emptyWorkflowsFile(), save: () => {}, flush: async () => {} },
      knownTools: () => ({ mcp: new Set(), skills: new Set() }),
      log: () => {},
    }),
    sessions: {
      createStep: () => Promise.reject(new Error('starts nothing')),
      send: async () => {},
      cancel: async () => {},
      withdrawPending: () => {},
      delete: async () => {},
      has: () => true,
    },
    titleTask: async () => null,
    worktrees: null,
    git: {} as TaskGit,
    documents: {
      written: async () => ({ ok: false, why: 'not_written' }),
      openComments: async () => [],
    },
    resolveProject: async (folder) => folder,
    agents: () => [],
    optionsOf: () => ({}),
    pickOf: (agentId) => ({ agentId, model: null, effort: null }),
    events: {
      changed: (view) => changed.push(view),
      removed: () => {},
      attention: () => {},
    },
    ...(idle
      ? {
          idle: {
            taskHold: () => null,
            stepHold: (id: string) => (archived.has(id) ? 'gone' : null),
            stepWorkHold: async () => null,
            archiveStep: async (id: string) => void archived.add(id),
            restoreStep: async (id: string) => void archived.delete(id),
            ...idle,
          },
        }
      : {}),
    log: (level, message) => {
      if (level === 'warn') warnings.push(message)
    },
    now: () => clock,
  })
  engines.push(engine)
  await engine.load()
  changed.length = 0
  return { engine, store, archived, changed, warnings }
}

type Harness = Awaited<ReturnType<typeof harness>>

/** Archives the one task alone; resolves to what held it. */
async function outcome(h: Harness): Promise<IdleArchiveHold | null> {
  const before = structuredClone(h.store.get(ID))
  const count = await h.engine.countInactive(WEEK)
  const held = await h.engine.archiveInactive(ID, WEEK)
  // What the user is told is what happens.
  expect(count).toBe(held === null ? 1 : 0)
  if (held === null) {
    expect(h.engine.get(ID).archivedAt).toBe(clock)
  } else {
    expect(h.store.get(ID)).toEqual(before)
    expect([...h.archived]).toEqual([])
  }
  return held
}

describe('archiving one task that ended', () => {
  it('takes the whole task, with the sessions of its steps, and tells the clients', async () => {
    for (const status of ['done', 'dropped', 'cancelled'] as const) {
      const h = await harness([ended({ status, end: status === 'cancelled' ? null : status })])
      expect(h.engine.inactiveTasks(WEEK)).toEqual([ID])
      expect(await outcome(h)).toBeNull()
      expect([...h.archived]).toEqual(['s-build', 's-check'])
      expect(h.changed.at(-1)).toMatchObject({ id: ID, archivedAt: NOW })
      // It is no activity of the task's own, and it is stored to be restored whole.
      expect(h.store.get(ID)).toMatchObject({
        updatedAt: NOW - 10 * IDLE_DAY_MS,
        archivedSessions: ['s-build', 's-check'],
      })
      expect(taskRecordOf(h.store.get(ID))).toEqual(h.store.get(ID))
      expect(h.engine.inactiveTasks(WEEK)).toEqual([])
    }
  })

  const DAY_AGO = NOW - IDLE_DAY_MS
  it.each<[string, IdleArchiveHold, Partial<TaskRecord>]>([
    [
      'one that waits for someone',
      'in-use',
      {
        status: 'running',
        end: null,
        endedAt: null,
        rounds: [round('build', { state: 'person' })],
      },
    ],
    [
      'one that waits for a review',
      'in-use',
      {
        status: 'running',
        end: null,
        endedAt: null,
        rounds: [round('build', { state: 'reviewing' })],
      },
    ],
    [
      'one that an error stopped',
      'in-use',
      {
        status: 'running',
        end: null,
        endedAt: null,
        rounds: [
          round('build', { state: 'stuck', stuck: { reason: 'start_failed', detail: null } }),
        ],
      },
    ],
    ['one active since', 'active', { updatedAt: NOW - WEEK + 1 }],
    ['one that ended since', 'active', { endedAt: NOW - WEEK + 1 }],
    ['one restored since', 'active', { unarchivedAt: NOW - WEEK + 1 }],
    ['one open within the last day', 'opened', { viewedAt: DAY_AGO + 1 }],
    ['one without a time', 'time', { updatedAt: 0, endedAt: null }],
    ['one that ended in the future', 'time', { endedAt: NOW + IDLE_DAY_MS }],
    ['one restored in the future', 'time', { unarchivedAt: NOW + IDLE_DAY_MS }],
    ['one opened in the future', 'time', { viewedAt: NOW + IDLE_DAY_MS }],
    ['a pinned one', 'pinned', { pinnedAt: DAY_AGO }],
    ['one whose end was not seen', 'attention', { unread: true }],
    ['one marked unread', 'attention', { unread: true, manualUnread: true }],
    ['one archived already', 'gone', { archivedAt: DAY_AGO }],
    [
      'one with a step on another computer',
      'remote',
      { rounds: [round('build', { hostId: 'mini' }), round('check')] },
    ],
  ])('passes over %s', async (_name, hold, overrides) => {
    expect(await outcome(await harness([ended(overrides)]))).toBe(hold)
  })

  it('passes over one with a card of its own that waits, or that cannot be told', async () => {
    expect(await outcome(await harness([ended()], { taskHold: () => 'attention' }))).toBe(
      'attention',
    )
  })

  it('stays whole when one of its steps has to stay', async () => {
    const pinned: Partial<TaskIdleDeps> = { stepHold: (id) => (id === 's-check' ? 'pinned' : null) }
    expect(await outcome(await harness([ended()], pinned))).toBe('pinned')
    const typed: Partial<TaskIdleDeps> = {
      stepWorkHold: async (id) => (id === 's-check' ? 'terminal' : null),
    }
    expect(await outcome(await harness([ended()], typed))).toBe('terminal')
  })

  it('does nothing on a host that looks at no sessions', async () => {
    expect(await outcome(await harness([ended()], null))).toBe('gone')
  })
})

describe('the worktrees of a task', () => {
  /** The step sessions tell of the worktrees they worked in, as the session manager does. */
  const telling = (paths: Record<string, string>): Partial<TaskIdleDeps> => ({
    stepWorkHold: async (id, seen) => {
      if (paths[id]) seen.add(paths[id])
      return null
    },
  })

  it('stay as they are once its sessions told of each', async () => {
    const lanes = [lane({ worktree: worktree('main') })]
    const told = telling({ 's-build': path.join(dir, 'main') })
    expect(await outcome(await harness([ended({ lanes })], told))).toBeNull()
  })

  it('keep it when no session is left to tell of one', async () => {
    const lanes = [lane({ worktree: worktree('main') })]
    expect(await outcome(await harness([ended({ lanes })]))).toBe('worktree')
  })

  it('keep it while the folder of a removed one is still there', async () => {
    const removed = lane({ id: 'side', state: 'removed', worktree: worktree('side') })
    const lanes = [lane(), removed]
    expect(await outcome(await harness([ended({ lanes })]))).toBeNull()
    mkdirSync(path.join(dir, 'side'))
    expect(await outcome(await harness([ended({ lanes })]))).toBe('worktree')
  })

  it('keep it when the folder of a removed one cannot be looked at', async () => {
    const removed = lane({ id: 'side', state: 'removed', worktree: worktree('x'.repeat(300)) })
    expect(await outcome(await harness([ended({ lanes: [lane(), removed] })]))).toBe('worktree')
  })
})

describe('a task someone has open', () => {
  it('stays until a day after its page or its draft is gone', async () => {
    const h = await harness([ended()])
    h.engine.noteInUse([ID], WINDOW)
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('in-use')
    clock += 3 * IDLE_DAY_MS
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('in-use')
    h.engine.noteInUse([], WINDOW)
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('opened')
    // Clients read a task again with each change they hear of, so none is told of this one.
    expect(h.changed).toEqual([])
    expect(h.store.get(ID)?.viewedAt).toBe(clock)
    clock += IDLE_DAY_MS
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
  })

  it('counts as just seen when the window that had it open closes', async () => {
    const h = await harness([ended()])
    h.engine.noteInUse([ID], WINDOW)
    await expect.poll(() => h.store.get(ID)?.viewedAt).toBe(NOW)
    clock += 3 * IDLE_DAY_MS
    h.engine.portClosed(WINDOW)
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('opened')
    expect(h.store.get(ID)?.viewedAt).toBe(clock)
  })

  it('stays while a device that only reads it is connected', async () => {
    const h = await harness([ended()])
    h.engine.noteRead(ID, PHONE)
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('in-use')
    h.engine.portClosed(PHONE)
    // Some phones read every recent task as they connect, which is no sign that anyone looked.
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
  })

  it('goes by what a device tells, once it does, and no longer by what it reads', async () => {
    const h = await harness([ended()])
    h.engine.noteRead(ID, PHONE)
    h.engine.noteInUse([], PHONE)
    h.engine.noteRead(ID, PHONE)
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
  })

  it('leaves alone the times of one that runs or was archived', async () => {
    const running = ended({
      id: OTHER,
      status: 'running',
      end: null,
      rounds: [round('build', { state: 'person' })],
    })
    const h = await harness([ended({ archivedAt: NOW - IDLE_DAY_MS }), running])
    h.engine.noteInUse([ID, OTHER, 't-00000000000f'], WINDOW)
    h.engine.noteInUse([], WINDOW)
    // Behind both notes in the engine's line.
    await h.engine.update(OTHER, { pinned: true })
    expect(h.store.get(ID)?.viewedAt).toBeUndefined()
    expect(h.store.get(OTHER)?.viewedAt).toBeUndefined()
  })
})

describe('what is looked at again', () => {
  it('sees a task opened while its worktrees were looked at', async () => {
    let engine: TaskEngine | null = null
    const h = await harness([ended()], {
      stepWorkHold: async () => {
        engine!.noteInUse([ID], WINDOW)
        return null
      },
    })
    engine = h.engine
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('opened')
    expect(h.engine.get(ID).archivedAt).toBeNull()
    expect([...h.archived]).toEqual([])
  })

  it('stops when it is no longer wanted, or the host closes', async () => {
    const h = await harness([ended()])
    expect(await h.engine.archiveInactive(ID, WEEK, () => false)).toBe('gone')
    h.engine.close()
    expect(await h.engine.archiveInactive(ID, WEEK)).toBe('gone')
    expect(h.store.get(ID)?.archivedAt).toBeNull()
    expect([...h.archived]).toEqual([])
  })
})

describe('restoring a task that went on its own', () => {
  it('brings back the sessions that went with it, not those archived before', async () => {
    const earlier = new Set(['s-check'])
    const archived = new Set(earlier)
    const h = await harness([ended()], {
      stepHold: (id) => (archived.has(id) ? 'gone' : null),
      archiveStep: async (id) => void archived.add(id),
      restoreStep: async (id) => void archived.delete(id),
    })
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
    expect([...archived].sort()).toEqual(['s-build', 's-check'])
    await h.engine.update(ID, { archived: false })
    expect([...archived]).toEqual(['s-check'])
    expect(h.store.get(ID)?.archivedSessions).toBeUndefined()
  })

  it('starts its days anew, also after a restart', async () => {
    const h = await harness([ended()])
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
    clock += 30 * IDLE_DAY_MS
    const restored = clock
    await h.engine.update(ID, { archived: false })
    expect(h.store.get(ID)).toMatchObject({ archivedAt: null, unarchivedAt: restored })

    const again = await harness([taskRecordOf(h.store.get(ID))!])
    clock = restored + WEEK - 1
    expect(again.engine.inactiveTasks(WEEK)).toEqual([])
    clock = restored + WEEK
    expect(again.engine.inactiveTasks(WEEK)).toEqual([ID])
  })

  it('does not start them anew for a task that was not archived', async () => {
    const h = await harness([ended()])
    await h.engine.update(ID, { archived: false })
    expect(h.engine.inactiveTasks(WEEK)).toEqual([ID])
  })

  it('waits for the sessions still on their way to the archive', async () => {
    let close!: () => void
    const closing = new Promise<void>((resolve) => (close = resolve))
    const order: string[] = []
    const h = await harness([ended(), ended({ id: OTHER, rounds: [] })], {
      archiveStep: async (id) => {
        await closing
        order.push(`archived ${id}`)
      },
      restoreStep: async (id) => void order.push(`restored ${id}`),
    })
    const archiving = h.engine.archiveInactive(ID, WEEK)
    await expect.poll(() => h.engine.get(ID).archivedAt).toBe(NOW)
    const restoring = h.engine.update(ID, { archived: false })
    // An agent slow to close holds up no other task.
    await h.engine.update(OTHER, { title: 'Goes on' })
    expect(h.engine.get(OTHER).title).toBe('Goes on')
    expect(order).toEqual([])
    close()
    expect(await archiving).toBeNull()
    await restoring
    expect(order).toEqual([
      'archived s-build',
      'archived s-check',
      'restored s-build',
      'restored s-check',
    ])
  })

  it('goes on past a session that fails, and tries one left in the archive again', async () => {
    const archived = new Set<string>()
    let broken = true
    const h = await harness([ended()], {
      stepHold: (id) => (archived.has(id) ? 'gone' : null),
      archiveStep: async (id) => {
        if (id === 's-build') throw new Error('disk full')
        archived.add(id)
      },
      restoreStep: async (id) => {
        if (id === 's-check' && broken) throw new Error('disk full')
        archived.delete(id)
      },
    })
    expect(await h.engine.archiveInactive(ID, WEEK)).toBeNull()
    expect(h.engine.get(ID).archivedAt).toBe(NOW)
    expect([...archived]).toEqual(['s-check'])
    await h.engine.update(ID, { archived: false })
    expect(h.warnings).toHaveLength(2)
    expect(h.store.get(ID)?.archivedSessions).toEqual(['s-check'])
    broken = false
    await h.engine.update(ID, { archived: false })
    expect([...archived]).toEqual([])
    expect(h.store.get(ID)?.archivedSessions).toBeUndefined()
  })
})
