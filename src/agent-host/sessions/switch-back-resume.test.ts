import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeProviderModelChoice, type AgentProvidersConfig } from '@shared/agent-providers'
import type { ModelProvider, ProviderProtocol } from '@shared/providers'
import type { AgentId, ConfigOption } from '@shared/thread'
import type { AgentManager } from '../agents'
import { configBackupsLedgerFile, SealedConfigBackups } from '../config-backup'
import {
  AgentRequestError,
  type AgentConnection,
  type HistoryMessage,
  type PromptBlock,
  type PromptResult,
  type SessionOptions,
  type SessionSetup,
  type SessionTarget,
} from '../connection'
import { Diagnostics } from '../diagnostics'
import { claudeOutside, type OutsideReader } from '../outside-sessions'
import type { Projects } from '../projects'
import { AgentProviderManager } from '../providers/manager'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { sameEarlierProvider } from './provider-line'
import type { SessionEvents, SessionRoles } from './deps'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'

const tempDirs: string[] = []
const managers: SessionManager[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeProvider(
  id: string,
  name: string,
  endpoints: ModelProvider['endpoints'],
  models: ModelProvider['models'],
): ModelProvider {
  return {
    id,
    name,
    icon: 'openai',
    kind: 'custom',
    presetId: null,
    followPresetUpdates: false,
    endpoints,
    authKind: 'bearer',
    headers: {},
    isLocal: false,
    key: { set: true, last4: '4321' },
    currency: null,
    balanceSpec: null,
    balance: null,
    budget: null,
    models,
    status: { state: 'connected', checkedAt: 1, latencyMs: 10, error: null },
    createdAt: 1,
    updatedAt: 1,
  }
}

function makeModel(id: string, protocol?: ProviderProtocol): ModelProvider['models'][number] {
  return {
    id,
    name: id,
    contextWindow: 200_000,
    price: null,
    enabled: true,
    source: 'custom',
    ...(protocol ? { protocols: [protocol] } : {}),
  }
}

const CODEX_UUID_PREFIX = '019b1234-5678-7abc-8def-1234567890'

function codexThreadId(index: number): string {
  return `${CODEX_UUID_PREFIX}${String(index).padStart(2, '0')}`
}

async function writeCodexRolloutTurn(
  file: string,
  turn: number,
  userText: string,
  assistantText: string,
): Promise<void> {
  const lines = [
    JSON.stringify({
      timestamp: `2026-12-20T10:${String(turn).padStart(2, '0')}:00.000Z`,
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: userText }],
      },
    }),
    JSON.stringify({
      timestamp: `2026-12-20T10:${String(turn).padStart(2, '0')}:01.000Z`,
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: assistantText }],
      },
    }),
    JSON.stringify({
      timestamp: `2026-12-20T10:${String(turn).padStart(2, '0')}:02.000Z`,
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: `turn-${turn}` },
    }),
  ]
  await appendFile(file, `${lines.join('\n')}\n`, 'utf8')
}

interface CodexPromptRecord {
  sessionId: string
  text: string
  modelProvider: string | null
  model: string | null
}

interface ClaudePromptRecord {
  sessionId: string
  text: string
}

async function createSwitchBackHarness(params?: {
  providers?: ModelProvider[]
  codexConfig?: AgentProvidersConfig
  claudeConfig?: AgentProvidersConfig
  seedSessions?: (repoDir: string) => SessionRecord[]
  writeCodexRollouts?: boolean
  outside?: OutsideReader
  claudeCapabilities?: { loadSession: boolean; resumeSession: boolean }
  onCodexResume?: (sessionId: string, options: SessionOptions) => Promise<void>
  onClaudeLoad?: (sessionId: string, options: SessionOptions) => Promise<void>
  onClaudeResume?: (sessionId: string, options: SessionOptions) => Promise<void>
}) {
  const dir = await makeTempDir('kettu-1183-')
  const repoDir = path.join(dir, 'repo')
  const codexHomeDir = path.join(dir, 'codex-home')
  const rolloutDayDir = path.join(codexHomeDir, 'sessions', '2026', '12', '20')
  await mkdir(repoDir, { recursive: true })
  await mkdir(rolloutDayDir, { recursive: true })

  const providerA = makeProvider(
    'prov-a',
    'Provider A',
    { responses: 'https://prov-a.example.com/v1', chat: 'https://prov-a.example.com/chat/v1' },
    [
      makeModel('gpt-5-a', 'responses'),
      makeModel('gpt-5-a2', 'responses'),
      makeModel('gpt-5-chat'),
    ],
  )
  const providerB = makeProvider(
    'prov-b',
    'Provider B',
    { responses: 'https://prov-b.example.com/v1' },
    [makeModel('gpt-5-b', 'responses')],
  )
  const providers = params?.providers ?? [providerA, providerB]

  const persisted: Partial<Record<AgentId, AgentProvidersConfig>> = {
    codex: params?.codexConfig ?? {
      bindings: [
        { providerId: providerA.id, mainModel: 'gpt-5-a' },
        { providerId: providerB.id, mainModel: 'gpt-5-b' },
      ],
    },
    'claude-code': params?.claudeConfig ?? { bindings: [] },
  }
  const key = randomBytes(32)
  const agentProviders = new AgentProviderManager({
    agents: {
      harnessOf: (id) => (id === 'codex' ? 'codex' : id === 'claude-code' ? 'claude-code' : null),
      nameOf: (id) => (id === 'codex' ? 'Codex' : 'Claude Code'),
      envOf: () => ({}),
      configDirOf: () => null,
      listAgentIds: () => ['codex', 'claude-code'],
    },
    persistence: {
      read: (id) => persisted[id] ?? { bindings: [] },
      write: async (id, cfg) => {
        persisted[id] = cfg
      },
      readAll: () => ({ ...persisted }),
    },
    platform: 'darwin',
    home: dir,
    port: {
      listProviders: async () => providers,
      getProvider: async (id) => providers.find((p) => p.id === id) ?? null,
      getProviderSync: (id) => providers.find((p) => p.id === id) ?? null,
      listPresets: async () => [],
      readProviderKey: async (id) => `sk-${id}`,
      importProvider: async () => providers[0]!,
    },
    backups: new SealedConfigBackups({
      folder: path.join(dir, 'backups'),
      ledger: configBackupsLedgerFile(path.join(dir, 'backups.json'), () => {}),
      log: () => {},
      key: () => key,
    }),
  })

  const codexNewCalls: { sessionId: string; options: SessionOptions }[] = []
  const codexResumeCalls: { sessionId: string; options: SessionOptions }[] = []
  const codexSetOptionCalls: { sessionId: string; optionId: string; value: string | boolean }[] = []
  const codexInjected: { sessionId: string; messages: readonly HistoryMessage[] }[] = []
  const codexPrompts: CodexPromptRecord[] = []
  const codexTargets = new Map<string, SessionTarget>()
  const codexThreadState = new Map<
    string,
    { modelProvider: string | null; model: string; turnCount: number; rolloutFile?: string }
  >()

  const claudeNewCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudeResumeCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudeLoadCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudePrompts: ClaudePromptRecord[] = []
  const claudeTargets = new Map<string, SessionTarget>()

  const makeCodexConfig = (model: string): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'agent',
      choices: [
        { value: 'read-only', name: 'Read only' },
        { value: 'agent', name: 'Agent' },
      ],
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: model,
      choices: [
        { value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' },
        { value: 'gpt-5.4', name: 'GPT-5.4' },
        ...(model !== 'gpt-5.3-codex' && model !== 'gpt-5.4'
          ? [{ value: model, name: model }]
          : []),
      ],
    },
  ]

  const makeClaudeConfig = (model = 'claude-sonnet-4-6'): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'default',
      choices: [{ value: 'default', name: 'Default' }],
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: model,
      choices: [{ value: model, name: model }],
    },
  ]

  const rolloutPathFor = (sessionId: string): string =>
    path.join(rolloutDayDir, `rollout-2026-12-20T10-00-00-${sessionId}.jsonl`)

  const codexConnection: Partial<AgentConnection> = {
    isClosed: false,
    register: (sessionId, target) => {
      codexTargets.set(sessionId, target)
    },
    unregister: (sessionId, target) => {
      if (target && codexTargets.get(sessionId) !== target) return
      codexTargets.delete(sessionId)
    },
    reopen: () => {},
    closeSession: async () => {},
    newSession: async (_cwd, options = {}): Promise<SessionSetup & { sessionId: string }> => {
      const sessionId = codexThreadId(codexNewCalls.length + 1)
      const inline = options.providerLaunch?.codexThreadConfig
      const modelProvider = inline?.modelProvider ?? null
      const model = inline?.model ?? options.initialModel ?? 'gpt-5.3-codex'
      const rolloutFile = params?.writeCodexRollouts ? rolloutPathFor(sessionId) : undefined
      if (rolloutFile) {
        await writeFile(
          rolloutFile,
          `${JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: repoDir } })}\n`,
          'utf8',
        )
      }
      codexThreadState.set(sessionId, { modelProvider, model, turnCount: 0, rolloutFile })
      codexNewCalls.push({ sessionId, options })
      return {
        sessionId,
        config: makeCodexConfig(model),
        ...(modelProvider ? { modelProvider } : {}),
      }
    },
    resumeSession: async (sessionId, _cwd, options = {}): Promise<SessionSetup> => {
      codexResumeCalls.push({ sessionId, options })
      await params?.onCodexResume?.(sessionId, options)
      const existing = codexThreadState.get(sessionId)
      const inline = options.providerLaunch?.codexThreadConfig
      const requestedProvider = inline?.modelProvider ?? null
      if (existing && existing.modelProvider !== requestedProvider) {
        throw new AgentRequestError(
          'agent_error',
          `Cannot resume thread ${sessionId}: model provider changed from ${existing.modelProvider ?? 'openai'} to ${requestedProvider ?? 'openai'}`,
        )
      }
      const model = inline?.model ?? existing?.model ?? 'gpt-5.3-codex'
      if (existing) existing.model = model
      return {
        config: makeCodexConfig(model),
        ...(requestedProvider ? { modelProvider: requestedProvider } : {}),
      }
    },
    setConfigOption: async (sessionId, optionId, value) => {
      codexSetOptionCalls.push({ sessionId, optionId, value })
      const state = codexThreadState.get(sessionId)
      if (state && optionId === 'model' && typeof value === 'string') {
        state.model = value
      }
      return makeCodexConfig(state?.model ?? 'gpt-5.3-codex')
    },
    injectHistory: async (sessionId, messages) => {
      codexInjected.push({ sessionId, messages: [...messages] })
      return true
    },
    prompt: async (sessionId, blocks: readonly PromptBlock[]): Promise<PromptResult> => {
      const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
      const state = codexThreadState.get(sessionId)
      const reply = `Codex reply to: ${text}`
      if (state) {
        state.turnCount += 1
        if (state.rolloutFile) {
          await writeCodexRolloutTurn(state.rolloutFile, state.turnCount, text, reply)
        }
      }
      codexPrompts.push({
        sessionId,
        text,
        modelProvider: state?.modelProvider ?? null,
        model: state?.model ?? null,
      })
      const target = codexTargets.get(sessionId)
      target?.apply({
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'agent',
              id: target.context().nextId(),
              markdown: reply,
              attachments: [],
              streaming: false,
            },
          },
        ],
        effects: [],
      })
      return { stopReason: 'end_turn', tokens: null, models: [] }
    },
    cancel: async () => {},
  }

  const claudeConnection: Partial<AgentConnection> = {
    isClosed: false,
    register: (sessionId, target) => {
      claudeTargets.set(sessionId, target)
    },
    unregister: (sessionId, target) => {
      if (target && claudeTargets.get(sessionId) !== target) return
      claudeTargets.delete(sessionId)
    },
    reopen: () => {},
    closeSession: async () => {},
    newSession: async (_cwd, options = {}) => {
      const sessionId = `acp-claude-${claudeNewCalls.length + 1}`
      claudeNewCalls.push({ sessionId, options })
      return { sessionId, config: makeClaudeConfig() }
    },
    resumeSession: async (sessionId, _cwd, options = {}) => {
      claudeResumeCalls.push({ sessionId, options })
      await params?.onClaudeResume?.(sessionId, options)
      return { config: makeClaudeConfig() }
    },
    loadSession: async (sessionId, _cwd, options = {}) => {
      claudeLoadCalls.push({ sessionId, options })
      await params?.onClaudeLoad?.(sessionId, options)
      return { config: makeClaudeConfig() }
    },
    setConfigOption: async () => makeClaudeConfig(),
    prompt: async (sessionId, blocks: readonly PromptBlock[]): Promise<PromptResult> => {
      const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
      claudePrompts.push({ sessionId, text })
      const reply = `Claude reply to: ${text.split('\n').at(-1) ?? text}`
      const target = claudeTargets.get(sessionId)
      target?.apply({
        patches: [
          {
            op: 'entry.add',
            entry: {
              kind: 'agent',
              id: target.context().nextId(),
              markdown: reply,
              attachments: [],
              streaming: false,
            },
          },
        ],
        effects: [],
      })
      return { stopReason: 'end_turn', tokens: null, models: [] }
    },
    cancel: async () => {},
  }

  const claudeCaps = params?.claudeCapabilities ?? { loadSession: true, resumeSession: true }
  const runtimes: Record<
    string,
    { init: { capabilities: Record<string, unknown> }; connection: Partial<AgentConnection> }
  > = {
    codex: {
      init: {
        capabilities: {
          loadSession: true,
          resumeSession: true,
          closeSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: codexConnection,
    },
    'claude-code': {
      init: {
        capabilities: {
          loadSession: claudeCaps.loadSession,
          resumeSession: claudeCaps.resumeSession,
          closeSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: claudeConnection,
    },
  }

  const store = sessionsFile(dir, () => {})
  if (params?.seedSessions) {
    store.save({ version: 1, sessions: params.seedSessions(repoDir) })
    await store.flush()
  }

  const roles: SessionRoles = {
    resolve: async (ref) => ({
      ref,
      title: `Role ${ref}`,
      instructions: `Act as ${ref}.`,
      suggests: {},
      needs: { skills: [], mcp: [] },
    }),
    find: async (ref) => ({
      ref,
      title: `Role ${ref}`,
      instructions: `Act as ${ref}.`,
      suggests: {},
      needs: { skills: [], mcp: [] },
    }),
  }

  const outside: OutsideReader | undefined =
    params?.outside ??
    (params?.writeCodexRollouts
      ? claudeOutside({
          platform: 'darwin',
          home: dir,
          env: async () => ({}),
          codexEnv: async () => ({ CODEX_HOME: codexHomeDir }),
          log: () => {},
        })
      : undefined)

  const sessions = new SessionManager({
    agents: {
      has: (id: AgentId) => id === 'codex' || id === 'claude-code',
      isDisabled: () => false,
      assertEnabled: () => {},
      name: (id: AgentId) => (id === 'codex' ? 'Codex' : 'Claude Code'),
      restoreConfig: (_id: AgentId, cfg: ConfigOption[]) => cfg,
      runningConfig: () => null,
      environmentConfig: () => null,
      sessionsChanged: () => {},
      status: (id: AgentId) => ({
        id,
        name: id === 'codex' ? 'Codex' : 'Claude Code',
        kind: 'acp',
        isDefault: true,
        installed: true,
        uninstalled: false,
        hidden: false,
        state: 'ready',
        capabilities: runtimes[id]!.init.capabilities,
        limits: [],
        signIn: 'signed-in',
        account: { kind: 'account', label: 'Pro', email: 'dev@example.com' },
      }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: (id: AgentId) => runtimes[id],
      ensureReady: async (id: AgentId) => runtimes[id],
      authRequired: () => {},
      signedIn: () => {},
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    agentProviders,
    projects: {
      list: () => [],
      find: () => null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false, create: async () => dir } as unknown as ScratchFolders,
    file: store,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    platform: 'darwin',
    roles,
    outside,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
    settings: () =>
      ({
        startModes: {},
        sessionTitles: false,
        lightModel: { mode: 'small' },
      }) as never,
  })
  await sessions.load()
  managers.push(sessions)

  return {
    dir,
    repoDir,
    codexHomeDir,
    providerA,
    providerB,
    agentProviders,
    sessions,
    store,
    codexNewCalls,
    codexResumeCalls,
    codexSetOptionCalls,
    codexInjected,
    codexPrompts,
    claudeNewCalls,
    claudeResumeCalls,
    claudeLoadCalls,
    claudePrompts,
    rolloutPathFor,
  }
}

describe('resuming earlier native session across agent switches with explicit provider (#1183)', () => {
  it('resumes the original Codex thread when switching Codex (Provider A) -> Claude -> Codex (explicit Provider A) and carries only intervening turns, including same-provider model change', async () => {
    const h = await createSwitchBackHarness()

    const created = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Turn 1 on Codex A' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
    const originalCodexId = h.codexNewCalls[0]!.sessionId

    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Turn 2 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    await h.sessions.prompt(created.id, [{ type: 'text', text: 'Turn 3 on Claude' }])
    await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    // Switch back to Codex explicitly picking Provider A (as the desktop composer menu does).
    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Turn 4 back on Codex A' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    expect(h.codexNewCalls).toHaveLength(1)
    expect(h.codexResumeCalls).toHaveLength(1)
    expect(h.codexResumeCalls[0]!.sessionId).toBe(originalCodexId)
    expect(h.codexPrompts[1]!.sessionId).toBe(originalCodexId)
    expect(h.codexInjected).toHaveLength(1)
    const carriedBack = h.codexInjected[0]!.messages.map((m) => m.text).join('\n')
    expect(carriedBack).not.toContain('Turn 1 on Codex A')
    expect(carriedBack).toContain('Turn 2 on Claude')
    expect(carriedBack).toContain('Turn 3 on Claude')

    // Round-trip back to Claude, then back to Codex on Provider A with a different model (same protocol).
    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'claude-code',
        provider: null,
        content: [{ type: 'text', text: 'Turn 5 back on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(3))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
    expect(h.claudeNewCalls).toHaveLength(1)
    expect(h.claudeResumeCalls).toHaveLength(1)
    expect(h.claudePrompts[2]!.text).toContain('Turn 4 back on Codex A')
    expect(h.claudePrompts[2]!.text).not.toContain('Turn 2 on Claude')

    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a2' },
        content: [{ type: 'text', text: 'Turn 6 on Codex A new model' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexPrompts).toHaveLength(3))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    expect(h.codexNewCalls).toHaveLength(1)
    expect(h.codexResumeCalls).toHaveLength(2)
    expect(h.codexResumeCalls[1]!.sessionId).toBe(originalCodexId)
    expect(h.codexResumeCalls[1]!.options.providerLaunch?.codexThreadConfig?.model).toBe('gpt-5-a2')
    expect(h.codexPrompts[2]!.model).toBe('gpt-5-a2')
    expect(h.codexInjected).toHaveLength(2)
    const carriedSecondBack = h.codexInjected[1]!.messages.map((m) => m.text).join('\n')
    expect(carriedSecondBack).toContain('Turn 5 back on Claude')
    expect(carriedSecondBack).not.toContain('Turn 4 back on Codex A')
    expect(carriedSecondBack).not.toContain('Turn 1 on Codex A')
  })

  it('resumes the original official Codex thread when switching Official -> Claude -> Official (provider: null) and applies a new official model', async () => {
    const h = await createSwitchBackHarness()

    const created = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        prompt: [{ type: 'text', text: 'Turn 1 official Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
    const originalCodexId = h.codexNewCalls[0]!.sessionId

    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Turn 2 Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'codex',
        provider: null,
        options: { model: 'gpt-5.4' },
        content: [{ type: 'text', text: 'Turn 3 back official Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    expect(h.codexNewCalls).toHaveLength(1)
    expect(h.codexResumeCalls).toHaveLength(1)
    expect(h.codexResumeCalls[0]!.sessionId).toBe(originalCodexId)
    expect(h.codexSetOptionCalls).toContainEqual({
      sessionId: originalCodexId,
      optionId: 'model',
      value: 'gpt-5.4',
    })
    expect(h.codexPrompts[1]!.model).toBe('gpt-5.4')
    expect(h.codexInjected).toHaveLength(1)
    const carried = h.codexInjected[0]!.messages.map((m) => m.text).join('\n')
    expect(carried).toContain('Turn 2 Claude')
    expect(carried).not.toContain('Turn 1 official Codex')
  })

  it('starts a fresh Codex thread when switching back with a different provider, different protocol, role change, or same-agent provider handoff', async () => {
    const h = await createSwitchBackHarness()

    // 1) Different provider (Provider A -> Claude -> Provider B).
    const diffProvider = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Diff provider turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(diffProvider.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: diffProvider.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Diff provider turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(diffProvider.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: diffProvider.id,
        agentId: 'codex',
        provider: { providerId: h.providerB.id, model: 'gpt-5-b', protocol: 'responses' },
        content: [{ type: 'text', text: 'Diff provider turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(diffProvider.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(0)
    expect(h.codexNewCalls).toHaveLength(2)
    const diffProvCarried = h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(diffProvCarried).toContain('Diff provider turn 1')
    expect(diffProvCarried).toContain('Diff provider turn 2')

    // 2) Same provider but different protocol (Provider A responses -> Claude -> Provider A chat).
    const diffProto = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Diff proto turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(diffProto.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: diffProto.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Diff proto turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(diffProto.id).status).toBe('ready'))
    const resumesBeforeProto = h.codexResumeCalls.length
    const newsBeforeProto = h.codexNewCalls.length
    await h.sessions.switchAgent(
      {
        sessionId: diffProto.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-chat', protocol: 'chat' },
        content: [{ type: 'text', text: 'Diff proto turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(newsBeforeProto + 1))
    await vi.waitFor(() => expect(h.sessions.summary(diffProto.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(resumesBeforeProto)

    // 3) Role change invalidates resuming earlier native sessions even on the same provider.
    const roleSwitch = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Role turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(roleSwitch.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: roleSwitch.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Role turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(roleSwitch.id).status).toBe('ready'))
    const resumesBeforeRole = h.codexResumeCalls.length
    const newsBeforeRole = h.codexNewCalls.length
    await h.sessions.switchAgent(
      {
        sessionId: roleSwitch.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        role: 'reviewer',
        content: [{ type: 'text', text: 'Role turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(newsBeforeRole + 1))
    await vi.waitFor(() => expect(h.sessions.summary(roleSwitch.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(resumesBeforeRole)

    // 4) Same-agent provider handoffs keep starting fresh native threads (behavior unchanged).
    const sameAgent = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Same agent A turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(sameAgent.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: sameAgent.id,
        agentId: 'codex',
        provider: { providerId: h.providerB.id, model: 'gpt-5-b', protocol: 'responses' },
        content: [{ type: 'text', text: 'Same agent B turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(sameAgent.id).status).toBe('ready'))
    const resumesBeforeSameAgent = h.codexResumeCalls.length
    const newsBeforeSameAgent = h.codexNewCalls.length
    await h.sessions.switchAgent(
      {
        sessionId: sameAgent.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Same agent back to A turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(newsBeforeSameAgent + 1))
    await vi.waitFor(() => expect(h.sessions.summary(sameAgent.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(resumesBeforeSameAgent)
  })

  it('starts a fresh thread when a legacy EarlierAgent entry without provider does not match the explicit target provider', async () => {
    // 1) Codex default is official, legacy earlier entry omitted `provider`, explicit target is Provider A -> mismatch.
    const hOfficialDefault = await createSwitchBackHarness({
      seedSessions: (repoDir) => [
        {
          id: 'sess-legacy-official-default',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-1',
          projectPath: repoDir,
          title: 'Legacy Official Default',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(90), endedAt: 'e1' }],
        },
      ],
    })
    await hOfficialDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-official-default',
        agentId: 'codex',
        provider: {
          providerId: hOfficialDefault.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        content: [{ type: 'text', text: 'Switch legacy to Provider A' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hOfficialDefault.codexNewCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hOfficialDefault.sessions.summary('sess-legacy-official-default').status).toBe(
        'ready',
      ),
    )
    expect(hOfficialDefault.codexResumeCalls).toHaveLength(0)

    // 2) Codex default is Provider A, legacy earlier entry omitted `provider`, explicit target is Official (null) -> mismatch.
    const hProviderDefault = await createSwitchBackHarness({
      codexConfig: {
        defaultSelection: { kind: 'provider', providerId: 'prov-a', model: 'gpt-5-a' },
        bindings: [{ providerId: 'prov-a', mainModel: 'gpt-5-a' }],
      },
      seedSessions: (repoDir) => [
        {
          id: 'sess-legacy-provider-default',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-2',
          projectPath: repoDir,
          title: 'Legacy Provider Default',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(91), endedAt: 'e1' }],
        },
      ],
    })
    await hProviderDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-provider-default',
        agentId: 'codex',
        provider: null,
        content: [{ type: 'text', text: 'Switch legacy to Official' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProviderDefault.codexNewCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hProviderDefault.sessions.summary('sess-legacy-provider-default').status).toBe(
        'ready',
      ),
    )
    expect(hProviderDefault.codexResumeCalls).toHaveLength(0)
  })

  it('starts a fresh thread with full history when the earlier Codex rollout was modified or deleted outside Kettu', async () => {
    const h = await createSwitchBackHarness({ writeCodexRollouts: true })

    // 1) External modification to the earlier Codex rollout.
    const edited = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Edited turn 1 on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(edited.id).status).toBe('ready'))
    const editedCodexId = h.codexNewCalls[0]!.sessionId

    await h.sessions.switchAgent(
      {
        sessionId: edited.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Edited turn 2 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(edited.id).status).toBe('ready'))

    await h.sessions.flush()
    const savedBeforeExternalEdit = (await h.store.load()).sessions.find((s) => s.id === edited.id)
    expect(savedBeforeExternalEdit?.earlier?.[0]?.outsideTail).toBeTruthy()

    // Simulate an external Codex CLI appending to the earlier rollout while Claude was active.
    await writeCodexRolloutTurn(
      h.rolloutPathFor(editedCodexId),
      9,
      'External CLI prompt',
      'External CLI reply',
    )

    await h.sessions.switchAgent(
      {
        sessionId: edited.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Edited turn 3 back on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(edited.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(0)
    const editedCarried = h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(editedCarried).toContain('Edited turn 1 on Codex')
    expect(editedCarried).toContain('Edited turn 2 on Claude')

    // 2) External deletion of the earlier Codex rollout.
    const deleted = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Deleted turn 1 on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(deleted.id).status).toBe('ready'))
    const deletedCodexId = h.codexNewCalls[2]!.sessionId

    await h.sessions.switchAgent(
      {
        sessionId: deleted.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Deleted turn 2 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(deleted.id).status).toBe('ready'))

    // Delete the rollout file before switching back.
    await rm(h.rolloutPathFor(deletedCodexId))

    await h.sessions.switchAgent(
      {
        sessionId: deleted.id,
        agentId: 'codex',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Deleted turn 3 back on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(4))
    await vi.waitFor(() => expect(h.sessions.summary(deleted.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(0)
    const deletedCarried = h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(deletedCarried).toContain('Deleted turn 1 on Codex')
    expect(deletedCarried).toContain('Deleted turn 2 on Claude')
  })

  it('starts a fresh session without error or context loss when an earlier native session is held outside or missing on resume/load', async () => {
    // 1) Earlier Claude session is held by an external terminal -> must start fresh without throwing held_outside.
    let heldClaudeId: string | null = null
    const heldOutside: OutsideReader = {
      lastRequest: async () => null,
      holder: async (agentId, acpSessionId) =>
        agentId === 'claude-code' && acpSessionId === heldClaudeId
          ? { pid: 4242, entrypoint: 'cli', busy: false }
          : null,
      tail: async () => null,
    }
    const hHeld = await createSwitchBackHarness({ outside: heldOutside })
    const heldSession = await hHeld.sessions.create(
      {
        agentId: 'claude-code',
        projectPath: hHeld.repoDir,
        prompt: [{ type: 'text', text: 'Held turn 1 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hHeld.sessions.summary(heldSession.id).status).toBe('ready'))
    heldClaudeId = hHeld.claudeNewCalls[0]!.sessionId

    await hHeld.sessions.switchAgent(
      {
        sessionId: heldSession.id,
        agentId: 'codex',
        content: [{ type: 'text', text: 'Held turn 2 on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hHeld.sessions.summary(heldSession.id).status).toBe('ready'))

    await hHeld.sessions.switchAgent(
      {
        sessionId: heldSession.id,
        agentId: 'claude-code',
        provider: null,
        content: [{ type: 'text', text: 'Held turn 3 back on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hHeld.claudeNewCalls).toHaveLength(2))
    await vi.waitFor(() => expect(hHeld.sessions.summary(heldSession.id).status).toBe('ready'))
    expect(hHeld.claudeResumeCalls).toHaveLength(0)
    expect(hHeld.claudePrompts.at(-1)!.text).toContain('Held turn 1 on Claude')
    expect(hHeld.claudePrompts.at(-1)!.text).toContain('Held turn 2 on Codex')

    // 2) Earlier Codex session deleted on server -> resumeSession throws missing rollout, falls back cleanly to fresh thread with full history.
    const hMissingResume = await createSwitchBackHarness({
      onCodexResume: async (sessionId) => {
        throw new AgentRequestError(
          'agent_error',
          `no rollout found for thread ${sessionId}`,
          -32002,
        )
      },
    })
    const missingCodex = await hMissingResume.sessions.create(
      {
        agentId: 'codex',
        projectPath: hMissingResume.repoDir,
        provider: {
          providerId: hMissingResume.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        prompt: [{ type: 'text', text: 'Missing resume turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() =>
      expect(hMissingResume.sessions.summary(missingCodex.id).status).toBe('ready'),
    )
    await hMissingResume.sessions.switchAgent(
      {
        sessionId: missingCodex.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Missing resume turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() =>
      expect(hMissingResume.sessions.summary(missingCodex.id).status).toBe('ready'),
    )
    await hMissingResume.sessions.switchAgent(
      {
        sessionId: missingCodex.id,
        agentId: 'codex',
        provider: {
          providerId: hMissingResume.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        content: [{ type: 'text', text: 'Missing resume turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hMissingResume.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(hMissingResume.sessions.summary(missingCodex.id).status).toBe('ready'),
    )
    expect(hMissingResume.codexResumeCalls).toHaveLength(1)
    const missingResumeCarried = hMissingResume.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(missingResumeCarried).toContain('Missing resume turn 1')
    expect(missingResumeCarried).toContain('Missing resume turn 2')

    // 3) Load-only agent whose earlier native session fails to load -> falls back cleanly without error or history loss.
    const hMissingLoad = await createSwitchBackHarness({
      claudeCapabilities: { loadSession: true, resumeSession: false },
      onClaudeLoad: async (sessionId) => {
        throw new AgentRequestError('agent_error', `Session ${sessionId} not found`, -32002)
      },
    })
    const missingClaude = await hMissingLoad.sessions.create(
      {
        agentId: 'claude-code',
        projectPath: hMissingLoad.repoDir,
        prompt: [{ type: 'text', text: 'Missing load turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() =>
      expect(hMissingLoad.sessions.summary(missingClaude.id).status).toBe('ready'),
    )
    await hMissingLoad.sessions.switchAgent(
      {
        sessionId: missingClaude.id,
        agentId: 'codex',
        content: [{ type: 'text', text: 'Missing load turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() =>
      expect(hMissingLoad.sessions.summary(missingClaude.id).status).toBe('ready'),
    )
    await hMissingLoad.sessions.switchAgent(
      {
        sessionId: missingClaude.id,
        agentId: 'claude-code',
        provider: null,
        content: [{ type: 'text', text: 'Missing load turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hMissingLoad.claudeNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(hMissingLoad.sessions.summary(missingClaude.id).status).toBe('ready'),
    )
    expect(hMissingLoad.claudeLoadCalls).toHaveLength(1)
    expect(hMissingLoad.claudePrompts.at(-1)!.text).toContain('Missing load turn 1')
    expect(hMissingLoad.claudePrompts.at(-1)!.text).toContain('Missing load turn 2')
  })

  it('starts fresh with full history when the earlier Codex rollout is edited between deferred switchAgentFromTool handoff and the next prompt', async () => {
    const h = await createSwitchBackHarness({ writeCodexRollouts: true })

    const created = await h.sessions.create(
      {
        agentId: 'codex',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Deferred turn 1 on Codex' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
    const originalCodexId = h.codexNewCalls[0]!.sessionId

    await h.sessions.switchAgent(
      {
        sessionId: created.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Deferred turn 2 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

    // Hand back to Codex via tool without sending a prompt yet; rollout is still untouched here.
    await h.sessions.switchAgentFromTool(created.id, {
      agentId: 'codex',
      options: { model: encodeProviderModelChoice(h.providerA.id, 'gpt-5-a') },
    })

    // External Codex CLI edits the rollout before the user sends the next turn.
    await writeCodexRolloutTurn(
      h.rolloutPathFor(originalCodexId),
      7,
      'External prompt after handoff',
      'External reply after handoff',
    )

    await h.sessions.prompt(created.id, [{ type: 'text', text: 'Deferred turn 3 on Codex' }])
    await vi.waitFor(() => expect(h.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
    expect(h.codexResumeCalls).toHaveLength(0)
    const carried = h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(carried).toContain('Deferred turn 1 on Codex')
    expect(carried).toContain('Deferred turn 2 on Claude')
  })

  it('resolves omitted protocol via provider route and rejects cross-protocol reuse on the same provider', () => {
    const dualProvider = makeProvider(
      'dual',
      'Dual Protocol Provider',
      {
        responses: 'https://dual.example.com/v1',
        chat: 'https://dual.example.com/chat/v1',
      },
      [makeModel('model-resp', 'responses'), makeModel('model-chat', 'chat')],
    )
    const providers = {
      library: {
        getProviderSync: (id: string) => (id === dualProvider.id ? dualProvider : null),
      },
      getConfig: () => ({
        bindings: [{ providerId: dualProvider.id, mainModel: 'model-resp' }],
      }),
    }

    expect(
      sameEarlierProvider(
        providers,
        'pi',
        { providerId: dualProvider.id, model: 'model-resp', protocol: 'responses' },
        { providerId: dualProvider.id, model: 'model-resp' },
      ),
    ).toBe(true)

    expect(
      sameEarlierProvider(
        providers,
        'pi',
        { providerId: dualProvider.id, model: 'model-resp', protocol: 'responses' },
        { providerId: dualProvider.id, model: 'model-chat' },
      ),
    ).toBe(false)
  })
})
