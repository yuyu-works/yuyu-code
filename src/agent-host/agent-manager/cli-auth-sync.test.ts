// Batch 3 CLI harness auth/config sync tests:
// - DeepSeek: .env in credentialsStamp, same-route key rotation recycles idle dsh + lifts
//   credentialExpired, and route === null clears stale account/balance cleanly.
// - Gemini: FolderConnections.authenticate/logout recycles idle open connection without closing
//   held; plain forced refreshAccount recycles idle gemini runtime.
// - Pi: authRequired clears stale modelProviders; accountSnapshot tracks modelProviders changes.
// - ZCode: syncZCodeSignIn lifts credentialExpired on disk credential changes; ZCodeConnection
//   honors spec.env for readAuthStatus.
// - GLM: list() reconciles credentials.json without spawning a process.
// - Hermes: hermesConfigWatchTargets + HERMES_OPTIONS_FRESHNESS.syncExternal recycles idle runtime.
// - Kimi: stay in the selected region after expiry or refusal.
// - Kiro: keep the active profile when the matching sign-in is refused.
// - MiniMax: 0.8.x expired OAuth raises RenewalDueError; 0.8.x anonymous logout beats older 0.7.x.
// - Mistral Vibe: version upgrade clears limitsUnsupported.
// - Kilo & Auggie: 401 / auth-required exits sign out cleanly and invalid JSON never throws raw SyntaxError.

import { createHash } from 'node:crypto'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { hermesConfigWatchTargets } from '../acp/hermes-config'
import { AgentManager } from '../agents'
import { AUGGIE } from '../agents/auggie'
import { DEEPSEEK } from '../agents/deepseek'
import { GEMINI } from '../agents/gemini'
import { GLM } from '../agents/glm'
import { HERMES } from '../agents/hermes'
import { MISTRAL_VIBE } from '../agents/mistral-vibe'
import { PI } from '../agents/pi'
import { ZCODE } from '../agents/zcode'
import type { AgentDefinition } from '../catalog'
import type { AgentConnection, AgentInit, ConnectionHooks } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { ProcessDriver } from '../driver'
import {
  clearApiKey as clearDshKey,
  credentialsStamp,
  dshAuthWatchTargets,
  writeApiKey as writeDshKey,
} from '../dsh/credentials'
import { FolderConnections } from '../folder-connections'
import { glmCredentialsFile, writeGlmKey } from '../glm/credentials'
import { TextRing } from '../ring'
import { EnvironmentService } from '../shell-env'
import { tempFolder } from '../testing/temp'
import { readAuggieAccount } from '../vendor-usage/auggie'
import { readKimiCodeUsage } from '../vendor-usage/kimi-code'
import { readKiroUsage } from '../vendor-usage/kiro'
import { readMiniMaxCodeUsage } from '../vendor-usage/minimax-code'
import { RenewalDueError, SignInMissingError, UsageReadError } from '../vendor-usage/stored-sign-in'
import { ZCodeConnection } from '../zcode/connection'
import { ZCODE_DATA_BASE_DIR_VAR, zcodeCredentialsFile } from '../zcode/credentials'
import { accountIdentityChanged, accountSnapshot } from './accounts'
import { HERMES_OPTIONS_FRESHNESS } from './options-freshness'
import type { Slot } from './slot'

const BASE_CAPS: AgentInit['capabilities'] = {
  loadSession: true,
  listSessions: true,
  resumeSession: true,
  closeSession: true,
  deleteSession: false,
  forkSession: false,
  forkAtMessage: false,
  ownTitles: null,
  logout: false,
  steering: false,
  mcpHttp: false,
  mcpSse: false,
  mcpStdio: false,
  prompt: { image: false, audio: false, embeddedContext: false },
}

function makeSettings(agents: HostSettings['agents']): HostSettings {
  return {
    locale: 'en',
    initialSetupDone: true,
    agents,
    addedAgents: [],
    disabledAgents: [],
    proxy: DEFAULT_SETTINGS.proxy,
    git: DEFAULT_SETTINGS.git,
    mcp: DEFAULT_SETTINGS.mcp,
    marketplace: DEFAULT_SETTINGS.marketplace,
    startModes: DEFAULT_SETTINGS.startModes,
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    usage: { fromComputer: false },
    sessionTitles: true,
    promptSuggestions: true,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: null,
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

async function createCliHarness(options: {
  def: AgentDefinition
  version: string
  runProgram?: NonNullable<ConstructorParameters<typeof AgentManager>[0]['runProgram']>
  fetch?: typeof globalThis.fetch
  createConnection?: (hooks: ConnectionHooks, launchIndex: number) => AgentConnection
}) {
  const root = await tempFolder(`kettu-batch3-${options.def.id}-`)
  const platform: Platform = process.platform === 'win32' ? 'win32' : process.platform
  const nodeRuntime = { command: process.execPath, env: {} }
  const settings = makeSettings({ [options.def.id]: { enabled: true } })
  const env = new EnvironmentService({
    platform,
    nodeRuntime,
    baseEnv: { PATH: '', HOME: root, USERPROFILE: root, DSH_HOME: path.join(root, '.dsh') },
    resolve: async ({ baseEnv }) => ({
      env: baseEnv,
      source: 'inherited',
      shell: null,
      durationMs: 0,
      warning: null,
    }),
    probe: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
  })

  let launches = 0
  let stops = 0
  let cliVersion = options.version
  const driver: ProcessDriver = {
    kind: 'process',
    connect: (_transport, ctx) =>
      options.createConnection
        ? options.createConnection(ctx.hooks, launches)
        : ({
            closed: new Promise<void>(() => {}),
            isClosed: false,
            initialize: async () => ({
              name: options.def.name,
              version: cliVersion,
              capabilities: BASE_CAPS,
              authMethods: [],
              raw: {},
            }),
            authenticate: async () => {},
            logout: async () => {},
            close: () => {},
          } as unknown as AgentConnection),
  }

  const agents = new AgentManager({
    catalog: [options.def],
    platform,
    nodeRuntime,
    appVersion: '0.1.90',
    homeDir: root,
    env,
    diagnostics: new Diagnostics(),
    ...(options.runProgram ? { runProgram: options.runProgram } : {}),
    ...(options.fetch
      ? {
          network: {
            fetchFor: () => options.fetch!,
            routeFor: () => null,
          } as never,
        }
      : {}),
    detect: async () => ({
      state: 'available',
      spec: {
        command: `/usr/local/bin/${options.def.id}`,
        args: [],
        env: {},
        shell: false,
        display: { command: `/usr/local/bin/${options.def.id}`, args: [], env: {} },
      },
      adapter: null,
      cli: {
        path: `/usr/local/bin/${options.def.id}`,
        version: cliVersion,
        variable: null,
        problem: null,
      },
    }),
    launcher: {
      launch: () => {
        launches++
        let resolveExit!: () => void
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve) => {
            resolveExit = () => resolve({ code: 0, signal: null })
          },
        )
        const run = {
          pid: 30000 + launches,
          startedAt: Date.now(),
          exited,
          hasExited: false,
          stop: async () => {
            if (!run.hasExited) {
              run.hasExited = true
              stops++
              resolveExit()
            }
            return { code: 0, signal: null }
          },
          kill: async () => {
            if (!run.hasExited) {
              run.hasExited = true
              stops++
              resolveExit()
            }
          },
          transport: { close: () => {} } as never,
        }
        return run
      },
    },
    drivers: {
      acp: driver,
      'acp-folders': driver,
      'acp-providers': driver,
      'dsh-sdk': driver,
      'pi-rpc': driver,
    },
    settings: () => settings,
    reportsDir: path.join(root, 'reports'),
    adaptersDir: root,
    status: () => {},
    processes: () => {},
    authCommands: () => {},
  })

  agents.hooks = {
    liveSessions: () => 0,
    busySessions: () => 0,
    agentExited: () => {},
    signedIn: () => {},
    accountChanged: async () => {},
    optionsKnown: () => true,
    optionsSeen: () => {},
    configChanged: () => {},
  }

  await agents.list()
  return {
    agents,
    root,
    platform,
    launches: () => launches,
    stops: () => stops,
    setVersion: (v: string) => {
      cliVersion = v
    },
  }
}

describe('Batch 3 CLI harness auth and config sync', () => {
  const managers: AgentManager[] = []
  const track = (m: AgentManager) => {
    managers.push(m)
    return m
  }

  afterEach(async () => {
    while (managers.length > 0) {
      await managers.pop()!.stopAll()
    }
    vi.restoreAllMocks()
  })

  async function withDeepSeekBalance() {
    const fetch = vi.fn(async () =>
      Response.json({
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: '58' }],
      }),
    )
    const h = await createCliHarness({ def: DEEPSEEK, version: '0.3.0', fetch })
    track(h.agents)
    const save = () => h.agents.setApiKey('deepseek', { key: 'sk-first' })
    const balance = () => h.agents.status('deepseek').balance
    await save()
    await h.agents.refreshAccount('deepseek', { force: true })
    const original = balance()!
    expect(original.balances[0]?.amount).toBe(58)
    return { agents: h.agents, save, fetch, balance, original }
  }

  it('keeps the DeepSeek balance and timestamp offline after saving the same key', async () => {
    const { agents, save, fetch, balance, original } = await withDeepSeekBalance()
    fetch.mockRejectedValue(new Error('offline'))
    await save()
    expect.soft(balance()).toEqual(original)
    await agents.refreshAccount('deepseek')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(balance()).toMatchObject({
      state: 'error',
      balances: original.balances,
      observedAt: original.observedAt,
    })
  })

  it.each(['second save first', 'offline refresh first', 'save before offline response'])(
    'keeps the DeepSeek balance across overlapping same-key operations (%s)',
    async (order) => {
      const { agents, save, fetch, balance, original } = await withDeepSeekBalance()
      const credentials = await import('../dsh/credentials')
      const read = credentials.readBalanceCredentials
      const resume = Promise.withResolvers<void>()
      const response = Promise.withResolvers<void>()
      const snapshot = vi
        .spyOn(credentials, 'readBalanceCredentials')
        .mockImplementationOnce(async (env) => {
          await resume.promise
          return read(env)
        })
      const saving = save()
      try {
        await vi.waitFor(() => expect(snapshot).toHaveBeenCalledOnce())
        if (order === 'second save first') {
          await save()
        } else {
          fetch.mockImplementationOnce(async () => {
            await response.promise
            throw new Error('offline')
          })
          const refresh = agents.refreshAccount('deepseek')
          await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
          if (order === 'save before offline response') {
            resume.resolve()
            await saving
          }
          response.resolve()
          await refresh
        }
      } finally {
        resume.resolve()
        response.resolve()
        await saving
      }
      expect(balance()).toMatchObject({
        state: order === 'second save first' ? 'ready' : 'error',
        balances: original.balances,
        observedAt: original.observedAt,
      })
    },
  )

  it.each(['offline', 'ready', 'cleared', 'external'])(
    'discards a late DeepSeek balance after key rotation (%s)',
    async (state) => {
      const response = (amount: number) =>
        Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: String(amount) }],
        })
      let release!: (reply: Response) => void
      const pending = new Promise<Response>((resolve) => {
        release = resolve
      })
      const fetch = vi.fn(async () => response(11))
      const h = await createCliHarness({ def: DEEPSEEK, version: '0.3.0', fetch })
      track(h.agents)
      const refresh = () => h.agents.refreshAccount('deepseek', { force: true })
      const balance = () => h.agents.status('deepseek').balance
      await h.agents.setApiKey('deepseek', { key: 'sk-first' })
      await refresh()
      expect(balance()?.balances[0]?.amount).toBe(11)
      fetch.mockImplementationOnce(() => pending)
      const first = refresh()
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      try {
        if (state === 'cleared') await h.agents.clearApiKey('deepseek')
        else if (state === 'external') await writeDshKey(path.join(h.root, '.dsh'), 'sk-next')
        else await h.agents.setApiKey('deepseek', { key: 'sk-next' })
        if (state !== 'external') expect.soft(balance()).toBeNull()
        if (state !== 'cleared') {
          if (state === 'offline') fetch.mockRejectedValueOnce(new Error('offline'))
          else fetch.mockResolvedValueOnce(response(27))
          const second = refresh()
          await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3), { timeout: 3000 })
          await second
        }
      } finally {
        release(response(42))
        await first
      }
      if (state === 'cleared') {
        expect(balance()).toBeNull()
        expect(h.agents.status('deepseek').account).toBeNull()
      } else if (state === 'offline')
        expect(balance()).toMatchObject({ state: 'error', balances: [] })
      else expect(balance()?.balances[0]?.amount).toBe(27)
    },
  )

  it('keeps the next DeepSeek read shared after the previous key finishes', async () => {
    let releaseA!: (response: Response) => void
    let releaseB!: (response: Response) => void
    const a = new Promise<Response>((resolve) => {
      releaseA = resolve
    })
    const b = new Promise<Response>((resolve) => {
      releaseB = resolve
    })
    const fetch = vi.fn(() => b).mockImplementationOnce(() => a)
    const h = await createCliHarness({ def: DEEPSEEK, version: '0.3.0', fetch })
    track(h.agents)
    const refresh = () => h.agents.refreshAccount('deepseek', { force: true })
    await h.agents.setApiKey('deepseek', { key: 'sk-first' })
    const first = refresh()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await h.agents.setApiKey('deepseek', { key: 'sk-next' })
    const second = refresh()
    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2), { timeout: 2000 })
      releaseA(
        Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '42' }],
        }),
      )
      await first
      expect(h.agents.status('deepseek').balance).toBeNull()
      const credentials = await import('../dsh/credentials')
      const snapshot = vi.spyOn(credentials, 'readBalanceCredentials')
      const shared = refresh()
      await vi.waitFor(() => expect(snapshot).toHaveBeenCalled())
      await snapshot.mock.results[0]!.value
      releaseB(
        Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '27' }],
        }),
      )
      await Promise.all([second, shared])
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(h.agents.status('deepseek').balance?.balances[0]?.amount).toBe(27)
    } finally {
      releaseA(new Response(null, { status: 503 }))
      releaseB(new Response(null, { status: 503 }))
      await Promise.all([first, second])
    }
  })

  it('tracks .env in DeepSeek credentialsStamp, recycles idle dsh on key rotation, and clears stale account when route disappears', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '10.00' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    const h = await createCliHarness({
      def: DEEPSEEK,
      version: '0.3.0',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    })
    track(h.agents)

    const dshDir = path.join(h.root, '.dsh')
    await writeDshKey(dshDir, 'sk-dsh-1')
    expect(dshAuthWatchTargets(dshDir)).toEqual([
      { dir: dshDir, names: ['.credentials.yaml', '.env'] },
    ])

    // .env mtime is included in credentialsStamp.
    const beforeStamp = await credentialsStamp({ DSH_HOME: dshDir })
    const envFile = path.join(dshDir, '.env')
    await writeFile(envFile, 'DEEPSEEK_API_KEY=sk-env\n', 'utf8')
    const future = new Date(Date.now() + 5_000)
    await utimes(envFile, future, future)
    expect(await credentialsStamp({ DSH_HOME: dshDir })).toBeGreaterThan(beforeStamp)
    await rm(envFile, { force: true })

    await h.agents.ensureReady('deepseek')
    await h.agents.refreshAccount('deepseek', { force: true })
    expect(h.agents.status('deepseek').account?.kind).toBe('api_key')
    expect(h.stops()).toBe(0)
    expect(h.agents.status('deepseek').balance?.balances).toMatchObject([{ amount: 10 }])

    // A failed refresh may reuse the balance only while the same key is selected.
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    await h.agents.refreshAccount('deepseek', { force: true })
    expect(h.agents.status('deepseek').balance).toMatchObject({
      state: 'error',
      balances: [{ amount: 10 }],
    })

    // Same-route API key rotation lifts credentialExpired and stops idle dsh runtime.
    h.agents.authRequired('deepseek', { credentialExpired: true })
    await writeDshKey(dshDir, 'sk-dsh-2-rotated')
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    await h.agents.refreshAccount('deepseek', { force: true })
    expect(h.agents.status('deepseek').balance).toMatchObject({ state: 'error', balances: [] })
    expect(h.stops()).toBe(1)
    expect(h.agents.status('deepseek').credentialExpired).toBeUndefined()
    expect(h.agents.status('deepseek').signIn).toBe('signed-in')

    // Removing the DeepSeek key clears the stale account/balance and reverts to unknown (not required).
    await clearDshKey(dshDir)
    await h.agents.refreshAccount('deepseek', { force: true })
    expect(h.agents.status('deepseek').account).toBeNull()
    expect(h.agents.status('deepseek').balance).toBeNull()
    expect(h.agents.status('deepseek').signIn).toBe('unknown')
  })

  it('recycles idle trusted open connection in FolderConnections.authenticate/logout and recycles idle Gemini on forced refresh', async () => {
    const makeConn = () => {
      let resolveClosed!: () => void
      const closed = new Promise<void>((r) => {
        resolveClosed = r
      })
      let closedFlag = false
      const conn = {
        closed,
        get isClosed() {
          return closedFlag
        },
        initialize: async () => ({
          name: 'Gemini',
          version: '0.20.0',
          capabilities: BASE_CAPS,
          authMethods: [],
          raw: {},
        }),
        authenticate: vi.fn(async () => {}),
        logout: vi.fn(async () => {}),
        newSession: vi.fn(async () => ({ sessionId: 's-1', config: [] })),
        closeSession: vi.fn(async () => {}),
        register: vi.fn(),
        close: vi.fn(() => {
          if (!closedFlag) {
            closedFlag = true
            resolveClosed()
          }
        }),
      }
      return conn
    }

    const held = makeConn()
    const opened: ReturnType<typeof makeConn>[] = []
    const fc = new FolderConnections({
      shared: false,
      make: (isHeld) => {
        if (isHeld) return held as unknown as AgentConnection
        const next = makeConn()
        opened.push(next)
        return next as unknown as AgentConnection
      },
    })
    await fc.initialize('0.1.90')
    await fc.newSession('/trusted', { projectTrusted: true })
    expect(opened).toHaveLength(1)
    await fc.closeSession('s-1')

    // Authenticate on held must close the idle open connection without closing held itself.
    await fc.authenticate('oauth')
    expect(opened[0]!.close).toHaveBeenCalledTimes(1)
    expect(held.isClosed).toBe(false)
    expect(fc.isClosed).toBe(false)

    // Next trusted session spawns a fresh open connection.
    await fc.newSession('/trusted', { projectTrusted: true })
    expect(opened).toHaveLength(2)
    await fc.closeSession('s-1')
    await fc.logout()
    expect(opened[1]!.close).toHaveBeenCalledTimes(1)
    expect(held.isClosed).toBe(false)
    fc.close()

    // Plain forced refreshAccount on Gemini recycles idle running process.
    const h = await createCliHarness({ def: GEMINI, version: '0.20.0' })
    track(h.agents)
    await h.agents.ensureReady('gemini')
    expect(h.launches()).toBe(1)
    await h.agents.refreshAccount('gemini', { force: true })
    expect(h.stops()).toBe(1)
  })

  it('clears Pi modelProviders on authRequired and detects provider list changes in accountSnapshot', async () => {
    const h = await createCliHarness({ def: PI, version: '1.8.0' })
    track(h.agents)
    const slot = (h.agents as unknown as { slot(id: string): Slot }).slot('pi')
    slot.modelProviders = [{ id: 'anthropic', models: 3 }]
    const before = accountSnapshot(slot)
    slot.modelProviders = [{ id: 'openai', models: 5 }]
    const after = accountSnapshot(slot)
    expect(accountIdentityChanged(before, after)).toBe(true)

    h.agents.authRequired('pi')
    expect(h.agents.status('pi').signIn).toBe('required')
    expect(h.agents.status('pi').modelProviders).toBeNull()
  })

  it('honors spec.env in ZCodeConnection.readAuthStatus and syncs GLM credentials in list()', async () => {
    const root = await tempFolder('kettu-zcode-specenv-')
    const dataDir = path.join(root, 'isolated-zcode')
    const platform: Platform = process.platform === 'win32' ? 'win32' : process.platform
    const credsFile = zcodeCredentialsFile({ [ZCODE_DATA_BASE_DIR_VAR]: dataDir }, root, platform)
    await mkdir(path.dirname(credsFile), { recursive: true })
    await writeFile(
      credsFile,
      JSON.stringify({ 'account-provider:zai:api-key': 'encrypted-test-key' }),
      'utf8',
    )

    const seenAccounts: unknown[] = []
    const conn = new ZCodeConnection({
      def: ZCODE,
      spec: {
        command: '/usr/local/bin/zcode',
        args: [],
        env: { [ZCODE_DATA_BASE_DIR_VAR]: dataDir },
        shell: false,
        display: { command: '/usr/local/bin/zcode', args: [], env: {} },
      },
      env: { HOME: root, USERPROFILE: root },
      home: root,
      platform: process.platform === 'win32' ? 'win32' : process.platform,
      spawn: (() => {
        throw new Error('should not spawn')
      }) as never,
      hooks: {
        account: (acct: unknown) => seenAccounts.push(acct),
        authState: () => {},
        log: () => {},
        ignored: () => {},
      } as never,
    })
    await conn.readAuthStatus()
    expect(seenAccounts.at(-1)).toMatchObject({ kind: 'api_key' })
    conn.close()

    // GLM list() picks up credentials.json without launching a process.
    const glm = await createCliHarness({ def: GLM, version: '1.0.0' })
    track(glm.agents)
    const glmFile = glmCredentialsFile({}, glm.root, glm.platform)
    await writeGlmKey(glmFile, 'sk-glm-list-test')
    await glm.agents.list()
    expect(glm.launches()).toBe(0)
    expect(glm.agents.status('glm').signIn).toBe('signed-in')
    expect(glm.agents.status('glm').account?.kind).toBe('api_key')
  })

  it('builds Hermes watch targets and recycles idle Hermes runtime via HERMES_OPTIONS_FRESHNESS.syncExternal', async () => {
    const targets = hermesConfigWatchTargets({
      env: { HERMES_HOME: '/opt/hermes' },
      home: '/home/dev',
      platform: 'linux',
    })
    expect(targets).toEqual([{ dir: '/opt/hermes', names: ['config.yaml', 'config.yml'] }])
    expect(HERMES_OPTIONS_FRESHNESS.refreshAfterAccountCheck).toBe(true)

    const h = await createCliHarness({ def: HERMES, version: '0.5.0' })
    track(h.agents)
    const hermesDir = path.join(h.root, '.hermes')
    await mkdir(hermesDir, { recursive: true })
    await writeFile(
      path.join(hermesDir, 'config.yaml'),
      'model:\n  default: claude-sonnet-4\n',
      'utf8',
    )
    await h.agents.ensureReady('hermes')
    await h.agents.noteOptionsObserved('hermes')

    // External edit to config.yaml -> syncExternal refreshes options and stops idle hermes process.
    await writeFile(path.join(hermesDir, 'config.yaml'), 'model:\n  default: gpt-5\n', 'utf8')
    const synced = await h.agents.syncExternalConfig('hermes')
    expect(synced).toBe(true)
    expect(h.stops()).toBe(1)
  })

  it('keeps Kimi Code usage in the selected region after expiry or refusal', async () => {
    const home = await tempFolder('kettu-kimi-dual-')
    const credsDir = path.join(home, '.kimi-code', 'credentials')
    await mkdir(credsDir, { recursive: true })
    const now = Date.now()
    const globalHash = createHash('sha256')
      .update(
        JSON.stringify({
          oauthHost: 'https://auth.kimi.ai',
          baseUrl: 'https://api.kimi.ai/coding/v1',
        }),
      )
      .digest('hex')
      .slice(0, 16)

    // Mainland (preferred default) token is expired, while global token is live.
    await writeFile(
      path.join(credsDir, 'kimi-code.json'),
      JSON.stringify({
        access_token: 'expired-mainland',
        refresh_token: 'refresh-mainland',
        expires_at: Math.floor((now - 60_000) / 1000),
      }),
      'utf8',
    )
    await writeFile(
      path.join(credsDir, `kimi-code-env-${globalHash}.json`),
      JSON.stringify({
        access_token: 'live-global',
        expires_at: Math.floor((now + 3_600_000) / 1000),
      }),
      'utf8',
    )

    const seenUrls: string[] = []
    const place: Parameters<typeof readKimiCodeUsage>[0] = {
      env: {},
      home,
      platform: 'linux',
      now,
      fetch: (async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        seenUrls.push(url)
        if (url === 'https://api.kimi.com/coding/v1/usages') {
          return new Response('Unauthorized', { status: 401 })
        }
        return new Response(
          JSON.stringify({
            usages: { limit_5h: { used_ratio: 0.25, reset_time: now + 3_600_000 } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof globalThis.fetch,
    }
    await expect(readKimiCodeUsage(place)).rejects.toBeInstanceOf(RenewalDueError)
    expect(seenUrls).toEqual([])
    await expect(readKimiCodeUsage({ ...place, now: now - 120_000 })).rejects.toMatchObject({
      status: 401,
    })
    expect(seenUrls).toEqual(['https://api.kimi.com/coding/v1/usages'])

    const usage = await readKimiCodeUsage({
      ...place,
      env: { KIMI_CODE_OAUTH_HOST: 'https://auth.kimi.ai' },
    })
    expect(seenUrls).toEqual([
      'https://api.kimi.com/coding/v1/usages',
      'https://api.kimi.ai/coding/v1/usages',
    ])
    expect(usage.limits[0]?.usedPercent).toBe(25)
  })

  it('never substitutes a social login for a refused Kiro workspace profile', async () => {
    const dir = await tempFolder('kettu-kiro-dual-')
    const dbPath = path.join(dir, 'data.sqlite3')
    const req = createRequire(import.meta.url)
    const { DatabaseSync } = req('node:sqlite') as typeof import('node:sqlite')
    const db = new DatabaseSync(dbPath)
    const now = Date.now()
    const orgArn = 'arn:aws:codewhisperer:us-east-1:123456789012:profile/ORGPROFILE1'
    db.exec(`
      CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT);
    `)
    db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)').run(
      'kirocli:social:token',
      JSON.stringify({
        access_token: 'social-token',
        expires_at: new Date(now + 3_600_000).toISOString(),
        region: 'us-east-1',
      }),
    )
    db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)').run(
      'kirocli:odic:token',
      JSON.stringify({
        access_token: 'odic-token',
        expires_at: new Date(now + 3_600_000).toISOString(),
        profile_arn: orgArn,
        region: 'us-east-1',
      }),
    )
    db.prepare('INSERT INTO state (key, value) VALUES (?, ?)').run(
      'api.codewhisperer.profile',
      JSON.stringify({ arn: orgArn }),
    )
    db.close()

    const seenAuth: string[] = []
    let refused = false
    const place: Parameters<typeof readKiroUsage>[0] = {
      env: { KIRO_TEST_DB_PATH: dbPath },
      home: dir,
      platform: 'linux',
      now,
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        seenAuth.push(auth)
        if (refused && auth === 'Bearer odic-token') {
          return new Response('Unauthorized', { status: 401 })
        }
        return new Response(
          JSON.stringify({
            subscriptionInfo: { subscriptionTitle: 'Kiro Pro' },
            usageBreakdownList: [{ resourceType: 'CREDIT', currentUsage: 20, usageLimit: 100 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof globalThis.fetch,
    }
    const usage = await readKiroUsage(place)
    expect(seenAuth).toEqual(['Bearer odic-token'])
    expect(usage.tier).toBe('Kiro Pro')
    expect(usage.limits[0]?.amount).toEqual({ used: 20, total: 100, unit: 'credits' })

    refused = true
    seenAuth.length = 0
    await expect(readKiroUsage(place)).rejects.toMatchObject({ status: 401 })
    expect(seenAuth).toEqual(['Bearer odic-token'])

    const expired = new DatabaseSync(dbPath)
    expired.prepare('UPDATE auth_kv SET value = ? WHERE key = ?').run(
      JSON.stringify({
        access_token: 'expired-workspace',
        expires_at: new Date(now - 1000).toISOString(),
        profile_arn: orgArn,
      }),
      'kirocli:odic:token',
    )
    expired.close()
    seenAuth.length = 0
    await expect(readKiroUsage(place)).rejects.toThrow()
    expect(seenAuth).toEqual([])
  })

  it.each([true, false])(
    'keeps an expired MiniMax login in the configured region (renewable: %s)',
    async (renewable) => {
      const dir = await tempFolder('minimax-regions-')
      const authHome = path.join(dir, 'auth')
      const hash = createHash('sha256').update(`${authHome}\0mcode-public`).digest('base64url')
      const now = Date.now()
      const write = async (region: string, expiresAtMs: number) => {
        const folder = path.join(authHome, 'prod', region, 'mcode-public')
        await mkdir(folder, { recursive: true })
        const record = {
          accessToken: region,
          refreshToken: renewable ? 'renew' : undefined,
          expiresAtMs,
        }
        await writeFile(
          path.join(folder, 'auth.json'),
          JSON.stringify({
            schemaVersion: 1,
            records: { [`com.minimax.mcode.oauth.prod.${region}\0${hash}`]: record },
          }),
        )
      }
      await writeFile(path.join(dir, 'config.yaml'), 'region: cn\n')
      await write('cn', now + 1000)
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ model_remains: [{ current_interval_remaining_percent: 23 }] }),
      )
      const read = (at: number, region?: string) =>
        readMiniMaxCodeUsage({
          home: dir,
          env: { MINIMAX_DATA_DIR: dir, MAVIS_REGION: region },
          platform: 'linux',
          now: at,
          fetch,
        })
      const error = renewable ? RenewalDueError : UsageReadError
      await expect(read(now + 2000)).rejects.toBeInstanceOf(error)
      await write('en', now + 60000)
      await read(now)
      expect(fetch.mock.calls[0]?.[0]).toContain('www.minimaxi.com')
      await expect(read(now + 2000, 'cn')).rejects.toBeInstanceOf(error)
      await expect(read(now + 2000)).rejects.toBeInstanceOf(error)
      expect(fetch).toHaveBeenCalledTimes(1)
      await read(now + 2000, 'en')
      expect(fetch.mock.calls[1]?.[0]).toContain('platform.minimax.io')
    },
  )

  it('handles MiniMax 0.8.x expired OAuth with RenewalDueError and respects 0.8.x anonymous logout over older 0.7.x credentials', async () => {
    const dir = await tempFolder('kettu-minimax-v08-')
    const dataDir = path.join(dir, '.minimax')
    const now = Date.now()
    const authHome = path.resolve(dataDir, 'auth')
    const nsDir = path.join(authHome, 'prod', 'cn', 'mcode-public')
    const runtimeDir = path.join(dataDir, 'cli-auth', 'prod', 'cn')
    await mkdir(nsDir, { recursive: true })
    await mkdir(runtimeDir, { recursive: true })

    // 1. Expired 0.8.x OAuth token with refreshToken throws RenewalDueError instead of sending 401.
    const accountHash = createHash('sha256').update(`${authHome}\0mcode-public`).digest('base64url')
    await writeFile(
      path.join(nsDir, 'auth.json'),
      JSON.stringify({
        schemaVersion: 1,
        records: {
          [`com.minimax.mcode.oauth.prod.cn\0${accountHash}`]: {
            accessToken: 'expired-v08',
            refreshToken: 'refresh-v08',
            expiresAtMs: now - 60_000,
          },
        },
      }),
      'utf8',
    )
    await expect(
      readMiniMaxCodeUsage({
        env: { MINIMAX_DATA_DIR: dataDir },
        home: dir,
        platform: 'linux',
        now,
        fetch: (() => {
          throw new Error('must not call network for expired OAuth token')
        }) as unknown as typeof globalThis.fetch,
      }),
    ).rejects.toBeInstanceOf(RenewalDueError)

    // 2. Older 0.7.x local-runtime.auth.json must NOT override newer 0.8.x anonymous auth-state.json.
    const runtimeFile = path.join(runtimeDir, 'local-runtime.auth.json')
    await writeFile(
      runtimeFile,
      JSON.stringify({ auth: { accessToken: 'old-v07-token' }, updatedAtMs: now - 10_000 }),
      'utf8',
    )
    const older = new Date(now - 60_000)
    await utimes(runtimeFile, older, older)
    const stateFile = path.join(nsDir, 'auth-state.json')
    await writeFile(stateFile, JSON.stringify({ status: 'anonymous' }), 'utf8')
    const newer = new Date(now)
    await utimes(stateFile, newer, newer)

    await expect(
      readMiniMaxCodeUsage({
        env: { MINIMAX_DATA_DIR: dataDir },
        home: dir,
        platform: 'linux',
        now,
        fetch: (() => {
          throw new Error('must not use older 0.7.x token after 0.8.x logout')
        }) as unknown as typeof globalThis.fetch,
      }),
    ).rejects.toBeInstanceOf(SignInMissingError)
  })

  it('resets Mistral Vibe limitsUnsupported on version upgrade and signs Auggie out cleanly on 401 or invalid JSON', async () => {
    // 1. Mistral Vibe version upgrade clears limitsUnsupported.
    const mv = await createCliHarness({ def: MISTRAL_VIBE, version: '3.0.0' })
    track(mv.agents)
    const slot = (mv.agents as unknown as { slot(id: string): Slot }).slot('mistral-vibe')
    await mv.agents.ensureReady('mistral-vibe')
    slot.limitsUnsupported = true
    await mv.agents.stop('mistral-vibe')
    mv.setVersion('3.2.0')
    await mv.agents.ensureReady('mistral-vibe')
    expect(slot.limitsUnsupported).toBe(false)

    // 2. Auggie unauthenticated exit throws SignInMissingError, and invalid JSON returns null safely.
    await expect(
      readAuggieAccount('/usr/local/bin/auggie', [], {}, process.cwd(), Date.now(), {
        run: async () => {
          const output = new TextRing(1024)
          output.push('Error: Not logged in. Please sign in.')
          return {
            code: 1,
            signal: null,
            stdout: '',
            output,
            timedOut: false,
            aborted: false,
          }
        },
      }),
    ).rejects.toBeInstanceOf(SignInMissingError)

    const badJson = await readAuggieAccount(
      '/usr/local/bin/auggie',
      [],
      {},
      process.cwd(),
      Date.now(),
      {
        run: async () => ({
          code: 0,
          signal: null,
          stdout: 'not-valid-json',
          output: new TextRing(1024),
          timedOut: false,
          aborted: false,
        }),
      },
    )
    expect(badJson).toBeNull()

    // 3. Through AgentManager.refreshLimits, Auggie unauthenticated exit marks signIn = required.
    const auggie = await createCliHarness({
      def: AUGGIE,
      version: '0.37.0',
      runProgram: async () => ({
        code: 1,
        signal: null,
        stdout: 'Unauthorized: not authenticated',
        output: new TextRing(1024),
        timedOut: false,
        aborted: false,
      }),
    })
    track(auggie.agents)
    await auggie.agents.refreshLimits('auggie', { force: true })
    expect(auggie.agents.status('auggie').signIn).toBe('required')
  })
})
