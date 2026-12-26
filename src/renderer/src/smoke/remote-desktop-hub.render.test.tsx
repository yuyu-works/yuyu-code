import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { HostSessionChange } from '@shared/host-sessions'
import type { HostConnection } from '@shared/remote/hosts'
import type { RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useRemoteDesktopAvailability } from '@renderer/features/remote-desktop/remote-desktop-availability'
import { clearRemoteDesktopHostStatusCache } from '@renderer/features/remote-desktop/remote-desktop-client'
import { RemoteDesktopHub } from '@renderer/features/remote-desktop/remote-desktop-hub'
import { useHostsStore } from '@renderer/stores/hosts'
import { seedStores, settle } from './fixtures'

const { kettu } = window
const listeners = new Set<(hostId: string, change: HostSessionChange) => void>()
let enabled: boolean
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
  connect({ state: 'online', peer: true })
  enabled = false
  reads = 0
  hold = undefined
  const hosts = {
    async request(hostId: string, method: string) {
      if (hostId !== 'studio' || method !== 'remoteDesktop.status') throw new Error(method)
      reads++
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
  const row = screen.getByText('Studio').closest('.k-rd-hub__row')!
  return !row.querySelector('button')!.disabled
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
