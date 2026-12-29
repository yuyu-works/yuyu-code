// A `codex app-server` keeps the account it started with (#1471), so a conversation it refused goes
// on in a new process once the user has signed in again, and no turn is cut off for that.

import { createServer, type AddressInfo, type Server } from 'node:net'
import type { HostSettings } from '@shared/settings'
import { afterEach, expect, it, vi } from 'vitest'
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

const hosts: TestHost[] = []
const proxies: Server[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const proxy of proxies.splice(0)) proxy.close()
})

interface CodexProcess {
  /** The account it read as it started. */
  readonly account: string | null
  readonly proxy: string | undefined
  /** What the conversations asked it, in order. */
  readonly asked: string[]
  readonly server: FakeAppServer
}

class CodexCli {
  /** The account the last `codex login` left for the next process to read. */
  stored: string | null = ADA
  /** The account whose turns are refused from now on. */
  ended: string | null = null
  /** A turn that asks for `long` ends with this, whatever became of its account since. */
  long: Promise<'answered' | 'refused'> = Promise.resolve('answered')
  crash!: () => void
  readonly processes: CodexProcess[] = []
  /** Counted over all processes: a conversation keeps its id in the next one. */
  private threads = 0

  /** The app's own driver, but for the login, which would run a program. */
  readonly driver: ProcessDriver = {
    ...CODEX_DRIVER,
    connect: (transport, options) =>
      Object.assign(CODEX_DRIVER.connect(transport, options), {
        authenticate: async () => void (this.stored = GRACE),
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
        this.crash = () => void exit({ code: 1, signal: null })
        return {
          pid: null,
          startedAt: Date.now(),
          transport: server.transport,
          exited: exited.promise,
          get hasExited() {
            return server.closed
          },
          stop: () => exit({ code: 0, signal: null }),
          kill: async () => void (await exit({ code: null, signal: 'SIGKILL' })),
        }
      },
    }
  }

  private start(proxy: string | undefined): CodexProcess {
    const account = this.stored
    const asked: string[] = []
    const server = new FakeAppServer()
      .on('account/read', () => ({
        account: account ? { type: 'chatgpt', email: account, planType: 'plus' } : null,
        requiresOpenaiAuth: true,
      }))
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

async function start() {
  const cli = new CodexCli()
  const host = await startTestHost({
    fakeAs: ['codex'],
    protocols: { codex: 'codex-app-server' },
    drivers: { 'codex-app-server': cli.driver },
    launcher: cli.launcher(inProcessLauncher(await loadFakeAgent())),
    agentTimings: { signInAskMs: 1, signInSameMs: 20 },
  })
  hosts.push(host)
  const window = host.connect()
  const create = async (): Promise<string> => {
    const { id } = await window.request('sessions.create', {
      agentId: 'codex',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')
    return id
  }
  const signIn = (): Promise<unknown> =>
    window.request('agents.authenticate', {
      agentId: 'codex',
      methodId: 'chat-gpt',
      signInId: 'sign-in',
    })
  const setProxy = async (): Promise<string> => {
    // One that takes no connections would pass for the reason of a refusal.
    const proxy = createServer()
    proxies.push(proxy)
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const { settings } = host.host as unknown as { settings: HostSettings }
    await host.host.updateSettings({ ...settings, proxy: { mode: 'custom', url, noProxy: '' } })
    return url
  }
  const status = async () => {
    const codex = (await window.request('agents.list', undefined)).find(({ id }) => id === 'codex')!
    const { signIn, account, signInWaits } = codex
    return { signIn, email: account?.email, waits: signInWaits === true }
  }
  return { cli, window, create, signIn, setProxy, status }
}

const send = (window: TestPort, sessionId: string, text: string): Promise<unknown> =>
  window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] })

const answered = (window: TestPort, sessionId: string, text: string): Promise<void> =>
  window.untilEntry(
    sessionId,
    (entry) => entry.kind === 'agent' && entry.markdown.includes(`answered ${text}`),
  )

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

it.each(['answered', 'refused', 'crashed', 'crashed without an account'] as const)(
  'resumes the refused message only with a signed-in replacement (%s)',
  async (end) => {
    const { cli, window, create, signIn, status } = await start()
    const busy = await create()
    const refused = await create()
    const long = Promise.withResolvers<'answered' | 'refused'>()
    cli.long = long.promise
    await send(window, busy, 'long')
    await vi.waitFor(() => expect(cli.processes[0]!.asked).toEqual(['long']))

    cli.ended = ADA
    await send(window, refused, 'second')
    await window.untilStatus(refused, 'auth_required')
    await signIn()
    const from = window.events.length
    expect(await status()).toEqual({ signIn: 'signed-in', email: ADA, waits: true })

    if (end === 'crashed' || end === 'crashed without an account') {
      if (end === 'crashed without an account') cli.stored = null
      cli.crash()
      await window.untilStatus(busy, 'closed')
      if (end === 'crashed without an account') {
        await vi.waitFor(async () => expect((await status()).signIn).toBe('required'))
        expect(window.summary(refused)?.status).toBe('auth_required')
        expect(cli.processes.map(({ asked }) => asked)).toEqual([['long', 'second'], []])
        return
      }
    } else {
      long.resolve(end)
      await answered(window, busy, 'long')
    }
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
