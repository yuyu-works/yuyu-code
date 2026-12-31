// A Remote Desktop window against a host that answers as `host-service` does, over ways that open,
// fail and break on the test's clock.

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PortRequestError, type PortError } from '@shared/port-rpc'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopCodec,
  type RemoteDesktopFrameKind,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopMode,
  type RemoteDesktopViewerError,
  type RemoteDesktopViewerInbound,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { clipboardParts } from '@shared/remote-desktop-clipboard'
import { REMOTE_DESKTOP_PRIVACY_CAPABILITY } from '@shared/remote-desktop-privacy'
import { ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
import type { LaneTarget } from '@shared/remote/data-lane'
import type { MuxStream } from '@shared/remote/stream-mux'
import { RemoteDesktopHostService } from '../main/remote-desktop/host-service'
import type { DataLaneRouteKind } from './data-lane'
import { HostViewer, type ViewerLane } from './rd-viewer-lane'
import type { MediaConnection, BackReason } from './rd-media/line'
import type { ViewerWay } from './rd-viewer-race'
import { ViewerSession } from './rd-viewer-session'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('holds just the latest move while a control write is pending and never passes a click', async () => {
  const line = new Line(new Host(), 'lan-direct')
  const viewer = new HostViewer('test', line, {
    control: vi.fn(),
    packet: vi.fn(),
    closed: vi.fn(),
    warn: vi.fn(),
  })
  const opened = viewer.openControl(
    { mode: 'control', cursorImages: true },
    new AbortController().signal,
  )
  await vi.advanceTimersByTimeAsync(RTT)
  await opened
  const stream = line.host.viewers.get('test')!.control
  const sent: unknown[] = []
  const decoder = new RemoteDesktopControlDecoder()
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  stream.write = async (bytes) => {
    const parsed = decoder.push(bytes)
    if (parsed.ok) sent.push(...parsed.messages)
    await pending
  }
  const move = (x: number) => viewer.write({ type: 'input', event: { kind: 'mouseMove', x, y: 0 } })
  move(0)
  move(0.1)
  move(0.2)
  expect(sent).toHaveLength(1)
  viewer.write({ type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } })
  move(0.3)
  move(0.4)
  resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(sent).toMatchObject([
    { event: { x: 0 } },
    { event: { x: 0.2 } },
    { event: { action: 'down' } },
    { event: { x: 0.4 } },
  ])
  viewer.close()
})

const RTT = 100

class Line implements ViewerLane {
  closed = false
  silent = false
  /** Pictures sent on this line never arrive. */
  dark = false
  /** One way, for what its streams carry. */
  delay = RTT / 2
  readonly streams = new Set<Stream>()
  readonly welcome = { features: ['remote-desktop-media'] }
  readonly probes: number[] = []

  constructor(
    readonly host: Host,
    readonly routeKind: DataLaneRouteKind,
  ) {}

  // The data lane has no ping IDs. Any pong, including a keepalive, answers the pending question.
  pong = () => {}
  async answers(within: number): Promise<boolean> {
    this.probes.push(performance.now())
    const rtt = this.host.samples.shift() ?? RTT
    const answered = await Promise.race([
      passing(Math.min(rtt, within)).then(() => rtt <= within),
      new Promise<boolean>((resolve) => {
        this.pong = () => resolve(true)
      }),
    ])
    return answered && !this.closed && !this.silent
  }

  async openStream(target: LaneTarget, meta?: Record<string, unknown>): Promise<MuxStream> {
    await passing(RTT)
    if (this.closed) throw new PortRequestError({ code: 'unavailable', message: 'Lane closed' })
    if (this.host.refusal) throw new PortRequestError(this.host.refusal)
    const stream = new Stream(this)
    this.host.open(stream, (target as { channel: string }).channel, meta as never)
    return stream as unknown as MuxStream
  }

  drop(): void {
    this.closed = true
    for (const stream of [...this.streams]) stream.end()
  }
}

class Stream {
  closed = false
  read: (message: Record<string, unknown>) => void = () => {}
  gone: () => void = () => {}
  private readonly decoder = new RemoteDesktopControlDecoder()
  private hear: ((chunk: Uint8Array) => void) | null = null
  private readonly early: Uint8Array[] = []
  private readonly closing: ((error?: PortError) => void)[] = []

  constructor(readonly line: Line) {
    line.streams.add(this)
  }

  /** From the host to the window. */
  send(bytes: Uint8Array, delay = this.line.delay): void {
    setTimeout(() => {
      if (this.closed) return
      if (this.hear) this.hear(bytes)
      else this.early.push(bytes)
    }, delay)
  }

  onData(listener: (chunk: Uint8Array) => void): void {
    this.hear = listener
    for (const chunk of this.early.splice(0)) listener(chunk)
  }

  onClose(listener: (error?: PortError) => void): void {
    this.closing.push(listener)
  }

  async write(bytes: Uint8Array): Promise<void> {
    setTimeout(() => {
      if (this.line.closed) return
      const decoded = this.decoder.push(bytes)
      if (decoded.ok) for (const one of decoded.messages) this.read(one as never)
    }, this.line.delay)
  }

  consume(): void {}

  async cancel(): Promise<void> {
    this.end()
  }

  /** The host names a reason in `error` when it closes one. */
  end(error?: PortError): void {
    if (this.closed) return
    this.closed = true
    this.line.streams.delete(this)
    this.gone()
    for (const listener of this.closing) listener(error)
  }
}

interface Viewer {
  id: string
  mode: RemoteDesktopMode
  asked: RemoteDesktopMode
  displayIndex: number
  replaces: string | undefined
  control: Stream
  video: Stream | null
  sent: number
  acked: number[]
  read: RemoteDesktopViewerToHostControl[]
  closed: boolean
}

/** Grants the control to one viewer at a time, and numbers each viewer's frames from 1. */
class Host {
  readonly viewers = new Map<string, Viewer>()
  controlHost?: RemoteDesktopHostService
  readonly typed: string[] = []
  controller: string | null = null
  displays = [
    { id: 1, index: 0, name: 'Main', width: 64, height: 48, scaleFactor: 1, primary: true },
  ]
  samples: number[] = []
  rate = false
  privacy = false
  /** Newer hosts give a viewer the control of the one it names, by the owner's leave. */
  handsOver = false
  /** What it answers every viewer with. */
  refusal: PortError | null = null

  open(
    stream: Stream,
    channel: string,
    meta: { viewerId: string; mode: RemoteDesktopMode; replaces?: string; displayIndex?: number },
  ): void {
    const id = meta.viewerId
    if (channel !== REMOTE_DESKTOP_CONTROL_CHANNEL) {
      const viewer = this.viewers.get(id)!
      viewer.video = stream
      stream.gone = () => (viewer.video = null)
      if (!stream.line.dark) for (const kind of ['config', 'key'] as const) this.frame(id, kind)
      return
    }
    const viewer: Viewer = {
      id,
      mode: 'view',
      asked: meta.mode,
      displayIndex: meta.displayIndex ?? 0,
      replaces: meta.replaces,
      control: stream,
      video: null,
      sent: 0,
      acked: [],
      read: [],
      closed: false,
    }
    this.viewers.set(id, viewer)
    if (this.controlHost) {
      // Keep the synthetic pictures, but let the host handle the actual control stream.
      const via = stream.line.routeKind === 'lan-direct' ? 'direct' : 'relay'
      this.controlHost.connectDataLanePort(
        { deviceId: '8'.repeat(32), deviceName: 'Laptop', via, role: 'owner' },
        channel,
        meta,
        {
          send: (message) => {
            if (message.type === 'lane.data') stream.send(message.data)
            if (message.type === 'lane.ack' && !message.ok) stream.end(message.error)
          },
          onMessage: (receive) => {
            stream.write = async (data) => {
              await passing(stream.line.delay)
              if (!stream.closed) receive({ type: 'lane.data', data })
            }
          },
          onClose: (close) => {
            stream.gone = () => {
              viewer.closed = true
              close()
            }
          },
          close: () => stream.end(),
        },
      )
      return
    }
    const own = this.handsOver && !!meta.replaces && this.controller === meta.replaces
    if (meta.mode === 'control' && (own || this.controller === null)) this.promote(viewer, false)
    stream.read = (message) => this.read(viewer, message as RemoteDesktopViewerToHostControl)
    stream.gone = () => {
      viewer.closed = true
      if (this.controller === id) this.controller = null
    }
    this.ready(viewer)
  }

  /** Said at the start, and again whenever the picture is made another way. */
  ready(viewer: Viewer, codec: RemoteDesktopCodec = 'h264'): void {
    const capabilities: string[] = []
    if (this.rate) capabilities.push('video.rate')
    if (this.privacy) capabilities.push(REMOTE_DESKTOP_PRIVACY_CAPABILITY)
    this.say(viewer, {
      type: 'session.ready',
      viewerId: viewer.id,
      mode: viewer.mode,
      displays: this.displays,
      activeDisplayIndex: viewer.displayIndex,
      codec,
      hardware: true,
      width: 64,
      height: 48,
      activeController: this.holder(),
      ...(capabilities.length ? { capabilities } : {}),
    })
  }

  frame(id: string, kind: RemoteDesktopFrameKind = 'delta'): void {
    const viewer = this.viewers.get(id)!
    viewer.sent++
    viewer.video?.send(
      encodeRemoteDesktopVideoFrame({
        kind,
        displayIndex: viewer.displayIndex,
        cursorIncluded: false,
        hardwareEncoded: true,
        seq: viewer.sent,
        timestampUs: 1_000,
        width: 64,
        height: 48,
        payload: new TextEncoder().encode(`${id} ${viewer.sent}`),
      }),
    )
  }

  /** Another device takes the control. */
  taken(by: string): void {
    const previous = this.viewers.get(this.controller ?? '')
    this.controller = by
    if (!previous) return
    previous.mode = 'view'
    this.changed(previous)
  }

  say(viewer: Viewer, message: RemoteDesktopHostToViewerControl): void {
    viewer.control.send(encodeRemoteDesktopControlMessage(message as never))
  }

  private read(viewer: Viewer, message: RemoteDesktopViewerToHostControl): void {
    viewer.read.push(message)
    if (message.type === 'video.ack') viewer.acked.push(message.seq)
    if (message.type === 'session.takeOver') this.promote(viewer, true)
    if (message.type === 'session.ping') {
      const { line } = viewer.control
      line.probes.push(performance.now() - line.delay)
      const rtt = this.samples.shift() ?? 2 * line.delay
      viewer.control.send(
        encodeRemoteDesktopControlMessage({ ...message, type: 'session.pong', hostTimeMs: 0 }),
        rtt - line.delay,
      )
    }
    if (message.type === 'input' && message.event.kind === 'key') {
      const { code, action } = message.event
      if (viewer.mode === 'control') this.typed.push(`${code} ${action}`)
    }
  }

  private promote(viewer: Viewer, tell: boolean): void {
    const previous = this.viewers.get(this.controller ?? '')
    if (previous === viewer) return
    this.controller = viewer.id
    viewer.mode = 'control'
    if (previous) {
      previous.mode = 'view'
      this.changed(previous)
    }
    if (tell) this.changed(viewer)
  }

  private changed(viewer: Viewer): void {
    this.say(viewer, {
      type: 'mode.changed',
      viewerId: viewer.id,
      mode: viewer.mode,
      activeController: this.holder(),
    })
  }

  private holder() {
    return this.controller === null
      ? null
      : { viewerId: this.controller, deviceId: 'd', deviceName: 'Laptop', via: 'p2p' as const }
  }
}

/** When a way is through or fails, in milliseconds after it is tried; `null` never tells. */
type Plan = Partial<
  Record<
    ViewerWay,
    | { at: number; but?: 'silent' | 'dark' }
    | {
        failsAt: number
        relayReason?: RemoteDesktopViewerError['relayReason']
        lineBroke?: boolean
      }
    | null
  >
>

const ROUTES: Record<ViewerWay, DataLaneRouteKind> = {
  direct: 'lan-direct',
  p2p: 'p2p',
  relay: 'own-relay',
  node: 'rd-relay',
}

function passing(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function open(
  plan: Plan,
  params: RemoteDesktopBinaryViewerOpenParams = {},
  agreed: boolean | ((signal: AbortSignal) => Promise<boolean>) = true,
  known: {
    media?: MediaConnection
    relayed?: boolean
    punchFailed?: boolean
    readsReplaces?: () => boolean
    onControl?: (message: RemoteDesktopHostToViewerControl) => void
  } = {},
  hostLeft?: () => Promise<boolean>,
) {
  const host = new Host()
  const begunAt = performance.now()
  const now = (): number => Math.round(performance.now() - begunAt)
  const sent: { at: number; message: RemoteDesktopViewerInbound }[] = []
  const tried: { at: number; way: ViewerWay; signal: AbortSignal; line: Line | null }[] = []
  const contacted: number[] = []
  const log: string[] = []
  let ended = 0
  const session = new ViewerSession({
    relayed: false,
    punchFailed: false,
    readsReplaces: () => false,
    ...known,
    params: { mode: 'control', ...params },
    consent: {
      given: async () => agreed === true,
      ask: async (nodeName, signal) => {
        sent.push({ at: now(), message: { type: 'rd-consent', nodeName } })
        return typeof agreed === 'function' ? agreed(signal) : agreed
      },
    },
    connect: async (way, { signal, allowed, reached }) => {
      const attempt = { at: now(), way, signal, line: null as Line | null }
      tried.push(attempt)
      if (way === 'node') {
        const allow = await allowed('Bluebird', signal)
        if (!allow || signal.aborted) throw new Error('Not allowed')
        contacted.push(now())
      }
      const step = plan[way] === undefined ? { failsAt: 0 } : plan[way]
      const givenUp = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true })
      })
      givenUp.catch(() => {})
      const takes = (ms: number): Promise<unknown> => Promise.race([passing(ms), givenUp])
      if (step === null) return givenUp
      if ('failsAt' in step) {
        if (step.failsAt > 0) await takes(step.failsAt)
        throw new PortRequestError({
          code: 'restricted',
          message: 'to 192.0.2.7 port 4711',
          data: {
            officialRelayRestricted: true,
            p2pReason: way === 'p2p' ? 'timeout' : undefined,
            relayReason: step.relayReason,
            lineBroke: step.lineBroke,
          },
        })
      }
      if (way === 'node') {
        await takes(step.at / 2)
        reached('host there')
        await takes(step.at / 2)
      } else await takes(step.at)
      attempt.line = new Line(host, ROUTES[way])
      if (step.but) attempt.line[step.but] = true
      const node = { nodeName: 'Bluebird', ...(hostLeft ? { hostLeft } : {}) }
      return { lane: attempt.line, ...(way === 'node' ? node : {}) }
    },
    send: (message) => {
      sent.push({ at: now(), message })
      if (message.type === 'control') known.onControl?.(message.message)
    },
    ended: () => ended++,
    log: (line) => log.push(line),
    warn: (message) => log.push(message),
  })
  const of = <T extends RemoteDesktopViewerInbound['type']>(type: T) =>
    sent.flatMap(({ at, message }) =>
      message.type === type
        ? [{ at, message: message as Extract<RemoteDesktopViewerInbound, { type: T }> }]
        : [],
    )
  return {
    host,
    session,
    sent,
    of,
    tried,
    contacted,
    log,
    ended: () => ended,
    ways: () => tried.map(({ way }) => way),
    line: (way: ViewerWay) => tried.findLast((one) => one.way === way)?.line ?? null,
    lives: () =>
      of('phase').flatMap(({ at, message }) =>
        message.phase === 'live' ? [`${message.routeKind} at ${at}`] : [],
      ),
    viewers: () => [...host.viewers.values()],
    type: (code: string, action: 'down' | 'up' | 'press' = 'press') =>
      session.control({ type: 'input', event: { kind: 'key', code, action } }),
  }
}

const passed = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

async function until(met: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !met(); i++) await passed(10)
  expect(met()).toBe(true)
}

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
  async function sharing(shareClipboard = true, clipboard = true) {
    const plan: Plan = { relay: { at: 0 } }
    let local = 'already here'
    const t = open(plan, { clipboard }, true, {
      onControl: (message) => {
        if (message.type === 'clipboard') void viewer.receive(message)
      },
    })
    const viewer = new ViewerClipboard({
      own: {
        read: async () => ({ kind: 'text', text: local }),
        write: async (text) => {
          local = text
        },
      },
      send: (part) => t.session.control(part),
      type: () => {},
      say: () => {},
    })
    const keys: string[] = []
    const writes: string[] = []
    const pastes: string[] = []
    let held = 'already on the host'
    const state = {
      version: '1.0.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: t.host.displays,
      capabilities: [],
    }
    const none = () => () => {}
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'win32',
      program: '/mock/bin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true, shareClipboard }),
      isScreenLocked: async () => false,
      clipboard: {
        read: async () => ({ kind: 'text', text: held }),
        write: async (text) => {
          writes.push(text)
          held = text
        },
      },
      bridge: {
        runState: { state: 'running' },
        state,
        onStateChange: none,
        onRunStateChange: none,
        ensureStarted: async () => state,
        probe: async () => state,
        requestPermission: async () => state,
        openViewerStreams: async () => ({
          sendControl: async (message) => {
            if (message.type !== 'input') return
            const event = message.event
            if (event.kind !== 'key') return
            keys.push(event.code)
            if (event.code === 'KeyV') pastes.push(held)
          },
          onControl: none,
          onVideoBytes: none,
          onClose: none,
          close: async () => {},
        }),
        disconnectAll: async () => {},
        stop: async () => {},
      },
    })
    onTestFinished(async () => {
      t.session.close()
      await service.dispose()
    })
    t.host.controlHost = service
    await until(() => t.lives().length === 1)
    expect(t.lives()[0]).toMatch(/^own-relay /)
    const messages = () => t.of('control').map(({ message }) => message.message)
    return {
      ...t,
      writes,
      pastes,
      ready: () => messages().flatMap((m) => (m.type === 'session.ready' ? [m.clipboard] : [])),
      received: () => messages().flatMap((m) => (m.type === 'clipboard' ? [m.text] : [])),
      keys,
      local: () => local,
      copied: (text: string) => {
        held = text
      },
      offer: (text: string, paste = false) => {
        local = text
        return paste ? viewer.paste(text, true) : viewer.offer()
      },
      copyOnHost: async (text: string, wait = 500) => {
        held = text
        t.type('KeyC')
        await passed(wait)
      },
      move: async (dark = false) => {
        plan.direct = dark ? { at: 0, but: 'dark' } : { at: 0 }
        await passed(30_000)
        if (dark) return until(() => t.viewers()[1]?.closed === true)
        await until(() => t.of('video').length === 4)
        expect(t.lives()).toHaveLength(1)
      },
      finish: async () => {
        await until(() => t.lives().length === 2)
        expect(t.lives()[1]).toMatch(/^lan-direct /)
        await passed(500)
      },
    }
  }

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

  it.each([false, true])(
    'handles a copy sent over the relay after the picture moves (newer local copy: %s)',
    async (newer) => {
      const t = await sharing()
      t.type('ControlLeft', 'down')
      await t.move()
      // Let the host see the shortcut and read its clipboard, with its reply still in flight.
      await t.copyOnHost('from relay', RTT / 2 + 100)
      t.type('ControlLeft', 'up')
      await passed(1)
      if (newer) await t.offer('newer')
      await t.finish()
      expect(t.received()).toEqual(newer ? [] : ['from relay'])
      expect(t.writes).toEqual(newer ? ['newer'] : [])
    },
  )

  async function moving(delay = RTT / 2) {
    const t = await sharing()
    t.type('ControlLeft', 'down')
    await t.move()
    t.line('relay')!.delay = delay
    t.line('direct')!.delay = delay === 10 ? 5 : delay
    return t
  }

  it.each([10, RTT / 2])('finishes a copy on a %i ms relay after immediate keyup', async (ms) => {
    const t = await moving(ms)
    await t.copyOnHost('copy', 15)
    t.type('ControlLeft', 'up')
    await passed(50)
    t.type('KeyA')
    t.type('KeyB')
    await passed(450)
    expect(t.lives()).toHaveLength(2)
    await passed(2_000)
    expect(t.received()).toEqual(['copy'])
    expect(t.local()).toBe('copy')
    expect(t.keys.filter((code) => code !== 'ControlLeft')).toEqual(['KeyC', 'KeyA', 'KeyB'])
  })

  it('lets a menu copy finish on the second clipboard check', async () => {
    const t = await moving(10)
    t.session.control({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'up' },
    })
    t.type('ControlLeft', 'up')
    await passed(200)
    t.copied('from the menu')
    await passed(300)
    expect(t.received()).toEqual(['from the menu'])
    expect(t.lives()).toHaveLength(2)
  })

  it('moves promptly when the copy already arrived before keyup', async () => {
    const t = await moving(10)
    await t.copyOnHost('done')
    expect(t.received()).toEqual(['done'])
    t.type('ControlLeft', 'up')
    await passed(60)
    expect(t.lives()).toHaveLength(2)
    expect(t.received()).toEqual(['done'])
  })

  it('stops waiting for unchanged text without sending the baseline', async () => {
    const t = await moving(10)
    t.type('KeyC')
    t.type('ControlLeft', 'up')
    await passed(2_500)
    expect(t.lives()).toHaveLength(2)
    expect(t.received()).toEqual([])
    expect(t.local()).toBe('already here')
  })

  it.each(['close', 'pause', 'release', 'takeover'])(
    'stops waiting and ignores late clipboard text on %s',
    async (end) => {
      const t = await moving(10)
      t.type('KeyC')
      t.type('ControlLeft', 'up')
      await passed(40)
      expect(t.lives()).toHaveLength(1)
      const service = t.host.controlHost!
      t.host.say(t.viewers()[0]!, clipboardParts(0, 'late')[0]!)
      if (end === 'close') t.session.close()
      if (end === 'pause') t.session.control({ type: 'video.pause', paused: true })
      if (end === 'release') t.session.control({ type: 'input.releaseAll' })
      if (end === 'takeover') {
        await service.handleRequest(
          { kind: 'remote', deviceId: '9'.repeat(32), deviceName: 'Other', via: 'direct' },
          'remoteDesktop.open',
          { mode: 'control', takeOver: true },
        )
      }
      await passed(12)
      if (end === 'takeover' || end === 'pause') {
        t.host.say(t.viewers()[1]!, clipboardParts(1, 'no control')[0]!)
      }
      await passed(200)
      expect(t.lives()).toHaveLength(end === 'close' ? 1 : 2)
      if (end === 'takeover') expect(service.getStatus().activeController?.deviceName).toBe('Other')
      expect(t.received()).toEqual([])
      expect(t.local()).toBe('already here')
    },
  )

  describe.each(['before keyup', 'queued', 'after takeover'])('local copy %s', (when) => {
    it.each(['text', 'parts', 'paste'])('keeps the newer %s', async (kind) => {
      const t = await moving()
      const newer = kind === 'parts' ? 'newer'.repeat(2_100) : 'newer'
      const paste = kind === 'paste'
      await t.copyOnHost('from relay', RTT / 2 + 100)
      if (when === 'before keyup') await t.offer(newer, paste)
      t.type('ControlLeft', 'up')
      await passed(1)
      if (when === 'queued') await t.offer(newer, paste)
      await t.finish()
      if (when === 'after takeover') {
        await t.offer(newer, paste)
        await passed(500)
      }
      const earlier = when === 'after takeover' ? ['from relay'] : []
      expect(t.local()).toBe(newer)
      expect(t.received()).toEqual(earlier)
      expect(t.writes).toEqual([newer])
      expect(t.pastes).toEqual(paste ? [newer] : [])
      await t.copyOnHost('next')
      await vi.waitFor(() => expect(t.local()).toBe('next'))
      expect(t.received()).toEqual([...earlier, 'next'])
      expect(t.pastes).toEqual(paste ? [newer] : [])
    })
  })

  it('accepts a fresh copy on the same relay after the local text gets there', async () => {
    const t = await moving()
    await t.copyOnHost('old'.repeat(4_000), RTT / 2 + 100)
    await t.offer('newer')
    await passed(500)
    expect(t.received()).toEqual([])
    expect(t.local()).toBe('newer')
    await t.copyOnHost('fresh')
    expect(t.local()).toBe('fresh')
    t.type('ControlLeft', 'up')
    await t.finish()
    expect(t.received()).toEqual(['fresh'])
    expect(t.writes).toEqual(['newer'])
  })

  it('discards a superseded multi-part copy and long-text notice as a whole', async () => {
    const t = await moving()
    const relay = t.viewers()[0]!
    const parts = clipboardParts(20, 'x'.repeat(12_000))
    t.host.say(relay, parts[0]!)
    t.host.say(relay, { type: 'clipboard.long' })
    await t.offer('local')
    await passed(200)
    t.host.say(relay, parts[1]!)
    await passed(RTT)
    expect(t.received()).toEqual([])
    const reports = t.of('control').map(({ message }) => message.message.type)
    expect(reports).not.toContain('clipboard.long')
    expect(t.local()).toBe('local')
    t.type('ControlLeft', 'up')
    await t.finish()
  })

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

  async function privacyRelay(but?: 'dark') {
    const t = open({ direct: { failsAt: 50 }, p2p: { at: 3_500, but }, node: { at: 500 } })
    t.host.privacy = true
    await until(() => t.lives().length === 1)
    return t
  }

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

  it('goes on over the new way when the old one breaks meanwhile', async () => {
    const t = await relayed(3_500)
    await until(() => t.viewers().length === 2)
    t.line('node')!.drop()
    await passed(5_000)
    expect(t.of('closed')).toEqual([])
    expect(t.lives()).toHaveLength(2)
    expect(t.host.controller).toBe(t.viewers()[1]!.id)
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
