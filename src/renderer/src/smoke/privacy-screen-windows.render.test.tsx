import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { useRemoteDesktopRows } from '@renderer/features/remote-desktop/settings-rows'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings } from '@renderer/stores/view'

vi.hoisted(() => Object.assign(window.kettu, { platform: 'win32' }))
vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  PRIVACY_SCREEN: true,
}))

afterEach(cleanup)

it('omits privacy on Windows before and after a failed host request', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS)
  Object.assign(settings.remoteDesktop, { enabled: true, privacyScreen: true })
  useSettingsStore.setState({ loaded: true, settings })
  openSettings('remote')
  const request = vi.fn(async () => {
    throw new Error('Host unavailable')
  })
  Object.assign(window.kettu, { remoteDesktop: { request, onEvent: () => () => {} } })

  const { result } = renderHook(() => useRemoteDesktopRows(true).map((row) => row.id))
  expect(result.current).toContain('remote-desktop-lock')
  expect.soft(result.current).not.toContain('remote-desktop-privacy')
  await act(async () => {})
  expect(request).toHaveBeenCalledWith('remoteDesktop.probePermissions', {})
  expect(result.current).not.toContain('remote-desktop-privacy')
  expect(request).not.toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
})
