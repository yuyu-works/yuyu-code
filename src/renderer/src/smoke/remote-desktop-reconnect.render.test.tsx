import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RemoteDesktopHub } from '@renderer/features/remote-desktop/remote-desktop-hub'
import * as sessions from '@renderer/stores/remote-desktop-sessions'
import { createEmptySnapshot } from '@renderer/stores/remote-desktop-snapshot'
import { cancelOpenScreenInOwnWindow } from '@renderer/stores/screen-windows'
import { seedStores, settle } from './fixtures'

const store = sessions.useRemoteDesktopSessionsStore
const initial = store.getState()
const key = sessions.remoteDesktopSessionKey('studio')

beforeEach(() => {
  seedStores()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  store.setState(initial, true)
})

it.each(['reconnecting', 'reconnecting-p2p'] as const)(
  'labels and cancels a %s desktop on the dedicated relay',
  async (phase) => {
    const snapshot = createEmptySnapshot(key, 'studio', 'Studio', 'jpeg')
    store.setState({ byKey: { [key]: { ...snapshot, phase, routeKind: 'rd-relay' } } })
    const disconnect = vi
      .spyOn(sessions, 'disconnectRemoteDesktopSession')
      .mockReturnValue(undefined)
    render(
      <TooltipProvider>
        <RemoteDesktopHub />
      </TooltipProvider>,
    )
    await settle()
    expect(screen.getByText('Reconnecting…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Return' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(screen.getByText('Remote Desktop relay')).toBeTruthy()
    expect(sessions.remoteDesktopRouteCopyKey('rd-relay', false)).toBe('viewer.route.rd-relay')
    cancelOpenScreenInOwnWindow('studio')
    expect(disconnect).toHaveBeenCalledWith('studio', 'user')
  },
)
