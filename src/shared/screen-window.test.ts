import { describe, expect, it, vi } from 'vitest'
import {
  DisplayFocus,
  parseScreenHandover,
  parseScreenLastFrameDataUrl,
  parseScreenWindowError,
  screenHostId,
} from './screen-window'

const HANDOVER = {
  hostId: 'host-1',
  hostName: 'Studio',
  mode: 'control',
  quality: 'auto',
  routeKind: 'p2p',
}

describe('parseScreenHandover', () => {
  it('retains a selected display, including the primary one', () => {
    for (const displayIndex of [0, 2]) {
      const selection = { ...HANDOVER, displayIndex }
      expect(parseScreenHandover(selection)).toEqual(selection)
    }
    for (const displayIndex of [-1, NaN, 0.5, '2'])
      expect(parseScreenHandover({ ...HANDOVER, displayIndex })).toBeNull()
  })

  it('takes what it knows and nothing else', () => {
    expect(parseScreenHandover({ ...HANDOVER, platform: 'win32' })?.platform).toBe('win32')
    const watching = { ...HANDOVER, replaces: 'current', watchOnly: 'owner' }
    expect(parseScreenHandover(watching)).toEqual(watching)
    const resumed = { ...HANDOVER, choiceAt: 123.5 }
    expect(parseScreenHandover(resumed)).toEqual(resumed)
    expect(parseScreenHandover({ ...HANDOVER, choiceAt: Infinity })).toEqual(HANDOVER)
    expect(parseScreenHandover({ ...HANDOVER, replaces: {}, watchOnly: true })).toEqual(HANDOVER)
    expect(parseScreenHandover({ ...HANDOVER, platform: 'unknown' })).toEqual(HANDOVER)
    expect(parseScreenHandover({ ...HANDOVER, preload: '/tmp/x.js' })).toEqual(HANDOVER)
    expect(parseScreenHandover({ ...HANDOVER, routeKind: 'rd-relay' })?.routeKind).toBe('rd-relay')
    expect(parseScreenHandover({ ...HANDOVER, deferShow: true })).toEqual({
      ...HANDOVER,
      deferShow: true,
    })
    expect(parseScreenHandover({ ...HANDOVER, deferShow: false })).toEqual(HANDOVER)
    expect(parseScreenHandover({ ...HANDOVER, routeKind: 'carrier-pigeon' })?.routeKind).toBeNull()
    expect(parseScreenHandover({ ...HANDOVER, hostName: 'a'.repeat(500) })?.hostName).toHaveLength(
      200,
    )
  })

  it.each([
    null,
    'host-1',
    { ...HANDOVER, hostId: '' },
    { ...HANDOVER, hostId: 'a'.repeat(129) },
    { ...HANDOVER, hostId: 7 },
    { ...HANDOVER, hostName: undefined },
    { ...HANDOVER, mode: 'root' },
    { ...HANDOVER, quality: 'ultra' },
  ])('refuses %j', (value) => {
    expect(parseScreenHandover(value)).toBeNull()
  })
})

describe('parseScreenWindowError', () => {
  it('validates and trims structured viewer errors', () => {
    expect(
      parseScreenWindowError({
        code: 'restricted',
        message: 'ICE failed',
        officialRelayRestricted: true,
        p2pReason: 'symmetric_nat',
      }),
    ).toEqual({
      code: 'restricted',
      message: 'ICE failed',
      officialRelayRestricted: true,
      p2pReason: 'symmetric_nat',
    })
    expect(parseScreenWindowError({ code: '', message: 'x' })).toBeNull()
    expect(parseScreenWindowError({ code: 'err', message: '   ' })).toBeNull()
    expect(parseScreenWindowError(null)).toBeNull()
  })
})

describe('parseScreenLastFrameDataUrl', () => {
  it('accepts bounded JPEG data URLs and rejects other formats', () => {
    const valid = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
    expect(parseScreenLastFrameDataUrl(valid)).toBe(valid)
    expect(parseScreenLastFrameDataUrl('data:image/jpeg;base64,')).toBeNull()
    expect(parseScreenLastFrameDataUrl('data:image/png;base64,iVBOR')).toBeNull()
    expect(parseScreenLastFrameDataUrl('https://example.com/a.jpg')).toBeNull()
    expect(parseScreenLastFrameDataUrl(`data:image/jpeg;base64,${'A'.repeat(350_000)}`)).toBeNull()
    expect(parseScreenLastFrameDataUrl(123)).toBeNull()
  })
})

it('reads a computer id only from a short text', () => {
  expect(screenHostId('host-1')).toBe('host-1')
  for (const value of ['', '  ', 'a'.repeat(129), 1, null, {}]) {
    expect(screenHostId(value)).toBeNull()
  }
})

describe('display focus', () => {
  function pair() {
    const requests: string[] = []
    const focus = new DisplayFocus<string>((win, update) => {
      if (update.action) requests.push(win + ' ' + update.action)
    })
    const report = (win: string, controller: string | null, enabled = true, viewerId = win) =>
      focus.receive(win, {
        type: 'state',
        hostId: 'desktop',
        index: win === 'left' ? 0 : 1,
        control: viewerId === controller,
        viewerId,
        controller,
        enabled,
      })
    const activate = (win: string) => focus.receive(win, { type: 'activate', viewerId: win })
    report('left', 'left')
    report('right', 'left')
    activate('right')
    expect(requests).toEqual(['left release'])
    return { focus, report, activate, requests }
  }

  it.each(['replaced', 'declined', 'other', 'closed', 'expired'] as const)(
    'drops a switch if the destination is %s',
    (kind) => {
      vi.useFakeTimers()
      try {
        const { focus, report, requests } = pair()
        if (kind === 'replaced') report('right', null, true, 'replacement')
        if (kind === 'declined') report('left', null, false)
        if (kind === 'other') report('right', 'third')
        if (kind === 'closed') focus.forget('right')
        if (kind === 'expired') vi.advanceTimersByTime(5000)
        report('left', null)
        report('right', null)
        expect(requests).toEqual(['left release'])
      } finally {
        vi.useRealTimers()
      }
    },
  )
  it('honors the latest click if focus returns before the new grant', () => {
    const { report, activate, requests, focus } = pair()
    report('left', null)
    report('right', null)
    expect(requests).toEqual(['left release', 'right request'])
    activate('left')
    report('right', 'right')
    report('left', 'right')
    expect(requests.at(-1)).toBe('right release')
    report('left', null)
    report('right', null)
    expect(requests.at(-1)).toBe('left request')
    focus.forget('right')
  })
})
