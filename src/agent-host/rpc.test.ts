import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { REMOVED_PLUGIN_METHODS, type HostEvent } from '@shared/agent-host'
import type { Bot } from '@shared/bots'
import type { PortChannel } from '@shared/port-channel'
import type { PortDevice } from '@shared/remote/device'
import {
  applyPatches,
  type BotWorkRequestEntry,
  type DiffContent,
  type Patch,
  type ToolEntry,
} from '@shared/thread'
import { handoffCard } from './bots/handoff-card'
import { BotTargetCards, type BotTargetCardsHost } from './sessions/bot-target-cards'
import type { BotTargetWait, Live } from './sessions/live'
import { sessionsValidators } from './validate/methods/sessions'
import {
  DEVICE_INTERACTIVE_RUNNING,
  DEVICE_LIVE_RUNNING,
  DEVICE_REFRESH_RUNNING,
  DEVICE_RUNNING,
  DEVICE_WAITING,
  PortHub,
  marketRequestLocale,
  type Handlers,
  type Validators,
} from './rpc'
import { commandListHash } from './command-refs'

const DEVICE: PortDevice = { id: 'a'.repeat(32), name: 'Phone' }

interface Answer {
  type: string
  id: number
  result?: unknown
  error?: { code: string; message?: string }
}

class FakePort implements PortChannel<unknown> {
  readonly sent: Answer[] = []
  private listener: ((data: unknown) => void) | null = null
  private closeListener: (() => void) | null = null
  send(message: unknown): void {
    this.sent.push(message as Answer)
  }
  onMessage(listener: (data: unknown) => void): void {
    this.listener = listener
  }
  onClose(listener: () => void): void {
    this.closeListener = listener
  }
  close(): void {
    this.closeListener?.()
  }
  request(id: number, method: string, params: unknown): void {
    this.listener?.({ type: 'request', id, method, params })
  }
  answer(id: number): Answer | undefined {
    return this.sent.find((message) => message.id === id)
  }
}

/** A handler per method that waits until released, counting its calls. */
function hub(): {
  hub: PortHub
  calls: { method: string; params: unknown }[]
  release: (index?: number) => void
} {
  const calls: { method: string; params: unknown }[] = []
  const waiting: (() => void)[] = []
  const handler = (method: string) => (params: unknown) => {
    calls.push({ method, params })
    return new Promise((resolve) =>
      waiting.push(() => resolve({ method, params, n: calls.length })),
    )
  }
  const handlers = new Proxy({} as Handlers, { get: (_, method: string) => handler(method) })
  const validators = new Proxy({} as Validators, { get: () => (params: unknown) => params })
  return {
    hub: new PortHub({ handlers, validators, closed: () => {}, log: () => {} }),
    calls,
    release: (index = 0) => waiting.splice(index, 1)[0]?.(),
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const SUMMARY = { dayStarts: [1, 2, 3], from: 1, to: 4, scope: 'computer' }

describe('unavailable hosted services', () => {
  it('never reaches a connection or a Marketplace card download on either port', async () => {
    const { hub: h, calls } = hub()
    const methods = [
      'bots.externalConnect',
      'bots.externalRetry',
      'cards.preview',
      'cards.installMarketplace',
    ]
    for (const device of [undefined, DEVICE]) {
      const port = new FakePort()
      h.add(port, device)
      methods.forEach((method, id) => port.request(id, method, {}))
      await settle()
      methods.forEach((_, id) => {
        expect(port.answer(id)).toMatchObject({ type: 'error', error: { code: 'unknown_method' } })
      })
    }
    expect(calls).toEqual([])
  })
})

describe('a method that managed harness plugins', () => {
  it('answers that Kettu no longer manages them, and runs nothing', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    REMOVED_PLUGIN_METHODS.forEach((method, id) => port.request(id, method, {}))
    await settle()
    expect(calls).toEqual([])
    REMOVED_PLUGIN_METHODS.forEach((_, id) => {
      expect(port.answer(id)).toMatchObject({
        type: 'error',
        error: {
          code: 'unavailable',
          message: expect.stringMatching(/no longer manages .* plugins/) as string,
        },
      })
    })
  })
})

describe('paired handoff answers', () => {
  const method = 'sessions.answerBotTargetAccess'
  const allow = {
    sessionId: 's',
    entryId: 'e',
    decision: 'allow_once',
    projectMode: 'selected_projects',
    projectPaths: [],
    level: 'read',
    shown: ['handoff'],
  }
  const decline = { sessionId: 's', entryId: 'e', decision: 'decline' }
  const receipt = { decision: 'allow_once', projectMode: 'selected_projects', projectPaths: [] }
  const card = (text: string) =>
    handoffCard(
      { id: 'from', name: 'Triage', handle: 'triage' },
      { id: 'to', name: 'Ops', handle: 'ops' } as Bot,
      { text },
      'darwin',
    )

  function open(ask: ReturnType<typeof handoffCard>) {
    const live = {
      id: 's',
      thread: { session: { status: 'running' }, byId: {}, order: [] },
      origins: new Map(),
      lateCards: new Set(),
    } as unknown as Live
    const applyBotTargetGrant = vi.fn()
    const waits = new Map<string, BotTargetWait>()
    const cards = new BotTargetCards({
      deps: { applyBotTargetGrant },
      live: new Map([['s', live]]),
      botTargetWaits: waits,
      botTargetWaitKey: (session: string, entry: string) => session + '\n' + entry,
      now: () => 1,
      stopped: () => false,
      recordOf: () => ({}),
      nextId: () => 'e',
      titleOf: () => '',
      emit: (session: Live, patches: readonly Patch[]) => {
        session.thread = applyPatches(session.thread, patches)
        return true
      },
      update: () => {},
      touch: () => {},
      updateBadge: () => {},
      permissionAttention: () => {},
      stopWaiting: () => {},
      checkpoint: () => {},
    } as unknown as BotTargetCardsHost)
    const { answer } = cards.botTargetAccessAsked('s', ask, 60_000)!
    onTestFinished(() => {
      for (const wait of waits.values()) clearTimeout(wait.timer)
      expect(applyBotTargetGrant).not.toHaveBeenCalled()
    })
    const port = new FakePort()
    const handlers = {
      [method]: (p, { device }) =>
        cards.answerBotTargetAccess(
          p.sessionId,
          p.entryId,
          p.decision,
          p.projectMode,
          p.projectPaths,
          device ?? undefined,
          p.level,
          p.registerProject,
          p.unregisterProject,
          p.shown,
          p.grantRevision,
        ),
    } as Handlers
    const validators = sessionsValidators('darwin') as Validators
    new PortHub({ handlers, validators, closed: () => {}, log: () => {} }).add(port, DEVICE)
    let id = 0
    const send = async (params: unknown) => {
      const requestId = ++id
      port.request(requestId, method, params)
      return vi.waitUntil(() => port.answer(requestId))
    }
    return { send, answer, waits, entry: () => live.thread.byId.e }
  }

  it('settles a short job once without granting any project', async () => {
    const { send, answer, waits, entry } = open(card('Check the queue'))
    expect(await send(allow)).toMatchObject({ type: 'response' })
    await expect(answer).resolves.toEqual(receipt)
    expect(entry()).toMatchObject({ outcome: receipt, device: DEVICE })
    expect(waits.size).toBe(0)
    expect(await send(allow)).toMatchObject({ error: { code: 'not_found' } })
  })

  it.each([false, true])(
    'allows a complete long job with the optional full-text marker: %s',
    async (full) => {
      const job = card('a'.repeat(499) + '\u{1f41f}')
      const params = full ? { ...allow, shown: ['handoff', 'handoffFullText'] } : allow
      const whole = open(job)
      expect(await whole.send(params)).toMatchObject({ type: 'response' })
      await expect(whole.answer).resolves.toEqual(receipt)

      const partial = open({ ...job, handoff: { ...job.handoff!, text: job.reason } })
      expect(await partial.send(params)).toMatchObject({ error: { code: 'restricted' } })
      expect(partial.entry()).toMatchObject({ outcome: null })
      expect(await partial.send(decline)).toMatchObject({ type: 'response' })
      await expect(partial.answer).resolves.toEqual({ decision: 'decline' })
    },
  )

  it('leaves a handoff pending on a stale revision or a request for project access', async () => {
    const { send, entry } = open(card('Check the queue'))
    expect(await send({ ...allow, grantRevision: 1 })).toMatchObject({
      error: { code: 'conflict' },
    })
    expect(await send({ ...allow, projectPaths: ['/repo'] })).toMatchObject({
      error: { code: 'invalid_params' },
    })
    expect(entry()).toMatchObject({ outcome: null })
    expect(await send(decline)).toMatchObject({ type: 'response' })
  })

  it('accepts a decline without scope or shown parts', async () => {
    const { send, answer } = open(card('a'.repeat(501)))
    expect(await send(decline)).toMatchObject({ type: 'response' })
    await expect(answer).resolves.toEqual({ decision: 'decline' })
  })

  it.each([false, true])(
    'rejects an empty project selection even with handoff shown (folder: %s)',
    async (requestedFolder) => {
      const { send, answer, entry } = open({
        ...card('Check the project'),
        handoff: undefined,
        requestedFolder,
        requestedProjectPath: '/repo',
        availableProjects: requestedFolder ? [] : [{ name: 'repo', path: '/repo' }],
      })
      expect(await send(allow)).toMatchObject({ error: { code: 'invalid_params' } })
      expect(entry()).toMatchObject({ outcome: null })
      expect(await send(decline)).toMatchObject({ type: 'response' })
      await expect(answer).resolves.toEqual({ decision: 'decline' })
    },
  )
})

describe("a paired device's requests", () => {
  it('isolates optional market languages and strips them before validation', async () => {
    const port = new FakePort()
    const handlers = {
      'market.account': async () => {
        await settle()
        return marketRequestLocale() ?? 'host'
      },
    } as unknown as Handlers
    const validators = {
      'market.account': (params: unknown) => {
        if (params && Object.keys(params).length) throw new Error('unexpected parameter')
      },
    } as Validators
    new PortHub({ handlers, validators, closed: () => {}, log: () => {} }).add(port, DEVICE)
    port.request(1, 'market.account', { locale: 'zh-CN' })
    port.request(2, 'market.account', { locale: 'en' })
    port.request(3, 'market.account', undefined)
    port.request(4, 'market.account', { locale: 'invalid' })
    await settle()
    await settle()
    expect([1, 2, 3].map((id) => port.answer(id)?.result)).toEqual(['zh-CN', 'en', 'host'])
    expect(port.answer(4)?.error?.code).toBe('invalid_params')
    expect(marketRequestLocale()).toBeUndefined()
  })

  it('share one answer while the same read with the same params is in flight', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= 25; id++) port.request(id, 'usage.summary', SUMMARY)
    await settle()
    expect(calls).toHaveLength(1)
    release()
    await settle()
    expect(port.sent).toHaveLength(25)
    const first = port.answer(1)!.result
    for (let id = 1; id <= 25; id++) {
      expect(port.answer(id)).toMatchObject({ type: 'response', id, result: first })
    }
    // Once answered, the same read runs again.
    port.request(26, 'usage.summary', SUMMARY)
    await settle()
    expect(calls).toHaveLength(2)
  })

  it('expires a shared snapshot and ignores its late answer during the retry', async () => {
    vi.useFakeTimers()
    try {
      const { hub: h, calls, release } = hub()
      const port = new FakePort()
      h.add(port, DEVICE)
      const read = (id: number) => port.request(id, 'sessions.snapshot', { sessionId: 'a' })
      read(1)
      read(2)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(calls).toHaveLength(1)
      expect(port.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      read(3)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(2)
      expect(port.sent.map((answer) => answer.error?.code)).toEqual(['unavailable', 'unavailable'])
      release()
      await vi.advanceTimersByTimeAsync(0)
      read(4)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(2)
      expect(port.sent).toHaveLength(2)
      release()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(port.sent.map(({ id, type }) => [id, type])).toEqual([
        [1, 'error'],
        [2, 'error'],
        [3, 'response'],
        [4, 'response'],
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('expires queued snapshots without running them when the lane frees up', async () => {
    vi.useFakeTimers()
    try {
      const { hub: h, calls, release } = hub()
      const port = new FakePort()
      h.add(port, DEVICE)
      for (let id = 1; id <= DEVICE_LIVE_RUNNING; id++) {
        port.request(id, 'sessions.watch', { sessionId: String(id) })
      }
      port.request(100, 'sessions.snapshot', { sessionId: 'a' })
      await vi.advanceTimersByTimeAsync(30_000)
      expect(port.answer(100)?.error?.code).toBe('unavailable')
      port.request(101, 'sessions.snapshot', { sessionId: 'a' })
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(DEVICE_LIVE_RUNNING + 1)
      release(DEVICE_LIVE_RUNNING - 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(port.answer(101)?.type).toBe('response')
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases occupied slots after the longer deadline for opening a session', async () => {
    vi.useFakeTimers()
    try {
      const { hub: h, calls } = hub()
      const port = new FakePort()
      h.add(port, DEVICE)
      for (let id = 1; id <= DEVICE_INTERACTIVE_RUNNING; id++) {
        port.request(id, 'sessions.open', { sessionId: String(id) })
      }
      port.request(100, 'sessions.prompt', { sessionId: 'next', content: [] })
      await vi.advanceTimersByTimeAsync(119_999)
      expect(calls).toHaveLength(DEVICE_INTERACTIVE_RUNNING)
      expect(port.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(calls.at(-1)?.method).toBe('sessions.prompt')
      expect(port.sent.filter((answer) => answer.error?.code === 'unavailable')).toHaveLength(
        DEVICE_INTERACTIVE_RUNNING,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('run apart when their params differ, and actions always run', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    port.request(1, 'usage.summary', SUMMARY)
    port.request(2, 'usage.summary', { ...SUMMARY, to: 5 })
    port.request(3, 'sessions.rename', { sessionId: 's', title: 't' })
    port.request(4, 'sessions.rename', { sessionId: 's', title: 't' })
    await settle()
    expect(calls.map((call) => call.method)).toEqual([
      'usage.summary',
      'usage.summary',
      'sessions.rename',
      'sessions.rename',
    ])
  })

  it('run at most a bounded number at once, the rest in the order they came', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_RUNNING + 3; id++) {
      port.request(id, 'usage.summary', { ...SUMMARY, to: 10 + id })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING)
    release()
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING + 1)
    expect(calls.at(-1)!.params).toMatchObject({ to: 10 + DEVICE_RUNNING + 1 })
    expect(port.answer(1)).toMatchObject({ type: 'response' })
  })

  it('leave long operations out of the bound, so they never hold the rest back', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_RUNNING; id++) {
      port.request(id, 'agents.install', { harnessId: 'codex', id })
    }
    port.request(100, 'usage.summary', SUMMARY)
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING + 1)
    expect(calls.at(-1)!.method).toBe('usage.summary')
  })

  it('are refused as busy past the bound of those waiting, with the code clients know', async () => {
    const { hub: h } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    const total = DEVICE_RUNNING + DEVICE_WAITING + 2
    for (let id = 1; id <= total; id++) port.request(id, 'usage.summary', { ...SUMMARY, to: id })
    await settle()
    const busy = port.sent.filter((message) => message.error?.code === 'busy')
    expect(busy.map((message) => message.id)).toEqual([total - 1, total])
  })

  it("leave a window's requests as they are", async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port)
    for (let id = 1; id <= DEVICE_RUNNING + 5; id++) port.request(id, 'usage.summary', SUMMARY)
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING + 5)
  })

  it('do not hold back another device', async () => {
    const { hub: h, calls } = hub()
    const phone = new FakePort()
    const tablet = new FakePort()
    h.add(phone, DEVICE)
    h.add(tablet, { id: 'b'.repeat(32), name: 'Tablet' })
    for (let id = 1; id <= DEVICE_RUNNING + 2; id++) {
      phone.request(id, 'usage.summary', { ...SUMMARY, to: id })
    }
    tablet.request(1, 'usage.summary', SUMMARY)
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING + 1)
  })

  it('run live requests while slow ones hold every place of the others', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_RUNNING + 2; id++) {
      port.request(id, 'git.issue', { projectPath: '/p', number: id })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING)
    port.request(100, 'sessions.watch', { sessionId: 's1' })
    port.request(101, 'sessions.show', { sessionIds: ['s1'] })
    port.request(102, 'sessions.unwatch', { sessionId: 's2' })
    port.request(103, 'permissions.respond', { sessionId: 's1', requestId: 'r', optionId: 'o' })
    port.request(104, 'sessions.cancel', { sessionId: 's1' })
    await settle()
    expect(calls.slice(DEVICE_RUNNING).map((call) => call.method)).toEqual([
      'sessions.watch',
      'sessions.show',
      'sessions.unwatch',
      'permissions.respond',
      'sessions.cancel',
    ])
  })

  it('keep live requests out of the places of the others', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_LIVE_RUNNING; id++) {
      port.request(id, 'sessions.watch', { sessionId: `s${id}` })
    }
    port.request(100, 'git.issue', { projectPath: '/p', number: 1 })
    await settle()
    expect(calls).toHaveLength(DEVICE_LIVE_RUNNING + 1)
    expect(calls.at(-1)!.method).toBe('git.issue')
  })

  it('run at most a bounded number of live requests at once, the rest in order', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_LIVE_RUNNING + 2; id++) {
      port.request(id, 'sessions.watch', { sessionId: `s${id}` })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_LIVE_RUNNING)
    release()
    await settle()
    expect(calls).toHaveLength(DEVICE_LIVE_RUNNING + 1)
    expect(calls.at(-1)!.params).toEqual({ sessionId: `s${DEVICE_LIVE_RUNNING + 1}` })
    expect(port.answer(1)).toMatchObject({ type: 'response' })
  })

  it('run a live request even when the others are as many as may wait', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    const slow = DEVICE_RUNNING + DEVICE_WAITING + 1
    for (let id = 1; id <= slow; id++) port.request(id, 'usage.summary', { ...SUMMARY, to: id })
    port.request(1000, 'permissions.respond', { sessionId: 's', requestId: 'r', optionId: 'o' })
    await settle()
    expect(port.sent.filter((message) => message.error?.code === 'busy')).toHaveLength(1)
    expect(calls.at(-1)!.method).toBe('permissions.respond')
    expect(port.answer(1000)).toBeUndefined()
  })

  it('refuse live requests as busy past the bound of those waiting', async () => {
    const { hub: h } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    const total = DEVICE_LIVE_RUNNING + DEVICE_WAITING + 2
    for (let id = 1; id <= total; id++) port.request(id, 'sessions.watch', { sessionId: `s${id}` })
    await settle()
    const busy = port.sent.filter((message) => message.error?.code === 'busy')
    expect(busy.map((message) => message.id)).toEqual([total - 1, total])
  })

  it('answer tasks.list while 12 agents.refreshLimits are pending, and run the refreshes in order', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= 12; id++) {
      port.request(id, 'agents.refreshLimits', { agentId: `a${id}` })
    }
    port.request(100, 'tasks.list', undefined)
    await settle()
    expect(calls.at(-1)?.method).toBe('tasks.list')
    expect(calls).toHaveLength(DEVICE_REFRESH_RUNNING + 1)
    release(DEVICE_REFRESH_RUNNING)
    await settle()
    expect(port.answer(100)).toMatchObject({ type: 'response', id: 100 })
    for (let done = 1; done <= 12; done++) {
      release(0)
      await settle()
      expect(port.answer(done)).toMatchObject({ type: 'response', id: done })
      const expectedRefreshes = Math.min(12, DEVICE_REFRESH_RUNNING + done)
      expect(calls.filter((call) => call.method === 'agents.refreshLimits')).toHaveLength(
        expectedRefreshes,
      )
    }
    expect(
      calls
        .filter((call) => call.method === 'agents.refreshLimits')
        .map((call) => (call.params as { agentId: string }).agentId),
    ).toEqual(Array.from({ length: 12 }, (_, index) => `a${index + 1}`))
  })

  it('keeps Bot spend off the device request slots while another host answers', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    port.request(1, 'bots.spend', { botId: 'a', from: 0, to: 1 })
    port.request(2, 'usage.sessions', { sessionIds: ['b'], from: 0, to: 1 })
    for (let id = 3; id < DEVICE_RUNNING + 3; id++) {
      port.request(id, 'bots.get', { botId: String(id) })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING + 2)
    for (let i = 0; i < calls.length; i++) release(0)
    await settle()
  })

  it('keep every vendor refresh method in the refresh lane without holding back normal requests', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_REFRESH_RUNNING; id++) {
      port.request(id, 'agents.refreshLimits', { agentId: `a${id}` })
    }
    const others: [string, unknown][] = [
      ['agents.refreshAccount', { agentId: 'a1' }],
      ['usage.refreshExternalQuotas', { force: true }],
      ['providers.refreshBalance', { providerId: 'p1' }],
      ['providers.refreshModels', { providerIds: ['p1'] }],
      ['providers.syncModels', { providerId: 'p1' }],
      ['providers.test', { providerId: 'p1' }],
    ]
    others.forEach(([method, params], index) => port.request(10 + index, method, params))
    await settle()
    expect(calls).toHaveLength(DEVICE_REFRESH_RUNNING)
    port.request(200, 'tasks.list', undefined)
    await settle()
    expect(calls).toHaveLength(DEVICE_REFRESH_RUNNING + 1)
    expect(calls.at(-1)?.method).toBe('tasks.list')
    release(DEVICE_REFRESH_RUNNING)
    for (let i = 0; i < DEVICE_REFRESH_RUNNING + others.length; i++) {
      release(0)
      await settle()
    }
    expect(calls.slice(DEVICE_REFRESH_RUNNING + 1).map((call) => call.method)).toEqual(
      others.map(([method]) => method),
    )
  })

  it('refuse refresh requests as busy past the waiting bound without affecting normal requests', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    const total = DEVICE_REFRESH_RUNNING + DEVICE_WAITING + 2
    for (let id = 1; id <= total; id++) {
      port.request(id, 'agents.refreshLimits', { agentId: `a${id}` })
    }
    port.request(1000, 'tasks.list', undefined)
    await settle()
    const busy = port.sent.filter((message) => message.error?.code === 'busy')
    expect(busy.map((message) => message.id)).toEqual([total - 1, total])
    expect(calls.at(-1)?.method).toBe('tasks.list')
    expect(port.answer(1000)).toBeUndefined()
  })

  it('do not run queued refresh requests after the port closes', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_REFRESH_RUNNING + 2; id++) {
      port.request(id, 'agents.refreshLimits', { agentId: `a${id}` })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_REFRESH_RUNNING)
    port.close()
    for (let i = 0; i < DEVICE_REFRESH_RUNNING; i++) {
      release(0)
      await settle()
    }
    expect(calls).toHaveLength(DEVICE_REFRESH_RUNNING)
  })

  it('run session reads and interactive prompts while slow normal reads hold every place', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_RUNNING + 2; id++) {
      port.request(id, 'files.list', { projectPath: `/p/${id}` })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_RUNNING)
    port.request(100, 'sessions.snapshot', { sessionId: 's1' })
    port.request(101, 'sessions.page', { sessionId: 's1' })
    port.request(102, 'sessions.list', {})
    port.request(103, 'sessions.open', { sessionId: 's1' })
    port.request(104, 'sessions.prompt', { sessionId: 's1', content: [] })
    await settle()
    expect(calls.slice(DEVICE_RUNNING).map((call) => call.method)).toEqual([
      'sessions.snapshot',
      'sessions.page',
      'sessions.list',
      'sessions.open',
      'sessions.prompt',
    ])
  })

  it('keep slow interactive session opens from blocking live cancellations or approvals', async () => {
    const { hub: h, calls } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    for (let id = 1; id <= DEVICE_INTERACTIVE_RUNNING + 2; id++) {
      port.request(id, 'sessions.open', { sessionId: `s${id}` })
    }
    await settle()
    expect(calls).toHaveLength(DEVICE_INTERACTIVE_RUNNING)
    port.request(200, 'sessions.cancel', { sessionId: 's1' })
    port.request(201, 'permissions.respond', { sessionId: 's1', requestId: 'r', optionId: 'o' })
    await settle()
    expect(calls.slice(DEVICE_INTERACTIVE_RUNNING).map((call) => call.method)).toEqual([
      'sessions.cancel',
      'permissions.respond',
    ])
  })
})

describe('a port that takes only some events', () => {
  it('gets only those, broadcast or sent to it, while the others get every event', () => {
    const { hub: h } = hub()
    const panel = new FakePort()
    const window = new FakePort()
    const panelId = h.add(panel, null, ['agent.status'])
    const windowId = h.add(window)
    h.broadcast({ type: 'session.removed', sessionId: 's' })
    h.broadcast({ type: 'agent.removed', agentId: 'claude-code' })
    h.send([panelId, windowId], { type: 'session.returned', sessionId: 's' })
    h.broadcast({ type: 'agent.status', status: { id: 'claude-code' } } as never)
    const types = (port: FakePort) =>
      port.sent.map((message) => (message as unknown as { event: { type: string } }).event.type)
    expect(types(panel)).toEqual(['agent.status'])
    expect(types(window)).toEqual([
      'session.removed',
      'agent.removed',
      'session.returned',
      'agent.status',
    ])
  })

  it("is one of this computer's own, which a paired device's never is", () => {
    const { hub: h } = hub()
    const main = h.add(new FakePort(), null, ['teamIsolation.changed'])
    const window = h.add(new FakePort())
    h.add(new FakePort(), DEVICE)
    expect(h.localPorts()).toEqual([main, window])
    expect(h.interactivePorts()).not.toContain(main)
  })

  it('still gets the answers to its requests', async () => {
    const { hub: h, release } = hub()
    const panel = new FakePort()
    h.add(panel, null, [])
    panel.request(1, 'agents.list', undefined)
    await settle()
    release()
    await settle()
    expect(panel.answer(1)).toMatchObject({ type: 'response' })
  })
})

describe('market.openConnect on paired devices', () => {
  it('允许已配对设备调用 market.openConnect 而不被 forbiddenToDevices 拒绝', async () => {
    const { hub: h, calls, release } = hub()
    const port = new FakePort()
    h.add(port, DEVICE)
    const loginId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    port.request(1, 'market.openConnect', { loginId })
    await settle()
    expect(calls).toEqual([{ method: 'market.openConnect', params: { loginId } }])
    release()
    await settle()
    expect(port.answer(1)).toMatchObject({ type: 'response', id: 1 })
  })
})

function hubWithResults(results: Record<string, unknown>): PortHub {
  const handlers = new Proxy({} as Handlers, {
    get: (_, method: string) => () => Promise.resolve(results[method]),
  })
  const validators = new Proxy({} as Validators, { get: () => (params: unknown) => params })
  return new PortHub({ handlers, validators, closed: () => {}, log: () => {} })
}

describe('structured-diff capability negotiation and legacy fallback', () => {
  const SINGLE_HUNK: DiffContent = {
    type: 'diff',
    path: '/repo/single.ts',
    oldText: 'ctx\nold1\nctx\n',
    newText: 'ctx\nnew1\nctx\n',
    oldStart: 40,
    newStart: 40,
    oldLineCount: 200,
    newLineCount: 200,
  }
  const MULTI_HUNK: DiffContent = {
    type: 'diff',
    path: '/repo/multi.ts',
    oldText: '',
    newText: '',
    hunks: [
      { oldStart: 10, newStart: 10, oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
      { oldStart: 150, newStart: 150, oldText: 'a2\nb2\n', newText: 'a2\nB2\n', atEnd: true },
    ],
    oldLineCount: 151,
    newLineCount: 151,
  }
  const DIGEST_DIFF = {
    type: 'digest' as const,
    of: 'diff' as const,
    path: '/repo/big.ts',
    size: 10_000,
    added: 3,
    removed: 2,
  }
  const BLOB_HASH = 'a'.repeat(64)
  const TOOL_WITH_STRUCTURED: ToolEntry = {
    kind: 'tool',
    id: 't:1',
    title: 'Edit files',
    toolKind: 'edit',
    status: 'completed',
    content: [
      SINGLE_HUNK,
      MULTI_HUNK,
      { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', blob: BLOB_HASH } },
    ],
    locations: [{ path: '/repo/single.ts' }, { path: '/repo/multi.ts' }],
    permission: null,
    permissionResult: null,
  }

  it('keeps structured diffs intact for windows and capable devices, and expands them for legacy devices across RPC reads', async () => {
    const digestedTool = {
      ...TOOL_WITH_STRUCTURED,
      id: 't:digested',
      content: [MULTI_HUNK, DIGEST_DIFF],
    }
    const h = hubWithResults({
      'sessions.open': { entries: [digestedTool] },
      'sessions.snapshot': { entries: [TOOL_WITH_STRUCTURED] },
      'sessions.page': { entries: [TOOL_WITH_STRUCTURED] },
      'sessions.pageWindow': { entries: [TOOL_WITH_STRUCTURED], older: null, newer: 20 },
      'sessions.entry': TOOL_WITH_STRUCTURED,
      'sessions.requests': { entries: [TOOL_WITH_STRUCTURED], askedAt: { 't:1': 1 } },
    })

    const win = new FakePort()
    const modern = new FakePort()
    const legacyWithRefs = new FakePort()
    const legacyNoRefs = new FakePort()
    h.add(win)
    h.add(modern, { id: '1'.repeat(32), name: 'Modern', imageRefs: true, structuredDiff: true })
    h.add(legacyWithRefs, { id: '2'.repeat(32), name: 'LegacyRefs', imageRefs: true })
    h.add(legacyNoRefs, { id: '3'.repeat(32), name: 'LegacyOld' })

    const methods = [
      'sessions.open',
      'sessions.snapshot',
      'sessions.page',
      'sessions.entry',
      'sessions.requests',
      'sessions.pageWindow',
    ] as const
    for (const [idx, method] of methods.entries()) {
      const id = idx + 1
      win.request(id, method, { sessionId: 's1', entryId: 't:1', before: 10, from: 0 })
      modern.request(id, method, { sessionId: 's1', entryId: 't:1', before: 10, from: 0 })
      legacyWithRefs.request(id, method, { sessionId: 's1', entryId: 't:1', before: 10, from: 0 })
      legacyNoRefs.request(id, method, { sessionId: 's1', entryId: 't:1', before: 10, from: 0 })
    }
    await settle()

    // Window and modern device receive structured fields untouched.
    for (const port of [win, modern]) {
      expect(port.answer(1)!.result).toEqual({ entries: [digestedTool] })
      expect(port.answer(4)!.result).toEqual(TOOL_WITH_STRUCTURED)
    }

    // Legacy device with imageRefs gets expanded plain diffs while keeping digest items and blob refs intact.
    expect(legacyWithRefs.answer(1)!.result).toEqual({
      entries: [
        {
          ...digestedTool,
          content: [
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a2\nb2\n', newText: 'a2\nB2\n' },
            DIGEST_DIFF,
          ],
        },
      ],
    })

    const expectedLegacyContent = [
      {
        type: 'diff',
        path: '/repo/single.ts',
        oldText: 'ctx\nold1\nctx\n',
        newText: 'ctx\nnew1\nctx\n',
      },
      { type: 'diff', path: '/repo/multi.ts', oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
      { type: 'diff', path: '/repo/multi.ts', oldText: 'a2\nb2\n', newText: 'a2\nB2\n' },
      { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', blob: BLOB_HASH } },
    ]
    for (const id of [2, 3, 5, 6]) {
      expect(legacyWithRefs.answer(id)!.result).toMatchObject({
        entries: [{ id: 't:1', content: expectedLegacyContent }],
      })
    }
    expect(legacyWithRefs.answer(4)!.result).toMatchObject({
      id: 't:1',
      content: expectedLegacyContent,
    })

    // Very old legacy device without imageRefs gets BOTH expanded plain diffs AND image ref downgrade.
    expect(legacyNoRefs.answer(4)!.result).toMatchObject({
      id: 't:1',
      content: [
        expectedLegacyContent[0],
        expectedLegacyContent[1],
        expectedLegacyContent[2],
        { type: 'ref', ref: { kind: 'unsupported', label: 'image/png' } },
      ],
    })
  })

  it('expands structured diffs in session.patches events for legacy devices only', () => {
    const h = hubWithResults({})
    const win = new FakePort()
    const modern = new FakePort()
    const legacy = new FakePort()
    const winId = h.add(win)
    const modernId = h.add(modern, {
      id: '4'.repeat(32),
      name: 'Modern',
      imageRefs: true,
      structuredDiff: true,
    })
    const legacyId = h.add(legacy, { id: '5'.repeat(32), name: 'Legacy', imageRefs: true })

    h.send([winId, modernId, legacyId], {
      type: 'session.patches',
      batch: {
        sessionId: 's1',
        seq: 1,
        patches: [
          { op: 'entry.add', entry: TOOL_WITH_STRUCTURED },
          { op: 'entry.update', id: 't:1', changes: { content: [MULTI_HUNK] } },
        ],
      },
    })

    const eventOf = (port: FakePort) =>
      (port.sent[0] as unknown as { event: { batch: { patches: unknown[] } } }).event.batch.patches

    expect(eventOf(win)).toEqual([
      { op: 'entry.add', entry: TOOL_WITH_STRUCTURED },
      { op: 'entry.update', id: 't:1', changes: { content: [MULTI_HUNK] } },
    ])
    expect(eventOf(modern)).toEqual(eventOf(win))
    expect(eventOf(legacy)).toEqual([
      {
        op: 'entry.add',
        entry: {
          ...TOOL_WITH_STRUCTURED,
          content: [
            {
              type: 'diff',
              path: '/repo/single.ts',
              oldText: 'ctx\nold1\nctx\n',
              newText: 'ctx\nnew1\nctx\n',
            },
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a2\nb2\n', newText: 'a2\nB2\n' },
            { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', blob: BLOB_HASH } },
          ],
        },
      },
      {
        op: 'entry.update',
        id: 't:1',
        changes: {
          content: [
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
            { type: 'diff', path: '/repo/multi.ts', oldText: 'a2\nb2\n', newText: 'a2\nB2\n' },
          ],
        },
      },
    ])
  })

  it('expands structured diffs on bot_work_request across sessions.entry, page reads, and entry.add patches for legacy devices', async () => {
    const workReqStructured: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'w:1',
      workSessionId: 'work-1',
      workSessionTitle: 'Edit repo',
      workAgentId: 'claude-code',
      workHostId: null,
      workHostName: null,
      toolTitle: 'Edit files',
      toolKind: 'edit',
      locations: [{ path: '/repo/multi.ts' }],
      content: [SINGLE_HUNK, MULTI_HUNK],
      permission: { requestId: 'req-w1', options: [] },
      permissionResult: null,
      after: null,
    }
    const workReqNoContent: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'w:2',
      workSessionId: 'work-1',
      workSessionTitle: 'Run check',
      workAgentId: 'claude-code',
      workHostId: null,
      workHostName: null,
      toolTitle: 'Run check',
      toolKind: 'execute',
      locations: [],
      permission: { requestId: 'req-w2', options: [] },
      permissionResult: null,
      after: null,
    }
    const h = hubWithResults({
      'sessions.entry': workReqStructured,
      'sessions.page': { entries: [workReqStructured, workReqNoContent], older: null },
      'sessions.requests': { entries: [workReqStructured, workReqNoContent], askedAt: {} },
    })
    const modern = new FakePort()
    const legacy = new FakePort()
    const modernId = h.add(modern, {
      id: '8'.repeat(32),
      name: 'Modern',
      imageRefs: true,
      structuredDiff: true,
    })
    const legacyId = h.add(legacy, { id: '9'.repeat(32), name: 'Legacy', imageRefs: true })

    modern.request(1, 'sessions.entry', { sessionId: 's1', entryId: 'w:1' })
    legacy.request(1, 'sessions.entry', { sessionId: 's1', entryId: 'w:1' })
    legacy.request(2, 'sessions.page', { sessionId: 's1', before: null })
    legacy.request(3, 'sessions.requests', { sessionId: 's1' })
    await settle()

    const expectedLegacyDiffs = [
      {
        type: 'diff',
        path: '/repo/single.ts',
        oldText: 'ctx\nold1\nctx\n',
        newText: 'ctx\nnew1\nctx\n',
      },
      { type: 'diff', path: '/repo/multi.ts', oldText: 'a1\nb1\n', newText: 'a1\nB1\n' },
      { type: 'diff', path: '/repo/multi.ts', oldText: 'a2\nb2\n', newText: 'a2\nB2\n' },
    ]
    expect(modern.answer(1)!.result).toEqual(workReqStructured)
    expect(legacy.answer(1)!.result).toEqual({
      ...workReqStructured,
      content: expectedLegacyDiffs,
    })
    expect(legacy.answer(2)!.result).toEqual({
      entries: [{ ...workReqStructured, content: expectedLegacyDiffs }, workReqNoContent],
      older: null,
    })
    expect(legacy.answer(3)!.result).toEqual({
      entries: [{ ...workReqStructured, content: expectedLegacyDiffs }, workReqNoContent],
      askedAt: {},
    })

    h.send([modernId, legacyId], {
      type: 'session.patches',
      batch: {
        sessionId: 's1',
        seq: 1,
        patches: [
          { op: 'entry.add', entry: workReqStructured },
          { op: 'entry.add', entry: workReqNoContent },
        ],
      },
    })
    const patchEvent = (port: FakePort) =>
      (port.sent.at(-1) as unknown as { event: { batch: { patches: unknown[] } } }).event.batch
        .patches
    expect(patchEvent(modern)).toEqual([
      { op: 'entry.add', entry: workReqStructured },
      { op: 'entry.add', entry: workReqNoContent },
    ])
    expect(patchEvent(legacy)).toEqual([
      { op: 'entry.add', entry: { ...workReqStructured, content: expectedLegacyDiffs } },
      { op: 'entry.add', entry: workReqNoContent },
    ])
  })
})

describe('prepared command-list capability negotiation', () => {
  it('replaces prepared command lists with a hash for capable devices', async () => {
    const commands = [
      { name: 'deploy', description: 'Deploy the current project', kind: 'command' as const },
      { name: 'review', description: 'Review the current changes', kind: 'skill' as const },
    ]
    const summary = {
      id: 'prepared-session',
      origin: 'user',
      prepared: { config: [], commands, notices: [], openedAt: 1 },
    }
    const hash = commandListHash(commands)
    const changedCommands = [{ name: 'ship', description: 'Ship the project' }]
    const changedHash = commandListHash(changedCommands)
    const h = hubWithResults({
      'sessions.prepare': summary,
      'sessions.preparedCommands': { commands: changedCommands, hash: changedHash },
      'bots.prepareChat': { preparedId: summary.id, commands },
    })
    const modern = new FakePort()
    const legacy = new FakePort()
    const modernId = h.add(modern, {
      id: '6'.repeat(32),
      name: 'Modern',
      commandRefs: true,
    } as PortDevice)
    const legacyId = h.add(legacy, { id: '7'.repeat(32), name: 'Legacy' })

    modern.request(1, 'sessions.prepare', {})
    legacy.request(1, 'sessions.prepare', {})
    await settle()

    const modernResult = modern.answer(1)?.result as {
      prepared: { commands?: unknown; commandsHash?: string }
    }
    expect(modernResult.prepared.commands).toBeUndefined()
    expect(modernResult.prepared.commandsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(legacy.answer(1)?.result).toEqual(summary)

    modern.request(2, 'sessions.preparedCommands', { sessionId: summary.id })
    await settle()
    expect(modern.answer(2)?.result).toEqual({ commands: changedCommands, hash: changedHash })

    modern.request(3, 'bots.prepareChat', {})
    await settle()
    expect(modern.answer(3)?.result).toEqual({ preparedId: summary.id, commandsHash: hash })

    h.send([modernId, legacyId], { type: 'session.summary', summary, source: 'test' } as never)
    const modernEvent = modern.sent.at(-1) as unknown as {
      event: {
        source: string
        summary: { prepared: { commands?: unknown; commandsHash?: string } }
      }
    }
    const legacyEvent = legacy.sent.at(-1) as unknown as { event: { summary: typeof summary } }
    expect(modernEvent.event.summary.prepared.commands).toBeUndefined()
    expect(modernEvent.event.summary.prepared.commandsHash).toBe(hash)
    expect(modernEvent.event.source).toBe('test')
    expect(legacyEvent.event.summary).toEqual(summary)
  })

  it('keeps an empty Bot command list identical for capable and legacy devices', async () => {
    const emptyResult = { preparedId: 'prepared-session', commands: [] }
    const h = hubWithResults({ 'bots.prepareChat': emptyResult })
    const modern = new FakePort()
    const legacy = new FakePort()
    h.add(modern, { id: 'a'.repeat(32), name: 'Modern', commandRefs: true })
    h.add(legacy, { id: 'b'.repeat(32), name: 'Legacy' })

    modern.request(1, 'bots.prepareChat', {})
    legacy.request(1, 'bots.prepareChat', {})
    await settle()

    expect(modern.answer(1)?.result).toEqual(emptyResult)
    expect(JSON.stringify(modern.answer(1)?.result)).toBe(JSON.stringify(emptyResult))
    expect(legacy.answer(1)?.result).toEqual(emptyResult)
  })

  it('keeps empty prepared-session commands intact for capable devices', async () => {
    const summary = {
      id: 'prepared-empty',
      origin: 'user',
      prepared: { config: [], commands: [], notices: [], openedAt: 1 },
    }
    const h = hubWithResults({ 'sessions.prepare': summary })
    const modern = new FakePort()
    const modernId = h.add(modern, {
      id: 'c'.repeat(32),
      name: 'Modern',
      commandRefs: true,
    })

    modern.request(1, 'sessions.prepare', {})
    await settle()
    expect(modern.answer(1)?.result).toEqual(summary)

    h.send([modernId], { type: 'session.summary', summary } as never)
    expect(
      (modern.sent.at(-1) as unknown as { event: { summary: typeof summary } }).event.summary,
    ).toEqual(summary)
  })

  it('keeps legacy bytes intact while reducing a large prepare answer and summaries', async () => {
    const commands = Array.from({ length: 220 }, (_, index) => ({
      name: `command-${index}`,
      description: 'x'.repeat(70),
      kind: 'command' as const,
    }))
    const summary = {
      id: 'large-prepared-session',
      origin: 'user',
      prepared: { config: [], commands, notices: [], openedAt: 1 },
    }
    const botAnswer = { preparedId: summary.id, commands }
    const h = hubWithResults({
      'sessions.prepare': summary,
      'bots.prepareChat': botAnswer,
    })
    const modern = new FakePort()
    const web = new FakePort()
    const legacy = new FakePort()
    const local = new FakePort()
    const modernId = h.add(modern, {
      id: '8'.repeat(32),
      name: 'Modern',
      commandRefs: true,
    })
    const webId = h.add(web, {
      id: 'a'.repeat(32),
      name: 'Web',
      commandRefs: true,
    })
    const legacyId = h.add(legacy, { id: '9'.repeat(32), name: 'Legacy' })
    const localId = h.add(local)

    for (const port of [modern, web, legacy, local]) port.request(1, 'sessions.prepare', {})
    await settle()

    const oldAnswer = legacy.answer(1)!
    const oldAnswerBytes = Buffer.byteLength(JSON.stringify(oldAnswer))
    const modernAnswerBytes = Buffer.byteLength(JSON.stringify(modern.answer(1)))
    const webAnswerBytes = Buffer.byteLength(JSON.stringify(web.answer(1)))
    expect(oldAnswerBytes).toBeGreaterThan(25_000)
    expect(oldAnswerBytes).toBeLessThan(32_000)
    expect(modernAnswerBytes).toBeLessThanOrEqual(6 * 1024)
    expect(webAnswerBytes).toBe(modernAnswerBytes)
    expect(local.answer(1)).toEqual(oldAnswer)
    expect(JSON.stringify(local.answer(1))).toBe(JSON.stringify(oldAnswer))
    expect(JSON.stringify(legacy.answer(1))).toBe(JSON.stringify(oldAnswer))

    modern.request(2, 'bots.prepareChat', {})
    web.request(2, 'bots.prepareChat', {})
    legacy.request(2, 'bots.prepareChat', {})
    local.request(2, 'bots.prepareChat', {})
    await settle()
    const oldBotAnswer = legacy.answer(2)!
    const modernBotAnswer = modern.answer(2)!
    const oldBotAnswerBytes = Buffer.byteLength(JSON.stringify(oldBotAnswer))
    const modernBotAnswerBytes = Buffer.byteLength(JSON.stringify(modernBotAnswer))
    const webBotAnswerBytes = Buffer.byteLength(JSON.stringify(web.answer(2)))
    expect(oldBotAnswerBytes).toBeGreaterThan(25_000)
    expect(modernBotAnswerBytes).toBeLessThanOrEqual(6 * 1024)
    expect(webBotAnswerBytes).toBe(modernBotAnswerBytes)
    expect(JSON.stringify(local.answer(2))).toBe(JSON.stringify(oldBotAnswer))
    expect((modernBotAnswer.result as { commands?: unknown }).commands).toBeUndefined()
    expect((modernBotAnswer.result as { commandsHash?: unknown }).commandsHash).toMatch(
      /^[0-9a-f]{64}$/,
    )

    const oldSummaryBytes: number[] = []
    const modernSummaryBytes: number[] = []
    const webSummaryBytes: number[] = []
    for (let index = 0; index < 3; index++) {
      const event = {
        type: 'session.summary' as const,
        summary: {
          ...summary,
          prepared: {
            ...summary.prepared,
            config: [{ id: 'model', category: 'model', value: `model-${index}` }],
          },
        },
      }
      h.send([modernId, webId, legacyId, localId], event as never)
      oldSummaryBytes.push(Buffer.byteLength(JSON.stringify(legacy.sent.at(-1))))
      modernSummaryBytes.push(Buffer.byteLength(JSON.stringify(modern.sent.at(-1))))
      webSummaryBytes.push(Buffer.byteLength(JSON.stringify(web.sent.at(-1))))
      expect(
        (modern.sent.at(-1) as unknown as { event: { summary: typeof summary } }).event.summary
          .prepared.commands,
      ).toBeUndefined()
      expect(JSON.stringify(local.sent.at(-1))).toBe(JSON.stringify(legacy.sent.at(-1)))
    }
    expect(modernSummaryBytes.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(6 * 1024)
    expect(webSummaryBytes).toEqual(modernSummaryBytes)
    expect(oldSummaryBytes[0]).toBe(oldSummaryBytes[1])
    expect(oldSummaryBytes[1]).toBe(oldSummaryBytes[2])
  })
})

describe('the agents plugins added, for clients from before there were any', () => {
  const ADDED = 'plugin~p0123456789ab-helper'
  const plain = { id: 's1', agentId: ADDED, title: 'One' }
  const onAdded = { ...plain, folders: ['/a', '/b'] }
  const onCodex = { id: 's2', agentId: 'codex', title: 'Two', folders: ['/a', '/b'] }

  function ports(results: Record<string, unknown>) {
    const h = hubWithResults(results)
    const win = new FakePort()
    const current = new FakePort()
    const older = new FakePort()
    h.add(win)
    h.add(current, { id: '1'.repeat(32), name: 'Current', pluginAgents: true })
    h.add(older, { id: '2'.repeat(32), name: 'Older' })
    return { h, win, current, older }
  }

  it('leaves them out of the lists, and the folders of their sessions, wherever one is sent', async () => {
    const results = {
      'agents.list': [{ id: 'codex' }, { id: ADDED }],
      'sessions.list': [onAdded, onCodex],
      'sessions.summary': { summary: onAdded, related: [onCodex] },
      'sessions.listArchived': { items: [{ summary: onAdded }], total: 1 },
      'sessions.create': onAdded,
    }
    const { win, current, older } = ports(results)
    const methods = Object.keys(results) as (keyof typeof results)[]
    methods.forEach((method, id) => {
      for (const port of [win, current, older]) port.request(id, method, {})
    })
    await settle()
    for (const port of [win, current]) {
      expect(methods.map((_, id) => port.answer(id)!.result)).toEqual(Object.values(results))
    }
    expect(methods.map((_, id) => older.answer(id)!.result)).toEqual([
      [{ id: 'codex' }],
      [plain, onCodex],
      { summary: plain, related: [onCodex] },
      { items: [{ summary: plain }], total: 1 },
      plain,
    ])
  })

  it('tells of neither as they change', () => {
    const { h, win, current, older } = ports({})
    const events = [
      { type: 'agent.status', status: { id: ADDED } },
      { type: 'agent.status', status: { id: 'codex' } },
      { type: 'session.summary', summary: onAdded, rev: 3 },
    ] as unknown as HostEvent[]
    for (const event of events) h.broadcast(event)
    const heard = (port: FakePort) =>
      port.sent.map((message) => (message as unknown as { event: unknown }).event)
    expect(heard(win)).toEqual(events)
    expect(heard(current)).toEqual(events)
    expect(heard(older)).toEqual([events[1], { type: 'session.summary', summary: plain, rev: 3 }])
  })
})

describe('PortHub.viewers deviceKind forwarding', () => {
  it('forwards optional deviceKind on device viewers while staying compatible with older devices', () => {
    const { hub: h } = hub()
    const hostPort = h.add(new FakePort())
    const phonePort = h.add(new FakePort(), {
      id: '1'.repeat(32),
      name: 'iPhone',
      kind: 'ios',
    })
    const legacyPort = h.add(new FakePort(), {
      id: '2'.repeat(32),
      name: 'Old Device',
    })
    expect(h.viewers([hostPort, phonePort, legacyPort], hostPort)).toEqual([
      { kind: 'device', id: '1'.repeat(32), name: 'iPhone', deviceKind: 'ios' },
      { kind: 'device', id: '2'.repeat(32), name: 'Old Device' },
    ])
    expect(h.viewers([hostPort, phonePort], phonePort)).toEqual([{ kind: 'host' }])
  })
})
