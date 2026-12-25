import { describe, expect, it } from 'vitest'
import { PortRequestError } from '../port-rpc'
import { DEFAULT_SETTINGS } from '../settings'
import { assertRemoteSettingsPatchAllowed } from './host-admin'

function expectForbidden(fn: () => void): void {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(PortRequestError)
  expect((caught as PortRequestError).code).toBe('forbidden')
}

describe('assertRemoteSettingsPatchAllowed', () => {
  it('forbids remote devices from turning remoteDesktop.shareClipboard from false to true, while allowing stricter changes', () => {
    const off = structuredClone(DEFAULT_SETTINGS)
    off.remoteDesktop.shareClipboard = false
    const on = structuredClone(DEFAULT_SETTINGS)
    on.remoteDesktop.shareClipboard = true

    expectForbidden(() =>
      assertRemoteSettingsPatchAllowed(off, { remoteDesktop: { shareClipboard: true } }),
    )
    expect(() =>
      assertRemoteSettingsPatchAllowed(off, { remoteDesktop: { shareClipboard: false } }),
    ).not.toThrow()
    expect(() =>
      assertRemoteSettingsPatchAllowed(on, { remoteDesktop: { shareClipboard: false } }),
    ).not.toThrow()
    expect(() =>
      assertRemoteSettingsPatchAllowed(on, { remoteDesktop: { shareClipboard: true } }),
    ).not.toThrow()
  })

  it('forbids remote devices from turning remoteDesktop.autoLockOnDisconnect from true to false, while allowing stricter changes', () => {
    const on = structuredClone(DEFAULT_SETTINGS)
    on.remoteDesktop.autoLockOnDisconnect = true
    const off = structuredClone(DEFAULT_SETTINGS)
    off.remoteDesktop.autoLockOnDisconnect = false

    expectForbidden(() =>
      assertRemoteSettingsPatchAllowed(on, { remoteDesktop: { autoLockOnDisconnect: false } }),
    )
    expect(() =>
      assertRemoteSettingsPatchAllowed(on, { remoteDesktop: { autoLockOnDisconnect: true } }),
    ).not.toThrow()
    expect(() =>
      assertRemoteSettingsPatchAllowed(off, { remoteDesktop: { autoLockOnDisconnect: true } }),
    ).not.toThrow()
    expect(() =>
      assertRemoteSettingsPatchAllowed(off, { remoteDesktop: { autoLockOnDisconnect: false } }),
    ).not.toThrow()
  })
})
