import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostSessionChange } from '@shared/host-sessions'
import type { HostConnection } from '@shared/remote/hosts'
import type { RemoteDesktopHostStatus, RemoteDesktopViewerInbound } from '@shared/remote-desktop'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useRemoteDesktopAvailability } from '@renderer/features/remote-desktop/remote-desktop-availability'
import { clearRemoteDesktopHostStatusCache } from '@renderer/features/remote-desktop/remote-desktop-client'
import { RemoteDesktopHub } from '@renderer/features/remote-desktop/remote-desktop-hub'
import { RemoteDesktopPage } from '@renderer/features/remote-desktop/remote-desktop-page'
import * as transitions from '@renderer/features/remote-desktop/screen-transition'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useHostsStore } from '@renderer/stores/hosts'
import {
  attachRemoteDesktopViewer,
  detachRemoteDesktopViewer,
  disconnectRemoteDesktopSession,
  resetRemoteDesktopSessionsForTest,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { createEmptySnapshot } from '@renderer/stores/remote-desktop-snapshot'
import { useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import { useSettingsStore } from '@renderer/stores/settings'
import { initScreenWindows } from '@renderer/stores/screen-windows-init'
import {
  moveScreenOut,
  openScreenInOwnWindow,
  receiveScreenWindows,
  resetScreenWindowsForTest,
} from '@renderer/stores/screen-windows'
import { openRemoteDesktop, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const { kettu } = window
const hasFonts = 'fonts' in document
const measureRelays = vi.fn(async () => {})
const listeners = new Set<(hostId: string, change: HostSessionChange) => void>()
let enabled: boolean
let changes: Partial<RemoteDesktopHostStatus>
let failRead: boolean
let reads: number
let hold: Promise<void> | undefined

function status(): RemoteDesktopHostStatus {
  return {
    supported: true,
    installed: true,
    enabled,
    permissions: { screenRecording: true, accessibility: true },
    permissionsReady: true,
    hardwareEncoder: false,
    displays: [],
    activeController: null,
    viewerCount: 0,
    agentOperator: null,
    ...changes,
  }
}

function connect(connection: HostConnection) {
  const current = useHostsStore.getState().status
  const paired = current?.hosts?.find((host) => host.id === 'studio')
  if (!current || !paired) throw new Error('Missing paired host fixture')
  const host = { ...paired, platform: 'win32' as const, connection }
  useHostsStore.setState({ status: { ...current, hosts: [host] } })
}

function enable() {
  enabled = true
  for (const notify of listeners) {
    notify('studio', { kind: 'event', event: { type: 'remoteDesktop.status', status: status() } })
  }
}

beforeEach(() => {
  seedStores()
  useViewStore.setState({ main: { kind: 'remote-desktop-hub' } })
  connect({ state: 'online', peer: true })
  enabled = false
  changes = {}
  failRead = false
  reads = 0
  hold = undefined
  const hosts = {
    measureRelays,
    async request(hostId: string, method: string) {
      if (hostId !== 'studio' || method !== 'remoteDesktop.status') throw new Error(method)
      reads++
      if (failRead) throw new Error('Timeout')
      const snapshot = status()
      await hold
      return snapshot
    },
    onSession(listener: Parameters<typeof kettu.hosts.onSession>[0]) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(kettu, { hosts: { value: hosts } }),
  })
})

afterEach(() => {
  cleanup()
  resetRemoteDesktopSessionsForTest()
  if (!hasFonts) Reflect.deleteProperty(document, 'fonts')
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearRemoteDesktopHostStatusCache()
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
  expect(listeners.size).toBe(0)
})

function Page({ open }: { open: boolean }) {
  useRemoteDesktopAvailability()
  return open ? (
    <TooltipProvider>
      <RemoteDesktopHub />
    </TooltipProvider>
  ) : null
}

function canConnect() {
  const row = screen.getByText('Studio').closest('article, .k-rd-out__row')!
  const screenButton = row.querySelector<HTMLButtonElement>('button[data-rd-screen]')
  if (!screenButton) {
    expect(row.classList.contains('k-rd-out__row')).toBe(true)
    expect(row.querySelector('button')).toBeNull()
    return false
  }
  expect(screenButton.getAttribute('aria-label')).toBe('Connect to Studio')
  return !screenButton.disabled
}

it('reads the current status on open after a change missed by the sidebar', async () => {
  const page = render(<Page open={false} />)
  await settle()
  expect(reads).toBe(1)
  expect(listeners.size).toBe(0)
  enable()
  page.rerender(<Page open />)
  await settle()
  expect(canConnect()).toBe(true)
  expect(reads).toBe(2)
})

it('receives changes while open without another read', async () => {
  render(<Page open />)
  await settle()
  expect(canConnect()).toBe(false)
  expect(reads).toBe(1)
  act(enable)
  await settle()
  expect(canConnect()).toBe(true)
  expect(reads).toBe(1)
})

it('reads again and listens for changes after reconnecting', async () => {
  render(<Page open />)
  await settle()
  expect(canConnect()).toBe(false)
  act(() => connect({ state: 'offline' }))
  expect(listeners.size).toBe(0)
  enable()
  act(() => connect({ state: 'connecting' }))
  expect(reads).toBe(1)
  act(() => connect({ state: 'online', peer: true }))
  await settle()
  expect(canConnect()).toBe(true)
  expect(reads).toBe(2)
  expect(listeners.size).toBe(1)
})

function delayReads() {
  let release!: () => void
  hold = new Promise<void>((resolve) => {
    release = resolve
  })
  return release
}

it('does not let a slow sidebar read hide a change made before opening', async () => {
  const release = delayReads()
  const page = render(<Page open={false} />)
  expect(reads).toBe(1)
  enable()
  hold = undefined
  page.rerender(<Page open />)
  await settle()
  release()
  await settle()
  expect(canConnect()).toBe(true)
})

it('keeps a live event that arrives before the opening read returns', async () => {
  const release = delayReads()
  render(<Page open />)
  act(enable)
  expect(canConnect()).toBe(true)
  release()
  await settle()
  expect(canConnect()).toBe(true)
  expect(reads).toBe(1)
})

it.each([
  [{ state: 'offline' }, /offline|last online/i],
  [{ state: 'connecting' }, /connecting/i],
  [{ state: 'stopped', reason: 'update_client' }, /update .* here/i],
  [{ state: 'stopped', reason: 'update_host' }, /update .* on it/i],
] as const)(
  'keeps %j focusable without offering a connection or probing it',
  async (connection, reason) => {
    connect(connection)
    render(<Page open />)
    await settle()
    const row = screen.getByRole('group', { name: 'Studio' })
    expect(row.textContent).toMatch(reason)
    row.focus()
    expect(document.activeElement).toBe(row)
    expect(row.querySelector('button')).toBeNull()
    expect(reads).toBe(0)
  },
)

it.each([
  [{ installed: false }, 'Update Yuyu Code on this computer first'],
  [{ enabled: false }, 'Turn on Remote Desktop on that computer first'],
  [
    { permissionsReady: false },
    'Allow screen recording and control in System Settings on this computer first',
  ],
] as const)('explains %j and blocks the screen and window actions', async (patch, reason) => {
  enabled = true
  changes = patch
  render(<Page open />)
  await settle()
  expect(canConnect()).toBe(false)
  expect(screen.getByText(reason)).toBeTruthy()
})

it('offers pairing after omitting a confirmed unsupported computer', async () => {
  changes = { supported: false }
  render(<Page open />)
  await settle()
  expect(screen.queryByText('Studio')).toBeNull()
  expect(screen.getByText('1 computer without Remote Desktop hidden')).toBeTruthy()
  expect(screen.getByText(/Install Yuyu Code on another/)).toBeTruthy()
  const add = within(document.querySelector<HTMLElement>('.k-rd-none')!).getByRole('button', {
    name: 'Add computer',
  })
  fireEvent.click(add)
  await settle()
  expect(getProtectedOverlayRoots().some((root) => root.querySelector('[role="dialog"]'))).toBe(
    true,
  )
})

it('retries a missing status without connecting on a failed read', async () => {
  failRead = true
  render(<Page open />)
  await settle()
  const row = screen.getByRole('group', { name: 'Studio' })
  expect(row.textContent).toContain('Couldn’t read Remote Desktop status')
  failRead = false
  enabled = true
  fireEvent.click(within(row).getByRole('button', { name: 'Retry' }))
  await settle()
  expect(reads).toBe(2)
  expect(canConnect()).toBe(true)
  expect(useRemoteDesktopSessionsStore.getState().byKey.studio).toBeUndefined()
})

function transport() {
  const send = vi.fn()
  const answerConsent = vi.fn()
  const close = vi.fn()
  let receive: (message: RemoteDesktopViewerInbound) => void
  const open = vi.fn(() => ({
    send,
    close,
    answerConsent,
    onMessage(listener: typeof receive) {
      receive = listener
      return () => {}
    },
  }))
  resetRemoteDesktopSessionsForTest({ openBinaryViewer: open, supportsWebCodecs: () => false })
  return {
    open,
    send,
    close,
    answerConsent,
    emit: (message: RemoteDesktopViewerInbound) => act(() => receive(message)),
  }
}

function Main({ mountViewer }: { mountViewer: boolean }) {
  const main = useViewStore((state) => state.main)
  return (
    <TooltipProvider>
      {main.kind === 'remote-desktop-hub' ? (
        <RemoteDesktopHub />
      ) : main.kind === 'remote-desktop' && mountViewer ? (
        <RemoteDesktopPage hostId={main.hostId} hostName={main.hostName} />
      ) : null}
    </TooltipProvider>
  )
}

async function startCard(mountViewer = true, action = 'Connect') {
  enabled = true
  const lane = transport()
  if (!hasFonts)
    Object.defineProperty(document, 'fonts', { configurable: true, value: { status: 'loaded' } })
  render(<Main mountViewer={mountViewer} />)
  await settle()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.click(screen.getByRole('button', { name: action }))
  return lane
}

const live = { type: 'phase', phase: 'live', routeKind: 'lan-direct', viewerId: 'rd_1' } as const

it.each(['removed', 'rejected'] as const)(
  'keeps a paused screen through retries and forgets its frame when pairing is %s',
  (loss) => {
    const lane = transport()
    const { status, kept } = useHostsStore.getState()
    if (!status) throw new Error('Missing paired host fixture')
    const windows = useScreenWindowsStore.getState().windows
    const own = { hostId: 'window', hostName: 'Window', taken: true }
    const frame = 'data:image/jpeg;base64,FRAME'
    attachRemoteDesktopViewer('studio', 'Studio', { drawFrame: () => {}, resizeCanvas: () => {} })
    lane.emit(live)
    detachRemoteDesktopViewer('studio', frame)
    const session = () => useRemoteDesktopSessionsStore.getState().byKey.studio
    useScreenWindowsStore.setState({ windows: [own] })
    try {
      useHostsStore.setState({ status: null, kept: [] })
      render(<Page open={false} />)
      expect(session()).toMatchObject({ phase: 'paused', lastFrameDataUrl: frame })
      act(() => useHostsStore.setState({ status }))
      act(() => connect({ state: 'offline' }))
      expect(session()?.lastFrameDataUrl).toBe(frame)
      act(() => connect({ state: 'connecting' }))
      expect(session()).toMatchObject({ phase: 'paused', lastFrameDataUrl: frame })
      expect(lane.close).not.toHaveBeenCalled()
      if (loss === 'removed') {
        act(() => useHostsStore.setState({ status: { ...status, hosts: [] } }))
      } else {
        act(() => connect({ state: 'stopped', reason: 'removed' }))
      }
      expect(session()).toBeUndefined()
      expect(lane.close).toHaveBeenCalledOnce()
      expect(useScreenWindowsStore.getState().windows).toEqual([own])
    } finally {
      act(() => {
        useScreenWindowsStore.setState({ windows })
        useHostsStore.setState({ status, kept })
      })
    }
  },
)

it('hands a live card to the viewer without pausing the picture', async () => {
  const lane = await startCard()
  lane.emit(live)
  expect(document.querySelector('canvas')).toBeTruthy()
  act(() => {
    vi.advanceTimersByTime(2000)
  })
  expect(lane.send).not.toHaveBeenCalledWith({ type: 'video.pause', paused: true })
  expect(useRemoteDesktopSessionsStore.getState().byKey.studio).toMatchObject({
    phase: 'live',
    attached: true,
  })
})

it.each(['reconnecting', 'reconnecting-p2p'] as const)(
  'keeps the replacement connection when entering the viewer during %s',
  async (phase) => {
    const lane = await startCard()
    // Lose the line before the first screen transition has switched pages.
    vi.spyOn(transitions, 'transitionRemoteDesktopScreen').mockImplementationOnce(() => {})
    lane.emit(live)
    lane.emit({ type: 'closed', transportDropped: true, routeKind: 'lan-direct' })
    act(() => {
      vi.advanceTimersByTime(0)
    })
    expect(lane.open).toHaveBeenLastCalledWith(
      'studio',
      expect.objectContaining({ replaces: 'rd_1' }),
    )
    if (phase === 'reconnecting-p2p') {
      // The transport currently publishes both kinds of retry as 'reconnecting'.
      act(() => {
        const { studio } = useRemoteDesktopSessionsStore.getState().byKey
        useRemoteDesktopSessionsStore.setState({ byKey: { studio: { ...studio!, phase } } })
      })
    }
    lane.close.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Return' }))
    expect(document.querySelector('canvas')).toBeTruthy()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(lane.close).not.toHaveBeenCalled()
    expect(lane.open).toHaveBeenCalledTimes(2)
    expect(lane.open).toHaveBeenLastCalledWith(
      'studio',
      expect.objectContaining({ replaces: 'rd_1' }),
    )
  },
)

it('cancels an unanswered card immediately when switching to chat', async () => {
  const lane = await startCard()
  lane.emit({ type: 'rd-consent', nodeName: 'North' })
  act(() => useViewStore.setState({ main: { kind: 'session', sessionId: 'chat' } }))
  expect(lane.close).toHaveBeenCalledOnce()
  expect(lane.answerConsent).not.toHaveBeenCalled()
})

it('allows a pending window to take over but never leaves an unattended prompt', async () => {
  const lane = await startCard(true, 'Open in its own window')
  act(() => useViewStore.setState({ main: { kind: 'session', sessionId: 'chat' } }))
  expect(lane.close).not.toHaveBeenCalled()
  lane.emit({ type: 'rd-consent', nodeName: 'North' })
  expect(lane.close).toHaveBeenCalledOnce()
  expect(lane.answerConsent).not.toHaveBeenCalled()
})

it('releases the card after two seconds if the viewer never mounts', async () => {
  const lane = await startCard(false)
  lane.emit(live)
  act(() => {
    vi.advanceTimersByTime(1999)
  })
  expect(useRemoteDesktopSessionsStore.getState().byKey.studio?.attached).toBe(true)
  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(useRemoteDesktopSessionsStore.getState().byKey.studio).toMatchObject({
    phase: 'paused',
    attached: false,
  })
  expect(lane.send).toHaveBeenCalledWith({ type: 'video.pause', paused: true })
})

it.each([
  ['Connect to Studio', 'Use sponsored nodes', true],
  ['Open in its own window', 'Cancel', false],
] as const)('waits for relay consent from %s and answers once', async (start, decision, allow) => {
  enabled = true
  const lane = transport()
  const page = render(<Page open />)
  await settle()
  const button = screen.getByRole('button', { name: start })
  button.focus()
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  expect(lane.open).toHaveBeenCalledOnce()
  lane.emit({ type: 'rd-consent', nodeName: 'North' })
  await settle()
  const dialog = screen.getByRole('alertdialog')
  expect(dialog.textContent).toContain('North')
  expect(dialog.textContent).toContain('cannot see the screen')
  expect(lane.answerConsent).not.toHaveBeenCalled()
  expect(lane.close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(within(dialog).getByRole('button', { name: decision }))
  await settle()
  expect(lane.answerConsent.mock.calls).toEqual([[allow]])
  expect(screen.queryByRole('alertdialog')).toBeNull()
  if (allow) {
    lane.emit({ type: 'phase', phase: 'live', routeKind: 'rd-relay', nodeName: 'North' })
    expect(useViewStore.getState().main).toMatchObject({ kind: 'remote-desktop', hostId: 'studio' })
    expect(screen.getByRole('article').textContent).toContain('Video via North')
    const recent = screen.getByText('Recent activity')
    expect(recent.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    fireEvent.click(recent)
    expect(recent.closest('details')?.open).toBe(true)
    expect(recent.parentElement?.textContent).toContain('Video via North')
    expect(lane.open).toHaveBeenCalledOnce()
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(lane.close).toHaveBeenCalledOnce()
  }
  page.unmount()
})

it('drops an unanswered prompt and stops a card connection on leaving', async () => {
  enabled = true
  const lane = transport()
  const page = render(<Page open />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  lane.emit({ type: 'rd-consent', nodeName: 'North' })
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  page.unmount()
  expect(lane.answerConsent).not.toHaveBeenCalled()
  expect(lane.close).toHaveBeenCalledOnce()
})

it.each([undefined, 'timeout'] as const)(
  'explains a restricted relay with P2P reason %s',
  async (p2pReason) => {
    const lane = await startCard()
    lane.emit({ type: 'error', error: { code: 'restricted', message: 'raw', p2pReason } })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(
      p2pReason
        ? 'Direct P2P connection timed out'
        : 'The free official relay does not carry Remote Desktop video',
    )
    expect(alert.textContent).not.toContain('Could not establish a direct P2P connection')
    expect(alert.textContent).toContain('LAN or over a VPN')
    expect(alert.textContent).toContain('IPv6')
    expect(alert.textContent).toContain('Enable a self-hosted relay')
    fireEvent.click(within(alert).getByRole('button', { name: 'Relay' }))
    expect(useViewStore.getState().settings).toMatchObject({
      section: 'remote',
      row: 'relay',
      open: true,
    })
  },
)

it('keeps the connection failure visible while status is unavailable', async () => {
  failRead = true
  useRemoteDesktopSessionsStore.setState({
    byKey: {
      studio: {
        ...createEmptySnapshot('studio', 'studio', 'Studio', 'jpeg'),
        phase: 'error',
        viewerError: { code: 'timeout', message: 'raw' },
      },
    },
  })
  render(<Page open />)
  await settle()
  const row = screen.getByRole('group', { name: 'Studio' })
  expect(within(row).getByRole('alert').textContent).toContain('Connection timed out.')
  expect(within(row).getByRole('button', { name: 'Retry' })).toBeTruthy()
})

it('shows relay failure guidance and retries from the card', async () => {
  enabled = true
  const lane = transport()
  render(<Page open />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  lane.emit({
    type: 'error',
    error: {
      code: 'restricted',
      message: 'raw',
      relayReason: 'busy',
      nodeName: 'North',
      directReason: 'unavailable',
      p2pReason: 'timeout',
    },
  })
  const message = screen.getByRole('alert').textContent
  expect(message).toContain('North has reached its video bandwidth limit. Try again later.')
  expect(message).toContain('Skipped the direct connection because no address was available.')
  expect(message).toMatch(/P2P.*timed out/i)
  fireEvent.click(screen.getByRole('button', { name: 'Retry connecting to Studio' }))
  expect(lane.open).toHaveBeenCalledTimes(2)
})

it('shows measured desktop nodes and opens relay settings instead of suggesting direct only', async () => {
  enabled = true
  const url = 'wss://north.test'
  connect({ state: 'online', relay: url })
  const settings = structuredClone(useSettingsStore.getState().settings)
  settings.cloud.enabled = true
  settings.remote.communityRelay = true
  settings.remote.officialNodesOnly = false
  useSettingsStore.setState({ settings })
  const current = useHostsStore.getState().status!
  useHostsStore.setState({
    status: {
      ...current,
      relayNodes: {
        official: [
          {
            id: 'north',
            url,
            name: 'North',
            group: 'community',
            operator: 'sponsor',
            remoteDesktop: true,
            rtt: 47.6,
            inUse: true,
          },
        ],
        own: [],
        preference: 'auto',
      },
    },
  })
  render(<Page open />)
  await settle()
  expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy()
  const summary = screen.getByText('Remote Desktop relay')
  expect(summary.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  fireEvent.click(summary)
  expect(summary.closest('details')?.open).toBe(true)
  expect(summary.parentElement?.querySelector('[aria-live="polite"]')?.textContent).toContain(
    '48 ms',
  )
  expect(summary.parentElement?.textContent).toContain('North')
  fireEvent.click(within(summary.parentElement!).getByRole('button', { name: 'Test speeds' }))
  await settle()
  expect(measureRelays).toHaveBeenCalledOnce()
  fireEvent.click(
    within(summary.parentElement!).getByRole('button', {
      name: 'Set connection route per computer',
    }),
  )
  expect(useViewStore.getState().settings).toMatchObject({
    open: true,
    section: 'remote',
    row: 'relay-overrides',
  })
  act(() =>
    useSettingsStore.setState({
      settings: { ...settings, remote: { ...settings.remote, officialNodesOnly: true } },
    }),
  )
  expect(screen.queryByText('Remote Desktop relay')).toBeNull()
  expect(screen.getByRole('button', { name: 'Try direct' })).toBeTruthy()
})

it('keeps the last picture, read-only mode and latency on a paused card without dots', async () => {
  enabled = true
  const snapshot = createEmptySnapshot('studio', 'studio', 'Studio', 'jpeg')
  const image = 'data:image/jpeg;base64,AA=='
  useRemoteDesktopSessionsStore.setState({
    byKey: {
      studio: {
        ...snapshot,
        phase: 'paused',
        mode: 'view',
        lastFrameDataUrl: image,
        routeKind: 'p2p',
        rttMs: 17,
        pauseExpiresAt: Date.now() + 60000,
      },
    },
  })
  const { container } = render(<Page open />)
  await settle()
  const card = screen.getByRole('article', { name: 'Studio' })
  expect(
    within(card)
      .getByRole('button', { name: 'Resume Studio' })
      .querySelector('img')
      ?.getAttribute('src'),
  ).toBe(image)
  expect(card.textContent).toMatch(/P2P Direct.*17 ms.*Read-only/)
  expect(card.textContent).toMatch(/Paused, disconnecting in/)
  expect(within(card).getByRole('button', { name: 'Disconnect' })).toBeTruthy()
  expect(container.querySelector('.k-rd-dot, .k-rd-dots')).toBeNull()
})

it('switches instantly under reduced motion and cleans up the screen name otherwise', async () => {
  enabled = true
  render(<Page open />)
  await settle()
  const button = screen.getByRole('button', { name: 'Connect to Studio' })
  const start = vi.fn((run: () => void) => {
    run()
    return { finished: Promise.resolve() }
  })
  const change = vi.fn()
  const fullscreen = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
  const descriptor = Object.getOwnPropertyDescriptor(document, 'startViewTransition')
  Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start })
  try {
    document.documentElement.dataset.reduceMotion = 'always'
    transitions.transitionRemoteDesktopScreen('studio', change)
    expect(change).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
    delete document.documentElement.dataset.reduceMotion
    transitions.transitionRemoteDesktopScreen('studio', change)
    expect(start).toHaveBeenCalledOnce()
    expect(button.style.viewTransitionName).toBe('rd-screen')
    await settle()
    expect(button.style.viewTransitionName).toBe('')
    expect(change).toHaveBeenCalledTimes(2)
  } finally {
    delete document.documentElement.dataset.reduceMotion
    if (fullscreen) Object.defineProperty(document, 'fullscreenElement', fullscreen)
    else Reflect.deleteProperty(document, 'fullscreenElement')
    if (descriptor) Object.defineProperty(document, 'startViewTransition', descriptor)
    else Reflect.deleteProperty(document, 'startViewTransition')
  }
})

it('keeps the themed narrow layout, keyboard focus and motion overrides in the lazy hub stylesheet', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const hubStyles = read('../features/remote-desktop/remote-desktop-hub.css')
  expect(hubStyles).toContain("[data-theme='dark'] .k-rd-hub")
  expect(hubStyles).toContain('prefers-color-scheme: dark')
  expect(hubStyles).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  expect(hubStyles).not.toContain('.k-rd-dot')
  expect(hubStyles).toMatch(/@container rd [^{]+\{[^@]*grid-template-columns: minmax\(0, 1fr\)/)
  expect(hubStyles).toMatch(/@container rd [^{]+\{[^@]*\.k-rd-acts[^@]*flex-wrap: wrap/)
  expect(hubStyles).toContain(':focus-visible')
  expect(hubStyles).toMatch(/\.k-rd-details summary \{[^}]*list-style: none/)
  expect(hubStyles).toMatch(/\.k-rd-details\[open\] summary > svg [^}]*rotate\(90deg\)/)
  expect(hubStyles).toMatch(/\.k-rd-details \.k-rd-btn[^}]*max-width: 100%[^}]*white-space: normal/)
  expect(hubStyles).toMatch(/prefers-reduced-motion: reduce[^@]*\.k-rd-hub \*[^}]*transition: none/)
  expect(hubStyles).toMatch(/data-reduce-motion=[^@]*\.k-rd-hub \*[^}]*transition: none/)
  expect(hubStyles).toMatch(/prefers-reduced-motion: reduce[^@]*\.k-rd-spin[^}]*animation: none/)
  expect(hubStyles).toMatch(/data-reduce-motion=[^@]*\.k-rd-spin[^}]*animation: none/)
})

it('passes the control route and platform to the viewer while its video takes another lane', async () => {
  const viewer = await import('@renderer/features/remote-desktop/remote-desktop-viewer')
  const show = vi
    .spyOn(viewer, 'RemoteDesktopViewer')
    .mockImplementation(({ barStart }) => <>{barStart}</>)
  const snapshot = createEmptySnapshot('studio', 'studio', 'Studio', 'jpeg')
  useRemoteDesktopSessionsStore.setState({
    byKey: {
      studio: {
        ...snapshot,
        phase: 'live',
        routeKind: 'rd-relay',
        nodeName: 'North',
        ownLane: true,
      },
    },
  })
  render(<RemoteDesktopPage hostId="studio" />)
  expect(show.mock.calls[0]?.[0]).toMatchObject({
    name: 'Studio',
    hostPlatform: 'win32',
    routeKind: 'p2p',
    sessionRoute: 'P2P direct',
    move: { disabled: false, busy: false },
  })
  expect(screen.getByRole('button', { name: /Back .*5 min/ })).toBeTruthy()
})

function pairedScreen() {
  const focus = vi.fn()
  const open = vi.fn()
  const send = vi.fn()
  const onDisconnect = vi.fn()
  Object.defineProperties(window.kettu, {
    screenWindows: {
      value: {
        open,
        focus,
        onDisconnect,
        list: async () => [],
        onChanged: vi.fn(),
        onLastFrame: vi.fn(),
        onOpenFailed: vi.fn(),
        close: vi.fn(),
      },
    },
    displayWindows: { value: { send, subscribe: () => () => {} } },
  })
  const lane = transport()
  attachRemoteDesktopViewer('studio', 'Studio', { drawFrame: () => {}, resizeCanvas: () => {} })
  lane.emit(live)
  return { ...lane, focus, openWindow: open, display: send, onDisconnect }
}

it.each(['live', 'paused', 'reconnecting'])(
  'disconnects a %s main viewer through the startup subscriber',
  async (phase) => {
    const t = pairedScreen()
    initScreenWindows()
    if (phase === 'paused') detachRemoteDesktopViewer('studio')
    if (phase === 'reconnecting') t.emit({ type: 'closed', transportDropped: true })
    const current = () => useRemoteDesktopSessionsStore.getState().byKey.studio!
    expect(current().phase).toBe(phase)
    expect(t.onDisconnect).toHaveBeenCalledOnce()
    t.onDisconnect.mock.calls[0]![0]('studio')
    await vi.dynamicImportSettled()
    expect(current()).toMatchObject({ phase: 'closed', closedReason: 'user_disconnected' })
  },
)

it('disconnects every display from the paused hub card', async () => {
  const t = pairedScreen()
  detachRemoteDesktopViewer('studio')
  render(<Page open />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  expect(t.display).toHaveBeenCalledWith({ type: 'disconnect', hostId: 'studio' })
  expect(t.close).toHaveBeenCalledOnce()
})

it('retires main ownership only after the last route ends', () => {
  const t = pairedScreen()
  const ended = { type: 'ended', hostId: 'studio' }
  t.emit({ ...live, viewerId: 'another', routeKind: 'p2p' })
  t.emit({ type: 'closed', transportDropped: true })
  expect(useRemoteDesktopSessionsStore.getState().byKey.studio?.phase).toBe('reconnecting')
  expect(t.display).not.toHaveBeenCalledWith(ended)
  disconnectRemoteDesktopSession('studio', 'idle_timeout')
  expect(t.display).toHaveBeenCalledWith(ended)
})

it.each(['hub', 'openRemoteDesktop', 'openScreenInOwnWindow', 'page'])(
  'reuses the promoted window from %s',
  async (entry) => {
    const t = pairedScreen()
    try {
      moveScreenOut('studio')
      const requestId = t.openWindow.mock.calls[0]![0].requestId
      const first = { hostId: 'studio', hostName: 'Studio', requestId, taken: true }
      const second = { ...first, requestId: 'extra' }
      receiveScreenWindows([first, { ...second, additional: true }])
      receiveScreenWindows([{ ...first, additional: true }, second])
      receiveScreenWindows([{ ...first, additional: true }])
      receiveScreenWindows([first])
      if (entry === 'openRemoteDesktop') openRemoteDesktop('studio')
      else if (entry === 'openScreenInOwnWindow') openScreenInOwnWindow('studio', 'Studio')
      else {
        if (entry === 'page')
          useViewStore.setState({
            main: { kind: 'remote-desktop', hostId: 'studio', hostName: 'Studio' },
          })
        render(<Main mountViewer />)
        await settle()
        fireEvent.click(screen.getByRole('button', { name: 'Show window' }))
      }
      expect(t.focus).toHaveBeenCalledExactlyOnceWith('studio')
      expect(t.open).toHaveBeenCalledOnce()
      expect(t.openWindow).toHaveBeenCalledOnce()
    } finally {
      cleanup()
      resetScreenWindowsForTest()
    }
  },
)
