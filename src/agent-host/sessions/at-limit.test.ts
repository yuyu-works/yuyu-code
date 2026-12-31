// Host integration tests for waiting, stopping, and restoring planned continuations.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { AT_LIMIT_FALLBACK_WAIT_MS } from '@shared/at-limit'
import { isActiveBotRequest } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentId, ConfigOption, StopReason, ThreadEntry } from '@shared/thread'
import { agentOptionsFile, AgentOptionsStore } from '../agent-options'
import type { AgentManager } from '../agents'
import { AgentRequestError, type AgentConnection, type PromptResult } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { StoredThread, ThreadWrite } from '../threads/model'
import type { ThreadStore } from '../threads/store'
import type { SessionEvents } from './deps'

const tempDirs: string[] = []
const managers: SessionManager[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const CLAUDE_ID = 'claude-code' as const
const CLAUDE_ALT = 'claude-code~alt' as const
const CODEX_ID = 'codex' as const
const AGY_ID = 'antigravity' as const

const BASE_NOW = Date.UTC(2026, 11, 27, 10, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN

function claudeConfig(overrides?: {
  model?: string
  effort?: string
  efforts?: string[]
  mode?: string
}): ConfigOption[] {
  const efforts = overrides?.efforts ?? ['low', 'medium', 'high']
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: overrides?.model ?? 'claude-opus-4-6',
      choices: [
        { value: 'claude-opus-4-6', name: 'Opus 4.6', modelId: 'claude-opus-4-6' },
        { value: 'claude-sonnet-4-6', name: 'Sonnet 4.6', modelId: 'claude-sonnet-4-6' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      value: overrides?.effort ?? efforts[efforts.length - 1]!,
      choices: efforts.map((v) => ({ value: v, name: v })),
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: overrides?.mode ?? 'acceptEdits',
      choices: [
        { value: 'default', name: 'Ask' },
        { value: 'acceptEdits', name: 'Accept edits' },
        { value: 'auto', name: 'Auto' },
        { value: 'bypassPermissions', name: 'Full access' },
      ],
    },
  ]
}

function codexConfig(overrides?: {
  model?: string
  effort?: string
  mode?: string
}): ConfigOption[] {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: overrides?.model ?? 'gpt-5.4',
      choices: [
        { value: 'gpt-5.4', name: 'GPT-5.4', modelId: 'gpt-5.4' },
        { value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', modelId: 'gpt-5.3-codex' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      value: overrides?.effort ?? 'xhigh',
      choices: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra high' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: overrides?.mode ?? 'workspace-write',
      choices: [
        { value: 'read-only', name: 'Ask' },
        { value: 'workspace-write', name: 'Accept edits' },
        { value: 'agent', name: 'Auto' },
        { value: 'agent-full-access', name: 'Full access' },
      ],
    },
  ]
}

function agyConfig(overrides?: {
  model?: string
  effort?: string
  efforts?: string[]
  mode?: string
}): ConfigOption[] {
  const efforts = overrides?.efforts ?? ['low', 'medium', 'high']
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: overrides?.model ?? 'gemini-4-neon',
      choices: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon', modelId: 'gemini-4-neon' },
        { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon', modelId: 'gemini-4-carbon' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      value: overrides?.effort ?? efforts[efforts.length - 1]!,
      choices: efforts.map((v) => ({ value: v, name: v })),
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: overrides?.mode ?? 'default',
      choices: [
        { value: 'default', name: 'Ask' },
        { value: 'accept-edits', name: 'Accept edits' },
        { value: 'auto', name: 'Auto' },
        { value: 'dangerously-skip-permissions', name: 'Full access' },
      ],
    },
  ]
}

interface PromptRecord {
  agentId: AgentId
  acpId: string
  text: string
  options: Record<string, string | boolean>
}

interface PlanLimitNoticeRecord {
  sessionId: string
  agentId: AgentId
  level: string
  key: string
  title: string
  body: string
}

async function createHarness(opts: {
  signedInId?: () => string
  dir?: string
  initialNow?: number
  settings?: Partial<HostSettings>
  configs?: Partial<Record<AgentId, ConfigOption[]>>
  limits?: Partial<Record<AgentId, PlanLimit[]>>
  limitAccount?: () => string | null
  storedThreads?: Map<string, StoredThread>
  failNextPrompt?: Partial<Record<AgentId, Error[]>>
}) {
  const dir = opts.dir ?? (await makeTempDir('kettu-at-limit-'))
  const repoDir = path.join(dir, 'repo')
  await mkdir(repoDir, { recursive: true })

  let clock = opts.initialNow ?? BASE_NOW
  let seq = 0
  const storedThreads = opts.storedThreads ?? new Map<string, StoredThread>()
  const limitsByAgent = new Map<AgentId, PlanLimit[]>(
    Object.entries(opts.limits ?? {}) as [AgentId, PlanLimit[]][],
  )
  const failQueues = new Map<AgentId, Error[]>(
    Object.entries(opts.failNextPrompt ?? {}).map(([id, errs]) => [
      id as AgentId,
      [...(errs ?? [])],
    ]),
  )
  const prompts: PromptRecord[] = []
  const planLimitNotices: PlanLimitNoticeRecord[] = []
  const errorAttentions: Array<{ sessionId: string; title: string; body: string }> = []
  const activeConfigs = new Map<string, Record<string, string | boolean>>()

  const optionsStore = new AgentOptionsStore({
    file: agentOptionsFile(dir, () => {}),
    changed: () => {},
  })
  const defaultConfigs: Partial<Record<AgentId, ConfigOption[]>> = {
    [CLAUDE_ID]: opts.configs?.[CLAUDE_ID] ?? claudeConfig(),
    [CLAUDE_ALT]: opts.configs?.[CLAUDE_ALT] ?? claudeConfig(),
    [CODEX_ID]: opts.configs?.[CODEX_ID] ?? codexConfig(),
    [AGY_ID]: opts.configs?.[AGY_ID] ?? agyConfig(),
  }
  for (const [id, cfg] of Object.entries(defaultConfigs) as [AgentId, ConfigOption[]][]) {
    optionsStore.started(id, cfg)
  }

  let settings: HostSettings = {
    locale: 'en',
    initialSetupDone: true,
    agents: {},
    addedAgents: [
      { id: CLAUDE_ALT, name: 'Claude Alt', configDir: path.join(dir, 'c-alt'), created: true },
    ],
    disabledAgents: [],
    agentOrder: [CLAUDE_ID, CLAUDE_ALT, CODEX_ID, AGY_ID],
    proxy: { mode: 'environment' },
    git: { ...DEFAULT_SETTINGS.git },
    mcp: { kettu: { off: [] } },
    marketplace: { mcp: [], skills: [] },
    startModes: {},
    atLimit: {},
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    usage: { fromComputer: false },
    sessionTitles: false,
    promptSuggestions: false,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: null,
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
    ...(opts.settings ?? {}),
  }

  const runtimes = new Map<
    AgentId,
    {
      init: { capabilities: { resumeSession: boolean; closeSession: boolean } }
      connection: AgentConnection
    }
  >()
  const names: Partial<Record<AgentId, string>> = {
    [CLAUDE_ID]: 'Claude Code',
    [CLAUDE_ALT]: 'Claude Alt',
    [CODEX_ID]: 'Codex',
    [AGY_ID]: 'Google Antigravity',
  }

  for (const agentId of [CLAUDE_ID, CLAUDE_ALT, CODEX_ID, AGY_ID]) {
    const conn: Partial<AgentConnection> = {
      isClosed: false,
      hiddenSessions: false,
      cancel: async () => {},
      unregister: () => {},
      closeSession: async () => {},
      reopen: () => {},
      newSession: async () => {
        const acpId = `${agentId}-acp-${++seq}`
        const cfg = structuredClone(defaultConfigs[agentId]!)
        activeConfigs.set(acpId, Object.fromEntries(cfg.map((o) => [o.id, o.value])))
        return {
          sessionId: acpId,
          config: cfg,
          commands: [],
          models: [],
        }
      },
      loadSession: async (acpId: string) => {
        const cfg = structuredClone(defaultConfigs[agentId]!)
        if (!activeConfigs.has(acpId)) {
          activeConfigs.set(acpId, Object.fromEntries(cfg.map((o) => [o.id, o.value])))
        }
        return {
          sessionId: acpId,
          config: cfg,
          commands: [],
          models: [],
        }
      },
      resumeSession: async (acpId: string) => {
        const cfg = structuredClone(defaultConfigs[agentId]!)
        if (!activeConfigs.has(acpId)) {
          activeConfigs.set(acpId, Object.fromEntries(cfg.map((o) => [o.id, o.value])))
        }
        return { config: cfg, commands: [] }
      },
      setConfigOption: async (acpId: string, optionId: string, value: string | boolean) => {
        const current = activeConfigs.get(acpId) ?? {}
        current[optionId] = value
        activeConfigs.set(acpId, current)
        return structuredClone(defaultConfigs[agentId]!).map((o) =>
          o.id in current ? { ...o, value: current[o.id]! } : o,
        )
      },
      register: () => {},
      prompt: async (acpId: string, content) => {
        const text = content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
        const currentOpts = { ...(activeConfigs.get(acpId) ?? {}) }
        prompts.push({ agentId, acpId, text, options: currentOpts })
        const err = failQueues.get(agentId)?.shift()
        if (err) throw err
        return { stopReason: 'end_turn' as StopReason } as PromptResult
      },
    }
    runtimes.set(agentId, {
      init: { capabilities: { resumeSession: true, closeSession: true } },
      connection: conn as AgentConnection,
    })
  }

  const statusFor = (id: AgentId): AgentStatus =>
    ({
      id,
      harnessId: id === CODEX_ID ? 'codex' : id === AGY_ID ? 'antigravity' : 'claude-code',
      name: names[id] ?? id,
      state: 'ready',
      cli: null,
      adapter: 'installed',
      registered: true,
      disabled: false,
      capabilities: { steering: false, context: false, rewind: false },
      version: '1.0.0',
      signIn: 'signed-in',
      account: opts.signedInId
        ? { kind: 'account', id: opts.signedInId(), email: null, label: 'Test plan' }
        : undefined,
      limits: limitsByAgent.get(id) ?? [],
    }) as unknown as AgentStatus

  const events: SessionEvents = {
    patches: () => {},
    summary: () => {},
    removed: () => {},
    ended: () => {},
    returned: () => {},
    viewers: () => {},
    attention: (sessionId, kind, title, body) => {
      if (kind === 'error') errorAttentions.push({ sessionId, title, body })
    },
    planLimitNotice: (notice) => {
      planLimitNotices.push(notice)
    },
    badge: () => {},
    waiting: () => {},
    seen: () => {},
    viewed: () => {},
    busy: () => {},
    subagentEnded: () => {},
    completed: () => {},
  }

  const ensureReady = vi.fn(async (id: AgentId) => runtimes.get(id))
  const addAlert = vi.fn()
  const sessions = new SessionManager({
    platform: 'darwin',
    agentInbox: {
      hasTurnItem: () => false,
      blobHashesForSession: () => new Set(),
      removeForSessions: () => {},
      add: addAlert,
    },
    limitAccount: opts.limitAccount ?? (() => null),
    agents: {
      has: (id: AgentId) => runtimes.has(id),
      name: (id: AgentId) => names[id] ?? id,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      environmentConfig: () => null,
      restoreConfig: (_id: AgentId, config: ConfigOption[]) => config,
      offersFullAccess: () => true,
      whileOpening: (_id: AgentId, start: Promise<unknown>) => start,
      authRequired: () => {},
      signedIn: () => {},
      sessionsChanged: () => {},
      ensureReady,
      runtime: (id: AgentId) => runtimes.get(id) ?? null,
      status: (id: AgentId) => statusFor(id),
      statuses: () => [CLAUDE_ID, CLAUDE_ALT, CODEX_ID, AGY_ID].map(statusFor),
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
      ensure: () => {},
      touch: () => {},
      has: () => true,
    } as unknown as Projects,
    scratch: {
      contains: () => false,
      create: async () => dir,
      pathFor: () => repoDir,
      isScratch: () => false,
      remove: async () => {},
    } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: {
      load: async (id: string) => storedThreads.get(id) ?? null,
      write: async (id: string, write: ThreadWrite) => {
        const prev = storedThreads.get(id)
        const byPos = new Map<number, ThreadEntry>(
          (prev?.entries ?? []).map((item) => [item.pos, item.entry]),
        )
        if (write.replace) byPos.clear()
        if (write.cut !== undefined) {
          for (const pos of [...byPos.keys()]) {
            if (pos >= write.cut) byPos.delete(pos)
          }
        }
        for (const item of write.entries) byPos.set(item.pos, item.entry)
        const entries = [...byPos.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([pos, entry]) => ({ pos, entry }))
        storedThreads.set(id, {
          head: write.head,
          session: write.session ?? prev!.session,
          entries,
          setAside: write.setAside ?? prev?.setAside ?? [],
        })
      },
      page: async (id: string) => {
        const stored = storedThreads.get(id)
        if (!stored) return null
        return {
          head: stored.head,
          session: stored.session,
          entries: stored.entries.map((item) => item.entry),
          from: stored.entries[0]?.pos ?? 0,
          older: null,
          plan: null,
        }
      },
      remove: async (ids: readonly string[]) => {
        for (const id of ids) storedThreads.delete(id)
      },
      putOrigin: async () => {},
      flush: async () => {},
      close: () => {},
    } as unknown as ThreadStore,
    reportsDir: path.join(dir, 'reports'),
    options: optionsStore,
    settings: () => settings,
    diagnostics: new Diagnostics(),
    git: () => null,
    now: () => clock,
    events,
  })
  managers.push(sessions)
  await sessions.load()

  return {
    dir,
    repoDir,
    sessions,
    runtimes,
    addAlert,
    prompts,
    planLimitNotices,
    errorAttentions,
    storedThreads,
    statusFor,
    ensureReady,
    setLimits: (id: AgentId, limits: PlanLimit[]) => limitsByAgent.set(id, limits),
    failNext: (id: AgentId, ...errors: Error[]) => {
      const q = failQueues.get(id) ?? []
      q.push(...errors)
      failQueues.set(id, q)
    },
    updateSettings: (patch: Partial<HostSettings>) => {
      const previous = settings
      settings = { ...settings, ...patch }
      return previous
    },
    advanceClock: (ms: number) => {
      clock += ms
    },
    now: () => clock,
    entriesOf: async (sessionId: string): Promise<ThreadEntry[]> => {
      const snap = await sessions.open(sessionId)
      return snap.entries
    },
  }
}

function reachedLimit(resetsAt: number | null): PlanLimit {
  return {
    window: 'five_hour',
    label: '5-hour',
    usedPercent: 100,
    resetsAt,
    state: 'reached',
    observedAt: BASE_NOW,
  }
}

function okLimit(resetsAt: number): PlanLimit {
  return {
    window: 'five_hour',
    label: '5-hour',
    usedPercent: 10,
    resetsAt,
    state: 'ok',
    observedAt: BASE_NOW,
  }
}

describe('per-agent atLimit host behavior', () => {
  it('runs Claude wait and Codex stop side by side without interfering', async () => {
    vi.useFakeTimers()
    const h = await createHarness({
      settings: {
        atLimit: {
          [CLAUDE_ID]: { mode: 'wait' },
          [CODEX_ID]: { mode: 'stop' },
        },
      },
    })

    const claudeSession = await h.sessions.create({ agentId: CLAUDE_ID, projectPath: h.repoDir })
    const codexSession = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })

    const claudeResetsAt = BASE_NOW + 2 * HOUR
    h.setLimits(CLAUDE_ID, [reachedLimit(claudeResetsAt)])
    h.failNext(
      CLAUDE_ID,
      new AgentRequestError('agent_error', "You've hit your limit · resets 12pm"),
    )
    await h.sessions.prompt(claudeSession.id, [{ type: 'text', text: 'Work on Claude' }])
    await vi.advanceTimersByTimeAsync(0)

    expect(h.sessions.summary(claudeSession.id).agentId).toBe(CLAUDE_ID)
    expect(h.sessions.summary(claudeSession.id).lastTurn?.continuesAt).toBe(claudeResetsAt)

    h.setLimits(CODEX_ID, [reachedLimit(BASE_NOW + 3 * HOUR)])
    h.failNext(CODEX_ID, new AgentRequestError('agent_error', 'You have reached your usage limit'))
    await h.sessions.prompt(codexSession.id, [{ type: 'text', text: 'Work on Codex' }])
    await vi.advanceTimersByTimeAsync(100)

    expect(h.sessions.summary(codexSession.id).lastTurn?.continuesAt).toBeNull()
    expect(h.sessions.summary(claudeSession.id).lastTurn?.continuesAt).toBe(claudeResetsAt)
  })

  it('retries every 30 minutes when no reset time is given, and uses error retryAt when present', async () => {
    vi.useFakeTimers()
    const h = await createHarness({
      settings: {
        atLimit: {
          [AGY_ID]: { mode: 'wait' },
          [CODEX_ID]: { mode: 'wait' },
        },
      },
    })

    // Case 1: no reset time and no retryAt -> 30 minutes fallback.
    const s30 = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    h.failNext(AGY_ID, new AgentRequestError('agent_error', "You've hit your usage limit."))
    await h.sessions.prompt(s30.id, [{ type: 'text', text: 'No reset timestamp' }])
    await vi.advanceTimersByTimeAsync(50)

    expect(h.sessions.summary(s30.id).lastTurn?.failureReason).toBe('usage_limit')
    expect(h.sessions.summary(s30.id).lastTurn?.continuesAt).toBe(
      BASE_NOW + AT_LIMIT_FALLBACK_WAIT_MS,
    )

    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS + 100)
    expect(h.prompts.filter((p) => p.agentId === AGY_ID)).toHaveLength(2)

    // Case 2: future retryAt parsed from error text on a failed usage_limit turn.
    const sRetry = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })
    const nowBefore = h.now()
    h.failNext(
      CODEX_ID,
      new AgentRequestError('agent_error', "You've hit your usage limit. Try again in 45 minutes."),
    )
    await h.sessions.prompt(sRetry.id, [{ type: 'text', text: 'Has retryAt in text' }])
    await vi.advanceTimersByTimeAsync(50)

    const retryTurn = h.sessions.summary(sRetry.id).lastTurn
    expect(retryTurn?.failureReason).toBe('usage_limit')
    expect(retryTurn?.continuesAt).toBe(nowBefore + 45 * MIN)
  })

  it('binds a structured quota failure to the account that scheduled the retry', async () => {
    vi.useFakeTimers()
    let account = 'first'
    const h = await createHarness({ limitAccount: () => account })
    const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    h.failNext(
      AGY_ID,
      new AgentRequestError('agent_error', 'Request declined', null, { code: 'quota_exceeded' }),
    )
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Check the quota' }])
    await vi.advanceTimersByTimeAsync(0)
    const fallback = BASE_NOW + AT_LIMIT_FALLBACK_WAIT_MS
    expect(h.sessions.summary(s.id).lastTurn).toMatchObject({
      reason: 'failed',
      failureReason: 'usage_limit',
      continuesAt: fallback,
    })
    const reset = BASE_NOW + 5 * MIN
    h.setLimits(AGY_ID, [reachedLimit(reset)])
    account = 'second'
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(fallback)
    account = 'first'
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)
  })

  it('uses the account at quota failure when the user schedules a retry later', async () => {
    vi.useFakeTimers()
    let account = 'first'
    const h = await createHarness({
      limitAccount: () => account,
      settings: { atLimit: { [AGY_ID]: { mode: 'stop' } } },
    })
    const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    h.failNext(
      AGY_ID,
      new AgentRequestError('agent_error', 'Request declined', null, { code: 'quota_exceeded' }),
    )
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Check the quota' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sessions.summary(s.id).lastTurn).toMatchObject({
      reason: 'failed',
      failureReason: 'usage_limit',
      continuesAt: null,
    })

    account = 'second'
    await h.sessions.planContinueNow(s.id)
    h.advanceClock(5_000)
    const reset = BASE_NOW + 5 * MIN
    h.setLimits(AGY_ID, [{ ...reachedLimit(reset), observedAt: h.now() }])
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    const fallback = BASE_NOW + AT_LIMIT_FALLBACK_WAIT_MS
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(fallback)
    account = 'first'
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)
    expect(h.planLimitNotices).toHaveLength(1)
  })

  it('uses a late quota reset after reconnecting fails before a prompt is sent', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ limitAccount: () => 'first' })
    const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'First turn' }])
    await vi.advanceTimersByTimeAsync(0)
    await h.sessions.close(s.id)
    h.ensureReady.mockRejectedValueOnce(
      new AgentRequestError('agent_error', 'Request declined', null, { code: 'quota_exceeded' }),
    )
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Reconnect' }])
    await vi.waitFor(() => {
      expect(h.sessions.summary(s.id).lastTurn).toMatchObject({
        reason: 'failed',
        failureReason: 'usage_limit',
        continuesAt: BASE_NOW + AT_LIMIT_FALLBACK_WAIT_MS,
      })
    })
    expect(h.prompts).toHaveLength(1)
    h.advanceClock(20_000)
    const reset = BASE_NOW + 5 * MIN
    h.setLimits(AGY_ID, [{ ...reachedLimit(reset), observedAt: h.now() }])
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)
    expect(h.planLimitNotices).toHaveLength(1)
  })

  it('moves only matching provisional timers and respects cancellation', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ limits: { [AGY_ID]: [reachedLimit(null)] } })
    const fallback = BASE_NOW + AT_LIMIT_FALLBACK_WAIT_MS
    const start = async () => {
      const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
      h.failNext(AGY_ID, new AgentRequestError('agent_error', "You've hit your usage limit."))
      await h.sessions.prompt(s.id, [{ type: 'text', text: 'Check the quota' }])
      await vi.advanceTimersByTimeAsync(0)
      expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(fallback)
      return s.id
    }
    const waiting = await start()
    const cancelled = await start()
    await h.sessions.cancelContinue(cancelled)
    h.advanceClock(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    const reset = BASE_NOW + 5 * MIN
    const reading = { ...reachedLimit(reset), observedAt: h.now() }
    h.setLimits(AGY_ID, [{ ...reading, window: 'seven_day' }])
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(waiting).lastTurn?.continuesAt).toBe(fallback)
    h.setLimits(AGY_ID, [reading])
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(waiting).lastTurn?.continuesAt).toBe(reset)
    expect(h.sessions.summary(cancelled).lastTurn?.continuesAt).toBeNull()

    h.setLimits(AGY_ID, [])
    h.advanceClock(5 * MIN + 24_999)
    await vi.advanceTimersByTimeAsync(5 * MIN + 24_999)
    expect(h.prompts).toHaveLength(2)
    h.advanceClock(1)
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(h.prompts).toHaveLength(3))
    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS)
    expect(h.prompts).toHaveLength(3)
  })

  it('never continues on balance / out-of-credit failures', async () => {
    vi.useFakeTimers()
    const h = await createHarness({
      settings: {
        atLimit: {
          [CODEX_ID]: {
            mode: 'wait',
          },
        },
      },
    })

    const s = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })
    h.failNext(
      CODEX_ID,
      new AgentRequestError('agent_error', 'Insufficient credits: your credit balance is too low'),
    )
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Check billing' }])
    await vi.advanceTimersByTimeAsync(100)

    expect(h.sessions.summary(s.id).agentId).toBe(CODEX_ID)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBeUndefined()
    expect(h.prompts.filter((p) => p.agentId === CLAUDE_ID)).toHaveLength(0)
  })

  it('preserves waiting timer across host restart', async () => {
    vi.useFakeTimers()
    const dir = await makeTempDir('kettu-at-limit-restart-')
    const storedThreads = new Map<string, StoredThread>()
    const resetAt = BASE_NOW + HOUR

    const first = await createHarness({
      dir,
      storedThreads,
      settings: {
        atLimit: {
          [CODEX_ID]: {
            mode: 'wait',
          },
        },
      },
    })

    const s = await first.sessions.create({ agentId: CODEX_ID, projectPath: first.repoDir })
    first.setLimits(CODEX_ID, [reachedLimit(resetAt)])
    first.failNext(
      CODEX_ID,
      new AgentRequestError('agent_error', 'You have reached your usage limit'),
    )
    await first.sessions.prompt(s.id, [{ type: 'text', text: 'Before restart' }])
    await vi.advanceTimersByTimeAsync(100)
    expect(first.sessions.summary(s.id).lastTurn?.continuesAt).toBe(resetAt)
    expect(first.sessions.summary(s.id).agentId).toBe(CODEX_ID)
    first.sessions.shutdown()
    await first.sessions.flush()

    // Restart a fresh SessionManager from the same disk state.
    const second = await createHarness({
      dir,
      storedThreads,
      initialNow: BASE_NOW + 5 * MIN,
      settings: {
        atLimit: {
          [CODEX_ID]: {
            mode: 'wait',
          },
        },
      },
      limits: {
        [CODEX_ID]: [okLimit(resetAt + 5 * HOUR)],
        [CLAUDE_ID]: [reachedLimit(BASE_NOW + 4 * HOUR)],
      },
    })

    expect(second.sessions.summary(s.id).lastTurn?.continuesAt).toBe(resetAt)

    const delay = resetAt - second.now() + 30_000
    second.advanceClock(delay)
    await vi.advanceTimersByTimeAsync(delay + 100)
    expect(second.sessions.summary(s.id).agentId).toBe(CODEX_ID)
    await vi.waitFor(() => {
      expect(second.prompts.some((prompt) => prompt.agentId === CODEX_ID)).toBe(true)
    })
  })

  it('supports cancelContinue, planContinueNow, per-agent atLimitSettingChanged, and legacy fallback', async () => {
    vi.useFakeTimers()
    const resetAt = BASE_NOW + 2 * HOUR
    const h = await createHarness({
      settings: {
        atLimit: {},
        continueAfterLimit: false,
      },
    })

    const sLegacy = await h.sessions.create({ agentId: CLAUDE_ID, projectPath: h.repoDir })
    h.setLimits(CLAUDE_ID, [reachedLimit(resetAt)])
    h.setLimits(CLAUDE_ALT, [reachedLimit(resetAt + HOUR)])
    h.failNext(CLAUDE_ID, new AgentRequestError('agent_error', "You've hit your limit"))
    await h.sessions.prompt(sLegacy.id, [{ type: 'text', text: 'Legacy stop when all out' }])
    await vi.advanceTimersByTimeAsync(50)
    expect(h.sessions.summary(sLegacy.id).lastTurn?.continuesAt).toBeNull()

    // Single-session "continue at the reset" arms continuation without changing settings.
    await h.sessions.planContinueNow(sLegacy.id)
    expect(h.sessions.summary(sLegacy.id).lastTurn?.continuesAt).toBe(resetAt)

    // Single-session "don't continue" cancels it again.
    await h.sessions.cancelContinue(sLegacy.id)
    expect(h.sessions.summary(sLegacy.id).lastTurn?.continuesAt).toBeNull()

    // Per-agent setting change: stop drops planned continuation, wait plans again.
    const sRule = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })
    h.updateSettings({ atLimit: { [CODEX_ID]: { mode: 'wait' } } })
    h.setLimits(CODEX_ID, [reachedLimit(resetAt)])
    h.failNext(CODEX_ID, new AgentRequestError('agent_error', 'You have reached your usage limit'))
    await h.sessions.prompt(sRule.id, [{ type: 'text', text: 'Rule change test' }])
    await vi.advanceTimersByTimeAsync(50)
    expect(h.sessions.summary(sRule.id).lastTurn?.continuesAt).toBe(resetAt)

    h.updateSettings({ atLimit: { [CODEX_ID]: { mode: 'stop' } } })
    h.sessions.atLimitSettingChanged()
    expect(h.sessions.summary(sRule.id).lastTurn?.continuesAt).toBeNull()

    h.updateSettings({ atLimit: { [CODEX_ID]: { mode: 'wait' } } })
    h.sessions.atLimitSettingChanged()
    expect(h.sessions.summary(sRule.id).lastTurn?.continuesAt).toBe(resetAt)
  })

  it('preserves the reset grace period when another agent changes its rule', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ settings: { atLimit: {} } })
    const s = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })
    const reset = h.now() + 5 * MIN
    h.setLimits(CODEX_ID, [reachedLimit(reset)])
    h.failNext(CODEX_ID, new AgentRequestError('agent_error', 'You have reached your usage limit'))
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Keep working' }])
    await vi.advanceTimersByTimeAsync(50)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)

    h.setLimits(CODEX_ID, [])
    h.advanceClock(5 * MIN + 5_000)
    await vi.advanceTimersByTimeAsync(5 * MIN + 5_000)
    const previous = h.updateSettings({ atLimit: { [CLAUDE_ID]: { mode: 'stop' } } })
    h.sessions.atLimitSettingChanged(previous)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)
    expect(h.prompts).toHaveLength(1)
    h.advanceClock(25_000)
    await vi.advanceTimersByTimeAsync(25_000)
    await vi.waitFor(() => expect(h.prompts).toHaveLength(2))
    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS)
    expect(h.prompts).toHaveLength(2)
  })

  it('plans only what still waits when a rule changes, and never starts sessions stopped long ago', async () => {
    vi.useFakeTimers()
    const h = await createHarness({
      settings: { atLimit: { [CODEX_ID]: { mode: 'stop' } } },
    })
    const old = await h.sessions.create({ agentId: CODEX_ID, projectPath: h.repoDir })
    h.setLimits(CODEX_ID, [reachedLimit(BASE_NOW + HOUR)])
    h.failNext(CODEX_ID, new AgentRequestError('agent_error', 'You have reached your usage limit'))
    await h.sessions.prompt(old.id, [{ type: 'text', text: 'Stopped for good' }])
    await vi.advanceTimersByTimeAsync(50)
    expect(h.sessions.summary(old.id).lastTurn?.continuesAt).toBeNull()

    h.advanceClock(48 * HOUR)
    h.setLimits(CODEX_ID, [])
    h.updateSettings({ atLimit: { [CODEX_ID]: { mode: 'wait' } } })
    h.sessions.atLimitSettingChanged()
    expect(h.sessions.summary(old.id).lastTurn?.continuesAt).toBeNull()

    // A try already planned keeps its time.
    const waiting = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    h.failNext(AGY_ID, new AgentRequestError('agent_error', "You've hit your usage limit."))
    await h.sessions.prompt(waiting.id, [{ type: 'text', text: 'No reset known' }])
    await vi.advanceTimersByTimeAsync(50)
    const planned = h.sessions.summary(waiting.id).lastTurn?.continuesAt
    expect(planned).toBe(h.now() + AT_LIMIT_FALLBACK_WAIT_MS)
    h.advanceClock(20 * MIN)
    h.updateSettings({ atLimit: {} })
    h.sessions.atLimitSettingChanged()
    expect(h.sessions.summary(waiting.id).lastTurn?.continuesAt).toBe(planned)
  })

  it('replaces a passed reset with a provisional wait for the remaining window', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ limits: { [AGY_ID]: [reachedLimit(BASE_NOW + MIN)] } })
    const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    h.failNext(AGY_ID, new AgentRequestError('agent_error', "You've hit your usage limit."))
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Check both windows' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(BASE_NOW + MIN)

    h.advanceClock(7 * MIN)
    const remaining = { ...reachedLimit(null), window: 'seven_day', observedAt: h.now() }
    h.setLimits(AGY_ID, [remaining])
    await vi.advanceTimersByTimeAsync(7 * MIN)
    const summary = h.sessions.summary(s.id)
    const continuesAt = h.now() + AT_LIMIT_FALLBACK_WAIT_MS
    expect(summary.lastTurn).toMatchObject({
      limit: { window: 'seven_day', resetsAt: null },
      continuesAt,
    })
    const request = { status: 'running' as const, archivedAt: null, continuesAt }
    expect(isActiveBotRequest(request, summary)).toBe(false)
    expect(isActiveBotRequest(request, { ...summary, permissionCount: 1 })).toBe(true)

    const reset = h.now() + 5 * MIN
    h.setLimits(AGY_ID, [{ ...remaining, resetsAt: reset }])
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    h.sessions.updateLimitResets(h.statusFor(AGY_ID))
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(reset)
    h.setLimits(AGY_ID, [])
    h.advanceClock(6 * MIN)
    await vi.advanceTimersByTimeAsync(6 * MIN)
    expect(h.prompts).toHaveLength(2)
    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS)
    expect(h.prompts).toHaveLength(2)
  })

  const quotaError = () => new AgentRequestError('agent_error', "You've hit your usage limit.")

  const configs = { [CLAUDE_ALT]: claudeConfig({ model: 'claude-sonnet-4-6' }) }

  async function waitingForRetry(signedInId?: () => string) {
    vi.useFakeTimers()
    const h = await createHarness({
      configs,
      signedInId,
      settings: { atLimit: { [CLAUDE_ALT]: { mode: 'wait' } } },
    })
    const { id } = await h.sessions.create({ agentId: CLAUDE_ALT, projectPath: h.repoDir })
    h.failNext(CLAUDE_ALT, quotaError())
    await h.sessions.prompt(id, [{ type: 'text', text: 'Start work' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(BASE_NOW + 30 * MIN)
    expect(h.planLimitNotices).toHaveLength(1)
    return { h, id }
  }

  it.each(['stop', 'archive', 'message', 'disable'] as const)(
    'cancels the provisional timer on %s before it can wake the session',
    async (action) => {
      const { h, id } = await waitingForRetry()
      const wake = vi.spyOn(h.sessions, 'continueSession')
      if (action === 'stop') await h.sessions.cancelContinue(id)
      if (action === 'archive') await h.sessions.archive(id)
      if (action === 'disable') {
        const previous = h.updateSettings({ atLimit: { [CLAUDE_ALT]: { mode: 'stop' } } })
        h.sessions.atLimitSettingChanged(previous)
      }
      if (action === 'message') {
        await h.sessions.queue(id, [{ type: 'text', text: 'New instruction' }])
        await vi.advanceTimersByTimeAsync(0)
        expect(h.sessions.summary(id).lastTurn?.reason).toBe('end_turn')
        expect(h.prompts[1]?.text).toContain('New instruction')
      } else {
        expect(h.sessions.summary(id).lastTurn?.continuesAt).toBeNull()
      }
      h.advanceClock(HOUR)
      await vi.advanceTimersByTimeAsync(HOUR)
      expect(wake).not.toHaveBeenCalled()
      expect(h.prompts).toHaveLength(action === 'message' ? 2 : 1)
    },
  )

  it.each(['sign-in', 'model'] as const)(
    'does not use a changed %s for a scheduled retry',
    async (change) => {
      let account = 'first'
      const { h, id } = await waitingForRetry(() => account)
      if (change === 'sign-in') account = 'second'
      else await h.sessions.setConfigOption(id, 'model', 'claude-opus-4-6')
      h.advanceClock(30 * MIN)
      await vi.advanceTimersByTimeAsync(30 * MIN)
      expect(h.prompts).toHaveLength(1)
      expect(h.sessions.summary(id).lastTurn?.continuesAt).toBeNull()
    },
  )

  it('does not resume a saved wait under another login after restarting', async () => {
    const { h, id } = await waitingForRetry(() => 'first')
    h.sessions.shutdown()
    await h.sessions.flush()
    const second = await createHarness({
      configs,
      dir: h.dir,
      storedThreads: h.storedThreads,
      signedInId: () => 'second',
      initialNow: BASE_NOW + 5 * MIN,
    })
    second.advanceClock(25 * MIN)
    await vi.advanceTimersByTimeAsync(25 * MIN)
    await vi.waitFor(() => expect(second.sessions.summary(id).lastTurn?.continuesAt).toBeNull())
    expect(second.prompts).toEqual([])
  })

  it.each(['waiting', 'cancelled'] as const)(
    'allows an explicit retry under the new login while the timer is %s',
    async (state) => {
      let account = 'first'
      const { h, id } = await waitingForRetry(() => account)
      account = 'second'
      if (state === 'cancelled') {
        h.advanceClock(30 * MIN)
        await vi.advanceTimersByTimeAsync(30 * MIN)
        expect(h.sessions.summary(id).lastTurn?.continuesAt).toBeNull()
      }
      await h.sessions.retry(id)
      await vi.advanceTimersByTimeAsync(0)
      expect(h.prompts).toHaveLength(2)
      expect(h.sessions.summary(id).lastTurn?.reason).toBe('end_turn')
      h.advanceClock(HOUR)
      await vi.advanceTimersByTimeAsync(HOUR)
      expect(h.prompts).toHaveLength(2)
    },
  )

  it('rechecks the login when the agent reconnects for a scheduled attempt', async () => {
    let account = 'first'
    const { h, id } = await waitingForRetry(() => account)
    await h.sessions.close(id)
    h.ensureReady.mockImplementationOnce(async (agentId) => {
      account = 'second'
      return h.runtimes.get(agentId)
    })
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    await vi.waitFor(() => expect(account).toBe('second'))
    await vi.waitFor(() => expect(h.sessions.summary(id).lastTurn?.reason).toBe('cancelled'))
    expect(h.prompts).toHaveLength(1)
  })

  it('does not issue another routine alert on the same failed retry', async () => {
    vi.useFakeTimers()
    const h = await createHarness({})
    h.failNext(CLAUDE_ID, quotaError(), quotaError())
    const { id } = await h.sessions.createRun({
      agentId: CLAUDE_ID,
      projectPath: h.repoDir,
      prompt: 'Refresh the report',
      routine: { routineId: 'reports', runId: 'run', trigger: 'schedule', scheduledFor: null },
      mode: null,
      scope: { level: 'read', web: false },
      options: {},
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.addAlert).toHaveBeenCalledTimes(1)
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(h.prompts).toHaveLength(2)
    expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(h.now() + 30 * MIN)
    expect(h.addAlert).toHaveBeenCalledTimes(1)
  })

  it('keeps one alert and one notice across a failed reconnect and the next attempt', async () => {
    const { h, id } = await waitingForRetry()
    await h.sessions.close(id)
    h.ensureReady.mockRejectedValueOnce(quotaError())
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    await vi.waitFor(() =>
      expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(BASE_NOW + HOUR),
    )
    expect(h.prompts).toHaveLength(1)
    h.failNext(CLAUDE_ALT, quotaError())
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    await vi.waitFor(() => expect(h.prompts).toHaveLength(2))
    expect(h.errorAttentions).toEqual([])
    expect(h.planLimitNotices).toHaveLength(1)
    const entries = await h.entriesOf(id)
    expect(entries.filter((e) => e.kind === 'notice' && e.cause === 'turn_failed')).toHaveLength(1)
    expect(entries.filter((e) => e.kind === 'user')).toHaveLength(1)
  })

  it.each(['connected', 'reopened'] as const)(
    'keeps an undelivered user prompt during quota retries (%s)',
    async (state) => {
      vi.useFakeTimers()
      const h = await createHarness({ configs })
      const { id } = await h.sessions.create({ agentId: CLAUDE_ALT, projectPath: h.repoDir })
      await h.sessions.prompt(id, [{ type: 'text', text: 'First turn' }])
      await vi.advanceTimersByTimeAsync(0)
      await h.sessions.close(id)
      h.ensureReady.mockRejectedValueOnce(quotaError()).mockRejectedValueOnce(quotaError())
      await h.sessions.prompt(id, [{ type: 'text', text: 'New work after reconnect' }])
      await vi.waitFor(() =>
        expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(BASE_NOW + 30 * MIN),
      )
      const ordinary = h.errorAttentions.length
      if (state === 'reopened') await h.sessions.close(id)
      h.advanceClock(30 * MIN)
      await vi.advanceTimersByTimeAsync(30 * MIN)
      await vi.waitFor(() =>
        expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(BASE_NOW + HOUR),
      )
      expect(h.errorAttentions).toHaveLength(ordinary)
      expect(h.planLimitNotices).toHaveLength(1)
      h.advanceClock(30 * MIN)
      await vi.advanceTimersByTimeAsync(30 * MIN)
      await vi.waitFor(() => expect(h.prompts).toHaveLength(2))
      expect(h.prompts[1]?.text).toContain('New work after reconnect')
      expect((await h.entriesOf(id)).filter((e) => e.kind === 'user')).toHaveLength(2)
    },
  )

  it('does not rearm a stopped retry when a late quota error arrives', async () => {
    const { h, id } = await waitingForRetry()
    const pending = Promise.withResolvers<PromptResult>()
    const prompt = vi
      .spyOn(h.runtimes.get(CLAUDE_ALT)!.connection, 'prompt')
      .mockReturnValueOnce(pending.promise)
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(prompt).toHaveBeenCalledTimes(1)
    const stopping = h.sessions.cancel(id)
    pending.reject(quotaError())
    await stopping
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sessions.summary(id).lastTurn?.reason).toBe('cancelled')
    h.advanceClock(HOUR)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('replaces a provisional timer when a retry supplies a time without notifying twice', async () => {
    const { h, id } = await waitingForRetry()
    h.failNext(
      CLAUDE_ALT,
      new AgentRequestError('agent_error', "You've hit your usage limit. Try again in 45 minutes."),
    )
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(h.now() + 45 * MIN)
    expect(h.planLimitNotices).toHaveLength(1)
    h.advanceClock(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(h.prompts).toHaveLength(2)
  })

  it('keeps the original retry deadline and notification across a restart', async () => {
    const { h: first, id } = await waitingForRetry()
    first.sessions.shutdown()
    await first.sessions.flush()
    const second = await createHarness({
      configs,
      dir: first.dir,
      storedThreads: first.storedThreads,
      initialNow: BASE_NOW + 5 * MIN,
    })
    second.failNext(CLAUDE_ALT, quotaError())
    const wake = vi.spyOn(second.sessions, 'continueSession')
    second.advanceClock(25 * MIN - 1)
    await vi.advanceTimersByTimeAsync(25 * MIN - 1)
    expect(wake).not.toHaveBeenCalled()
    expect(second.prompts).toHaveLength(0)
    second.advanceClock(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(wake).toHaveBeenCalledExactlyOnceWith(id)
    await vi.waitFor(() => {
      expect(second.sessions.summary(id).lastTurn?.continuesAt).toBe(BASE_NOW + HOUR)
    })
    expect(second.prompts).toHaveLength(1)
    expect(second.planLimitNotices).toEqual([])
    expect(second.errorAttentions).toEqual([])
  })

  it('retries on the same account and model without stacking errors or resume messages', async () => {
    const { h, id } = await waitingForRetry()
    const errors = async () =>
      (await h.entriesOf(id)).filter((e) => e.kind === 'notice' && e.severity === 'error')
    const initial = await errors()
    expect(initial).toHaveLength(1)
    h.failNext(CLAUDE_ALT, quotaError(), quotaError())
    for (const count of [2, 3]) {
      h.advanceClock(30 * MIN)
      await vi.advanceTimersByTimeAsync(30 * MIN)
      expect(h.sessions.summary(id).lastTurn?.continuesAt).toBe(h.now() + 30 * MIN)
      expect(h.prompts).toHaveLength(count)
      expect(h.prompts[count - 1]).toMatchObject({
        agentId: CLAUDE_ALT,
        options: { model: 'claude-sonnet-4-6' },
      })
      expect(h.planLimitNotices).toHaveLength(1)
      expect(h.errorAttentions).toEqual([])
      expect((await errors()).map((e) => e.id)).toEqual([initial[0]!.id])
    }
    const resumes = (await h.entriesOf(id)).filter((e) => e.kind === 'user' && e.kettu)
    expect(resumes.length).toBeLessThanOrEqual(1)
  })

  it('keeps trying while no reset is known, and says so once', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ settings: { atLimit: {} } })
    const s = await h.sessions.create({ agentId: AGY_ID, projectPath: h.repoDir })
    const failure = () => new AgentRequestError('agent_error', "You've hit your usage limit.")
    h.failNext(AGY_ID, failure(), failure())
    await h.sessions.prompt(s.id, [{ type: 'text', text: 'Overnight work' }])
    await vi.advanceTimersByTimeAsync(50)

    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS + 100)
    expect(h.prompts).toHaveLength(2)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(h.now() + AT_LIMIT_FALLBACK_WAIT_MS)
    expect(h.planLimitNotices).toHaveLength(1)

    // The reading still says used up without a reset: after a few looks it goes on trying.
    h.setLimits(AGY_ID, [reachedLimit(null)])
    h.advanceClock(AT_LIMIT_FALLBACK_WAIT_MS)
    await vi.advanceTimersByTimeAsync(AT_LIMIT_FALLBACK_WAIT_MS + 6 * MIN)
    expect(h.prompts).toHaveLength(2)
    expect(h.sessions.summary(s.id).lastTurn?.continuesAt).toBe(h.now() + AT_LIMIT_FALLBACK_WAIT_MS)
  })
})
