import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RemoteDesktopViewer } from '@renderer/features/remote-desktop/remote-desktop-viewer'
import * as sessions from '@renderer/stores/remote-desktop-sessions'
import { createEmptySnapshot } from '@renderer/stores/remote-desktop-snapshot'
import { seedStores } from './fixtures'

afterEach(() => {
  cleanup()
  sessions.useRemoteDesktopSessionsStore.setState({ byKey: {} })
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'fonts')
})

it('focuses Cancel before using a sponsored relay in the viewer', async () => {
  seedStores()
  Object.defineProperty(document, 'fonts', { configurable: true, value: { status: 'loaded' } })
  vi.spyOn(sessions, 'attachRemoteDesktopViewer').mockImplementation(() => {})
  vi.spyOn(sessions, 'detachRemoteDesktopViewer').mockImplementation(() => {})
  const key = sessions.remoteDesktopSessionKey('studio')
  const answer = vi.fn()
  const snapshot = createEmptySnapshot(key, 'studio', 'Studio', 'h264')
  snapshot.relayConsent = { nodeName: 'Bluebird', answer }
  sessions.useRemoteDesktopSessionsStore.setState({ byKey: { [key]: snapshot } })
  render(
    <TooltipProvider>
      <RemoteDesktopViewer hostId="studio" name="Studio" routeKind="relay" />
    </TooltipProvider>,
  )
  await waitFor(() => {
    expect(document.activeElement?.getAttribute('data-slot')).toBe('alert-dialog-cancel')
  })
  expect(answer).not.toHaveBeenCalled()
})
