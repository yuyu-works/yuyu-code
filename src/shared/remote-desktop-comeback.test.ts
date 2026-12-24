import { describe, expect, it } from 'vitest'
import {
  REMOTE_DESKTOP_CLOSE_REASONS,
  REMOTE_DESKTOP_ERROR_REASONS,
  type RemoteDesktopRouteKind,
  type RemoteDesktopViewerError,
} from './remote-desktop'
import {
  RemoteDesktopComeback,
  remoteDesktopClosedFor,
  remoteDesktopRefused,
  remoteDesktopReturnsAfter,
} from './remote-desktop-comeback'

const MINUTE = 60_000

/** A picture that ran over each route in turn for so long, and then lost its line. */
function dropped(...runs: [RemoteDesktopRouteKind, number][]): RemoteDesktopComeback {
  const comeback = new RemoteDesktopComeback()
  let now = 5_000
  for (const [route, lasted] of runs) {
    comeback.live(route, `on_${route}`, now)
    now += lasted
  }
  comeback.dropped(now)
  return comeback
}

const waits = (comeback: RemoteDesktopComeback, n: number): number[] =>
  Array.from({ length: n }, () => comeback.nextWait())

describe('a picture whose line broke', () => {
  it('is opened again at once, then less and less often, and never given up', () => {
    const tries = waits(dropped(['p2p', MINUTE]), 1_000)
    expect(tries.slice(0, 7)).toEqual([0, 1_000, 2_000, 4_000, 8_000, 10_000, 10_000])
    expect(Math.max(...tries)).toBe(10_000)
  })

  it('starts over with the waits only after it ran for a while', () => {
    const comeback = dropped(['rd-relay', MINUTE])
    waits(comeback, 3)
    comeback.live('rd-relay', 'rd_2', 100_000)
    comeback.dropped(105_000)
    expect(waits(comeback, 1)).toEqual([4_000])
    comeback.live('rd-relay', 'rd_3', 200_000)
    comeback.dropped(240_000)
    expect(waits(comeback, 2)).toEqual([0, 1_000])
  })

  it.each<[string, [RemoteDesktopRouteKind, number][], object]>([
    ['the route that carried it', [['rd-relay', 5_000]], { lastRoute: 'rd-relay' }],
    [
      'the route it moved to, once that proved good',
      [
        ['rd-relay', 5_000],
        ['p2p', 10 * MINUTE],
      ],
      { lastRoute: 'p2p' },
    ],
    [
      'the relay before, when P2P took over and dropped soon after',
      [
        ['rd-relay', MINUTE],
        ['p2p', 5_000],
      ],
      { lastRoute: 'rd-relay', avoidP2p: true },
    ],
    [
      'P2P that never had a relay before it, however soon it dropped',
      [['p2p', 5_000]],
      { lastRoute: 'p2p' },
    ],
  ])('goes back to %s', (_name, runs, route) => {
    const replaces = `on_${runs.at(-1)![0]}`
    expect(dropped(...runs).params()).toEqual({ bypassP2pBackoff: true, replaces, ...route })
  })

  it('does not ask about a relay again that the user refused', () => {
    const comeback = dropped(['p2p', MINUTE])
    comeback.nodeDeclined = true
    expect(comeback.params()).toMatchObject({ nodeDeclined: true })
  })
})

describe('what does not come back by itself', () => {
  const error = (fields: Partial<RemoteDesktopViewerError>): RemoteDesktopViewerError => ({
    code: 'unavailable',
    message: '',
    ...fields,
  })

  it('is what a person at the other computer ended', () => {
    expect(REMOTE_DESKTOP_CLOSE_REASONS.filter(remoteDesktopReturnsAfter)).toEqual([
      'plugin_stopped',
    ])
  })

  it('is over like any other when a host turns it away because its owner ended it', () => {
    const refused = { code: 'forbidden', message: '', reason: 'rd_owner_disconnected' }
    expect(remoteDesktopRefused(refused)).toEqual({ type: 'closed', reason: 'host_disconnected' })
    const other = { code: 'forbidden', message: '', reason: 'rd_bot_forbidden' }
    expect(remoteDesktopRefused(other)).toEqual({ type: 'error', error: other })
  })

  it('is told by the words a host closes its streams with', () => {
    const closed = (message: string) => remoteDesktopClosedFor({ code: 'unavailable', message })
    expect(REMOTE_DESKTOP_CLOSE_REASONS.map((reason) => closed(`Closed: ${reason}`))).toEqual(
      REMOTE_DESKTOP_CLOSE_REASONS,
    )
    for (const other of ['Data lane closed', 'Closed: soon', 'Closed: disabled later']) {
      expect(closed(other)).toBeNull()
    }
    expect(remoteDesktopClosedFor(undefined)).toBeNull()
  })

  it('is what is not allowed or not there', () => {
    const comeback = dropped(['p2p', MINUTE])
    expect(comeback.possibleAfter(error({ code: 'forbidden' }))).toBe(false)
    expect(comeback.possibleAfter(error({ code: 'not_found' }))).toBe(false)
    const gone = error({ code: 'not_found', errorReason: 'viewer_not_active' })
    expect(comeback.possibleAfter(gone)).toBe(true)
    expect(
      REMOTE_DESKTOP_ERROR_REASONS.filter(
        (errorReason) => !comeback.possibleAfter(error({ errorReason })),
      ),
    ).toEqual([
      'host_unsupported',
      'plugin_not_installed',
      'host_disabled',
      'permissions_missing',
      'control_permission_missing',
      'bot_forbidden',
    ])
    for (const code of ['host_offline', 'timeout', 'unavailable', 'restricted']) {
      expect(comeback.possibleAfter(error({ code }))).toBe(true)
    }
  })

  it.each(['forbidden', 'unsupported', 'host-disabled', 'host-signed-out'] as const)(
    'is a relay that says %s, for a picture that needs one',
    (relayReason) => {
      const refused = error({ code: 'restricted', relayReason })
      expect(dropped(['rd-relay', MINUTE]).possibleAfter(refused)).toBe(false)
      expect(dropped(['p2p', MINUTE]).possibleAfter(refused)).toBe(true)
      for (const later of ['busy', 'account-limit', 'failed'] as const) {
        const full = error({ code: 'restricted', relayReason: later })
        expect(dropped(['rd-relay', MINUTE]).possibleAfter(full)).toBe(true)
      }
    },
  )
})
