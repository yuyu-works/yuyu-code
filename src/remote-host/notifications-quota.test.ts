import { expect, it, vi } from 'vitest'
import { DEFAULT_CHOICES, LIVE_ACTIVITY_V2, type DevicePush } from '@shared/remote/push'
import type { DeviceStore } from './devices'
import { DeviceNotifications } from './notifications'
import type { PushJob } from './notifier'
import { PushSender } from './push-sender'
import { WebPushSender, type WebAlert } from './web-push-sender'

vi.mock('./devices', () => ({ publicKeyBytes: () => new Uint8Array(32) }))
vi.mock('@shared/log/process-log', () => ({ addLogSecret: () => {}, writeLog: () => {} }))
vi.mock('@shared/log/requests', () => ({ logDevicePush: () => {} }))
vi.mock('@shared/remote/push', async (original) => ({
  ...(await original<typeof import('@shared/remote/push')>()),
  pushTag: async () => 'tag',
  sealPush: async () => new Uint8Array(1),
}))
vi.mock('./web-push', () => ({
  encryptWebPush: () => new Uint8Array(1),
  openWebPushSecrets: () => ({ auth: new Uint8Array(16), vapidPrivateKey: new Uint8Array(32) }),
  vapidAuthorization: () => 'test',
}))

const alert: WebAlert = {
  type: 'alert',
  deviceId: 'phone',
  subject: 'limit:window',
  title: 'Limit',
  body: '',
  event: { kind: 'plan-limit', agentId: 'agent' },
}
const activity: PushJob = {
  type: 'activity',
  deviceId: 'phone',
  subject: 'activity',
  action: 'update',
  count: 0,
  sessionId: null,
  title: null,
  payload: { kind: 'limit', agentId: 'agent' },
}
const other: WebAlert = {
  ...alert,
  subject: 'session',
  event: { kind: 'error', sessionId: 'session' },
}

function setup() {
  const push: DevicePush = {
    target: {
      apns: { token: 'test', environment: 'sandbox' },
      activity: { update: 'update', version: LIVE_ACTIVITY_V2 },
    },
    choices: { ...DEFAULT_CHOICES, onlyAway: false, planLimits: true },
  }
  const state = {
    current: true,
    web: { endpoint: 'https://example.test', p256dh: 'AA', vapidKey: 'AA', sealed: 'test' },
  }
  const sign = vi.fn(async () => new Uint8Array(64))
  const fetch = vi.fn(async () => new Response(null, { status: 200 }))
  const dropped = vi.fn()
  const options = {
    key: { publicKey: new Uint8Array(32), sign },
    hostId: 'host',
    hostName: () => 'Host',
    shouldSend: (job: PushJob) => job === other || state.current,
    log: () => {},
    fetch,
    retry: { attempts: 1 },
  }
  const sender = new PushSender({
    ...options,
    url: 'https://example.test',
    token: () => 'test',
    device: () => ({ publicKey: 'device', push }),
    unregistered: dropped,
  })
  const browser = new WebPushSender({
    ...options,
    device: () => ({ publicKey: 'device', web: state.web, details: true }),
    secrets: () => ({ auth: new Uint8Array(16), vapidPrivateKey: new Uint8Array(32) }),
    gone: dropped,
  })
  return { state, push, sign, fetch, dropped, sender, browser }
}

// Both transports finish all work in memory before the next event loop turn.
const drain = () => new Promise<void>((resolve) => setImmediate(resolve))

it('keeps a reused registration available for subsequent errors after a delayed 410', async () => {
  const device = { id: 'phone', publicKey: 'device', account: 'one' }
  let push: DevicePush | null = null
  const devices = {
    get: () => device,
    list: () => [device],
    push: () => push,
    setPush: async (_id: string, next: DevicePush) => {
      push = next
      return true
    },
  } as unknown as DeviceStore
  const reply = Promise.withResolvers<Response>()
  const fetch = vi.fn(async () => new Response()).mockImplementationOnce(() => reply.promise)
  const notifications = new DeviceNotifications({
    devices,
    key: { publicKey: new Uint8Array(32), sign: async () => new Uint8Array(64) },
    hostId: 'host',
    hostName: () => 'Host',
    token: () => 'test',
    url: 'https://example.test',
    storeKey: new Uint8Array(32),
    showing: () => false,
    foreground: () => false,
    tell: () => {},
    log: () => {},
    mergeMs: 1,
    fetch,
  })
  const target = { apns: { token: 'test', environment: 'sandbox' as const } }
  const error = (sessionId: string) =>
    notifications.attention({
      kind: 'error',
      sessionId,
      title: 'Error',
      body: '',
      devices: [],
      inFront: false,
    })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await notifications.update(device.id, { target, choices: { onlyAway: false } })
    error('first')
    vi.advanceTimersByTime(5)
    await drain()
    expect(fetch).toHaveBeenCalledOnce()
    device.account = 'two'
    await notifications.update(device.id, { target: null })
    await notifications.update(device.id, { target })
    reply.resolve(new Response(null, { status: 410 }))
    await drain()
    expect(notifications.state(device.id).target.apns).toBe(true)
    error('next')
    vi.advanceTimersByTime(5)
    await drain()
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    notifications.stop()
    vi.useRealTimers()
  }
})

it('keeps a new registration at the same address when an ordinary alert fails late', async () => {
  const { sender, browser, state, push, fetch, dropped } = setup()
  const reply = Promise.withResolvers<Response>()
  fetch.mockImplementationOnce(() => reply.promise).mockImplementationOnce(() => reply.promise)
  sender.send(other)
  browser.send(other)
  await drain()
  expect(fetch).toHaveBeenCalledTimes(2)
  push.target = { apns: { ...push.target!.apns } }
  state.web = { ...state.web }
  reply.resolve(new Response(null, { status: 410 }))
  await drain()
  expect(dropped).not.toHaveBeenCalled()
})

for (const path of ['alert', 'activity', 'browser'] as const) {
  it(`checks the quota recipient after signing the ${path} request`, async () => {
    const { sender, browser, state, sign, fetch } = setup()
    sign.mockImplementationOnce(async () => {
      state.current = false
      return new Uint8Array(64)
    })
    if (path === 'browser') browser.send(alert)
    else sender.send(path === 'activity' ? activity : alert)
    await drain()
    expect(sign).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    if (path === 'browser') browser.send(other)
    else sender.send(other)
    await drain()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it(`ignores a late rejection of the previous ${path} registration`, async () => {
    const { sender, browser, state, fetch, dropped } = setup()
    const reply = Promise.withResolvers<Response>()
    fetch.mockImplementationOnce(() => reply.promise)
    if (path === 'browser') browser.send(alert)
    else sender.send(path === 'activity' ? activity : alert)
    await drain()
    expect(fetch).toHaveBeenCalledOnce()
    state.current = false
    reply.resolve(new Response(null, { status: 410 }))
    await drain()
    expect(dropped).not.toHaveBeenCalled()
    state.current = true
    fetch.mockResolvedValueOnce(new Response(null, { status: 410 }))
    if (path === 'browser') browser.send(alert)
    else sender.send(path === 'activity' ? activity : alert)
    await drain()
    expect(dropped).toHaveBeenCalledOnce()
  })
}

it.each(['settled', 'disabled', 'still waiting'])(
  'rechecks a workflow alert before retrying Web Push (%s)',
  async (change) => {
    const device = { id: 'browser', publicKey: 'device' }
    let push: DevicePush = {
      target: null,
      web: { endpoint: 'https://example.test', p256dh: 'AA', vapidKey: 'AA', sealed: 'test' },
      choices: { ...DEFAULT_CHOICES, permission: true, onlyAway: false },
    }
    const fetch = vi
      .fn(async () => new Response())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    const notifications = new DeviceNotifications({
      devices: {
        get: () => device,
        list: () => [device],
        push: () => push,
        setPush: async (_id: string, next: DevicePush) => {
          push = next
          return true
        },
      } as unknown as DeviceStore,
      key: { publicKey: new Uint8Array(32), sign: async () => new Uint8Array(64) },
      hostId: 'host',
      hostName: () => 'Host',
      token: () => 'test',
      url: 'https://example.test',
      storeKey: new Uint8Array(32),
      showing: () => false,
      foreground: () => false,
      tell: () => {},
      log: () => {},
      mergeMs: 1,
      retry: { firstMs: 1000, attempts: 2 },
      fetch,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      notifications.attention({
        kind: 'permission',
        taskId: 'workflow',
        sessionId: 'step',
        title: 'Review',
        body: '',
        inFront: false,
        devices: [],
      })
      vi.advanceTimersByTime(1)
      await drain()
      expect(fetch).toHaveBeenCalledOnce()
      if (change === 'settled') {
        notifications.setActivity({
          running: [],
          error: [],
          ended: [],
          limit: null,
          waitingMeta: {},
          follow: { bySession: {}, tasks: {} },
        })
      } else if (change === 'disabled') {
        await notifications.update(device.id, { choices: { permission: false } })
      }
      vi.advanceTimersByTime(1000)
      await drain()
      expect(fetch).toHaveBeenCalledTimes(change === 'still waiting' ? 2 : 1)
    } finally {
      notifications.stop()
      vi.useRealTimers()
    }
  },
)
