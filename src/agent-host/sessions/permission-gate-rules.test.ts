import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_FULL_ACCESS } from '@shared/agents'
import type { Bot, BotGrantLevel } from '@shared/bots'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import type { AgentId, ConfigOption, FromSession, ToolEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { PermissionAnswer, PermissionRequest, PromptBlock, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadStore } from '../threads/store'
import type { SessionEvents, SessionManagerDeps } from './deps'

let dir = ''
let repo = ''
let extraDir = ''
const stops: (() => Promise<void>)[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'yuyu-gate-rules-'))
  repo = path.join(dir, 'repo')
  extraDir = path.join(dir, 'extra')
  await mkdir(repo, { recursive: true })
  await mkdir(extraDir, { recursive: true })
})

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await rm(dir, { recursive: true, force: true })
})

const CLAUDE_MODES = ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']
const AGY_MODES = ['default', 'accept-edits', 'auto', 'plan', ANTIGRAVITY_FULL_ACCESS]

function modeOption(choices: readonly string[], value: string): ConfigOption {
  return {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    value,
    choices: choices.map((v) => ({ value: v, name: v })),
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Dev Bot',
    handle: 'dev',
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    model: null,
    effort: null,
    grants: [{ kind: 'computer', hostId: null, level: 'commands' }],
    limits: {
      maxConcurrent: 3,
      maxDaily: 50,
      timeLimitMinutes: 60,
      maxUnattendedRounds: 10,
    },
    paused: false,
    mainSessionId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

function makeRequest(
  id: string,
  toolKind: ToolEntry['toolKind'],
  locations: string[] = [],
  extra: Partial<PermissionRequest> = {},
): PermissionRequest {
  const entry: ToolEntry = {
    kind: 'tool',
    id,
    title: `${toolKind} ${id}`,
    toolKind,
    status: 'pending',
    content: [],
    locations: locations.map((p) => ({ path: p })),
    permission: null,
    permissionResult: null,
  }
  return {
    toolCallId: `call-${id}`,
    toolEntryId: id,
    options: [
      { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
    ],
    output: { patches: [{ op: 'entry.add', entry }], effects: [] },
    ...extra,
  }
}

interface HarnessOptions {
  initialModes?: Partial<Record<AgentId, ConfigOption[]>>
  botWorkHasFullAccess?: SessionManagerDeps['botWorkHasFullAccess']
  botReadRoots?: SessionManagerDeps['botReadRoots']
  botWriteRoots?: SessionManagerDeps['botWriteRoots']
  botChatCeiling?: SessionManagerDeps['botChatCeiling']
  botTurnCeiling?: SessionManagerDeps['botTurnCeiling']
  botHasMcpToolGrant?: SessionManagerDeps['botHasMcpToolGrant']
  strictPermissions?: boolean
  botWorkPermissionRequested?: SessionManagerDeps['botWorkPermissionRequested']
  botWorkPermissionSettled?: SessionManagerDeps['botWorkPermissionSettled']
  seedRecords?: SessionRecord[]
}

async function launch(options: HarnessOptions = {}) {
  const targets = new Map<string, SessionTarget>()
  const sessionConfigs = new Map<string, ConfigOption[]>()
  const ends = new Map<string, () => void>()
  const prompts: Array<{ sessionId: string; text: string }> = []
  let seq = 0

  const defaultConfigFor = (agentId: AgentId, fullAccess?: boolean): ConfigOption[] => {
    const custom = options.initialModes?.[agentId]
    if (custom) return custom.map((o) => ({ ...o }))
    if (agentId === 'claude-code') {
      return [modeOption(CLAUDE_MODES, fullAccess ? 'bypassPermissions' : 'default')]
    }
    if (agentId === 'antigravity') {
      return [modeOption(AGY_MODES, fullAccess ? ANTIGRAVITY_FULL_ACCESS : 'default')]
    }
    return []
  }

  const makeConnection = (agentId: AgentId) => ({
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (id: string, target: SessionTarget) => targets.set(id, target),
    unregister: (id: string) => targets.delete(id),
    newSession: async (_cwd: string, opts?: { fullAccess?: boolean }) => {
      const sessionId = `acp-${agentId}-${++seq}`
      const config = defaultConfigFor(agentId, opts?.fullAccess)
      sessionConfigs.set(sessionId, config)
      return { sessionId, config, commands: [] }
    },
    resumeSession: async (sessionId: string) => ({
      config: sessionConfigs.get(sessionId) ?? defaultConfigFor(agentId),
      commands: [],
    }),
    setConfigOption: async (sessionId: string, optionId: string, value: string | boolean) => {
      const prev = sessionConfigs.get(sessionId) ?? defaultConfigFor(agentId)
      const next = prev.map((opt) => (opt.id === optionId ? { ...opt, value } : opt))
      sessionConfigs.set(sessionId, next)
      return next
    },
    reopen: () => {},
    closeSession: async () => {},
    deleteSession: async () => {},
    cancel: async (sessionId: string) => {
      ends.get(sessionId)?.()
    },
    prompt: (sessionId: string, blocks: PromptBlock[]) =>
      new Promise((resolve) => {
        const text = blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
        prompts.push({ sessionId, text })
        ends.set(sessionId, () => {
          ends.delete(sessionId)
          resolve({ stopReason: 'end_turn', tokens: null, models: [] })
        })
      }),
  })

  const runtimes = new Map<
    AgentId,
    {
      agentId: AgentId
      init: { capabilities: { resumeSession: boolean; closeSession: boolean }; agentInfo: null }
      connection: ReturnType<typeof makeConnection>
    }
  >()
  const runtimeOf = (agentId: AgentId) => {
    let rt = runtimes.get(agentId)
    if (!rt) {
      rt = {
        agentId,
        init: { capabilities: { resumeSession: true, closeSession: true }, agentInfo: null },
        connection: makeConnection(agentId),
      }
      runtimes.set(agentId, rt)
    }
    return rt
  }

  const agents = {
    has: () => true,
    name: (id: AgentId) => id,
    isDisabled: () => false,
    assertEnabled: () => {},
    signedIn: () => {},
    offersFullAccess: () => true,
    status: () => ({
      state: 'ready',
      capabilities: { resumeSession: true, closeSession: true, prompt: {} },
      limits: [],
    }),
    runtime: (id: AgentId) => runtimeOf(id),
    ensureReady: async (id: AgentId) => runtimeOf(id),
    whileOpening: (_id: string, start: Promise<unknown>) => start,
    runningConfig: () => null,
    environmentConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_id: string, config: unknown) => config,
    context: () => false,
    contextEstimates: () => false,
    usesRouter: () => false,
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager

  const log = () => {}
  if (options.seedRecords && options.seedRecords.length > 0) {
    const store = sessionsFile(dir, log)
    store.save({ version: 1, sessions: options.seedRecords })
    await store.flush()
  }
  const threads = new ThreadStore({
    file: path.join(dir, `threads-${Math.random().toString(36).slice(2)}.db`),
    createWorker: (data) => inThreadWorker(data),
    log,
  })
  const projectsList = [
    { path: repo, name: 'repo', addedAt: 1, lastOpenedAt: 1 },
    { path: extraDir, name: 'extra', addedAt: 1, lastOpenedAt: 1 },
  ]
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => projectsList,
      find: (p: string) => projectsList.find((item) => item.path === p) ?? null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, log),
    returned: returnedFile(dir, log),
    portOpen: () => false,
    threads,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () =>
      ({
        strictPermissions: options.strictPermissions ?? false,
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
    routine: {
      current: {
        sessionCreated: () => {},
        turnStarted: () => {},
        waiting: () => {},
        turnEnded: () => {},
        sessionGone: () => {},
      },
    },
    task: {
      current: {
        sessionCreated: () => {},
        turnStarted: () => {},
        waiting: () => {},
        turnEnded: () => {},
        sessionGone: () => {},
        working: () => true,
        turnLimit: () => {},
      },
    },
    ...(options.botWorkPermissionRequested
      ? { botWorkPermissionRequested: options.botWorkPermissionRequested }
      : {}),
    ...(options.botWorkPermissionSettled
      ? { botWorkPermissionSettled: options.botWorkPermissionSettled }
      : {}),
    ...(options.botWorkHasFullAccess ? { botWorkHasFullAccess: options.botWorkHasFullAccess } : {}),
    ...(options.botReadRoots ? { botReadRoots: options.botReadRoots } : {}),
    ...(options.botWriteRoots ? { botWriteRoots: options.botWriteRoots } : {}),
    ...(options.botChatCeiling ? { botChatCeiling: options.botChatCeiling } : {}),
    ...(options.botTurnCeiling ? { botTurnCeiling: options.botTurnCeiling } : {}),
    ...(options.botHasMcpToolGrant ? { botHasMcpToolGrant: options.botHasMcpToolGrant } : {}),
  })
  await sessions.load()

  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    for (const end of [...ends.values()]) end()
    sessions.shutdown()
    await sessions.flush()
    await threads.close()
  }
  stops.push(stop)

  const targetOf = async (sessionId: string): Promise<SessionTarget> => {
    const acpId = (await sessions.open(sessionId)).session.acpSessionId!
    await expect.poll(() => targets.has(acpId)).toBe(true)
    return targets.get(acpId)!
  }

  /** Returns the immediate auto-allow answer, or 'waits' when a confirmation card is shown. */
  const askOnce = async (
    sessionId: string,
    request: PermissionRequest,
  ): Promise<PermissionAnswer | 'waits'> => {
    const target = await targetOf(sessionId)
    const abort = new AbortController()
    let settled: PermissionAnswer | null = null
    const promise = target.requestPermission(request, abort.signal).then(
      (answer) => {
        if (!abort.signal.aborted) settled = answer
      },
      () => {},
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    const waiting = (await sessions.requests(sessionId)).entries.some(
      (entry) => entry.id === request.toolEntryId,
    )
    abort.abort(new Error('cleanup'))
    await promise
    return waiting || settled === null ? 'waits' : settled
  }

  const endTurnOf = async (sessionId: string) => {
    const acpId = (await sessions.open(sessionId)).session.acpSessionId!
    ends.get(acpId)?.()
  }

  return { sessions, targets, targetOf, askOnce, endTurnOf, ends, prompts }
}

const fromBotOwner = (level: BotGrantLevel = 'full'): FromSession => ({
  sessionId: 'bot-chat-1',
  title: 'Dev Bot',
  report: false,
  turnOrigin: 'owner',
  bot: { id: 'bot-1', name: 'Dev Bot', level },
})

describe('mustAsk vs askedByPlugin across permission auto-allow gates', () => {
  it('isPlainToolGate (isSessionFullAccess): allows mustAsk and blocks askedByPlugin', async () => {
    const h = await launch({
      initialModes: { 'claude-code': [modeOption(CLAUDE_MODES, 'bypassPermissions')] },
    })
    const { id } = await h.sessions.create({ agentId: 'claude-code', projectPath: repo })
    void h.sessions.prompt(id, [{ type: 'text', text: 'Run work' }])
    await expect.poll(() => h.sessions.summary(id).status).toBe('running')

    expect(
      await h.askOnce(
        id,
        makeRequest('full-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
      ),
    ).toEqual({ optionId: 'allow-once' })
    expect(
      await h.askOnce(
        id,
        makeRequest('full-plugin', 'edit', [path.join(repo, 'a.ts')], {
          mustAsk: true,
          askedByPlugin: true,
        }),
      ),
    ).toBe('waits')
    expect(
      await h.askOnce(
        id,
        makeRequest('full-plugin-only', 'edit', [path.join(repo, 'a.ts')], {
          askedByPlugin: true,
        }),
      ),
    ).toBe('waits')
  })

  it('isPlainToolGate (botFullAccess): allows mustAsk and blocks askedByPlugin', async () => {
    const h = await launch({ botWorkHasFullAccess: () => true })
    const { sessionId } = await h.sessions.createBotWorkSession({
      projectPath: repo,
      agentId: 'antigravity',
      model: null,
      prompt: 'Do work',
      title: 'Work',
      level: 'full',
      worktree: false,
      bot: {
        botId: 'bot-1',
        botName: 'Dev Bot',
        botHandle: 'dev',
        role: 'work',
        sourceKind: 'main',
        requestId: 'req-1',
      },
      from: fromBotOwner('full'),
    })
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')

    expect(
      await h.askOnce(
        sessionId,
        makeRequest('agy-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
      ),
    ).toEqual({ optionId: 'allow-once' })
    expect(
      await h.askOnce(
        sessionId,
        makeRequest('agy-plugin', 'edit', [path.join(repo, 'a.ts')], {
          mustAsk: true,
          askedByPlugin: true,
        }),
      ),
    ).toBe('waits')
  })

  it('allowPendingForFullAccess: allows mustAsk and keeps askedByPlugin waiting', async () => {
    const h = await launch()
    const { id } = await h.sessions.create({ agentId: 'claude-code', projectPath: repo })
    void h.sessions.prompt(id, [{ type: 'text', text: 'Run work' }])
    await expect.poll(() => h.sessions.summary(id).status).toBe('running')

    const target = await h.targetOf(id)
    const abort = new AbortController()
    const mustAskPromise = target.requestPermission(
      makeRequest('pending-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
      abort.signal,
    )
    const pluginBothPromise = target.requestPermission(
      makeRequest('pending-plugin-both', 'edit', [path.join(repo, 'b.ts')], {
        mustAsk: true,
        askedByPlugin: true,
      }),
      abort.signal,
    )
    const pluginOnlyPromise = target.requestPermission(
      makeRequest('pending-plugin-only', 'edit', [path.join(repo, 'c.ts')], {
        askedByPlugin: true,
      }),
      abort.signal,
    )
    mustAskPromise.catch(() => {})
    pluginBothPromise.catch(() => {})
    pluginOnlyPromise.catch(() => {})

    await expect.poll(() => h.sessions.summary(id).permissionCount).toBe(3)

    await h.sessions.setConfigOption(id, 'mode', 'bypassPermissions')

    await expect(mustAskPromise).resolves.toEqual({ optionId: 'allow-once' })
    const remaining = (await h.sessions.requests(id)).entries.map((entry) => entry.id)
    expect(remaining).toEqual(['pending-plugin-both', 'pending-plugin-only'])

    abort.abort(new Error('cleanup'))
    await Promise.allSettled([pluginBothPromise, pluginOnlyPromise])
  })

  it('remoteFullAccessRequests: includes mustAsk and excludes askedByPlugin', async () => {
    const h = await launch({ botWorkHasFullAccess: () => true })
    const { sessionId } = await h.sessions.createBotWorkSession({
      projectPath: repo,
      agentId: 'antigravity',
      model: null,
      prompt: 'Remote work',
      title: 'Remote work',
      level: 'full',
      worktree: false,
      bot: {
        botId: 'bot-1',
        botName: 'Dev Bot',
        botHandle: 'dev',
        role: 'work',
        sourceKind: 'main',
        requestId: 'req-remote',
        homeHostId: 'home-host',
      },
      from: fromBotOwner('full'),
    })
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')

    const target = await h.targetOf(sessionId)
    const abort = new AbortController()
    const asks = [
      target.requestPermission(
        makeRequest('remote-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
        abort.signal,
      ),
      target.requestPermission(
        makeRequest('remote-plugin-both', 'edit', [path.join(repo, 'b.ts')], {
          mustAsk: true,
          askedByPlugin: true,
        }),
        abort.signal,
      ),
      target.requestPermission(
        makeRequest('remote-plugin-only', 'edit', [path.join(repo, 'c.ts')], {
          askedByPlugin: true,
        }),
        abort.signal,
      ),
    ]
    for (const p of asks) p.catch(() => {})

    try {
      await expect.poll(() => h.sessions.summary(sessionId).permissionCount).toBe(3)
      const { entries, fullAccess } = await h.sessions.requests(sessionId)
      const mustEntry = entries.find((e) => e.id === 'remote-must') as ToolEntry
      expect(fullAccess).toEqual([mustEntry.permission!.requestId])
    } finally {
      abort.abort(new Error('cleanup'))
      await Promise.allSettled(asks)
    }
  })

  it('routineAnswer (scoped run): blocks mustAsk and askedByPlugin', async () => {
    const h = await launch()
    const run = await h.sessions.createRun({
      agentId: 'claude-code',
      projectPath: repo,
      options: {},
      prompt: 'Scheduled check',
      title: 'Check',
      routine: { routineId: 'r-1', runId: 'run-1', trigger: 'manual', scheduledFor: null },
      scope: { level: 'edit', web: false },
      mode: 'default',
    })
    await expect.poll(() => h.sessions.summary(run.id).status).toBe('running')

    expect(
      await h.askOnce(run.id, makeRequest('rt-plain', 'edit', [path.join(repo, 'a.ts')])),
    ).toEqual({ optionId: 'allow-once' })
    expect(
      await h.askOnce(
        run.id,
        makeRequest('rt-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
      ),
    ).toBe('waits')
    expect(
      await h.askOnce(
        run.id,
        makeRequest('rt-plugin', 'edit', [path.join(repo, 'a.ts')], { askedByPlugin: true }),
      ),
    ).toBe('waits')
  })

  it('standalone routine: readRoots block mustAsk, full access only askedByPlugin', async () => {
    const h = await launch()
    const run = await h.sessions.createRun({
      agentId: 'claude-code',
      projectPath: repo,
      options: {},
      prompt: 'Read extra docs',
      title: 'Read docs',
      routine: { routineId: 'r-2', runId: 'run-2', trigger: 'manual', scheduledFor: null },
      scope: { level: 'read', web: false },
      readRoots: [extraDir],
      mode: 'auto',
      permissionMode: 'auto',
    })
    await expect.poll(() => h.sessions.summary(run.id).status).toBe('running')

    const extraFile = path.join(extraDir, 'doc.md')
    expect(await h.askOnce(run.id, makeRequest('rr-plain', 'read', [extraFile]))).toEqual({
      optionId: 'allow-once',
    })
    expect(
      await h.askOnce(run.id, makeRequest('rr-must', 'read', [extraFile], { mustAsk: true })),
    ).toBe('waits')
    expect(
      await h.askOnce(
        run.id,
        makeRequest('rr-plugin', 'read', [extraFile], { askedByPlugin: true }),
      ),
    ).toBe('waits')

    // Full access asks nothing by itself, the agent's own ask rules included; a plugin still does.
    const fullRun = await h.sessions.createRun({
      agentId: 'claude-code',
      projectPath: repo,
      options: {},
      prompt: 'Read outside in full access',
      title: 'Read outside',
      routine: { routineId: 'r-2b', runId: 'run-2b', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: true },
      mode: 'bypassPermissions',
      permissionMode: 'full-access',
    })
    await expect.poll(() => h.sessions.summary(fullRun.id).status).toBe('running')
    const outsideFile = path.join(dir, 'other.txt')
    const frMust = makeRequest('fr-must', 'read', [outsideFile], { mustAsk: true })
    const frPlugin = makeRequest('fr-plugin', 'read', [outsideFile], { askedByPlugin: true })
    expect(await h.askOnce(fullRun.id, makeRequest('fr-plain', 'read', [outsideFile]))).toEqual({
      optionId: 'allow-once',
    })
    expect(await h.askOnce(fullRun.id, frMust)).toEqual({ optionId: 'allow-once' })
    expect(await h.askOnce(fullRun.id, frPlugin)).toBe('waits')
  })

  it.each([
    ["passes in a Bot's with full access", true, 'antigravity', ANTIGRAVITY_FULL_ACCESS],
    ["passes in a Bot's with full access", true, 'claude-code', 'bypassPermissions'],
    ["waits in a Bot's held to commands", true, 'antigravity', 'default'],
    ['waits in one held to commands', false, 'antigravity', 'default'],
  ] as const)('routine runs: mustAsk %s', async (_name, bot, agentId, mode) => {
    const full = mode !== 'default'
    const h = await launch()
    const run = await h.sessions.createRun({
      agentId,
      projectPath: repo,
      options: {},
      prompt: 'Nightly check',
      title: 'Nightly',
      routine: { routineId: 'r-9', runId: 'run-9', trigger: 'schedule', scheduledFor: null },
      scope: { level: 'commands', web: true },
      mode,
      ...(full ? { permissionMode: 'full-access' as const } : {}),
      ...(bot
        ? {
            bot: {
              botId: 'bot-1',
              botName: 'Dev Bot',
              botHandle: 'dev',
              role: 'work' as const,
              sourceKind: 'routine' as const,
            },
          }
        : {}),
    })
    await expect.poll(() => h.sessions.summary(run.id).status).toBe('running')
    const told = async (extra: Partial<PermissionRequest>) => {
      const answers: unknown[] = []
      for (const [toolKind, location] of [
        ['read', path.join(repo, 'a.ts')],
        ['edit', path.join(repo, 'a.ts')],
        ['execute', undefined],
      ] as const) {
        const id = `${toolKind}-${Object.keys(extra).join('-')}`
        const request = makeRequest(id, toolKind, location ? [location] : [], extra)
        const [patch] = request.output.patches
        if (patch?.op === 'entry.add' && patch.entry.kind === 'tool' && !location) {
          patch.entry.rawInput = 'npm test'
        }
        answers.push(await h.askOnce(run.id, request))
      }
      return answers
    }
    if (full) expect(await told({})).toEqual(Array(3).fill({ optionId: 'allow-once' }))
    const destructive = await told({ risk: 'destructive' })
    if (bot) expect(destructive).toEqual(Array(3).fill('waits'))
    else expect(destructive[2]).toEqual({ optionId: 'allow-once' })
    const answer = full ? { optionId: 'allow-once' } : 'waits'
    expect(await told({ mustAsk: true })).toEqual(Array(3).fill(answer))
    expect(await told({ askedByPlugin: true })).toEqual(Array(3).fill('waits'))
  })

  it('Bot extraRoots (native mode): blocks both mustAsk and askedByPlugin', async () => {
    const h = await launch({
      botReadRoots: () => [extraDir],
    })
    const { sessionId } = await h.sessions.createBotMainSession({
      bot: makeBot(),
      workspaceDir: repo,
      workspaceScoped: false,
      chatId: 'chat-main',
      level: 'commands',
      title: 'Personal Bot',
    })
    void h.sessions.prompt(sessionId, [{ type: 'text', text: 'Read extra' }])
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')

    const extraFile = path.join(extraDir, 'notes.md')
    expect(await h.askOnce(sessionId, makeRequest('er-plain', 'read', [extraFile]))).toEqual({
      optionId: 'allow-once',
    })
    expect(
      await h.askOnce(sessionId, makeRequest('er-must', 'read', [extraFile], { mustAsk: true })),
    ).toBe('waits')
    expect(
      await h.askOnce(
        sessionId,
        makeRequest('er-plugin', 'read', [extraFile], { askedByPlugin: true }),
      ),
    ).toBe('waits')
  })

  it('hasPolicyGate / stepAnswer: blocks mustAsk and askedByPlugin', async () => {
    const h = await launch()
    const step = await h.sessions.createStep({
      agentId: 'opencode',
      projectPath: repo,
      worktree: null,
      prepare: false,
      options: {},
      permission: { source: 'explicit', level: 'accept-edits' },
      prompt: 'Edit file',
      title: 'Step 1',
      task: { taskId: 'task-1', stepId: 'step-1', roundId: 'round-1', stepName: 'Edit' },
    })
    await expect.poll(() => h.sessions.summary(step.id).status).toBe('running')

    expect(
      await h.askOnce(step.id, makeRequest('st-plain', 'edit', [path.join(repo, 'a.ts')])),
    ).toEqual({ optionId: 'allow-once' })
    expect(
      await h.askOnce(
        step.id,
        makeRequest('st-must', 'edit', [path.join(repo, 'a.ts')], { mustAsk: true }),
      ),
    ).toBe('waits')
    expect(
      await h.askOnce(
        step.id,
        makeRequest('st-plugin', 'edit', [path.join(repo, 'a.ts')], { askedByPlugin: true }),
      ),
    ).toBe('waits')
  })

  it('session gate pending/incoming: block mustAsk and askedByPlugin', async () => {
    const h = await launch()
    const step = await h.sessions.createStep({
      agentId: 'pi',
      projectPath: repo,
      worktree: null,
      prepare: false,
      options: {},
      permission: { source: 'explicit', level: 'ask' },
      prompt: 'Ask step',
      title: 'Pi step',
      task: { taskId: 'task-2', stepId: 'step-2', roundId: 'round-2', stepName: 'Ask' },
    })
    await expect.poll(() => h.sessions.summary(step.id).status).toBe('running')

    const target = await h.targetOf(step.id)
    const abort = new AbortController()
    const plain1 = target.requestPermission(
      makeRequest('sg-plain-1', 'edit', [path.join(repo, '1.ts')], { risk: 'safe' }),
      abort.signal,
    )
    const plain2 = target.requestPermission(
      makeRequest('sg-plain-2', 'edit', [path.join(repo, '2.ts')], { risk: 'safe' }),
      abort.signal,
    )
    const mustAskPending = target.requestPermission(
      makeRequest('sg-must', 'edit', [path.join(repo, '3.ts')], { risk: 'safe', mustAsk: true }),
      abort.signal,
    )
    const pluginBothPending = target.requestPermission(
      makeRequest('sg-plugin-both', 'edit', [path.join(repo, '4.ts')], {
        risk: 'safe',
        mustAsk: true,
        askedByPlugin: true,
      }),
      abort.signal,
    )
    const pluginOnlyPending = target.requestPermission(
      makeRequest('sg-plugin-only', 'edit', [path.join(repo, '5.ts')], {
        risk: 'safe',
        askedByPlugin: true,
      }),
      abort.signal,
    )
    for (const p of [plain1, plain2, mustAskPending, pluginBothPending, pluginOnlyPending]) {
      p.catch(() => {})
    }

    try {
      await expect.poll(() => h.sessions.summary(step.id).permissionCount).toBe(5)
      const { entries } = await h.sessions.requests(step.id)
      const first = entries.find((e) => e.id === 'sg-plain-1') as ToolEntry
      const firstOptions = first.permission?.options ?? []
      expect(firstOptions.some((o) => o.id === KETTU_ALLOW_SESSION_OPTION_ID)).toBe(true)

      await h.sessions.respond(step.id, first.permission!.requestId, {
        optionId: KETTU_ALLOW_SESSION_OPTION_ID,
      })

      await expect(plain1).resolves.toEqual({ optionId: 'allow-once' })
      await expect(plain2).resolves.toEqual({ optionId: 'allow-once' })

      const remaining = (await h.sessions.requests(step.id)).entries.map((entry) => entry.id)
      expect(remaining).toEqual(['sg-must', 'sg-plugin-both', 'sg-plugin-only'])

      // After sessionAlwaysAllow is enabled, new requests still obey mustAsk and askedByPlugin.
      expect(
        await h.askOnce(
          step.id,
          makeRequest('sg-after-plain', 'edit', [path.join(repo, '6.ts')], { risk: 'safe' }),
        ),
      ).toEqual({ optionId: 'allow-once' })
      expect(
        await h.askOnce(
          step.id,
          makeRequest('sg-after-must', 'edit', [path.join(repo, '7.ts')], {
            risk: 'safe',
            mustAsk: true,
          }),
        ),
      ).toBe('waits')
      expect(
        await h.askOnce(
          step.id,
          makeRequest('sg-after-plugin-only', 'edit', [path.join(repo, '8.ts')], {
            risk: 'safe',
            askedByPlugin: true,
          }),
        ),
      ).toBe('waits')
    } finally {
      abort.abort(new Error('cleanup'))
      await Promise.allSettled([mustAskPending, pluginBothPending, pluginOnlyPending])
    }
  })
})

describe('persistent Bot MCP grant under read-only outside turns and plan mode', () => {
  const makeMcpRequest = (id: string): PermissionRequest =>
    makeRequest(id, 'execute', [], {
      mcpTool: { server: 'github', tool: 'delete_issue' },
    })

  const createBotMain = async (
    h: Awaited<ReturnType<typeof launch>>,
    opts: { outside: boolean; level: BotGrantLevel },
  ) => {
    const { sessionId } = await h.sessions.createBotMainSession({
      bot: makeBot(),
      workspaceDir: repo,
      workspaceScoped: false,
      chatId: opts.outside ? 'chat-group' : 'chat-owner',
      level: opts.level,
      ...(opts.outside ? { outside: true as const } : {}),
      title: opts.outside ? 'Group Bot Chat' : 'Personal Bot Chat',
    })
    return sessionId
  }

  it('prompts on a read-only outside turn despite a persistent Bot MCP grant', async () => {
    const h = await launch({
      botChatCeiling: () => 'full',
      botHasMcpToolGrant: (_botId, server, tool) => server === 'github' && tool === 'delete_issue',
      strictPermissions: true,
    })
    const sessionId = await createBotMain(h, { outside: true, level: 'full' })
    await h.sessions.queue(
      sessionId,
      [{ type: 'text', text: 'Delete issue 42' }],
      undefined,
      undefined,
      undefined,
      {
        channel: {
          channelKey: 'plugin:chat:main',
          title: 'Chat',
          chatTitle: 'Team',
          access: 'ask',
          role: 'guest',
        },
        source: 'channel',
      },
    )
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')
    expect(h.sessions.turnLevel(sessionId)).toBe('read')

    expect(await h.askOnce(sessionId, makeMcpRequest('mcp-read-only'))).toBe('waits')
  })

  it('still allows a persistent Bot MCP grant during a write-level outside turn', async () => {
    const h = await launch({
      botChatCeiling: () => 'write',
      botTurnCeiling: () => 'write',
      botHasMcpToolGrant: (_botId, server, tool) => server === 'github' && tool === 'delete_issue',
      strictPermissions: true,
    })
    const sessionId = await createBotMain(h, { outside: true, level: 'write' })
    await h.sessions.queue(
      sessionId,
      [{ type: 'text', text: 'Update issue 42' }],
      undefined,
      undefined,
      undefined,
      {
        channel: {
          channelKey: 'plugin:chat:main',
          title: 'Chat',
          chatTitle: 'Team',
          access: 'act',
          role: 'member',
        },
        source: 'channel',
      },
    )
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')
    expect(h.sessions.turnLevel(sessionId)).toBe('write')

    expect(await h.askOnce(sessionId, makeMcpRequest('mcp-write-outside'))).toEqual({
      optionId: 'allow-once',
    })
  })

  it('allows persistent Bot MCP grant on owner turn and prompts in plan mode', async () => {
    const h = await launch({
      botHasMcpToolGrant: (_botId, server, tool) => server === 'github' && tool === 'delete_issue',
      strictPermissions: true,
    })
    const sessionId = await createBotMain(h, { outside: false, level: 'commands' })
    void h.sessions.prompt(sessionId, [{ type: 'text', text: 'Clean up issue' }])
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')

    expect(await h.askOnce(sessionId, makeMcpRequest('mcp-owner-normal'))).toEqual({
      optionId: 'allow-once',
    })

    await h.endTurnOf(sessionId)
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('ready')

    await h.sessions.setConfigOption(sessionId, 'mode', 'plan')
    void h.sessions.prompt(sessionId, [{ type: 'text', text: 'Plan only' }])
    await expect.poll(() => h.sessions.summary(sessionId).status).toBe('running')

    expect(await h.askOnce(sessionId, makeMcpRequest('mcp-owner-plan'))).toBe('waits')
  })
})

describe('sessionAlwaysAllow widens levelNow and pauses queued outside prompts', () => {
  const makeRecord = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: repo,
    title: id,
    createdAt: 100,
    updatedAt: 200,
    lastViewedAt: null,
    parentId: null,
    origin: 'bot_work',
    description: null,
    branch: null,
    config: { mode: 'default' },
    bot: { botId: 'bot-1', role: 'work', sourceKind: 'channel' },
    botWorkPermission: { level: 'read' },
    ...over,
  })

  const outsideReadFrom: FromSession = {
    sessionId: 'other-outside',
    title: 'Outside',
    report: false,
    outside: true,
    ceiling: 'read',
    access: 'ask',
  }

  it('withdraws the old Bot card before asking about a changed command', async () => {
    const events: string[] = []
    const id = 'bot-command'
    const h = await launch({
      seedRecords: [makeRecord(id)],
      botWorkPermissionRequested: (request) => events.push(request.requestId),
      botWorkPermissionSettled: (_, key, result) => events.push(key + '-' + String(result)),
    })
    void h.sessions.prompt(id, [{ type: 'text', text: 'Review' }])
    await expect.poll(() => h.sessions.summary(id).status).toBe('running')
    const target = await h.targetOf(id)
    const request = makeRequest('exec', 'execute', [], { mustAsk: true })
    const first = request.output.patches[0]!
    if (first.op !== 'entry.add' || first.entry.kind !== 'tool') throw new Error('Missing command')
    first.entry.rawInput = 'pwd'
    const answer = target.requestPermission(request, new AbortController().signal)
    await expect.poll(() => events.length).toBe(1)
    const old = events[0]!
    target.apply({
      patches: [{ op: 'entry.update', id: 'exec', changes: { rawInput: 'ls' } }],
      effects: [],
    })
    expect(events).toEqual([old, old + '-withdrawn', expect.any(String)])
    expect(events[2]).not.toBe(old)
    await expect(h.sessions.respondFromBot(id, old, { optionId: 'allow-once' })).rejects.toThrow()
    await h.sessions.respondFromBot(id, events[2]!, { optionId: 'allow-once' })
    expect(await answer).toEqual({ optionId: 'allow-once' })
  })

  it('reports full workLevel and refuses outside messages with sessionAlwaysAllow', async () => {
    const h = await launch({
      seedRecords: [makeRecord('w-always', { sessionAlwaysAllow: true })],
    })
    expect(await h.sessions.workLevel('w-always')).toBe('full')
    await expect(
      h.sessions.queue(
        'w-always',
        [{ type: 'text', text: 'Outside payload' }],
        undefined,
        undefined,
        undefined,
        { source: 'session', from: outsideReadFrom },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.prompts).toEqual([])
  })

  it('leaves queued outside prompts to the user after clicking session always-allow', async () => {
    const h = await launch({
      seedRecords: [
        makeRecord('bot-parent'),
        {
          id: 'pi-child',
          agentId: 'pi',
          acpSessionId: 'acp-pi-child',
          projectPath: repo,
          title: 'Pi child',
          createdAt: 100,
          updatedAt: 200,
          lastViewedAt: null,
          parentId: null,
          startedBy: 'bot-parent',
          origin: 'user',
          description: null,
          branch: null,
          config: {},
          permissionPolicy: { source: 'explicit', level: 'ask' },
        },
      ],
    })

    expect(await h.sessions.workLevel('pi-child')).toBe('read')

    void h.sessions.prompt('pi-child', [{ type: 'text', text: 'First owner step' }])
    await expect.poll(() => h.sessions.summary('pi-child').status).toBe('running')

    const target = await h.targetOf('pi-child')
    const abort = new AbortController()
    const askPromise = target.requestPermission(
      makeRequest('gate-1', 'edit', [path.join(repo, 'a.ts')], { risk: 'safe' }),
      abort.signal,
    )
    askPromise.catch(() => {})
    await expect.poll(() => h.sessions.summary('pi-child').status).toBe('awaiting_permission')

    // Enqueue an outside read-level message while the session is still at read level.
    await h.sessions.sendFromTool('pi-child', 'Queued outside msg', outsideReadFrom, false)

    const { entries } = await h.sessions.requests('pi-child')
    const gateEntry = entries.find((e) => e.id === 'gate-1') as ToolEntry
    const gateOptions = gateEntry.permission?.options ?? []
    expect(gateOptions.some((o) => o.id === KETTU_ALLOW_SESSION_OPTION_ID)).toBe(true)

    await h.sessions.respond('pi-child', gateEntry.permission!.requestId, {
      optionId: KETTU_ALLOW_SESSION_OPTION_ID,
    })
    await expect(askPromise).resolves.toEqual({ optionId: 'allow-once' })

    const hasOutsideQueued = (
      queue: Awaited<ReturnType<typeof h.sessions.open>>['session']['queue'],
    ) =>
      queue.some((item) =>
        item.content.some((p) => p.type === 'text' && p.text.includes('Queued outside msg')),
      )

    expect(await h.sessions.workLevel('pi-child')).toBe('full')
    const immediatelyAfter = await h.sessions.open('pi-child')
    expect(hasOutsideQueued(immediatelyAfter.session.queue)).toBe(true)

    // Finish the running turn and verify the outside message stays paused in the user queue.
    await h.endTurnOf('pi-child')
    await expect.poll(() => h.sessions.summary('pi-child').status).toBe('ready')
    await new Promise((resolve) => setTimeout(resolve, 40))

    const view = await h.sessions.open('pi-child')
    expect(view.session.queuePaused).toBe(true)
    expect(hasOutsideQueued(view.session.queue)).toBe(true)
    expect(h.prompts.some((item) => item.text.includes('Queued outside msg'))).toBe(false)

    // Further outside messages at read level are refused.
    await expect(
      h.sessions.sendFromTool('pi-child', 'Another outside msg', outsideReadFrom, false),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('allows outside messages into a Bot work session without sessionAlwaysAllow', async () => {
    const h = await launch({
      seedRecords: [makeRecord('w-normal')],
    })
    expect(await h.sessions.workLevel('w-normal')).toBe('read')

    await h.sessions.queue(
      'w-normal',
      [{ type: 'text', text: 'Allowed outside payload' }],
      undefined,
      undefined,
      undefined,
      { source: 'session', from: outsideReadFrom },
    )
    await expect.poll(() => h.prompts.length).toBe(1)
    expect(h.prompts[0]?.text).toContain('Allowed outside payload')
  })
})
