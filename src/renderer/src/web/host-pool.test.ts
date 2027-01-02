// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostSessionChange } from '@shared/host-sessions'
import { deviceId } from '@shared/remote/device'
import type { HostedHost } from './hosted/hosts'

/** A link that the test connects, drops and speaks through, in place of an encrypted one. */
const links = vi.hoisted(() => {
  type Listener = (value: never) => void
  class FakeLink {
    static made: FakeLink[] = []
    state: { kind: string } = { kind: 'connecting' }
    currentRoute = null
    stopped = false
    readonly asked: [string, unknown][] = []
    private readonly listeners = new Map<string, Set<Listener>>()
    constructor(readonly options: { retryDelay(failures: number): number }) {
      FakeLink.made.push(this)
    }
    private on(kind: string, listener: Listener): () => void {
      const set = this.listeners.get(kind) ?? new Set()
      this.listeners.set(kind, set.add(listener))
      return () => set.delete(listener)
    }
    say(kind: string, value: unknown): void {
      for (const listener of this.listeners.get(kind) ?? []) listener(value as never)
    }
    become(state: { kind: string }): void {
      this.state = state
      this.say('state', state)
    }
    onState = (listener: Listener) => this.on('state', listener)
    onHostEvent = (listener: Listener) => this.on('host', listener)
    onTerminalEvent = (listener: Listener) => this.on('terminal', listener)
    onRemoteDesktopEvent = (listener: Listener) => this.on('desktop', listener)
    onAdminEvent = (listener: Listener) => this.on('admin', listener)
    onMessage = (listener: Listener) => this.on('message', listener)
    request = async (method: string, params: unknown): Promise<unknown> => {
      this.asked.push([method, params])
      return `${method} answered`
    }
    send(): void {}
    setPace(): void {}
    start(): void {}
    wake(): void {}
    stop(): void {
      this.stopped = true
    }
  }
  return { FakeLink }
})

vi.mock('@shared/remote/link', () => ({
  HostLink: links.FakeLink,
  hello: () => ({ features: [] }),
  retryDelay: () => 1000,
}))
vi.mock('@shared/remote/web-data-lane', () => ({
  WebDataLane: class {
    close(): void {}
  },
}))
vi.mock('./media', () => ({ mediaRequest: () => null }))
const clearPlanLimitNotices = vi.hoisted(() => vi.fn())
vi.mock('./push', () => ({
  clearPlanLimitNotices,
  closeNotifications: async () => {},
  forgetPushHost: async () => {},
}))

const { HostPool } = await import('./host-pool')

const computer = (fill: number, name: string): HostedHost => ({
  hostKey: new Uint8Array(32).fill(fill),
  relay: { id: `relay-${name}`, urls: [] },
  name,
  deviceName: 'Browser',
})
const home = computer(1, 'Home')
const studio = computer(2, 'Studio')
const STUDIO = await deviceId(studio.hostKey)

const connected = (host: HostedHost) => ({
  kind: 'connected',
  welcome: {
    host: { name: host.name, platform: 'linux', version: '1.0.0' },
    device: { id: 'device', name: 'Browser' },
    features: [],
    terminal: true,
  },
})

async function open(hosts = [home, studio]) {
  links.FakeLink.made = []
  const kept: HostedHost[] = []
  const forgotten: string[] = []
  const pool = await HostPool.start({
    hosts,
    key: {} as never,
    client: {} as never,
    home,
    route: () => ({ dial: async () => Promise.reject(new Error('unused')) }),
    relayOf: () => ({ relay: 'https://relay.example.com' }),
    keep: (host) => kept.push(host),
    forget: (host) => forgotten.push(host.name),
  })
  const heard: [string, HostSessionChange][] = []
  pool.api.onSession((hostId, change) => heard.push([hostId, change]))
  return { pool, link: links.FakeLink.made[0]!, kept, forgotten, heard }
}

describe('the other computers of a page', () => {
  beforeEach(() => localStorage.clear())

  it('connects to every computer but its own, and asks the one a request names', async () => {
    const { pool, link } = await open()
    expect(pool.api.retryDeviceKey).toBeUndefined()
    expect(pool.api.answerDeviceKeyReset).toBeUndefined()
    expect(links.FakeLink.made).toHaveLength(1)
    link.become(connected(studio))
    expect((await pool.api.status()).hosts).toMatchObject([
      { id: STUDIO, name: 'Studio', connection: { state: 'online', terminal: true } },
    ])
    await expect(pool.api.request(STUDIO, 'sessions.list', { a: 1 })).resolves.toBe(
      'sessions.list answered',
    )
    expect(link.asked).toEqual([['sessions.list', { a: 1 }]])
    await expect(pool.api.request('unknown', 'sessions.list', undefined)).rejects.toMatchObject({
      code: 'host_offline',
    })
  })

  it('routes workflows.removeBroken to the selected computer with its original file and hash', async () => {
    const { pool, link } = await open()
    link.become(connected(studio))
    const method = 'workflows.removeBroken'
    const params = { workflowId: 'draft', file: '/flows/draft.yml', hash: 'b'.repeat(64) }
    await expect(pool.api.request(STUDIO, method, params)).resolves.toBe(method + ' answered')
    expect(link.asked).toEqual([[method, params]])
  })

  it('keeps the file selected for removal and stops when the computer lacks that method', async () => {
    const { workflowRemoval, requestWorkflowRemoval } = await import('../lib/workflow-removal')
    const { pool, link } = await open()
    link.become(connected(studio))
    const entry = { id: 'draft', workflow: null, file: '/flows/draft.yml', hash: 'a'.repeat(64) }
    const target = workflowRemoval(entry)
    entry.file = '/flows/draft.yaml'
    entry.hash = 'b'.repeat(64)
    vi.spyOn(link, 'request').mockRejectedValue({ code: 'unknown_method' })
    const request = (method: string, params: unknown) => pool.request(STUDIO, method, params)
    expect(await requestWorkflowRemoval(request, target)).toBe('unsupported')
    expect(link.request).toHaveBeenCalledOnce()
    expect(vi.mocked(link.request).mock.calls[0]?.slice(0, 2)).toEqual([
      'workflows.removeBroken',
      { workflowId: 'draft', file: '/flows/draft.yml', hash: 'a'.repeat(64) },
    ])
    const unknown = workflowRemoval({ ...entry, hash: '' })
    expect(await requestWorkflowRemoval(request, unknown)).toBe('unidentified')
    expect(link.request).toHaveBeenCalledOnce()
  })

  it('refuses a method no window may ask another computer', async () => {
    const { pool, link } = await open()
    link.become(connected(studio))
    await expect(
      pool.api.request(STUDIO, 'no.such.method' as never, {} as never),
    ).rejects.toMatchObject({
      code: 'unknown_method',
    })
    expect(link.asked).toEqual([])
  })

  it('holds a request while it first connects, and fails it once no route got through', async () => {
    const { pool, link } = await open()
    const first = pool.api.request(STUDIO, 'sessions.list', undefined)
    link.options.retryDelay(1)
    await expect(first).rejects.toMatchObject({ code: 'host_offline' })
    expect((await pool.api.status()).hosts).toMatchObject([{ connection: { state: 'offline' } }])
  })

  it('tells the window what the computer says, and keeps from it what is for no page', async () => {
    const { link, heard } = await open()
    link.become(connected(studio))
    link.say('host', { type: 'browser.call' })
    link.say('host', { type: 'artifacts.runtime' })
    link.say('host', { type: 'session.updated' })
    link.become({ kind: 'reconnecting', kept: false } as { kind: string })
    expect(heard).toEqual([
      [STUDIO, { kind: 'open' }],
      [STUDIO, { kind: 'event', event: { type: 'session.updated' } }],
      [STUDIO, { kind: 'closed' }],
    ])
  })

  it('goes on with a session the computer kept, without reading it again', async () => {
    const { link, heard } = await open()
    link.become(connected(studio))
    link.become({ kind: 'reconnecting', kept: true } as { kind: string })
    link.become(connected(studio))
    expect(heard).toEqual([[STUDIO, { kind: 'open' }]])
  })

  it('shows a computer that went as offline once a try fails, while its session can resume', async () => {
    const { pool, link, heard } = await open()
    const state = async () => (await pool.api.status()).hosts![0]!.connection.state
    link.become(connected(studio))
    link.become({ kind: 'reconnecting', kept: true } as never)
    link.options.retryDelay(1)
    expect(await state()).toBe('connecting')
    link.options.retryDelay(2)
    expect(await state()).toBe('offline')
    expect(heard).toEqual([[STUDIO, { kind: 'open' }]])
    link.become(connected(studio))
    expect(await state()).toBe('online')
    expect(heard).toHaveLength(1)
  })

  it('shows a stop during a kept handshake without ending the session', async () => {
    const { pool, link, heard } = await open()
    const connection = async () => (await pool.api.status()).hosts![0]!.connection
    const retry = (reason: 'stopping' | 'unavailable' | null) => {
      const state = { kind: 'reconnecting', kept: true, reason }
      link.become(state)
    }
    link.become(connected(studio))
    retry(null)
    link.options.retryDelay(1)
    retry('stopping')
    link.options.retryDelay(2)
    expect(await connection()).toEqual({ state: 'offline', closing: 'stopping' })
    retry(null)
    link.options.retryDelay(3)
    expect(await connection()).toEqual({ state: 'offline', closing: 'stopping' })
    retry('unavailable')
    expect(await connection()).toEqual({ state: 'offline' })
    retry('stopping')
    link.become(connected(studio))
    expect(await connection()).not.toHaveProperty('closing')
    expect(heard).toEqual([[STUDIO, { kind: 'open' }]])
  })

  it('forgets a computer that removed this browser and marks its status removed', async () => {
    const { pool, link, forgotten } = await open([home, studio, computer(3, 'Office')])
    const officeLink = links.FakeLink.made[1]!
    const updates: unknown[] = []
    pool.api.onChanged((status) => updates.push(status.hosts))
    link.become(connected(studio))
    officeLink.become(connected(computer(3, 'Office')))
    expect((await pool.api.status()).hosts).toMatchObject([
      { id: STUDIO, removed: false },
      { name: 'Office', removed: false },
    ])

    link.become({ kind: 'stopped', reason: 'removed' } as { kind: string })
    officeLink.become({ kind: 'stopped', reason: 'update_host' } as { kind: string })
    expect(forgotten).toEqual(['Studio'])
    expect((await pool.api.status()).hosts).toMatchObject([
      { id: STUDIO, removed: true, connection: { state: 'stopped', reason: 'removed' } },
      { name: 'Office', removed: false, connection: { state: 'stopped', reason: 'update_host' } },
    ])
    expect(updates.at(-1)).toMatchObject([
      { id: STUDIO, removed: true, connection: { state: 'stopped', reason: 'removed' } },
      { name: 'Office', removed: false, connection: { state: 'stopped', reason: 'update_host' } },
    ])
  })

  it('reports only newly hidden computers once, even when changes share a notification', async () => {
    const { pool, link } = await open([home, studio, computer(3, 'Office'), computer(4, 'Desk')])
    const otherAccount = { kind: 'stopped', reason: 'other_account' }
    const removed = { kind: 'stopped', reason: 'removed' }
    const folded: string[][] = []
    try {
      // Office was already hidden before the page first read its list.
      links.FakeLink.made[1]!.become(otherAccount)
      const initial = await pool.api.status()
      expect(initial.hosts?.map((host) => host.name)).toEqual(['Studio', 'Desk'])
      pool.api.onChanged((status) => {
        if (status.newlyFolded) folded.push(status.newlyFolded)
      })
      link.become(otherAccount)
      links.FakeLink.made[2]!.become(removed)
      // A direct read neither reveals nor consumes the next change.
      const current = await pool.api.status()
      expect(current.newlyFolded).toBeUndefined()
      expect(current.hosts?.map((host) => host.name)).toEqual(['Desk'])
      expect(folded).toEqual([[STUDIO]])
      pool.changed()
      await Promise.resolve()
      expect(folded).toEqual([[STUDIO]])
    } finally {
      pool.stop()
    }
  })

  it('is silent once it stopped, so nothing is kept again after the browser is cleared', async () => {
    const { pool, link, kept, heard } = await open()
    link.become(connected(studio))
    pool.stop()
    const before = kept.length
    link.become({ kind: 'stopped', reason: 'removed' } as { kind: string })
    link.become(connected(studio))
    expect(link.stopped).toBe(true)
    expect(clearPlanLimitNotices).toHaveBeenCalledWith(link)
    expect(kept).toHaveLength(before)
    expect(heard).toHaveLength(1)
  })
})
