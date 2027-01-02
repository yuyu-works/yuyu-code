// A Remote Desktop window against a host that answers as `host-service` does, over ways that open,
// fail and break on the test's clock.

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  REMOTE_DESKTOP_ID,
  type RemoteDesktopBinaryViewerHandle,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { StreamMux, type MuxStream, type StreamMuxTransport } from '@shared/remote/stream-mux'
import { streamFrameBytes } from '@shared/remote/channel'
import { clipboardParts } from '@shared/remote-desktop-clipboard'
import { CLIP_WINDOW, ClipTransfer, clipFrame } from '@shared/remote-desktop-clip'
import { writeClipFrame } from '@shared/remote-desktop-clip-lane'
import type { FileOffer, FileResult, PageFileCall } from '@shared/remote-desktop-files'
import { ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
import type { MuteStatus } from '@shared/remote-desktop-mute'
import { HostViewer } from './rd-viewer-lane'
import { MediaHost } from './rd-media/host'
import { MEDIA_CHANNEL, systemClock, type MediaConnection, type BackReason } from './rd-media/line'
import { path, signals } from './rd-media/testing'
import {
  ROUTES,
  RTT,
  open,
  passed,
  passing,
  reconnect,
  pendingHandover,
  completeHandover,
  sharing,
  moving,
  until,
  takeFromAnotherDevice,
  tryScreenInput,
  type Plan,
} from './rd-viewer-session.test-host'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Two streams open one after the other. */
const OPENING = 2 * RTT

describe('which way a picture takes', () => {
  it('uses the host itself without a punch, and without a relay hearing of it', async () => {
    const t = open({ direct: { at: 100 }, p2p: { at: 0 }, node: { at: 0 } })
    await passed(5_000)
    expect(t.lives()).toEqual([`lan-direct at ${100 + OPENING}`])
    expect(t.ways()).toEqual(['direct'])
  })

  it.each<[string, Plan, RemoteDesktopBinaryViewerOpenParams, string]>([
    [
      'a punch within its time, though a relay is there first',
      { direct: { failsAt: 50 }, p2p: { at: 2_000 }, node: { at: 500 } },
      {},
      `p2p at ${2_050 + OPENING}`,
    ],
    [
      'a relay once the punch had three seconds',
      { direct: { failsAt: 50 }, p2p: null, node: { at: 500 } },
      {},
      `rd-relay at ${3_050 + OPENING}`,
    ],
    [
      'a relay as soon as the punch failed',
      { direct: { failsAt: 50 }, p2p: { failsAt: 900 }, node: { at: 500 } },
      {},
      `rd-relay at ${950 + OPENING}`,
    ],
    [
      "the user's own relay under the same rule",
      { direct: { failsAt: 50 }, p2p: null, relay: { at: 500 } },
      {},
      `own-relay at ${3_050 + OPENING}`,
    ],
    [
      'a punch that is through while the host itself does not answer',
      { direct: null, p2p: { at: 200 } },
      {},
      `p2p at ${1_500 + OPENING}`,
    ],
    [
      'the relay it ran over before, at once',
      { direct: null, p2p: null, node: { at: 500 } },
      { lastRoute: 'rd-relay' },
      `rd-relay at ${500 + OPENING}`,
    ],
    [
      'the punch it ran over before, without waiting for the host itself',
      { direct: null, p2p: { at: 200 } },
      { lastRoute: 'p2p' },
      `p2p at ${200 + OPENING}`,
    ],
    [
      'a relay rather than a punch that dropped just now',
      { direct: { failsAt: 50 }, p2p: { at: 300 }, node: { at: 500 } },
      { avoidP2p: true },
      `rd-relay at ${550 + OPENING}`,
    ],
    [
      'that punch all the same, when there is nothing else',
      { direct: { failsAt: 50 }, p2p: { at: 300 }, node: { failsAt: 700 } },
      { avoidP2p: true },
      `p2p at ${750 + OPENING}`,
    ],
  ])('uses %s', async (_name, plan, params, live) => {
    const t = open(plan, params)
    await passed(4_000)
    expect(t.lives()).toEqual([live])
  })

  it.each<[string, Plan, { relayed?: boolean; punchFailed?: boolean }, string]>([
    [
      'the punch at once for a host whose session needs a relay',
      { direct: null, p2p: { at: 200 }, node: { at: 100 } },
      { relayed: true },
      `p2p at ${200 + OPENING}`,
    ],
    [
      'a relay at once where the last punch came to nothing',
      { direct: { failsAt: 50 }, p2p: null, node: { at: 500 } },
      { punchFailed: true },
      `rd-relay at ${550 + OPENING}`,
    ],
    [
      'the punch there all the same when it is through first',
      { direct: { failsAt: 50 }, p2p: { at: 300 }, node: { at: 500 } },
      { punchFailed: true },
      `p2p at ${350 + OPENING}`,
    ],
  ])('uses %s', async (_name, plan, known, live) => {
    const t = open(plan, {}, true, known)
    await passed(4_000)
    expect(t.lives()).toEqual([live])
  })

  it('goes on with the next way when the first breaks while it opens', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 500 }, node: { at: 800 } })
    await passed(600)
    t.line('p2p')!.drop()
    await passed(600)
    expect(t.lives()).toEqual([`rd-relay at ${850 + OPENING}`])
    expect(t.of('closed')).toEqual([])
  })

  it('takes the control along when the host has not noticed that the first broke', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 500 }, node: { at: 800 } })
    await passed(700)
    const first = t.host.controller
    expect(first).toBe(t.viewers()[0]!.id)
    t.line('p2p')!.drop()
    t.host.controller = first
    await passed(700)
    expect(t.lives()).toEqual([`rd-relay at ${850 + OPENING}`])
    expect(t.host.controller).toBe(t.viewers()[1]!.id)
    expect(t.viewers().map(({ replaces }) => replaces)).toEqual([undefined, first])
  })

  describe('when the line to a relay breaks', () => {
    const plan = (node: Plan['node']): Plan => ({
      direct: { failsAt: 50 },
      p2p: { failsAt: 900 },
      node,
    })

    it('goes there again', async () => {
      const ways = plan({ failsAt: 1_500, relayReason: 'failed', lineBroke: true })
      const t = open(ways)
      await passed(2_000)
      ways.node = { at: 500 }
      await passed(3_000)
      expect(t.lives()).toEqual([`rd-relay at ${50 + 1_500 + 1_000 + 500 + OPENING}`])
      expect(t.log.join()).toContain('node through after 500 ms (try 2, host there 250)')
    })

    it('goes there again when it breaks while the picture opens', async () => {
      const t = open(plan({ at: 1_000 }))
      await passed(1_100)
      t.line('node')!.drop()
      await passed(4_000)
      expect(t.lives()).toEqual([`rd-relay at ${1_150 + 1_000 + 1_000 + OPENING}`])
    })

    it('says so when it still breaks after 20 seconds', async () => {
      const t = open(plan({ failsAt: 6_000, relayReason: 'failed', lineBroke: true }))
      await passed(21_000)
      expect(t.of('error')).toEqual([])
      await passed(10_000)
      expect(t.of('error').map(({ message }) => message.error.relayReason)).toEqual(['failed'])
      expect(t.ways().filter((way) => way === 'node')).toHaveLength(3)
    })

    it.each(['busy', 'failed'] as const)('takes a refusal at its word: %s', async (relayReason) => {
      const t = open(plan({ failsAt: 100, relayReason }))
      await passed(1_000)
      expect(t.of('error').map(({ message }) => message.error.relayReason)).toEqual([relayReason])
      expect(t.ways().filter((way) => way === 'node')).toHaveLength(1)
    })
  })

  it('says why no way was through, with the reason of the punch', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: { failsAt: 15_000 } })
    await passed(16_000)
    expect(t.of('error').map(({ message }) => message.error)).toEqual([
      expect.objectContaining({ code: 'restricted', p2pReason: 'timeout' }),
    ])
    expect(t.ended()).toBe(1)
  })

  it('leaves one line in the log for each opening, without an address', async () => {
    const reached = open({ direct: { failsAt: 50 }, p2p: null, node: { at: 500 } })
    const failed = open({ direct: { failsAt: 50 }, p2p: { failsAt: 900 } })
    const unsure = open({ direct: null, p2p: null, node: { at: 500 } })
    await passed(5_000)
    expect(reached.log).toEqual([
      'picture after 3300 ms over rd-relay; direct restricted after 50 ms, p2p under way, ' +
        'relay restricted after 0 ms, node through after 500 ms (host there 250)',
    ])
    expect(failed.log).toEqual([
      'no picture after 950 ms (timeout); direct restricted after 50 ms, p2p timeout after 900 ms, ' +
        'relay restricted after 0 ms, node restricted after 0 ms',
    ])
    expect(unsure.log.join()).toContain('; direct given up after 3500 ms, p2p under way, ')
  })
})

describe("a sponsor's relay the user has not agreed to", () => {
  it('hears nothing before the answer, and is not asked about while a punch may do', async () => {
    let answer!: (allow: boolean) => void
    const t = open(
      { direct: { failsAt: 50 }, p2p: null, node: { at: 500 } },
      {},
      () => new Promise((resolve) => (answer = resolve)),
    )
    await passed(3_000)
    expect(t.of('rd-consent')).toEqual([])
    await passed(10_000)
    expect(t.of('rd-consent').map(({ at }) => at)).toEqual([3_050])
    expect(t.contacted).toEqual([])
    answer(true)
    await passed(1_000)
    expect(t.contacted).toEqual([13_000])
    expect(t.lives()).toEqual([`rd-relay at ${13_500 + OPENING}`])
  })

  it('is never asked about when the punch is through in time', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 2_500 }, node: { at: 0 } }, {}, false)
    await passed(60_000)
    expect(t.lives()).toEqual([`p2p at ${2_550 + OPENING}`])
    expect(t.of('rd-consent')).toEqual([])
    expect(t.contacted).toEqual([])
  })

  it('stays out once refused, while the punch goes on', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 8_000 }, node: { at: 0 } }, {}, false)
    await passed(20_000)
    expect(t.lives()).toEqual([`p2p at ${8_050 + OPENING}`])
    expect(t.contacted).toEqual([])
    expect(t.of('phase').at(-1)!.message).toMatchObject({ phase: 'live', nodeDeclined: true })
  })

  it('is not asked about again when the picture comes back by itself', async () => {
    const t = open(
      { direct: { failsAt: 50 }, p2p: { failsAt: 900 }, node: { at: 0 } },
      { nodeDeclined: true },
      async () => true,
    )
    await passed(5_000)
    expect(t.of('rd-consent')).toEqual([])
    expect(t.contacted).toEqual([])
    expect(t.of('error')).toHaveLength(1)
  })

  it('punches again while the question is open, and drops the question when through', async () => {
    const plan: Plan = { direct: { failsAt: 50 }, p2p: { failsAt: 900 }, node: { at: 0 } }
    let given: AbortSignal | undefined
    const t = open(plan, {}, (signal) => {
      given = signal
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve(false)))
    })
    await passed(9_000)
    plan.p2p = { at: 700 }
    expect(given?.aborted).toBe(false)
    await passed(4_000)
    expect(t.lives()).toEqual([`p2p at ${10_950 + 700 + OPENING}`])
    expect(given?.aborted).toBe(true)
    expect(t.contacted).toEqual([])
  })
})

describe('clipboard sharing across a route change', () => {
  it('keeps both directions and delivers a queued copy once without replaying a paste', async () => {
    const t = await sharing()
    await t.offer('first', true)
    await passed(500)
    expect(t.pastes).toEqual(['first'])
    await t.move()
    await t.offer('during')
    await t.finish()
    expect(t.ready()).toEqual([true, true])
    // The host uses a real timer to give the app time to paste before the next write.
    await vi.waitFor(() => expect(t.writes).toEqual(['first', 'during']))
    expect(t.pastes).toEqual(['first'])
    expect(t.received()).toEqual([])
    await t.offer('from viewer')
    await passed(500)
    expect(t.writes).toEqual(['first', 'during', 'from viewer'])
    await t.copyOnHost('from host')
    expect(t.received()).toEqual(['from host'])
  })

  const release = { type: 'input.releaseAll' } as const
  const view = { type: 'session.setMode', mode: 'view' } as const

  describe.each([
    [10, 5],
    [50, 5],
    [50, 50],
  ])('relay %i ms, direct %i ms', (relay, direct) => {
    it.each(['owner', 'other', 'other left', 'pause', 'host first', 'viewer first', 'still held'])(
      'reconnects with the lost controller and never replays input (%s)',
      async (order) => {
        const t = await pendingHandover(relay, direct)
        await t.at(t.grantAt)
        expect(t.holder()).toBe(t.next.id)
        const closeAtHost = t.next.control.separateClose()
        if (order === 'host first') closeAtHost()
        await passed(Math.min(10, direct - 1))
        await t.drop('direct')
        await t.at(500)
        if (order === 'owner') await t.service.demoteActiveControllerToReadOnly()
        if (order === 'pause') {
          t.session.control(release)
          t.session.control({ type: 'video.pause', paused: true })
        }
        const leave = order.startsWith('other') ? await takeFromAnotherDevice(t.service) : null
        if (order === 'other left') await leave!()
        await t.at(800)
        if (order !== 'host first' && order !== 'still held') closeAtHost()
        await t.at(3300)
        const back = t.reopen()
        await passed(500)
        if (order === 'still held') closeAtHost()
        if (order === 'other') {
          expect(t.service.getStatus().activeController?.deviceName).toBe('Other')
          await leave!()
        }
        await t.check(back, order === 'owner' || order === 'other' ? 'view' : 'control')
      },
    )

    describe.each(['fast', 'slow'])('%s reconnect before confirmation', (speed) => {
      it.each([
        ['relay', 'direct', 'owner', 'view'],
        ['relay', 'direct', 'owner later', 'view'],
        ['direct', 'relay', 'owner', 'view'],
        ['direct', 'direct', 'released', 'control'],
        ['relay', 'direct', 'held', 'control'],
        ['direct', 'relay', 'held', 'control'],
        ['relay', 'direct', 'other left', 'control'],
        ['relay', 'direct', 'other stays', 'other'],
      ] as const)('%s holds, %s drops, %s', async (holding, broken, order, expected) => {
        const t = await pendingHandover(relay, direct)
        const close = await t.interrupt(holding, broken, order)
        if (order === 'owner later') {
          if (speed === 'fast') await passed(30)
          else await t.at(500)
          expect(t.holder()).toBe(t.old.id)
          await t.service.demoteActiveControllerToReadOnly()
        }
        const leave = order.startsWith('other') ? await takeFromAnotherDevice(t.service) : null
        if (order === 'other left') await leave!()
        const fast = speed === 'fast' ? t.reopen() : null
        await t.at(800)
        close?.()
        await t.at(3300)
        await t.check(fast ?? t.reopen(), expected)
        if (order === 'other stays') await leave!()
      })
    })

    it('keeps input and video in order and reopens the confirmed direct viewer', async () => {
      const { t, next, back } = await completeHandover(relay, direct)
      expect(back.viewers()[0]?.replaces).toBe(next.id)
      expect(t.service.getStatus().activeController?.viewerId).toBe(back.viewers()[0]!.id)
      expect(t.keys).toEqual(['ControlLeft', 'KeyA', 'ControlLeft', 'KeyB', 'KeyB', 'KeyD', 'KeyE'])
      expect(t.buttons).toEqual(['down', 'up', 'down', 'up'])
    })

    it('keeps a queued clipboard sync across display selection', async () => {
      const t = await moving(relay, direct)
      t.type('ControlLeft', 'up')
      await passed(1)
      await t.offer('newer')
      t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
      await t.finish()
      expect(t.writes).toEqual(['newer'])
      await t.offer('newer')
      await passed(500)
      expect(t.writes).toEqual(['newer'])
      expect(t.pastes).toEqual([])
    })

    it('honors control chosen after view even when the view echo arrives later', async () => {
      const t = await moving(relay, direct)
      t.session.control(view)
      await passed(1)
      const request = { type: 'session.setMode', mode: 'control' } as const
      t.session.control(request)
      await t.finish()
      const next = t.viewers()[1]!
      expect(next.read.filter((m) => m.type === 'session.setMode' && m.mode === 'control')).toEqual(
        [request],
      )
      expect(t.host.controlHost!.getStatus().activeController?.viewerId).toBe(next.id)
      t.type('KeyB')
      await passed(direct)
      expect(t.keys.at(-1)).toBe('KeyB')
    })

    it.each(['during', 'after'])(
      'releases held input once at 30 seconds, physical up %s handover',
      async (when) => {
        const t = await moving(relay, direct)
        const zoom = (phase: 'begin' | 'end') =>
          t.session.control({ type: 'input', event: { kind: 'zoom', phase, amount: 0 } })
        t.click('down')
        zoom('begin')
        await passed(29_999)
        expect(t.actions).toEqual(['down'])
        expect(t.buttons).toEqual(['down'])
        await passed(2)
        if (when === 'after') {
          await t.finish()
          t.session.control({ type: 'input', event: { kind: 'mouseMove', x: 0.5, y: 0.5 } })
        }
        zoom('end')
        t.click('up')
        t.type('ControlLeft', 'up')
        if (when === 'during') await t.finish()
        await passed(direct)
        const old = t.viewers()[0]!.read.filter((m) => m.type === 'input')
        expect(old.slice(-3)).toMatchObject([
          { event: { kind: 'zoom', phase: 'end' } },
          { event: { button: 'left', action: 'up' } },
          { event: { code: 'ControlLeft', action: 'up' } },
        ])
        expect(t.actions).toEqual(['down', 'up'])
        expect(t.buttons).toEqual(t.actions)
        expect(t.zooms).toEqual(['begin', 'end'])
        t.type('ControlLeft', 'down')
        t.click('down')
        t.click('up')
        t.type('ControlLeft', 'up')
        await passed(direct)
        expect(t.actions).toEqual(['down', 'up', 'down', 'up'])
        expect(t.buttons).toEqual(t.actions)
      },
    )

    it('finishes a copy after immediate keyup without freezing later keys', async () => {
      const t = await moving(relay, direct)
      await t.copyOnHost('copy', 15)
      t.type('ControlLeft', 'up')
      await passed(50)
      t.type('KeyA')
      t.type('KeyB')
      await passed(450)
      expect(t.keys.filter((code) => code !== 'ControlLeft')).toEqual(['KeyC', 'KeyA', 'KeyB'])
      await t.finish()
      expect(t.received()).toEqual(['copy'])
      expect(t.local()).toBe('copy')
    })

    it('delivers clicks and typing immediately, then switches after the last copy', async () => {
      const t = await moving(relay, direct)
      t.click('down')
      t.click('up')
      t.type('ControlLeft', 'up')
      await passed(relay)
      expect(t.buttons).toEqual(['down', 'up'])
      await passed(500)
      for (const code of ['KeyC', 'KeyA', 'KeyB']) {
        t.type(code, 'press', code === 'KeyC' ? ['ctrl'] : undefined)
        await passed(relay)
        expect(t.keys.at(-1)).toBe(code)
      }
      await passed(1_599 - 3 * relay)
      expect(t.lives()).toHaveLength(1)
      await passed(1 + 2 * (relay + direct))
      expect(t.lives()).toHaveLength(2)
    })

    it('delivers both copies even when the first reply comes after the second shortcut', async () => {
      const t = await moving(relay, direct)
      await t.copyOnHost('first', relay === 10 ? 115 : 175)
      await t.copyOnHost('second', 1)
      t.type('ControlLeft', 'up')
      await passed(100 + 2 * relay)
      expect(t.received()).toEqual(['first', 'second'])
      await passed(1_598)
      expect(t.lives()).toHaveLength(1)
      await t.finish()
      expect(t.keys.filter((code) => code === 'KeyC')).toHaveLength(2)
      expect(t.local()).toBe('second')
    })

    it.each(['paste', 'sync', 'arrow'])(
      'delivers a paste followed by %s in order',
      async (after) => {
        const t = await moving(relay, direct)
        await t.offer('A', true)
        await passed(relay + 20)
        expect(t.pastes).toEqual(['A'])
        if (after === 'arrow') t.type('ArrowRight')
        else await t.offer('B', after === 'paste')
        t.type('ControlLeft', 'up')
        await passed(500)
        // The real host reserves the clipboard for the application for 200 ms after paste.
        await vi.waitFor(() => expect(t.keys.at(-1)).toBe('ControlLeft'))
        await t.finish()
        expect(t.writes).toEqual(after === 'arrow' ? ['A'] : ['A', 'B'])
        expect(t.pastes).toEqual(after === 'paste' ? ['A', 'B'] : ['A'])
        const follow = after === 'arrow' ? ['ArrowRight'] : after === 'paste' ? ['KeyV'] : []
        expect(t.keys).toEqual(['ControlLeft', 'KeyV', ...follow, 'ControlLeft'])
      },
    )

    it.each([false, true])(
      'keeps queued text and following input on blur (paste: %s)',
      async (paste) => {
        const t = await moving(relay, direct)
        t.type('ControlLeft', 'up')
        await passed(1)
        const text = paste ? 'B' : 'newer'
        await t.offer(text, paste)
        if (paste) t.type('Enter')
        t.session.control(release)
        await t.finish()
        await t.offer(text)
        await passed(500)
        if (paste) await vi.waitFor(() => expect(t.keys.at(-1)).toBe('Enter'))
        expect(t.writes).toEqual([text])
        expect(t.pastes).toEqual(paste ? ['B'] : [])
        expect(t.keys.slice(2)).toEqual(paste ? ['KeyV', 'Enter'] : [])
        const sent = t.viewers()[1]!.read.map((m) => m.type)
        expect(sent.slice(sent.indexOf('clipboard'))).toEqual(
          paste ? ['clipboard', 'input', 'input.releaseAll'] : ['clipboard', 'input.releaseAll'],
        )
      },
    )

    it('accepts a fresh remote copy after refocusing during a dark trial', async () => {
      const t = await sharing()
      await t.offer('same')
      await t.move(true)
      t.line('relay')!.delay = relay
      t.line('direct')!.delay = direct
      await passed(400)
      t.session.control(release)
      await passed(350)
      await t.offer('same')
      await passed(350)
      await t.copyOnHost('fresh')
      expect(t.local()).toBe('fresh')
      expect(t.received()).toEqual(['fresh'])
      expect(t.writes).toEqual(['same'])
    })

    it('handles crossing copies exactly as on an uninterrupted relay when the trial fails', async () => {
      async function cross(trial: boolean, at: number, wait: number) {
        const t = await sharing()
        await t.offer('same')
        if (trial) {
          await t.move(true)
          t.line('direct')!.delay = direct
        } else await passed(500)
        t.line('relay')!.delay = relay
        await passed(at)
        await t.copyOnHost('old', wait)
        await t.offer('newer')
        await passed(500)
        if (trial) expect(t.viewers()[1]?.closed).toBe(true)
        expect(t.writes).toEqual(['same', 'newer'])
        // Once the old reply has arrived, both ends must keep the new text.
        if (wait > 100 + 2 * relay) expect(t.local()).toBe('newer')
        const result = [t.local(), ...t.received()]
        await t.copyOnHost('fresh')
        expect(t.local()).toBe('fresh')
        return result
      }
      expect(await cross(true, 3825, 150)).toEqual(await cross(false, 3825, 150))
      if (relay === 10) expect(await cross(true, 3885, 110)).toEqual(await cross(false, 3885, 110))
      else await cross(true, 3750, 225)
    })
  })

  it.each(['direct', 'fallback'])('clears a replaced display before input on %s', async (route) => {
    const t = await moving(200, 5)
    const old = t.viewers()[0]!
    const next = t.viewers()[1]!
    const displays = [{ ...t.host.displays[0]!, id: 2 }]
    const report = { type: 'displays.changed', activeDisplayIndex: 0, displays } as const
    const start = t.of('control').length
    t.type('ControlLeft', 'up')
    await passed(20)
    t.host.say(next, report)
    if (route === 'direct') t.host.say(old, report)
    await passed(80)
    expect.soft(tryScreenInput(t)).toBe(false)
    t.host.frame(next.id, 'key')
    await passed(10)
    if (route === 'fallback') {
      t.line('direct')!.drop()
      await passed(500)
      expect.soft(tryScreenInput(t)).toBe(false)
      t.host.say(old, report)
      await passed(200)
      expect(tryScreenInput(t)).toBe(false)
      t.host.frame(old.id, 'key')
      await passed(200)
    } else await t.finish()
    const ids = t
      .of('control')
      .slice(start)
      .flatMap(({ message: { message } }) =>
        message.type === 'displays.changed' ? [message.displays[0]?.id] : [],
      )
    expect(ids).toEqual(route === 'direct' ? [2] : [2, 1, 2])
    expect(t.buttons).toEqual([])
    expect(t.wheels).toEqual([])
    expect(t.writes).toEqual([])
    expect(tryScreenInput(t)).toBe(true)
    await passed(500)
    expect(t.buttons).toEqual(['down', 'up'])
    expect(t.wheels).toEqual([7])
    expect(t.pastes).toEqual(['here'])
  })

  it.each(['picture first', 'input first', 'reused index', 'ready'])(
    'reports a display only when both routes agree (%s)',
    async (order) => {
      const t = await moving(200, 5)
      const old = t.viewers()[0]!
      const next = t.viewers()[1]!
      const index = order === 'reused index' ? 0 : 1
      const second = { ...t.host.displays[0]!, index, id: 2 }
      const displays = index ? [...t.host.displays, second] : [second]
      t.session.control({ type: 'session.selectDisplay', displayIndex: index })
      const report = { type: 'displays.changed', activeDisplayIndex: index, displays } as const
      const start = t.of('control').length
      const reports = () =>
        t
          .of('control')
          .slice(start)
          .filter(
            ({ message: { message } }) =>
              message.type === 'displays.changed' || message.type === 'session.ready',
          )
      const first = order === 'input first' ? old : next
      await passed(200)
      if (order === 'ready') {
        t.host.displays = displays
        next.displayIndex = index
        t.host.ready(next)
      } else t.host.say(first, report)
      await passed(200)
      expect(reports()).toHaveLength(0)
      t.host.say(first === old ? next : old, report)
      await passed(200)
      expect(reports()).toHaveLength(1)
      t.type('KeyB', 'down')
      t.type('KeyB', 'up')
      t.click('down')
      t.click('up')
      for (const deltaY of [3, 7])
        t.session.control({ type: 'input', event: { kind: 'wheel', deltaX: 0, deltaY } })
      await passed(200)
      expect(t.keys.slice(-2)).toEqual(['KeyB', 'KeyB'])
      expect(t.buttons).toEqual(['down', 'up'])
      expect(t.wheels).toEqual([3, 7])
      t.type('ControlLeft', 'up')
      await t.finish()
    },
  )

  it.each(['open', 'closed', 'other', 'other on slow direct'])(
    'honors the last mode after the final probe (%s)',
    async (order) => {
      const slowDirect = order === 'other on slow direct'
      const t = slowDirect ? await moving(5, 200) : await moving(200, 5)
      const old = t.viewers()[0]!
      const next = t.viewers()[1]!
      const closeAtHost = old.control.separateClose()
      const start = performance.now()
      t.type('ControlLeft', 'up')
      await passed(slowDirect ? 2 : 250)
      t.session.control(view)
      await passed(slowDirect ? 2 : 100)
      t.session.control({ type: 'session.setMode', mode: 'control' })
      if (order === 'closed') t.line('relay')!.drop()
      const other = order.startsWith('other')
      if (other) await takeFromAnotherDevice(t.service)
      await passed(start + 600 - performance.now())
      closeAtHost()
      if (order === 'closed') {
        expect(t.of('closed')[0]?.message).toMatchObject({
          transportDropped: true,
          routeKind: 'own-relay',
        })
        expect(
          next.read.some(
            (m) =>
              m.type === 'session.takeOver' ||
              (m.type === 'session.setMode' && m.mode === 'control'),
          ),
        ).toBe(false)
        const back = reconnect(t)
        await passed(500)
        expect(back.viewers()[0]?.replaces).toBe(old.id)
        return
      }
      await t.finish()
      expect(next.read.some((m) => m.type === 'session.takeOver')).toBe(false)
      if (other) {
        expect(t.service.getStatus().activeController?.deviceName).toBe('Other')
        return
      }
      if (order === 'open') {
        const sent = old.read.filter(
          (m) => m.type === 'session.ping' || m.type === 'session.setMode',
        )
        expect(sent.slice(-3)).toMatchObject([
          { type: 'session.ping' },
          view,
          { type: 'session.ping' },
        ])
      }
      expect(t.service.getStatus().activeController?.viewerId).toBe(next.id)
      t.type('KeyB')
      await passed(500)
      expect(t.keys.filter((key) => key === 'KeyB')).toHaveLength(1)
    },
  )

  it('cancels a pending manual takeover when another device gains control', async () => {
    const t = await moving(200, 5)
    t.session.control(view)
    await passed(100)
    t.session.control({ type: 'session.takeOver' })
    await passed(150)
    await takeFromAnotherDevice(t.host.controlHost!)
    await t.finish()
    expect(t.host.controlHost!.getStatus().activeController?.deviceName).toBe('Other')
    expect(t.viewers()[1]!.read.some((m) => m.type === 'session.takeOver')).toBe(false)
  })

  it('bounds continuous input at 30 seconds and delivers each press and release', async () => {
    const t = await moving(10, 5)
    t.type('ControlLeft', 'up')
    for (let i = 0; i < 30; i++) {
      t.click('down')
      t.type('KeyC', 'down')
      await passed(500)
      t.type('KeyC', 'up')
      t.click('up')
      await passed(500)
    }
    expect(t.lives()).toHaveLength(1)
    await passed(30)
    expect(t.lives()).toHaveLength(2)
    expect(t.buttons).toEqual(Array(30).fill(['down', 'up']).flat())
    expect(t.actions.slice(2)).toEqual(t.buttons)
  })

  it.each([false, true])(
    'stays responsive if direct drops while waiting (held: %s)',
    async (held) => {
      const t = await moving(10, 5)
      t.type('KeyC')
      if (!held) t.type('ControlLeft', 'up')
      await passed(40)
      t.type('KeyB')
      t.line('direct')!.drop()
      await passed(10)
      expect(t.log.at(-1)).toContain('still over own-relay')
      expect(t.keys.at(-1)).toBe('KeyB')
      if (held) t.type('ControlLeft', 'up')
      await passed(4000)
      expect(t.keys.filter((code) => code === 'KeyB')).toHaveLength(1)
    },
  )

  it.each(['view', 'owner'])('ends the wait without taking control on %s', async (why) => {
    const t = await moving(10, 5)
    t.type('KeyC')
    await passed(40)
    if (why === 'view') t.session.control(view)
    else await t.host.controlHost!.demoteActiveControllerToReadOnly()
    await passed(100)
    expect(t.lives()).toHaveLength(2)
    expect(t.host.controlHost!.getStatus().activeController).toBeNull()
    expect(t.viewers()[1]!.read.some((m) => m.type === 'session.takeOver')).toBe(false)
  })

  it('reconnects the relay if it drops with a key held', async () => {
    const t = await moving(10, 5)
    t.line('relay')!.drop()
    await passed(100)
    expect(t.of('closed')[0]?.message).toMatchObject({
      transportDropped: true,
      routeKind: 'own-relay',
    })
    const back = reconnect(t)
    await passed(500)
    expect(back.viewers()[0]?.replaces).toBe(t.viewers()[0]!.id)
    back.type('KeyB')
    await passed(100)
    expect(t.keys.at(-1)).toBe('KeyB')
  })

  it.each(['view', 'owner', 'other', 'display'])(
    'cancels queued paste and Enter on %s',
    async (why) => {
      const t = await moving(50, 5)
      t.type('ControlLeft', 'up')
      await passed(1)
      await t.offer('old target', true)
      t.type('Enter')
      t.session.control(release)
      const service = t.host.controlHost!
      if (why === 'view') t.session.control(view)
      if (why === 'owner') await service.demoteActiveControllerToReadOnly()
      if (why === 'other') await takeFromAnotherDevice(service)
      if (why === 'display') t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
      await passed(4000)
      expect(t.writes).toEqual([])
      expect(t.keys).not.toContain('Enter')
      const sent = t.viewers()[1]!.read
      expect(sent).toContainEqual(release)
      if (why !== 'display') expect(sent.some((m) => m.type === 'session.takeOver')).toBe(false)
      const holder = service.getStatus().activeController
      if (why === 'other') expect(holder?.deviceName).toBe('Other')
      if (why === 'owner' || why === 'view') expect(holder).toBeNull()
    },
  )

  it('honors a switch to view even if a request for control is queued', async () => {
    const t = await moving()
    t.type('ControlLeft', 'up')
    await passed(1)
    t.session.control({ type: 'session.takeOver' })
    t.session.control(view)
    await t.finish()
    expect(t.host.controlHost!.getStatus().activeController).toBeNull()
    expect(t.viewers()[1]!.read.some((m) => m.type === 'session.takeOver')).toBe(false)
  })

  it('stays read-only if the takeover reply arrives after switching to view', async () => {
    const t = await moving()
    t.type('ControlLeft', 'up')
    await passed(160)
    const service = t.host.controlHost!
    expect(service.getStatus().activeController?.viewerId).toBe(t.viewers()[1]!.id)
    await t.offer('cancelled', true)
    t.type('Enter')
    t.session.control(release)
    const before = t.of('control').length
    t.session.control(view)
    await t.finish()
    expect(service.getStatus().activeController).toBeNull()
    expect(t.writes).toEqual([])
    expect(t.keys).not.toContain('Enter')
    const replies = t
      .of('control')
      .slice(before)
      .map(({ message }) => message.message)
    expect(replies.some((m) => m.type === 'mode.changed' && m.mode === 'control')).toBe(false)
  })

  it.each(['before request', 'in transit', 'timeout'])(
    'uses the relay only if the new route broke before takeover was possible (%s)',
    async (when) => {
      const t = await moving()
      t.type('KeyA')
      t.type('ControlLeft', 'up')
      await passed(5)
      await t.offer('new')
      t.type('KeyB')
      if (when === 'in transit') await passed(100)
      if (when === 'timeout') t.viewers()[1]!.control.send = () => {}
      else t.line('direct')!.drop()
      await passed(4000)
      if (when !== 'before request') {
        expect(t.of('closed')[0]?.message).toMatchObject({
          transportDropped: true,
          routeKind: 'lan-direct',
        })
        expect(t.of('phase').at(-1)?.message.viewerId).toBe(t.viewers()[0]!.id)
        expect(t.writes).toEqual([])
        expect(t.keys).toEqual(['ControlLeft', 'KeyA', 'ControlLeft'])
        return
      }
      expect(t.of('closed')).toEqual([])
      expect(t.service.getStatus().activeController?.viewerId).toBe(t.viewers()[0]!.id)
      expect(t.writes).toEqual(['new'])
      expect(t.keys).toEqual(['ControlLeft', 'KeyA', 'ControlLeft', 'KeyB'])
    },
  )

  it.each([
    ['final probe', 200, 5, 350],
    ['grant pending', 50, 50, 160],
    ['relay notified', 5, 200, 250],
    ['early resume', 50, 50, 5],
  ] as const)('cancels the handover on pause (%s)', async (when, relay, direct, pauseAt) => {
    const t = await moving(relay, direct)
    const old = t.viewers()[0]!
    const next = t.viewers()[1]!
    t.type('ControlLeft', 'up')
    if (when === 'final probe') {
      await passed(250)
      t.session.control(view)
      await passed(pauseAt - 250)
      t.session.control({ type: 'session.setMode', mode: 'control' })
    } else await passed(pauseAt)
    await t.offer('new')
    t.type('KeyB', 'down')
    t.type('KeyB', 'up')
    t.session.control(release)
    t.session.control({ type: 'video.pause', paused: true })
    if (when === 'early resume') t.session.control({ type: 'video.pause', paused: false })
    await passed(4000)
    expect(t.writes).toEqual([])
    expect(t.actions.filter((_, i) => t.keys[i] === 'KeyB')).not.toContain('down')
    expect(next.closed).toBe(true)
    expect(t.of('closed')).toEqual([])
    expect(old.read.filter((m) => m.type === 'session.ping')).toHaveLength(1)
    expect(old.read).toContainEqual(release)
    expect(old.read).toContainEqual({
      type: 'input',
      event: { kind: 'key', code: 'KeyB', action: 'up' },
    })
    expect(old.read).toContainEqual({ type: 'video.pause', paused: true })
    expect(next.read.filter((m) => m.type === 'session.takeOver')).toHaveLength(
      when === 'grant pending' || when === 'relay notified' ? 1 : 0,
    )
    for (const v of [old, next])
      expect(v.read.some((m) => m.type === 'session.setMode' && m.mode === 'control')).toBe(false)
    if (when !== 'early resume') {
      expect(t.keys).not.toContain('KeyB')
      expect(t.service.getStatus().activeController).toBeNull()
      const last = t
        .of('control')
        .findLast(({ message }) => message.message.type === 'mode.changed')
      expect(last?.message.message).toMatchObject({ mode: 'view', activeController: null })
      t.session.control({ type: 'video.pause', paused: false })
      t.session.control({ type: 'session.setMode', mode: 'control' })
      await passed(500)
    }
    t.type('KeyC')
    await passed(500)
    expect(t.service.getStatus().activeController?.viewerId).toBe(old.id)
    expect(t.keys.slice(-1)).toEqual(['KeyC'])
    expect(t.actions.filter((_, i) => t.keys[i] === 'KeyB')).toEqual(
      when === 'early resume' ? ['up'] : [],
    )
    expect(t.writes).toEqual([])
  })

  it('lets a menu copy finish on the second clipboard check', async () => {
    const t = await moving(10, 5)
    t.click('up')
    t.type('ControlLeft', 'up')
    await passed(200)
    t.copied('from the menu')
    await t.finish()
    expect(t.received()).toEqual(['from the menu'])
  })

  it('does not wait for a clipboard check after plain typing', async () => {
    const t = await moving(10, 5)
    t.type('ControlLeft', 'up')
    for (let i = 0; i < 10; i++) t.type('KeyC')
    await passed(60)
    expect(t.lives()).toHaveLength(2)
    expect(t.keys.filter((code) => code === 'KeyC')).toHaveLength(10)
  })

  it('keeps a copy received before keyup and never sends the baseline', async () => {
    const t = await moving(10, 5)
    t.type('KeyC')
    await passed(1600)
    expect(t.received()).toEqual([])
    await t.copyOnHost('done')
    expect(t.local()).toBe('done')
    t.type('ControlLeft', 'up')
    await t.finish()
    expect(t.received()).toEqual(['done'])
  })

  it('sends a copied text again when a pause kept it here', async () => {
    const t = await sharing()
    t.session.control({ type: 'video.pause', paused: true })
    await t.offer('mine')
    await passed(100)
    expect(t.writes).not.toContain('mine')
    t.session.control({ type: 'video.pause', paused: false })
    await t.offer('mine')
    await passed(100)
    expect(t.writes.filter((text) => text === 'mine')).toHaveLength(1)
  })

  it.each(['close', 'pause'])('ignores late clipboard text on %s', async (end) => {
    const t = await moving(10, 5)
    t.type('KeyC')
    t.type('ControlLeft', 'up')
    await passed(40)
    t.host.say(t.viewers()[0]!, clipboardParts(0, 'late')[0]!)
    if (end === 'close') t.session.close()
    else t.session.control({ type: 'video.pause', paused: true })
    await passed(2500)
    expect(t.received()).toEqual([])
    expect(t.local()).toBe('already here')
    expect(t.lives()).toHaveLength(1)
    expect(t.viewers()[1]!.closed).toBe(true)
  })

  describe.each(['before keyup', 'queued', 'after takeover'])('local copy %s', (when) => {
    it.each(['text', 'parts', 'paste'])('keeps the newer %s', async (kind) => {
      const t = await moving()
      const newer = kind === 'parts' ? 'newer'.repeat(2_100) : 'newer'
      const paste = kind === 'paste'
      if (when === 'queued') {
        t.type('ControlLeft', 'up')
        await passed(1)
        await t.offer(newer, paste)
        for (const part of clipboardParts(20, 'old'.repeat(4000))) t.host.say(t.viewers()[0]!, part)
        t.host.say(t.viewers()[0]!, { type: 'clipboard.long' })
        await t.finish()
        expect(
          t.of('control').some(({ message }) => message.message.type === 'clipboard.long'),
        ).toBe(false)
        expect(t.received()).toEqual([])
      } else {
        await t.copyOnHost('from relay')
        if (when === 'before keyup') await t.offer(newer, paste)
        t.type('ControlLeft', 'up')
        if (paste && when === 'before keyup')
          await vi.waitFor(() => expect(t.keys.at(-1)).toBe('ControlLeft'))
        await t.finish()
        if (when === 'after takeover') {
          await t.offer(newer, paste)
          await passed(500)
        }
        expect(t.received()).toEqual(['from relay'])
      }
      expect(t.local()).toBe(newer)
      expect(t.writes).toEqual([newer])
      expect(t.pastes).toEqual(paste ? [newer] : [])
      await t.copyOnHost('next')
      await vi.waitFor(() => expect(t.local()).toBe('next'))
      expect(t.pastes).toEqual(paste ? [newer] : [])
    })
  })

  it('waits a full copy window after a local sync, even after release', async () => {
    const t = await moving(10, 5)
    await t.offer('new')
    t.session.control(release)
    await passed(1599)
    expect(t.lives()).toHaveLength(1)
    expect(t.writes).toEqual(['new'])
    await passed(31)
    expect(t.lives()).toHaveLength(2)
  })

  it.each(['remote only', 'before keyup', 'after keyup'])(
    'handles a reply in flight like an uninterrupted relay (%s)',
    async (when) => {
      async function copy(switching: boolean) {
        const t = await sharing()
        t.type('ControlLeft', 'down')
        if (switching) await t.move()
        else await passed(500)
        // The host has read the clipboard, but its reply is still on the relay.
        const remote = when === 'before keyup' ? 'old'.repeat(4000) : 'from relay'
        await t.copyOnHost(remote, RTT / 2 + 100)
        if (when === 'before keyup') await t.offer('newer')
        else t.type('ControlLeft', 'up')
        await passed(1)
        if (when === 'after keyup') await t.offer('newer')
        await passed(500)
        const result = [t.local(), ...t.received()]
        expect(t.writes).toEqual(when === 'remote only' ? [] : ['newer'])
        if (when === 'remote only') expect(t.local()).toBe(remote)
        await t.copyOnHost('fresh')
        expect(t.local()).toBe('fresh')
        if (when === 'before keyup') t.type('ControlLeft', 'up')
        if (switching) await t.finish()
        expect(t.received().at(-1)).toBe('fresh')
        return result
      }
      expect(await copy(true)).toEqual(await copy(false))
    },
  )

  it.each([
    ['host', false, true],
    ['viewer', true, false],
  ] as const)('keeps sharing off when the %s opted out', async (_, host, viewer) => {
    const t = await sharing(host, viewer)
    await t.move()
    await t.finish()
    expect(t.ready()).toEqual([false, false])
    await t.offer('private here')
    await passed(500)
    await t.copyOnHost('private there')
    expect(t.writes).toEqual([])
    expect(t.received()).toEqual([])
  })

  it('keeps both directions on the relay when the direct route fails', async () => {
    const t = await sharing()
    await t.move(true)
    await passed(4000)
    expect(t.lives()).toHaveLength(1)
    await t.offer('still here')
    await passed(500)
    await t.copyOnHost('still there')
    expect(t.writes).toEqual(['still here'])
    expect(t.received()).toEqual(['still there'])
  })
})

describe('moving a picture from a relay to a better way', () => {
  /** Live over the node, with the punch through `at` milliseconds after it began. */
  async function relayed(
    at: number,
    params: RemoteDesktopBinaryViewerOpenParams = {},
    but?: 'silent' | 'dark',
  ) {
    const p2p = { at, ...(but ? { but } : {}) }
    const t = open({ direct: { failsAt: 50 }, p2p, node: { at: 500 } }, params)
    await passed(4_000)
    expect(t.lives()).toHaveLength(1)
    return t
  }
  const frames = (t: Awaited<ReturnType<typeof relayed>>) =>
    t.of('video').map(({ message }) => message.packet)

  const lock = { type: 'notice', code: 'screen_locked', message: '' } as const
  const notices = (t: ReturnType<typeof open>) =>
    t
      .of('control')
      .flatMap(({ message: { message } }) =>
        message.type === 'notice' && message.code === lock.code ? [message] : [],
      )

  it.each(['relay', 'trial'])(
    'keeps the trial picture when an older host sends an unnumbered lock on the %s',
    async (route) => {
      const t = await relayed(3_500, {}, 'dark')
      await until(() => !!t.viewers()[1]?.video)
      const [relay, trial] = t.viewers()
      const before = frames(t).length
      for (const kind of ['config', 'key'] as const) t.host.frame(trial!.id, kind)
      t.host.say(route === 'relay' ? relay! : trial!, lock)
      // The two streams drain in one turn, before the waiting handover can run.
      vi.advanceTimersByTime(RTT)
      await until(() => t.lives().length === 2)
      expect(notices(t)).toEqual([lock])
      expect(
        frames(t)
          .slice(before)
          .map((p) => p.kind),
      ).toEqual(['config', 'key'])
      expect(t.host.controller).toBe(trial!.id)
    },
  )

  it.each([
    ['direct', 'jpeg', 'jpeg'],
    ['direct', 'config', 'key'],
    ['trial', 'jpeg', 'jpeg'],
    ['trial', 'config', 'key'],
  ] as const)('acks stale %s frames before the first fresh %s and %s', async (route, a, b) => {
    const trial = route === 'trial'
    const t = trial ? await relayed(3_500, {}, 'dark') : open({ direct: { at: 0, but: 'dark' } })
    await until(() => !!t.viewers()[trial ? 1 : 0]?.video)
    const viewer = t.viewers().at(-1)!
    const line = viewer.control.line
    if (trial) t.host.frame(t.viewers()[0]!.id, 'jpeg')
    line.delay = 200
    t.host.frame(viewer.id, a)
    t.host.frame(viewer.id, b)
    line.delay = 10
    t.host.say(viewer, { ...lock, afterSeq: 2 })
    await passed(250)
    const last = trial ? 3 : 0
    expect(frames(t)).toHaveLength(last)
    expect(viewer.acked).toEqual(a === 'config' ? [2] : [1, 2])
    t.host.frame(viewer.id, a)
    t.host.frame(viewer.id, b)
    await passed(500)
    expect(notices(t)).toEqual([{ ...lock, afterSeq: last }])
    expect(
      frames(t)
        .slice(last)
        .map((p) => [p.seq, p.kind]),
    ).toEqual([
      [last + 1, a],
      [last + 2, b],
    ])
    if (trial) expect(t.host.controller).toBe(viewer.id)
  })

  it.each(['jpeg', 'config'] as const)(
    'applies each route lock only to its own buffered frames and keeps the fresh %s',
    async (first) => {
      const t = await relayed(3_500, {}, 'dark')
      await until(() => !!t.viewers()[1]?.video)
      const [relay, trial] = t.viewers()
      const line = trial!.control.line
      line.delay = 10
      t.host.frame(trial!.id, first)
      t.host.frame(trial!.id, first === 'config' ? 'key' : 'jpeg')
      t.host.say(relay!, { ...lock, afterSeq: 2 })
      line.delay = 200
      t.host.say(trial!, { ...lock, afterSeq: first === 'config' ? 0 : 1 })
      line.delay = RTT / 2
      // Hold the switch until the trial picture and both notices have been received.
      vi.advanceTimersByTime(200)
      await until(() => t.lives().length === 2)
      expect(notices(t)).toEqual([
        { ...lock, afterSeq: 2 },
        { ...lock, afterSeq: 2 },
      ])
      const payloads = frames(t)
        .slice(2)
        .map((p) => new TextDecoder().decode(p.payload))
      const kept = first === 'config' ? [1, 2] : [2]
      expect(payloads).toEqual(kept.map((seq) => `${trial!.id} ${seq}`))
      expect(trial!.acked).toEqual(first === 'config' ? [] : [1])
    },
  )

  it.each([
    [10, 200],
    [200, 10],
  ])('translates a lock after a switch (%i ms control, %i ms video)', async (delay, video) => {
    const t = await relayed(3_500)
    await until(() => t.lives().length === 2)
    const viewer = t.viewers()[1]!
    const line = viewer.control.line
    line.delay = video
    t.host.frame(viewer.id, 'jpeg')
    line.delay = delay
    t.host.say(viewer, { ...lock, afterSeq: 3 })
    line.delay = video
    t.host.frame(viewer.id, 'jpeg')
    line.delay = RTT / 2
    await passed(300)
    expect(notices(t)).toEqual([{ ...lock, afterSeq: 5 }])
    const after = frames(t)
      .slice(4)
      .map((p) => p.seq)
    expect(after).toEqual(delay === 10 ? [6] : [5, 6])
    for (const seq of after) t.session.control({ type: 'video.ack', seq })
    await passed(RTT)
    expect(viewer.acked).toEqual([3, 4])
  })

  it.each([
    [10, 200],
    [200, 10],
  ])('orders media keys around a lock (%i ms control, %i ms media)', async (control, picture) => {
    const { link, peers } = path({
      ...systemClock,
      after: (_, run) => systemClock.after(picture, run),
    })
    link.loss = 0
    const connection = { peers, stun: [] }
    const stream = signals()
    const target = vi.fn()
    const media = new MediaHost({ writeVideo: vi.fn(), target, requestKey: vi.fn() })
    const t = open({ direct: { at: 0 } }, {}, true, { media: connection })
    onTestFinished(() => {
      t.session.close()
      media.close()
    })
    t.host.rate = true
    await until(() => frames(t).length === 2)
    const viewer = t.viewers()[0]!
    const line = viewer.control.line
    const openStream = line.openStream.bind(line)
    line.openStream = async (channel, meta) => {
      if (channel.kind !== 'plugin' || channel.channel !== MEDIA_CHANNEL)
        return openStream(channel, meta)
      media.connect(stream.host, connection)
      return stream.viewer as unknown as MuxStream
    }
    await until(() => target.mock.calls.length > 0)
    viewer.video!.send = (bytes) => void media.video(bytes)
    const pair = () => {
      t.host.frame(viewer.id, 'config')
      t.host.frame(viewer.id, 'key')
    }
    pair()
    await until(() => link.pictures > 0)
    line.delay = control
    t.host.say(viewer, { ...lock, afterSeq: 4 })
    media.discardPictures()
    pair()
    await passed(500)
    expect(media.onMedia).toBe(true)
    expect(notices(t)).toEqual([{ ...lock, afterSeq: 4 }])
    const shown = frames(t).slice(2)
    expect(shown.map((p) => p.seq)).toEqual(control === 10 ? [5, 6] : [3, 4, 5, 6])
    for (const { seq, kind } of shown) {
      if (kind === 'key') t.session.control({ type: 'video.ack', seq })
    }
    await passed(control)
    expect(viewer.acked).toEqual([4, 6])
  })

  it('keeps clipboard negotiation on the replacement control route', async () => {
    const t = await relayed(6000, { clipboard: true })
    await passed(6000)
    expect(t.host.shared).toEqual([true, true])
    expect(t.of('clip').every(({ message }) => !message.open)).toBe(true)
  })

  async function limitedClip() {
    const arrivals: [number, number][] = []
    const transport = (peer: () => StreamMux): StreamMuxTransport => {
      let free = 0
      return {
        sendJson: async (message) => {
          if (message.type === 'lane.credit') setTimeout(() => peer().handleJson(message), RTT / 2)
          else peer().handleJson(message)
        },
        sendBytes: async (id, bytes, start) => {
          if (start && !start()) return
          const now = performance.now()
          free = Math.max(free, now) + streamFrameBytes(bytes.length) / 250
          setTimeout(() => peer().handleBytes(id, bytes), RTT / 2 + Math.ceil(free - now))
        },
      }
    }
    const client: StreamMux = new StreamMux({ role: 'initiator', transport: transport(() => host) })
    const host: StreamMux = new StreamMux({
      role: 'responder',
      transport: transport(() => client),
      onIncoming: (request) => void request.accept({ initWindow: CLIP_WINDOW }),
    })
    onTestFinished(() => {
      client.close()
      host.close()
    })
    const viewer = await client.openStream(
      { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel: 'rd/clip' },
      { initWindow: CLIP_WINDOW },
    )
    return { viewer, sender: host.getStream(viewer.id)!, arrivals, client, host }
  }

  const note: FileOffer = { kind: 'files', names: ['note.txt'], count: 1, total: 4 }
  const token = 'a'.repeat(32)

  async function movingImages(clicks = 1, relayLink?: Awaited<ReturnType<typeof limitedClip>>) {
    const received: Uint8Array[] = []
    const pasted: string[] = []
    const panel = { active: true, say: vi.fn() }
    const png = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    const t = open(
      { direct: { failsAt: 50 }, p2p: { at: 3500 }, node: { at: 500 } },
      { clipboard: true },
      true,
      {
        onClip: (event) => viewer.lane(event, (id, data) => t.session.writeClip(id, data)),
        onControl: (message) => {
          if (message.type === 'clipboard.image') viewer.imageStatus(message.status, message.id)
          if (message.type === 'clipboard.files') viewer.fileStatus(message)
        },
      },
    )
    t.host.images = true
    t.host.files = !!relayLink
    t.host.sound = true
    const files = vi.fn<PageFileCall>(async (request) => {
      if (request.op === 'inspect') return { offer: note, source: 'local' }
      if (request.op !== 'transfer' || !relayLink) return null
      const upload = !!request.source
      const alias = 'rd-clip:' + request.token + ':0'
      const stream = await relayLink.client.openStream(
        { kind: 'core', service: 'file-transfer' },
        {
          meta: upload
            ? { op: 'push-file', targetDir: alias, filename: 'note.txt', sizeBytes: 4 }
            : { op: 'pull-file', path: alias },
        },
      )
      const peer = relayLink.host.getStream(stream.id)!
      const received = new Promise<string>((resolve) =>
        (upload ? peer : stream).onData((bytes) => resolve(new TextDecoder().decode(bytes))),
      )
      await (upload ? stream : peer).write(new TextEncoder().encode('note'))
      expect(await received).toBe('note')
      return 'done'
    })
    const cancelled = vi.fn()
    const viewer = new ViewerClipboard({
      hostId: 'host',
      fileAction: (m) => t.session.control(m),
      active: () => panel.active,
      own: {
        files,
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        sequence: async () => 1,
        writeImage: async (bytes) => {
          received.push(bytes)
        },
      },
      aim: (id) => t.session.control({ type: 'clipboard.target', id }),
      send() {},
      type() {},
      say: panel.say,
    })
    onTestFinished(() => t.session.close())
    await until(() => !!t.viewers()[1]?.video)
    const old = t.viewers()[0]!
    const next = t.viewers()[1]!
    // The new picture is in flight. Finish a click 50 ms before it appears.
    for (let i = 0; i < clicks; i++) {
      if (i) await passed(1000)
      for (const action of ['down', 'up'] as const)
        t.session.control({ type: 'input', event: { kind: 'mouseButton', button: 'left', action } })
    }
    await passed(500 + RTT / 2)
    expect(frames(t)).toHaveLength(4)
    expect(t.host.controller).toBe(old.id)
    const connect = (v: typeof old, link?: typeof relayLink) => {
      const stream = v.clip!
      let target: number | undefined
      const ready = (id: number) =>
        t.host.say(v, { type: 'clipboard.files', status: 'ready', id, token })
      const peer = new ClipTransfer({
        files: { offered: (_, id) => ready(id), want: ready, cancel: (id) => cancelled(v.id, id) },
        write: async (data) => (link ? writeClipFrame(link.sender, data) : stream.send(data)),
        image: async (bytes, offer) => {
          expect(bytes).toEqual(png)
          const paste = offer.paste && target === offer.id
          if (paste) pasted.push(v.id)
          t.host.say(v, {
            type: 'clipboard.image',
            status: paste ? 'pasted' : 'stored',
            id: offer.id,
          })
        },
      })
      const read = v.control.read
      v.control.read = (message) => {
        read(message)
        if (message.type === 'clipboard.target') target = Number(message.id)
        if (message.type === 'clipboard.files' && message.action === 'done') {
          const id = Number(message.id)
          peer.filesDone(id)
          t.host.say(v, { type: 'clipboard.files', status: 'done', id })
        }
        if (message.type === 'clipboard.cancel') {
          target = undefined
          peer.cancel()
        }
      }
      if (link) {
        stream.write = link.viewer.write.bind(link.viewer)
        link.viewer.onData((data) => {
          link.viewer.consume(data.length)
          link.arrivals.push([performance.now(), data.length])
          stream.send(data, 0)
        })
        link.sender.onData((data) => {
          link.sender.consume(data.length)
          peer.read(data)
        })
      } else {
        stream.write = async (bytes) => {
          setTimeout(() => {
            if (!stream.closed) peer.read(bytes)
          }, stream.line.delay)
        }
      }
      onTestFinished(() => peer.close())
      return peer
    }
    const relay = connect(old, relayLink)
    const direct = connect(next)
    const paste = () => viewer.pasteImage(new Blob([png]))
    const notices = () =>
      t.of('clip').flatMap(({ message: m }) => (m.open === undefined ? [] : [[m.viewerId, m.open]]))
    return {
      ...t,
      old,
      next,
      relay,
      direct,
      paste,
      notices,
      received,
      pasted,
      png,
      viewer,
      panel,
      files,
      cancelled,
    }
  }

  it.each(['move', 'rollback', 'cancel'])(
    'keeps file offers, retrieval and cancellation on the input route while queued (%s)',
    async (way) => {
      const t = await movingImages(1, await limitedClip())
      t.host.samples.push(800)
      await passed(1100)
      expect(t.old.read).toContainEqual({ type: 'clipboard.cancel' })
      expect(t.viewer.filesConnected).toBe(true)
      let id = 0
      t.relay.offerFiles(note, false, (n) => {
        id = n
      })
      await passed(60)
      const prompt = t.panel.say.mock.calls.at(-1)![0]
      expect(prompt).toMatchObject({ kind: 'files', count: 1, total: 4 })
      if (way === 'cancel') prompt.cancel()
      else prompt.accept()
      t.host.say(t.next, { type: 'clipboard.files', status: 'ready', id, token: 'b'.repeat(32) })
      await passed(350)
      const actions = () => t.old.read.filter((m) => m.type === 'clipboard.files')
      if (way === 'cancel') {
        expect(t.cancelled).toHaveBeenCalledExactlyOnceWith(t.old.id, id)
        expect(t.files).not.toHaveBeenCalled()
      } else {
        expect(t.files).toHaveBeenCalledOnce()
        expect(t.files.mock.calls[0]![0]).toMatchObject({ op: 'transfer', token, offer: note })
        expect(actions()).toEqual([{ type: 'clipboard.files', id, action: 'done' }])
      }
      expect(t.notices()).toEqual([[t.old.id, true]])
      if (way === 'rollback') t.line('p2p')!.drop()
      await passed(600)
      expect(t.next.read.filter((m) => m.type === 'clipboard.files')).toEqual([])
      expect(actions()).toHaveLength(way === 'cancel' ? 0 : 1)
      expect(t.notices()).toEqual(
        way === 'rollback'
          ? [[t.old.id, true]]
          : [
              [t.old.id, true],
              [t.old.id, false],
              [t.next.id, true],
            ],
      )
      expect(t.viewer.filesConnected).toBe(true)
    },
  )

  it.each([
    ['file', 'file', 'early', 'move'],
    ['file', 'file', 'late', 'move'],
    ['file', 'image', 'early', 'move'],
    ['file', 'image', 'late', 'move'],
    ['image', 'file', 'early', 'move'],
    ['image', 'file', 'late', 'late open'],
    ['file', 'file', 'late', 'rollback'],
  ] as const)(
    'keeps queued %s then %s pastes on their original clipboard (%s second lookup, %s)',
    async (first, second, order, route) => {
      const t = await movingImages(1, await limitedClip())
      const write = vi.spyOn(t.session, 'writeClip')
      const offers = () => write.mock.calls.flatMap(([id, data]) => (data[1] === 1 ? [id] : []))
      const targets = () =>
        [t.old, t.next].flatMap((v) =>
          v.read.flatMap((m) => (m.type === 'clipboard.target' ? [v.id] : [])),
        )
      const lane = t.viewer.lane.bind(t.viewer)
      let open = () => {}
      if (route === 'late open')
        vi.spyOn(t.viewer, 'lane').mockImplementation((event, send) => {
          if (event.open) open = () => lane(event, send)
          else lane(event, send)
        })

      const a = Promise.withResolvers<FileResult>()
      const b = Promise.withResolvers<FileResult>()
      t.files.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
      const image = new File([t.png], 'pic.png', { type: 'image/png' })
      const file = new File(['note'], 'note.txt')
      const paste = (kind: string) =>
        kind === 'image'
          ? t.viewer.paste('', true, [image], image)
          : t.viewer.paste('', true, [file])
      const selection = second === 'image' ? null : { offer: note, source: 'local' }
      await passed(850)
      const one = paste(first)
      await passed(140)
      const two = paste(second)
      expect(t.files.mock.calls.map(([request]) => request.op)).toEqual(['inspect', 'inspect'])
      if (order === 'early') b.resolve(selection)
      await passed(70)
      if (route === 'rollback') t.line('p2p')!.drop()
      await passed(500)
      const stayed = route === 'rollback'
      const owner = stayed ? t.old : t.next
      expect(t.host.controller).toBe(owner.id)
      expect(t.viewer.filesConnected).toBe(route !== 'late open')
      a.resolve('cancelled')
      await one
      if (order === 'late') b.resolve(selection)
      await two
      await passed(4 * RTT)
      if (!stayed) {
        const notice = t.panel.say.mock.calls.at(-1)?.[0]
        if (notice?.kind === 'fileProgress') notice.cancel?.()
        await passed(32_000)
        expect(t.panel.say).toHaveBeenLastCalledWith(null)
        expect(offers()).toEqual([])
        expect(targets()).toEqual([])
        expect(t.pasted).toEqual([])
        expect(t.files).toHaveBeenCalledTimes(2)
        open()
        expect(t.viewer.filesConnected).toBe(true)
        t.files.mockResolvedValueOnce(selection)
        await paste(second)
        await passed(4 * RTT)
      }
      expect(offers()).toEqual([owner.id])
      expect(targets()).toEqual([owner.id])
      expect(t.pasted).toEqual(second === 'image' ? [owner.id] : [])
      expect(t.files.mock.calls.filter(([r]) => r.op === 'transfer')).toHaveLength(
        second === 'file' ? 1 : 0,
      )
      expect(t.panel.say).toHaveBeenLastCalledWith(null)
    },
  )

  it('keeps image and file IDs apart across late cancellations in both directions', async () => {
    const link = await limitedClip()
    const t = await movingImages(1, link)
    t.line('p2p')!.drop()
    await passed(RTT)

    await t.paste()
    await passed(3 * RTT)
    expect(t.pasted).toEqual([t.old.id])
    t.relay.offerFiles(note, false, (id) => expect(id).toBe(2))
    await writeClipFrame(link.viewer, clipFrame(4, 1))
    await passed(RTT)
    const prompt = t.panel.say.mock.calls.at(-1)![0]
    expect(prompt.kind).toBe('files')
    prompt.accept()
    await passed(4 * RTT)

    expect(t.relay.offer(t.png)).toBe(4)
    await passed(2 * RTT)
    expect(t.received).toEqual([t.png])
    expect(await t.viewer.pasteFiles()).toBe(true)
    await writeClipFrame(link.sender, clipFrame(4, 4))
    await passed(4 * RTT)
    expect(t.old.read.filter((m) => m.type === 'clipboard.target')).toEqual([
      { type: 'clipboard.target', id: 1 },
      { type: 'clipboard.target', id: 3 },
    ])
    expect(t.old.read.filter((m) => m.type === 'clipboard.files')).toEqual([
      { type: 'clipboard.files', id: 2, action: 'done' },
      { type: 'clipboard.files', id: 3, action: 'done' },
    ])
    expect(t.cancelled).not.toHaveBeenCalled()
    expect(t.panel.say).toHaveBeenLastCalledWith(null)
  })

  it.each(['click', 'continuous clicks', 'rollback'])(
    'keeps images on the input route while a better picture is visible (%s)',
    async (way) => {
      const t = await movingImages(way === 'continuous clicks' ? 30 : 1)
      const { old, next } = t
      expect(t.notices()).toEqual([[old.id, true]])
      await t.paste()
      t.host.say(next, { type: 'clipboard.image', status: 'stored', id: 1 })
      t.direct.offer(t.png)
      await passed(60)
      if (way === 'rollback') t.line('p2p')!.drop()
      await passed(160)
      expect(t.pasted).toEqual([old.id])
      expect(
        t
          .of('control')
          .map(({ message }) => message.message)
          .filter((m) => m.type === 'clipboard.image'),
      ).toEqual([{ type: 'clipboard.image', status: 'pasted', id: 1 }])
      t.relay.offer(t.png)
      await passed(180)
      expect(t.received).toEqual([t.png])
      expect(t.of('clip').filter(({ message }) => message.viewerId === next.id)).toEqual([])
      expect(old.read.filter((m) => m.type === 'clipboard.target')).toEqual([
        { type: 'clipboard.target', id: 1 },
      ])
      expect(old.read.some((m) => m.type === 'clipboard.cancel')).toBe(false)
      if (way === 'rollback') {
        expect(t.notices()).toEqual([[old.id, true]])
        expect(t.host.controller).toBe(old.id)
        return
      }
      // Start a paste whose WANT will arrive only after the old route has been withdrawn.
      if (way === 'click') await passed(550)
      const received = vi.spyOn(t.direct, 'read')
      await t.paste()
      await until(() => old.read.some((m) => m.type === 'clipboard.cancel'))
      expect(t.notices()).toEqual([[old.id, true]])
      t.session.control({ type: 'clipboard.target', id: 99 })
      await t.session.writeClip(old.id, clipFrame(2, 99))
      await passed(400)
      await expect(t.session.writeClip(old.id, clipFrame(2, 99))).rejects.toThrow()
      expect(old.read).not.toContainEqual({ type: 'clipboard.target', id: 99 })
      expect(old.read.filter((m) => m.type === 'clipboard.cancel')).toHaveLength(1)
      expect(received).not.toHaveBeenCalled()
      expect(t.notices()).toEqual([
        [old.id, true],
        [old.id, false],
        [next.id, true],
      ])
      expect(t.pasted).toEqual([old.id])
      await t.paste()
      await passed(300)
      expect(t.pasted).toEqual([old.id, next.id])
    },
  )

  it.each(['move', 'rollback', 'display', 'takeover', 'pause'])(
    'delivers keys in order when switching routes (1.%#)',
    async (way) => {
      const t = await movingImages()
      t.host.samples.push(800)
      await until(() => t.old.read.some((m) => m.type === 'clipboard.cancel'))
      const target = { type: 'clipboard.target', id: 99 } as const
      const key = { type: 'input', event: { kind: 'key', code: 'Enter', action: 'press' } } as const
      t.session.control(target)
      t.session.control(key)
      if (way === 'rollback') t.line('p2p')!.drop()
      if (way === 'display') t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
      if (way === 'takeover') t.host.taken('another')
      if (way === 'pause') t.session.control({ type: 'video.pause', paused: true })
      await passed(2_000)
      const messages = (viewer: typeof t.old) =>
        viewer.read.filter(
          (m) => m.type === 'clipboard.target' || (m.type === 'input' && m.event.kind === 'key'),
        )
      expect(messages(t.old)).toEqual(way === 'rollback' ? [target, key] : [])
      expect(messages(t.next)).toEqual(way === 'move' ? [target, key] : [])
    },
  )

  it('waits for the image on the original control route after a failed handover', async () => {
    const t = await sharing(true, true, true)
    const old = t.viewers()[0]!
    t.type('ControlLeft', 'down')
    await t.move()
    t.type('ControlLeft', 'up')
    await until(() => old.read.some((m) => m.type === 'clipboard.cancel'))
    const png = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    await t.viewer.pasteImage(new Blob([png]))
    t.type('Enter')
    t.line('direct')!.drop()
    await until(() =>
      old.read.some(
        (m) => m.type === 'input' && m.event.kind === 'key' && m.event.code === 'Enter',
      ),
    )
    expect(old.read).toContainEqual({ type: 'clipboard.target', id: 1 })
    expect(t.keys).not.toContain('Enter')
    await passed(1_000)
    expect(t.pastes).toEqual(['image'])
    expect(t.keys.slice(-2)).toEqual(['KeyV', 'Enter'])
    expect(t.lives()).toHaveLength(1)
  })

  it('withdraws queued image content before reading up the old input route', async () => {
    const t = await movingImages()
    const stream = t.old.clip!
    const write = stream.write
    const release = Promise.withResolvers<void>()
    const sent: number[] = []
    let blocked = false
    stream.write = async (data: Uint8Array, options?: { dequeue?(): boolean }) => {
      if (data[1] === 3) {
        blocked = true
        await release.promise
      }
      if (options?.dequeue && !options.dequeue()) return
      sent.push(data[1]!)
      await write(data)
    }
    await t.paste()
    await until(() => blocked)
    await until(() => t.old.read.some((m) => m.type === 'clipboard.cancel'))
    release.resolve()
    await passed(400)
    expect(sent).toEqual([1, 4])
    expect(t.pasted).toEqual([])
    expect(t.next.read.some((m) => m.type === 'clipboard.target')).toBe(false)
    expect(t.old.read.slice(-2).map((m) => m.type)).toEqual(['clipboard.cancel', 'session.ping'])
  })

  it.each(['view', 'pause', 'select', 'replacement'])(
    'withholds the paste marker when the input route loses its target (%s)',
    async (change) => {
      const t = await movingImages()
      if (change === 'view') t.session.control({ type: 'session.setMode', mode: 'view' })
      if (change === 'pause') t.session.control({ type: 'video.pause', paused: true })
      if (change === 'select') t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
      if (change === 'replacement') {
        t.host.say(t.next, {
          type: 'displays.changed',
          activeDisplayIndex: 0,
          displays: [{ ...t.host.displays[0]!, id: 2 }],
        })
        await passed(RTT)
      }
      t.session.control({ type: 'clipboard.target', id: 42 })
      await passed(RTT)
      expect(t.old.read.some((m) => m.type === 'clipboard.target')).toBe(false)
    },
  )

  type Images = Awaited<ReturnType<typeof movingImages>>

  async function steadyImages() {
    const t = await movingImages()
    t.line('p2p')!.drop()
    await passed(RTT)
    return t
  }

  async function splitContent(t: Images) {
    const stream = t.old.clip!
    const send = stream.send.bind(stream)
    let tail: Uint8Array | undefined
    stream.send = (bytes) => {
      if (bytes[1] !== 3) return send(bytes)
      stream.send = send
      const half = bytes.length / 2
      tail = bytes.subarray(half)
      send(bytes.subarray(0, half), 0)
    }
    t.relay.offer(t.png)
    await until(() => !!tail)
    await passed(1)
    expect(t.of('clip').at(-1)?.message.data).toEqual(
      clipFrame(3, 2, 0, t.png).slice(0, tail!.length),
    )
    return () => send(tail!, 0)
  }

  function interrupt(t: Images, change: string) {
    t.panel.active = false
    const { session, host, old } = t
    const displays = [...host.displays, { ...host.displays[0]!, index: 1, id: 2, primary: false }]
    if (change === 'pause') session.control({ type: 'video.pause', paused: true })
    if (change === 'view') {
      session.control({ type: 'session.setMode', mode: 'view' })
      host.taken('other')
    }
    if (change === 'select') session.control({ type: 'session.selectDisplay', displayIndex: 1 })
    return async () => {
      if (change === 'pause') session.control({ type: 'video.pause', paused: false })
      if (change === 'view') session.control({ type: 'session.takeOver' })
      if (change === 'select') {
        host.say(old, { type: 'displays.changed', activeDisplayIndex: 1, displays })
        await passed(RTT)
        session.control({ type: 'session.selectDisplay', displayIndex: 0 })
        host.say(old, { type: 'displays.changed', activeDisplayIndex: 0, displays })
      }
      await passed(RTT)
      t.panel.active = true
    }
  }

  async function checkBothWays(t: Images, peer: ClipTransfer, id: string, target = 1) {
    expect(t.viewer.connected).toBe(true)
    expect(t.received).toEqual([])
    peer.offer(t.png)
    await passed(2 * RTT)
    expect(t.received).toEqual([t.png])
    await t.paste()
    await passed(3 * RTT)
    expect(t.pasted).toEqual([id])
    expect(t.host.viewers.get(id)!.read).toContainEqual({ type: 'clipboard.target', id: target })
  }

  it.each(['pause', 'view', 'select'])(
    'keeps the decoder aligned across %s halfway through image content',
    async (change) => {
      const t = await steadyImages()
      const finish = await splitContent(t)
      const write = vi.spyOn(t.old.clip!, 'write')
      const resume = interrupt(t, change)
      finish()
      await passed(RTT)
      expect(write.mock.calls.map(([bytes]) => bytes)).toEqual([clipFrame(4, 2)])
      await resume()
      await checkBothWays(t, t.relay, t.old.id)
      expect(t.notices()).toEqual([[t.old.id, true]])
    },
  )

  it.each(['pause', 'view', 'select'])(
    'delivers a WANT already on its way from the window during %s',
    async (change) => {
      const t = await steadyImages()
      const write = t.session.writeClip.bind(t.session)
      const gate = Promise.withResolvers<void>()
      const pending = vi.spyOn(t.session, 'writeClip').mockImplementationOnce(async (id, bytes) => {
        await gate.promise
        return write(id, bytes)
      })
      const sent = vi.spyOn(t.old.clip!, 'write')
      t.relay.offer(t.png)
      await until(() => pending.mock.calls.length > 0)
      expect(pending.mock.calls[0]).toEqual([t.old.id, clipFrame(2, 2)])
      const resume = interrupt(t, change)
      gate.resolve()
      await passed(2 * RTT)
      expect(sent.mock.calls[0]?.[0]).toEqual(clipFrame(2, 2))
      expect(t.viewer.connected).toBe(true)
      await resume()
      await checkBothWays(t, t.relay, t.old.id)
      expect(t.notices()).toEqual([[t.old.id, true]])
    },
  )

  it('clears visible image progress on a receipt during display selection', async () => {
    const t = await steadyImages()
    const send = t.old.control.send.bind(t.old.control)
    t.old.control.send = (bytes) => send(bytes, 550)
    await t.paste()
    await passed(550)
    expect(t.panel.say).toHaveBeenLastCalledWith({
      kind: 'progress',
      percent: 100,
      cancel: expect.any(Function),
    })
    t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
    await passed(250)
    expect(t.panel.say).toHaveBeenLastCalledWith(null)
    expect(t.pasted).toEqual([t.old.id])
  })

  it.each(['drop', 'pause', 'move'])(
    'keeps both image directions usable across a credit split during handover (%s)',
    async (outcome) => {
      const link = await limitedClip()
      const t = await movingImages(1, link)
      const began = performance.now()
      const large = new Uint8Array(1024 * 1024)
      large.set(t.png)
      t.relay.offer(large)
      await passed(1049)
      expect(t.panel.say).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'progress' }))
      await passed(11)
      if (outcome === 'drop') t.line('p2p')!.drop()
      if (outcome === 'pause') t.session.control({ type: 'video.pause', paused: true })
      await passed(39)
      expect(t.old.read).not.toContainEqual({ type: 'clipboard.cancel' })
      await passed(1)
      expect(t.old.read).toContainEqual({ type: 'clipboard.cancel' })
      await passed(300)
      if (outcome === 'pause') t.session.control({ type: 'video.pause', paused: false })
      const moved = outcome === 'move'
      // Credit splits the last content frame across the old route's ping reply at 1150 ms.
      const [head, tail, cancel] = link.arrivals.slice(-3)
      expect([head![1], tail![1], cancel![1]]).toEqual([448, 7632, 16])
      expect(head![0] - began).toBeGreaterThan(1100)
      expect(head![0] - began).toBeLessThan(1150)
      expect(tail![0] - began).toBeGreaterThan(1150)
      expect(t.viewer.connected).toBe(true)
      expect(t.panel.say).toHaveBeenLastCalledWith(null)
      await checkBothWays(t, moved ? t.direct : t.relay, moved ? t.next.id : t.old.id)
      expect(t.notices()).toEqual(
        moved
          ? [
              [t.old.id, true],
              [t.old.id, false],
              [t.next.id, true],
            ]
          : [[t.old.id, true]],
      )
    },
  )

  it.each(['receipt', 'no receipt'])(
    'stores a paste during the input queue without leaving progress on the new route (%s)',
    async (reply) => {
      const t = await movingImages()
      t.host.samples.push(800)
      await passed(1100)
      expect(t.old.read).toContainEqual({ type: 'clipboard.cancel' })
      const say = t.host.say.bind(t.host)
      const stored = vi.spyOn(t.host, 'say').mockImplementation((v, message) => {
        if (reply === 'no receipt' && v === t.old && message.type === 'clipboard.image') return
        say(v, message)
      })
      const received = vi.spyOn(t.direct, 'read')
      await t.paste()
      await passed(550)
      expect(stored).toHaveBeenCalledWith(t.old, {
        type: 'clipboard.image',
        status: 'stored',
        id: 1,
      })
      expect(t.old.read.some((m) => m.type === 'clipboard.target')).toBe(false)
      expect(t.notices()).toEqual([[t.old.id, true]])
      expect(t.panel.say).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: reply === 'receipt' ? 'stored' : 'progress',
        }),
      )
      await passed(400)
      expect(t.panel.say).toHaveBeenLastCalledWith(null)
      expect(t.next.read.filter((m) => m.type === 'clipboard.target')).toEqual([
        { type: 'clipboard.target', id: 1 },
      ])
      expect(received).not.toHaveBeenCalled()
      await checkBothWays(t, t.direct, t.next.id, 3)
    },
  )

  it('reports an actual close on the old image stream only once while input queues', async () => {
    const t = await movingImages()
    await passed(1060)
    expect(t.notices()).toEqual([[t.old.id, true]])
    t.old.clip!.end()
    expect(t.viewer.connected).toBe(false)
    await passed(300)
    expect(t.notices()).toEqual([
      [t.old.id, true],
      [t.old.id, false],
      [t.next.id, true],
    ])
    await checkBothWays(t, t.direct, t.next.id)
  })

  it('keeps the old half frame out of the new decoder after switching control', async () => {
    const t = await movingImages()
    const finish = await splitContent(t)
    await until(() => t.notices().length === 3)
    const before = t.of('clip').length
    finish()
    await passed(1)
    expect(t.of('clip')).toHaveLength(before)
    await checkBothWays(t, t.direct, t.next.id)
    expect(t.notices()).toEqual([
      [t.old.id, true],
      [t.old.id, false],
      [t.next.id, true],
    ])
  })

  it('waits until it answers steadily, and never leaves a gap in the picture', async () => {
    const t = await relayed(6_000)
    const [node] = t.viewers()
    for (let i = 0; i < 60; i++) {
      for (const viewer of t.viewers()) {
        if (viewer.video && viewer.sent >= 2) t.host.frame(viewer.id)
      }
      await passed(100)
    }
    const punched = t.viewers()[1]!
    expect(t.lives()).toHaveLength(2)
    expect(t.lives()[1]).toMatch(/^p2p at /)
    const shown = frames(t)
    expect(shown.map((packet) => packet.seq)).toEqual(shown.map((_, i) => i + 1))
    const texts = shown.map((packet) => new TextDecoder().decode(packet.payload))
    const first = texts.findIndex((text) => text.startsWith(punched.id))
    expect(shown[first]!.kind).toBe('config')
    expect(shown[first + 1]!.kind).toBe('key')
    expect(texts.slice(0, first).every((text) => text.startsWith(node!.id))).toBe(true)
    expect(texts.slice(first)).toEqual(texts.slice(first).map((_, i) => `${punched.id} ${i + 1}`))
    expect(node!.closed).toBe(true)
    expect(t.of('closed')).toEqual([])
    expect(t.log.at(-1)).toMatch(
      /^moved from rd-relay to p2p \(picture in \d+ ms, control in \d+ ms\)$/,
    )
  })

  it('answers each viewer for its own frames alone', async () => {
    const t = await relayed(3_500)
    for (const { seq } of frames(t)) t.session.control({ type: 'video.ack', seq })
    await passed(5_000)
    const [node, punched] = t.viewers()
    t.session.control({ type: 'video.ack', seq: 2 })
    for (const { seq } of frames(t).slice(2)) t.session.control({ type: 'video.ack', seq })
    await passed(100)
    expect(node!.acked).toEqual([1, 2])
    expect(punched!.acked).toEqual([1, 2])
  })

  it('passes on what the host says of the new viewer, under the id the window knows', async () => {
    const t = await relayed(3_500)
    await passed(5_000)
    const [node, punched] = t.viewers()
    t.host.ready(punched!, 'jpeg')
    await passed(100)
    const heard = t
      .of('control')
      .flatMap(({ message: { message } }) => (message.type === 'session.ready' ? [message] : []))
    const known = { viewerId: node!.id, mode: 'control', activeController: { viewerId: node!.id } }
    for (const message of heard) expect(message).toMatchObject(known)
    expect(heard.at(-1)!.codec).toBe('jpeg')
    const ready = t.of('control').filter(({ message }) => message.message.type === 'session.ready')
    expect(ready.at(-1)!.message.sourceViewerId).toBe(punched!.id)
  })

  it('discards old display input queued during handover and preserves releases', async () => {
    const t = await relayed(3_500)
    t.line('node')!.delay = 4 * RTT
    await until(() =>
      frames(t).some((p) => new TextDecoder().decode(p.payload) === `${t.viewers()[1]?.id} 2`),
    )
    const next = t.viewers()[1]!
    t.type('Enter', 'down')
    t.type('Enter', 'up')
    t.session.control({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'down' },
    })
    t.session.control({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'old', paste: true })
    t.session.control({ type: 'input.releaseAll' })
    t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
    t.host.say(next, { type: 'displays.changed', activeDisplayIndex: 1, displays: [] })
    await passed(RTT)
    t.type('KeyB')
    t.type('KeyC')
    await passed(2_000)
    expect(t.host.controller).toBe(next.id)
    expect(next.read.some((m) => m.type === 'clipboard')).toBe(false)
    expect(next.read.filter((m) => m.type === 'input' || m.type === 'input.releaseAll')).toEqual([
      { type: 'input', event: { kind: 'key', code: 'Enter', action: 'up' } },
      { type: 'input.releaseAll' },
      { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'press' } },
      { type: 'input', event: { kind: 'key', code: 'KeyC', action: 'press' } },
    ])
  })

  const pointer = (t: ReturnType<typeof open>) => ({
    move: (x: number) =>
      t.session.control({ type: 'input', event: { kind: 'mouseMove', x, y: 0.5 } }),
    wheel: (deltaY: number) =>
      t.session.control({ type: 'input', event: { kind: 'wheel', deltaX: 0, deltaY } }),
  })
  /** What a viewer's host read of the pointer, and what ends its turn on a target. */
  const pointed = (viewer: { read: RemoteDesktopViewerToHostControl[] }) =>
    viewer.read.flatMap((m): (string | number)[] => {
      if (m.type === 'input.releaseAll' || m.type === 'session.selectDisplay') return [m.type]
      if (m.type !== 'input') return []
      if (m.event.kind === 'mouseMove') return [m.event.x]
      return m.event.kind === 'wheel' ? [`wheel ${m.event.deltaY}`] : []
    })

  it.each(['session.selectDisplay', 'input.releaseAll'] as const)(
    'has the last move on a slow line read before %s and never after it',
    async (end) => {
      const t = await relayed(60_000)
      const { move, wheel } = pointer(t)
      const viewer = t.viewers()[0]!
      // The line takes each message, and has no room for a move after it until later.
      const write = viewer.control.write.bind(viewer.control)
      const room = Promise.withResolvers<void>()
      viewer.control.write = async (bytes) => {
        await write(bytes)
        await room.promise
      }
      for (const x of [0.1, 0.2, 0.3]) move(x)
      wheel(3)
      for (const x of [0.4, 0.5]) move(x)
      await passed(RTT)
      expect(pointed(viewer)).toEqual([0.1, 0.3, 'wheel 3'])

      if (end === 'input.releaseAll') t.session.control({ type: end })
      else t.session.control({ type: end, displayIndex: 1 })
      room.resolve()
      await passed(1_000)
      const old = [0.1, 0.3, 'wheel 3', 0.5, end]
      expect(pointed(viewer)).toEqual(old)

      if (end === 'session.selectDisplay')
        t.host.say(viewer, { type: 'displays.changed', activeDisplayIndex: 1, displays: [] })
      await passed(RTT)
      move(0.6)
      wheel(6)
      await passed(RTT)
      expect(pointed(viewer)).toEqual([...old, 0.6, 'wheel 6'])
    },
  )

  it('keeps a move and a turn of the wheel made during a handover off the next display', async () => {
    const t = await relayed(3_500)
    const { move, wheel } = pointer(t)
    t.line('node')!.delay = 4 * RTT
    await until(() =>
      frames(t).some((p) => new TextDecoder().decode(p.payload) === `${t.viewers()[1]?.id} 2`),
    )
    const [old, next] = t.viewers()
    move(0.1)
    wheel(1)
    t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
    t.host.say(next!, { type: 'displays.changed', activeDisplayIndex: 1, displays: [] })
    await passed(RTT)
    move(0.2)
    wheel(2)
    await passed(2_000)
    expect(t.host.controller).toBe(next!.id)
    expect(pointed(old!)).toEqual(['session.selectDisplay'])
    expect(pointed(next!)).toEqual(['session.selectDisplay', 0.2, 'wheel 2'])
  })

  async function privacyRelay(but?: 'dark') {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 3_500, but }, node: { at: 500 } })
    t.host.privacy = true
    await until(() => t.lives().length === 1)
    return t
  }

  it('only listens with the advertised capability and follows a completed route change', async () => {
    const t = await privacyRelay()
    const first = t.viewers()[0]!
    t.session.listen(true)
    await passed(200)
    expect(t.host.listeners).toHaveLength(0)
    t.host.sound = true
    t.host.ready(first)
    await passed(300)
    expect(t.host.listeners.map((l) => l.id)).toEqual([first.id])
    await passed(5000)
    expect(t.host.listeners.map((l) => l.id)).toEqual(t.viewers().map((v) => v.id))
    expect(t.host.listeners[0]!.stream.closed).toBe(true)
    expect(t.host.listeners[1]!.stream.closed).toBe(false)
    t.session.listen(false)
    expect(t.host.listeners[1]!.stream.closed).toBe(true)
    expect(t.viewers()[1]!.closed).toBe(false)
  })

  it.each(['before', 'between', 'trial', 'late', 'unchanged', 'fallback'])(
    'follows local mute changes on the listening route (%s)',
    async (when) => {
      // Exercise the renderer with a silent player, without importing DOM types into the host.
      const { ViewerSound } = await vi.importActual<{
        ViewerSound: new (
          id: string,
          play: () => { push(): void; close(): void },
          web: boolean,
          preference: (id: string, value: boolean | null, mute?: true) => Promise<boolean>,
        ) => {
          attach(handle: RemoteDesktopBinaryViewerHandle | null): void
          available(on: boolean): void
          output(capabilities: string[]): void
          control(on: boolean): void
          receive(message: MuteStatus): void
          moved(): void
        }
      }>('@renderer/features/remote-desktop/viewer-sound')
      let wanted = true
      const audio = new ViewerSound(
        'host',
        () => ({ push() {}, close() {} }),
        false,
        async (_id, value, mute) => {
          if (!mute) return true
          if (value !== null) wanted = value
          return wanted
        },
      )
      const states: MuteStatus[] = []
      const t = open(
        { direct: { failsAt: 50 }, p2p: { at: 3500 }, node: { at: 500 } },
        { mode: 'control' },
        true,
        {
          onControl(message) {
            if (message.type !== 'audio.mute.state') return
            states.push(message)
            audio.receive(message)
          },
        },
      )
      t.host.sound = true
      onTestFinished(() => {
        audio.attach(null)
        t.session.close()
      })
      audio.attach({
        listen: (on, id) => t.session.listen(on, id),
        send: (message) => t.session.control(message),
        onMessage: () => () => {},
        close() {},
      })
      audio.available(true)
      audio.output(['audio.listen', 'audio.mute'])
      audio.control(true)
      await until(() => t.host.listeners.length === 1)
      const first = t.viewers()[0]!
      const old = t.session['announced']!
      const off = { type: 'audio.mute.state', state: 'off', requested: false } as const
      const local = { ...off, state: 'local' } as const
      const mute = { type: 'audio.mute', on: true }
      t.type('KeyA', 'down')
      t.host.say(first, off)
      await until(() => first.read.some((m) => m.type === 'audio.mute'))
      t.host.say(first, { ...off, state: 'on', requested: true })
      if (when === 'before') t.host.say(first, local)
      await passed(RTT)
      expect(frames(t)).toHaveLength(2)
      await until(() => frames(t).length === 4)
      const next = t.viewers()[1]!
      expect(t.host.listeners.map((l) => l.id)).toEqual([first.id])
      if (when === 'between') t.host.say(first, local)
      if (when === 'trial') t.host.say(next, local)
      await passed(RTT)
      if (when === 'fallback') {
        t.line('p2p')!.drop()
        await passed(500)
        t.host.say(first, local)
      }
      t.type('KeyA', 'up')
      if (when !== 'fallback') {
        await until(() => t.host.listeners.length === 2)
        audio.moved()
        // An already decoded callback may run after the old stream has closed.
        if (when === 'late') t.session['fromHost'](old, local)
        t.host.say(next, off)
      }
      await passed(3 * RTT)
      const changed = when === 'before' || when === 'between' || when === 'fallback'
      expect(states.filter((m) => m.state === 'local')).toEqual(changed ? [local] : [])
      expect(wanted).toBe(!changed)
      expect(first.read.filter((m) => m.type === 'audio.mute')).toEqual([mute])
      expect(next.read.filter((m) => m.type === 'audio.mute')).toEqual(changed ? [] : [mute])
    },
  )

  it('moves privacy reports to the new picture without replaying a request', async () => {
    const t = await privacyRelay()
    const node = t.viewers()[0]!
    const request = { type: 'session.setPrivacy', on: true } as const
    const old = { type: 'privacy.changed', state: 'failed', removable: false } as const
    const current = { type: 'privacy.changed', state: 'on', removable: true } as const
    const reports = () =>
      t
        .of('control')
        .flatMap(({ message: { message } }) =>
          message.type === 'privacy.changed' ? [message] : [],
        )
    t.session.control(request)
    t.host.say(node, old)
    await passed(200)
    expect(reports()).toEqual([old])
    await passed(5_000)
    const punched = t.viewers()[1]!
    expect(t.host.controller).toBe(punched.id)
    t.host.say(punched, current)
    await passed(100)
    expect(reports()).toEqual([old, current])
    expect(node.read.filter((m) => m.type === 'session.setPrivacy')).toEqual([request])
    expect(punched.read.some((m) => m.type === 'session.setPrivacy')).toBe(false)
  })

  it('holds a privacy report sent after ready until the new route has a picture', async () => {
    const t = await privacyRelay('dark')
    const request = { type: 'session.setPrivacy', on: true } as const
    t.session.control(request)
    await until(() => !!t.viewers()[1]?.video)
    const [node, punched] = t.viewers()
    const current = { type: 'privacy.changed', state: 'on', removable: false } as const
    const ready = { type: 'session.ready', capabilities: ['privacy.screen'] }
    const reports = () =>
      t
        .of('control')
        .map(({ message }) => message.message)
        .filter((m) => m.type === 'session.ready' || m.type === 'privacy.changed')

    t.host.say(punched!, current)
    await passed(RTT)
    expect(punched!.sent).toBe(0)
    expect(reports()).toMatchObject([ready])

    t.host.frame(punched!.id, 'config')
    t.host.frame(punched!.id, 'key')
    await until(() => t.lives().length === 2)
    await passed(RTT)
    expect(t.host.controller).toBe(punched!.id)
    expect(reports()).toMatchObject([ready, ready, current])
    expect(node!.read.filter((m) => m.type === 'session.setPrivacy')).toEqual([request])
    expect(punched!.read.some((m) => m.type === 'session.setPrivacy')).toBe(false)
  })

  it('keeps every key in order and in one viewer, whichever holds the control', async () => {
    const t = await relayed(3_500)
    t.line('node')!.delay = 4 * RTT
    const typed: string[] = []
    for (let i = 0; i < 200; i++) {
      t.type(`Key${i}`)
      typed.push(`Key${i} press`)
      await passed(25)
    }
    await passed(1_000)
    expect(t.lives()).toHaveLength(2)
    expect(t.host.typed).toEqual(typed)
    expect(t.host.controller).toBe(t.viewers()[1]!.id)
    // The window never hears that one of its own viewers took the control from the other.
    const modes = t
      .of('control')
      .flatMap(({ message: { message } }) =>
        message.type === 'mode.changed' ? [message.mode] : [],
      )
    expect(modes).toEqual(['control'])
  })

  it('keeps a zoom gesture on the same control connection through its end', async () => {
    const t = await relayed(3_500)
    const zoom = (phase: 'begin' | 'end') =>
      t.session.control({ type: 'input', event: { kind: 'zoom', phase, amount: 0 } })
    zoom('begin')
    await passed(10_000)
    const [node, punched] = t.viewers()
    expect(t.host.controller).toBe(node!.id)
    zoom('end')
    await passed(1_000)
    expect(t.host.controller).toBe(punched!.id)
  })

  it('does not move the control while a key is held', async () => {
    const t = await relayed(3_500)
    t.type('ShiftLeft', 'down')
    await passed(10_000)
    const [node, punched] = t.viewers()
    expect(t.host.controller).toBe(node!.id)
    expect(punched!.closed || node!.closed).toBe(false)
    t.type('ShiftLeft', 'up')
    await passed(1_000)
    expect(t.host.controller).toBe(punched!.id)
    expect(t.host.typed).toEqual(['ShiftLeft down', 'ShiftLeft up'])
    expect(node!.closed).toBe(true)
  })

  it('leaves the control with somebody else who took it', async () => {
    const t = await relayed(3_500)
    t.type('ShiftLeft', 'down')
    await passed(3_000)
    t.host.taken('another')
    await passed(100)
    t.type('ShiftLeft', 'up')
    await passed(3_000)
    expect(t.lives()).toHaveLength(2)
    expect(t.host.controller).toBe('another')
    const last = t
      .of('control')
      .findLast(({ message: { message } }) => message.type === 'mode.changed')
    expect(last!.message.message).toMatchObject({
      mode: 'view',
      activeController: { viewerId: 'another' },
    })
  })

  it.each([
    ['does not answer steadily', 'silent'],
    ['brings no picture', 'dark'],
  ] as const)('stays when the other way %s, and tries less and less often', async (_name, but) => {
    const t = await relayed(3_500, {}, but)
    await passed(1_500_000)
    expect(t.lives()).toHaveLength(1)
    expect(t.of('closed')).toEqual([])
    const waits = t.log.slice(1).map((line) => Number(/next try in (\d+) s$/.exec(line)?.[1]))
    expect(waits.slice(0, 6)).toEqual([30, 60, 120, 300, 300, 300])
    expect(t.host.controller).toBe(t.viewers()[0]!.id)
  })

  it('reports the lost controller while the new way is still opening', async () => {
    const t = await relayed(3_500)
    await until(() => t.viewers().length === 2)
    t.line('node')!.drop()
    await passed(5_000)
    expect(t.of('closed')[0]?.message).toMatchObject({
      routeKind: 'rd-relay',
      transportDropped: true,
    })
    expect(t.of('phase').at(-1)?.message.viewerId).toBe(t.viewers()[0]!.id)
    expect(t.lives()).toHaveLength(1)
    expect(t.host.controller).toBeNull()
  })

  it.each(['same display', 'reused index'])(
    'opens the moved display on a new way and checks its identity (%s)',
    async (scenario) => {
      const t = await relayed(3_500)
      const node = t.viewers()[0]!
      const a = t.host.displays[0]!
      const b = { ...a, id: 2, index: 1 }
      const c = { ...a, id: 3, index: 1 }
      t.session.control({ type: 'session.selectDisplay', displayIndex: 1 })
      const changed = (activeDisplayIndex: number, displays: typeof t.host.displays) =>
        t.host.say(node, { type: 'displays.changed', activeDisplayIndex, displays })
      changed(1, [a, b])
      node.displayIndex = 2
      const moved = [a, c, { ...b, index: 2 }]
      changed(2, moved)
      t.host.frame(node.id, 'key')
      const replaced = scenario === 'reused index'
      t.host.displays = replaced ? [a, b, { ...c, index: 2 }] : moved
      await passed(5_000)
      const next = t.viewers()[1]!
      expect.soft(next.displayIndex).toBe(2)
      expect(next.closed).toBe(replaced)
      expect(t.host.controller).toBe(replaced ? node.id : next.id)
      expect(frames(t).at(-1)!.displayIndex).toBe(2)
      expect(t.lives()).toHaveLength(replaced ? 1 : 2)
    },
  )

  it('never replays clicks from another display on a failed handover', async () => {
    const t = await relayed(3_500)
    const node = t.viewers()[0]!
    t.line('node')!.delay = 4 * RTT
    await until(() => frames(t).length === 4)
    const next = t.viewers()[1]!
    const other = { ...t.host.displays[0]!, id: 2 }
    t.host.say(next, { type: 'displays.changed', activeDisplayIndex: 0, displays: [other] })
    t.host.frame(next.id, 'key')
    await passed(RTT)
    const click = {
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'down' },
    } as const
    t.session.control(click)
    t.session.control({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'other', paste: true })
    t.line('p2p')!.drop()
    await passed(5_000)
    expect.soft(node.read.filter((m) => m.type === 'input' || m.type === 'clipboard')).toEqual([])
    const reports = t.of('control').map(({ message }) => message.message)
    expect(reports.findLast((m) => m.type === 'displays.changed')).toMatchObject({
      activeDisplayIndex: 0,
      displays: [{ id: 1 }],
    })
    t.host.frame(node.id, 'key')
    await passed(500)
    t.session.control(click)
    await passed(500)
    expect(node.read.filter((m) => m.type === 'input')).toEqual([click])
  })

  it('lets a fresh paste use the original clipboard after a failed handover', async () => {
    const t = open(
      { direct: { failsAt: 50 }, p2p: { at: 3500 }, node: { at: 500 } },
      { clipboard: true },
    )
    t.host.images = true
    await until(() => frames(t).length === 4)
    const node = t.viewers()[0]!
    t.line('p2p')!.drop()
    await passed(4000)
    expect(
      t
        .of('clip')
        .filter(({ message }) => message.viewerId === node.id)
        .map(({ message }) => message.open),
    ).toEqual([true])
    expect(node.read).toContainEqual({ type: 'clipboard.cancel' })
    await expect(t.session.writeClip(node.id, new Uint8Array(16))).resolves.toBeUndefined()
  })

  it('goes back when the new way breaks before it has the control', async () => {
    const t = await relayed(3_500)
    const texts = () => frames(t).map((packet) => new TextDecoder().decode(packet.payload))
    await until(() => texts().includes(`${t.viewers()[1]?.id} 2`))
    t.type('KeyA')
    t.line('p2p')!.drop()
    await passed(4_000)
    t.type('KeyB')
    const [node] = t.viewers()
    for (const kind of ['config', 'key'] as const) t.host.frame(node!.id, kind)
    await passed(1_000)
    expect(t.of('closed')).toEqual([])
    expect(t.host.typed).toEqual(['KeyA press', 'KeyB press'])
    expect(frames(t).at(-1)!.kind).toBe('key')
    expect(node!.read).toContainEqual({ type: 'video.pause', paused: false })
  })

  it.each(['before', 'after'])(
    'ends with a goodbye to its other viewer, %s the picture moved',
    async (when) => {
      const t = await relayed(3_500)
      const shows = (i: number) =>
        frames(t).some((p) => new TextDecoder().decode(p.payload).startsWith(t.viewers()[i]!.id))
      await until(() => t.viewers().length === 2 && shows(when === 'after' ? 1 : 0))
      const other = t.viewers()[when === 'after' ? 0 : 1]!
      expect(t.lives()).toHaveLength(1)
      t.host.say(other, {
        type: 'session.closed',
        viewerId: other.id,
        reason: 'host_disconnected',
      })
      await passed(RTT)
      expect(t.of('control').at(-1)!.message.message).toEqual({
        type: 'session.closed',
        viewerId: t.viewers()[0]!.id,
        reason: 'host_disconnected',
      })
      expect(t.of('closed')).toEqual([])
      expect(t.ended()).toBe(1)
    },
  )

  it('stays where it is when only the new viewer lost its helper', async () => {
    const t = await relayed(3_500, {}, 'dark')
    await until(() => t.viewers().length === 2)
    const other = t.viewers()[1]!
    t.host.say(other, { type: 'session.closed', viewerId: other.id, reason: 'plugin_stopped' })
    await passed(10_000)
    expect(t.lives()).toHaveLength(1)
    expect(t.ended()).toBe(0)
  })

  it('does not look for a better way while the window is hidden', async () => {
    const t = await relayed(3_500)
    t.line('p2p')!.silent = true
    await passed(3_000)
    const before = t.tried.length
    t.session.control({ type: 'video.pause', paused: true })
    await passed(600_000)
    expect(t.tried).toHaveLength(before)
    t.session.control({ type: 'video.pause', paused: false })
    await passed(100)
    expect(t.tried.length).toBeGreaterThan(before)
  })

  it.each(['shown', 'closed'])(
    'waits to try P2P when hidden again during a direct retry (then %s)',
    async (when) => {
      const plan: Plan = { node: { at: 0 } }
      const t = open(plan)
      await until(() => t.lives().length === 1)
      const before = t.tried.length
      t.session.control({ type: 'video.pause', paused: true })
      plan.direct = null
      plan.p2p = { at: 0 }
      await passed(30_000)
      expect(t.tried).toHaveLength(before)

      t.session.control({ type: 'video.pause', paused: false })
      await passed(RTT)
      expect(t.ways().slice(before)).toEqual(['direct'])
      const direct = t.tried.at(-1)!
      expect(direct.signal.aborted).toBe(false)
      t.session.control({ type: 'video.pause', paused: true })
      await passed(3_000)
      expect(direct.signal.aborted).toBe(true)
      expect(t.ways().slice(before)).toEqual(['direct'])

      if (when === 'closed') t.session.close()
      t.session.control({ type: 'video.pause', paused: false })
      await passed(5_000)
      if (when === 'shown') {
        expect(t.ways().slice(before)).toEqual(['direct', 'p2p'])
        expect(t.lives()[1]).toMatch(/^p2p at /)
        t.session.close()
      } else {
        expect(t.ways().slice(before)).toEqual(['direct'])
      }
      expect(t.ended()).toBe(1)
      expect(t.tried.every(({ signal }) => signal.aborted)).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  describe('when nobody sees the picture', () => {
    /** The viewers the host sends a picture to: those that opened one and were not paused. */
    const streaming = (t: Awaited<ReturnType<typeof relayed>>): string[] =>
      t
        .viewers()
        .filter(({ closed, video, read }) => {
          const paused = read.findLast((message) => message.type === 'video.pause')?.paused
          return !closed && video && !paused
        })
        .map(({ id }) => id)

    it.each([
      ['before the better way is through', 6_000, 0],
      ['between its steady answers', 3_900, 1_000],
    ])('has the host send none once hidden %s', async (_, at, after) => {
      const t = await relayed(at)
      await passed(after)
      expect(t.viewers()).toHaveLength(1)
      t.session.control({ type: 'video.pause', paused: true })
      await passed(30_000)
      expect(streaming(t)).toEqual([])
      expect(t.lives()).toHaveLength(1)
    })

    it('goes on with the move once shown again', async () => {
      const t = await relayed(6_000)
      t.session.control({ type: 'video.pause', paused: true })
      await passed(30_000)
      expect(t.viewers()).toHaveLength(1)
      t.session.control({ type: 'video.pause', paused: false })
      await passed(5_000)
      const [node, punched] = t.viewers()
      expect(t.lives()).toHaveLength(2)
      expect(t.lives()[1]).toMatch(/^p2p at /)
      expect(node!.closed).toBe(true)
      expect(streaming(t)).toEqual([punched!.id])
      expect(t.host.controller).toBe(punched!.id)
      const before = frames(t).length
      t.host.frame(punched!.id)
      await passed(RTT)
      expect(frames(t)).toHaveLength(before + 1)
    })
  })

  it('leaves a punch that dropped just now alone for a while', async () => {
    const t = await relayed(300, { avoidP2p: true, lastRoute: 'rd-relay' })
    await passed(290_000)
    expect(t.lives()).toHaveLength(1)
    await passed(20_000)
    expect(t.lives()).toHaveLength(2)
  })
})

describe('a picture that ends', () => {
  it.each(['p2p', 'node'] as const)('tells the window that its line broke: %s', async (way) => {
    const t = open({ direct: { failsAt: 50 }, [way]: { at: 500 } })
    await passed(40_000)
    t.line(way)!.drop()
    expect(t.of('closed').map(({ message }) => message)).toEqual([
      { type: 'closed', transportDropped: true, routeKind: ROUTES[way] },
    ])
    expect(t.ended()).toBe(1)
    expect(t.log.at(-1)).toMatch(/ dropped after \d+ s$/)
  })

  it('says no more than the host did when the host ended it', async () => {
    const t = open({ direct: { at: 0 } })
    await passed(1_000)
    const [viewer] = t.viewers()
    t.host.say(viewer!, {
      type: 'session.closed',
      viewerId: viewer!.id,
      reason: 'kicked_by_owner',
    })
    await passed(100)
    t.line('direct')!.drop()
    expect(t.of('control').at(-1)!.message.message).toMatchObject({ reason: 'kicked_by_owner' })
    expect(t.of('closed')).toEqual([])
    expect(t.ended()).toBe(1)
  })

  it.each(['p2p', 'direct'] as const)(
    'takes the reason from the closed streams when a goodbye got lost: %s',
    async (way) => {
      const t = open({ direct: { failsAt: 50 }, [way]: { at: 500 } })
      await passed(5_000)
      const [viewer] = t.viewers()
      // As every host words it so far. Either stream may close first.
      const error = { code: 'unavailable', message: 'Closed: host_disconnected' } as const
      viewer!.video!.end(error)
      viewer!.control.end(error)
      expect(t.of('control').at(-1)!.message.message).toEqual({
        type: 'session.closed',
        viewerId: viewer!.id,
        reason: 'host_disconnected',
      })
      expect(t.of('closed')).toEqual([])
      expect(t.ended()).toBe(1)
    },
  )

  it('takes streams that close for no such reason for a broken line', async () => {
    const t = open({ direct: { at: 0 } })
    await passed(1_000)
    // The host's main process is gone, and comes back.
    t.viewers()[0]!.video!.end({ code: 'unavailable', message: 'Remote desktop is unavailable' })
    expect(t.of('closed')[0]!.message).toMatchObject({ transportDropped: true })
  })

  describe('over a node, which tells alike a host that left and one whose line broke', () => {
    async function ends(left: boolean, readsReplaces = false, punched = 60_000) {
      const asked = vi.fn(async () => {
        await passing(RTT)
        return left
      })
      const plan = { direct: { failsAt: 50 }, p2p: { at: punched }, node: { at: 500 } }
      const t = open(plan, {}, true, { readsReplaces: () => readsReplaces }, asked)
      await passed(5_000)
      t.line('node')!.drop()
      return { t, asked }
    }

    it.each([
      ['ended the picture if it still answers', true, { reason: 'host_disconnected' }],
      ['lost its line if it does not', false, { transportDropped: true }],
    ])('says that it %s', async (_, left, told) => {
      const { t } = await ends(left)
      await passed(RTT)
      expect(t.of('closed').map(({ message }) => message)).toEqual([
        { type: 'closed', routeKind: 'rd-relay', ...told },
      ])
      expect(t.ended()).toBe(1)
    })

    it('leaves it to a host that turns away a viewer it ended', async () => {
      const { t, asked } = await ends(true, true)
      expect(asked).not.toHaveBeenCalled()
      expect(t.of('closed')[0]!.message).toMatchObject({ transportDropped: true })
    })

    it('has let go of everything while it asks', async () => {
      const { t } = await ends(false, false, 5_020)
      expect(t.of('closed')).toEqual([])
      expect(t.tried.every(({ signal }) => signal.aborted)).toBe(true)
      t.session.close()
      await passed(60_000)
      expect(t.lives()).toHaveLength(1)
      expect(t.ended()).toBe(1)
    })
  })

  it('ends what it opened and what it still tries with the window', async () => {
    const t = open({ direct: { failsAt: 50 }, p2p: null, node: { at: 500 } })
    await passed(4_000)
    t.session.close()
    expect(t.viewers().every((viewer) => viewer.closed)).toBe(true)
    expect(t.tried.every(({ signal }) => signal.aborted)).toBe(true)
  })
})

describe('a window that comes back', () => {
  async function back(holder: string, handsOver = false, readsReplaces = handsOver) {
    const plan: Plan = { direct: { at: 0 } }
    const known = { readsReplaces: () => readsReplaces }
    const t = open(plan, { replaces: 'rd_before' }, true, known)
    Object.assign(t.host, { controller: holder, handsOver })
    await passed(1_000)
    return t
  }

  it('takes the control back from its own last viewer, which the host still counts', async () => {
    const t = await back('rd_before')
    const [viewer] = t.viewers()
    expect(t.host.controller).toBe(viewer!.id)
    const ready = t.of('control')[0]!.message.message
    expect(ready).toMatchObject({ mode: 'control', activeController: { viewerId: viewer!.id } })
  })

  it('names that viewer, and leaves the rest to a host that hands the control over', async () => {
    const t = await back('rd_before', true)
    const [viewer] = t.viewers()
    expect(viewer).toMatchObject({ replaces: 'rd_before', mode: 'control' })
    expect(viewer!.read).toEqual([])
  })

  it('only watches when such a host says so, until the user asks for the control', async () => {
    const t = await back('rd_before', false, true)
    const [viewer] = t.viewers()
    expect(viewer!.read).toEqual([])
    expect(t.of('control')[0]!.message.message).toMatchObject({ mode: 'view' })
    t.session.control({ type: 'session.takeOver' })
    await passed(RTT)
    expect(t.host.controller).toBe(viewer!.id)
  })

  it('is over when somebody there disconnected it meanwhile', async () => {
    const t = open({ direct: { at: 0 }, p2p: { at: 500 } }, { replaces: 'rd_before' })
    t.host.refusal = {
      code: 'forbidden',
      message: 'The owner of this computer disconnected this Remote Desktop session',
      data: { reason: 'rd_owner_disconnected', errorReason: 'owner_disconnected' },
    }
    await passed(60_000)
    expect(t.sent.at(-1)!.message).toEqual({ type: 'closed', reason: 'host_disconnected' })
    expect(t.of('error')).toEqual([])
    expect(t.ended()).toBe(1)
    expect(t.ways()).toEqual(['direct'])
  })

  it('leaves it with anybody else', async () => {
    const t = await back('another')
    expect(t.host.controller).toBe('another')
    expect(t.viewers()[0]!.read).toEqual([])
    expect(t.of('control')[0]!.message.message).toMatchObject({ mode: 'view' })
  })
})

describe('choosing a separate media connection', () => {
  const media: MediaConnection = { peers: {} as MediaConnection['peers'], stun: [] }
  function watch(plan: Plan = { direct: { at: 0 } }) {
    const starts: { at: number; viewer: HostViewer }[] = []
    let back!: (reason: BackReason) => void
    let switchNow!: (route: 'direct' | 'node') => void
    vi.spyOn(HostViewer.prototype, 'openMedia').mockImplementation(function (
      this: HostViewer,
      switched: (route: 'direct' | 'node') => void,
    ) {
      starts.push({ at: performance.now(), viewer: this })
      switchNow = switched
      return new Promise<BackReason>((resolve) => {
        back = resolve
      })
    })
    const t = open(plan, {}, true, { media })
    t.host.rate = true
    return {
      ...t,
      starts,
      back: () => back('silent'),
      switchNow: (route: 'direct' | 'node' = 'direct') => switchNow(route),
    }
  }

  it.each([24, 25])(
    'keeps the same visibility, delay and retry rules on a node (%i ms)',
    async (shortest) => {
      const t = watch({ node: { at: 0 } })
      t.host.samples = [80, shortest, 50]
      t.session.control({ type: 'video.pause', paused: true })
      await passed(2500)
      const line = t.line('node')!
      expect(line.probes).toEqual([])
      line.delay = 10
      t.session.control({ type: 'video.pause', paused: false })
      await passed(1500)
      expect(line.probes).toHaveLength(3)
      expect(t.starts).toHaveLength(shortest === 25 ? 1 : 0)
      if (shortest === 25) {
        t.switchNow('node')
        expect(t.log.at(-1)).toMatch(/^switched to media \(node\) after \d+ ms$/)
        t.back()
        await passed(29_999)
        expect(t.starts).toHaveLength(1)
        await passed(1)
        expect(t.starts).toHaveLength(2)
      }
      t.session.close()
    },
  )

  it('opens media after three 2.1 s replies miss the two-second deadlines', async () => {
    const t = watch()
    t.host.samples = [2100, 2100, 2100]
    await passed(7100)
    expect(t.starts).toHaveLength(1)
    const probes = t.line('direct')!.probes
    expect(probes.map((at) => at - probes[0]!)).toEqual([0, 2200, 4400])
    expect(t.starts[0]!.at - probes[0]!).toBe(6400)
    t.session.close()
  })

  it('ignores a keepalive pong during a 300 ms control round trip', async () => {
    const t = watch()
    t.host.samples = [300, 300, 300]
    await until(() => t.of('video').length > 0)
    const line = t.line('direct')!
    await passed(5)
    line.pong()
    await passed(1500)
    expect(t.starts).toHaveLength(1)
    expect(t.starts[0]!.at - line.probes[0]!).toBe(1300)
    t.session.close()
  })

  it('ignores a late numbered reply five milliseconds into the next probe', async () => {
    const t = watch()
    t.host.samples = [2205, 300, 300]
    await passed(4000)
    expect(t.starts).toHaveLength(1)
    expect(t.starts[0]!.at - t.line('direct')!.probes[0]!).toBe(3000)
    t.session.close()
  })

  it('stops probing if the viewer closes before the first answer', async () => {
    const t = watch()
    t.host.samples = [2100]
    await until(() => !!t.line('direct')?.probes.length)
    const line = t.line('direct')!
    line.drop()
    await passed(7100)
    expect(line.probes).toHaveLength(1)
    expect(t.starts).toEqual([])
  })

  it.each([24, 25])(
    'uses the shortest of three answers (%i ms) only while visible',
    async (shortest) => {
      const t = watch()
      t.host.samples = [80, shortest, 50]
      t.session.control({ type: 'video.pause', paused: true })
      await passed(2_000)
      const line = t.line('direct')!
      expect(line.probes).toEqual([])
      line.delay = 10
      t.session.control({ type: 'video.pause', paused: false })
      await passed(1000)
      expect(line.probes.map((x) => x - line.probes[0]!)).toEqual([0, 280, 480 + shortest])
      expect(t.starts).toHaveLength(shortest === 25 ? 1 : 0)
      t.session.close()
    },
  )

  it('waits for a picture and a ready H.264 encoder with rate control', async () => {
    const t = watch({ direct: { at: 0, but: 'dark' } })
    t.host.rate = false
    await passed(1500)
    const [v] = t.viewers()
    t.host.frame(v!.id, 'key')
    await passed(1000)
    t.host.rate = true
    t.host.ready(v!, 'jpeg')
    await passed(1000)
    expect(t.line('direct')!.probes).toEqual([])
    t.host.ready(v!)
    await passed(1000)
    expect(t.starts).toHaveLength(1)
    t.session.close()
  })

  it('checks the current encoder again after a codec change during the probes', async () => {
    const t = watch()
    await until(() => !!t.line('direct')?.probes.length)
    const [v] = t.viewers()
    t.host.ready(v!, 'jpeg')
    await passed(2000)
    expect(t.starts).toEqual([])
    t.host.ready(v!)
    await passed(1500)
    expect(t.starts).toHaveLength(1)
    t.session.close()
  })

  it('backs off after failed attempts, retries stable media quickly and resets after a minute', async () => {
    const t = watch()
    await until(() => t.starts.length === 1)
    async function run(seconds: number, wait: number) {
      const n = t.starts.length
      if (seconds) t.switchNow()
      await passed(seconds * 1000)
      t.back()
      await passed(wait * 1000 - 1)
      expect(t.starts).toHaveLength(n)
      await passed(1)
      expect(t.starts).toHaveLength(n + 1)
    }
    await run(10, 3)
    await run(59, 3)
    await run(10, 30)
    await run(0, 60)
    await run(9, 120)
    await run(0, 300)
    await run(60, 3)
    await run(0, 30)
    t.session.close()
    t.back()
    await passed(301_000)
    expect(t.starts).toHaveLength(9)
  })

  async function hiddenWithRetries(mediaRunsFor: number, direct: Plan['direct']) {
    const plan: Plan = { node: { at: 0 } }
    const t = watch(plan)
    await until(() => t.starts.length === 1)
    // A stable media run retries in 3 s, ahead of the route. An immediate failure retries after it.
    if (mediaRunsFor) {
      t.switchNow('node')
      await passed(mediaRunsFor)
    }
    t.back()
    t.session.control({ type: 'video.pause', paused: true })
    const before = t.tried.length
    plan.direct = direct
    await passed(60_000)
    expect(t.tried).toHaveLength(before)
    expect(t.starts).toHaveLength(1)
    return t
  }

  it.each([0, 10_000])(
    'resumes both direct and media retries after hiding (media ran for %i ms)',
    async (duration) => {
      const t = await hiddenWithRetries(duration, { at: 0 })
      const before = t.tried.length
      t.session.control({ type: 'video.pause', paused: false })
      await passed(RTT)
      expect(t.ways().slice(before)).toEqual(['direct'])
      expect(t.starts).toHaveLength(2)
      expect(t.starts[1]!.viewer).toBe(t.starts[0]!.viewer)
      await passed(5_000)
      expect(t.lives()[1]).toMatch(/^lan-direct at /)
      expect(t.viewers()[0]!.closed).toBe(true)
      t.session.close()
    },
  )

  it.each(['hidden', 'retrying'])(
    'cancels both direct and media retries when closed while %s',
    async (when) => {
      const t = await hiddenWithRetries(10_000, null)
      if (when === 'retrying') {
        t.session.control({ type: 'video.pause', paused: false })
        await passed(RTT)
        expect(t.ways().at(-1)).toBe('direct')
      }
      const before = t.tried.length
      const starts = t.starts.length
      t.session.close()
      t.back()
      t.session.control({ type: 'video.pause', paused: false })
      await passed(0)
      expect(t.ended()).toBe(1)
      expect(t.tried).toHaveLength(before)
      expect(t.starts).toHaveLength(starts)
      expect(t.tried.every(({ signal }) => signal.aborted)).toBe(true)
      expect(t.starts[0]!.viewer.signal.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('closes the old viewer and tests the new route after handing over control', async () => {
    const t = watch({ direct: { failsAt: 50 }, p2p: { at: 6000 }, node: { at: 500 } })
    await passed(4000)
    expect(t.starts).toHaveLength(1)
    await passed(6500)
    const [first, second] = t.viewers()
    expect(first!.closed).toBe(true)
    expect(t.starts.map((x) => x.viewer.id)).toEqual([first!.id, second!.id])
    expect(t.host.controller).toBe(second!.id)
    t.type('KeyA')
    await passed(200)
    expect(t.host.typed).toEqual(['KeyA press'])
    t.session.close()
  })
})
