import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { pluginStarter } from '@shared/plugins'
import type { ConfigOption, FromSession } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { PromptBlock } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { SessionEvents } from './deps'
import type { Live } from './live'
import { PluginSteering, type PluginSteeringHost } from './plugin-steering'

const FULL = 'bypassPermissions'
const MODES = ['default', 'plan', 'acceptEdits', 'auto', FULL]

let dir = ''
let repo = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-plugin-steering-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo)
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

function makeRecord(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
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
    config: { mode: 'default' },
    ...over,
  }
}

async function setupManager(records: readonly SessionRecord[]) {
  const store = sessionsFile(dir, () => {})
  if (records.length > 0) {
    store.save({ version: 1, sessions: [...records] })
    await store.flush()
  }
  const modeOf = new Map(records.map((r) => [r.acpSessionId, String(r.config?.mode ?? 'default')]))
  const running = new Map<string, (reason: 'end_turn' | 'cancelled') => void>()
  const prompts: { acpId: string; text: string }[] = []
  const configOf = (acpId: string): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: modeOf.get(acpId) ?? 'default',
      choices: MODES.map((value) => ({ value, name: value })),
    },
  ]
  const reopened = async (acpId: string) => ({ config: configOf(acpId), commands: [] })
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    rootOf: (id: string) => id,
    resumeSession: reopened,
    loadSession: reopened,
    setConfigOption: async (acpId: string, _optionId: string, value: string) => {
      modeOf.set(acpId, value)
      return configOf(acpId)
    },
    prompt: (acpId: string, blocks: readonly PromptBlock[]) => {
      const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')
      prompts.push({ acpId, text })
      return new Promise((resolve) => {
        running.set(acpId, (stopReason) => resolve({ stopReason, tokens: null, models: [] }))
      })
    },
    steer: async () => 'promptRequired' as const,
    cancel: async () => {},
    closeSession: async () => {},
  }
  const capabilities = {
    loadSession: true,
    resumeSession: true,
    steering: false,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { init: { capabilities }, connection }
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      offersFullAccess: () => true,
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Agent',
      signedIn: () => {},
      sessionActivityChanged: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {}, startedSessions: { reports: null } }) as never,
  })
  managers.push(sessions)
  await sessions.load()

  const started = (id: string) =>
    vi.waitFor(() => expect(running.has(`acp-${id}`)).toBe(true), { timeout: 10_000 })
  const finish = async (id: string, reason: 'end_turn' | 'cancelled' = 'end_turn') => {
    running.get(`acp-${id}`)?.(reason)
    running.delete(`acp-${id}`)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
  }
  return { sessions, prompts, started, finish }
}

describe('PluginSteering.reachable', () => {
  it('blocks Bot, Routine, Task, and remote ancestors while keeping user sessions', () => {
    const records = new Map<string, SessionRecord>(
      [
        makeRecord('user-root'),
        makeRecord('user-child', { parentId: 'user-root', startedBy: 'user-root' }),
        makeRecord('plugin-root', { startedBy: pluginStarter('p0123456789ab') }),
        makeRecord('plugin-child', { parentId: 'plugin-root', startedBy: 'plugin-root' }),
        makeRecord('orphan-user', { parentId: 'deleted-parent' }),
        makeRecord('bot-work', {
          origin: 'bot_work',
          bot: { botId: 'b1', role: 'work', sourceKind: 'main' },
        }),
        makeRecord('routine-run', {
          origin: 'routine',
          routine: { routineId: 'r1', runId: 'run1' } as never,
        }),
        makeRecord('task-step', {
          origin: 'task',
          task: { taskId: 't1', stepId: 's1', roundId: 'rd1' },
        }),
        // Cross-project / scratch child of Bot/Routine/Task (parentId is null, startedBy points to non-user).
        makeRecord('bot-started', { startedBy: 'bot-work' }),
        makeRecord('routine-started', { startedBy: 'routine-run' }),
        makeRecord('task-started', { startedBy: 'task-step' }),
        // Promoted subagent whose formerParentId points to non-user.
        makeRecord('promoted-bot', { formerParentId: 'bot-work' }),
        // Deep descendant mixing startedBy and formerParentId.
        makeRecord('deep-desc', { startedBy: 'promoted-bot' }),
        // Orphan parentId, but startedBy still points to bot-work.
        makeRecord('orphan-but-bot', { parentId: 'deleted-parent', startedBy: 'bot-work' }),
        // Remotely started session and its child.
        makeRecord('remote-root', {
          remoteStartedBy: { hostId: 'h2', hostName: 'Far', sessionId: 's9' },
        }),
        makeRecord('remote-child', { parentId: 'remote-root' }),
      ].map((r) => [r.id, r]),
    )
    const host = {
      live: new Map<string, Live>(),
      records,
      summary: (id: string) => ({ id }) as SessionSummary,
    } as unknown as PluginSteeringHost
    const steering = new PluginSteering(host)

    const allowedIds = ['user-root', 'user-child', 'plugin-root', 'plugin-child', 'orphan-user']
    for (const allowed of allowedIds) {
      expect(steering.reach(allowed), allowed).toEqual({ id: allowed })
    }
    for (const blocked of [
      'bot-work',
      'routine-run',
      'task-step',
      'bot-started',
      'routine-started',
      'task-started',
      'promoted-bot',
      'deep-desc',
      'orphan-but-bot',
      'remote-root',
      'remote-child',
      'missing',
    ]) {
      expect(() => steering.reach(blocked), blocked).toThrow(/No session/)
    }
  })
})

describe('PluginSteering.resume and waitsForUser queue protection', () => {
  it('returns false when host resumeQueue reports nothing runnable', async () => {
    const rec = makeRecord('u1', {
      queue: [{ id: 'q1', at: 1, content: [{ type: 'text', text: 'held' }] }],
    })
    const resumeQueue = vi.fn(async () => false)
    const host = {
      live: new Map<string, Live>(),
      records: new Map([[rec.id, rec]]),
      summary: (id: string) => ({ id }) as SessionSummary,
      resumeQueue,
    } as unknown as PluginSteeringHost
    const steering = new PluginSteering(host)
    expect(await steering.resume('u1')).toBe(false)
    expect(resumeQueue).toHaveBeenCalledWith('u1')
  })

  it('never releases waitsForUser items for plugins while user resume releases all', async () => {
    const outsideFrom: FromSession = {
      sessionId: 'ext',
      title: 'Ext',
      report: false,
      outside: true,
      ceiling: 'write',
    }
    const work = makeRecord('work', {
      origin: 'bot_work',
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
      botWorkPermission: { level: 'write' },
      config: { mode: 'default' },
    })
    const h = await setupManager([work])

    const queueText = (text: string, opts: { from?: FromSession; source: 'user' | 'session' }) =>
      h.sessions.queue('work', [{ type: 'text', text }], undefined, undefined, undefined, opts)

    // Start an initial owner turn, queue an outside item, widen to Full access, and finish.
    await queueText('First', { source: 'user' })
    await h.started('work')
    await queueText('Outside held', { from: outsideFrom, source: 'session' })
    await h.sessions.setConfigOption('work', 'mode', FULL)
    await h.finish('work')

    // Queue is now paused with only the waitsForUser item.
    const before = (await h.sessions.snapshot('work')).session
    expect(before.queuePaused).toBe(true)
    expect(before.queue.map((i) => (i.content[0] as { text: string }).text)).toEqual([
      'Outside held',
    ])

    // Plugin resume (byUser: false) must leave it paused and return false.
    const resumedOnlyHeld = await (
      h.sessions as unknown as {
        resumeQueue(id: string, opts: { byUser: boolean }): Promise<boolean>
      }
    ).resumeQueue('work', { byUser: false })
    expect(resumedOnlyHeld).toBe(false)
    const afterHeld = (await h.sessions.snapshot('work')).session
    expect(afterHeld.queuePaused).toBe(true)
    expect(afterHeld.queue.map((i) => (i.content[0] as { text: string }).text)).toEqual([
      'Outside held',
    ])
    expect(h.prompts.map((p) => p.text)).toEqual(['First'])

    // Start a regular turn while Outside held stays paused, queue another regular item, then stop
    // so the queue pauses with both a regular item and the waitsForUser item.
    await queueText('Second', { source: 'user' })
    await h.started('work')
    await queueText('Normal item', { source: 'user' })
    await h.sessions.cancel('work')
    await h.finish('work', 'cancelled')
    const pausedMixed = (await h.sessions.snapshot('work')).session
    expect(pausedMixed.queuePaused).toBe(true)
    expect(pausedMixed.queue.map((i) => (i.content[0] as { text: string }).text)).toEqual([
      'Normal item',
      'Outside held',
    ])

    // Plugin resume runs only the regular item and leaves the waitsForUser item paused for the user.
    const resumedMixed = await (
      h.sessions as unknown as {
        resumeQueue(id: string, opts: { byUser: boolean }): Promise<boolean>
      }
    ).resumeQueue('work', { byUser: false })
    expect(resumedMixed).toBe(true)
    await h.started('work')
    expect(h.prompts.map((p) => p.text)).toEqual(['First', 'Second', 'Normal item'])
    await h.finish('work')
    const afterMixed = (await h.sessions.snapshot('work')).session
    expect(afterMixed.queuePaused).toBe(true)
    expect(afterMixed.queue.map((i) => (i.content[0] as { text: string }).text)).toEqual([
      'Outside held',
    ])

    // User resume releases everything as before.
    await h.sessions.resumeQueue('work')
    await h.started('work')
    expect(h.prompts.map((p) => p.text)).toEqual(['First', 'Second', 'Normal item', 'Outside held'])
    await h.finish('work')
  })
})

describe('PluginSteering.resume on interrupted sessions', () => {
  it('marks plugin-resumed turns as plugin-originated and keeps user resume owner', async () => {
    const ownerInterrupted = makeRecord('u-plugin', {
      config: { mode: FULL },
      turnOrigin: 'owner',
      workOrigin: 'owner',
      interrupted: { reason: 'restart', at: 150 },
    })
    const outsideInterrupted = makeRecord('u-outside', {
      config: { mode: FULL },
      turnOrigin: 'outside',
      workOrigin: 'outside',
      interrupted: { reason: 'restart', at: 150 },
    })
    const userResumed = makeRecord('u-user', {
      config: { mode: FULL },
      turnOrigin: 'owner',
      workOrigin: 'owner',
      interrupted: { reason: 'restart', at: 150 },
    })
    const h = await setupManager([ownerInterrupted, outsideInterrupted, userResumed])

    // Plugin resumes an owner session: new turn is not owner and actsForUser is false.
    expect(await h.sessions.steering.resume('u-plugin')).toBe(true)
    await h.started('u-plugin')
    expect(h.sessions.workOrigin('u-plugin')).toBe('unattended')
    expect(h.sessions.actsForUser('u-plugin')).toBe(false)
    expect(h.sessions.turnOrigin('u-plugin')).toBe('unattended')
    expect(h.sessions.accessTier('u-plugin')).toBe('ask')
    expect(h.sessions.isSessionFullAccess('u-plugin')).toBe(false)
    await h.finish('u-plugin')

    // Plugin resumes an outside session: origin stays outside (never raised to unattended).
    expect(await h.sessions.steering.resume('u-outside')).toBe(true)
    await h.started('u-outside')
    expect(h.sessions.workOrigin('u-outside')).toBe('outside')
    expect(h.sessions.actsForUser('u-outside')).toBe(false)
    expect(h.sessions.turnOrigin('u-outside')).toBe('outside')
    await h.finish('u-outside')

    // User resuming their own interrupted Full access session keeps owner origin and Full access.
    expect(await h.sessions.resumeInterrupted('u-user')).toEqual({ resumed: true })
    await h.started('u-user')
    expect(h.sessions.workOrigin('u-user')).toBe('owner')
    expect(h.sessions.actsForUser('u-user')).toBe(true)
    expect(h.sessions.turnOrigin('u-user')).toBe('owner')
    expect(h.sessions.accessTier('u-user')).toBe('full')
    expect(h.sessions.isSessionFullAccess('u-user')).toBe(true)
    await h.finish('u-user')
  })
})
