import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeProviderModelChoice, type AgentProvidersConfig } from '@shared/agent-providers'
import type { ModelProvider, ProviderProtocol } from '@shared/providers'
import type { RetrySwitchAgentParams } from '@shared/agent-host'
import type { AgentId, ConfigOption, SessionProviderView, ThreadEntry } from '@shared/thread'
import { agentOptionsFile, AgentOptionsStore } from '../agent-options'
import type { AgentManager } from '../agents'
import { configBackupsLedgerFile, SealedConfigBackups } from '../config-backup'
import {
  AgentRequestError,
  type AgentConnection,
  type HistoryMessage,
  type SessionOptions,
  type SessionTarget,
} from '../connection'
import { Diagnostics } from '../diagnostics'
import { t } from '../i18n'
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
    async head(sessionId: string) {
      const s = stored.get(sessionId)
      return s ? { ...s.head, session: s.session } : null
    },
    async tail() {
      return null
    },
    async entry() {
      return null
    },
  } as unknown as ThreadStore
  return { store, stored }
}

function seed(id: string, projectPath: string, agentId: AgentId): SessionRecord {
  return {
    id,
    projectPath,
    agentId,
    acpSessionId: 'native-' + id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    lastViewedAt: 1,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
  }
}

type OpenCall = { sessionId: string; options: SessionOptions }
type Prompt = { sessionId: string; text: string; model: string; mode: string }

async function createSwitchBackHarness(params?: {
  reopenDir?: string
  codexModes?: { cached: string; remembered?: string; configured?: string }
  rejectPlan?: () => boolean
  keepAutoApprove?: boolean
  codexConfig?: AgentProvidersConfig
  piPermissionModes?: boolean
  seedSessions?: (repoDir: string) => SessionRecord[]
  withMemoryThreads?: boolean
  sharedThreads?: ReturnType<typeof createMemoryThreadStore>
  memoryText?: string
  writeCodexRollouts?: boolean
  useRealCodexOutside?: boolean
  outside?: OutsideReader
  now?: () => number
  noResume?: AgentId
  onEnsureReady?: (agentId: AgentId) => Promise<void>
  onRunningConfig?: () => void
  onCodexNew?: (options: SessionOptions) => Promise<void>
  onCodexResume?: (sessionId: string, options: SessionOptions) => Promise<void>
  onCodexLoad?: (
    sessionId: string,
    options: SessionOptions,
    target: SessionTarget | undefined,
  ) => Promise<void>
  onClaudeLoad?: (sessionId: string, options: SessionOptions) => Promise<void>
  onPiResume?: (sessionId: string, options: SessionOptions) => Promise<void>
  onReadProviderKey?: (providerId: string) => Promise<void>
  defaultMode?: (agentId: AgentId) => string | null
}) {
  const dir = params?.reopenDir ?? (await makeTempDir('kettu-1183-'))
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
  const providersList = [providerA, providerB]

  const persisted: Partial<Record<AgentId, AgentProvidersConfig>> = {
    codex: params?.codexConfig ?? {
      bindings: [
        { providerId: providerA.id, mainModel: 'gpt-5-a' },
        { providerId: providerB.id, mainModel: 'gpt-5-b' },
      ],
    },
    'claude-code': { bindings: [] },
    zcode: {
      bindings: [
        { providerId: providerA.id, mainModel: 'gpt-5-a' },
        { providerId: providerB.id, mainModel: 'gpt-5-b' },
      ],
    },
    pi: { bindings: [] },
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
              : id === 'pi'
                ? 'pi'
                : null,
      nameOf: (id) =>
        id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : id === 'pi' ? 'Pi' : 'Claude Code',
      envOf: () => ({}),
      configDirOf: () => null,
      listAgentIds: () => ['codex', 'claude-code', 'zcode', 'pi'],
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
      readProviderKey: async (id) => {
        await params?.onReadProviderKey?.(id)
        return `sk-${id}`
      },
      importProvider: async () => providerA,
    },
    backups: new SealedConfigBackups({
      folder: path.join(dir, 'backups'),
      ledger: configBackupsLedgerFile(path.join(dir, 'backups.json'), () => {}),
      log: () => {},
      key: () => key,
    }),
  })

  const rolloutPathFor = (sessionId: string): string =>
    path.join(rolloutDayDir, 'rollout-2026-12-20T10-00-00-' + sessionId + '.jsonl')
  const codexInjected: { sessionId: string; messages: readonly HistoryMessage[] }[] = []
  const select = (
    id: 'model' | 'mode' | 'thought_level',
    value: string,
    choices: string[],
  ): ConfigOption => ({
    id,
    name: id,
    category: id,
    type: 'select',
    value,
    choices: [...new Set([...choices, value])].map((item) => ({ name: item, value: item })),
  })

  function runtimeFor(agent: 'codex' | 'zcode' | 'pi' | 'claude-code' | 'cline') {
    const created: OpenCall[] = []
    const resumed: OpenCall[] = []
    const loaded: OpenCall[] = []
    const prompts: Prompt[] = []
    const targets = new Map<string, SessionTarget>()
    const threads = new Map<
      string,
      { model: string; mode: string; provider?: string; turns: number }
    >()
    const models =
      agent === 'pi'
        ? ['example/sonnet', 'example/opus']
        : agent === 'codex'
          ? ['gpt-5.3-codex', 'gpt-5.4']
          : []
    const modes =
      agent === 'pi'
        ? ['default', 'accept-edits', 'auto', 'plan', 'full-access']
        : agent === 'codex'
          ? ['read-only', 'agent']
          : agent === 'cline'
            ? ['plan', 'act']
            : ['default']
    let autoApprove = true
    const configFor = (mode: string, model: string): ConfigOption[] => {
      const config = [select('mode', mode, modes), select('model', model, models)]
      if (agent === 'codex') config.push(select('thought_level', 'low', ['low', 'high']))
      if (agent === 'cline') {
        config.push({
          id: 'auto_approve',
          name: 'Auto approve',
          category: 'other',
          type: 'boolean',
          value: autoApprove,
        })
      }
      return config
    }
    const setup = (sessionId: string, options: SessionOptions = {}) => {
      const previous = threads.get(sessionId)
      const launch = options.providerLaunch
      const provider = launch?.codexThreadConfig?.modelProvider
      if (previous && previous.provider !== provider) throw new Error('Provider mismatch')
      const model =
        launch?.codexThreadConfig?.model ??
        launch?.zcodeProvider?.model ??
        previous?.model ??
        options.initialModel ??
        models[0] ??
        'claude-sonnet-4-6'
      const mode = previous?.mode ?? options.initialMode ?? modes.at(-1) ?? 'default'
      threads.set(sessionId, { model, mode, provider, turns: previous?.turns ?? 0 })
      return {
        sessionId,
        modelProvider: provider,
        config: configFor(mode, model),
      }
    }
    const connection: Partial<AgentConnection> = {
      isClosed: false,
      register: (id, target) => {
        targets.set(id, target)
      },
      unregister: (id, target) => {
        if (!target || targets.get(id) === target) targets.delete(id)
      },
      reopen: () => {},
      closeSession: async () => {},
      cancel: async () => {},
      newSession: async (_cwd, options = {}) => {
        if (agent === 'codex') await params?.onCodexNew?.(options)
        const n = created.length + 1
        const sessionId = agent === 'codex' ? codexThreadId(n) : agent + '-' + n
        if (agent === 'codex' && params?.writeCodexRollouts) {
          const payload = { id: sessionId, cwd: repoDir }
          await writeFile(
            rolloutPathFor(sessionId),
            JSON.stringify({ type: 'session_meta', payload }) + '\n',
          )
        }
        created.push({ sessionId, options })
        return setup(sessionId, options)
      },
      resumeSession: async (sessionId, _cwd, options = {}) => {
        resumed.push({ sessionId, options })
        if (agent === 'codex') await params?.onCodexResume?.(sessionId, options)
        if (agent === 'pi') await params?.onPiResume?.(sessionId, options)
        return setup(sessionId, options)
      },
      loadSession: async (sessionId, _cwd, options = {}) => {
        loaded.push({ sessionId, options })
        if (agent === 'codex')
          await params?.onCodexLoad?.(sessionId, options, targets.get(sessionId))
        if (agent === 'claude-code') await params?.onClaudeLoad?.(sessionId, options)
        return setup(sessionId, options)
      },
      setConfigOption: async (id, key, value) => {
        const state = threads.get(id)
        if (!state) throw new Error('Missing thread')
        if (key === 'mode' && value === 'plan' && params?.rejectPlan?.()) {
          throw new Error('Plan unavailable')
        }
        if (key === 'auto_approve' && typeof value === 'boolean' && !params?.keepAutoApprove) {
          autoApprove = value
        }
        if ((key === 'model' || key === 'mode') && typeof value === 'string') state[key] = value
        return configFor(state.mode, state.model)
      },
      prompt: async (sessionId, blocks) => {
        const state = threads.get(sessionId)
        if (!state) throw new Error('Missing thread')
        const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
        const reply = agent + ' answer'
        prompts.push({ sessionId, text, model: state.model, mode: state.mode })
        if (agent === 'codex' && params?.writeCodexRollouts) {
          await writeCodexRolloutTurn(rolloutPathFor(sessionId), ++state.turns, text, reply)
        }
        const target = targets.get(sessionId)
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
    }
    if (agent === 'codex') {
      connection.injectHistory = async (sessionId, messages) => {
        codexInjected.push({ sessionId, messages: [...messages] })
        return true
      }
    }
    const capabilities = {
      loadSession: agent === 'codex' || agent === 'claude-code',
      resumeSession: agent !== params?.noResume,
      closeSession: true,
      prompt: { image: false, audio: false, embeddedContext: false },
    }
    return { init: { capabilities }, connection, created, resumed, loaded, prompts }
  }
  const runtimes = {
    cline: runtimeFor('cline'),
    codex: runtimeFor('codex'),
    'claude-code': runtimeFor('claude-code'),
    zcode: runtimeFor('zcode'),
    pi: runtimeFor('pi'),
  }
  const runtime = (id: AgentId) => runtimes[id as keyof typeof runtimes]

  const store = sessionsFile(dir, () => {})
  if (params?.seedSessions) {
    store.save({ version: 1, sessions: params.seedSessions(repoDir) })
    await store.flush()
  }

  const memThreads =
    params?.sharedThreads ?? (params?.withMemoryThreads ? createMemoryThreadStore() : null)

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

  const options = params?.codexModes
    ? new AgentOptionsStore({ file: agentOptionsFile(dir, () => {}), changed: () => {} })
    : undefined
  if (options && params?.codexModes) {
    const { cached, remembered } = params.codexModes
    const mode = select('mode', cached, ['read-only', 'agent', 'agent-full-access'])
    options.started('codex', [mode], repoDir)
    if (remembered) options.chose('codex', mode, remembered, [{ ...mode, value: remembered }])
  }
  const sessions = new SessionManager({
    options,
    memory: params?.memoryText
      ? {
          enabled: true,
          index: async () => params.memoryText!,
          save: vi.fn(),
          remove: vi.fn(),
          undo: vi.fn(),
        }
      : undefined,
    agents: {
      has: (id: AgentId) => Object.hasOwn(runtimes, id),
      isDisabled: () => false,
      assertEnabled: () => {},
      name: (id: AgentId) =>
        id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : id === 'pi' ? 'Pi' : 'Claude Code',
      restoreConfig: (_id: AgentId, cfg: ConfigOption[]) => cfg,
      runningConfig: () => {
        params?.onRunningConfig?.()
        return null
      },
      environmentConfig: () => null,
      sessionsChanged: () => {},
      status: (id: AgentId) => ({
        id,
        name:
          id === 'codex' ? 'Codex' : id === 'zcode' ? 'ZCode' : id === 'pi' ? 'Pi' : 'Claude Code',
        kind: 'acp',
        isDefault: true,
        installed: true,
        uninstalled: false,
        hidden: false,
        state: 'ready',
        capabilities: runtime(id).init.capabilities,
        limits: [],
        signIn: 'signed-in',
        account: { kind: 'account', label: 'Pro', email: 'dev@example.com' },
      }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: (id: AgentId) => runtime(id),
      ensureReady: async (id: AgentId) => {
        await params?.onEnsureReady?.(id)
        return runtime(id)
      },
      authRequired: () => {},
      signedIn: () => {},
      ...(params?.defaultMode
        ? { defaultMode: async (id: AgentId) => params.defaultMode?.(id) }
        : {}),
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
        startModes: params?.codexModes?.configured ? { codex: params.codexModes.configured } : {},
        sessionTitles: false,
        lightModel: { mode: 'small' },
        ...(params?.piPermissionModes ? { agents: { pi: { permissionModes: true } } } : {}),
      }) as never,
  })
  await sessions.load()
  managers.push(sessions)

  const ready = async (id: string) => {
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
  }
  const start = async (agentId: AgentId, provider?: SessionProviderView, startedBy?: string) => {
    const { id } = await sessions.create(
      { agentId, projectPath: repoDir, provider, startedBy, prompt: message('first question') },
      'win',
    )
    await ready(id)
    return id
  }
  const change = async (
    sessionId: string,
    to: RetrySwitchAgentParams,
    text = 'middle question',
  ) => {
    await sessions.switchAgent({ sessionId, ...to, content: message(text) }, 'win')
    await ready(sessionId)
  }
  const prompt = async (id: string, text = 'next question') => {
    await sessions.prompt(id, message(text))
    await ready(id)
  }
  const saved = async (id: string) => {
    await store.flush()
    return (await store.load()).sessions.find((s) => s.id === id)
  }
  const history = () =>
    codexInjected
      .at(-1)
      ?.messages.map((m) => m.text)
      .join('\n')
  return {
    start,
    change,
    prompt,
    ready,
    saved,
    history,
    dir,
    repoDir,
    providersList,
    agentProviders,
    sessions,
    memThreads,
    clinePrompts: runtimes.cline.prompts,
    codexNewCalls: runtimes.codex.created,
    codexResumeCalls: runtimes.codex.resumed,
    codexLoadCalls: runtimes.codex.loaded,
    codexInjected,
    codexConnection: runtimes.codex.connection,
    claudeConnection: runtimes['claude-code'].connection,
    codexPrompts: runtimes.codex.prompts,
    claudeNewCalls: runtimes['claude-code'].created,
    claudeLoadCalls: runtimes['claude-code'].loaded,
    claudePrompts: runtimes['claude-code'].prompts,
    zcodeNewCalls: runtimes.zcode.created,
    zcodeResumeCalls: runtimes.zcode.resumed,
    zcodePrompts: runtimes.zcode.prompts,
    piNewCalls: runtimes.pi.created,
    piResumeCalls: runtimes.pi.resumed,
    piPrompts: runtimes.pi.prompts,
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

const message = (text: string) => [{ type: 'text' as const, text }]
const providerA = { providerId: 'prov-a', model: 'gpt-5-a', protocol: 'responses' } as const
const otherModel = { ...providerA, model: 'gpt-5-a2' }
const providerB = { providerId: 'prov-b', model: 'gpt-5-b', protocol: 'responses' } as const
const codex = { agentId: 'codex', provider: providerA } as const
const claude = { agentId: 'claude-code', provider: null } as const

type Hooks = NonNullable<Parameters<typeof createSwitchBackHarness>[0]>

describe('takeover context before dispatch', () => {
  it.each(['attachments', 'ready', 'running'])(
    'keeps history and first memory through a restart when stopped at %s',
    async (stage) => {
      const options = { sharedThreads: createMemoryThreadStore(), memoryText: 'Remember the map' }
      const h = await createSwitchBackHarness(options)
      const id = await h.start('pi')
      const first = await h.saved(id)
      const waiting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      if (stage === 'running') {
        vi.spyOn(h.sessions.runningTurns, 'give').mockImplementationOnce(async () => {
          waiting.resolve()
          await release.promise
        })
      } else {
        vi.spyOn(h.sessions.pluginMessages, 'attachments').mockImplementationOnce(async (live) => {
          if (stage === 'ready') {
            Object.defineProperty(live.turn!, 'ready', {
              get() {
                waiting.resolve()
                return release.promise
              },
            })
          } else {
            waiting.resolve()
            await release.promise
          }
          return null
        })
      }
      const next = { sessionId: id, ...claude, content: message('never sent') }
      await h.sessions.switchAgent(next, 'win')
      await waiting.promise
      if (stage !== 'ready') await h.sessions.cancel(id)
      h.sessions.shutdown()
      release.resolve()
      await h.sessions.flush()
      expect(h.claudePrompts).toHaveLength(0)
      const pending = await h.saved(id)
      expect.soft(pending?.carry).toBeDefined()
      expect.soft(pending?.carried).toBeUndefined()
      expect.soft(pending?.memorySentTo).toBeUndefined()
      expect.soft(pending?.memorySentAt).toBe(first?.memorySentAt)

      const back = await createSwitchBackHarness({ ...options, reopenDir: h.dir })
      await back.prompt(id)
      await back.prompt(id, 'one more')
      expect(back.claudePrompts).toHaveLength(2)
      for (const text of ['first question', options.memoryText]) {
        expect(back.claudePrompts[0]!.text).toContain(text)
        expect(back.claudePrompts[1]!.text).not.toContain(text)
      }
      expect(back.claudePrompts[0]!.text).not.toContain('never sent')
      const sent = await back.saved(id)
      expect(sent?.carry).toBeUndefined()
      expect(sent?.carried?.entryId).toBe(sent?.memorySentAt)
      expect(sent?.memorySentTo).toBe(sent?.acpSessionId)
    },
  )

  it('refreshes memory on the next prompt if it changed while preparing attachments', async () => {
    const options = { memoryText: 'Original memory' }
    const h = await createSwitchBackHarness(options)
    const id = await h.start('pi')
    vi.spyOn(h.sessions.pluginMessages, 'attachments').mockImplementationOnce(async () => {
      options.memoryText = 'New memory'
      h.sessions.memorySwitched()
      return null
    })
    await h.change(id, claude)
    expect(h.claudePrompts[0]!.text).toContain('Original memory')
    await h.prompt(id)
    expect(h.claudePrompts[1]!.text).toContain('New memory')
    expect(h.claudePrompts[1]!.text).not.toContain('first question')
    await h.prompt(id, 'one more')
    expect(h.claudePrompts[2]!.text).not.toContain('New memory')
  })

  it('delivers queued phone input once after two stops at attachments', async () => {
    const h = await createSwitchBackHarness({ memoryText: 'Remember the map' })
    const id = await h.start('pi')
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(h.sessions.pluginMessages, 'attachments').mockImplementationOnce(async () => {
      waiting.resolve()
      await release.promise
      return { blocks: message('late attachment'), attached: [] }
    })
    await h.sessions.switchAgent(
      { ...claude, sessionId: id, content: message('never sent') },
      'win',
    )
    await waiting.promise
    h.sessions.watch(id, 'phone')
    h.sessions.show([id], 'phone')
    const send = () =>
      h.sessions.queue(
        id,
        message('phone reply'),
        'phone',
        { id: 'phone', name: 'Phone' },
        undefined,
        { requestId: 'from-phone', source: 'user' },
      )
    const queued = await send()
    expect(queued.itemId).toBeTruthy()
    expect(await send()).toEqual(queued)
    await Promise.all([h.sessions.cancel(id), h.sessions.cancel(id)])
    release.resolve()
    await h.sessions.resumeQueue(id)
    await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(1))
    await h.ready(id)
    await h.prompt(id, 'one more')
    expect(h.claudePrompts).toHaveLength(2)
    for (const text of ['first question', 'Remember the map', 'phone reply']) {
      expect(h.claudePrompts[0]!.text.split(text)).toHaveLength(2)
      expect(h.claudePrompts[1]!.text).not.toContain(text)
    }
    expect(h.claudePrompts[0]!.text).not.toContain('never sent')
    expect(h.claudePrompts.every(({ text }) => !text.includes('late attachment'))).toBe(true)
  })

  it.each([true, false])('shares pending history after two stops (%s)', async (accepted) => {
    const h = await createSwitchBackHarness({ memoryText: 'Remember the map' })
    const id = await h.start('pi')
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<boolean>()
    const inject = vi.fn(async () => {
      started.resolve()
      return finish.promise
    })
    h.codexConnection.injectHistory = inject
    await h.sessions.switchAgent({ ...codex, sessionId: id, content: message('never sent') }, 'win')
    await started.promise
    await Promise.all([h.sessions.cancel(id), h.sessions.cancel(id)])
    const entered = Promise.withResolvers<void>()
    const prepare = h.sessions['prepareCarry'].bind(h.sessions)
    h.sessions['prepareCarry'] = (...args) => {
      const result = prepare(...args)
      entered.resolve()
      return result
    }
    const sending = h.prompt(id)
    await entered.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    finish.resolve(accepted)
    await sending
    await h.prompt(id, 'again')
    expect(inject).toHaveBeenCalledTimes(1)
    expect(h.codexPrompts).toHaveLength(2)
    expect(h.codexPrompts[0]!.text.includes('first question')).toBe(!accepted)
    expect(h.codexPrompts[0]!.text).toContain('Remember the map')
    expect(h.codexPrompts[0]!.text).not.toContain('never sent')
    expect(h.codexPrompts[1]!.text).not.toContain('first question')
    expect(h.codexPrompts[1]!.text).not.toContain('Remember the map')
  })

  it.each(['effort', 'effort with a receipt before the next prompt', 'close', 'rejected close'])(
    'settles stopped history across %s',
    async (step) => {
      const sharedThreads = createMemoryThreadStore()
      const h = await createSwitchBackHarness({ sharedThreads })
      const id = await h.start('codex', providerA)
      await h.change(id, claude)
      const started = Promise.withResolvers<void>()
      const finish = Promise.withResolvers<boolean>()
      const inject = vi.fn(async () => {
        started.resolve()
        return finish.promise
      })
      h.codexConnection.injectHistory = inject
      await h.sessions.switchAgent(
        { ...codex, sessionId: id, content: message('never sent') },
        'win',
      )
      await started.promise
      await h.sessions.cancel(id)
      if (step.startsWith('effort')) {
        await h.sessions.setConfigOption(id, 'thought_level', 'high')
        if (step === 'effort with a receipt before the next prompt') {
          finish.resolve(true)
          await new Promise<void>((resolve) => setImmediate(resolve))
          await h.prompt(id)
        } else {
          const sending = h.prompt(id)
          await new Promise<void>((resolve) => setImmediate(resolve))
          finish.resolve(true)
          await sending
        }
        await h.prompt(id, 'again')
        expect(inject).toHaveBeenCalledTimes(1)
        expect(h.codexPrompts.at(-2)?.text).not.toContain('middle question')
        return
      }
      const accepted = step === 'close'
      h.codexConnection.closeSession = async () => {
        finish.resolve(accepted)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      await h.sessions.close(id)
      expect(Boolean((await h.saved(id))?.carry)).toBe(!accepted)
      const back = await createSwitchBackHarness({ reopenDir: h.dir, sharedThreads })
      await back.sessions.open(id)
      await back.prompt(id)
      expect(back.codexPrompts[0]?.sessionId).toBe(h.codexNewCalls[0]?.sessionId)
      if (!accepted) expect(back.history()).toContain('middle question')
      expect(back.codexInjected).toHaveLength(accepted ? 0 : 1)
      expect(back.codexPrompts[0]?.text).not.toContain('never sent')
    },
  )

  it('keeps only memory pending after the agent accepted native history', async () => {
    const h = await createSwitchBackHarness({ memoryText: 'Remember the map' })
    const id = await h.start('pi')
    vi.spyOn(h.sessions.pluginMessages, 'attachments').mockImplementationOnce(async () => {
      await h.sessions.cancel(id)
      return null
    })
    await h.change(id, codex)
    expect(h.codexPrompts).toHaveLength(0)
    expect(h.history()).toContain('first question')
    await h.prompt(id)
    expect(h.codexInjected).toHaveLength(1)
    expect(h.codexPrompts[0]!.text).not.toContain('first question')
    expect(h.codexPrompts[0]!.text).toContain('Remember the map')
  })

  it('does not consume another takeover when an earlier history injection finishes late', async () => {
    const h = await createSwitchBackHarness()
    const id = await h.start('pi')
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<boolean>()
    h.codexConnection.injectHistory = async () => {
      started.resolve()
      return finish.promise
    }
    await h.sessions.switchAgent({ ...codex, sessionId: id, content: message('skip') }, 'win')
    await started.promise
    await h.sessions.cancel(id)
    await h.change(id, claude)
    const latest = await h.saved(id)
    finish.resolve(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.codexPrompts).toHaveLength(0)
    expect(h.claudePrompts[0]!.text).toContain('first question')
    expect((await h.saved(id))?.carried).toEqual(latest?.carried)
  })

  it('does not repeat context after a stop during the prompt', async () => {
    const h = await createSwitchBackHarness({ memoryText: 'Remember the map' })
    const id = await h.start('pi')
    const prompt = h.claudeConnection.prompt
    h.claudeConnection.prompt = async () => {
      await h.sessions.cancel(id)
      return { stopReason: 'cancelled', tokens: null, models: [] }
    }
    await h.change(id, claude)
    h.claudeConnection.prompt = prompt
    await h.prompt(id)
    expect(h.claudePrompts).toHaveLength(1)
    expect(h.claudePrompts[0]!.text).not.toContain('first question')
    expect(h.claudePrompts[0]!.text).not.toContain('Remember the map')
  })
})

// Reopening Claude after an outside write fails, with the local conversation still available.
async function failedReopen(hooks: Hooks = {}, withParent = false) {
  let offline = false
  const h = await createSwitchBackHarness({
    ...hooks,
    withMemoryThreads: true,
    piPermissionModes: true,
    defaultMode: () => 'read-only',
    outside: {
      lastRequest: async () => null,
      holder: hooks.outside?.holder ?? (async () => null),
      tail: async (agentId) =>
        agentId === 'claude-code' && offline ? { uuid: 'outside', outside: true } : null,
    },
    onEnsureReady: async (agentId) => {
      if (offline && agentId === 'claude-code') throw new Error('Claude unavailable')
      await hooks.onEnsureReady?.(agentId)
    },
  })
  let parent: string | undefined
  if (withParent) {
    const run = await h.sessions.createRun({
      agentId: 'codex',
      projectPath: h.repoDir,
      options: {},
      prompt: 'first question',
      routine: { routineId: 'r', runId: 'run', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: false },
      mode: 'agent',
      allowSubsessions: true,
    })
    parent = run.id
    await h.ready(parent)
  }
  const id = withParent ? await h.start('pi', undefined, parent) : await h.start('codex', providerA)
  if (withParent) await h.change(id, codex, 'second question')
  await h.change(id, claude)
  await h.sessions.close(id)
  offline = true
  await h.sessions.open(id)
  expect(h.sessions.summary(id).status).toBe('failed')
  return { h, id, parent }
}

async function pendingRetry(onPiCheck?: () => Promise<void>) {
  let failCodex = false
  const { h, id, parent } = await failedReopen(
    {
      outside: {
        lastRequest: async () => null,
        holder: async (agent) => {
          if (failCodex && agent === 'pi') await onPiCheck?.()
          return null
        },
        tail: async () => null,
      },
      onEnsureReady: async (agent) => {
        if (failCodex && agent === 'codex') throw new Error('Codex unavailable')
      },
    },
    true,
  )
  if (!parent) throw new Error('Missing parent')
  failCodex = true
  await h.sessions.retry(id, 'win', codex)
  expect(h.sessions.summary(id).status).toBe('failed')
  return { h, id, revoke: () => h.sessions.keepRun(parent, 'Routine') }
}

describe('retrying a pending first message', () => {
  const remoteStartedBy = { hostId: 'peer', sessionId: 'parent' }
  const from = { ...remoteStartedBy, title: 'Parent' }

  async function blockedStart(
    options: Record<string, string>,
    limits?: Pick<
      Parameters<SessionManager['create']>[0],
      'scope' | 'remoteStartedBy' | 'permissionMode' | 'from'
    >,
    hooks?: { rejectPlan?: () => boolean; keepAutoApprove?: boolean },
  ) {
    let signedIn = false
    const h = await createSwitchBackHarness({
      piPermissionModes: true,
      ...hooks,
      onCodexNew: async () => {
        if (!signedIn) throw new AgentRequestError('auth_required', 'Sign in first')
      },
    })
    const { id } = await h.sessions.create(
      { agentId: 'codex', projectPath: h.repoDir, prompt: message('pending'), options, ...limits },
      'win',
    )
    expect(h.sessions.summary(id).status).toBe('auth_required')
    signedIn = true
    return { h, id }
  }

  it('sends once with the new model without pausing the queue', async () => {
    const { h, id } = await blockedStart({ model: 'gpt-5.4' })
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { model: 'example/opus' } })
    await h.ready(id)
    const { session } = await h.sessions.snapshot(id)
    expect(session.queuePaused).toBe(false)
    expect(session.queue).toHaveLength(0)
    expect(h.piPrompts).toHaveLength(1)
    expect(h.piPrompts[0]?.text.match(/pending/g)).toHaveLength(1)
    expect(h.piPrompts[0]?.model).toBe('example/opus')
    expect((await h.saved(id))?.carried).toBeUndefined()
  })

  it('starts in the selected plan mode after full access', async () => {
    const { h, id } = await blockedStart({ mode: 'agent-full-access' })
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'plan' } })
    await h.ready(id)
    expect(h.piNewCalls[0]?.options.fullAccess).not.toBe(true)
    expect(h.piPrompts[0]?.mode).toBe('plan')
  })

  it('uses the latest choices when a replacement fails to start', async () => {
    const h = await createSwitchBackHarness({
      onEnsureReady: async (agent) => {
        if (agent === 'pi') throw new AgentRequestError('auth_required', 'Sign in first')
        if (agent === 'claude-code') throw new Error('Install failed')
      },
    })
    const { id } = await h.sessions.create({
      agentId: 'pi',
      projectPath: h.repoDir,
      prompt: message('pending'),
    })
    await h.sessions.retry(id, 'win', { ...claude, options: { mode: 'default' } })
    expect(h.sessions.summary(id).status).toBe('failed')
    expect((await h.saved(id))?.carry?.values).toBeUndefined()
    const options = { mode: 'read-only', model: 'gpt-5.4' }
    await h.sessions.retry(id, 'win', { agentId: 'codex', options })
    await h.ready(id)
    expect(h.codexNewCalls[0]?.options.initialMode).toBe('read-only')
    expect(h.codexPrompts).toHaveLength(1)
    expect(h.codexPrompts[0]).toMatchObject(options)
  })

  it('keeps the original choices when signing in without switching', async () => {
    const options = { model: 'gpt-5.4', mode: 'read-only' }
    const { h, id } = await blockedStart(options)
    await h.sessions.retry(id, 'win')
    await h.ready(id)
    expect(h.codexNewCalls[0]?.options.initialMode).toBe('read-only')
    expect(h.codexPrompts[0]).toMatchObject(options)
  })

  it.each([
    ['ask', 'full-access', 'default'],
    ['full-access', 'plan', 'plan'],
  ] as const)(
    'respects the remote %s ceiling and the requested %s mode',
    async (level, mode, expected) => {
      const { h, id } = await blockedStart(
        { mode: 'agent-full-access' },
        { remoteStartedBy: { hostId: 'peer', sessionId: 'parent' }, permissionMode: level },
      )
      await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode } })
      await h.ready(id)
      expect(h.piNewCalls[0]?.options.fullAccess).not.toBe(true)
      expect(h.piNewCalls[0]?.options.enforcedPermissionMode).toBe('ask')
      expect(h.piPrompts[0]?.mode).toBe(expected)
    },
  )

  it('maps a read-only scope to the new agent before sending', async () => {
    const { h, id } = await blockedStart({}, { scope: { level: 'read', web: false } })
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'full-access' } })
    expect(h.piNewCalls[0]?.options.fullAccess).not.toBe(true)
    await vi.waitFor(() => expect(h.piPrompts[0]?.mode).toBe('default'))
  })

  it('keeps the implicit remote ask ceiling independent of both mode picks', async () => {
    const { h, id } = await blockedStart({ mode: 'agent-full-access' }, { remoteStartedBy, from })
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'full-access' } })
    await h.ready(id)
    expect(h.piNewCalls[0]?.options.fullAccess).not.toBe(true)
    expect(h.piNewCalls[0]?.options.enforcedPermissionMode).toBe('ask')
    expect(h.piPrompts[0]?.mode).toBe('default')
  })

  it.each([undefined, 'ask', 'auto'] as const)(
    'disables Cline auto approval under a remote %s ceiling',
    async (permissionMode) => {
      const { h, id } = await blockedStart({}, { remoteStartedBy, from, permissionMode })
      await h.sessions.retry(id, 'win', {
        agentId: 'cline',
        options: { mode: 'act', auto_approve: true },
      })
      await h.ready(id)
      const { session } = await h.sessions.snapshot(id)
      expect(session.config.find((option) => option.id === 'auto_approve')?.value).toBe(false)
      expect(h.clinePrompts[0]?.mode).toBe('plan')
    },
  )

  it('holds the prompt if Cline leaves its own auto approval enabled', async () => {
    const { h, id } = await blockedStart({}, { remoteStartedBy, from }, { keepAutoApprove: true })
    await h.sessions.retry(id, 'win', { agentId: 'cline', options: { mode: 'plan' } })
    expect(h.sessions.summary(id).status).toBe('failed')
    expect(h.clinePrompts).toHaveLength(0)
  })

  it.each([
    { cached: 'read-only' },
    { cached: 'agent', remembered: 'read-only' },
    { cached: 'agent', remembered: 'agent', configured: 'read-only' },
    { cached: 'agent', remembered: 'agent-full-access', remote: true },
  ])('keeps Codex read-only for a model-only pick with %o', async (modes) => {
    const h = await createSwitchBackHarness({
      codexModes: modes,
      onEnsureReady: async (agent) => {
        if (agent === 'pi') throw new AgentRequestError('auth_required', 'Sign in first')
      },
    })
    const { id } = await h.sessions.create({
      agentId: 'pi',
      projectPath: h.repoDir,
      prompt: message('pending'),
      ...('remote' in modes ? { remoteStartedBy, from, permissionMode: 'ask' as const } : {}),
    })
    await h.sessions.retry(id, 'win', { agentId: 'codex', options: { model: 'gpt-5.4' } })
    await h.ready(id)
    expect(h.codexNewCalls[0]?.options.initialMode).toBe('read-only')
    expect(h.codexNewCalls[0]?.options.fullAccess).not.toBe(true)
    expect(h.codexPrompts[0]).toMatchObject({ mode: 'read-only', model: 'gpt-5.4' })
  })

  it.each([false, true])('restores uncached picks on reopen with sign-in %s', async (signIn) => {
    const h = await createSwitchBackHarness({
      onEnsureReady: async (agent) => {
        if (agent === 'pi') throw new AgentRequestError('auth_required', 'Sign in first')
        if (agent === 'codex') throw new Error('Install failed')
      },
    })
    const { id } = await h.sessions.create({
      agentId: 'pi',
      projectPath: h.repoDir,
      prompt: message('pending'),
      options: { mode: 'full-access', model: 'example/opus' },
    })
    const options = { mode: 'read-only', model: 'gpt-5.4' }
    await h.sessions.retry(id, 'win', { agentId: 'codex', options })
    expect(h.sessions.summary(id).status).toBe('failed')
    await h.sessions.close(id)
    await h.sessions.flush()
    let signedIn = !signIn
    const reopened = await createSwitchBackHarness({
      reopenDir: h.dir,
      onCodexNew: async () => {
        if (!signedIn) throw new AgentRequestError('auth_required', 'Sign in first')
      },
    })
    await reopened.sessions.open(id)
    if (signIn) {
      expect(reopened.sessions.summary(id).status).toBe('auth_required')
      signedIn = true
      await reopened.sessions.retry(id, 'win')
    }
    await reopened.sessions.resumeQueue(id)
    await vi.waitFor(() => expect(reopened.codexPrompts).toHaveLength(1))
    expect(reopened.codexNewCalls[0]?.options.initialMode).toBe('read-only')
    expect(reopened.codexPrompts[0]).toMatchObject(options)
    const saved = await reopened.saved(id)
    expect(saved).not.toHaveProperty('pendingFirstStart')
    expect(saved?.sessionAlwaysAllow).toBeUndefined()
    expect(saved?.carry).toBeUndefined()
  })

  it('reopens a pending Pi plan without restoring the remote full-access tier', async () => {
    const h = await createSwitchBackHarness({
      onEnsureReady: async () => {
        throw new AgentRequestError('auth_required', 'Sign in first')
      },
    })
    const { id } = await h.sessions.create({
      agentId: 'codex',
      projectPath: h.repoDir,
      prompt: message('pending'),
      remoteStartedBy,
      from,
      permissionMode: 'full-access',
      options: { mode: 'agent-full-access' },
    })
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'plan' } })
    await h.sessions.close(id)
    await h.sessions.flush()
    const reopened = await createSwitchBackHarness({ reopenDir: h.dir, piPermissionModes: true })
    await reopened.sessions.open(id)
    await reopened.sessions.resumeQueue(id)
    await vi.waitFor(() => expect(reopened.piPrompts).toHaveLength(1))
    expect(reopened.piNewCalls[0]?.options.fullAccess).not.toBe(true)
    expect(reopened.piNewCalls[0]?.options.enforcedPermissionMode).toBe('ask')
    expect(reopened.piPrompts[0]?.mode).toBe('plan')
  })

  it('keeps the first prompt retryable when a capped agent refuses plan', async () => {
    let refuse = true
    const { h, id } = await blockedStart(
      {},
      { remoteStartedBy, from, permissionMode: 'ask' },
      { rejectPlan: () => refuse },
    )
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'plan' } })
    expect(h.sessions.summary(id).status).toBe('failed')
    expect(h.piPrompts).toHaveLength(0)
    refuse = false
    await h.sessions.retry(id, 'win')
    await h.ready(id)
    expect(h.piPrompts).toHaveLength(1)
    expect(h.piPrompts[0]?.mode).toBe('plan')
    expect(h.piPrompts[0]?.text).toContain('pending')
  })
})

describe('switching back to an earlier agent', () => {
  it('honors a ceiling lowered while the Pi session is being checked', async () => {
    const checking = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { h, id, revoke } = await pendingRetry(async () => {
      checking.resolve()
      await resume.promise
    })
    const retry = h.sessions.retry(id, 'win', {
      agentId: 'pi',
      options: { mode: 'full-access', model: 'example/opus' },
    })
    await checking.promise
    try {
      await revoke()
      expect((await h.saved(id))?.carry?.maxRank).toBe(1)
    } finally {
      resume.resolve()
    }
    await retry
    await h.prompt(id)
    expect(h.piPrompts.at(-1)?.mode).toBe('default')
    expect(h.piPrompts.at(-1)?.model).toBe('example/opus')
    expect(h.piResumeCalls).toHaveLength(0)
    expect(h.piNewCalls.at(-1)?.options.fullAccess).not.toBe(true)
    expect(h.piPrompts.at(-1)?.text).toContain('first question')
  })

  it('keeps an explicitly selected Pi plan under a rank-one ceiling', async () => {
    const { h, id, revoke } = await pendingRetry()
    await revoke()
    await h.sessions.retry(id, 'win', { agentId: 'pi', options: { mode: 'plan' } })
    await h.prompt(id)
    expect(h.piPrompts.at(-1)?.mode).toBe('plan')
    expect(h.piResumeCalls.at(-1)?.options.fullAccess).not.toBe(true)
  })

  it('sends the pending first message to Pi exactly once after sign-in blocks creation', async () => {
    const h = await createSwitchBackHarness({
      onCodexNew: async () => {
        throw new AgentRequestError('auth_required', 'Sign in first')
      },
    })
    const { id } = await h.sessions.create(
      { agentId: 'codex', projectPath: h.repoDir, prompt: message('pending question') },
      'win',
    )
    expect(h.sessions.summary(id).status).toBe('auth_required')
    await h.sessions.retry(id, 'win', { agentId: 'pi' })
    await h.ready(id)
    expect(h.piPrompts).toHaveLength(1)
    expect(h.piPrompts[0]?.text.match(/pending question/g)).toHaveLength(1)
    expect((await h.sessions.snapshot(id)).session.queue).toHaveLength(0)
  })

  it('retries with history on an agent that can only create sessions', async () => {
    const { h, id } = await failedReopen({ noResume: 'pi' })
    await h.sessions.retry(id, 'win', { agentId: 'pi' })
    expect(h.piNewCalls).toHaveLength(1)
    expect(h.sessions.summary(id).status).toBe('ready')
    await h.prompt(id)
    expect(h.piPrompts[0]?.text).toContain('first question')
    expect(h.piPrompts[0]?.text).toContain('middle question')
  })

  it('resumes the original ZCode session for the same model', async () => {
    const h = await createSwitchBackHarness()
    const id = await h.start('zcode', otherModel)
    await h.change(id, claude)
    await h.change(id, { agentId: 'zcode', provider: otherModel }, 'back')
    expect(h.zcodeResumeCalls[0]?.sessionId).toBe(h.zcodeNewCalls[0]?.sessionId)
    expect(h.zcodePrompts.at(-1)?.model).toBe(otherModel.model)
    expect(h.zcodePrompts.at(-1)?.text).not.toContain('first question')
    expect(h.zcodePrompts.at(-1)?.text).toContain('middle question')
  })

  it.each(['carried', 'selected'])(
    'starts fresh with the %s ZCode model when it differs',
    async (source) => {
      const h = await createSwitchBackHarness()
      const id = await h.start('zcode', otherModel)
      await h.change(id, codex)
      const provider = source === 'selected' ? providerA : undefined
      await h.change(id, { agentId: 'zcode', provider }, 'back')
      expect(h.zcodePrompts.at(-1)?.model).toBe(providerA.model)
      expect(h.zcodeResumeCalls).toHaveLength(0)
      expect(h.zcodeNewCalls).toHaveLength(2)
      expect((await h.saved(id))?.provider?.model).toBe(providerA.model)
      expect(h.zcodePrompts.at(-1)?.text).toContain('first question')
      expect(h.zcodePrompts.at(-1)?.text).toContain('middle question')
    },
  )

  it('publishes neither the new id nor the full history offset before renewal succeeds', async () => {
    let renew = false
    let stamp = false
    const creating = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const { h, id } = await failedReopen({
      onCodexResume: async () => {
        if (renew) throw new Error('Resume timed out')
      },
      onCodexNew: async () => {
        if (!renew) return
        creating.resolve()
        await finish.promise
        stamp = true
      },
      onRunningConfig: () => {
        if (!stamp) return
        stamp = false
        throw new Error('Failed to stamp configuration')
      },
    })
    const original = h.codexNewCalls[0]?.sessionId
    renew = true
    const retry = h.sessions.retry(id, 'win', codex)
    await creating.promise
    try {
      const pending = await h.saved(id)
      expect.soft(pending?.carry?.fromTurn).toBe(2)
      expect(pending?.acpSessionId).toBe(original)
    } finally {
      finish.resolve()
    }
    await retry
    expect(h.sessions.summary(id).status).toBe('failed')
    expect.soft(h.sessions.summary(id).acpSessionId).toBe(original)
    const saved = await h.saved(id)
    expect(saved?.acpSessionId).toBe(original)
    expect(saved?.carry?.fromTurn).toBe(2)
    expect(saved?.earlier?.[0]?.acpSessionId).toBe(original)
    renew = false
    await h.sessions.retry(id, 'win')
    await h.prompt(id)
    expect(h.codexPrompts.at(-1)?.sessionId).toBe(original)
    expect(h.history()).not.toContain('first question')
    expect(h.history()).toContain('middle question')
  })

  it('resumes the same provider and injects only unseen turns on each round trip', async () => {
    const h = await createSwitchBackHarness()
    const id = await h.start('codex', providerA)
    const original = h.codexNewCalls[0]?.sessionId
    await h.change(id, claude)
    await h.prompt(id, 'another question')
    await h.change(id, codex, 'fourth question')
    expect(h.codexPrompts.at(-1)?.sessionId).toBe(original)
    expect(h.history()).not.toContain('first question')
    expect(h.history()).toContain('middle question')
    expect(h.history()).toContain('another question')

    await h.change(id, claude, 'fifth question')
    expect(h.claudePrompts.at(-1)?.text).toContain('fourth question')
    expect(h.claudePrompts.at(-1)?.text).not.toContain('middle question')
    await h.change(id, { ...codex, provider: otherModel }, 'sixth question')
    expect(h.codexNewCalls).toHaveLength(1)
    expect(h.codexResumeCalls.map((call) => call.sessionId)).toEqual([original, original])
    expect(h.codexPrompts.at(-1)?.model).toBe(otherModel.model)
    expect(h.codexInjected).toHaveLength(2)
    expect(h.history()).toContain('fifth question')
    expect(h.history()).not.toContain('fourth question')
  })

  it('resumes official sign-in with a different official Codex model', async () => {
    const h = await createSwitchBackHarness()
    const id = await h.start('codex')
    await h.change(id, claude)
    await h.change(id, { agentId: 'codex', provider: null, options: { model: 'gpt-5.4' } })
    expect(h.codexNewCalls).toHaveLength(1)
    expect(h.codexPrompts.at(-1)).toMatchObject({
      sessionId: h.codexNewCalls[0]?.sessionId,
      model: 'gpt-5.4',
    })
    expect(h.history()).toContain('middle question')
    expect(h.history()).not.toContain('first question')
  })

  it.each(['provider', 'role', 'same agent'])('starts fresh on a %s change', async (change) => {
    const h = await createSwitchBackHarness()
    const id = await h.start('codex', providerA)
    await h.change(id, change === 'same agent' ? { ...codex, provider: providerB } : claude)
    await h.change(
      id,
      {
        ...codex,
        provider: change === 'provider' ? providerB : providerA,
        role: change === 'role' ? 'reviewer' : undefined,
      },
      'back',
    )
    expect(h.codexResumeCalls).toHaveLength(0)
    expect(h.history()).toContain('first question')
    expect(h.history()).toContain('middle question')
  })

  it('rejects deleted providers, missing protocols and stale client routes', async () => {
    const h = await createSwitchBackHarness()
    const match = () => sameEarlierProvider(h.agentProviders, 'zcode', providerA, providerA)
    expect(match()).toBe(true)
    expect(
      sameEarlierProvider(
        h.agentProviders,
        'zcode',
        {
          providerId: providerA.providerId,
          model: providerA.model,
        },
        providerA,
      ),
    ).toBe(false)
    h.providersList[0] = makeProvider('prov-a', 'A', { chat: 'https://a.example.com/v1' }, [
      makeModel(providerA.model, 'chat'),
    ])
    expect(match()).toBe(false)
    h.providersList.shift()
    expect(match()).toBe(false)
  })

  it('only trusts an unknown legacy provider for implicit official sign-in', async () => {
    const h = await createSwitchBackHarness({
      seedSessions: (repo) =>
        ['implicit', 'explicit', 'named'].map((id) => ({
          ...seed(id, repo, 'claude-code'),
          earlier: [{ agentId: 'codex', acpSessionId: 'old-' + id, endedAt: 'e1' }],
        })),
    })
    await h.change('explicit', { agentId: 'codex', provider: null })
    await h.change('named', codex)
    await h.change('implicit', { agentId: 'codex' })
    expect(h.codexResumeCalls.map((call) => call.sessionId)).toEqual(['old-implicit'])
  })

  it('starts fresh for a legacy entry when the default is a third-party provider', async () => {
    const h = await createSwitchBackHarness({
      codexConfig: {
        bindings: [{ providerId: 'prov-a', mainModel: 'gpt-5-a' }],
        defaultSelection: { kind: 'provider', providerId: 'prov-a', model: 'gpt-5-a' },
      },
      seedSessions: (repo) => [
        {
          ...seed('legacy', repo, 'claude-code'),
          earlier: [{ agentId: 'codex', acpSessionId: 'old', endedAt: 'e1' }],
        },
      ],
    })
    await h.change('legacy', { agentId: 'codex' })
    expect(h.codexResumeCalls).toHaveLength(0)
    expect(h.codexNewCalls).toHaveLength(1)
    expect((await h.saved('legacy'))?.provider?.providerId).toBe('prov-a')
  })

  it.each(['edited', 'deleted', 'deferred'])('checks the Codex rollout when %s', async (action) => {
    const h = await createSwitchBackHarness({ writeCodexRollouts: true })
    const id = await h.start('codex', providerA)
    const file = h.rolloutPathFor(codexThreadId(1))
    await h.change(id, claude)
    expect((await h.saved(id))?.earlier?.[0]?.outsideTail).toBeTruthy()
    if (action === 'deferred') {
      await h.sessions.switchAgentFromTool(id, {
        agentId: 'codex',
        options: { model: encodeProviderModelChoice(providerA.providerId, providerA.model) },
      })
      expect(h.sessions.summary(id).acpSessionId).toBe(codexThreadId(1))
    }
    if (action === 'deleted') await rm(file)
    else await writeCodexRolloutTurn(file, 9, 'CLI edit', 'CLI reply')
    if (action === 'deferred') await h.prompt(id)
    else await h.change(id, codex)
    expect(h.codexResumeCalls).toHaveLength(0)
    expect(h.codexNewCalls).toHaveLength(2)
    expect(h.history()).toContain('first question')
    expect(h.history()).toContain('middle question')
  })

  it.each([false, true])(
    'backfills only an untouched idle rollout (edited: %s)',
    async (edited) => {
      const now = Date.UTC(2026, 11, 20, 10, 5)
      const h = await createSwitchBackHarness({ useRealCodexOutside: true, now: () => now })
      const id = await h.start('codex', providerA)
      await h.sessions.setProvider(id, otherModel, false)
      expect(h.sessions.summary(id).status).toBe('closed')
      const file = h.rolloutPathFor(codexThreadId(1))
      const payload = { id: codexThreadId(1), cwd: h.repoDir }
      await writeFile(file, JSON.stringify({ type: 'session_meta', payload }) + '\n')
      await writeCodexRolloutTurn(file, 1, 'first question', 'reply')
      const time = new Date(now + (edited ? 5000 : -5000))
      await utimes(file, time, time)
      await h.sessions.switchAgentFromTool(id, { agentId: 'claude-code', text: 'middle question' })
      await vi.waitFor(() => expect(h.claudePrompts).toHaveLength(1))
      await h.ready(id)
      await h.change(id, codex)
      expect(h.codexResumeCalls).toHaveLength(edited ? 0 : 1)
    },
  )

  it.each(['held', 'missing'])('starts fresh when a load-only thread is %s', async (reason) => {
    const h = await createSwitchBackHarness({
      noResume: 'claude-code',
      outside: {
        lastRequest: async () => null,
        holder: async (agent) =>
          agent === 'claude-code' && reason === 'held'
            ? { pid: 4242, entrypoint: 'cli', busy: false }
            : null,
        tail: async () => null,
      },
      onClaudeLoad: async () => {
        throw new AgentRequestError('agent_error', 'Session not found', -32002)
      },
    })
    const id = await h.start('claude-code')
    await h.change(id, codex)
    await h.change(id, claude, 'back')
    expect(h.claudeLoadCalls).toHaveLength(reason === 'held' ? 0 : 1)
    expect(h.claudeNewCalls).toHaveLength(2)
    expect(h.claudePrompts.at(-1)?.text).toContain('first question')
    expect(h.claudePrompts.at(-1)?.text).toContain('middle question')
  })

  it('keeps local turns on retry and never attaches a fresh thread left unprompted', async () => {
    let held = true
    const { h, id } = await failedReopen({
      onCodexResume: async () => {
        if (held) throw new AgentRequestError('agent_error', t('codex.heldElsewhere'))
      },
    })
    await h.sessions.retry(id, 'win', codex)
    expect(h.codexLoadCalls).toHaveLength(0)
    expect(h.codexNewCalls).toHaveLength(2)
    const renewed = await h.saved(id)
    expect(renewed?.earlier?.[0]?.acpSessionId).toBe('')
    expect(renewed?.carry?.fromTurn).toBe(1)
    expect(renewed?.acpSessionId).toBe(codexThreadId(2))
    held = false
    await h.change(id, { agentId: 'pi' }, 'third question')
    expect((await h.saved(id))?.earlier).toContainEqual(
      expect.objectContaining({ acpSessionId: codexThreadId(2), unresumable: true }),
    )
    await h.change(id, codex, 'back')
    expect(h.codexNewCalls).toHaveLength(3)
    expect(h.history()).toContain('first question')
    expect(h.history()).toContain('middle question')
    expect(h.history()).toContain('third question')
  })

  it.each(['key', 'create'])(
    'keeps the old id and offset after a renewal %s failure',
    async (step) => {
      let failed = false
      let resuming = false
      const { h, id } = await failedReopen({
        onCodexResume: async () => {
          if (failed) {
            resuming = true
            throw new Error('Resume failed')
          }
        },
        onReadProviderKey: async () => {
          if (failed && resuming && step === 'key') throw new Error('Key unavailable')
        },
        onCodexNew: async () => {
          if (failed && step === 'create') throw new Error('Creation failed')
        },
      })
      failed = true
      await h.sessions.retry(id, 'win', codex)
      expect(h.sessions.summary(id).status).toBe('failed')
      expect((await h.saved(id))?.carry?.fromTurn).toBe(2)
      failed = false
      await h.sessions.retry(id, 'win')
      expect(h.codexLoadCalls).toHaveLength(0)
      expect(userTextsOf((await h.sessions.snapshot(id)).entries)).toEqual([
        'first question',
        'middle question',
      ])
      await h.prompt(id)
      expect(h.codexPrompts.at(-1)?.sessionId).toBe(codexThreadId(1))
      expect(h.history()).toContain('middle question')
      expect(h.history()).not.toContain('first question')
    },
  )

  it('preserves takeover choices when Pi exits during resume', async () => {
    const h = await createSwitchBackHarness({
      piPermissionModes: true,
      onPiResume: async () => {
        throw new AgentRequestError('agent_error', 'Pi exited', null, { piResumeExited: true })
      },
    })
    const id = await h.start('pi')
    await h.change(id, claude)
    await h.sessions.switchAgentFromTool(id, {
      agentId: 'pi',
      options: { model: 'example/opus' },
      maxRank: 1,
      text: 'third question',
    })
    await vi.waitFor(() => expect(h.piPrompts).toHaveLength(2))
    expect(h.piNewCalls).toHaveLength(2)
    expect(h.piPrompts.at(-1)).toMatchObject({ model: 'example/opus', mode: 'default' })
    expect(h.piPrompts.at(-1)?.text).toContain('first question')
    expect(h.piPrompts.at(-1)?.text).toContain('middle question')
  })

  it('replays after a failed load with no local turns and checkpoints new messages', async () => {
    let attempt = 0
    const h = await createSwitchBackHarness({
      withMemoryThreads: true,
      seedSessions: (dir) => [
        {
          ...seed('empty', dir, 'codex'),
          carry: { entryId: 'takeover', fromTurn: 2 },
        },
      ],
      onCodexLoad: async (_id, _options, target) => {
        if (++attempt === 1) throw new Error('Load interrupted')
        target?.apply({
          patches: [
            {
              op: 'entry.add',
              entry: { kind: 'user', id: 'u1', content: message('replayed'), at: 100 },
            },
          ],
          effects: [],
        })
      },
    })
    await h.sessions.open('empty')
    await h.sessions.retry('empty', 'win')
    expect(h.codexLoadCalls).toHaveLength(2)
    await h.prompt('empty')
    await h.sessions.flush()
    const saved = h.memThreads?.stored.get('empty')
    expect(userTextsOf(saved?.entries.map((e) => e.entry) ?? [])).toEqual([
      'replayed',
      'next question',
    ])
  })

  it('does not publish a late resume after archiving during the native check', async () => {
    const checking = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { h, id } = await pendingRetry(async () => {
      checking.resolve()
      await resume.promise
    })
    const retry = h.sessions.retry(id, 'win', { agentId: 'pi' })
    await checking.promise
    try {
      await h.sessions.archive(id, true, { withoutAgent: true })
    } finally {
      resume.resolve()
    }
    await expect(retry).rejects.toMatchObject({ code: 'busy' })
    expect((await h.saved(id))?.agentId).toBe('codex')
    expect(h.piResumeCalls).toHaveLength(0)
    expect(h.piNewCalls).toHaveLength(1)
  })

  it('retries fresh creation with the chosen model, mode and all local turns', async () => {
    let fail = true
    const { h, id } = await failedReopen({
      onEnsureReady: async (agent) => {
        if (fail && agent === 'pi') throw new Error('Agent unavailable')
      },
    })
    await h.sessions.retry(id, 'win', {
      agentId: 'pi',
      options: { model: 'example/opus', mode: 'default' },
    })
    expect(h.sessions.summary(id).status).toBe('failed')
    fail = false
    await h.sessions.retry(id, 'win')
    await h.prompt(id)
    expect(h.piPrompts[0]).toMatchObject({ model: 'example/opus', mode: 'default' })
    expect(h.piPrompts[0]?.text).toContain('first question')
    expect(h.piPrompts[0]?.text).toContain('middle question')
  })

  it('does not mark a connecting switch-back turn as failed on shutdown', async () => {
    let blocking = false
    const checking = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const tailChecked = Promise.withResolvers<void>()
    const h = await createSwitchBackHarness({
      outside: {
        lastRequest: async () => null,
        holder: async (agent) => {
          if (blocking && agent === 'codex') {
            checking.resolve()
            await release.promise
          }
          return null
        },
        tail: async (agent) => {
          if (blocking && agent === 'codex') tailChecked.resolve()
          return null
        },
      },
    })
    const id = await h.start('codex')
    await h.change(id, claude)
    await h.sessions.switchAgentFromTool(id, { agentId: 'codex' })
    expect(h.sessions.summary(id).acpSessionId).toBe(codexThreadId(1))
    expect((await h.saved(id))?.lastTurn?.reason).toBe('end_turn')

    blocking = true
    await h.sessions.prompt(id, message('third question'))
    await checking.promise
    try {
      h.sessions.shutdown()
    } finally {
      release.resolve()
    }
    await tailChecked.promise
    await new Promise((resolve) => setImmediate(resolve))
    await h.sessions.flush()

    expect((await h.saved(id))?.lastTurn).toBeUndefined()
    expect(h.sessions.summary(id).status).not.toBe('failed')
  })
})
