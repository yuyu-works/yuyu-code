// The web starts that end at a page the user has to act on give the screen up for it.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LaunchOptions } from '@renderer/web/launch'

const { boot, render, account, launchImportsReady } = vi.hoisted(() => ({
  boot: { step: vi.fn(), leave: vi.fn(), interrupt: vi.fn(), hold: vi.fn(), appRendered: vi.fn() },
  render: vi.fn(),
  account: { state: 'signed-out' } as Record<string, unknown>,
  launchImportsReady: vi.fn(),
}))

vi.mock('@renderer/boot/boot', () => ({ boot }))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render, unmount: vi.fn() }) }))
vi.mock('@renderer/stores/settings', () => ({ initSettings: async () => {} }))
vi.mock('@renderer/web/pairing-page', () => ({ PairingPage: () => null }))
vi.mock('@renderer/web/hosted/sign-in-page', () => ({ SignInPage: () => null }))
vi.mock('@renderer/web/hosted/problem-card', () => ({ ProblemCard: () => null }))
vi.mock('@renderer/web/hosted/config', () => ({
  accountUrl: 'https://account.example.com',
  relayUrl: 'https://relay.example.com',
  regionListKeys: [],
}))
vi.mock('@renderer/web/hosted/account', () => ({
  HostedAccount: class {
    accountId = 'a1'
    load = async () => null
    status = () => account
    onOtherTab = () => {}
    onChanged = () => {}
  },
}))
vi.mock('@renderer/web/storage', () => ({
  loadDevice: async () => null,
  saveDevice: async () => {},
  keepStorage: async () => {},
}))
vi.mock('@renderer/web/cache-refresh', () => ({
  installStaleChunkReload: () => {},
  stripRefreshQueryParam: () => {},
  refreshWebCache: async () => {},
}))
vi.mock('@renderer/web/media', () => ({ startMediaWorker: () => {} }))
vi.mock('@renderer/web/media-worker.ts?worker&url', () => ({ default: '' }))
vi.mock('@renderer/web/api', () => ({ webApi: () => ({}) }))
vi.mock('@renderer/web/push', () => ({ WebPush: class {}, clearPlanLimitNotices: () => {} }))
vi.mock('@renderer/app/bootstrap', () => ({
  bootstrap: () => {
    launchImportsReady()
    return new Promise(() => {})
  },
}))
vi.mock('@renderer/app/render', () => ({ renderApp: () => {} }))
vi.mock('@renderer/features/artifacts/frame-link', () => ({ setRuntimeRelay: () => {} }))
vi.mock('@renderer/features/artifacts/virtual-frame-host', () => ({
  setVirtualFrameHost: () => {},
}))
vi.mock('@renderer/web/runtime-relay', () => ({ attachRuntimePort: () => {} }))

const base = {
  settings: {},
  browser: { browser: 'Chrome', platform: 'macOS' },
  client: { kind: 'web', version: '1.0.0', platform: 'macOS' },
  root: {},
}

beforeEach(() => {
  vi.clearAllMocks()
  const location = { href: 'https://app.example.com/', origin: 'https://app.example.com' }
  vi.stubGlobal('location', { ...location, pathname: '/', hash: '', search: '' })
  vi.stubGlobal('navigator', { userAgent: '' })
  vi.stubGlobal('document', {
    documentElement: { lang: 'en' },
    createElement: () => ({}),
    body: { append: () => {} },
    visibilityState: 'visible',
    addEventListener: () => {},
  })
  vi.stubGlobal('window', { kettu: {}, location, addEventListener: () => {} })
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
  vi.stubGlobal('__KETTU_VERSION__', '1.0.0')
})

afterEach(() => vi.unstubAllGlobals())

/** The page is drawn first, so the screen never leaves an empty one behind. */
function expectPageThenLeave(): void {
  expect(render).toHaveBeenCalledOnce()
  expect(boot.leave).toHaveBeenCalledOnce()
  expect(render.mock.invocationCallOrder[0]).toBeLessThan(boot.leave.mock.invocationCallOrder[0]!)
}

it('gives way to the sign-in page', async () => {
  account.state = 'signed-out'
  const { startHosted } = await import('@renderer/web/hosted/start')
  await startHosted(base as never)
  expectPageThenLeave()
})

it('gives way to pairing, signed in with no computer yet', async () => {
  Object.assign(account, { state: 'signed-in', account: { email: '' } })
  const { startHosted } = await import('@renderer/web/hosted/start')
  await startHosted(base as never)
  expectPageThenLeave()
})

it("gives way to pairing on a relay's own page", async () => {
  const { startRelayPage } = await import('@renderer/web/relay/start')
  await startRelayPage(base as never)
  expectPageThenLeave()
})

it.each(['wrong_account', 'host_offline', 'unreachable'] as const)(
  'gives way to the card that says %s',
  async (problem) => {
    const { showProblems } = await import('@renderer/web/hosted/problems')
    showProblems({} as never).report(problem)
    await vi.waitFor(expectPageThenLeave)
  },
)

it('names the computer it dials, and gives way once it cannot be reached', async () => {
  const { launchApp } = await import('@renderer/web/launch')
  const options = {
    dial: async () => {
      throw new Error('offline')
    },
    key: {},
    hostKey: new Uint8Array(32),
    known: { name: 'MacBook Pro', deviceName: 'Chrome' },
    paired: null,
    client: base.client,
    settings: {
      attach: () => {},
      current: () => ({ general: { language: 'en' } }),
      onChanged: () => () => {},
    },
    address: null,
    storage: null,
    // Only the dial matters here: the app itself is not loaded.
    ready: () => {},
  }
  void launchApp(options as unknown as LaunchOptions, {} as HTMLElement)
  expect(boot.step).toHaveBeenCalledWith('connecting', 'MacBook Pro')
  await vi.waitFor(() => expect(boot.interrupt).toHaveBeenCalled())
  // Wait for launchApp's dynamic imports to settle before afterEach unstubs globals.
  await vi.waitFor(() => expect(launchImportsReady).toHaveBeenCalled())
})
