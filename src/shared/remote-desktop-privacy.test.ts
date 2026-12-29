import { describe, expect, it } from 'vitest'
import {
  knownRemoteDesktopCapabilities,
  parseRemoteDesktopViewerControl,
  remoteDesktopNoticeAfter,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopNoticeCode,
} from './remote-desktop'

import {
  privacyAfter,
  privacyButton,
  pressPrivacy,
  type RemoteDesktopPrivacy,
  type RemoteDesktopPrivacyChanged,
} from './remote-desktop-privacy'

describe('privacy over rd/control', () => {
  it.each([true, false])('accepts session.setPrivacy with on = %s', (on) => {
    const request = { type: 'session.setPrivacy', on }
    expect(parseRemoteDesktopViewerControl({ ...request, extra: 1 })).toEqual(request)
  })

  it('rejects missing or non-boolean targets and unknown message types', () => {
    for (const on of [undefined, null, 0, 1, 'false', [], {}]) {
      expect(parseRemoteDesktopViewerControl({ type: 'session.setPrivacy', on })).toBeNull()
    }
    expect(parseRemoteDesktopViewerControl({ type: ['session.setPrivacy'], on: true })).toBeNull()
  })

  it('does not trust the capture program to advertise privacy support', () => {
    expect(knownRemoteDesktopCapabilities(['privacy.screen', 'input.clicks'])).toEqual([
      'input.clicks',
    ])
  })

  it.each(['privacy_uncovered', 'privacy_covered'] as const)(
    'ignores the legacy notice %s',
    (code) => {
      const next = { type: 'notice', code, message: '' } satisfies RemoteDesktopHostToViewerControl
      const shown = { code: 'uipi_blocked' as const, message: 'blocked' }
      const incoming = next as unknown as { code: RemoteDesktopNoticeCode; message: string }
      expect(remoteDesktopNoticeAfter(null, incoming)).toBeNull()
      expect(remoteDesktopNoticeAfter(shown, incoming)).toBe(shown)
    },
  )
})

describe('viewer privacy screen', () => {
  const ready = { type: 'session.ready', capabilities: ['privacy.screen'] } as const
  const off: RemoteDesktopPrivacy = { state: 'off', removable: false, pending: null }
  const on: RemoteDesktopPrivacy = { state: 'on', removable: true, pending: null }
  const failed: RemoteDesktopPrivacy = { ...off, state: 'failed' }
  const covered: RemoteDesktopPrivacyChanged = {
    type: 'privacy.changed',
    state: 'on',
    removable: true,
  }

  it('starts uncovered only when the host advertises the capability', () => {
    expect(privacyAfter(null, ready)).toEqual(off)
    expect(pressPrivacy(null, true, false)).toBeNull()
  })

  it('offers control only on desktop but warns both viewers about a failed cover', () => {
    const initial = privacyAfter(null, ready)!
    expect(pressPrivacy(initial, true, true)).toBeNull()
    expect(privacyButton(initial, true, true).visible).toBe(false)
    expect(privacyButton(initial, true, false).visible).toBe(true)
    expect(pressPrivacy(initial, true, false)?.message).toEqual({
      type: 'session.setPrivacy',
      on: true,
    })

    const uncovered = privacyAfter(initial, { ...covered, state: 'failed' })!
    expect(privacyButton(uncovered, true, false).warning).toBe(true)
    expect(privacyButton(uncovered, true, true).warning).toBe(true)
    expect(pressPrivacy(uncovered, true, true)).toBeNull()
  })

  it('keeps the last report but cancels the wait on a new ready', () => {
    expect(privacyAfter({ ...on, pending: false }, ready)).toEqual(on)
    expect(privacyAfter(failed, ready)).toEqual(failed)
  })

  it('drops the button on a ready without an explicit capability list entry', () => {
    for (const capabilities of [undefined, null, 'privacy.screen', [], [true], ['screen.cover']]) {
      expect(privacyAfter(on, { type: 'session.ready', capabilities })).toBeNull()
    }
  })

  it('ignores reports without negotiation', () => {
    expect(privacyAfter(null, covered)).toBeNull()
  })

  it('accepts changed state and permission even if a request was refused', () => {
    expect(privacyAfter({ ...on, pending: false }, { ...covered, removable: false })).toEqual({
      ...on,
      removable: false,
    })
    expect(privacyAfter(on, { ...covered, state: 'failed', removable: false })).toEqual(failed)
    expect(privacyAfter(on, { ...covered, state: 'off', removable: false })).toEqual(off)
  })

  it('treats unknown states as off and only boolean true as permission', () => {
    expect(privacyAfter(on, { type: 'privacy.changed' })).toEqual(off)
    for (const value of [null, 1, 'true', ['on'], {}, 'future']) {
      expect(privacyAfter(on, { ...covered, state: value })).toEqual({ ...off, removable: true })
      expect(privacyAfter(on, { ...covered, removable: value })).toEqual({
        ...on,
        removable: false,
      })
    }
  })

  it('requests cover or retry without hiding the warning while waiting', () => {
    for (const privacy of [off, failed]) {
      const result = pressPrivacy(privacy, true, false)
      expect(result).toEqual({
        privacy: { ...privacy, pending: true },
        message: { type: 'session.setPrivacy', on: true },
      })
      expect(privacyButton(result!.privacy, true, false)).toEqual({
        visible: true,
        pressed: true,
        disabled: true,
        warning: privacy === failed,
      })
    }
  })

  it('requests removal only with permission', () => {
    const result = pressPrivacy(on, true, false)
    expect(result).toEqual({
      privacy: { ...on, pending: false },
      message: { type: 'session.setPrivacy', on: false },
    })
    expect(privacyButton(result!.privacy, true, false)).toMatchObject({
      pressed: false,
      disabled: true,
    })
  })

  it('stays pressed when another device must remove the cover', () => {
    const locked = { ...on, removable: false }
    expect(pressPrivacy(locked, true, false)).toBeNull()
    expect(privacyButton(locked, true, false)).toMatchObject({ pressed: true, disabled: true })
  })

  it('ignores another press while waiting in either direction', () => {
    expect(pressPrivacy({ ...off, pending: true }, true, false)).toBeNull()
    expect(pressPrivacy({ ...on, pending: false }, true, false)).toBeNull()
  })

  it('restores the last report on timeout and accepts a late reply', () => {
    const restored = privacyAfter({ ...failed, pending: true }, { type: 'timeout' })
    expect(restored).toEqual(failed)
    expect(privacyButton(restored!, true, false)).toEqual({
      visible: true,
      pressed: false,
      disabled: false,
      warning: true,
    })
    expect(privacyAfter(restored, covered)).toEqual(on)
  })

  it('keeps the report but disables requests and warnings while reconnecting', () => {
    expect(privacyAfter({ ...on, pending: false }, { type: 'reconnecting' })).toEqual(on)
    expect(privacyButton(on, false, false)).toMatchObject({ pressed: true, disabled: true })
    expect(privacyButton(failed, false, false).warning).toBe(false)
    expect(pressPrivacy(off, false, false)).toBeNull()
  })

  it('forgets the report and the pending request when the session ends', () => {
    expect(privacyAfter({ ...on, pending: false }, { type: 'ended' })).toBeNull()
  })
})
