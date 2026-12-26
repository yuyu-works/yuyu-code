import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeProviderModelChoice, type AgentProvidersConfig } from '@shared/agent-providers'
import type { ModelProvider, ProviderProtocol } from '@shared/providers'
import type { AgentId, ConfigOption, ThreadEntry } from '@shared/thread'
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
import type { StoredThread, ThreadPage, ThreadWrite } from '../threads/model'
import type { ThreadStore } from '../threads/store'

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

function createMemoryThreadStore() {
  const stored = new Map<string, StoredThread>()
  const store = {
    async load(sessionId: string): Promise<StoredThread | null> {
      return stored.get(sessionId) ?? null
    },
    async page(sessionId: string): Promise<ThreadPage | null> {
      const thread = stored.get(sessionId)
      if (!thread) return null
      return {
        head: thread.head,
        session: thread.session,
        entries: thread.entries.map((item) => item.entry),
        from: 0,
        older: null,
        plan: null,
      }
    },
    async write(sessionId: string, change: ThreadWrite): Promise<void> {
      const existing = stored.get(sessionId)
      const byPos = new Map<number, StoredThread['entries'][number]>()
      if (existing && !change.replace) {
        for (const item of existing.entries) byPos.set(item.pos, item)
      }
      for (const item of change.entries) byPos.set(item.pos, item)
      const entries = [...byPos.values()].sort((a, b) => a.pos - b.pos)
      stored.set(sessionId, {
        head: change.head,
        session: change.session ??
          existing?.session ?? {
            title: null,
            config: [],
            commands: [],
            usage: null,
            subagent: null,
            context: null,
            sideChat: null,
            speed: null,
            lastRequest: null,
          },
        entries,
        setAside: change.setAside ?? existing?.setAside ?? [],
      })
    },
    async remove(sessionIds: readonly string[]): Promise<void> {
      for (const id of sessionIds) stored.delete(id)
    },
    async origins() {
      return []
    },
    async putOrigin() {},
    async tail() {
      return null
    },
    async entry() {
      return null
    },
  } as unknown as ThreadStore
  return { store, stored }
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

interface ZCodePromptRecord {
  sessionId: string
  text: string
  model: string | null
}

async function createSwitchBackHarness(params?: {
  providers?: ModelProvider[]
  codexConfig?: AgentProvidersConfig
  claudeConfig?: AgentProvidersConfig
  zcodeConfig?: AgentProvidersConfig
  seedSessions?: (repoDir: string) => SessionRecord[]
  seedThreads?: (store: ThreadStore) => Promise<void>
  withMemoryThreads?: boolean
  writeCodexRollouts?: boolean
  useRealCodexOutside?: boolean
  outside?: OutsideReader
  now?: () => number
  claudeCapabilities?: { loadSession: boolean; resumeSession: boolean }
  onEnsureReady?: (agentId: AgentId) => Promise<void>
  onCodexResume?: (sessionId: string, options: SessionOptions) => Promise<void>
  onCodexLoad?: (sessionId: string, options: SessionOptions) => Promise<void>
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
      makeModel('gpt-5-flex'),
    ],
  )
  const providerB = makeProvider(
    'prov-b',
    'Provider B',
    { responses: 'https://prov-b.example.com/v1' },
    [makeModel('gpt-5-b', 'responses')],
  )
  const providersList: ModelProvider[] = [...(params?.providers ?? [providerA, providerB])]

  const persisted: Partial<Record<AgentId, AgentProvidersConfig>> = {
    codex: params?.codexConfig ?? {
      bindings: [
        { providerId: providerA.id, mainModel: 'gpt-5-a' },
        { providerId: providerB.id, mainModel: 'gpt-5-b' },
      ],
    },
    'claude-code': params?.claudeConfig ?? { bindings: [] },
    zcode: params?.zcodeConfig ?? {
      bindings: [
        { providerId: providerA.id, mainModel: 'gpt-5-a' },
        { providerId: providerB.id, mainModel: 'gpt-5-b' },
      ],
    },
  }
  const key = randomBytes(32)
  const agentProviders = new AgentProviderManager({
    agents: {
      harnessOf: (id) =>
        id === 'codex'
          ? 'codex'
          : id === 'claude-code'
            ? 'claude-code'
            : id === 'zcode'
              ? 'zcode'
              : null,
      nameOf: (id) => (id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : 'Claude Code'),
      envOf: () => ({}),
      configDirOf: () => null,
      listAgentIds: () => ['codex', 'claude-code', 'zcode'],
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
      listProviders: async () => providersList,
      getProvider: async (id) => providersList.find((p) => p.id === id) ?? null,
      getProviderSync: (id) => providersList.find((p) => p.id === id) ?? null,
      listPresets: async () => [],
      readProviderKey: async (id) => `sk-${id}`,
      importProvider: async () => providersList[0]!,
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
  const codexLoadCalls: { sessionId: string; options: SessionOptions }[] = []
  const codexSetOptionCalls: { sessionId: string; optionId: string; value: string | boolean }[] = []
  const codexInjected: { sessionId: string; messages: readonly HistoryMessage[] }[] = []
  const codexPrompts: CodexPromptRecord[] = []
  const codexTargets = new Map<string, SessionTarget>()
  const codexThreadState = new Map<
    string,
    {
      modelProvider: string | null
      model: string
      turnCount: number
      rolloutFile?: string
      ownTurns: { userText: string; reply: string }[]
    }
  >()

  const claudeNewCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudeResumeCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudeLoadCalls: { sessionId: string; options: SessionOptions }[] = []
  const claudePrompts: ClaudePromptRecord[] = []
  const claudeTargets = new Map<string, SessionTarget>()

  const zcodeNewCalls: { sessionId: string; options: SessionOptions }[] = []
  const zcodeResumeCalls: { sessionId: string; options: SessionOptions }[] = []
  const zcodePrompts: ZCodePromptRecord[] = []
  const zcodeTargets = new Map<string, SessionTarget>()
  const zcodeThreadState = new Map<string, { model: string }>()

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

  const makeZCodeConfig = (model: string): ConfigOption[] => [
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
      codexThreadState.set(sessionId, {
        modelProvider,
        model,
        turnCount: 0,
        rolloutFile,
        ownTurns: [],
      })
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
    loadSession: async (sessionId, _cwd, options = {}): Promise<SessionSetup> => {
      codexLoadCalls.push({ sessionId, options })
      await params?.onCodexLoad?.(sessionId, options)
      const existing = codexThreadState.get(sessionId)
      const target = codexTargets.get(sessionId)
      // Replays only Codex's own recorded turns, mimicking a real full thread replay.
      if (target && existing) {
        for (const turn of existing.ownTurns) {
          target.apply({
            patches: [
              {
                op: 'entry.add',
                entry: {
                  kind: 'user',
                  id: target.context().nextId(),
                  content: [{ type: 'text', text: turn.userText }],
                  at: 1,
                },
              },
              {
                op: 'entry.add',
                entry: {
                  kind: 'agent',
                  id: target.context().nextId(),
                  markdown: turn.reply,
                  attachments: [],
                  streaming: false,
                },
              },
            ],
            effects: [],
          })
        }
      }
      const model =
        options.providerLaunch?.codexThreadConfig?.model ?? existing?.model ?? 'gpt-5.3-codex'
      return { config: makeCodexConfig(model) }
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
        state.ownTurns.push({ userText: text, reply })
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

  const zcodeConnection: Partial<AgentConnection> = {
    isClosed: false,
    register: (sessionId, target) => {
      zcodeTargets.set(sessionId, target)
    },
    unregister: (sessionId, target) => {
      if (target && zcodeTargets.get(sessionId) !== target) return
      zcodeTargets.delete(sessionId)
    },
    reopen: () => {},
    closeSession: async () => {},
    newSession: async (_cwd, options = {}) => {
      const sessionId = `zcode-${zcodeNewCalls.length + 1}`
      const model = options.providerLaunch?.zcodeProvider?.model ?? 'gpt-5-a'
      zcodeThreadState.set(sessionId, { model })
      zcodeNewCalls.push({ sessionId, options })
      return { sessionId, config: makeZCodeConfig(model) }
    },
    resumeSession: async (sessionId, _cwd, options = {}) => {
      zcodeResumeCalls.push({ sessionId, options })
      const existing = zcodeThreadState.get(sessionId)
      const model = existing?.model ?? options.providerLaunch?.zcodeProvider?.model ?? 'gpt-5-a'
      return { config: makeZCodeConfig(model) }
    },
    setConfigOption: async (sessionId) =>
      makeZCodeConfig(zcodeThreadState.get(sessionId)?.model ?? 'gpt-5-a'),
    prompt: async (sessionId, blocks: readonly PromptBlock[]): Promise<PromptResult> => {
      const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
      const state = zcodeThreadState.get(sessionId)
      zcodePrompts.push({ sessionId, text, model: state?.model ?? null })
      const reply = `ZCode reply to: ${text.split('\n').at(-1) ?? text}`
      const target = zcodeTargets.get(sessionId)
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
    zcode: {
      init: {
        capabilities: {
          loadSession: false,
          resumeSession: true,
          closeSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: zcodeConnection,
    },
  }

  const store = sessionsFile(dir, () => {})
  if (params?.seedSessions) {
    store.save({ version: 1, sessions: params.seedSessions(repoDir) })
    await store.flush()
  }

  const memThreads =
    params?.withMemoryThreads || params?.seedThreads ? createMemoryThreadStore() : null
  if (memThreads && params?.seedThreads) {
    await params.seedThreads(memThreads.store)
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
    (params?.writeCodexRollouts || params?.useRealCodexOutside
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
      has: (id: AgentId) => id === 'codex' || id === 'claude-code' || id === 'zcode',
      isDisabled: () => false,
      assertEnabled: () => {},
      name: (id: AgentId) => (id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : 'Claude Code'),
      restoreConfig: (_id: AgentId, cfg: ConfigOption[]) => cfg,
      runningConfig: () => null,
      environmentConfig: () => null,
      sessionsChanged: () => {},
      status: (id: AgentId) => ({
        id,
        name: id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : 'Claude Code',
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
      ensureReady: async (id: AgentId) => {
        await params?.onEnsureReady?.(id)
        return runtimes[id]
      },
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
    threads: memThreads?.store ?? null,
    platform: 'darwin',
    roles,
    outside,
    ...(params?.now ? { now: params.now } : {}),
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
    providersList,
    agentProviders,
    sessions,
    store,
    memThreads,
    codexConnection,
    codexNewCalls,
    codexResumeCalls,
    codexLoadCalls,
    codexSetOptionCalls,
    codexInjected,
    codexPrompts,
    claudeNewCalls,
    claudeResumeCalls,
    claudeLoadCalls,
    claudePrompts,
    zcodeNewCalls,
    zcodeResumeCalls,
    zcodePrompts,
    rolloutPathFor,
  }
}

function userTextsOf(entries: readonly ThreadEntry[]): string[] {
  return entries.flatMap((entry) =>
    entry.kind === 'user'
      ? [entry.content.map((block) => (block.type === 'text' ? block.text : '')).join('')]
      : [],
  )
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

  it('starts fresh when the provider was deleted, its protocol changed under a stale client protocol, or the earlier record lacks protocol, while resuming unchanged providers', async () => {
    // 1) Deleted provider (even when both sides would resolve to null) must never match.
    const emptyProviders = {
      library: { getProviderSync: () => null },
      getConfig: () => ({ bindings: [] }),
    }
    expect(
      sameEarlierProvider(
        emptyProviders,
        'codex',
        { providerId: 'deleted-prov', model: 'gpt-5-a' },
        { providerId: 'deleted-prov', model: 'gpt-5-a' },
      ),
    ).toBe(false)
    expect(
      sameEarlierProvider(
        emptyProviders,
        'codex',
        { providerId: 'deleted-prov', model: 'gpt-5-a', protocol: 'responses' },
        { providerId: 'deleted-prov', model: 'gpt-5-a', protocol: 'responses' },
      ),
    ).toBe(false)

    // End-to-end: deleted provider clears acpSessionId instead of resuming the earlier thread.
    const hDeleted = await createSwitchBackHarness()
    const delSession = await hDeleted.sessions.create(
      {
        agentId: 'codex',
        projectPath: hDeleted.repoDir,
        provider: { providerId: hDeleted.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Deleted provider turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hDeleted.sessions.summary(delSession.id).status).toBe('ready'))
    await hDeleted.sessions.switchAgent(
      {
        sessionId: delSession.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Deleted provider turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hDeleted.sessions.summary(delSession.id).status).toBe('ready'))
    hDeleted.providersList.splice(
      hDeleted.providersList.findIndex((p) => p.id === hDeleted.providerA.id),
      1,
    )
    await hDeleted.sessions.switchAgentFromTool(delSession.id, {
      agentId: 'codex',
      options: { model: encodeProviderModelChoice(hDeleted.providerA.id, 'gpt-5-a') },
    })
    expect(hDeleted.sessions.summary(delSession.id).acpSessionId).toBeNull()
    expect(hDeleted.codexResumeCalls).toHaveLength(0)

    // 2) Provider changed protocol in settings while client still sends stale protocol -> starts fresh.
    const hProto = await createSwitchBackHarness({
      providers: [
        makeProvider('prov-a', 'Provider A', { responses: 'https://prov-a.example.com/v1' }, [
          makeModel('gpt-5-flex'),
        ]),
      ],
      zcodeConfig: {
        bindings: [{ providerId: 'prov-a', mainModel: 'gpt-5-flex' }],
      },
    })
    const protoSession = await hProto.sessions.create(
      {
        agentId: 'zcode',
        projectPath: hProto.repoDir,
        provider: { providerId: 'prov-a', model: 'gpt-5-flex', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Proto turn 1 on ZCode' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProto.sessions.summary(protoSession.id).status).toBe('ready'))
    await hProto.sessions.switchAgent(
      {
        sessionId: protoSession.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Proto turn 2 on Claude' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProto.sessions.summary(protoSession.id).status).toBe('ready'))

    // Settings switched Provider A from responses to chat, while the client still sends stale protocol: 'responses'.
    hProto.providersList[0] = makeProvider(
      'prov-a',
      'Provider A',
      { chat: 'https://prov-a.example.com/chat/v1' },
      [makeModel('gpt-5-flex')],
    )
    await hProto.sessions.switchAgent(
      {
        sessionId: protoSession.id,
        agentId: 'zcode',
        provider: { providerId: 'prov-a', model: 'gpt-5-flex', protocol: 'responses' },
        content: [{ type: 'text', text: 'Proto turn 3 with stale client protocol' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProto.zcodeNewCalls).toHaveLength(2))
    await vi.waitFor(() => expect(hProto.sessions.summary(protoSession.id).status).toBe('ready'))
    expect(hProto.zcodeResumeCalls).toHaveLength(0)
    expect(hProto.zcodePrompts.at(-1)!.text).toContain('Proto turn 1 on ZCode')
    expect(hProto.zcodePrompts.at(-1)!.text).toContain('Proto turn 2 on Claude')

    // 3) Earlier record missing protocol -> never guesses from current settings; starts fresh.
    const hNoProto = await createSwitchBackHarness({
      seedSessions: (repoDir) => [
        {
          id: 'sess-earlier-no-proto',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-no-proto',
          projectPath: repoDir,
          title: 'Earlier Missing Protocol',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [
            {
              agentId: 'codex',
              acpSessionId: codexThreadId(80),
              provider: { providerId: 'prov-a', model: 'gpt-5-a' },
              endedAt: 'e1',
            },
          ],
        },
      ],
    })
    await hNoProto.sessions.switchAgent(
      {
        sessionId: 'sess-earlier-no-proto',
        agentId: 'codex',
        provider: { providerId: 'prov-a', model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Switch back to missing-protocol record' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hNoProto.codexNewCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hNoProto.sessions.summary('sess-earlier-no-proto').status).toBe('ready'),
    )
    expect(hNoProto.codexResumeCalls).toHaveLength(0)

    // 4) Unchanged provider continues to resume.
    const hSame = await createSwitchBackHarness()
    const sameSession = await hSame.sessions.create(
      {
        agentId: 'codex',
        projectPath: hSame.repoDir,
        provider: { providerId: hSame.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'Unchanged turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hSame.sessions.summary(sameSession.id).status).toBe('ready'))
    const originalId = hSame.codexNewCalls[0]!.sessionId
    await hSame.sessions.switchAgent(
      {
        sessionId: sameSession.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'Unchanged turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hSame.sessions.summary(sameSession.id).status).toBe('ready'))
    await hSame.sessions.switchAgent(
      {
        sessionId: sameSession.id,
        agentId: 'codex',
        provider: { providerId: hSame.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Unchanged turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hSame.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(hSame.sessions.summary(sameSession.id).status).toBe('ready'))
    expect(hSame.codexNewCalls).toHaveLength(1)
    expect(hSame.codexResumeCalls.map((c) => c.sessionId)).toEqual([originalId])
  })

  it('starts a fresh Codex thread when switching back with a different provider, role change, or same-agent provider handoff', async () => {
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

    // 2) Role change invalidates resuming earlier native sessions even on the same provider.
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

    // 3) Same-agent provider handoffs keep starting fresh native threads (behavior unchanged).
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

  it('resumes a legacy EarlierAgent without provider only for an implicit official switch, starting fresh when default is Provider A or a provider is named', async () => {
    // 1) Default is Provider A, legacy earlier entry omitted `provider`:
    //    both implicit switch back and explicit Provider A must start fresh.
    const hProviderDefault = await createSwitchBackHarness({
      codexConfig: {
        defaultSelection: { kind: 'provider', providerId: 'prov-a', model: 'gpt-5-a' },
        bindings: [{ providerId: 'prov-a', mainModel: 'gpt-5-a' }],
      },
      seedSessions: (repoDir) => [
        {
          id: 'sess-legacy-implicit-prov-a',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-1',
          projectPath: repoDir,
          title: 'Legacy Implicit Default A',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(90), endedAt: 'e1' }],
        },
        {
          id: 'sess-legacy-explicit-prov-a',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-2',
          projectPath: repoDir,
          title: 'Legacy Explicit A',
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
        sessionId: 'sess-legacy-implicit-prov-a',
        agentId: 'codex',
        content: [{ type: 'text', text: 'Implicit switch when default is A' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProviderDefault.codexNewCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hProviderDefault.sessions.summary('sess-legacy-implicit-prov-a').status).toBe('ready'),
    )
    expect(hProviderDefault.codexResumeCalls).toHaveLength(0)

    await hProviderDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-explicit-prov-a',
        agentId: 'codex',
        provider: { providerId: 'prov-a', model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Explicit switch to A' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hProviderDefault.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(hProviderDefault.sessions.summary('sess-legacy-explicit-prov-a').status).toBe('ready'),
    )
    expect(hProviderDefault.codexResumeCalls).toHaveLength(0)

    // 2) Default is official: implicit switch back resumes legacy entry; explicit provider starts fresh.
    const hOfficialDefault = await createSwitchBackHarness({
      seedSessions: (repoDir) => [
        {
          id: 'sess-legacy-official-implicit',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-3',
          projectPath: repoDir,
          title: 'Legacy Official Implicit',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(92), endedAt: 'e1' }],
        },
        {
          id: 'sess-legacy-official-explicit-a',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-4',
          projectPath: repoDir,
          title: 'Legacy Official Explicit A',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(93), endedAt: 'e1' }],
        },
        {
          id: 'sess-legacy-official-explicit-null',
          agentId: 'claude-code',
          acpSessionId: 'acp-claude-seed-5',
          projectPath: repoDir,
          title: 'Legacy Official Explicit Null',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: 1,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
          earlier: [{ agentId: 'codex', acpSessionId: codexThreadId(94), endedAt: 'e1' }],
        },
      ],
    })
    await hOfficialDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-official-implicit',
        agentId: 'codex',
        content: [{ type: 'text', text: 'Implicit switch back to official legacy' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hOfficialDefault.codexResumeCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hOfficialDefault.sessions.summary('sess-legacy-official-implicit').status).toBe(
        'ready',
      ),
    )
    expect(hOfficialDefault.codexResumeCalls[0]!.sessionId).toBe(codexThreadId(92))
    expect(hOfficialDefault.codexNewCalls).toHaveLength(0)

    await hOfficialDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-official-explicit-a',
        agentId: 'codex',
        provider: { providerId: 'prov-a', model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'Explicit A on official default legacy' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hOfficialDefault.codexNewCalls).toHaveLength(1))
    await vi.waitFor(() =>
      expect(hOfficialDefault.sessions.summary('sess-legacy-official-explicit-a').status).toBe(
        'ready',
      ),
    )
    expect(hOfficialDefault.codexResumeCalls).toHaveLength(1)

    await hOfficialDefault.sessions.switchAgent(
      {
        sessionId: 'sess-legacy-official-explicit-null',
        agentId: 'codex',
        provider: null,
        content: [{ type: 'text', text: 'Explicit official on legacy entry must start fresh' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(hOfficialDefault.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(hOfficialDefault.sessions.summary('sess-legacy-official-explicit-null').status).toBe(
        'ready',
      ),
    )
    expect(hOfficialDefault.codexResumeCalls).toHaveLength(1)
  })

  it('preserves intervening Claude turns across switch-agent retry, missing Codex fallback, and plain retry after an initial attach failure', async () => {
    const setupFailedClaudeAfterTwoTurns = async (options?: {
      onEnsureReady?: (agentId: AgentId) => Promise<void>
      onCodexResume?: (sessionId: string, options: SessionOptions) => Promise<void>
    }) => {
      let claudeDown = false
      const outside: OutsideReader = {
        lastRequest: async () => null,
        holder: async () => null,
        tail: async (agentId) =>
          agentId === 'claude-code' && claudeDown
            ? { uuid: 'ext-claude-trigger', outside: true }
            : null,
      }
      const h = await createSwitchBackHarness({
        withMemoryThreads: true,
        outside,
        onEnsureReady: async (agentId) => {
          if (agentId === 'claude-code' && claudeDown) {
            throw new Error('Claude process failed to start')
          }
          await options?.onEnsureReady?.(agentId)
        },
        onCodexResume: options?.onCodexResume,
      })

      const created = await h.sessions.create(
        {
          agentId: 'codex',
          projectPath: h.repoDir,
          provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
          prompt: [{ type: 'text', text: 'Retry case turn 1 on Codex' }],
        },
        'win-1',
      )
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
      const originalCodexId = h.codexNewCalls[0]!.sessionId

      await h.sessions.switchAgent(
        {
          sessionId: created.id,
          agentId: 'claude-code',
          content: [{ type: 'text', text: 'Retry case turn 2 on Claude' }],
        },
        'win-1',
      )
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

      await h.sessions.prompt(created.id, [{ type: 'text', text: 'Retry case turn 3 on Claude' }])
      await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(2))
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

      // Close and fail reopening Claude so the session sits in failed/load with all 3 turns cached.
      await h.sessions.close(created.id)
      claudeDown = true
      await h.sessions.open(created.id)
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('failed'))

      return { h, sessionId: created.id, originalCodexId }
    }

    // 1) Switch back to Codex via retry: keeps Claude's 2 turns, becomes ready without replay,
    //    and carries only those 2 turns on the next message.
    const r1 = await setupFailedClaudeAfterTwoTurns()
    await r1.h.sessions.retry(r1.sessionId, 'win-1', {
      agentId: 'codex',
      provider: { providerId: r1.h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
    })
    expect(r1.h.sessions.summary(r1.sessionId).status).toBe('ready')
    expect(r1.h.sessions.summary(r1.sessionId).error).toBeUndefined()
    expect(r1.h.codexLoadCalls).toHaveLength(0)
    expect(r1.h.codexResumeCalls.map((c) => c.sessionId)).toEqual([r1.originalCodexId])
    const snap1 = await r1.h.sessions.snapshot(r1.sessionId)
    expect(snap1.session.error).toBeNull()
    expect(userTextsOf(snap1.entries)).toEqual([
      'Retry case turn 1 on Codex',
      'Retry case turn 2 on Claude',
      'Retry case turn 3 on Claude',
    ])

    await r1.h.sessions.prompt(r1.sessionId, [{ type: 'text', text: 'Retry case turn 4 on Codex' }])
    await vi.waitFor(() => expect(r1.h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(r1.h.sessions.summary(r1.sessionId).status).toBe('ready'))
    const carried1 = r1.h.codexInjected[0]!.messages.map((m) => m.text).join('\n')
    expect(carried1).not.toContain('Retry case turn 1 on Codex')
    expect(carried1).toContain('Retry case turn 2 on Claude')
    expect(carried1).toContain('Retry case turn 3 on Claude')

    // 2) Original Codex thread is gone -> reopens a fresh thread and carries the whole conversation.
    const r2 = await setupFailedClaudeAfterTwoTurns({
      onCodexResume: async (sessionId) => {
        throw new AgentRequestError(
          'agent_error',
          `no rollout found for thread ${sessionId}`,
          -32002,
        )
      },
    })
    await r2.h.sessions.retry(r2.sessionId, 'win-1', {
      agentId: 'codex',
      provider: { providerId: r2.h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
    })
    expect(r2.h.sessions.summary(r2.sessionId).status).toBe('ready')
    expect(r2.h.codexLoadCalls).toHaveLength(0)
    expect(r2.h.codexNewCalls).toHaveLength(2)
    const snap2 = await r2.h.sessions.snapshot(r2.sessionId)
    expect(userTextsOf(snap2.entries)).toEqual([
      'Retry case turn 1 on Codex',
      'Retry case turn 2 on Claude',
      'Retry case turn 3 on Claude',
    ])

    await r2.h.sessions.prompt(r2.sessionId, [{ type: 'text', text: 'Retry case turn 4 fresh' }])
    await vi.waitFor(() => expect(r2.h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(r2.h.sessions.summary(r2.sessionId).status).toBe('ready'))
    const carried2 = r2.h.codexInjected[0]!.messages.map((m) => m.text).join('\n')
    expect(carried2).toContain('Retry case turn 1 on Codex')
    expect(carried2).toContain('Retry case turn 2 on Claude')
    expect(carried2).toContain('Retry case turn 3 on Claude')

    // 3) First switch-agent retry fails to attach Codex, then plain retry succeeds without losing any turn.
    let failCodexOnce = false
    const r3 = await setupFailedClaudeAfterTwoTurns({
      onEnsureReady: async (agentId) => {
        if (agentId === 'codex' && failCodexOnce) {
          failCodexOnce = false
          throw new Error('Codex process failed to start')
        }
      },
    })
    failCodexOnce = true
    await r3.h.sessions.retry(r3.sessionId, 'win-1', {
      agentId: 'codex',
      provider: { providerId: r3.h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
    })
    expect(r3.h.sessions.summary(r3.sessionId).status).toBe('failed')
    const snap3Failed = await r3.h.sessions.snapshot(r3.sessionId)
    expect(snap3Failed.session.error?.message).toContain('Codex process failed to start')
    expect(userTextsOf(snap3Failed.entries)).toEqual([
      'Retry case turn 1 on Codex',
      'Retry case turn 2 on Claude',
      'Retry case turn 3 on Claude',
    ])

    // Plain retry now attaches Codex cleanly without running a replay that would erase Claude's turns.
    await r3.h.sessions.retry(r3.sessionId, 'win-1')
    expect(r3.h.sessions.summary(r3.sessionId).status).toBe('ready')
    expect(r3.h.sessions.summary(r3.sessionId).error).toBeUndefined()
    expect(r3.h.codexLoadCalls).toHaveLength(0)
    expect(r3.h.codexResumeCalls.map((c) => c.sessionId)).toEqual([r3.originalCodexId])
    const snap3Recovered = await r3.h.sessions.snapshot(r3.sessionId)
    expect(snap3Recovered.session.error).toBeNull()
    expect(userTextsOf(snap3Recovered.entries)).toEqual([
      'Retry case turn 1 on Codex',
      'Retry case turn 2 on Claude',
      'Retry case turn 3 on Claude',
    ])

    await r3.h.sessions.prompt(r3.sessionId, [
      { type: 'text', text: 'Retry case turn 4 recovered' },
    ])
    await vi.waitFor(() => expect(r3.h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() => expect(r3.h.sessions.summary(r3.sessionId).status).toBe('ready'))
    const carried3 = r3.h.codexInjected[0]!.messages.map((m) => m.text).join('\n')
    expect(carried3).not.toContain('Retry case turn 1 on Codex')
    expect(carried3).toContain('Retry case turn 2 on Claude')
    expect(carried3).toContain('Retry case turn 3 on Claude')
  })

  it('backfills outsideTail when leaving an idle-released Codex session without a baseline, starting fresh if edited externally and resuming if untouched', async () => {
    const baseTime = Date.UTC(2026, 11, 20, 10, 5, 0)
    let clock = baseTime

    const prepareIdleReleasedWithoutBaseline = async (options: {
      editedBeforeLeaving?: boolean
    }) => {
      clock = baseTime
      const h = await createSwitchBackHarness({
        withMemoryThreads: true,
        writeCodexRollouts: false,
        useRealCodexOutside: true,
        now: () => clock,
      })

      const created = await h.sessions.create(
        {
          agentId: 'codex',
          projectPath: h.repoDir,
          provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
          prompt: [{ type: 'text', text: 'Idle Codex turn 1' }],
        },
        'win-1',
      )
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))
      const originalCodexId = h.codexNewCalls[0]!.sessionId

      // Detach the live Codex connection (keeping the live session in memory with connection === null
      // and outsideTail still unset, matching an idle-released session without a baseline).
      await h.sessions.setProvider(
        created.id,
        { providerId: h.providerA.id, model: 'gpt-5-a2', protocol: 'responses' },
        false,
      )
      expect(h.sessions.summary(created.id).status).toBe('closed')

      // Place the rollout file on disk with mtime before or after record.updatedAt (baseTime).
      const rollout = h.rolloutPathFor(originalCodexId)
      await writeFile(
        rollout,
        `${JSON.stringify({ type: 'session_meta', payload: { id: originalCodexId, cwd: h.repoDir } })}\n`,
        'utf8',
      )
      await writeCodexRolloutTurn(rollout, 1, 'Idle Codex turn 1', 'Codex reply 1')
      const mtime = options.editedBeforeLeaving
        ? new Date(baseTime + 5_000)
        : new Date(baseTime - 2_000)
      await utimes(rollout, mtime, mtime)

      // Switch to Claude via tool (live is already in memory with connection === null, so letGo
      // returns early and handOver itself must backfill outsideTail via writtenOutside).
      clock = baseTime + 60_000
      await h.sessions.switchAgentFromTool(created.id, {
        agentId: 'claude-code',
        text: 'Idle case turn 2 on Claude',
      })
      await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(1))
      await vi.waitFor(() => expect(h.sessions.summary(created.id).status).toBe('ready'))

      return { h, sessionId: created.id, originalCodexId, rollout }
    }

    // 1) Untouched rollout: handOver backfills outsideTail before leaving -> switching back resumes.
    const untouched = await prepareIdleReleasedWithoutBaseline({ editedBeforeLeaving: false })
    await untouched.h.sessions.switchAgent(
      {
        sessionId: untouched.sessionId,
        agentId: 'codex',
        provider: {
          providerId: untouched.h.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        content: [{ type: 'text', text: 'Idle untouched turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(untouched.h.codexPrompts).toHaveLength(2))
    await vi.waitFor(() =>
      expect(untouched.h.sessions.summary(untouched.sessionId).status).toBe('ready'),
    )
    expect(untouched.h.codexNewCalls).toHaveLength(1)
    expect(untouched.h.codexResumeCalls.map((c) => c.sessionId)).toEqual([
      untouched.originalCodexId,
    ])

    // 2) Rollout edited externally while Claude was active -> switching back starts fresh with full history.
    const editedAfter = await prepareIdleReleasedWithoutBaseline({ editedBeforeLeaving: false })
    await writeCodexRolloutTurn(editedAfter.rollout, 9, 'CLI edit after', 'CLI reply after')
    await editedAfter.h.sessions.switchAgent(
      {
        sessionId: editedAfter.sessionId,
        agentId: 'codex',
        provider: {
          providerId: editedAfter.h.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        content: [{ type: 'text', text: 'Idle edited-after turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(editedAfter.h.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(editedAfter.h.sessions.summary(editedAfter.sessionId).status).toBe('ready'),
    )
    expect(editedAfter.h.codexResumeCalls).toHaveLength(0)
    const carriedAfter = editedAfter.h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(carriedAfter).toContain('Idle Codex turn 1')
    expect(carriedAfter).toContain('Idle case turn 2 on Claude')

    // 3) Rollout was already edited externally before leaving Codex (mtime > updatedAt at handOver),
    //    so handOver skips backfilling outsideTail; even after Claude advances record.updatedAt past
    //    the rollout mtime, canResumeEarlier sees tail without baseline and starts fresh.
    const editedBefore = await prepareIdleReleasedWithoutBaseline({ editedBeforeLeaving: true })
    await editedBefore.h.sessions.switchAgent(
      {
        sessionId: editedBefore.sessionId,
        agentId: 'codex',
        provider: {
          providerId: editedBefore.h.providerA.id,
          model: 'gpt-5-a',
          protocol: 'responses',
        },
        content: [{ type: 'text', text: 'Idle edited-before turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(editedBefore.h.codexNewCalls).toHaveLength(2))
    await vi.waitFor(() =>
      expect(editedBefore.h.sessions.summary(editedBefore.sessionId).status).toBe('ready'),
    )
    expect(editedBefore.h.codexResumeCalls).toHaveLength(0)
    const carriedBefore = editedBefore.h.codexInjected
      .at(-1)!
      .messages.map((m) => m.text)
      .join('\n')
    expect(carriedBefore).toContain('Idle Codex turn 1')
    expect(carriedBefore).toContain('Idle case turn 2 on Claude')
  })

  it('starts a fresh ZCode thread when switching back with a different model and resumes when the model is unchanged', async () => {
    const h = await createSwitchBackHarness()

    // 1) ZCode (Provider A, gpt-5-a) -> Claude -> ZCode (Provider A, gpt-5-a2): must start fresh.
    const changed = await h.sessions.create(
      {
        agentId: 'zcode',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'ZCode model change turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(changed.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: changed.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'ZCode model change turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(changed.id).status).toBe('ready'))
    await h.sessions.switchAgent(
      {
        sessionId: changed.id,
        agentId: 'zcode',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a2', protocol: 'responses' },
        content: [{ type: 'text', text: 'ZCode model change turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.zcodeNewCalls).toHaveLength(2))
    await vi.waitFor(() => expect(h.sessions.summary(changed.id).status).toBe('ready'))
    expect(h.zcodeResumeCalls).toHaveLength(0)
    expect(h.zcodePrompts.at(-1)!.model).toBe('gpt-5-a2')
    expect(h.zcodePrompts.at(-1)!.text).toContain('ZCode model change turn 1')
    expect(h.zcodePrompts.at(-1)!.text).toContain('ZCode model change turn 2')

    // 2) ZCode (Provider A, gpt-5-a) -> Claude -> ZCode (Provider A, gpt-5-a): resumes original thread.
    const same = await h.sessions.create(
      {
        agentId: 'zcode',
        projectPath: h.repoDir,
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        prompt: [{ type: 'text', text: 'ZCode same model turn 1' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(same.id).status).toBe('ready'))
    const originalZCodeId = h.zcodeNewCalls.at(-1)!.sessionId
    await h.sessions.switchAgent(
      {
        sessionId: same.id,
        agentId: 'claude-code',
        content: [{ type: 'text', text: 'ZCode same model turn 2' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.sessions.summary(same.id).status).toBe('ready'))
    const newCallsBeforeSame = h.zcodeNewCalls.length
    await h.sessions.switchAgent(
      {
        sessionId: same.id,
        agentId: 'zcode',
        provider: { providerId: h.providerA.id, model: 'gpt-5-a', protocol: 'responses' },
        content: [{ type: 'text', text: 'ZCode same model turn 3' }],
      },
      'win-1',
    )
    await vi.waitFor(() => expect(h.zcodeResumeCalls).toHaveLength(1))
    await vi.waitFor(() => expect(h.sessions.summary(same.id).status).toBe('ready'))
    expect(h.zcodeNewCalls).toHaveLength(newCallsBeforeSame)
    expect(h.zcodeResumeCalls[0]!.sessionId).toBe(originalZCodeId)
    expect(h.zcodePrompts.at(-1)!.text).not.toContain('ZCode same model turn 1')
    expect(h.zcodePrompts.at(-1)!.text).toContain('ZCode same model turn 2')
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
})
