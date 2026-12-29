// A page over plain http has no `crypto.randomUUID`, `crypto.subtle` or `navigator.clipboard`;
// `getRandomValues` stays.
import { beforeAll, expect, it, vi } from 'vitest'

beforeAll(() => {
  const { crypto } = globalThis
  Object.defineProperty(globalThis, 'crypto', {
    value: { getRandomValues: crypto.getRandomValues.bind(crypto) },
    configurable: true,
  })
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  // What the web client's build fills in.
  Object.assign(globalThis, {
    __KETTU_VERSION__: '0.0.0',
    __KETTU_HOSTED__: false,
    __KETTU_RELAY_BUILD__: false,
    __KETTU_ACCOUNT_URL__: '',
    __KETTU_RELAY_URL__: '',
    __KETTU_REGION_KEYS__: '',
  })
})

it('loads what the web client starts with on a page over plain http', async () => {
  expect('randomUUID' in crypto).toBe(false)
  expect(crypto.subtle).toBeUndefined()
  // What launchApp loads before it draws anything.
  const [{ bootstrap }, { renderApp }] = await Promise.all([
    import('@renderer/app/bootstrap'),
    import('@renderer/app/render'),
    import('@renderer/web/launch'),
    import('@renderer/features/artifacts/frame-link'),
    import('@renderer/features/artifacts/virtual-frame-host'),
    import('@renderer/web/runtime-relay'),
    import('@renderer/stores/web-lock'),
  ])
  expect(bootstrap).toBeTypeOf('function')
  expect(renderApp).toBeTypeOf('function')
})

it('keeps a slow dial on bandwidth changes and redials on online', async () => {
  const { HostLink } = await import('@shared/remote/link')
  type HostLinkInstance = InstanceType<typeof HostLink>
  const { launchApp } = await import('@renderer/web/launch')
  const { WebSettings } = await import('@renderer/web/settings')
  const { runWebTeardown } = await import('@renderer/web/lock-lifecycle')
  const media = await import('@renderer/web/media')
  vi.spyOn(media, 'startMediaWorker').mockImplementation(() => {})
  const connection = Object.assign(new EventTarget(), { downlink: 4 })
  const previous = Object.getOwnPropertyDescriptor(navigator, 'connection')
  Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
  vi.stubGlobal('kettu', {})
  vi.useFakeTimers({ toFake: ['Date'] })
  const dial = vi.fn<(signal?: AbortSignal) => Promise<never>>(() => new Promise(() => {}))
  const started = new Error('stop before mounting')
  const start = HostLink.prototype.start
  vi.spyOn(HostLink.prototype, 'start').mockImplementationOnce(function (this: HostLinkInstance) {
    start.call(this)
    throw started
  })
  try {
    await expect(
      launchApp(
        {
          dial,
          // This dial stays pending and never enters the handshake.
          key: { publicKey: new Uint8Array(32), privateKey: { x25519: new Uint8Array(32) } },
          hostKey: new Uint8Array(32),
          known: { name: 'Host', deviceName: 'Web' },
          paired: null,
          client: { kind: 'web', version: '1', platform: 'linux' },
          settings: new WebSettings(null),
          address: null,
          storage: null,
          forget: vi.fn(),
          removed: vi.fn(),
          remember: vi.fn(),
        },
        document.createElement('div'),
      ),
    ).rejects.toBe(started)
    vi.advanceTimersByTime(3_000)
    connection.downlink = 1
    connection.dispatchEvent(new Event('change'))
    expect(dial).toHaveBeenCalledOnce()
    expect(dial.mock.calls[0]![0]?.aborted).toBe(false)
    window.dispatchEvent(new Event('online'))
    expect(dial).toHaveBeenCalledTimes(2)
    expect(dial.mock.calls[0]![0]?.aborted).toBe(true)
  } finally {
    runWebTeardown()
    if (previous) Object.defineProperty(navigator, 'connection', previous)
    else Reflect.deleteProperty(navigator, 'connection')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('makes a comment on a file on a page over plain http', async () => {
  const { addFileReview } = await import('@renderer/stores/file-reviews')
  const made = addFileReview('panel', {
    projectPath: '/project',
    path: 'a.ts',
    startLine: 1,
    endLine: 1,
    text: 'a',
    comment: 'b',
  })
  expect(made.id).toMatch(/^[0-9a-f-]{36}$/)
})

it('says the clipboard is blocked on a page over plain http', async () => {
  const { ClipboardBlocked, readClipboardText, writeClipboardItem } =
    await import('@renderer/lib/clipboard-access')
  await expect(readClipboardText()).rejects.toBeInstanceOf(ClipboardBlocked)
  await expect(writeClipboardItem({})).rejects.toBeInstanceOf(ClipboardBlocked)
})

it('copies on a page over plain http, and knows when the browser refuses', async () => {
  const { copyOrTell } = await import('@renderer/lib/clipboard')
  let taken = ''
  let allowed = true
  document.execCommand = () => {
    if (allowed) taken = (document.activeElement as HTMLTextAreaElement).value
    return allowed
  }
  let done = 0
  expect(await copyOrTell('a link', () => done++)).toBe(true)
  expect(taken).toBe('a link')
  expect(done).toBe(1)
  allowed = false
  expect(await copyOrTell('a link', () => done++)).toBe(false)
  expect(done).toBe(1)
})
