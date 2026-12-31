// A `codex app-server` keeps the account it started with (#1471), so a conversation it refused goes
// on in a new process once the user has signed in again, and no turn is cut off for that.

import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostSettings } from '@shared/settings'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentFolders } from '../../main/agent-folders'
import { SettingsStore } from '../../main/settings'
import type { AgentLauncher } from '../agent-manager/deps'
import type { ExitInfo } from '../agent-process'
import { CODEX_DRIVER } from '../codex/driver'
import type { ProcessDriver } from '../driver'
import { FakeAppServer, threadResponse, turn } from '../testing/fake-app-server'
import {
  inProcessLauncher,
  loadFakeAgent,
  startTestHost,
  type TestHost,
  type TestPort,
} from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const ADA = 'ada@example.com'
const GRACE = 'grace@example.com'

const roots: string[] = []
const hosts: TestHost[] = []
const proxies: Server[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const proxy of proxies.splice(0)) proxy.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

interface CodexProcess {
  /** The account it read as it started. */
  readonly account: string
  readonly proxy: string | undefined
  /** What the conversations asked it, in order. */
  readonly asked: string[]
  readonly server: FakeAppServer
}

class CodexCli {
  /** The account the last `codex login` left for the next process to read. */
  stored = ADA
  signedOut = false
  beforeStop?: () => Promise<void>
  beforeAuthenticate?: () => Promise<void>
  beforeAccountRead?: () => Promise<void>
  /** The account whose turns are refused from now on. */
  ended: string | null = null
  /** A turn that asks for `long` ends with this, whatever became of its account since. */
  long: Promise<'answered' | 'refused'> = Promise.resolve('answered')
  readonly processes: CodexProcess[] = []
  /** Counted over all processes: a conversation keeps its id in the next one. */
  private threads = 0

  /** The app's own driver, but for the login, which would run a program. */
  readonly driver: ProcessDriver = {
    ...CODEX_DRIVER,
    connect: (transport, options) =>
      Object.assign(CODEX_DRIVER.connect(transport, options), {
        logout: async () => {
          this.signedOut = true
        },
        authenticate: async () => {
          await this.beforeAuthenticate?.()
          this.signedOut = false
          this.stored = GRACE
        },
      }),
  }

  launcher(base: AgentLauncher): AgentLauncher {
    return {
      launch: (def, spec, env, output) => {
        // The host starts the fake agent as well, for titles.
        if (def.id !== 'codex') return base.launch(def, spec, env, output)
        const { server } = this.start(env['HTTPS_PROXY'])
        const exited = Promise.withResolvers<ExitInfo>()
        const exit = (info: ExitInfo): Promise<ExitInfo> => {
          server.close()
          exited.resolve(info)
          return exited.promise
        }
        return {
          pid: null,
          startedAt: Date.now(),
          transport: server.transport,
          exited: exited.promise,
          get hasExited() {
            return server.closed
          },
          stop: async () => {
            if (server === this.processes[0]?.server) await this.beforeStop?.()
            return exit({ code: 0, signal: null })
          },
          kill: async () => void (await exit({ code: null, signal: 'SIGKILL' })),
        }
      },
    }
  }

  private start(proxy: string | undefined): CodexProcess {
    const account = this.stored
    const signedOut = this.signedOut
    const asked: string[] = []
    const server = new FakeAppServer()
      .on('account/read', async () => {
        await this.beforeAccountRead?.()
        if (signedOut) return { account: null, requiresOpenaiAuth: true }
        return {
          account: { type: 'chatgpt', email: account, planType: 'plus' },
          requiresOpenaiAuth: true,
        }
      })
      .on('thread/start', ({ cwd }) =>
        threadResponse(`thread-${++this.threads}`, { cwd: cwd as string }),
      )
      .on('turn/start', ({ threadId, input }, server) => {
        const turnId = server.nextTurnId()
        const said = (input as { text?: string }[]).map((part) => part.text ?? '').join('')
        // What the user typed follows the app's own notes. A title is asked for in more than a word.
        const text = said.split('\n').at(-1)!
        if (/^\w+$/.test(text)) asked.push(text)
        setTimeout(async () => {
          const ids = { threadId, turnId }
          const ended = account === this.ended
          if (text === 'long' ? (await this.long) === 'refused' && account === ADA : ended) {
            const error = {
              message: 'unexpected status 401 Unauthorized',
              codexErrorInfo: 'unauthorized' as const,
              additionalDetails: null,
            }
            server.notify('error', { ...ids, error, willRetry: false })
            server.notify('turn/completed', { ...ids, turn: turn(turnId, 'failed', error) })
            return
          }
          const item = { type: 'agentMessage', id: `reply-${turnId}`, text: `answered ${text}` }
          server.notify('item/completed', { ...ids, item })
          server.notify('turn/completed', { ...ids, turn: turn(turnId, 'completed') })
        }, 0)
        return { turn: turn(turnId) }
      })
    const started = { account, proxy, asked, server }
    this.processes.push(started)
    return started
  }
}

async function start(store?: SettingsStore, cli = new CodexCli()) {
  const agentId = store?.get().addedAgents[0]?.id ?? 'codex'
  const host = await startTestHost({
    fakeAs: ['codex'],
    protocols: { codex: 'codex-app-server' },
    drivers: { 'codex-app-server': cli.driver },
    launcher: cli.launcher(inProcessLauncher(await loadFakeAgent())),
    agentTimings: { signInAskMs: 1, signInSameMs: 20 },
  })
  hosts.push(host)
  const { settings } = host.host as unknown as { settings: HostSettings }
  const registered = {
    ...settings,
    addedAgents: store?.get().addedAgents ?? [],
    disabledAgents: store?.get().disabledAgents ?? settings.disabledAgents,
  }
  if (store) await host.host.updateSettings(registered)
  const window = host.connect()
  const create = async (): Promise<string> => {
    const { id } = await window.request('sessions.create', {
      agentId,
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')
    return id
  }
  const signIn = (): Promise<unknown> =>
    window.request('agents.authenticate', {
      agentId,
      methodId: 'chat-gpt',
      signInId: 'sign-in',
    })
  const setProxy = async (): Promise<string> => {
    // One that takes no connections would pass for the reason of a refusal.
    const proxy = createServer()
    proxies.push(proxy)
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    await host.host.updateSettings({ ...registered, proxy: { mode: 'custom', url, noProxy: '' } })
    return url
  }
  const status = async () => {
    const codex = (await window.request('agents.list', undefined)).find(({ id }) => id === agentId)!
    const { signIn, account, signInWaits } = codex
    return { signIn, email: account?.email, waits: signInWaits === true }
  }
  return { cli, host, window, create, signIn, setProxy, status, registered }
}

const send = (window: TestPort, sessionId: string, text: string): Promise<unknown> =>
  window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] })

const answered = (window: TestPort, sessionId: string, text: string): Promise<void> =>
  window.untilEntry(
    sessionId,
    (entry) => entry.kind === 'agent' && entry.markdown.includes(`answered ${text}`),
  )

async function registration() {
  const root = await mkdtemp(join(tmpdir(), 'codex-registration-'))
  roots.push(root)
  const store = await SettingsStore.load(root)
  const folders = new AgentFolders(store, join(root, 'agents'), vi.fn(), () => {}, root)
  const id = await folders.add('codex', 'Work', null)
  const { configDir } = store.get().addedAgents[0]!
  const marker = join(configDir, 'marker')
  const auth = join(configDir, 'auth.json')
  await writeFile(marker, 'keep')
  await writeFile(auth, '{}')
  const confirm = (window: TestPort, expected: string) =>
    folders.remove(id, false, undefined, expected, (verifyLogin) =>
      window.request('agents.list', verifyLogin ? { verifyLogin } : undefined),
    )
  const remove = (window: TestPort, email?: string) => {
    const key = email ? 'email:' + email : 'name:Work'
    const hash = createHash('sha256').update(id + '\n' + key).digest('hex')
    return confirm(window, 'legacy:' + hash)
  }
  return { store, id, marker, auth, remove, confirm }
}

it.each(['terminal', 'external', 'refused', 'waiting'])(
  'verifies the login during a busy change (%s)',
  async (mode) => {
    const { store, id, marker, auth, remove } = await registration()
    const { cli, window, create, host, status } = await start(store)
    const busy = await create()
    const waiting = mode === 'waiting' ? await create() : busy
    const pending = mode === 'waiting' || mode === 'refused'
    const long = Promise.withResolvers<'answered' | 'refused'>()
    cli.long = long.promise
    await send(window, busy, 'long')
    await vi.waitFor(() => expect(cli.processes[0]!.asked).toEqual(['long']))
    const signedIn = vi.spyOn(host.host.agents.hooks, 'signedIn')
    try {
      if (mode === 'waiting') {
        cli.ended = ADA
        await send(window, waiting, 'second')
        await window.untilStatus(waiting, 'auth_required')
      }
      cli.stored = GRACE
      await writeFile(auth, '{ }')
      if (mode === 'terminal') {
        await window.request('agents.refreshAccount', { agentId: id, force: true, afterSignIn: true })
        expect(host.host.agents.status(id).signInPending).toBe(true)
      }
      await expect(remove(window, ADA)).rejects.toThrow('confirm again')
      if (!pending) {
        await window.request('agents.refreshAccount', { agentId: id, force: true })
        await expect(remove(window, ADA)).rejects.toThrow('confirm again')
      }
      expect(cli.processes[0]!.server.closed).toBe(false)
    } finally {
      long.resolve(mode === 'refused' ? 'refused' : 'answered')
    }
    if (mode === 'refused') await window.untilStatus(busy, 'auth_required')
    else await answered(window, busy, 'long')
    await vi.waitFor(() => expect(cli.processes[0]!.server.closed).toBe(true), { timeout: 10_000 })
    await vi.waitFor(async () => {
      expect(await status()).toMatchObject({ email: GRACE, waits: false })
      const [verified] = await window.request('agents.list', { verifyLogin: id })
      expect(verified?.account?.email).toBe(GRACE)
      expect(verified?.signInPending).toBeUndefined()
    })
    expect(store.get().addedAgents).toMatchObject([{ id }])
    expect(await readFile(marker, 'utf8')).toBe('keep')
    if (mode !== 'terminal') expect(signedIn).not.toHaveBeenCalledWith(id)
    if (pending) {
      expect(window.summary(waiting)?.status).toBe('auth_required')
      const text = mode === 'waiting' ? 'second' : 'long'
      const received = () => cli.processes.slice(1).flatMap((p) => p.asked)
      expect(received()).toEqual([])
      await window.request('sessions.retry', { sessionId: waiting })
      await answered(window, waiting, text)
      expect(received()).toEqual([text])
    } else {
      await remove(window, GRACE)
      expect(store.get().addedAgents).toEqual([])
    }
    expect(await readFile(marker, 'utf8')).toBe('keep')
    await store.flush()
  },
)

it.each(['stable', 'new login', 'settings'])('publishes an idle handoff (%s)', async (mode) => {
  const { store, id, auth, remove } = await registration()
  const { cli, host, window, create, status, registered } = await start(store)
  await create()
  cli.stored = GRACE
  cli.beforeStop = async () => {
    if (mode === 'new login') {
      cli.stored = 'third@example.invalid'
      await writeFile(auth, '{ }')
    }
    if (mode === 'settings') await host.host.updateSettings({ ...registered, agentOrder: [id] })
  }
  const signedIn = vi.spyOn(host.host.agents.hooks, 'signedIn')
  await expect(remove(window, ADA)).rejects.toThrow('confirm again')
  expect(store.get().addedAgents).toMatchObject([{ id }])
  expect(cli.processes[0]!.server.closed).toBe(true)
  expect(signedIn).not.toHaveBeenCalledWith(id)
  const listed = await status()
  if (mode === 'stable') {
    expect(listed.email).toBe(GRACE)
    await remove(window, GRACE)
    expect(store.get().addedAgents).toEqual([])
  } else expect(listed.email).not.toBe(GRACE)
  await store.flush()
})

it.each(['still out', 'disabled', 'failed', 'signing in', 'changed'])(
  'checks the registration after logout (%s)',
  async (scenario) => {
    const { store, id, marker, remove } = await registration()
    const { cli, window, create, signIn, host, registered } = await start(store)
    await create()
    await window.request('agents.logout', { agentId: id })
    if (scenario === 'disabled') {
      await host.host.updateSettings({ ...registered, disabledAgents: [id] })
    }
    const shown = (await window.request('agents.list', undefined)).find((a) => a.id === id)
    expect(shown).toMatchObject({ signIn: 'required', account: null, name: 'Work' })
    const count = cli.processes.length
    if (scenario === 'still out' || scenario === 'disabled') {
      await remove(window)
      expect(store.get().addedAgents).toEqual([])
      expect(cli.processes).toHaveLength(count + 1)
      expect(cli.processes.at(-1)!.server.closed).toBe(true)
      if (scenario === 'disabled') expect(host.host.agents.status(id).disabled).toBe(true)
    } else {
      if (scenario === 'signing in') {
        const started = Promise.withResolvers<void>()
        const finish = Promise.withResolvers<void>()
        cli.beforeAuthenticate = async () => {
          started.resolve()
          await finish.promise
        }
        const signingIn = signIn()
        await started.promise
        try {
          await expect(remove(window)).rejects.toThrow('confirm again')
        } finally {
          finish.resolve()
          await signingIn
        }
      } else {
        if (scenario === 'failed') {
          cli.beforeAccountRead = async () => {
            throw new Error('unavailable')
          }
        } else {
          cli.signedOut = false
          cli.stored = GRACE
        }
        await expect(remove(window)).rejects.toThrow('confirm again')
        if (scenario === 'changed') expect(host.host.agents.status(id).account?.email).toBe(GRACE)
      }
      expect(store.get().addedAgents).toMatchObject([{ id }])
    }
    expect(await readFile(marker, 'utf8')).toBe('keep')
    await store.flush()
  },
)

it.each(['same', 'changed'])('checks a restored disabled workspace (%s)', async (mode) => {
  const { id, store, marker, confirm } = await registration()
  store.update({ disabledAgents: [id] })
  const cli = new CodexCli()
  const workspace = mode === 'same' ? 'first' : 'second'
  const connect = cli.driver.connect
  cli.driver.connect = (transport, options) =>
    connect(transport, {
      ...options,
      hooks: { ...options.hooks, account: (a) => options.hooks.account({ ...a, id: workspace }) },
    })
  const { host, window } = await start(store, cli)
  const account = { id: 'first', kind: 'account', label: 'Work', email: ADA } as const
  host.host.agents.restore({ version: 1, agents: { [id]: { account, limits: [] } } })
  const listed = async () => (await window.request('agents.list', undefined)).find((a) => a.id === id)
  expect(await listed()).toMatchObject({ disabled: true, signIn: 'unknown', account })
  if (mode === 'changed') {
    await expect(confirm(window, 'first')).rejects.toThrow('confirm again')
    expect(await listed()).toMatchObject({ disabled: true, account: { id: workspace } })
  }
  await confirm(window, workspace)
  expect(store.get().addedAgents).toEqual([])
  expect(await readFile(marker, 'utf8')).toBe('keep')
  expect(host.host.agents.status(id).disabled).toBe(true)
  expect(await window.request('sessions.list', {})).toEqual([])
  await store.flush()
})

it.each(['restart', 'disable'])('checks the added Codex login after %s', async (mode) => {
  const { store, id, marker, auth, remove } = await registration()
  const first = await start(store)
  const { cli } = first
  const busy = await first.create()
  const long = Promise.withResolvers<'answered'>()
  cli.long = long.promise
  await send(first.window, busy, 'long')
  await vi.waitFor(() => expect(cli.processes[0]!.asked).toEqual(['long']))
  await first.signIn()
  expect(await first.status()).toMatchObject({ email: ADA, waits: true })
  const account = first.host.host.agents.status(id).account
  let current = first
  if (mode === 'restart') {
    await first.host.stop()
    current = await start(store, cli)
    current.host.host.agents.restore({ version: 1, agents: { [id]: { account, limits: [] } } })
  } else {
    await first.host.host.updateSettings({ ...first.registered, disabledAgents: [id] })
  }
  long.resolve('answered')
  const { window, host } = current
  const status = () => host.host.agents.status(id)
  expect(status()).toMatchObject({
    account: { email: ADA },
    signInPending: true,
  })
  const sessions = async () => (await window.request('sessions.list', {})).map((s) => s.id)
  const before = await sessions()
  const from = window.events.length
  const processes = cli.processes.length
  if (mode === 'disable') {
    cli.beforeAccountRead = async () => {
      throw new Error('unavailable')
    }
    await expect(remove(window, ADA)).rejects.toThrow('confirm again')
    expect(status().signInPending).toBe(true)
    // Even a matching answer cannot confirm a login that changed during the read.
    cli.beforeAccountRead = async () => {
      await writeFile(auth + '.next', '{}')
      await rename(auth + '.next', auth)
    }
    await expect(remove(window, GRACE)).rejects.toThrow('confirm again')
    expect(status().signInPending).toBe(true)
    expect(status().account?.email).toBe(ADA)
    delete cli.beforeAccountRead
  }
  await expect(remove(window, ADA)).rejects.toThrow('confirm again')
  expect(store.get().addedAgents).toMatchObject([{ id }])
  expect(await readFile(marker, 'utf8')).toBe('keep')
  expect(await current.status()).toMatchObject({ email: GRACE, waits: false })
  expect(status().signInPending).toBeUndefined()
  await remove(window, GRACE)
  expect(store.get().addedAgents).toEqual([])
  expect(await readFile(marker, 'utf8')).toBe('keep')
  expect(await sessions()).toEqual(before)
  const checks = cli.processes.slice(processes)
  expect(checks.length).toBeGreaterThan(0)
  for (const { server } of checks) {
    expect(server.closed).toBe(true)
    expect(server.sent('account/read')).toEqual([{ refreshToken: false }])
    expect(server.sent('thread/start')).toEqual([])
  }
  if (mode === 'disable') {
    expect(status().disabled).toBe(true)
    for (const event of window.events.slice(from)) {
      if (event.type === 'agent.status' && event.status.id === id) {
        expect(event.status.disabled).toBe(true)
      }
    }
  }
  await store.flush()
})

it.each([
  ["the agent's page", false],
  ["the app's terminal", true],
])('goes on with a refused message in a new process after a sign-in in %s', async (_, inApp) => {
  const { cli, window, create, signIn, status } = await start()
  const id = await create()
  await send(window, id, 'first')
  await answered(window, id, 'first')

  cli.ended = ADA
  await send(window, id, 'second')
  await window.untilStatus(id, 'auth_required')
  if (inApp) {
    cli.stored = GRACE
    const refresh = { agentId: 'codex', force: true, afterSignIn: true } as const
    await window.request('agents.refreshAccount', refresh)
    await window.request('sessions.retry', { sessionId: id })
  } else {
    await signIn()
  }
  await answered(window, id, 'second')
  expect(cli.processes).toMatchObject([
    { account: ADA, asked: ['first', 'second'] },
    { account: GRACE, asked: ['second'] },
  ])
  expect(await status()).toEqual({ signIn: 'signed-in', email: GRACE, waits: false })
})

it.each(['answered', 'refused'] as const)(
  'waits for the turn that runs in the old process, which ends %s',
  async (end) => {
    const { cli, window, create, signIn, status } = await start()
    const busy = await create()
    const refused = await create()
    const long = Promise.withResolvers<typeof end>()
    cli.long = long.promise
    await send(window, busy, 'long')
    await vi.waitFor(() => expect(cli.processes[0]!.asked).toEqual(['long']))

    cli.ended = ADA
    await send(window, refused, 'second')
    await window.untilStatus(refused, 'auth_required')
    await signIn()
    const from = window.events.length
    expect(await status()).toEqual({ signIn: 'signed-in', email: ADA, waits: true })

    long.resolve(end)
    await answered(window, busy, 'long')
    await answered(window, refused, 'second')
    // The old process was not asked again, for it would only have refused.
    const again = end === 'refused' ? ['long', 'second'] : ['second']
    expect(cli.processes.map(({ account, asked }) => [account, asked.toSorted()])).toEqual([
      [ADA, ['long', 'second']],
      [GRACE, again],
    ])
    expect(await status()).toEqual({ signIn: 'signed-in', email: GRACE, waits: false })
    const said = window.events
      .slice(from)
      .flatMap((event) =>
        event.type === 'agent.status' && event.status.id === 'codex' ? [event.status.signIn] : [],
      )
    expect(new Set(said)).toEqual(new Set(['signed-in']))
  },
)

it('retries a refused message through a proxy set since', async () => {
  const { cli, window, create, setProxy } = await start()
  const id = await create()
  cli.ended = ADA
  await send(window, id, 'first')
  await window.untilStatus(id, 'auth_required')

  const url = await setProxy()
  // A title still running in the old process can defer the proxy change.
  await vi.waitFor(() => expect(cli.processes[0]!.server.closed).toBe(true), { timeout: 10_000 })
  cli.ended = null
  await window.request('sessions.retry', { sessionId: id })
  await answered(window, id, 'first')
  expect(cli.processes).toMatchObject([
    { proxy: undefined, asked: ['first'] },
    { proxy: url, asked: ['first'] },
  ])
})

it('leaves the old proxy once the last turn there has ended', async () => {
  const { cli, window, create, setProxy } = await start()
  const busy = await create()
  const refused = await create()
  const long = Promise.withResolvers<'answered'>()
  cli.long = long.promise
  await send(window, busy, 'long')
  await vi.waitFor(() => expect(cli.processes[0]!.asked).toEqual(['long']))

  const url = await setProxy()
  cli.ended = ADA
  await send(window, refused, 'second')
  await window.untilStatus(refused, 'auth_required')
  long.resolve('answered')
  await answered(window, busy, 'long')
  await vi.waitFor(() => expect(cli.processes[0]!.server.closed).toBe(true))

  cli.ended = null
  await window.request('sessions.retry', { sessionId: refused })
  await answered(window, refused, 'second')
  expect(cli.processes.map(({ proxy }) => proxy)).toEqual([undefined, url])
})
