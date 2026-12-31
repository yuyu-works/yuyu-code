// What the host does once `codex login` ended, against made-up processes that answer as Codex 0.180.0
// does (#1471): one started after the login has its account at once, one that ran without an account
// finds it a while later, and one that ran with another account keeps that. None of them says so.

import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentAccount, AgentStatus, PlanLimit } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { AgentFolders } from '../../main/agent-folders'
import { SettingsStore } from '../../main/settings'
import { AgentManager } from '../agents'
import { CODEX } from '../agents/codex'
import { AgentRequestError, type AgentConnection, type AgentInit } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { ProcessDriver } from '../driver'
import { EnvironmentService } from '../shell-env'
import { tempFolder } from '../testing/temp'

const NONE: AgentAccount = { kind: 'none', label: '', email: null }
const ADA: AgentAccount = { kind: 'account', label: 'ChatGPT Plus', email: 'ada@example.com' }
const GRACE: AgentAccount = { kind: 'account', label: 'ChatGPT Pro', email: 'grace@example.com' }

const INIT: AgentInit = {
  name: 'Codex',
  version: '0.180.0',
  capabilities: {
    loadSession: true,
    listSessions: true,
    resumeSession: true,
    closeSession: true,
    deleteSession: false,
    forkSession: false,
    forkAtMessage: false,
    ownTitles: null,
    logout: true,
    authStatus: true,
    steering: false,
    mcpHttp: true,
    mcpSse: false,
    mcpStdio: true,
    prompt: { image: true, audio: false, embeddedContext: true },
  },
  authMethods: [{ id: 'chat-gpt', name: 'ChatGPT', type: 'agent', args: [], env: {} }],
  raw: null,
}

interface Options {
  before?: AgentAccount
  /** A session is in a turn, so its process may not be replaced. */
  busy?: boolean
  /** Pause the replacement process before it reports its account. */
  beforeSecondAccount?: () => Promise<void>
  /** How many times a process without an account still says so after a login. */
  late?: number
  /** How many times a process started after the login fails to read its account. */
  failing?: number
  waitMs?: number
}

async function codex(options: Options = {}) {
  const { before = NONE, late = 4, waitMs = 60_000 } = options
  const root = await tempFolder('kettu-codex-sign-in-')
  const { platform } = process
  const nodeRuntime = { command: process.execPath, env: {} }
  const state = {
    stored: before,
    busy: options.busy === true,
    failing: 0,
    onRead: (() => {}) as (account: AgentAccount) => void | Promise<void>,
    login: async (): Promise<void> => {},
    readLimits: async (): Promise<PlanLimit[]> => [],
  }
  const processes: { account: AgentAccount; late: number }[] = []
  const statuses: AgentStatus[] = []
  const logs: string[] = []
  const events: string[] = []
  let stops = 0
  let next = ADA

  const driver: ProcessDriver = {
    kind: 'process',
    reads: { limits: true },
    connect: (_transport, { hooks }) => {
      const own = { account: state.stored, late: 0 }
      const launch = processes.push(own)
      const readAuthStatus = async () => {
        if (state.failing > 0) {
          state.failing--
          return
        }
        if (own.account === NONE && own.late-- <= 0) own.account = state.stored
        events.push(`read ${own.account.email ?? own.account.kind}`)
        if (launch === 2 && options.beforeSecondAccount) await options.beforeSecondAccount()
        hooks.account(own.account)
        await state.onRead(own.account)
      }
      return {
        closed: new Promise<void>(() => {}),
        isClosed: false,
        initialize: async () => INIT,
        readAuthStatus,
        authenticate: async () => {
          await state.login()
          for (const running of processes) running.late = late
          state.failing = options.failing ?? 0
          state.stored = next
          events.push('login ended')
        },
        // Asks for the account once more, without waiting for the answer.
        logout: async () => {
          state.stored = NONE
          setTimeout(() => void readAuthStatus(), 0)
        },
        readLimits: () => state.readLimits(),
        newSession: async () => ({ sessionId: 'hidden', config: [] }),
        deleteSession: async () => {},
        closeSession: async () => {},
        close: () => {},
      } as unknown as AgentConnection
    },
  }
  const diagnostics = new Diagnostics()
  vi.spyOn(diagnostics, 'log').mockImplementation((_level, message) => void logs.push(message))
  const settings = {
    ...DEFAULT_SETTINGS,
    locale: 'en',
    initialSetupDone: true,
    agents: { codex: { enabled: true } },
    addedAgents: [],
    disabledAgents: [],
  } as unknown as HostSettings
  const agents = new AgentManager({
    catalog: [CODEX],
    platform,
    nodeRuntime,
    appVersion: '0.0.0-test',
    env: new EnvironmentService({
      platform,
      nodeRuntime,
      baseEnv: { PATH: '', HOME: root, USERPROFILE: root },
      resolve: async ({ baseEnv }) => ({
        env: baseEnv,
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      probe: async () => ({ nodeVersion: process.version, npmPath: null, nodePath: null }),
    }),
    homeDir: root,
    diagnostics,
    launcher: {
      launch: () => {
        const exited = Promise.withResolvers<{ code: number; signal: null }>()
        return {
          pid: 9000 + processes.length,
          startedAt: Date.now(),
          exited: exited.promise,
          hasExited: false,
          stop: async () => {
            stops++
            exited.resolve({ code: 0, signal: null })
            return { code: 0, signal: null }
          },
          kill: async () => exited.resolve({ code: 0, signal: null }),
          transport: {} as never,
        }
      },
    },
    drivers: { 'codex-app-server': driver },
    settings: () => settings,
    reportsDir: root,
    adaptersDir: root,
    detect: async () => ({
      state: 'available',
      spec: {
        command: '/made/up/codex',
        args: ['app-server'],
        env: {},
        shell: false,
        display: { command: 'codex', args: ['app-server'], env: {} },
      },
      adapter: null,
      cli: { path: '/made/up/codex', version: '0.180.0', variable: null, problem: null },
    }),
    timings: { signInAskMs: 1, signInSameMs: 5, signInWaitMs: waitMs },
    status: (status) => {
      statuses.push(status)
    },
    processes: () => {},
    authCommands: () => {},
  })
  onTestFinished(() => agents.stopAll())
  const live = (): number => (state.busy ? 1 : 0)
  agents.hooks = {
    ...agents.hooks,
    liveSessions: live,
    busySessions: live,
    optionsKnown: () => true,
    signedIn: () => events.push('signed in'),
  }
  await agents.list()
  await agents.ensureReady('codex')

  const status = () => {
    const { signIn, account, signInWaits } = agents.status('codex')
    return { signIn, email: account?.email ?? null, waits: signInWaits === true }
  }
  return {
    agents,
    state,
    status,
    logs,
    events,
    launches: () => processes.length,
    stops: () => stops,
    /** Signs in to `to`; returns every status sent from then on. */
    signIn: async (to: AgentAccount): Promise<AgentStatus[]> => {
      next = to
      const from = statuses.length
      events.length = 0
      await agents.authenticate('codex', 'chat-gpt', {
        device: false,
        portId: 'window',
        signInId: 'sign-in',
        openLink: () => {},
        authorized: () => events.push('authorized'),
      })
      return statuses.slice(from)
    },
  }
}

const signedInAs = ({ email }: AgentAccount) => ({ signIn: 'signed-in', email, waits: false })
const signIns = (sent: AgentStatus[]) => sent.map((status) => status.signIn)

it.each([
  { change: 'a first account', before: NONE, to: ADA },
  { change: 'another account', before: ADA, to: GRACE },
])('has $change from a new process once the sign-in ends', async ({ before, to }) => {
  const c = await codex({ before })
  const sent = await c.signIn(to)
  expect(c.status()).toEqual(signedInAs(to))
  expect(signIns(sent)).not.toContain('required')
  expect([c.stops(), c.launches()]).toEqual([1, 2])
  expect(c.events.filter((event) => event === 'signed in')).toHaveLength(1)
})

it('waits for a first account in the process a session is busy in', async () => {
  const c = await codex({ busy: true })
  // A session it refuses meanwhile was opened before it had the account.
  c.state.onRead = ({ kind }) => {
    if (kind === 'none') c.agents.authRequired('codex')
  }
  const sent = await c.signIn(ADA)
  expect(signIns(sent)).not.toContain('required')
  expect(c.status()).toEqual(signedInAs(ADA))
  expect([c.stops(), c.launches()]).toEqual([0, 1])
})

it('says another account waits for the busy session, then has it', async () => {
  const before = { ...ADA, id: 'ada' }
  const c = await codex({ before, busy: true })
  const dir = await tempFolder('codex-removal-')
  const settings = await SettingsStore.load(dir)
  const folders = new AgentFolders(settings, dir, vi.fn())
  const reading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  c.state.onRead = () => {
    reading.resolve()
    return resume.promise
  }
  const signingIn = c.signIn(GRACE)
  await reading.promise
  try {
    // The busy process still reports the old account before the wait is announced.
    expect(c.status()).toEqual(signedInAs(ADA))
    expect(c.agents.status('codex').account?.id).toBe(before.id)
    expect(c.events).toContain('authorized')
    await expect(
      folders.remove('codex', false, undefined, before.id, () => c.agents.list()),
    ).rejects.toThrow(/confirm again/i)
  } finally {
    resume.resolve()
    await signingIn
  }
  expect(c.status()).toEqual({ signIn: 'signed-in', email: ADA.email, waits: true })
  expect([c.stops(), c.launches()]).toEqual([0, 1])

  c.state.busy = false
  c.agents.sessionsChanged('codex')
  await vi.waitFor(() => expect(c.status()).toEqual(signedInAs(GRACE)))
  expect(c.agents.status('codex').signInPending).toBeUndefined()
  expect(c.logs).toEqual([])
})

it('refuses removal until the replacement process reports its account', async () => {
  const before = { ...ADA, id: 'ada' }
  const after = { ...GRACE, id: 'grace' }
  const reading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const c = await codex({
    before,
    busy: true,
    beforeSecondAccount: () => {
      reading.resolve()
      return resume.promise
    },
  })
  const dir = await tempFolder('codex-removal-')
  const settings = await SettingsStore.load(dir)
  settings.update({ agents: { codex: { enabled: true } } })
  const folders = new AgentFolders(settings, dir, vi.fn())
  await c.signIn(after)
  expect(c.status().waits).toBe(true)
  c.state.busy = false
  c.agents.sessionsChanged('codex')
  try {
    await reading.promise
    expect(c.launches()).toBe(2)
    expect(c.status().waits).toBe(false)
    expect(c.agents.status('codex')).toMatchObject({ registered: true, account: { id: before.id } })
    await expect(
      folders.remove('codex', false, undefined, before.id, () => c.agents.list()),
    ).rejects.toThrow(/confirm again/i)
    expect(settings.get().agents.codex?.enabled).toBe(true)
    expect(c.agents.status('codex').signInPending).toBe(true)
  } finally {
    resume.resolve()
  }
  await vi.waitFor(() => expect(c.status()).toEqual(signedInAs(after)))
  expect(c.agents.status('codex').account?.id).toBe(after.id)
  expect(c.agents.status('codex').signInPending).toBeUndefined()
})

it('replaces the process once, also when a new session starts the next one meanwhile', async () => {
  const c = await codex({ before: ADA, busy: true })
  await c.signIn(GRACE)
  c.state.busy = false
  c.agents.sessionsChanged('codex')
  await c.agents.ensureReady('codex')
  // The options are read again once the process is replaced, which that one answers as it is.
  await c.agents.readOptions('codex')
  expect([c.stops(), c.launches()]).toEqual([1, 2])
  expect(c.status()).toEqual(signedInAs(GRACE))
})

it('stays signed in when the busy process never has the account', async () => {
  const c = await codex({ busy: true, late: Infinity, waitMs: 5 })
  const sent = await c.signIn(ADA)
  // The usage is read from that process next, which says once more that it has none.
  await vi.waitFor(() => expect(c.agents.status('codex').limitsPending).toBeUndefined())
  expect(c.status()).toEqual({ signIn: 'signed-in', email: null, waits: true })
  expect(signIns(sent)).not.toContain('required')
  expect(c.logs).toHaveLength(1)
  expect(c.logs[0]).not.toMatch(/@|https?:/)
})

it('asks a new process again when it could not read its account', async () => {
  const c = await codex({ before: ADA, failing: 3 })
  await c.signIn(GRACE)
  expect(c.status()).toEqual(signedInAs(GRACE))

  const never = await codex({ before: ADA, failing: Infinity, waitMs: 5 })
  await never.signIn(GRACE)
  // Not the account from before, which that process does not have.
  expect(never.status()).toEqual({ signIn: 'signed-in', email: null, waits: false })
})

it('says the login ended before the account is read, and only when it did', async () => {
  const c = await codex({ busy: true, late: 0 })
  await c.signIn(ADA)
  const order = ['login ended', 'authorized', `read ${ADA.email}`, 'signed in']
  expect(c.events.slice(0, 4)).toEqual(order)

  c.state.login = async () => {
    throw new AgentRequestError('agent_error', 'refused')
  }
  await expect(c.signIn(GRACE)).rejects.toThrow()
  expect(c.events).not.toContain('authorized')
  expect(c.events).not.toContain('signed in')
  expect(c.status()).toEqual(signedInAs(ADA))
})

it('fails the sign-in when the agent is signed out before its account is read', async () => {
  const c = await codex({ busy: true, late: Infinity })
  const asked = Promise.withResolvers<void>()
  c.state.onRead = () => asked.resolve()
  const failed = expect(c.signIn(ADA)).rejects.toThrow()
  await asked.promise
  await c.agents.logout('codex')
  await failed
  expect(c.status()).toEqual({ signIn: 'required', email: null, waits: false })
  expect(c.events).not.toContain('signed in')
})

it('stays signed out while a busy session keeps the process that has the account', async () => {
  const c = await codex({ before: ADA, busy: true })
  const read = Promise.withResolvers<AgentAccount>()
  c.state.onRead = read.resolve
  await c.agents.logout('codex')
  expect(await read.promise).toEqual(ADA)
  expect(c.status()).toEqual({ signIn: 'required', email: null, waits: false })
  expect(c.stops()).toBe(0)

  await c.signIn(GRACE)
  expect(c.status()).toEqual({ signIn: 'signed-in', email: null, waits: true })
})

it('ends the process that has the account signed out of', async () => {
  const c = await codex({ before: ADA })
  await c.agents.logout('codex')
  expect([c.stops(), c.launches()]).toEqual([1, 1])
  await c.agents.ensureReady('codex')
  expect(c.status()).toEqual({ signIn: 'required', email: null, waits: false })
})

it('starts one process for requests that come together, as after a sign-in or sign-out', async () => {
  const c = await codex({ before: ADA })
  await c.agents.logout('codex')
  const runtimes = await Promise.all([1, 2, 3].map(() => c.agents.ensureReady('codex')))
  expect(new Set(runtimes).size).toBe(1)
  expect([c.stops(), c.launches()]).toEqual([1, 2])
})

it('says the usage is being read after a sign-in, not that the last read failed', async () => {
  const c = await codex({ before: ADA })
  c.state.readLimits = async () => {
    throw new Error('token expired')
  }
  await expect(c.agents.refreshLimits('codex', { force: true })).rejects.toThrow()
  expect(c.agents.status('codex').limitsError).toContain('token expired')

  const reading = Promise.withResolvers<PlanLimit[]>()
  c.state.readLimits = () => reading.promise
  await c.signIn(ADA)
  expect(c.agents.status('codex')).toMatchObject({ limitsPending: true })
  expect(c.agents.status('codex').limitsError).toBeUndefined()
  reading.resolve([])
  await vi.waitFor(() => expect(c.agents.status('codex').limitsPending).toBeUndefined())
})
