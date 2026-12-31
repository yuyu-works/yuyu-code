import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostAttention } from '@shared/remote/host-admin'
import type { HostLink, LinkState } from '@shared/remote/link'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { commandOn, notifyAttention, type BrowserNotifications } from './notifications'
import { setPlanLimitNotices, syncPush, usePlanLimitNotices, WebPush } from './push'
import { DEFAULT_CHOICES, NOTIFICATIONS_GET, NOTIFICATIONS_SET } from '@shared/remote/push'
import { encodeRelayBytes, relayHostId } from '@shared/remote/relay'
import * as webPush from '@shared/remote/web-push'
import * as pushStore from './push-store'
import type { PushClick } from './push-store'
import type { HostPool } from './host-pool'
import { PoolPush } from './pool-push'
import { handlePush, type PushWorkerScope } from './push-worker'

const permissionAttention: HostAttention = {
  kind: 'permission',
  sessionId: 'sess-1',
  title: 'Permission needed',
  body: 'Allow running git status',
}

function throwingNotifications(): BrowserNotifications {
  const Ctor = function () {
    throw new TypeError('Notification constructor cannot be used in this context')
  } as unknown as BrowserNotifications
  Object.defineProperty(Ctor, 'permission', { value: 'granted', configurable: true })
  Ctor.requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
  return Ctor
}

function fakeNotifications() {
  const instances: Array<{
    title: string
    options?: NotificationOptions
    onclick: ((this: Notification, ev: Event) => unknown) | null
    close: ReturnType<typeof vi.fn>
  }> = []
  const Ctor = vi.fn(function (title: string, options?: NotificationOptions) {
    const instance = {
      title,
      options,
      onclick: null as ((this: Notification, ev: Event) => unknown) | null,
      close: vi.fn(),
    }
    instances.push(instance)
    return instance
  }) as unknown as BrowserNotifications & ReturnType<typeof vi.fn>
  Object.defineProperty(Ctor, 'permission', { value: 'granted', configurable: true })
  Ctor.requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
  return { Ctor, instances }
}

describe('web notifyAttention', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['same', 'other account', 'other host'])(
    'checks a second computer again after a kept reconnect (%s)',
    async (resume) => {
      const key = new Uint8Array(32).fill(2)
      const id = await relayHostId(key)
      const subscription = {
        endpoint: 'https://example.org/push',
        options: { applicationServerKey: key.buffer },
        getKey: () => key.buffer,
      }
      const pushManager = { getSubscription: async () => subscription }
      const Notification = { permission: 'granted' }
      vi.stubGlobal('window', { isSecureContext: true, Notification, PushManager: {} })
      vi.stubGlobal('Notification', Notification)
      vi.stubGlobal('navigator', {
        languages: ['en'],
        userAgent: 'Test',
        serviceWorker: { ready: Promise.resolve({ pushManager }) },
      })
      vi.spyOn(pushStore, 'loadPushRecord').mockResolvedValue({
        vapid: { publicKey: encodeRelayBytes(key), privateKey: 'test' },
        hosts: {},
        sound: true,
      })
      vi.spyOn(pushStore, 'savePushRecord').mockResolvedValue(undefined)
      const welcome = {
        features: [webPush.WEB_PUSH_FEATURE],
        host: { version: '0.2.19' },
        device: { id: 'browser' },
        account: 'A',
      }
      let state = { kind: 'connected', welcome } as LinkState
      const listeners = new Set<(next: LinkState) => void>()
      const move = (next: LinkState) => {
        state = next
        for (const listener of listeners) listener(next)
      }
      const first = Promise.withResolvers<void>()
      const reply = { host: { id, key: encodeRelayBytes(key) }, choices: DEFAULT_CHOICES }
      const request = vi.fn(async (method: string) => {
        if (method === NOTIFICATIONS_GET && request.mock.calls.length === 1) await first.promise
        return reply
      })
      const link = {
        get state() {
          return state
        },
        welcomeFeatures: welcome.features,
        request,
        onState(listener: (next: LinkState) => void) {
          listeners.add(listener)
          listener(state)
          return () => listeners.delete(listener)
        },
      }
      const host = { relay: { id } }
      const pool = {
        api: {
          onSession: (listener: (id: string, change: { kind: string }) => void) =>
            listener('second', { kind: 'open' }),
        },
        connected: () => (state.kind === 'connected' ? [{ id: 'second', host, link }] : []),
        linkOf: () => link,
        relayIdOf: () => host.relay.id,
      } as unknown as HostPool
      const push = new PoolPush(pool, () => DEFAULT_SETTINGS)
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
      move({ kind: 'reconnecting', kept: true, reason: null })
      if (resume === 'other host') host.relay.id = 'other'
      const account = resume === 'other account' ? 'B' : 'A'
      move({
        kind: 'connected',
        welcome: { ...welcome, account, resumed: { request: 1 } },
      } as LinkState)
      first.resolve()
      // Drain the serialized hand-offs, including the resumed read.
      await syncPush({ state: { kind: 'connecting' } } as HostLink, DEFAULT_SETTINGS, null)
      if (resume === 'same') {
        expect(push.active('second')).toBe(true)
        expect(request.mock.calls.map(([method]) => method)).toEqual([
          NOTIFICATIONS_GET,
          NOTIFICATIONS_GET,
          NOTIFICATIONS_SET,
        ])
      } else {
        expect(request).toHaveBeenCalledOnce()
        expect(push.active('second')).toBe(false)
      }
      move({ kind: 'connecting' } as LinkState)
    },
  )

  it('only writes plan alerts on request, to connected hosts that offer them', async () => {
    vi.stubGlobal('window', { isSecureContext: false })
    const key = new Uint8Array(32).fill(1)
    const id = await relayHostId(key)
    const connect = async (version?: string, planLimits?: boolean) => {
      const choices = { ...DEFAULT_CHOICES }
      if (planLimits !== undefined) choices.planLimits = planLimits
      const state = {
        kind: 'connected',
        welcome: { features: [webPush.WEB_PUSH_FEATURE], host: { version } },
      }
      let disconnect = () => {}
      const writes: unknown[] = []
      const link = {
        state,
        welcomeFeatures: state.welcome.features,
        onState(listener: (state: LinkState) => void) {
          listener(state as LinkState)
          disconnect = () => listener({ kind: 'connecting' } as LinkState)
          return () => {}
        },
        async request(method: string, params?: { choices: object }) {
          if (method === NOTIFICATIONS_SET) {
            writes.push(params)
            Object.assign(choices, params?.choices)
          } else expect(method).toBe(NOTIFICATIONS_GET)
          return { choices: { ...choices }, host: { id, key: encodeRelayBytes(key) } }
        },
      } as unknown as HostLink
      await syncPush(link, DEFAULT_SETTINGS, id)
      return { link, writes, disconnect }
    }
    const older = await connect('0.2.13')
    const unknown = await connect()
    const dev = await connect('development')
    expect(usePlanLimitNotices.getState().size).toBe(0)
    const fresh = await connect('0.2.14')
    const off = await connect(undefined, false)
    const on = await connect('0.2.18', true)
    expect(usePlanLimitNotices.getState().get(fresh.link)).toBe(false)
    expect(usePlanLimitNotices.getState().get(off.link)).toBe(false)
    expect(usePlanLimitNotices.getState().get(on.link)).toBe(true)
    // A real subscription hand-off writes the other switches, never the desktop plan default.
    const subscription = {
      endpoint: 'https://example.org/push',
      options: { applicationServerKey: key.buffer },
      getKey: () => key.buffer,
    }
    const pushManager = { getSubscription: async () => subscription }
    const Notification = { permission: 'granted' }
    vi.stubGlobal('window', { isSecureContext: true, Notification, PushManager: {} })
    vi.stubGlobal('Notification', Notification)
    vi.stubGlobal('navigator', {
      languages: ['en'],
      userAgent: 'Test',
      serviceWorker: { ready: Promise.resolve({ pushManager }) },
    })
    vi.spyOn(pushStore, 'loadPushRecord').mockResolvedValue({
      vapid: { publicKey: encodeRelayBytes(key), privateKey: 'test' },
      hosts: {},
      sound: true,
    })
    vi.spyOn(pushStore, 'savePushRecord').mockResolvedValue(undefined)
    for (const permission of [false, true]) {
      await syncPush(
        fresh.link,
        { ...DEFAULT_SETTINGS, notifications: { ...DEFAULT_SETTINGS.notifications, permission } },
        id,
      )
    }
    expect(fresh.writes).toHaveLength(2)
    for (const write of fresh.writes) expect(write).not.toHaveProperty('choices.planLimits')
    fresh.writes.length = 0
    await setPlanLimitNotices(false)
    expect(fresh.writes).toEqual([])
    expect(on.writes).toEqual([{ choices: { planLimits: false } }])
    off.disconnect()
    await setPlanLimitNotices(true)
    expect(fresh.writes).toEqual([{ choices: { planLimits: true } }])
    expect(on.writes.at(-1)).toEqual({ choices: { planLimits: true } })
    expect(usePlanLimitNotices.getState().get(fresh.link)).toBe(true)
    for (const host of [older, unknown, dev, off]) expect(host.writes).toEqual([])
    fresh.disconnect()
    on.disconnect()
    expect(usePlanLimitNotices.getState().size).toBe(0)
  })

  it('opens Usage for plan alerts even if a session hit the limit, without duplicating a push', async () => {
    vi.stubGlobal('navigator', {})
    const { Ctor, instances } = fakeNotifications()
    const open = vi.fn()
    const alert: HostAttention = {
      kind: 'plan-limit',
      agentId: 'codex',
      sessionId: 's1',
      key: 'limit-1',
      level: 'reached',
      usedPercent: 100,
      title: 'Limit',
      body: 'Reached',
    }
    const deps = {
      notifications: Ctor,
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      open,
    }
    expect(await notifyAttention(alert, { ...deps, pushed: () => true })).toBe(false)
    expect(await notifyAttention(alert, deps)).toBe(true)
    expect(instances).toHaveLength(1)
    instances[0]!.onclick!.call({} as Notification, {} as Event)
    expect(open).toHaveBeenCalledWith({ kind: 'open-usage' })
    const showNotification = vi.fn<(title: string, options?: NotificationOptions) => Promise<void>>(
      async () => undefined,
    )
    vi.stubGlobal('navigator', {
      serviceWorker: { getRegistration: async () => ({ showNotification }) },
    })
    expect(await notifyAttention(alert, { ...deps, clickHost: 'h1' })).toBe(true)
    expect(showNotification.mock.calls[0]?.[1]?.data).toMatchObject({
      host: 'h1',
      command: { kind: 'open-usage' },
    })
  })

  it('uses serviceWorker registration.showNotification with tag and click data without calling the Notification constructor', async () => {
    const showNotification = vi.fn<(title: string, options?: NotificationOptions) => Promise<void>>(
      async () => undefined,
    )
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn(async () => ({ showNotification })),
      },
    })
    const open = vi.fn()

    const shown = await notifyAttention(permissionAttention, {
      notifications: throwingNotifications(),
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      open,
    })

    expect(shown).toBe(true)
    expect(showNotification).toHaveBeenCalledTimes(1)
    expect(showNotification).toHaveBeenCalledWith('Permission needed', {
      body: 'Allow running git status',
      tag: 'sess-1',
      silent: true,
      data: {
        type: 'kettu-notification-click',
        command: { kind: 'open-session', sessionId: 'sess-1' },
      } satisfies PushClick,
    })

    // A newer notice for the same session reuses the same tag to replace the older one.
    await notifyAttention(
      { ...permissionAttention, body: 'Allow running git diff' },
      {
        notifications: throwingNotifications(),
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        open,
      },
    )
    expect(showNotification).toHaveBeenCalledTimes(2)
    expect(showNotification.mock.calls[1]?.[1]?.tag).toBe('sess-1')
  })

  it('routes a click on a service-worker attention notification by host (own, others, unknown, or omitted)', async () => {
    const showNotification = vi.fn<(title: string, options?: NotificationOptions) => Promise<void>>(
      async () => undefined,
    )
    const swListeners = new Set<(event: MessageEvent) => void>()
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn(async () => ({ showNotification })),
        addEventListener: vi.fn((type: string, listener: (event: MessageEvent) => void) => {
          if (type === 'message') swListeners.add(listener)
        }),
      },
    })

    // Simulate the service worker handling notificationclick and messaging the page.
    let clickHandler: ((event: unknown) => void) | null = null
    const focus = vi.fn(async () => pageClient)
    const postMessage = vi.fn((data: unknown) => {
      for (const listener of swListeners) listener({ data } as MessageEvent)
    })
    const pageClient = { focused: false, focus, postMessage }
    const worker: PushWorkerScope = {
      registration: {} as ServiceWorkerRegistration,
      clients: {
        matchAll: vi.fn(async () => [pageClient]),
        openWindow: vi.fn(async () => null),
      },
      addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
        if (type === 'notificationclick') clickHandler = listener
      }) as unknown as PushWorkerScope['addEventListener'],
    }
    handlePush(worker)

    const link = {
      state: { kind: 'connecting' } as LinkState,
      onState: () => () => {},
      onMessage: () => () => {},
    } as unknown as HostLink
    const push = new WebPush({
      link,
      settings: () => DEFAULT_SETTINGS,
      onSettingsChanged: () => () => {},
      hostId: 'relay-own',
      others: (relayId, command) =>
        relayId === 'relay-peer' ? commandOn('peer-host-id', command) : null,
    })
    const opened = vi.fn()
    push.onOpen(opened)
    push.start()

    const clickLastShown = async () => {
      const shownOptions = showNotification.mock.calls.at(-1)?.[1] as
        (NotificationOptions & { data?: unknown }) | undefined
      const close = vi.fn()
      const waits: Promise<unknown>[] = []
      clickHandler!({
        notification: { data: shownOptions?.data, close },
        waitUntil: (promise: Promise<unknown>) => waits.push(promise),
      })
      await Promise.all(waits)
      expect(close).toHaveBeenCalledTimes(1)
      return shownOptions
    }

    // 1. Known host matching this page -> opens on this page.
    await notifyAttention(permissionAttention, {
      notifications: throwingNotifications(),
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      clickHost: push.host,
      open: vi.fn(),
    })
    const ownOptions = await clickLastShown()
    expect(ownOptions?.data).toEqual({
      type: 'kettu-notification-click',
      host: 'relay-own',
      command: { kind: 'open-session', sessionId: 'sess-1' },
    })
    expect(opened).toHaveBeenLastCalledWith({ kind: 'open-session', sessionId: 'sess-1' })

    // 2. Known host belonging to another host in `others` -> opens with that host's command.
    await notifyAttention(permissionAttention, {
      notifications: throwingNotifications(),
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      hostId: 'peer-host-id',
      clickHost: 'relay-peer',
      open: vi.fn(),
    })
    const peerOptions = await clickLastShown()
    expect(peerOptions?.tag).toBe('peer-host-id:sess-1')
    expect(peerOptions?.data).toEqual({
      type: 'kettu-notification-click',
      host: 'relay-peer',
      command: { kind: 'open-session', sessionId: 'sess-1' },
    })
    expect(opened).toHaveBeenLastCalledWith({
      kind: 'open-session',
      sessionId: 'sess-1',
      hostId: 'peer-host-id',
    })

    // An inbox notification carries the raw session and item ids through the worker.
    await notifyAttention(
      {
        kind: 'turn-ended',
        title: 'Done',
        body: 'Session archived',
        sessionId: 'sess-1',
        inboxItemId: 'summary-1',
      },
      {
        notifications: throwingNotifications(),
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        hostId: 'peer-host-id',
        clickHost: 'relay-peer',
        open: vi.fn(),
      },
    )
    postMessage.mockClear()
    opened.mockClear()
    const summary = await clickLastShown()
    const command = { kind: 'open-inbox-item', itemId: 'summary-1', sessionId: 'sess-1' }
    expect(summary?.data).toEqual({ type: 'kettu-notification-click', host: 'relay-peer', command })
    // An already open older page only understands open-session. New pages prefer the item.
    expect(postMessage).toHaveBeenCalledTimes(1)
    expect(postMessage).toHaveBeenCalledWith({
      type: 'kettu-notification-click',
      host: 'relay-peer',
      command: { kind: 'open-session', sessionId: 'sess-1' },
      inboxItemId: 'summary-1',
    })
    expect(opened).toHaveBeenCalledTimes(1)
    expect(opened).toHaveBeenLastCalledWith({ ...command, hostId: 'peer-host-id' })

    // 3. Known host belonging to neither this page nor `others` (another tab's host) -> ignored.
    opened.mockClear()
    await notifyAttention(permissionAttention, {
      notifications: throwingNotifications(),
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      clickHost: 'relay-unrelated',
      open: vi.fn(),
    })
    await clickLastShown()
    expect(opened).not.toHaveBeenCalled()

    // 4. Unknown host (omitted) -> keeps existing behavior and opens directly.
    await notifyAttention(permissionAttention, {
      notifications: throwingNotifications(),
      settings: () => DEFAULT_SETTINGS,
      inFront: () => false,
      hostId: 'remote-host-2',
      open: vi.fn(),
    })
    const omittedOptions = await clickLastShown()
    expect(omittedOptions?.data).toEqual({
      type: 'kettu-notification-click',
      command: { kind: 'open-session', sessionId: 'sess-1', hostId: 'remote-host-2' },
    })
    expect(opened).toHaveBeenCalledWith({
      kind: 'open-session',
      sessionId: 'sess-1',
      hostId: 'remote-host-2',
    })
    expect(focus).toHaveBeenCalled()
  })

  it('falls back to the Notification constructor when no service worker is registered and catches Safari TypeError', async () => {
    vi.stubGlobal('navigator', {})
    const open = vi.fn()

    // When constructor throws (Safari on iPhone/iPad without SW), returns false instead of throwing.
    await expect(
      notifyAttention(permissionAttention, {
        notifications: throwingNotifications(),
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        open,
      }),
    ).resolves.toBe(false)

    // When constructor succeeds, wires onclick to close and open the target command.
    const { Ctor, instances } = fakeNotifications()
    await expect(
      notifyAttention(permissionAttention, {
        notifications: Ctor,
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        open,
      }),
    ).resolves.toBe(true)

    expect(instances).toHaveLength(1)
    expect(instances[0]?.options).toEqual({
      body: 'Allow running git status',
      tag: 'sess-1',
      silent: true,
    })
    instances[0]?.onclick?.call({} as Notification, {} as Event)
    expect(instances[0]?.close).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith({ kind: 'open-session', sessionId: 'sess-1' })
  })

  it('falls back to the Notification constructor when registration.showNotification rejects', async () => {
    const showNotification = vi.fn(async () => {
      throw new TypeError('No active service worker')
    })
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn(async () => ({ showNotification })),
      },
    })

    const { Ctor, instances } = fakeNotifications()
    await expect(
      notifyAttention(permissionAttention, {
        notifications: Ctor,
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        open: vi.fn(),
      }),
    ).resolves.toBe(true)
    expect(instances).toHaveLength(1)

    // And still returns false cleanly if both showNotification and the constructor throw.
    await expect(
      notifyAttention(permissionAttention, {
        notifications: throwingNotifications(),
        settings: () => DEFAULT_SETTINGS,
        inFront: () => false,
        open: vi.fn(),
      }),
    ).resolves.toBe(false)
  })

  it.each([
    ['en', 'Yuyu Code', 'Wants to use kettu_browser_tabs', 'Wants to use Yuyu Code: browser_tabs'],
    ['zh-CN', '鱼鱼 Code', '想使用 kettu_browser_tabs', '想使用 鱼鱼 Code：browser_tabs'],
  ] as const)(
    'brands legacy Web Push permission bodies without bodyTemplate in %s (#2227)',
    async (locale, appName, legacyBody, expectedBody) => {
      const showNotification = vi.fn<
        (title: string, options?: NotificationOptions) => Promise<void>
      >(async () => undefined)
      let pushHandler: ((event: unknown) => void) | null = null
      const worker: PushWorkerScope = {
        registration: {
          pushManager: {
            getSubscription: vi.fn(async () => ({
              getKey: () => new Uint8Array(65).buffer,
            })),
          },
          showNotification,
        } as unknown as ServiceWorkerRegistration,
        clients: {
          matchAll: vi.fn(async () => []),
          openWindow: vi.fn(async () => null),
        },
        addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
          if (type === 'push') pushHandler = listener
        }) as unknown as PushWorkerScope['addEventListener'],
      }
      vi.spyOn(pushStore, 'loadPushRecord').mockResolvedValue({
        vapid: { publicKey: 'pub', privateKey: 'priv' },
        hosts: { h1: new Uint8Array(32) },
        sound: true,
        locale,
      })
      const openSpy = vi.spyOn(webPush, 'openWebPush')
      handlePush(worker)

      const dispatchPush = async (content: webPush.WebPushContent) => {
        openSpy.mockResolvedValueOnce(content)
        showNotification.mockClear()
        const waits: Promise<unknown>[] = []
        pushHandler!({
          data: { arrayBuffer: () => new Uint8Array([1]).buffer },
          waitUntil: (promise: Promise<unknown>) => waits.push(promise),
        })
        await Promise.all(waits)
        return showNotification.mock.calls[0]?.[1]?.body
      }

      const base = {
        v: 1 as const,
        host: 'h1',
        hostName: 'Office Mac',
        at: 1,
        tag: 'sess-1',
        sessionId: 'sess-1',
        title: 'Demo',
      }

      await dispatchPush({ ...base, kind: 'permission', sideSessionId: 'side' })
      expect(showNotification.mock.calls[0]?.[1]?.data).toMatchObject({
        host: 'h1',
        command: { kind: 'open-session', sessionId: 'sess-1', sideSessionId: 'side' },
      })

      await dispatchPush({ ...base, kind: 'plan-limit', agentId: 'codex', body: 'Plan limit' })
      expect(showNotification.mock.calls[0]?.[1]).toMatchObject({
        body: 'Plan limit',
        data: { host: 'h1', command: { kind: 'open-usage' } },
      })

      // Legacy permission push without bodyTemplate runs permissionBody.
      expect(await dispatchPush({ ...base, kind: 'permission', body: legacyBody })).toBe(
        expectedBody,
      )
      // Explicit title without prefix also brands in the viewer's locale.
      const explicitShown = await dispatchPush({
        ...base,
        kind: 'permission',
        body: 'kettu: browser_tabs',
      })
      expect(explicitShown).toContain(appName)
      expect(explicitShown).toContain('browser_tabs')
      expect(explicitShown).not.toMatch(/kettu/i)

      // Counter-examples: prose, ambiguous commands, templated bodies, and non-permission pushes.
      expect(await dispatchPush({ ...base, kind: 'permission', body: 'Use Kettu here' })).toBe(
        'Use Kettu here',
      )
      expect(await dispatchPush({ ...base, kind: 'permission', body: 'kettu_sync' })).toBe(
        'kettu_sync',
      )
      expect(
        await dispatchPush({
          ...base,
          kind: 'permission',
          body: legacyBody,
          bodyTemplate: { key: 'attention.wantsToUse', params: { tool: 'github: search' } },
        }),
      ).toContain('github: search')
      expect(await dispatchPush({ ...base, kind: 'turn-ended', body: legacyBody })).toBe(legacyBody)
    },
  )
})
