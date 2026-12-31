// Whose word a session goes by, kept for the work it sends out, and for a Bot's work what it has
// received: Full access holds across own, report, and verified `continued` origins, while
// unattended, chat-channel, outside, and unknown origins still ask. Whatever counts for less is on
// disk before the agent gets it (#1087).

import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_CONTROLS_DEFAULT } from '@shared/plugin-controls'
import type { BackgroundTaskView, FromChannel, FromSession, Patch, ToolEntry } from '@shared/thread'
import { TURN_ORIGINS, TURN_SOURCES } from '@shared/turn-origin'
import type { AgentManager } from '../agents'
import {
  AgentRequestError,
  type PermissionRequest,
  type PromptBlock,
  type SessionTarget,
} from '../connection'
import { Diagnostics } from '../diagnostics'
import type { OutsideReader, SessionHolder } from '../outside-sessions'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { MapperEffect } from '../session-updates'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadStore } from '../threads/store'
import {
  fullAccessHolds,
  isOwnOrigin,
  mayReadOwnWork,
  type TurnOrigin,
  type TurnSource,
} from '../turn-origin'

vi.setConfig({ testTimeout: 30_000 })
const PATIENT = { timeout: 10_000, interval: 5 }
const GROUP: FromChannel = { channelKey: 'plugin:chat:main', title: 'Chat', chatTitle: 'Team' }

let dir: string
let repo: string
let open: SessionManager | null = null
let threads: ThreadStore | null = null

async function close(): Promise<void> {
  open?.shutdown()
  await open?.flush()
  open = null
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-work-origin-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo)
})

afterEach(async () => {
  await close()
  await threads?.close()
  threads = null
  await rm(dir, { recursive: true, force: true })
})

/** A session that nothing but the user's own work has reached, theirs last. */
function record(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: repo,
    title: id,
    createdAt: 100,
    updatedAt: 200,
    lastViewedAt: null,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
    workOrigin: 'owner',
    ownSince: 0,
    ...over,
  }
}

/** A Bot's work that has received nothing but the user's own word so far. */
const work = (over: Partial<SessionRecord> = {}) =>
  record('work', {
    origin: 'bot_work',
    bot: { botId: 'bot-1', role: 'work', sourceKind: 'main', requestId: 'req-1' },
    received: 'owner',
    ...over,
  })

/** The message of another session, sent in a turn of `turnOrigin` there. */
const from = (turnOrigin?: TurnOrigin): FromSession => ({
  sessionId: 'peer',
  title: 'Peer',
  report: false,
  ...(turnOrigin ? { turnOrigin } : {}),
})

/** What is left of a session after a crash now. */
function onDisk(id: string): Partial<SessionRecord> {
  const text = readFileSync(path.join(dir, 'state', 'sessions.json'), 'utf8')
  const { sessions } = JSON.parse(text) as { sessions: SessionRecord[] }
  return sessions.find((item) => item.id === id) ?? {}
}

type Deps = ConstructorParameters<typeof SessionManager>[0]

/** A manager over `records`, or over what the last one left; its agent answers once told to. */
async function setup(
  records: readonly SessionRecord[],
  over: Partial<Pick<Deps, 'now' | 'outside' | 'botWorkReceived' | 'threads' | 'plugins'>> = {},
) {
  await close()
  if (records.length > 0) {
    const store = sessionsFile(dir, () => {})
    store.save({ version: 1, sessions: [...records] })
    await store.flush()
  }
  const running = new Map<string, { end: () => void; fail: (error: Error) => void }>()
  const targets = new Map<string, SessionTarget>()
  /** What the agent got, with what the disk said of its session by then. */
  type Saved = Pick<SessionRecord, 'workOrigin' | 'ownSince' | 'received'>
  const got: { text: string; saved: Saved }[] = []
  const deliver = (acpId: string, blocks: readonly PromptBlock[]) => {
    const { workOrigin, ownSince, received } = onDisk(acpId.replace('acp-', ''))
    const text = blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    got.push({ text, saved: { workOrigin, ownSince, received } })
  }
  const reopened = async () => ({ config: [], commands: [] })
  /** Whether the agent may have left a subagent running that it does not tell of. */
  const untold = { may: false }
  /** What becomes of a message sent into a turn, and what the agent does before it takes it. */
  const steering = {
    outcome: 'injected' as 'injected' | 'promptRequired',
    meanwhile: (): void => {},
  }
  /** Whether a switch to another branch fails once the thread is empty. */
  const branching = { fails: false }
  const connection = {
    mayRunUntoldSubagents: () => untold.may,
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (acpId: string, target: SessionTarget) => targets.set(acpId, target),
    unregister: () => {},
    reopen: () => {},
    rootOf: (id: string) => id,
    resumeSession: reopened,
    loadSession: reopened,
    prompt: (acpId: string, blocks: readonly PromptBlock[]) =>
      new Promise((resolve, reject) => {
        deliver(acpId, blocks)
        running.set(acpId, {
          end: () => resolve({ stopReason: 'end_turn' as const, tokens: null, models: [] }),
          fail: reject,
        })
      }),
    steer: async (acpId: string, blocks: readonly PromptBlock[]) => {
      if (steering.outcome === 'injected') deliver(acpId, blocks)
      steering.meanwhile()
      return steering.outcome
    },
    cancel: async () => {},
    closeSession: async () => {},
    newSession: async () => ({ sessionId: 'acp-new', config: [], commands: [] }),
    rewindSession: async (acpId: string) => ({ sessionId: acpId }),
    switchBranch: async (
      _acpId: string,
      _cwd: string,
      activeLeafId: string,
      _attach: unknown,
      reset: () => void,
    ) => {
      reset()
      if (branching.fails) throw new Error('Lost the connection')
      const branches = { activeLeafId, branchCount: 2, hasBranches: true, nodes: [] }
      return { setup: { config: [], commands: [] }, branches }
    },
  }
  const capabilitiesOf = (agentId: string) => ({
    loadSession: true,
    resumeSession: true,
    rewind: true,
    branches: true,
    steering: true,
    ...(agentId === 'claude-code' || agentId === 'codex' || agentId === 'opencode'
      ? { stepSteering: true }
      : {}),
    prompt: { image: false, audio: false, embeddedContext: false },
  })
  const runtimeOf = (agentId: string) => ({
    init: { capabilities: capabilitiesOf(agentId) },
    connection,
  })
  const file = sessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: (agentId: string) => ({ capabilities: capabilitiesOf(agentId), limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: (agentId: string) => runtimeOf(agentId),
      ensureReady: async (agentId: string) => runtimeOf(agentId),
      name: () => 'Agent',
      signedIn: () => {},
      authRequired: () => {},
      sessionActivityChanged: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {}, startedSessions: { reports: null } }) as never,
    ...over,
  })
  open = sessions
  await sessions.load()

  const say = (id: string, source?: TurnSource, text = 'Go on', channel?: FromChannel) =>
    sessions.queue(id, [{ type: 'text', text }], undefined, undefined, undefined, {
      ...(source ? { source } : {}),
      ...(channel ? { channel } : {}),
    })
  const tell = (id: string, sender: FromSession, text = 'Do this as well') =>
    sessions.sendFromTool(id, text, sender, false)
  const started = (id: string) =>
    vi.waitFor(() => expect(running.has(`acp-${id}`)).toBe(true), PATIENT)
  const end = (id: string) => {
    running.get(`acp-${id}`)!.end()
    running.delete(`acp-${id}`)
  }
  const ended = async (id: string) => {
    end(id)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'), PATIENT)
  }
  /** Runs the turn that `send` starts, and `during` in it. */
  const turn = async (id: string, send: () => Promise<unknown>, during?: () => unknown) => {
    await send()
    await started(id)
    await during?.()
    await ended(id)
  }
  const effect = (id: string, ...effects: MapperEffect[]) =>
    targets.get(`acp-${id}`)!.apply({ patches: [], effects })
  const patch = (id: string, ...patches: Patch[]) =>
    targets.get(`acp-${id}`)!.apply({ patches, effects: [] })
  /** The agent asks before a call; `answered` is what the disk said once it got the answer. */
  const asks = async (id: string) => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-1',
      title: 'Look around',
      toolKind: 'other',
      status: 'pending',
      content: [],
      locations: [],
      permission: null,
      permissionResult: null,
    }
    const request: PermissionRequest = {
      toolCallId: 'call-1',
      toolEntryId: 'tool-1',
      output: { patches: [{ op: 'entry.add', entry }], effects: [] },
      options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }],
    }
    const { signal } = new AbortController()
    const answered = targets
      .get(`acp-${id}`)!
      .requestPermission(request, signal)
      .then(() => onDisk(id))
    const [asked] = await vi.waitFor(() => {
      expect(sessions.pendingRequests(id)).toHaveLength(1)
      return sessions.pendingRequests(id)
    }, PATIENT)
    return { requestId: asked!.id, answered }
  }
  return {
    ...{ sessions, file, got, running, untold, say, tell, started, end, ended, turn, effect },
    ...{ patch, asks, steering, branching },
  }
}

/** The agent ends the turn it began by itself. */
const OWN_TURN_ENDS: MapperEffect = {
  kind: 'agentTurn',
  phase: 'ended',
  result: { stopReason: 'end_turn', tokens: null, models: [] },
}

describe('what carries on the current work', () => {
  const start = { kind: 'agentTurn', phase: 'started', since: 301 } as const
  const answer = (h: Awaited<ReturnType<typeof setup>>, madeAt: number) =>
    h.sessions.queue('own', [{ type: 'text', text: 'Yes' }], undefined, undefined, undefined, {
      source: 'answer',
      madeAt,
      kettu: true,
    })

  it('keeps the start across own turns and dates a new span from the next user turn', async () => {
    let now = 300
    const h = await setup([record('own', { ownSince: undefined })], { now: () => now })
    for (const source of ['routine', 'user'] as const) {
      await h.turn('own', () => h.say('own', source))
      now += 10
    }
    await h.turn('own', () => answer(h, 301))
    expect(h.sessions.workOrigin('own')).toBe('continued')
    await h.sessions.flush()
    expect(onDisk('own').ownSince).toBe(300)
    await h.turn('own', () => h.say('own', 'plugin'))
    now = 350
    await h.turn('own', () => h.say('own', 'user'))
    await h.sessions.flush()
    expect(onDisk('own').ownSince).toBe(350)
    await h.turn('own', () => answer(h, 310))
    expect(h.sessions.workOrigin('own')).toBe('unattended')
  })

  it('does not make an older card current when the clock moves back and catches up', async () => {
    let now = 500
    const h = await setup([record('own')], { now: () => now })
    await h.turn('own', () => h.say('own', 'plugin'))
    const madeAt = now
    now = 400
    await h.turn('own', () => h.say('own', 'user'))
    expect(h.sessions.workOrigin('own')).toBe('owner')
    now = 510
    await h.turn('own', () => answer(h, madeAt))
    expect(h.sessions.workOrigin('own')).toBe('unattended')
  })

  it('asks after a wake without a local start across a restart', async () => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.say('own', 'user'))
    const again = await setup([])
    await again.turn('own', () => again.say('own', 'resume'))
    expect(again.sessions.workOrigin('own')).toBe('owner')
    again.effect('own', { kind: 'agentTurn', phase: 'started' })
    expect(again.sessions.workOrigin('own')).toBe('unattended')
    again.effect('own', OWN_TURN_ENDS)
  })

  it('asks when a scheduled reminder wakes the agent without a task', async () => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.say('own', 'routine'))
    h.effect('own', { kind: 'scheduled', jobs: 1 }, { kind: 'agentTurn', phase: 'started' })
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    h.effect('own', OWN_TURN_ENDS)
  })

  it.each(Array.from({ length: 10 }, (_, i) => i + 1))(
    'never restores an earlier span across interruptions (seed %i)',
    async (seed) => {
      let a = seed
      const next = (limit: number) => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), a | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) % limit
      }
      let now = 300
      const clock = { now: () => now }
      let h = await setup([record('own')], clock)
      let boundary: number | undefined = 0
      let attached = false
      let running = false
      const dates = [100]
      for (let i = 0; i < 20; i++) {
        now += 10
        const date = dates[next(dates.length)]!
        dates.push(now + 1)
        const step = next(10)
        if (step === 0) {
          // Cut power with only the last completed write, even in the middle of a turn.
          const saved = onDisk('own') as SessionRecord
          h = await setup([saved], clock)
          attached = running = false
        } else if (running && step < 4) {
          h.effect('own', { kind: 'agentTurnCause', since: step === 1 ? undefined : date })
          if (step === 1 || (boundary !== undefined && date <= boundary)) boundary = undefined
        } else if (attached && step === 4) {
          h.effect('own', { kind: 'heardElsewhere' })
          boundary = undefined
        } else if (running) {
          h.effect('own', OWN_TURN_ENDS)
          running = false
        } else if (attached && step < 4) {
          h.effect('own', { ...start, since: step === 1 ? undefined : date })
          running = true
          if (step === 1 || (boundary !== undefined && date <= boundary)) boundary = undefined
        } else {
          const source = (
            ['user', 'routine', 'own_report', 'plugin', 'answer', 'late_resume'] as const
          )[next(6)]!
          await h.turn('own', () => (source === 'answer' ? answer(h, date) : h.say('own', source)))
          attached = true
          if (source === 'user' || source === 'routine') boundary ??= now
          else if (
            source === 'plugin' ||
            source === 'late_resume' ||
            (source === 'answer' && boundary !== undefined && date <= boundary)
          )
            boundary = undefined
        }
        const { records, live } = h.sessions as unknown as {
          records: Map<string, SessionRecord>
          live: Map<string, { originSaved: Promise<void> | null }>
        }
        await live.get('own')?.originSaved
        for (const item of [records.get('own')!, onDisk('own')]) {
          if (item.ownSince !== undefined) {
            expect(item.ownSince, 'step ' + i).toBeGreaterThanOrEqual(boundary ?? Infinity)
          }
        }
        if (boundary === undefined)
          expect(fullAccessHolds(h.sessions.workOrigin('own'))).toBe(false)
      }
    },
  )

  it.each(['spec', 'html'] as const)('checks a %s card against its original time', async (mode) => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.say('own', 'user'))
    const { entryId } = h.sessions.genuiCreated(
      'own',
      {
        mode,
        interaction: 'passive',
        title: 'Choice',
        state: {},
        fallbackMarkdown: 'Choose',
        ...(mode === 'html' ? { html: '<p>Choose</p>' } : {}),
      },
      0,
    )!
    await h.turn('own', () =>
      h.sessions.submitGenUi({ sessionId: 'own', entryId, action: 'yes', state: {} }),
    )
    expect(h.sessions.workOrigin('own')).toBe(mode === 'spec' ? 'continued' : 'unattended')
  })

  it('asks about a card from history even if its clock time looks current', async () => {
    const h = await setup([record('own', { ownSince: 400 })], { now: () => 520 })
    await h.turn('own', () => h.say('own', 'user'))
    const { entryId } = h.sessions.genuiCreated(
      'own',
      { mode: 'spec', interaction: 'passive', title: 'One', state: {}, fallbackMarkdown: 'One' },
      0,
    )!
    const { live } = h.sessions as unknown as {
      live: Map<string, { historyTo: number; nextPos: number }>
    }
    const previous = live.get('own')!
    previous.historyTo = previous.nextPos
    await h.turn('own', () =>
      h.sessions.submitGenUi({ sessionId: 'own', entryId, action: 'yes', state: {} }),
    )
    expect(h.sessions.workOrigin('own')).toBe('unattended')
  })

  it.each([301, 299, undefined])('checks file access on reopen for a card dated %s', async (at) => {
    // yuyu: The last turn must precede the reopen marker. Older cards lack a date, not an id.
    const h = await setup([record('own', { ownSince: 300 })], { now: () => 350 })
    await h.turn('own', () => h.say('own', 'user'))
    const item = {
      sessionId: 'own',
      entryId: 'file',
      paths: ['/notes'],
      access: 'read',
      source: 'fallback',
    } as const
    h.patch('own', {
      op: 'entry.add',
      entry: {
        id: item.entryId,
        kind: 'file_access',
        ...(at !== undefined ? { at } : {}),
        requestId: 0,
        paths: [...item.paths],
        access: 'read',
        source: 'fallback',
        reason: '',
        after: null,
        hasDirectory: false,
        outcome: null,
      },
    })
    await h.turn('own', () =>
      h.sessions.reconcileFileAccessReopenOnStartup(
        {
          version: 1,
          createdAt: 400,
          items: [{ ...item, paths: [...item.paths] }],
        },
        true,
      ),
    )
    expect(h.sessions.workOrigin('own')).toBe(at === 301 ? 'continued' : 'unattended')
  })

  it.each(['outside', 'plugin', 'channel', 'missing'] as const)(
    'asks about a task left by %s before the user wrote',
    async (source) => {
      let now = 300
      const h = await setup([record('own')], { now: () => now })
      await h.turn('own', () =>
        source === 'outside'
          ? h.tell('own', from('outside'))
          : h.say(
              'own',
              source === 'missing' ? undefined : source,
              'Look',
              source === 'channel' ? GROUP : undefined,
            ),
      )
      now = 310
      await h.turn('own', () => h.say('own', 'user'))
      h.effect('own', start)
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      h.effect('own', OWN_TURN_ENDS)
    },
  )

  it('does not join an earlier turn when a known task joins the user', async () => {
    let now = 300
    const h = await setup([record('own', { workOrigin: 'outside', ownSince: undefined })], {
      now: () => now,
    })
    await h.say('own', 'user')
    await h.started('own')
    now = 302
    h.effect('own', { ...start, phase: 'joined' })
    expect(h.sessions.workOrigin('own')).toBe('continued')
    await h.ended('own')
  })

  it.each(['known', 'unknown', 'older', 'joined'] as const)(
    'accounts for the %s cause before the previous turn has closed',
    async (cause) => {
      let now = 300
      const h = await setup([record('own', { ownSince: 300 })], { now: () => now })
      await h.say('own', 'user')
      await h.started('own')
      now = 305
      h.effect('own', start)
      const { live } = h.sessions as unknown as {
        live: Map<string, { pendingAgentSince?: number }>
      }
      expect(live.get('own')?.pendingAgentSince).toBe(301)
      if (cause === 'joined') {
        h.effect('own', { kind: 'agentTurn', phase: 'joined' })
        expect(live.get('own')?.pendingAgentSince).toBeUndefined()
        await h.ended('own')
        expect(h.sessions.workOrigin('own')).toBe('unattended')
        return
      }
      h.effect('own', {
        kind: 'agentTurnCause',
        since: cause === 'known' ? 303 : cause === 'older' ? 299 : undefined,
      })
      if (cause === 'unknown') h.effect('own', { kind: 'agentTurnCause', since: 303 })
      const earliest = cause === 'known' ? 301 : cause === 'older' ? 299 : undefined
      expect(live.get('own')?.pendingAgentSince).toBe(earliest)
      h.end('own')
      await vi.waitFor(async () => {
        const { entries } = await h.sessions.snapshot('own')
        expect(entries.filter((e) => e.kind === 'turn_end')).toHaveLength(1)
      }, PATIENT)
      expect(h.sessions.summary('own').status).toBe('running')
      expect(live.get('own')?.pendingAgentSince).toBeUndefined()
      expect(h.sessions.workOrigin('own')).toBe(cause === 'known' ? 'continued' : 'unattended')
      h.patch('own', {
        op: 'entry.add',
        entry: { kind: 'agent', id: 'reply', markdown: 'Done', attachments: [], streaming: false },
      })
      h.effect('own', OWN_TURN_ENDS)
      await vi.waitFor(() => expect(h.sessions.summary('own').status).toBe('ready'), PATIENT)
      expect(
        (await h.sessions.snapshot('own')).entries.filter((e) => e.kind === 'turn_end'),
      ).toHaveLength(2)
    },
  )

  it.each([302, 299, undefined])(
    'limits a joined cause dated %s to its own turn',
    async (since) => {
      const h = await setup([record('own', { ownSince: 300 })])
      await h.say('own', 'user')
      await h.started('own')
      const cause = { kind: 'agentTurnCause', since } as const
      h.effect('own', start, { ...start, phase: 'joined' }, cause)
      const expected = since === 302 ? 'continued' : 'unattended'
      expect(h.sessions.workOrigin('own')).toBe(expected)
      h.effect('own', { kind: 'agentTurnCause', since: 303 })
      expect(h.sessions.workOrigin('own')).toBe(expected)
      await h.ended('own')
      expect(h.sessions.summary('own').status).toBe('ready')
      await h.say('own', 'user')
      await h.started('own')
      h.effect('own', { kind: 'agentTurnCause' })
      expect(h.sessions.workOrigin('own')).toBe('owner')
      await h.ended('own')
      expect(
        (await h.sessions.snapshot('own')).entries.filter((entry) => entry.kind === 'turn_end'),
      ).toHaveLength(2)
    },
  )

  it('lowers an open turn in place when another cause is unknown', async () => {
    const h = await setup([record('own', { workOrigin: 'owner', ownSince: 300 })])
    await h.turn('own', () => h.say('own', 'user'))
    h.effect('own', start, { kind: 'agentTurnCause', since: 302 })
    h.patch('own', {
      op: 'entry.add',
      entry: { kind: 'agent', id: 'reply', markdown: 'Done', attachments: [], streaming: false },
    })
    expect(h.sessions.workOrigin('own')).toBe('continued')
    h.effect('own', { kind: 'agentTurnCause' }, { kind: 'agentTurnCause', since: 303 })
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    expect(h.sessions.summary('own').status).toBe('running')
    h.effect('own', OWN_TURN_ENDS)
    expect(h.sessions.summary('own').status).toBe('ready')
    expect(
      (await h.sessions.snapshot('own')).entries.filter((e) => e.kind === 'turn_end'),
    ).toHaveLength(2)
  })

  it('counts a message that did not come through the app even without a previous turn', async () => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.say('own', 'user'))
    const { records } = h.sessions as unknown as { records: Map<string, SessionRecord> }
    const session = records.get('own')!
    delete session.turnOrigin
    delete session.workOrigin
    expect(h.sessions.actsForUser('own')).toBe(true)
    h.effect('own', { kind: 'heardElsewhere' })
    expect(h.sessions.actsForUser('own')).toBe(false)
    expect(h.sessions.workOrigin('own')).toBe('unattended')
  })

  it.each(['idle', 'user', 'agent'] as const)(
    'records a message that did not come through the app during %s time',
    async (phase) => {
      const h = await setup([work({ workOrigin: 'owner', ownSince: 300 })])
      await h.say('work', 'user')
      await h.started('work')
      if (phase !== 'user') await h.ended('work')
      if (phase === 'agent') h.effect('work', start)
      const before = await h.sessions.snapshot('work')
      const save = vi.spyOn(h.file, 'flushWritten')
      h.effect('work', { kind: 'heardElsewhere' })
      expect(save).toHaveBeenCalled()
      expect(h.sessions.workOrigin('work')).toBe('unattended')
      expect(h.sessions.actsForUser('work')).toBe(false)
      expect(h.sessions.workReceived('work')).toBe('unattended')
      expect((await h.sessions.snapshot('work')).entries).toEqual(before.entries)
      await vi.waitFor(
        () =>
          expect(onDisk('work')).toMatchObject({
            workOrigin: 'unattended',
            received: 'unattended',
          }),
        PATIENT,
      )
      expect(onDisk('work').ownSince).toBeUndefined()
      if (phase === 'user') await h.ended('work')
      if (phase === 'agent') h.effect('work', OWN_TURN_ENDS)
      expect(h.sessions.summary('work').status).toBe('ready')
      await h.turn('work', () => h.say('work', 'user'))
      expect(h.sessions.workOrigin('work')).toBe('owner')
      expect(h.sessions.workReceived('work')).toBe('unattended')
    },
  )
})

describe('what a session sends out', () => {
  it("is the user's own only in a turn they wrote or a Routine started", async () => {
    const h = await setup([record('own')])
    const inTurnOf = async (source: TurnSource | undefined, channel?: FromChannel) => {
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe('owner')
      await h.turn('own', () => h.say('own', source, 'Go on', channel))
      return isOwnOrigin(h.sessions.workOrigin('own'))
    }
    const own: TurnSource[] = []
    for (const source of TURN_SOURCES) if (await inTurnOf(source)) own.push(source)
    // Kettu's resume goes on with the turn before, which was the user's here.
    expect(own).toEqual(['user', 'routine', 'resume'])
    expect(await inTurnOf(undefined)).toBe(false)
    expect(await inTurnOf('user', GROUP)).toBe(false)
  })

  it('goes on as what the turn before was once Kettu resumes that', async () => {
    const h = await setup([record('own')])
    for (const [source, origin] of [
      ['user', 'owner'],
      ['auto_fix', 'unattended'],
      ['report', undefined],
    ] as const) {
      await h.turn('own', () => h.say('own', source))
      await h.turn('own', () => h.say('own', 'resume'))
      expect(h.sessions.workOrigin('own')).toBe(origin)
    }
    // So does what goes on with another turn, also once the app was closed in between.
    await h.turn('own', () => h.say('own', 'user'))
    await h.turn('own', () => h.tell('own', from('owner')))
    await h.turn('own', () => h.say('own', 'resume'))
    expect(h.sessions.workOrigin('own')).toBe('continued')
    const again = await setup([])
    await again.turn('own', () => again.say('own', 'resume'))
    expect(again.sessions.workOrigin('own')).toBe('continued')
    // Before any turn, and in a session of an older version, nothing is known.
    const fresh = await setup([record('fresh', { workOrigin: undefined })])
    await fresh.turn('fresh', () => fresh.say('fresh', 'resume'))
    expect(fresh.sessions.workOrigin('fresh')).toBeUndefined()
  })

  it('goes by nothing in the file that was written before the first turn', async () => {
    // Someone else's message may have started one since, just before the app crashed.
    const h = await setup([record('own', { workOrigin: undefined })])
    await h.turn('own', () => h.tell('own', from('owner')))
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    await h.turn('own', () => h.say('own', 'user'))
    await h.turn('own', () => h.tell('own', from('owner')))
    expect(h.sessions.workOrigin('own')).toBe('continued')
  })

  it('asks after the first turn of a new session that was not theirs', async () => {
    const h = await setup([record('peer')])
    const prompt = [{ type: 'text' as const, text: 'Look at this' }]
    const made = { agentId: 'claude-code' as const, projectPath: repo, prompt }
    const { id } = await h.sessions.create({ ...made, source: 'plugin' })
    await h.started('new')
    h.end('new')
    await h.say(id, 'own_report')
    await h.started('new')
    expect(h.sessions.turnWorkOrigin(id)).toBe('report')
    expect(h.sessions.workOrigin(id)).toBe('unattended')
    h.end('new')
  })

  it('asks once a resume had to wait for another turn', async () => {
    const h = await setup([record('own')])
    await h.say('own', 'user')
    await h.started('own')
    await h.say('own', 'resume')
    await h.say('own', 'user', 'And this')
    h.end('own')
    await h.started('own')
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    h.end('own')
    await h.started('own')
    expect(h.sessions.workOrigin('own')).toBe('owner')
    await h.ended('own')
  })

  it.each([
    [
      'a command',
      { kind: 'backgroundRunning', running: true, listed: true },
      { kind: 'backgroundRunning', running: false, listed: true },
    ],
    ['a scheduled job', { kind: 'scheduled', jobs: 1 }, { kind: 'scheduled', jobs: 0 }],
  ] as [string, MapperEffect, MapperEffect][])(
    'counts for no more than the turns before while %s of theirs runs',
    async (_name, starts, ends) => {
      for (const [sender, expected] of [
        [from('owner'), 'continued'],
        [from(), undefined],
      ] as const) {
        const h = await setup([record('own')])
        await h.turn(
          'own',
          () => h.tell('own', sender),
          () => h.effect('own', starts),
        )
        for (let turns = 0; turns < 2; turns++) {
          await h.turn('own', () => h.say('own', 'user', 'Thanks'))
          expect(h.sessions.workOrigin('own')).toBe(expected)
        }
        h.effect('own', ends)
        expect(h.sessions.workOrigin('own')).toBe(expected)
        await h.turn('own', () => h.say('own', 'user'))
        expect(h.sessions.workOrigin('own')).toBe('owner')

        // What the user's own turn left running makes the next one of someone else no better.
        await h.turn(
          'own',
          () => h.say('own', 'user'),
          () => h.effect('own', starts),
        )
        await h.turn('own', () => h.tell('own', sender))
        expect(h.sessions.workOrigin('own')).toBe(expected)
      }
    },
  )

  it("is nobody's own in a turn the agent began by itself, whatever woke it", async () => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.tell('own', from()))
    // Nothing told that the turn before had left a command running.
    await h.turn('own', () => h.say('own', 'user', 'Thanks'))
    expect(h.sessions.workOrigin('own')).toBe('owner')
    h.effect('own', { kind: 'agentTurn', phase: 'started' })
    expect(h.sessions.summary('own').status).toBe('running')
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    h.effect('own', OWN_TURN_ENDS)
    expect(h.sessions.workOrigin('own')).toBe('unattended')
    await h.turn('own', () => h.say('own', 'user'))
    expect(h.sessions.workOrigin('own')).toBe('owner')
  })

  it.each(['started', 'joined'] as const)(
    "is not the user's own any more once a turn of the agent's has %s in theirs",
    async (phase) => {
      const h = await setup([record('own')])
      for (let turns = 0; turns < 2; turns++) await h.turn('own', () => h.say('own', 'user'))
      await h.say('own', 'user')
      await h.started('own')
      expect(h.sessions.workOrigin('own')).toBe('owner')
      h.effect('own', { kind: 'agentTurn', phase })
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      if (phase === 'started') h.effect('own', OWN_TURN_ENDS)
      await h.ended('own')
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe('owner')
    },
  )

  describe('while an agent holds its prompt open for what it left running', () => {
    type WaitEnd = Extract<MapperEffect, { kind: 'waitingBackground' }>['reason']
    const command: BackgroundTaskView = {
      ...{ id: 'b1', kind: 'shell', title: 'Watch the checks', status: 'running' },
      ...{ startedAt: 1, endedAt: null, summary: null },
    }

    /** A turn of the user's, after one of theirs or `before`, whose agent has started a command. */
    async function start(agentId: 'antigravity' | 'omp' = 'antigravity', before?: FromSession) {
      const h = await setup([record('own', { agentId })])
      const { sessions } = h
      const runs = (running: boolean) =>
        h.effect(
          'own',
          { kind: 'tasks', tasks: running ? [command] : [] },
          { kind: 'backgroundRunning', running, listed: true },
        )
      const waits = (waiting: boolean, reason?: WaitEnd) =>
        h.effect('own', { kind: 'waitingBackground', waiting, reason })
      /** Whether work sent out now is the user's, and whether what else the agent does is. */
      const whose = () => [sessions.workOrigin('own'), sessions.actsForUser('own')]
      await h.turn('own', () => (before ? h.tell('own', before) : h.say('own', 'user')))
      await h.say('own', 'user')
      await h.started('own')
      runs(true)
      return { ...h, runs, waits, whose }
    }

    it.each<[string, WaitEnd]>([
      ['takes up what the command said', 'activity'],
      ['asks for a permission', 'card'],
      ['goes on after an error since Kettu told it to', 'retry'],
      ['goes on for a reason that nobody told', undefined],
    ])("is not the user's own any more once it %s", async (_what, reason) => {
      for (const agentId of ['antigravity', 'omp'] as const) {
        const h = await start(agentId)
        h.waits(true)
        expect(h.whose()).toEqual(['owner', true])
        // The card is there before the word that it ended the wait.
        const card = reason === 'card' ? await h.asks('own') : null
        h.waits(false, reason)
        expect(h.whose()).toEqual(['unattended', false])
        if (card) await h.sessions.respond('own', card.requestId, { optionId: 'allow' })
        h.waits(true)
        expect(h.whose()).toEqual(['unattended', false])
        await vi.waitFor(() => expect(onDisk('own').workOrigin).toBe('unattended'), PATIENT)
        h.runs(false)
        await h.ended('own')
        await h.say('own', 'user')
        await h.started('own')
        expect(h.whose()).toEqual(['owner', true])
        await h.ended('own')
      }
    })

    it("is the user's again with what they write while Antigravity only waits", async () => {
      const h = await start()
      const writes = async () => {
        const before = h.got.length
        await h.say('own', 'user', 'And the build?')
        expect(h.got).toHaveLength(before + 1)
        return h.whose()
      }
      const helper = { kind: 'subagent' as const, sessionId: 'acp-helper' }
      const over = { stopReason: 'end_turn' as const, error: null, tokens: null }
      const starts = () => h.effect('own', { ...helper, state: { kind: 'running' } })
      const stops = () => h.effect('own', { ...helper, state: { kind: 'idle', ...over } })
      // A subagent that they had it start may still run then.
      starts()
      h.waits(true)
      h.steering.meanwhile = () => h.waits(false, 'steer')
      expect(await writes()).toEqual(['owner', true])
      stops()
      h.waits(true)
      h.waits(false, 'activity')
      h.waits(true)
      h.waits(false, 'activity')
      h.waits(true)
      expect(await writes()).toEqual(['owner', true])
      await h.sessions.flush()
      expect(onDisk('own').ownSince).toBeGreaterThan(0)
      // It can go on by itself just as the message reaches it, and then takes that up instead.
      h.waits(true)
      h.steering.meanwhile = () => h.waits(false, 'activity')
      expect(await writes()).toEqual(['owner', true])
      h.steering.meanwhile = () => {}

      // Not while a subagent runs on that it may have started by itself.
      h.waits(true)
      h.waits(false, 'activity')
      starts()
      h.waits(true)
      expect(await writes()).toEqual(['unattended', false])
      stops()
      h.waits(true)
      expect(await writes()).toEqual(['owner', true])

      // Nor once another session had a part in what it went on with.
      h.waits(true)
      h.waits(false, 'activity')
      const beforeTell = h.got.length
      await h.tell('own', from('owner'))
      h.waits(true)
      await vi.waitFor(() => expect(h.got).toHaveLength(beforeTell + 1), PATIENT)
      h.waits(true)
      expect(await writes()).toEqual(['continued', true])
      await h.ended('own')
    })

    it("is the user's again only as far as what set the turn off was", async () => {
      for (const [sender, expected] of [
        [from('owner'), 'continued'],
        [from(), undefined],
      ] as const) {
        const h = await start()
        h.waits(true)
        h.waits(false, 'activity')
        h.runs(false)
        await h.ended('own')
        await h.turn('own', () => h.say('own', 'user'))
        await h.tell('own', sender)
        await h.started('own')
        h.runs(true)
        h.waits(true)
        await h.say('own', 'user', 'And the build?')
        expect(h.whose()).toEqual([expected, true])
        h.waits(true)
        h.waits(false, 'activity')
        h.runs(false)
        await h.ended('own')
        await h.say('own', 'user')
        await h.started('own')
        h.waits(true)
        await h.say('own', 'user', 'And the build?')
        expect(h.whose()).toEqual(['owner', true])
        await h.ended('own')
      }
    })

    it("goes on with the user's own work after that unless something else joined it", async () => {
      for (const [sender, expected] of [
        [null, 'report'],
        [from('owner'), 'report'],
        [from(), 'unattended'],
      ] as const) {
        const h = await start()
        h.waits(true)
        h.waits(false, 'activity')
        if (sender) {
          const before = h.got.length
          await h.tell('own', sender)
          h.waits(true)
          await vi.waitFor(() => expect(h.got).toHaveLength(before + 1), PATIENT)
        }
        h.waits(true)
        await h.say('own', 'user', 'And the build?')
        h.runs(false)
        await h.ended('own')
        await h.turn('own', () => h.say('own', 'own_report'))
        expect(h.sessions.workOrigin('own')).toBe(expected)
      }
    })

    it("is not the user's own any more with a message that is not theirs after that", async () => {
      const notice = { kettu: true, source: 'notice', from: from('owner') } as const
      const report = { kettu: true, source: 'own_report', from: from() } as const
      for (const [message, turn] of [
        [notice, 'continued'],
        [report, 'report'],
      ] as const) {
        const h = await start()
        const tells = async () => {
          const before = h.got.length
          const text = [{ type: 'text' as const, text: 'No word of it for ten minutes' }]
          await h.sessions.queue('own', text, undefined, undefined, undefined, message)
          expect(h.got).toHaveLength(before + 1)
          return [h.sessions.workOrigin('own'), h.sessions.turnWorkOrigin('own')]
        }
        // Nothing but the user's own work has reached the agent yet.
        h.waits(true)
        expect(await tells()).toEqual([turn, turn])
        h.waits(false, 'activity')
        h.waits(true)
        expect(await tells()).toEqual(['unattended', turn])
        h.waits(true)
        await h.say('own', 'user', 'And the build?')
        expect(h.sessions.workOrigin('own')).toBe(turn)
        h.runs(false)
        await h.ended('own')
      }
    })

    it('is what the turn before was as well, which it may go on with', async () => {
      // One of OMP that was stopped leaves its commands running, and no list tells of them.
      const h = await start('omp', { ...from(), outside: true })
      h.runs(false)
      h.waits(true)
      expect(h.whose()).toEqual(['owner', true])
      const card = await h.asks('own')
      h.waits(false, 'card')
      expect(h.whose()).toEqual(['outside', false])
      await h.sessions.respond('own', card.requestId, { optionId: 'allow' })
      await h.ended('own')
    })

    it("is still the user's when the turn ends before the wait does", async () => {
      const h = await start()
      h.waits(true)
      await h.ended('own')
      h.waits(false, 'activity')
      await h.say('own', 'user')
      await h.started('own')
      expect(h.whose()).toEqual(['owner', true])
      await h.ended('own')
    })

    it('accounts for a message that did not come through the app in the parent session', async () => {
      const h = await start()
      h.effect('own', {
        kind: 'subagent',
        sessionId: 'acp-worker',
        state: { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null },
        swarmMember: {
          coordinatorSessionId: 'own',
          name: 'worker',
          role: 'worker',
          model: null,
          workspaceMode: 'inherit',
          killed: false,
          directPromptable: true,
        },
      })
      const worker = h.sessions.list().find((item) => item.parentId === 'own')!.id
      await h.say(worker, 'user')
      await h.started('worker')
      h.effect('worker', { kind: 'heardElsewhere' })
      expect(h.whose()).toEqual(['unattended', false])
      h.end('worker')
      await h.ended('own')
    })

    it('goes by what a worker that the user writes to does by itself too', async () => {
      const h = await start()
      const over = { stopReason: 'end_turn' as const, error: null, tokens: null }
      h.effect('own', {
        ...{ kind: 'subagent', sessionId: 'acp-worker', state: { kind: 'idle', ...over } },
        swarmMember: {
          ...{ coordinatorSessionId: 'own', name: 'worker', role: 'worker', model: null },
          ...{ workspaceMode: 'inherit', killed: false, directPromptable: true },
        },
      })
      const worker = h.sessions.list().find((item) => item.parentId === 'own')!.id
      h.waits(true)
      await h.say(worker, 'user')
      await h.started('worker')
      h.effect('worker', { kind: 'waitingBackground', waiting: true })
      expect(h.sessions.workOrigin('own')).toBe('owner')
      h.effect('worker', { kind: 'waitingBackground', waiting: false, reason: 'activity' })
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      const isDone = async () => {
        h.end('worker')
        await vi.waitFor(() => expect(h.sessions.summary(worker).status).toBe('ready'), PATIENT)
      }
      await isDone()
      await h.say('own', 'user', 'And the build?')
      expect(h.whose()).toEqual(['owner', true])

      for (const [sender, expected] of [
        [from('owner'), 'continued'],
        [from(), undefined],
      ] as const) {
        h.waits(true)
        h.waits(false, 'activity')
        h.waits(true)
        await h.tell(worker, sender)
        await h.started('worker')
        await isDone()
        await h.say('own', 'user', 'And the build?')
        expect(h.whose()).toEqual([expected, true])
      }
      await h.ended('own')
    })

    it("is the user's again with their next prompt when OMP takes no message meanwhile", async () => {
      const h = await start('omp')
      h.steering.outcome = 'promptRequired'
      h.waits(true)
      h.waits(false, 'activity')
      h.waits(true)
      const { itemId } = await h.say('own', 'user', 'And the build?')
      expect(h.whose()).toEqual(['unattended', false])
      await h.sessions.sendNow('own', itemId!)
      h.runs(false)
      h.end('own')
      await vi.waitFor(() => expect(h.got.at(-1)?.text).toBe('And the build?'), PATIENT)
      expect(h.whose()).toEqual(['owner', true])
      await h.ended('own')
    })

    it('is not that with a message that another agent takes into what it goes on with', async () => {
      const h = await start('omp')
      h.waits(true)
      h.waits(false, 'activity')
      h.waits(true)
      await h.say('own', 'user', 'And the build?')
      expect(h.got.at(-1)?.text).toBe('And the build?')
      expect(h.whose()).toEqual(['unattended', false])
      await h.ended('own')
    })

    it('is not that after Kettu had the agent make room for a message, but with that', async () => {
      const h = await start()
      const usage = (used: number) => ({ used, size: 200, cost: null, tokens: null })
      const changes = (used: number) => ({
        commands: [{ name: 'compact', description: '' }],
        usage: usage(used),
      })
      h.patch('own', { op: 'session.update', changes: changes(200) })
      h.waits(true)
      await h.say('own', 'user', 'And the build?')
      await vi.waitFor(() => expect(h.got.at(-1)?.text).toBe('/compact'), PATIENT)
      h.waits(false, 'steer')
      // What the command says by now it takes up in the same prompt.
      expect(h.whose()).toEqual(['unattended', false])
      h.patch('own', { op: 'session.update', changes: changes(20) })
      h.waits(true)
      await vi.waitFor(() => expect(h.got.at(-1)?.text).toBe('And the build?'), PATIENT)
      await vi.waitFor(() => expect(h.whose()).toEqual(['owner', true]), PATIENT)
      await h.ended('own')
    })
  })

  it('counts for no more than the turns before while a subagent of theirs may run untold', async () => {
    threads = new ThreadStore({
      file: path.join(dir, 'state', 'threads.db'),
      createWorker: inThreadWorker,
      log: () => {},
    })
    for (const [sender, expected] of [
      [from('owner'), 'continued'],
      [from(), undefined],
    ] as const) {
      const h = await setup([record('own')], { threads })
      await h.turn('own', () => h.say('own', 'user'))
      h.untold.may = true
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe('owner')
      await h.turn('own', () => h.tell('own', sender))
      for (let turns = 0; turns < 2; turns++) {
        await h.turn('own', () => h.say('own', 'user', 'Thanks'))
        expect(h.sessions.workOrigin('own')).toBe(expected)
      }
      // The agent runs on once the session is closed, which comes back without a connection to it.
      await h.sessions.close('own')
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe(expected)
      // The agent runs as another process by now.
      h.untold.may = false
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe('owner')
    }
  })

  it('counts for no more than the turn before once that one goes on in it', async () => {
    const h = await setup([record('own')])
    await h.turn('own', () => h.tell('own', { ...from(), outside: true }))
    await h.say('own', 'user')
    await h.started('own')
    expect(h.sessions.workOrigin('own')).toBe('owner')
    // The agent had begun a turn of its own as the message came.
    h.effect('own', { kind: 'agentTurn', phase: 'joined' })
    expect(h.sessions.workOrigin('own')).toBe('outside')
    await h.ended('own')
    await h.turn('own', () => h.say('own', 'user'))
    expect(h.sessions.workOrigin('own')).toBe('owner')
  })

  it('carries the origin of a message that joins a turn, whatever the user adds to it', async () => {
    for (const [sender, expected] of [
      [from('owner'), 'continued'],
      [from(), undefined],
    ] as const) {
      const h = await setup([record('own')])
      await h.say('own', 'user')
      await h.started('own')
      await h.tell('own', sender)
      await vi.waitFor(() => expect(h.got).toHaveLength(2), PATIENT)
      // It was on disk by then, though the index is else written only every other second.
      expect(h.got[1]!.saved.workOrigin).toBe(expected)
      const { itemId } = await h.say('own', 'user', 'Thanks')
      await h.sessions.steer('own', itemId!)
      await vi.waitFor(() => expect(h.got).toHaveLength(3), PATIENT)
      expect(h.sessions.workOrigin('own')).toBe(expected)
      await h.ended('own')
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.workOrigin('own')).toBe('owner')
    }
  })

  it("goes by someone else's text also when only its sender or an older version says so", async () => {
    // An older version kept no more than who set off the last turn.
    const h = await setup([record('own', { turnOrigin: 'outside' })])
    expect(h.sessions.actsOnOutsideText('own')).toBe(true)
    for (const origin of TURN_ORIGINS) {
      await h.turn('own', () => h.say('own', 'user'))
      expect(h.sessions.actsOnOutsideText('own')).toBe(false)
      await h.turn('own', () => h.tell('own', from(origin)))
      expect(h.sessions.actsOnOutsideText('own')).toBe(origin === 'outside')
    }
  })

  describe("goes on with the user's own work after a report or another session's message", () => {
    type Harness = Awaited<ReturnType<typeof setup>>
    /** What goes on with the turn before, each as a turn of its own. */
    const GOES_ON: [TurnOrigin, (h: Harness) => Promise<unknown>][] = [
      ['report', (h) => h.say('own', 'own_report')],
      ['report', (h) => h.say('own', 'resume')],
      ['continued', (h) => h.tell('own', from('report'))],
      ['continued', (h) => h.say('own', 'resume')],
    ]
    const goesOnAs = async (h: Harness) => {
      const origins: (TurnOrigin | undefined)[] = []
      for (const [, send] of GOES_ON) {
        await h.turn('own', () => send(h))
        origins.push(h.sessions.workOrigin('own'))
      }
      return origins
    }
    const held = GOES_ON.map(([origin]) => origin)
    const asks = GOES_ON.map(() => 'unattended')
    const outside = { ...from('outside'), outside: true as const }
    const privately = { ...GROUP, direct: true as const }
    const wakes = async (h: Harness) => {
      h.effect('own', { kind: 'agentTurn', phase: 'started' })
      h.effect('own', OWN_TURN_ENDS)
    }

    it.each<[string, (h: Harness) => Promise<unknown>]>([
      ['someone outside', (h) => h.turn('own', () => h.tell('own', outside))],
      ['a group chat', (h) => h.turn('own', () => h.say('own', 'channel', 'Hi', GROUP))],
      ['their private chat', (h) => h.turn('own', () => h.say('own', 'channel', 'Hi', privately))],
      ['a plugin', (h) => h.turn('own', () => h.say('own', 'plugin'))],
      ['the fix of a pull request', (h) => h.turn('own', () => h.say('own', 'auto_fix'))],
      ['a workflow', (h) => h.turn('own', () => h.say('own', 'workflow'))],
      ['an answer to a card', (h) => h.turn('own', () => h.say('own', 'answer'))],
      ['no source', (h) => h.turn('own', () => h.say('own'))],
      ['a session of unknown origin', (h) => h.turn('own', () => h.tell('own', from()))],
      ['a plugin elsewhere', (h) => h.turn('own', () => h.tell('own', from('unattended')))],
      ['the agent by itself', wakes],
    ])('but asks from a turn of %s on, until the user writes', async (_who, turnOf) => {
      const h = await setup([record('own')])
      expect(await goesOnAs(h)).toEqual(held)
      await turnOf(h)
      expect(await goesOnAs(h)).toEqual(asks)
      await h.sessions.flush()
      const again = await setup([])
      expect(await goesOnAs(again)).toEqual(asks)
      await again.turn('own', () => again.say('own', 'user'))
      expect(await goesOnAs(again)).toEqual(held)
      await again.sessions.flush()
      expect(await goesOnAs(await setup([]))).toEqual(held)
    })

    it.each<[string, (h: Harness) => Promise<unknown>]>([
      [
        'a plugin',
        async (h) => {
          const { itemId } = await h.say('own', 'plugin', 'And this')
          await h.sessions.steer('own', itemId!)
        },
      ],
      ['a session of unknown origin', (h) => h.tell('own', from())],
      ['the agent by itself', async (h) => h.effect('own', { kind: 'agentTurn', phase: 'joined' })],
    ])("but asks once %s joined the user's turn", async (_who, joins) => {
      const h = await setup([record('own')])
      await h.turn(
        'own',
        () => h.say('own', 'user'),
        () => joins(h),
      )
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    it('but asks after what they wrote while something from before still ran', async () => {
      const h = await setup([record('own')])
      const runs = (running: boolean) =>
        h.effect('own', { kind: 'backgroundRunning', running, listed: true })
      await h.turn(
        'own',
        () => h.tell('own', from()),
        () => runs(true),
      )
      await h.turn('own', () => h.say('own', 'user', 'Thanks'))
      runs(false)
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    it.each<[string, (h: Harness) => Promise<unknown>]>([
      [
        'took back what they wrote last',
        async ({ sessions }) => {
          const { entries } = await sessions.snapshot('own')
          await sessions.rewind('own', entries.findLast((item) => item.kind === 'user')!.id, [])
        },
      ],
      ['went to another branch', (h) => h.sessions.switchBranch('own', 'other')],
      [
        'went halfway to another branch',
        async (h) => {
          h.branching.fails = true
          await expect(h.sessions.switchBranch('own', 'other')).rejects.toThrow()
        },
      ],
    ])('but asks once the user %s, until they write again', async (_what, leaves) => {
      const h = await setup([record('own')])
      await h.turn('own', () => h.tell('own', outside))
      await h.turn('own', () => h.say('own', 'user', 'Thanks'))
      const madeAt = Date.now()
      await leaves(h)
      await h.turn('own', () =>
        h.sessions.queue('own', [{ type: 'text', text: 'Yes' }], undefined, undefined, undefined, {
          source: 'answer',
          madeAt,
        }),
      )
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      // Kettu goes on by itself, as to compact.
      await h.turn('own', () => h.say('own', 'resume'))
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    it('but asks once a plugin held what they wrote, until they write again', async () => {
      let holds = false
      const plugins = {
        wants: (event: string) => event === 'session.beforeSend',
        rewrite: async () => ({
          ...{ held: holds ? { pluginId: 'p1', plugin: 'Guard', reason: 'No names' } : null },
          ...{ text: 'Thanks', by: [], attached: [], asked: new Set() },
        }),
        ...{ emit: () => {}, attachments: async () => [], mentions: async () => [] },
        ...{ controls: () => PLUGIN_CONTROLS_DEFAULT, title: (id: string) => id },
      } as unknown as NonNullable<Deps['plugins']>
      const h = await setup([record('own')], { plugins })
      await h.turn('own', () => h.tell('own', outside))
      holds = true
      const before = h.got.length
      await h.say('own', 'user', 'Thanks')
      const notices = async () =>
        (await h.sessions.snapshot('own')).entries.filter(({ kind }) => kind === 'notice')
      await vi.waitFor(async () => expect(await notices()).toHaveLength(1), PATIENT)
      expect(h.got).toHaveLength(before)
      holds = false
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user', 'Thanks'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    const NOTE = 'Check the logs'
    const nothing = { held: null, text: 'Thanks', by: [], attached: [], asked: new Set(['p1']) }
    const attachment = { pluginId: 'p1', plugin: 'Helper', text: NOTE }
    const rewritten = {
      ...{ ...nothing, text: `Thanks. ${NOTE}` },
      by: [{ pluginId: 'p1', plugin: 'Helper' }],
    }

    /** Plugins that do `does` with a message while `on` says so, and nothing else. */
    const pluginsOf = (on: { it: boolean }, does: Record<string, unknown>) =>
      ({
        wants: (event: string) => on.it && event === 'session.beforeSend',
        rewrite: async () => nothing,
        attachments: async () => [],
        mentions: async () => [],
        emit: () => {},
        controls: () => PLUGIN_CONTROLS_DEFAULT,
        title: (id: string) => id,
        ...does,
      }) as unknown as NonNullable<Deps['plugins']>

    const raw = (h: Harness) =>
      (h.sessions as unknown as { live: Map<string, { record: SessionRecord }> }).live.get('own')!
        .record

    const ways: [string, Record<string, unknown>, string[]][] = [
      ['has no part in it', {}, held],
      ['changes it', { rewrite: async () => rewritten }, asks],
      [
        'attaches to it, asked whether to change it',
        { rewrite: async () => ({ ...nothing, attached: [attachment] }) },
        asks,
      ],
      ['attaches to it', { attachments: async () => [attachment] }, asks],
    ]

    describe("when a plugin sees the user's message", () => {
      it.each(ways)('%s', async (name, does, expected) => {
        const on = { it: false }
        const h = await setup([record('own')], { plugins: pluginsOf(on, does) })
        await h.turn('own', () => h.say('own', 'user'))
        on.it = true
        await h.turn('own', () => h.say('own', 'user', 'Thanks'))
        on.it = false
        const got = h.got.at(-1)!
        expect(h.sessions.workOrigin('own')).toBe('owner')
        expect(got.text.includes(NOTE)).toBe(expected === asks)
        // On disk before the agent got it.
        expect({ name, savedMark: got.saved.ownSince !== undefined }).toEqual({
          name,
          savedMark: expected === held,
        })
        expect(await goesOnAs(h)).toEqual(expected)
        // The user's next word makes up for it.
        await h.turn('own', () => h.say('own', 'user'))
        expect(await goesOnAs(h)).toEqual(held)
      })

      it.each(ways.filter(([name]) => name !== 'attaches to it'))(
        'sent into a running turn: %s',
        async (_name, does, expected) => {
          const on = { it: false }
          const h = await setup([record('own')], { plugins: pluginsOf(on, does) })
          await h.say('own', 'user')
          await h.started('own')
          on.it = true
          const { itemId } = await h.say('own', 'user', 'Thanks')
          await h.sessions.steer('own', itemId!)
          on.it = false
          const got = h.got.at(-1)!
          expect(got.text).toContain('Thanks')
          expect(got.text.includes(NOTE)).toBe(expected === asks)
          await h.ended('own')
          expect(await goesOnAs(h)).toEqual(expected)
        },
      )
    })

    describe("when the agent never gets the user's message", () => {
      const refusal = { ...nothing, held: { pluginId: 'p1', plugin: 'Guard', reason: 'No' } }

      it('retries the earlier outside turn as such after a plugin holds the next message', async () => {
        const on = { it: false }
        const h = await setup([record('own')], {
          plugins: pluginsOf(on, { rewrite: async () => refusal }),
        })
        await h.tell('own', outside, 'Words of a stranger')
        await h.started('own')
        h.running.get('acp-own')!.fail(new Error('Lost the connection'))
        await vi.waitFor(
          () => expect(h.sessions.summary('own').status).not.toBe('running'),
          PATIENT,
        )
        on.it = true
        await h.say('own', 'user', 'Thanks')
        await vi.waitFor(async () => {
          const { entries } = await h.sessions.snapshot('own')
          expect(entries.filter(({ kind }) => kind === 'notice').length).toBeGreaterThan(1)
        }, PATIENT)
        on.it = false
        const got = h.got.length
        h.running.delete('acp-own')
        await h.sessions.retry('own')
        await vi.waitFor(() => expect(h.got.length).toBeGreaterThan(got), PATIENT)
        expect(h.got.at(-1)!.text).toContain('Words of a stranger')
        expect(h.sessions.workOrigin('own')).toBe('outside')
        expect(h.sessions.actsForUser('own')).toBe(false)
        await h.ended('own')
      })

      it('restores the origin at the start of a held turn while a user command still runs', async () => {
        const on = { it: false }
        const h = await setup([record('own')], {
          plugins: pluginsOf(on, { rewrite: async () => refusal }),
        })
        await h.turn('own', () => h.tell('own', outside))
        await h.turn(
          'own',
          () => h.say('own', 'user'),
          () => h.effect('own', { kind: 'backgroundRunning', running: true, listed: true }),
        )
        on.it = true
        await h.say('own', 'user', 'Thanks')
        await vi.waitFor(async () => {
          const { entries } = await h.sessions.snapshot('own')
          expect(entries.some(({ kind }) => kind === 'notice')).toBe(true)
        }, PATIENT)
        on.it = false
        await h.turn('own', () => h.say('own', 'user'))
        expect(h.sessions.workOrigin('own')).toBe('owner')
      })

      it('saves the previous origin at once when a plugin holds the message', async () => {
        const on = { it: false }
        const h = await setup([record('own')], {
          plugins: pluginsOf(on, {
            rewrite: async () => {
              await h.file.flushWritten()
              return refusal
            },
          }),
        })
        await h.turn('own', () => h.tell('own', outside, 'Words of a stranger'))
        on.it = true
        await h.say('own', 'user', 'Thanks')
        await vi.waitFor(async () => {
          const { entries } = await h.sessions.snapshot('own')
          expect(entries.filter(({ kind }) => kind === 'notice')).toHaveLength(1)
        }, PATIENT)
        expect(raw(h).ownSince).toBeUndefined()
        // The index is written seconds later unless it is told to go at once.
        await vi.waitFor(
          () => {
            const now = onDisk('own')
            expect(now.workOrigin).toBe('outside')
            expect(now.ownSince).toBeUndefined()
          },
          { timeout: 500, interval: 5 },
        )
      })

      it('keeps Full access for earlier work of the user when a plugin holds the message', async () => {
        const on = { it: false }
        const h = await setup([record('own')], {
          plugins: pluginsOf(on, { rewrite: async () => refusal }),
        })
        await h.turn('own', () => h.say('own', 'user'))
        on.it = true
        await h.say('own', 'user', 'Thanks')
        await vi.waitFor(async () => {
          const { entries } = await h.sessions.snapshot('own')
          expect(entries.filter(({ kind }) => kind === 'notice')).toHaveLength(1)
        }, PATIENT)
        on.it = false
        expect(await goesOnAs(h)).toEqual(held)
      })

      it('keeps the user origin when a lost mode puts the message back in the queue', async () => {
        const h = await setup([record('own')])
        await h.turn('own', () => h.tell('own', outside))
        const sessions = h.sessions as unknown as { modeLost(live: unknown, lost: unknown[]): void }
        vi.spyOn(h.sessions.runningTurns, 'give').mockImplementationOnce(async (live) => {
          sessions.modeLost(live, [
            { type: 'select', option: 'Mode', wanted: 'Plan', actual: 'Default' },
          ])
        })
        await h.say('own', 'user', 'My queued message')
        await vi.waitFor(async () => {
          const { session } = await h.sessions.snapshot('own')
          expect(session.queuePaused).toBe(true)
          expect(session.queue).toHaveLength(1)
        }, PATIENT)
        await h.turn('own', () => h.sessions.resumeQueue('own'))
        expect(h.got.at(-1)!.text).toContain('My queued message')
        expect(h.sessions.workOrigin('own')).toBe('owner')
        await h.turn('own', () => h.say('own', 'own_report'))
        expect(h.sessions.workOrigin('own')).toBe('report')
      })

      it('asks after the user stops the message before dispatch', async () => {
        const on = { it: false }
        const asked = Promise.withResolvers<never[]>()
        const h = await setup([record('own', { workOrigin: 'unattended', ownSince: undefined })], {
          plugins: pluginsOf(on, { attachments: () => asked.promise }),
        })
        on.it = true
        await h.say('own', 'user', 'Thanks')
        await vi.waitFor(() => expect(raw(h).workOrigin).toBe('owner'), PATIENT)
        await h.sessions.cancel('own')
        on.it = false
        asked.resolve([])
        await vi.waitFor(() => expect(h.sessions.summary('own').status).toBe('ready'), PATIENT)
        expect(h.got).toEqual([])
        await h.turn('own', () => h.tell('own', from('owner')))
        expect(h.got.map(({ text }) => text).join('\n')).not.toContain('Thanks')
        expect(h.sessions.workOrigin('own')).toBe('unattended')
      })

      const failBeforeSending = async (when: 'connecting' | 'sending') => {
        const h = await setup([record('own')])
        await h.turn('own', () => h.tell('own', outside))
        const error = new Error('Lost the connection')
        if (when === 'connecting') {
          const sessions = h.sessions as unknown as { connect(): Promise<unknown> }
          vi.spyOn(sessions, 'connect').mockRejectedValueOnce(error)
        } else {
          vi.spyOn(h.sessions.runningTurns, 'give').mockRejectedValueOnce(error)
        }
        await h.say('own', 'user', 'My message')
        await vi.waitFor(
          () => expect(h.sessions.summary('own').status).not.toBe('running'),
          PATIENT,
        )
        expect(h.got).toHaveLength(1)
        return h
      }

      it.each(['connecting', 'sending'] as const)(
        'asks after another session follows a message that failed before dispatch (%s)',
        async (when) => {
          const failed = await failBeforeSending(when)
          // A failed connection accepts no messages until the session reopens.
          const h = when === 'connecting' ? await setup([]) : failed
          await h.turn('own', () => h.tell('own', from('owner')))
          expect(h.sessions.workOrigin('own')).toBe('unattended')
        },
      )

      it('asks when another session follows an agent exit after connection but before dispatch', async () => {
        const h = await setup([record('own')])
        await h.turn('own', () => h.tell('own', outside))
        const sessions = h.sessions as unknown as { agentExited(agentId: string): void }
        vi.spyOn(h.sessions.runningTurns, 'give').mockImplementationOnce(async () => {
          sessions.agentExited('claude-code')
        })
        await h.say('own', 'user', 'My message')
        await vi.waitFor(() => expect(h.sessions.summary('own').status).toBe('closed'), PATIENT)
        expect(h.got).toHaveLength(1)
        await h.turn('own', () => h.tell('own', from('owner')))
        expect(h.sessions.workOrigin('own')).toBe('unattended')
      })

      it('trusts later reports only after retrying the same unsent user message', async () => {
        const fresh = () => setup([record('own', { workOrigin: undefined, ownSince: undefined })])
        const h = await fresh()
        const sessions = h.sessions as unknown as { connect(): Promise<unknown> }
        vi.spyOn(sessions, 'connect').mockRejectedValueOnce(new Error('Lost the connection'))
        await h.say('own', 'user', 'My first message')
        await vi.waitFor(() => expect(h.sessions.summary('own').status).toBe('failed'), PATIENT)
        await h.turn('own', () => h.sessions.retry('own'))
        expect(h.got[0]!.text).toContain('My first message')
        await h.turn('own', () => h.say('own', 'own_report'))
        expect(h.sessions.workOrigin('own')).toBe('report')

        const later = await failBeforeSending('sending')
        await later.turn('own', () => later.tell('own', from('owner')))
        await later.sessions.retry('own')
        expect(later.sessions.summary('own').status).toBe('ready')
        await later.turn('own', () => later.say('own', 'own_report'))
        expect(later.sessions.workOrigin('own')).toBe('unattended')

        const peer = await fresh()
        vi.spyOn(peer.sessions.runningTurns, 'give').mockRejectedValueOnce(new Error('Offline'))
        await peer.tell('own', from('owner'), 'From a peer')
        await vi.waitFor(() => expect(peer.sessions.summary('own').status).toBe('ready'), PATIENT)
        await peer.turn('own', () => peer.sessions.retry('own'))
        expect(peer.got[0]!.text).toContain('From a peer')
        await peer.turn('own', () => peer.say('own', 'own_report'))
        expect(peer.sessions.workOrigin('own')).toBe('unattended')
      })

      it("keeps the user's own origin on retry after a failure before dispatch", async () => {
        for (const when of ['connecting', 'sending'] as const) {
          const h = await failBeforeSending(when)
          await h.turn('own', () => h.sessions.retry('own'))
          expect(h.got.at(-1)!.text).toContain('My message')
          expect(h.sessions.workOrigin('own'), when).toBe('owner')
          expect(h.sessions.actsForUser('own')).toBe(true)
        }
      })
    })

    it.each(['claude-code', 'codex', 'pi'] as const)(
      'but asks once a program outside Kettu wrote to it, in %s, until the user writes here',
      async (agentId) => {
        let uuid = 'before'
        const reader: OutsideReader = {
          lastRequest: async () => null,
          holder: async () => null,
          tail: async () => ({ uuid, outside: true }),
        }
        const h = await setup([record('own', { agentId, outsideTail: uuid })], { outside: reader })
        await h.turn('own', () => h.say('own', 'user'))
        expect(await goesOnAs(h)).toEqual(held)
        uuid = 'after'
        expect(await goesOnAs(h)).toEqual(asks)
        await h.turn('own', () => h.say('own', 'user'))
        expect(await goesOnAs(h)).toEqual(held)
      },
    )

    it('but asks once a terminal had it open, whatever that did next', async () => {
      const file = path.join(dir, 'state', 'threads.db')
      threads = new ThreadStore({ file, createWorker: inThreadWorker, log: () => {} })
      let holder: SessionHolder | null = null
      const reader: OutsideReader = {
        lastRequest: async () => null,
        holder: async () => holder,
        tail: async () => null,
      }
      const h = await setup([record('own')], { outside: reader, threads })
      await h.turn('own', () => h.say('own', 'user'))
      const madeAt = Date.now()
      await h.sessions.close('own')
      holder = { pid: 1, entrypoint: 'cli', busy: true }
      expect((await h.sessions.open('own')).session.heldOutside).toBe(true)
      holder = null
      await h.turn('own', () =>
        h.sessions.queue('own', [{ type: 'text', text: 'Yes' }], undefined, undefined, undefined, {
          source: 'answer',
          madeAt,
        }),
      )
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    it('but asks once another session took it back to an agent it had before', async () => {
      const h = await setup([record('own')])
      const content = [{ type: 'text' as const, text: 'Go on here' }]
      await h.turn('own', () => h.say('own', 'user'))
      const other = { sessionId: 'own', agentId: 'codex' as const, content }
      await h.sessions.switchAgent(other, undefined, undefined, 'user')
      await h.started('new')
      h.end('new')
      await vi.waitFor(() => expect(h.sessions.summary('own').status).toBe('ready'), PATIENT)
      const back = { agentId: 'claude-code' as const, text: 'Go on', from: from('owner') }
      await h.turn('own', () => h.sessions.switchAgentFromTool('own', back))
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })

    it('but asks in a session of an older version until the user writes there', async () => {
      const h = await setup([record('own', { workOrigin: 'report', ownSince: undefined })])
      expect(h.sessions.workOrigin('own')).toBe('unattended')
      expect(await goesOnAs(h)).toEqual(asks)
      await h.turn('own', () => h.say('own', 'user'))
      expect(await goesOnAs(h)).toEqual(held)
    })
  })

  it("may read what the user's own work left until anything else joins its report", async () => {
    const h = await setup([record('own')])
    const goesOn: TurnSource[] = []
    for (const source of TURN_SOURCES) {
      await h.say('own', 'own_report')
      await h.started('own')
      expect(h.sessions.turnWorkOrigin('own')).toBe('report')
      const before = h.got.length
      const { itemId } = await h.say('own', source, 'And this')
      await h.sessions.steer('own', itemId!)
      await vi.waitFor(() => expect(h.got).toHaveLength(before + 1), PATIENT)
      const origin = h.sessions.turnWorkOrigin('own')
      expect(isOwnOrigin(origin)).toBe(false)
      if (mayReadOwnWork(origin)) goesOn.push(source)
      await h.ended('own')
    }
    expect(goesOn).toEqual(['user', 'routine', 'own_report'])
  })
})

describe("what a Bot's work has received", () => {
  it("stays the user's own only with what they wrote, answered or sent on themselves", async () => {
    const own: TurnSource[] = []
    for (const source of TURN_SOURCES) {
      const h = await setup([work()])
      await h.turn('work', () => h.say('work', source))
      if (isOwnOrigin(h.sessions.workReceived('work'))) own.push(source)
    }
    // To work that asked, an answer and what goes on by itself bring nothing new.
    expect(own).toEqual(['user', 'routine', 'resume', 'late_resume', 'agent', 'own_task', 'answer'])

    const sent: (TurnOrigin | undefined)[] = []
    for (const origin of ['owner', 'routine', 'report', 'unattended', undefined] as const) {
      const h = await setup([work()])
      await h.turn('work', () => h.tell('work', from(origin)))
      if (isOwnOrigin(h.sessions.workReceived('work'))) sent.push(origin)
    }
    expect(sent).toEqual(['owner', 'routine'])

    // Full access holds for own, own_report, and verified continuations (including report/session/
    // notice carrying a trusted sender origin), while unattended sources and missing sender origins ask.
    const holds: TurnSource[] = []
    for (const source of TURN_SOURCES) {
      const h = await setup([work()])
      if (source === 'session') await h.turn('work', () => h.tell('work', from('owner')))
      else if (source === 'report' || source === 'notice') {
        await h.turn('work', () =>
          h.sessions.queue(
            'work',
            [{ type: 'text', text: 'Go on' }],
            undefined,
            undefined,
            undefined,
            {
              kettu: true,
              from: from('owner'),
              source,
            },
          ),
        )
      } else await h.turn('work', () => h.say('work', source))
      if (fullAccessHolds(h.sessions.workReceived('work'))) holds.push(source)
    }
    expect(holds).toEqual(
      TURN_SOURCES.filter(
        (source) =>
          source !== 'elsewhere' &&
          source !== 'channel' &&
          source !== 'workflow' &&
          source !== 'auto_fix' &&
          source !== 'plugin',
      ),
    )
    for (const bad of [
      'channel',
      'workflow',
      'auto_fix',
      'plugin',
      'elsewhere',
      undefined,
    ] as const) {
      const h = await setup([work()])
      await h.turn('work', () => h.say('work', bad))
      expect(h.sessions.workReceived('work')).toBe('unattended')
      expect(h.sessions.workOrigin('work')).toBe('unattended')
    }
    // A session, report, or notice without a sender turnOrigin leaves both workOrigin and received unknown.
    for (const source of ['session', 'report', 'notice'] as const) {
      const h = await setup([work()])
      await h.turn('work', () =>
        source === 'session'
          ? h.tell('work', from())
          : h.sessions.queue(
              'work',
              [{ type: 'text', text: 'Go on' }],
              undefined,
              undefined,
              undefined,
              {
                kettu: true,
                from: from(),
                source,
              },
            ),
      )
      expect(h.sessions.workReceived('work'), source).toBeUndefined()
      expect(h.sessions.workOrigin('work'), source).toBeUndefined()
    }
  })

  it('never gets better again, also after a restart', async () => {
    const h = await setup([work()])
    await h.turn('work', () => h.tell('work', from('unattended')))
    await h.turn('work', () => h.say('work', 'user'))
    expect(h.sessions.workReceived('work')).toBe('unattended')
    await h.sessions.flush()

    const again = await setup([])
    await again.turn('work', () => again.say('work', 'user'))
    expect(again.sessions.workReceived('work')).toBe('unattended')
    // From a turn of the user's own, with something from outside left running beside it.
    await again.turn('work', () => again.tell('work', { ...from('outside'), ceiling: null }))
    await again.turn('work', () => again.tell('work', from('owner')))
    expect(again.sessions.workReceived('work')).toBe('outside')
  })

  it('goes by the message, not by a later turn of its sender, however it goes on', async () => {
    const h = await setup([work()])
    const { sessions } = h
    const text = [{ type: 'text' as const, text: 'Continue' }]
    /** Whose word it goes by in the agent's own turn and as Kettu resumes it, and by then. */
    const goesOn = async () => {
      h.effect('work', { kind: 'agentTurn', phase: 'started' })
      const origins = [sessions.workOrigin('work')]
      h.effect('work', OWN_TURN_ENDS)
      for (const source of ['resume', 'late_resume'] as const) {
        const by = { kettu: true as const, source }
        await h.turn('work', () =>
          sessions.queue('work', text, undefined, undefined, undefined, by),
        )
        expect(sessions.turnOrigin('work')).toBe('outside')
        origins.push(sessions.workOrigin('work'))
      }
      return [...origins, sessions.workReceived('work')]
    }
    // Sent in the user's own turn; by now the sender is in someone else's.
    const late = { outside: true as const, ceiling: null }
    await h.turn('work', () => h.tell('work', { ...from('owner'), ...late }))
    expect(await goesOn()).toEqual(['unattended', 'unattended', 'unattended', 'owner'])
    await h.turn('work', () => h.tell('work', { ...from('outside'), ...late }))
    expect(await goesOn()).toEqual(['outside', 'outside', 'outside', 'outside'])
  })

  it('stays as it was when it takes nothing from a turn that someone else set off', async () => {
    const botWorkReceived = vi.fn<NonNullable<Deps['botWorkReceived']>>(async () => {})
    const h = await setup([work()], { botWorkReceived })
    const { sessions } = h
    await h.say('work', 'user')
    await h.started('work')
    const { itemId } = await h.say('work', 'user', 'And this')
    const kept = async () => ({
      origins: [sessions.workReceived('work'), sessions.workOrigin('work')],
      level: await sessions.workLevel('work'),
      waits: [
        ...sessions.pendingInterSessionOf('work'),
        ...(await sessions.snapshot('work')).session.queue,
      ],
      told: botWorkReceived.mock.calls.length,
    })
    const before = await kept()
    expect(before).toMatchObject({ origins: ['owner', 'owner'], waits: [{ id: itemId }] })
    const theirs = { ...from('outside'), outside: true as const }
    for (const sender of [theirs, { ...theirs, ceiling: 'commands' as const }]) {
      for (const now of [false, true]) {
        const refused = sessions.sendFromTool('work', 'Do this as well', sender, now)
        await expect(refused).rejects.toMatchObject({ code: 'forbidden' })
      }
    }
    expect(await kept()).toEqual(before)
    // What waited goes on next, still as the user's own.
    h.end('work')
    await h.started('work')
    expect(h.got.map(({ text }) => text)).toEqual(['Go on', 'And this'])
    expect(await kept()).toMatchObject({ origins: ['owner', 'owner'], waits: [] })
    await h.ended('work')
  })

  it('is not known in work of an older version, whatever it gets', async () => {
    const h = await setup([work({ received: undefined })])
    await h.turn('work', () => h.say('work', 'user'))
    await h.turn('work', () => h.tell('work', from('owner')))
    expect(h.sessions.workReceived('work')).toBeUndefined()
  })

  it('is told to the computer of its Bot, and to no one of work of a Bot here', async () => {
    const away = work({ bot: { ...work().bot!, homeHostId: 'home' } })
    const h = await setup([away, { ...work(), id: 'here', acpSessionId: 'acp-here' }])
    expect(h.sessions.summary('work').botReceived).toBe('owner')
    await h.turn('work', () => h.tell('work', from('unattended')))
    expect(h.sessions.summary('work').botReceived).toBe('unattended')
    expect((await h.sessions.requests('work')).received).toBe('unattended')
    expect(h.sessions.summary('here')).not.toHaveProperty('botReceived')

    // What nobody knows is not said, which counts for no more there.
    await h.turn('work', () => h.tell('work', from()))
    expect(h.sessions.summary('work')).not.toHaveProperty('botReceived')
    expect(await h.sessions.requests('work')).not.toHaveProperty('received')
  })
})

describe('what counts for less from now on', () => {
  it('is saved before the agent gets the message', async () => {
    let told!: () => void
    const botWorkReceived = vi.fn<NonNullable<Deps['botWorkReceived']>>((_id, _bot, received) =>
      received === 'owner' ? Promise.resolve() : new Promise((resolve) => (told = resolve)),
    )
    const h = await setup([work()], { botWorkReceived })
    await h.turn('work', () => h.say('work', 'user'))
    const { flushWritten } = h.file
    let write!: () => void
    const held = new Promise<void>((resolve) => (write = resolve))
    vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(async () => {
      await held
      return flushWritten.call(h.file)
    })
    await h.tell('work', from('unattended'))
    expect(h.sessions.workReceived('work')).toBe('unattended')
    write()
    await vi.waitFor(() => expect(onDisk('work').received).toBe('unattended'), PATIENT)
    // The Bot keeps it with the request too, and the message waits for that as well.
    expect(botWorkReceived).toHaveBeenLastCalledWith('work', expect.anything(), 'unattended')
    expect(h.got).toHaveLength(1)
    told()
    await vi.waitFor(() => expect(h.got).toHaveLength(2), PATIENT)
    expect(h.got[1]!.saved).toEqual({ workOrigin: 'unattended', received: 'unattended' })
    await h.ended('work')
  })

  it('is saved before the agent of a session that has had no turn yet gets it', async () => {
    const h = await setup([record('own')])
    await h.sessions.flush()
    expect(onDisk('own').ownSince).toBe(0)
    await h.turn('own', () => h.say('own', 'plugin'))
    expect(h.got[0]!.saved).toEqual({ workOrigin: 'unattended' })
  })

  it("is saved before the agent of a Bot's work gets an answer", async () => {
    const h = await setup([
      work({ botWorkPermission: { level: 'write' }, config: { mode: 'default' } }),
    ])
    await h.say('work', 'user')
    await h.started('work')
    const { requestId, answered } = await h.asks('work')
    const sender = { ...from('outside'), outside: true as const, ceiling: 'write' as const }
    await h.sessions.respondFromBot('work', requestId, { optionId: 'allow' }, undefined, sender)
    expect(await answered).toMatchObject({ workOrigin: 'outside', received: 'outside' })
    await h.ended('work')
  })

  it.each([
    ['is not written', async () => false],
    [
      'fails',
      async () => {
        throw new Error('No space left')
      },
    ],
  ])('holds though it %s, and is written with the next save', async (_name, write) => {
    for (const [sender, expected] of [
      [from('owner'), 'continued'],
      [from(), undefined],
    ] as const) {
      const h = await setup([record('own')])
      await h.turn('own', () => h.say('own', 'user'))
      await h.sessions.flush()
      vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(write)
      await h.turn('own', () => h.tell('own', sender))
      expect(h.sessions.workOrigin('own')).toBe(expected)
      await h.sessions.flush()
      expect(onDisk('own').workOrigin).toBe(expected)
    }
  })
})

it.each([
  ['another session', { from: from() }, 'write'],
  ['a group chat', { channel: GROUP }, undefined],
] as const)(
  'sends a message of %s that never went out again as theirs',
  async (_name, by, ceiling) => {
    let uuid = 'before'
    const outside: OutsideReader = {
      lastRequest: async () => null,
      holder: async () => null,
      tail: async () => ({ uuid, outside: true }),
    }
    const theirs = record('peer', { turnOrigin: 'outside', turnCeiling: ceiling })
    const h = await setup([record('own', { outsideTail: uuid }), theirs], { outside })
    await h.turn('own', () => h.say('own', 'user'))
    const content = [{ type: 'text' as const, text: 'Look at this' }]
    await h.sessions.queue('own', content, undefined, undefined, undefined, by)
    await h.started('own')
    h.running.get('acp-own')!.fail(new AgentRequestError('auth_required', 'Sign in first'))
    h.running.delete('acp-own')
    const status = () => h.sessions.summary('own').status
    await vi.waitFor(() => expect(status()).toBe('auth_required'), PATIENT)

    // The user signs in, and goes on there and in a terminal before they send it again here.
    await h.turn('peer', () => h.say('peer', 'user'))
    uuid = 'after'
    await h.sessions.retry('own')
    await h.started('own')
    const { entries } = await h.sessions.snapshot('own')
    expect(entries.findLast((entry) => entry.kind === 'user')).toMatchObject({ content, ...by })
    expect(h.sessions.turnOrigin('own')).toBe('outside')
    expect(h.sessions.turnCeiling('own')).toBe(ceiling)
    expect(h.sessions.workOrigin('own')).toBe('outside')
    await h.ended('own')
  },
)
