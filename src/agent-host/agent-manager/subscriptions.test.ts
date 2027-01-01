// What an agent's status says of the subscription of the account it is on. Every account, day and
// token here is made up, in a temporary home.

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentAccount, AgentStatus, PlanLimit } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import { AgentManager } from '../agents'
import { CLAUDE_CODE } from '../agents/claude-code'
import { CODEX } from '../agents/codex'
import type { AgentConnection, AgentInit, ConnectionHooks } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { AgentDriver } from '../driver'
import { TextRing } from '../ring'
import { EnvironmentService } from '../shell-env'
import { parseAgentsFile, type AgentsFile } from '../storage'
import { tempFolder } from '../testing/temp'
import { readCodexAccountId } from '../vendor-usage/codex'

const CLAUDE: AgentId = 'claude-code'
const CHATGPT: AgentId = 'codex'
const MINUTE = 60_000
const ADA = 'ada@example.com'
const BEN = 'ben@example.com'
const TOKEN = 'made-up-access-token'

/** Noon here, so the day is the same in every time zone the tests run in. */
const noon = (year: number, month: number, day: number): number =>
  new Date(year, month - 1, day, 12).getTime()
const NOW = noon(2026, 12, 26)
/** When the vendor refuses, after the setup, whose waits move the made-up clock. */
const REFUSED = NOW + 60 * MINUTE

const INIT = {
  name: 'made up',
  version: '1.0.0',
  capabilities: { authStatus: true, logout: true, prompt: {} },
  authMethods: [],
  raw: null,
} as unknown as AgentInit

const limit = (usedPercent: number | null): PlanLimit => ({
  window: 'five_hour',
  label: '5-hour',
  usedPercent,
  resetsAt: Date.now() + 60 * MINUTE,
  state: 'ok',
  observedAt: Date.now(),
})

const jwt = (claims: object): string =>
  ['{"alg":"none"}', JSON.stringify(claims), 'signature']
    .map((part) => Buffer.from(part).toString('base64url'))
    .join('.')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

/** A computer with a made-up Claude Code and Codex, whose sign-ins and usage the test decides. */
async function computer(kept?: AgentsFile) {
  const home = await tempFolder('kettu-subscriptions-')
  const program = path.join(home, 'program')
  await writeFile(program, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await mkdir(path.join(home, '.claude'), { recursive: true })
  await mkdir(path.join(home, '.codex'), { recursive: true })
  const state = { limits: [] as PlanLimit[] }
  const nodeRuntime = { command: process.execPath, env: {} }
  const { platform } = process
  const hooks: Partial<Record<AgentId, ConnectionHooks>> = {}
  const connection = (more: object): AgentConnection =>
    ({
      closed: new Promise<void>(() => {}),
      isClosed: false,
      initialize: async () => INIT,
      readLimits: async () => state.limits,
      logout: async () => {},
      close: () => {},
      ...more,
    }) as unknown as AgentConnection
  const drivers: Record<string, AgentDriver> = {
    'claude-sdk': {
      kind: 'hosted',
      reads: { limits: true },
      connect: (context) => {
        hooks[CLAUDE] = context.hooks
        return connection({})
      },
    },
    'codex-app-server': {
      kind: 'process',
      reads: { limits: true },
      connect: (_transport, context) => {
        hooks[CHATGPT] = context.hooks
        return connection({ readAuthStatus: async () => {} })
      },
    },
  }
  const settings = {
    ...DEFAULT_SETTINGS,
    locale: 'en',
    initialSetupDone: true,
    agents: { 'claude-code': { enabled: true }, codex: { enabled: true, binaryPath: program } },
    addedAgents: [],
    disabledAgents: [],
    usage: { fromComputer: false },
    downloadService: false,
  } as unknown as HostSettings
  const diagnostics = new Diagnostics()
  const sent: AgentStatus[] = []
  let claudeEmail: string | undefined
  let remembered: AgentsFile = { version: 1, agents: {} }
  const agents = new AgentManager({
    catalog: [CLAUDE_CODE, CODEX],
    platform,
    nodeRuntime,
    appVersion: '0.0.0-test',
    env: new EnvironmentService({
      platform,
      nodeRuntime,
      baseEnv: { PATH: '/usr/bin', HOME: home, USERPROFILE: home },
      resolve: async ({ baseEnv }) => ({
        env: baseEnv,
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: process.version, npmPath: null, nodePath: null }),
    }),
    homeDir: home,
    diagnostics,
    launcher: {
      launch: () =>
        ({
          transport: { kind: 'stdio', stdin: null, stdout: null },
          pid: 4242,
          startedAt: Date.now(),
          exited: new Promise<never>(() => {}),
          stop: async () => ({ code: 0, signal: null }),
        }) as never,
    },
    drivers,
    settings: () => settings,
    reportsDir: path.join(home, 'reports'),
    adaptersDir: home,
    detect: async () => ({
      state: 'available',
      spec: {
        command: program,
        args: [],
        env: { CLAUDE_CODE_EXECUTABLE: program },
        shell: false,
        display: { command: program, args: [], env: {} },
        cli: program,
      },
      adapter: null,
      cli: { path: program, version: '2.1.358', variable: null, problem: null },
    }),
    runProgram: async () => ({
      code: 0,
      signal: null,
      output: new TextRing(4096),
      stdout: JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        apiProvider: 'firstParty',
        email: claudeEmail,
        subscriptionType: 'pro',
      }),
      timedOut: false,
      aborted: false,
    }),
    // No cooldown, so every refresh asks, and the look at what is due comes at once.
    timings: { limitsMs: 0, limitsBackgroundMs: 20 },
    status: (status) => sent.push(status),
    remember: (file) => {
      remembered = file
    },
    processes: () => {},
    authCommands: () => {},
  })
  onTestFinished(() => agents.stopAll())
  if (kept) agents.restore(kept)
  await agents.detectAll()

  const subscription = (agentId = CLAUDE) => agents.status(agentId).subscription
  /** The agent's own process tells which account it is on. */
  const onAccount = async (agentId: AgentId, account: AgentAccount): Promise<void> => {
    await agents.ensureReady(agentId)
    hooks[agentId]!.account(account)
  }
  const codexHome = path.join(home, '.codex')
  async function writeCodex(
    file: string,
    until: number | null,
    checkedAt: number,
    workspace = `workspace-of-${file}`,
  ) {
    const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
    const idToken = jwt({
      email: file,
      'https://api.openai.com/auth': {
        chatgpt_account_id: workspace,
        chatgpt_subscription_active_until: iso(until),
        chatgpt_subscription_last_checked: iso(checkedAt),
      },
    })
    await writeFile(
      path.join(codexHome, 'auth.json'),
      JSON.stringify({
        tokens: { id_token: idToken, access_token: TOKEN, account_id: workspace },
      }),
    )
  }
  return {
    codexHome,
    writeCodex,
    agents,
    diagnostics,
    state,
    sent,
    subscription,
    onAccount,
    /** What the next start reads back from the disk. */
    onDisk: (): AgentsFile =>
      parseAgentsFile(JSON.parse(JSON.stringify(remembered))) as unknown as AgentsFile,
    /** Signs Claude Code in to `email`, whose subscription began then by its own file. */
    async claude(email: string, began?: number | null) {
      const oauthAccount = {
        emailAddress: email,
        planDisplayName: 'Claude Pro',
        ...(began === undefined
          ? {}
          : { subscriptionCreatedAt: began === null ? null : new Date(began).toISOString() }),
      }
      await writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount }))
      const previous = agents.status(CLAUDE).account?.email
      claudeEmail = email
      if (previous && previous !== email) {
        await agents.refreshAccount(CLAUDE, { afterSignIn: true, force: true })
        expect(agents.status(CLAUDE).account?.email).toBe(email)
      }
      await onAccount(CLAUDE, { kind: 'account', label: 'Claude Pro', email })
    },
    /** Signs Codex in to `email`, with what the vendor put into its ID token of the plan. */
    async codex(email: string, until: number | null, checkedAt: number, file = email) {
      await writeCodex(file, until, checkedAt)
      await onAccount(CHATGPT, { kind: 'account', label: 'ChatGPT Plus', email })
    },
  }
}

describe('the day', () => {
  it('restores both accounts even when the first subscription began at an invalid time', async () => {
    const kept = parseAgentsFile({
      agents: {
        [CLAUDE]: {
          account: { kind: 'account', label: 'Claude Pro', email: ADA },
          subscription: { began: 1e20, renews: true },
        },
        [CHATGPT]: {
          account: { kind: 'account', label: 'ChatGPT Plus', email: BEN },
          subscription: { exact: { until: noon(2027, 1, 18) } },
        },
      },
    })
    if (typeof kept === 'string') throw new Error(kept)
    const c = await computer(kept)
    expect(c.subscription()).toEqual({ renews: true, renewsSet: true })
    expect(c.subscription(CHATGPT)?.date?.day).toBe('2027-01-18')
  })

  it('keeps the date of the current workspace when the same email signs in elsewhere', async () => {
    const c = await computer()
    await c.writeCodex(ADA, noon(2027, 1, 18), NOW, 'a')
    const id = await readCodexAccountId(c.codexHome, ADA)
    if (!id) throw new Error('Missing workspace id')
    await c.onAccount(CHATGPT, { kind: 'account', label: 'ChatGPT Plus', email: ADA, id })
    const slot = Reflect.get(c.agents, 'slots').get(CHATGPT)
    await c.agents.subscriptions.readDays(slot)
    expect(c.subscription(CHATGPT)?.date?.day).toBe('2027-01-18')

    await c.writeCodex(ADA, noon(2027, 2, 20), NOW, 'b')
    await c.agents.subscriptions.readDays(slot)
    expect(c.subscription(CHATGPT)?.date?.day).toBe('2027-01-18')
  })

  it('ignores out-of-range subscription times in sign-in files', async () => {
    const c = await computer()
    await c.codex(ADA, noon(2027, 1, 18), noon(1900, 1, 1))
    await c.agents.subscriptions.readDays(Reflect.get(c.agents, 'slots').get(CHATGPT))
    expect(c.subscription(CHATGPT)?.date).toEqual({ day: '2027-01-18', source: 'exact' })
  })

  it('is estimated from the day a Claude subscription began, and moves on with the calendar', async () => {
    const c = await computer()
    await c.claude(ADA, noon(2026, 8, 31))
    await vi.waitFor(() =>
      expect(c.subscription()).toEqual({
        date: { day: '2026-12-31', source: 'estimated' },
        renews: true,
      }),
    )
    // Nobody asks: the clients hear of the next day by themselves.
    c.agents.startLimitReads()
    for (const [now, day] of [
      [noon(2027, 2, 1), '2027-02-28'],
      [noon(2027, 3, 1), '2027-03-31'],
    ] as const) {
      c.sent.length = 0
      vi.setSystemTime(now)
      await vi.waitFor(() =>
        expect(c.sent.find(({ id }) => id === CLAUDE)?.subscription?.date?.day).toBe(day),
      )
    }
  })

  it('is what the ChatGPT sign-in holds, told with its last check once that is old', async () => {
    const c = await computer()
    const checkedAt = noon(2026, 12, 20)
    await c.codex(ADA, noon(2027, 1, 18), checkedAt)
    await vi.waitFor(() =>
      expect(c.subscription(CHATGPT)).toEqual({
        date: { day: '2027-01-18', source: 'exact', checkedAt },
        renews: false,
      }),
    )
    vi.setSystemTime(noon(2027, 1, 4))
    expect(c.subscription(CHATGPT)?.date?.asOf).toBe('2026-12-20')
    // Past the day without a refusal, nothing has stopped.
    vi.setSystemTime(noon(2027, 1, 25))
    expect(c.subscription(CHATGPT)).toMatchObject({ date: { day: '2027-01-18' } })
    expect(c.subscription(CHATGPT)).not.toHaveProperty('stopped')
    expect(c.agents.status(CHATGPT)).toMatchObject({ state: 'ready', signIn: 'signed-in' })
  })

  it('is not taken from the sign-in of another account', async () => {
    const c = await computer()
    await c.codex(ADA, noon(2027, 1, 18), NOW, BEN)
    await c.agents.subscriptions.readDays(Reflect.get(c.agents, 'slots').get(CHATGPT))
    expect(c.subscription(CHATGPT)).toEqual({ renews: false })
  })

  it('is the one the user set, a past one too, until they take it back', async () => {
    const c = await computer()
    await c.codex(ADA, noon(2027, 1, 18), noon(2026, 12, 20))
    await vi.waitFor(() => expect(c.subscription(CHATGPT)?.date?.source).toBe('exact'))
    vi.setSystemTime(NOW + MINUTE)
    c.agents.subscriptions.set(CHATGPT, { day: '2026-02-03', renews: true })
    const set = {
      date: { day: '2026-02-03', source: 'user', checkedAt: NOW + MINUTE },
      renews: true,
      renewsSet: true,
    }
    expect(c.subscription(CHATGPT)).toEqual(set)
    expect(c.sent.at(-1)?.subscription).toEqual(set)
    const after = await computer(c.onDisk())
    await after.codex(ADA, noon(2027, 1, 18), noon(2026, 12, 20))
    expect(after.subscription(CHATGPT)).toEqual(set)

    c.agents.subscriptions.set(CHATGPT, { renews: null })
    expect(c.subscription(CHATGPT)).toEqual({ date: set.date, renews: false })
    c.agents.subscriptions.set(CHATGPT, { day: null })
    expect(c.subscription(CHATGPT)?.date).toMatchObject({ day: '2027-01-18', source: 'exact' })
  })

  it('is absent, and cannot be set, on an account without a subscription', async () => {
    const c = await computer()
    await c.onAccount(CLAUDE, { kind: 'api_key', label: 'API key', email: null })
    expect(c.agents.status(CLAUDE)).not.toHaveProperty('subscription')
    expect(() => c.agents.subscriptions.set(CLAUDE, { day: '2027-01-01' })).toThrow(
      expect.objectContaining({ code: 'invalid_params' }),
    )
  })
})

describe('a stopped subscription', () => {
  it('stays stopped through a restart and the limits kept from before', async () => {
    const before = await computer()
    await before.claude(ADA)
    before.state.limits = [limit(40)]
    await before.agents.refreshLimits(CLAUDE, { force: true })
    for (const at of [REFUSED, REFUSED + 5 * MINUTE]) {
      vi.setSystemTime(at)
      before.agents.subscriptions.refused(CLAUDE, at)
    }
    // From the first refusal on, and nobody is asked to sign in for it.
    expect(before.subscription()?.stopped).toEqual({ at: REFUSED })
    expect(before.agents.status(CLAUDE)).toMatchObject({ state: 'ready', signIn: 'signed-in' })
    expect(before.agents.status(CLAUDE).credentialExpired).not.toBe(true)

    vi.setSystemTime(REFUSED + 60 * MINUTE)
    const after = await computer(before.onDisk())
    expect(after.agents.status(CLAUDE).limits).toHaveLength(1)
    expect(after.subscription()?.stopped).toEqual({ at: REFUSED })
    const refusals: AgentId[] = []
    after.agents.subscriptions.onRefused = (id) => refusals.push(id)
    await after.claude(ADA)
    expect(after.subscription()?.stopped).toEqual({ at: REFUSED })
    expect(refusals).toEqual([])
    after.agents.subscriptions.refused(CLAUDE, Date.now())
    expect(refusals).toEqual([CLAUDE])
    expect(after.subscription()?.stopped).toEqual({ at: REFUSED })
  })

  it('works again once a read of the limits asked for later tells of them', async () => {
    const c = await computer()
    await c.claude(ADA)
    vi.setSystemTime(REFUSED)
    c.agents.subscriptions.refused(CLAUDE, REFUSED)
    const read = async (at: number, limits: PlanLimit[]) => {
      vi.setSystemTime(at)
      c.state.limits = limits
      await c.agents.refreshLimits(CLAUDE, { force: true })
      return c.subscription()?.stopped
    }
    // Within a minute, Claude Code may answer with what it read before the refusal.
    expect(await read(REFUSED + MINUTE, [limit(40)])).toEqual({ at: REFUSED })
    // It answers nothing when the read fails, and the windows from before stay.
    expect(await read(REFUSED + 9 * MINUTE, [])).toEqual({ at: REFUSED })
    expect(c.agents.status(CLAUDE).limits).toHaveLength(1)
    expect(await read(REFUSED + 9 * MINUTE, [limit(null)])).toEqual({ at: REFUSED })
    expect(await read(REFUSED + 9 * MINUTE, [limit(2)])).toBeUndefined()
    expect(c.onDisk().agents[CLAUDE]?.subscription).toBeUndefined()
  })

  it('works again once a later turn is answered', async () => {
    const c = await computer()
    await c.claude(ADA)
    const { subscriptions } = c.agents
    vi.setSystemTime(REFUSED)
    subscriptions.refused(CLAUDE, REFUSED - MINUTE)
    vi.setSystemTime(REFUSED + MINUTE)
    // Begun before the refusal, and a command of Claude Code's own, which asks no vendor.
    subscriptions.answered(CLAUDE, REFUSED - MINUTE, 20)
    subscriptions.answered(CLAUDE, REFUSED + MINUTE, 0)
    // Nor does a sign-in or a session that only started.
    c.agents.signedIn(CLAUDE)
    c.agents.signedIn(CLAUDE, { verified: true })
    expect(c.subscription()?.stopped).toEqual({ at: REFUSED })
    subscriptions.answered(CLAUDE, REFUSED + MINUTE, 20)
    expect(c.subscription()).not.toHaveProperty('stopped')
    expect(c.onDisk().agents[CLAUDE]?.subscription).toBeUndefined()
  })
})

describe('another account', () => {
  it('starts without the days, the choices and the stop of the one before', async () => {
    const c = await computer()
    await c.claude(ADA, noon(2026, 8, 31))
    await vi.waitFor(() => expect(c.subscription()?.date).toBeDefined())
    vi.setSystemTime(REFUSED)
    c.agents.subscriptions.set(CLAUDE, { day: '2027-01-05', renews: false })
    c.agents.subscriptions.refused(CLAUDE, REFUSED)

    vi.setSystemTime(REFUSED + MINUTE)
    // The same account again keeps them all.
    await c.claude(ADA, noon(2026, 8, 31))
    expect(c.subscription()).toMatchObject({
      date: { day: '2027-01-05' },
      renewsSet: true,
      stopped: { at: REFUSED },
    })
    await c.claude(BEN)
    expect(c.subscription()).toEqual({ renews: false })
    expect(JSON.stringify(c.onDisk())).not.toContain('2027-01-05')
    // A turn that began on the account before says nothing of this one.
    c.agents.subscriptions.refused(CLAUDE, REFUSED)
    expect(c.subscription()).not.toHaveProperty('stopped')
  })

  it('is told from the one before after a restart too', async () => {
    const before = await computer()
    await before.claude(ADA)
    vi.setSystemTime(REFUSED)
    before.agents.subscriptions.set(CLAUDE, { day: '2027-01-05' })
    before.agents.subscriptions.refused(CLAUDE, REFUSED)
    const after = await computer(before.onDisk())
    await after.claude(BEN, noon(2026, 12, 2))
    await vi.waitFor(() =>
      expect(after.subscription()).toEqual({
        date: { day: '2027-01-02', source: 'estimated' },
        renews: true,
      }),
    )
  })

  it('finds nothing after a sign-out', async () => {
    const c = await computer()
    await c.codex(ADA, noon(2027, 1, 18), NOW)
    await vi.waitFor(() => expect(c.subscription(CHATGPT)?.date).toBeDefined())
    await c.agents.logout(CHATGPT)
    expect(c.agents.status(CHATGPT)).not.toHaveProperty('subscription')
    expect(c.onDisk().agents[CHATGPT]?.subscription).toBeUndefined()
  })
})

it('writes no day, address or token to the log', async () => {
  const c = await computer()
  await c.claude(ADA, noon(2026, 8, 31))
  await c.codex(BEN, noon(2027, 1, 18), noon(2026, 12, 20))
  await vi.waitFor(() => expect(c.subscription(CHATGPT)?.date).toBeDefined())
  vi.setSystemTime(REFUSED)
  c.agents.subscriptions.set(CHATGPT, { day: '2027-01-05' })
  c.agents.subscriptions.refused(CLAUDE, REFUSED)
  c.state.limits = [limit(3)]
  vi.setSystemTime(REFUSED + 5 * MINUTE)
  await c.agents.refreshLimits(CLAUDE, { force: true })
  const logged = JSON.stringify([
    c.diagnostics.logEntries(),
    ...[CLAUDE, CHATGPT].map((id) => c.diagnostics.agentRecords(id)),
  ])
  for (const secret of [ADA, BEN, TOKEN, '2026-08-31', '2026-12-31', '2027-01-18', '2027-01-05']) {
    expect(logged).not.toContain(secret)
  }
})
