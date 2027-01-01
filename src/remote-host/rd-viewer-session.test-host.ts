import { expect, onTestFinished, vi } from 'vitest'
import { PortRequestError, type PortError } from '@shared/port-rpc'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopViewerError,
  type RemoteDesktopViewerInbound,
  type RemoteDesktopCodec,
  type RemoteDesktopFrameKind,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopMode,
  type RemoteDesktopViewerToHostControl,
  type RemoteDesktopModifier,
} from '@shared/remote-desktop'
import { RemoteDesktopComeback } from '@shared/remote-desktop-comeback'
import type { ClipEvent } from '@shared/remote-desktop-clip-lane'
import { RemoteDesktopPictureTarget } from '@shared/remote-desktop-picture'
import { ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
import { REMOTE_DESKTOP_PRIVACY_CAPABILITY } from '@shared/remote-desktop-privacy'
import type { LaneTarget } from '@shared/remote/data-lane'
import type { MuxStream } from '@shared/remote/stream-mux'
import { RemoteDesktopHostService } from '../main/remote-desktop/host-service'
import type { DataLaneRouteKind } from './data-lane'
import type { MediaConnection } from './rd-media/line'
import type { ViewerWay } from './rd-viewer-race'
import { ViewerSession } from './rd-viewer-session'
import type { ViewerLane } from './rd-viewer-lane'

export const RTT = 100

export function passing(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class Line implements ViewerLane {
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

  /** Drop this end and the host end independently. */
  separateClose(): () => void {
    const close = this.gone
    this.gone = () => {}
    return close
  }

  onData(listener: (chunk: Uint8Array) => void): void {
    this.hear = listener
    for (const chunk of this.early.splice(0)) listener(chunk)
  }

  onEnd(): void {}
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
  clip?: Stream
  sent: number
  acked: number[]
  read: RemoteDesktopViewerToHostControl[]
  closed: boolean
}

/** Grants the control to one viewer at a time, and numbers each viewer's frames from 1. */
export class Host {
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
  images = false
  files = false
  readonly shared: boolean[] = []
  sound = false
  listeners: { id: string; stream: Stream }[] = []
  /** Newer hosts give a viewer the control of the one it names, by the owner's leave. */
  handsOver = false
  /** What it answers every viewer with. */
  refusal: PortError | null = null

  open(
    stream: Stream,
    channel: string,
    meta: {
      viewerId: string
      clipboard?: boolean
      mode: RemoteDesktopMode
      replaces?: string
      displayIndex?: number
    },
  ): void {
    const id = meta.viewerId
    if (this.controlHost && this.images && (channel === 'rd/clip' || channel === 'rd/video')) {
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
            stream.gone = close
          },
          close: () => stream.end(),
        },
      )
    }
    if (channel === 'rd/clip') {
      this.viewers.get(id)!.clip = stream
      return
    }
    if (channel === 'rd/audio') {
      expect(this.viewers.get(id)?.video).toBeTruthy()
      expect(meta).toMatchObject({ viewerId: id, v: 1 })
      this.listeners.push({ id, stream })
      return
    }
    if (channel !== REMOTE_DESKTOP_CONTROL_CHANNEL) {
      const viewer = this.viewers.get(id)!
      viewer.video = stream
      const close = stream.gone
      stream.gone = () => {
        viewer.video = null
        close()
      }
      if (!stream.line.dark) for (const kind of ['config', 'key'] as const) this.frame(id, kind)
      return
    }
    this.shared.push(meta.clipboard === true)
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
      const decoder = new RemoteDesktopControlDecoder()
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
              if (stream.closed) return
              const decoded = decoder.push(data)
              if (decoded.ok)
                viewer.read.push(...(decoded.messages as RemoteDesktopViewerToHostControl[]))
              receive({ type: 'lane.data', data })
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
    if (this.images) capabilities.push('clipboard.image')
    if (this.files) capabilities.push('clipboard.files')
    if (this.sound) capabilities.push('audio.listen')
    if (this.rate) capabilities.push('video.rate')
    if (this.privacy) capabilities.push(REMOTE_DESKTOP_PRIVACY_CAPABILITY)
    this.say(viewer, {
      type: 'session.ready',
      ...(this.images ? { clipboard: true } : {}),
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
    if (message.type === 'session.setMode' && message.mode === 'control' && !this.controller)
      this.promote(viewer, true)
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
export type Plan = Partial<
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

export const ROUTES: Record<ViewerWay, DataLaneRouteKind> = {
  direct: 'lan-direct',
  p2p: 'p2p',
  relay: 'own-relay',
  node: 'rd-relay',
}

export function open(
  plan: Plan,
  params: RemoteDesktopBinaryViewerOpenParams = {},
  agreed: boolean | ((signal: AbortSignal) => Promise<boolean>) = true,
  known: {
    media?: MediaConnection
    relayed?: boolean
    punchFailed?: boolean
    readsReplaces?: () => boolean
    onControl?: (message: RemoteDesktopHostToViewerControl) => void
    onClip?: (event: ClipEvent) => void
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
      if (message.type === 'clip') known.onClip?.(message)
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
    type: (
      code: string,
      action: 'down' | 'up' | 'press' = 'press',
      modifiers?: RemoteDesktopModifier[],
    ) => session.control({ type: 'input', event: { kind: 'key', code, action, modifiers } }),
  }
}

/** Let the real host decide who controls the plugin and observe what actually reaches it. */
function connectHost(host: Host, shareClipboard: boolean) {
  const keys: string[] = []
  const buttons: string[] = []
  const wheels: number[] = []
  const zooms: string[] = []
  const actions: string[] = []
  const writes: string[] = []
  const pastes: string[] = []
  let held = 'already on the host'
  const state = {
    version: '1.0.0',
    hardwareEncoder: true,
    permissions: { screenRecording: true, accessibility: true },
    displays: host.displays,
    capabilities: ['input.zoom'],
  }
  const none = () => () => {}
  const service = new RemoteDesktopHostService({
    supported: true,
    platform: 'win32',
    program: '/mock/bin',
    getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true, shareClipboard }),
    isScreenLocked: async () => false,
    clipboard: {
      ...(host.images
        ? {
            sequence: async () => writes.length,
            readImage: async () => null,
            writeImage: async (
              _bytes: Uint8Array,
              _signal?: AbortSignal,
              _stamp?: number | null,
              committed?: () => void,
            ) => {
              writes.push((held = 'image'))
              committed?.()
            },
          }
        : {}),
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
          if (event.kind === 'mouseButton') buttons.push(event.action)
          if (event.kind === 'wheel') wheels.push(event.deltaY)
          if (event.kind === 'zoom') zooms.push(event.phase)
          if (event.kind !== 'key') return
          actions.push(event.action)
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
  host.controlHost = service
  return {
    service,
    keys,
    buttons,
    wheels,
    zooms,
    actions,
    writes,
    pastes,
    copied: (text: string) => {
      held = text
    },
  }
}

/** Follow the window's same-index replacement and first-frame checks in delivery order. */
export function tryScreenInput(t: ReturnType<typeof open>): boolean {
  const target = new RemoteDesktopPictureTarget()
  let painted = false
  for (const { message } of t.sent) {
    if (message.type === 'control') {
      const m = message.message
      if (m.type !== 'session.ready' && m.type !== 'displays.changed') continue
      const index = target.report(m.activeDisplayIndex, m.displays)
      if (target.replaced(index, m.displays)) painted = false
    } else if (
      message.type === 'video' &&
      message.packet.kind === 'key' &&
      target.accepts(message.packet.displayIndex)
    ) {
      painted = true
    }
  }
  if (!painted) return false
  for (const action of ['down', 'up'] as const)
    t.session.control({ type: 'input', event: { kind: 'mouseButton', button: 'left', action } })
  t.session.control({ type: 'input', event: { kind: 'wheel', deltaX: 0, deltaY: 7 } })
  t.session.control({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'here', paste: true })
  return true
}

export async function takeFromAnotherDevice(service: RemoteDesktopHostService) {
  const caller = {
    kind: 'remote',
    deviceId: '9'.repeat(32),
    deviceName: 'Other',
    via: 'direct',
  } as const
  await service.handleRequest(caller, 'remoteDesktop.open', { mode: 'control', takeOver: true })
  const viewerId = service.getStatus().activeController!.viewerId
  return () => service.handleRequest(caller, 'remoteDesktop.close', { viewerId })
}

/** Reopen on the same host with the route, viewer and mode the window last heard about. */
export function reconnect(t: ReturnType<typeof open>) {
  const comeback = new RemoteDesktopComeback()
  let mode: RemoteDesktopMode = 'control'
  for (const { at, message } of t.sent) {
    if (message.type === 'phase' && message.phase === 'live')
      comeback.live(message.routeKind, message.viewerId, at)
    if (message.type === 'control') {
      const m = message.message
      if (m.type === 'session.ready' || m.type === 'mode.changed') mode = m.mode ?? mode
    }
    if (message.type === 'closed' && message.transportDropped) comeback.dropped(at)
  }
  const back = open({ relay: { at: 0 } }, { ...comeback.params(), mode, clipboard: true }, true, {
    readsReplaces: () => true,
  })
  back.host.controlHost = t.host.controlHost
  onTestFinished(() => back.session.close())
  return back
}

export const passed = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

export async function until(met: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !met(); i++) await passed(10)
  expect(met()).toBe(true)
}

export async function sharing(shareClipboard = true, clipboard = true, images = false) {
  const plan: Plan = { relay: { at: 0 } }
  let local = 'already here'
  const t = open(plan, { clipboard }, true, {
    onControl: (message) => {
      if (message.type === 'clipboard') void viewer.receive(message)
      if (message.type === 'clipboard.image') viewer.imageStatus(message.status, message.id)
    },
    onClip: (event) => viewer.lane(event, (id, data) => t.session.writeClip(id, data)),
  })
  t.host.images = images
  const viewer = new ViewerClipboard({
    own: {
      read: async () => (images ? { kind: 'none' } : { kind: 'text', text: local }),
      write: async (text) => {
        local = text
      },
    },
    send: (part) => t.session.control(part),
    aim: (id) => t.session.control({ type: 'clipboard.target', id }),
    type: () => {},
    say: () => {},
  })
  const plugin = connectHost(t.host, shareClipboard)
  onTestFinished(async () => {
    t.session.close()
    await plugin.service.dispose()
  })
  await until(() => t.lives().length === 1)
  expect(t.lives()[0]).toMatch(/^own-relay /)
  const messages = () => t.of('control').map(({ message }) => message.message)
  return {
    ...t,
    ...plugin,
    viewer,
    ready: () => messages().flatMap((m) => (m.type === 'session.ready' ? [m.clipboard] : [])),
    received: () => messages().flatMap((m) => (m.type === 'clipboard' ? [m.text] : [])),
    click: (action: 'down' | 'up') =>
      t.session.control({
        type: 'input',
        event: { kind: 'mouseButton', button: 'left', action },
      }),
    local: () => local,
    offer: (text: string, paste = false) => {
      local = text
      return paste ? viewer.paste(text, true) : viewer.offer()
    },
    copyOnHost: async (text: string, wait = 500) => {
      plugin.copied(text)
      t.type('KeyC', 'press', ['ctrl'])
      await passed(wait)
    },
    move: async (dark = false) => {
      plan.direct = dark ? { at: 0, but: 'dark' } : { at: 0 }
      await passed(30_000)
      if (dark) return until(() => !!t.viewers()[1]?.video)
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

export async function moving(relay = RTT / 2, direct = relay) {
  const t = await sharing()
  t.type('ControlLeft', 'down')
  await t.move()
  t.line('relay')!.delay = relay
  t.line('direct')!.delay = direct
  return t
}

/** Start a transfer with a delivered key and a copy and key still waiting for the new route. */
export async function pendingHandover(relay: number, direct: number) {
  const t = await moving(relay, direct)
  const old = t.viewers()[0]!
  const next = t.viewers()[1]!
  const holder = () => t.service.getStatus().activeController?.viewerId
  const start = performance.now()
  const at = (ms: number) => passed(start + ms - performance.now())
  const grantAt = 2 * relay + direct
  expect(next.asked).toBe('view')
  expect(holder()).toBe(old.id)
  t.type('KeyA')
  t.type('ControlLeft', 'up')
  await at(5)
  await t.offer('new')
  t.type('KeyB', 'down')
  t.type('KeyB', 'up')

  const drop = async (way: 'relay' | 'direct') => {
    t.line(way)!.drop()
    await passed(2)
    expect(t.of('closed').map(({ message }) => message)).toEqual([
      { type: 'closed', transportDropped: true, routeKind: ROUTES[way] },
    ])
    expect(t.ended()).toBe(1)
  }
  // Cut the request on the way to the host, or its reply on the way back.
  const interrupt = async (
    holding: 'relay' | 'direct',
    broken: 'relay' | 'direct',
    action: string,
  ) => {
    const granted = holding === 'direct'
    const controller = granted ? next : old
    const sentAt = granted ? grantAt : 2 * relay
    await at(sentAt + Math.min(5, direct - 2))
    expect(holder()).toBe(controller.id)
    const close =
      action === 'owner later' || action === 'held' ? controller.control.separateClose() : null
    if (action === 'owner') await t.service.demoteActiveControllerToReadOnly()
    await at(sentAt + Math.min(10, direct - 1))
    await drop(broken)
    expect(next.read.filter((m) => m.type === 'session.takeOver')).toHaveLength(granted ? 1 : 0)
    return close
  }
  const reopen = () => {
    expect(t.writes).toEqual([])
    expect(t.keys).toEqual(['ControlLeft', 'KeyA', 'ControlLeft'])
    return reconnect(t)
  }
  const check = async (
    back: ReturnType<typeof reconnect>,
    expected: 'control' | 'view' | 'other',
  ) => {
    await at(4000)
    back.type('KeyC')
    await passed(500)
    const fresh = back.viewers()[0]!
    if (expected === 'other')
      expect(t.service.getStatus().activeController?.deviceName).toBe('Other')
    else expect(holder()).toBe(expected === 'view' ? undefined : fresh.id)
    const lastMode = back
      .of('control')
      .findLast(
        ({ message: { message } }) =>
          message.type === 'session.ready' || message.type === 'mode.changed',
      )
    expect(lastMode?.message.message).toMatchObject({
      mode: expected === 'control' ? 'control' : 'view',
    })
    expect(t.writes).toEqual([])
    const keys = ['ControlLeft', 'KeyA', 'ControlLeft']
    if (expected === 'control') keys.push('KeyC')
    expect(t.keys).toEqual(keys)
    expect(t.of('closed')).toHaveLength(1)
    expect(t.ended()).toBe(1)
    for (const viewer of [old, fresh])
      expect(
        viewer.read.some((m) => m.type === 'session.takeOver' || m.type === 'session.setMode'),
      ).toBe(false)
    expect(next.replaces).toBe(old.id)
    expect(fresh.replaces).toBe(old.id)
    expect(t.lives()).toHaveLength(1)
  }
  return { ...t, old, next, holder, at, grantAt, drop, interrupt, reopen, check }
}

/** Keep sending frames and input across both round trips, then break the confirmed route. */
export async function completeHandover(relay: number, direct: number) {
  const t = await moving(relay, direct)
  const old = t.viewers()[0]!
  const next = t.viewers()[1]!
  const start = performance.now()
  const at = (ms: number) => passed(start + ms - performance.now())
  const move = (x: number) =>
    t.session.control({ type: 'input', event: { kind: 'mouseMove', x, y: 0.6 } })
  const moves = (v: Viewer) =>
    v.read.flatMap((m) => (m.type === 'input' && m.event.kind === 'mouseMove' ? [m.event.x] : []))
  move(0.1)
  t.type('KeyA')
  t.type('ControlLeft', 'up')
  await at(2)
  move(0.2)
  t.click('down')
  t.click('up')
  t.type('KeyB', 'down')
  t.type('KeyB', 'up')
  const confirmed = 2 * (relay + direct)
  for (let ms = 5; ms < confirmed; ms += 10) {
    await at(ms)
    t.host.frame(old.id)
    t.host.frame(next.id)
  }
  await at(confirmed + direct - 1)
  expect(t.keys).not.toContain('KeyB')
  await at(confirmed + direct + 1)
  expect(t.keys.slice(-2)).toEqual(['KeyB', 'KeyB'])
  t.host.frame(next.id)
  move(0.3)
  t.click('down')
  t.click('up')
  t.type('KeyD')
  await passed(RTT)
  expect(t.of('closed')).toEqual([])
  expect(t.service.getStatus().activeController?.viewerId).toBe(next.id)
  expect(t.actions).toEqual(['down', 'press', 'up', 'down', 'up', 'press'])
  expect(t.of('phase').at(-1)).toMatchObject({
    at: start + confirmed,
    message: { viewerId: next.id },
  })
  expect(moves(old)).toEqual([0.1])
  expect(moves(next)).toEqual([0.2, 0.3])
  const frames = t.of('video').map(({ message }) => message.packet.seq)
  // The original relay's config and key frame, followed by every frame on direct.
  expect(frames).toHaveLength(2 + next.sent)
  expect(frames).toEqual(frames.map((_, i) => i + 1))
  t.line('direct')!.drop()
  await passed(1)
  expect(t.of('closed')[0]?.message).toMatchObject({
    transportDropped: true,
    routeKind: 'lan-direct',
  })
  const back = reconnect(t)
  await passed(500)
  back.type('KeyE')
  await passed(200)
  return { t, next, back }
}
