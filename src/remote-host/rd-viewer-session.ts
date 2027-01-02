import { ViewerAudioLane } from '@shared/remote/rd-audio-lane'
// A Remote Desktop window's session with a host, over whichever way there works. It shows the
// picture of the first way through, moves it to a better one while it runs, and tells the window
// when the picture ended. The window keeps one viewer throughout, whatever the host has.

import { PortRequestError, type PortError } from '@shared/port-rpc'
import {
  isRemoteDesktopErrorReason,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopControllerInfo,
  type RemoteDesktopDisplay,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopInputEvent,
  type RemoteDesktopMode,
  type RemoteDesktopOpenParams,
  type RemoteDesktopRouteKind,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerError,
  type RemoteDesktopViewerInbound,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { mayCopy } from '@shared/remote-desktop-clipboard'
import { remoteDesktopRefused, remoteDesktopReturnsAfter } from '@shared/remote-desktop-comeback'
import { KEEPALIVE_VERSION } from '@shared/remote/keepalive'
import type { ViewerRecovery } from './rd-viewer-recovery'
import type { DataLaneRouteKind } from './data-lane'
import type { MediaConnection } from './rd-media/line'
import { HostViewer } from './rd-viewer-lane'
import { Attempt, GIVEN_UP, WayRace, type ConnectWay, type ViewerWay } from './rd-viewer-race'

/** A better way has to answer this often in a row before anything moves there. */
const STEADY_ANSWERS = 3
const STEADY_EVERY_MS = 1_000
const STEADY_ANSWER_MS = 2_000
/** How long a better way has to bring a picture, which also shows that it carries enough. */
const TRIAL_PICTURE_MS = 4_000
/** How long direct addresses are tried for a picture that runs over a relay. */
const TRIAL_DIRECT_MS = 3_000
/** One deadline for held input and clipboard activity together. */
const HANDS_FREE_MS = 30_000
const READ_UP_MS = 1_000
/** The host checks again up to 1,500 ms after input. Allow a final read after that check. */
const COPY_WINDOW_MS = 1_600
const TAKE_OVER_MS = 3_000
/** When to look for a better way again while a relay carries the picture. */
const BETTER_AFTER_MS = [30_000, 60_000, 120_000, 300_000]
const MAX_EARLY = 128
const WAKE_ANSWER_MS = 1_500
const PREPARE_AFTER_MS = 250

const LINE_BROKE: PortError = { code: 'unavailable', message: 'Data lane closed' }

export interface ViewerConsent {
  /** Whether the user agreed to relays marked for Remote Desktop before. */
  given(): Promise<boolean>
  ask(nodeName: string, signal: AbortSignal): Promise<boolean>
}

export interface ViewerSessionOptions {
  recovery?: ViewerRecovery
  media?: MediaConnection | null
  /** Tries one way; `allowed` is asked before anything reaches a sponsor's node. */
  connect(
    way: ViewerWay,
    options: Parameters<ConnectWay>[1] & {
      allowed(nodeName: string, signal: AbortSignal): Promise<boolean>
    },
  ): ReturnType<ConnectWay>
  params: RemoteDesktopBinaryViewerOpenParams
  /** Whether the session with the host runs over a relay. */
  relayed: boolean
  /** Whether the last punch to the host came to nothing, on the network this computer is on. */
  punchFailed: boolean
  consent: ViewerConsent
  /** Whether the host gives a window that comes back what its owner allows, or turns it away. */
  readsReplaces(): boolean
  send(message: RemoteDesktopViewerInbound): void
  /** Told once, after the last message. */
  ended(): void
  log(line: string): void
  warn(message: string): void
}

interface ActiveDisplay {
  index: number
  id?: number
  displays: RemoteDesktopDisplay[]
}

function sameDisplay(a?: ActiveDisplay, b?: ActiveDisplay): boolean {
  // Hosts without IDs can still move between two index-only routes.
  return a?.index === b?.index && a?.id === b?.id
}

/** A viewer the host has for this window, and the way it came over. */
interface Carrier {
  attempt: Attempt
  viewer: HostViewer
  display?: ActiveDisplay
  hasPicture?: boolean
  canListen?: boolean
  canSetRate?: boolean
  sharesClipboard?: boolean
  testingMedia?: boolean
  /** What came before its picture is the one shown. */
  held: RemoteDesktopHostToViewerControl[]
  packets: RemoteDesktopVideoPacket[]
  afterSeq?: number
  pictured: () => void
  picture: Promise<void>
}

export function viewerRouteKind(route: DataLaneRouteKind): RemoteDesktopRouteKind {
  return route === 'official-relay' || route === 'community-relay' || route === 'main-relay'
    ? 'relay'
    : route
}

function wayOf(route: RemoteDesktopRouteKind | undefined): ViewerWay | undefined {
  if (route === 'rd-relay') return 'node'
  if (route === 'relay' || route === 'own-relay') return 'relay'
  return route === 'p2p' ? 'p2p' : route && 'direct'
}

export function viewerErrorOf(error: unknown): RemoteDesktopViewerError {
  if (error instanceof PortRequestError) {
    const data =
      error.data && typeof error.data === 'object' && !Array.isArray(error.data)
        ? (error.data as Record<string, unknown>)
        : null
    return {
      ...(data?.directReason === 'unavailable' || data?.directReason === 'failed'
        ? { directReason: data.directReason }
        : {}),
      ...(typeof data?.nodeName === 'string' ? { nodeName: data.nodeName } : {}),
      ...(typeof data?.maxStreams === 'number' ? { maxStreams: data.maxStreams } : {}),
      ...(typeof data?.relayReason === 'string'
        ? { relayReason: data.relayReason as NonNullable<RemoteDesktopViewerError['relayReason']> }
        : {}),
      code: error.code,
      message: error.message,
      ...(typeof data?.reason === 'string' ? { reason: data.reason, params: data.params } : {}),
      ...(isRemoteDesktopErrorReason(data?.errorReason) ? { errorReason: data.errorReason } : {}),
      ...(data?.officialRelayRestricted === true ? { officialRelayRestricted: true } : {}),
      ...(typeof data?.p2pReason === 'string' ? { p2pReason: data.p2pReason } : {}),
      ...(typeof data?.retryAfterMs === 'number' && data.retryAfterMs > 0
        ? { retryAfterMs: data.retryAfterMs }
        : {}),
    }
  }
  const message = error instanceof Error && error.message ? error.message : ''
  return {
    code: 'unavailable',
    message,
    ...(message === '' ? { errorReason: 'failed' } : {}),
  }
}

/** One word for the log: a message may name an address. */
function wordFor(error: unknown): string {
  if (error === GIVEN_UP) return 'given up'
  const { relayReason, p2pReason, code } = viewerErrorOf(error)
  return relayReason ?? p2pReason ?? code
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

export class ViewerSession {
  private readonly ending = new AbortController()
  private readonly race: WayRace
  private readonly beganAt = performance.now()
  /** Whose picture the window shows. */
  private shown: Carrier | null = null
  private readonly audio = new ViewerAudioLane((message) => this.options.send(message))
  private announced: Carrier | null = null
  /** Who takes the input: the one shown, but for a moment while the picture moves. */
  private hands: Carrier | null = null
  private clipOpen = false
  /** The one a move is trying out. */
  private next: Carrier | null = null
  private live = false
  private liveAt = 0
  /** The ids of this window's viewers at the host, by the first of which the window goes. */
  private readonly ids: string[] = []
  /** What a frame number of the shown viewer is short of the window's. */
  private seqBase: number | null = 0
  private lastSeq = 0
  /** The window's acknowledgements up to here are for a viewer that is gone. */
  private seqFloor = 0
  /** What the window said before any way was through. */
  private readonly early: RemoteDesktopViewerToHostControl[] = []
  /** Input that waits while the control moves. */
  private waiting: { message: RemoteDesktopViewerToHostControl; target: number }[] | null = null
  /** Keep input live until the last potential copy or clipboard transfer has settled. */
  private quietAfter = 0
  private inputTarget = 0
  private display?: ActiveDisplay
  private selectingDisplay = false
  private displayReport?: Extract<
    RemoteDesktopHostToViewerControl,
    { type: 'displays.changed' | 'session.ready' }
  >
  private modeRequest?: RemoteDesktopViewerToHostControl
  private sentView = false
  private mode: RemoteDesktopMode
  private paused = false
  private readonly pressed = new Map<string, RemoteDesktopInputEvent>()
  private readonly released = new Set<string>()
  private quietWait?: AbortController
  private readonly resumeWaiters = new Set<() => void>()
  /** The settings the window has by now, for a viewer opened later. */
  private readonly settings: RemoteDesktopOpenParams
  private sawPicture = false
  private declined = false
  private probing = false

  constructor(private readonly options: ViewerSessionOptions) {
    const { params } = options
    this.settings = { ...params }
    this.mode = params.mode ?? 'control'
    this.race = new WayRace({
      connect: (way, connect) => this.connect(way, connect),
      signal: this.ending.signal,
      fresh: params.bypassP2pBackoff === true,
      last: wayOf(params.lastRoute),
      avoidPunch: params.avoidP2p === true,
      relayed: options.relayed,
      punchFailed: options.punchFailed,
    })
    void this.race.relaysTurn.then(() => {
      const node = this.race.attempts.get('node')
      if (this.over || this.live || !(node?.trying || node?.path)) return
      this.options.send({ type: 'phase', phase: 'connecting', routeKind: 'rd-relay' })
    })
    options.recovery?.watch(this, this.ending.signal)
    void this.begin()
  }

  private get over(): boolean {
    return this.ending.signal.aborted
  }

  get showing(): boolean {
    return this.live && !this.over && !this.paused
  }

  listen(on: boolean, requestId?: number): void {
    if (!this.over) this.audio.listen(on, requestId)
  }

  online(): void {
    if (!this.live && !this.over) this.race.online()
  }

  /** Keep all streams in place while testing the picture separately from the session. */
  async probe(silent: () => void): Promise<void> {
    const from = this.shown
    if (!from || !this.showing || this.probing || this.next) return
    const { lane } = from.viewer
    if (!lane.welcome?.protocol || lane.welcome.protocol < KEEPALIVE_VERSION) return
    const seq = this.lastSeq
    const received = lane.received
    const stillQuiet = (): boolean =>
      !this.over &&
      !this.paused &&
      !this.next &&
      from === this.shown &&
      !from.viewer.closed &&
      this.lastSeq === seq &&
      lane.received === received
    this.probing = true
    // Warm only a pooled connection. Opening another viewer can displace this one at the host.
    const warm = new AbortController()
    const timer = setTimeout(() => {
      if (!stillQuiet()) return
      const way = from.attempt.way === 'direct' ? 'p2p' : 'direct'
      const signal = AbortSignal.any([warm.signal, from.viewer.signal])
      new Attempt(way, (leg, options) => this.connect(leg, options), signal, true)
    }, PREPARE_AFTER_MS)
    try {
      if (await lane.answers(WAKE_ANSWER_MS)) return
      if (!stillQuiet()) return
      lane.markDraining?.()
      silent()
      this.dropped(from)
    } finally {
      clearTimeout(timer)
      warm.abort()
      this.probing = false
    }
  }

  private get inputReady(): boolean {
    return !this.paused && this.mode === 'control' && sameDisplay(this.display, this.hands?.display)
  }

  private reportClip(carrier: Carrier, open = carrier.viewer.clip.connected): void {
    if (this.clipOpen === open) return
    this.clipOpen = open
    this.options.send(
      open ? carrier.viewer.clip.available : { type: 'clip', viewerId: carrier.viewer.id, open },
    )
  }

  async writeClip(id: string, bytes: Uint8Array): Promise<false | void> {
    const route = this.hands
    if (this.over || !route || route.viewer.id !== id) throw new Error('Clipboard route changed')
    return route.viewer.clip.write(id, bytes)
  }

  /** What the window says to the host. */
  control(message: RemoteDesktopViewerToHostControl): void {
    if (this.over) return
    if (!this.shown) {
      if (this.early.length < MAX_EARLY) this.early.push(message)
      return
    }
    switch (message.type) {
      case 'clipboard.files':
      case 'clipboard.cancel':
        return this.hands?.viewer.write(message)
      case 'clipboard.target':
        if (!this.inputReady || this.selectingDisplay) return
        break
      case 'video.ack': {
        if (message.seq <= this.seqFloor || this.seqBase === null) return
        return this.shown.viewer.write({ ...message, seq: message.seq - this.seqBase })
      }
      case 'video.requestKeyframe':
      case 'session.ping':
        return this.shown.viewer.write(message)
      case 'video.pause':
        this.paused = message.paused
        if (message.paused && this.next) {
          this.discardInput()
          this.stay('paused')
        } else if (!message.paused) {
          for (const resume of this.resumeWaiters) resume()
        }
        return this.both(message)
      case 'session.setQuality':
        this.settings.quality = message.quality
        return this.both(message)
      case 'session.selectDisplay':
        this.selectingDisplay = true
        this.displayReport = undefined
        this.inputTarget++
        this.settings.displayIndex = message.displayIndex
        // While moving, the previous route can still receive input or become visible again.
        if (this.hands !== this.shown && this.hands !== this.next) this.hands?.viewer.write(message)
        return this.both(message)
      case 'session.setLocalCursor':
        this.settings.localCursor = message.localCursor
        return this.both(message)
      case 'session.takeOver':
      case 'session.setMode':
        if (message.type === 'session.setMode' && message.mode === 'view') {
          this.settings.mode = 'view'
          this.watchOnly()
          this.sentView = true
          this.hands?.viewer.write(message)
          return this.next?.viewer.write(message)
        }
        this.settings.mode = 'control'
        this.modeRequest = message
        break
    }
    if (this.waiting) this.waiting.push({ message, target: this.inputTarget })
    else this.writeControl(message, this.inputTarget)
  }

  private watchOnly(): void {
    this.modeRequest = undefined
    this.mode = 'view'
    this.inputTarget++
    this.pressed.clear()
    this.quietWait?.abort()
  }

  private writeControl(message: RemoteDesktopViewerToHostControl, target: number | null): void {
    if (this.over) return
    // Until takeover succeeds, the input route can still be showing a different monitor.
    const { hands } = this
    const stale = !this.inputReady || target !== this.inputTarget
    if (message.type === 'input') {
      const { event } = message
      const release =
        ('action' in event && event.action === 'up') ||
        (event.kind === 'zoom' && event.phase === 'end')
      if ((stale && !release) || !this.track(event)) return
      if (hands?.sharesClipboard && !this.paused && mayCopy(event, this.pressed)) {
        this.quietAfter = performance.now() + COPY_WINDOW_MS
      }
    } else if (message.type === 'input.releaseAll') {
      this.pressed.clear()
      this.quietWait?.abort()
    } else if (message.type === 'clipboard.target') {
      if (stale) return
    } else if (message.type === 'clipboard') {
      // Sync belongs to the computer. Only an explicit paste targets a display.
      if (this.paused || this.mode === 'view' || (message.paste && stale))
        return this.reportUnsent(message)
      this.quietAfter = performance.now() + COPY_WINDOW_MS
    } else if (message.type === 'session.takeOver' || message.type === 'session.setMode') {
      if (message !== this.modeRequest) return
      this.modeRequest = undefined
    }
    hands?.viewer.write(message)
  }

  close(): void {
    this.end()
  }

  private both(message: RemoteDesktopViewerToHostControl): void {
    this.shown?.viewer.write(message)
    if (this.next !== this.shown) this.next?.viewer.write(message)
  }

  /** Remember how to end each gesture, and consume a physical up already sent at the deadline. */
  private track(event: RemoteDesktopInputEvent): boolean {
    if (event.kind !== 'key' && event.kind !== 'mouseButton' && event.kind !== 'zoom') return true
    const name = event.kind === 'key' ? event.code : event.kind === 'zoom' ? 'zoom' : event.button
    const action = event.kind === 'zoom' ? event.phase : event.action
    if (action === 'up' || action === 'end') {
      if (this.released.delete(name)) return false
      this.pressed.delete(name)
      if (!this.pressed.size) this.quietWait?.abort()
    } else if (action === 'down' || action === 'begin') {
      this.released.delete(name)
      this.pressed.set(
        name,
        event.kind === 'zoom'
          ? { kind: 'zoom', phase: 'end', amount: 0 }
          : event.kind === 'key'
            ? { kind: 'key', code: event.code, action: 'up' }
            : { kind: 'mouseButton', button: event.button, action: 'up' },
      )
    } else if (action === 'change' && this.released.has(name)) return false
    return true
  }

  private connect(way: ViewerWay, options: Parameters<ConnectWay>[1]): ReturnType<ConnectWay> {
    return this.options.connect(way, {
      ...options,
      allowed: (nodeName, signal) => this.allowed(nodeName, signal),
    })
  }

  /** Whether a sponsor's node may be used. The question waits until the punch had its time. */
  private async allowed(nodeName: string, signal: AbortSignal): Promise<boolean> {
    const { consent, params } = this.options
    if (await consent.given()) return true
    if (params.nodeDeclined) return false
    await this.race.relaysTurn
    if (signal.aborted) return false
    this.race.asking = true
    this.race.wake()
    const allowed = await consent.ask(nodeName, signal)
    this.race.asking = false
    if (!allowed) this.declined = true
    return allowed
  }

  private async begin(): Promise<void> {
    for (;;) {
      const attempt = await this.race.next()
      if (this.over) return
      if (!attempt) return this.fail(this.reason())
      // Or an earlier try of this window, whose line broke when the host had it already.
      const replaces = this.options.params.replaces ?? this.ids[0]
      const carrier = this.carrierOn(attempt)
      this.hands = carrier
      this.show(carrier)
      for (const message of this.early.splice(0)) this.control(message)
      try {
        const params = this.openParams(this.mode, replaces)
        if (this.mode === 'control' && this.options.params.takeOver === true) params.takeOver = true
        await carrier.viewer.openControl(params, this.ending.signal)
        await carrier.viewer.openVideo(this.ending.signal)
        if (carrier.viewer.closed) throw new PortRequestError(LINE_BROKE)
      } catch (error) {
        if (this.over) return
        const lineBroke = carrier.viewer.closed || wordFor(error) === 'timeout'
        carrier.viewer.close()
        if (!lineBroke || wordFor(error) === 'forbidden') return this.fail(error)
        attempt.fail(error, true)
        this.shown = this.hands = null
        continue
      }
      this.live = true
      this.announce(carrier)
      const punch = this.race.settleOn(attempt)
      if (attempt.way === 'relay' || attempt.way === 'node') void this.improve(punch)
      return
    }
  }

  /** What a viewer opens with at the host, as the window has it by now. */
  private openParams(mode: RemoteDesktopMode, replaces?: string): RemoteDesktopOpenParams {
    const { quality, codec, displayIndex, mapPrimaryModifier, localCursor } = this.settings
    return {
      mode,
      ...(replaces ? { replaces } : {}),
      ...(quality ? { quality } : {}),
      ...(codec ? { codec } : {}),
      ...(typeof displayIndex === 'number' ? { displayIndex } : {}),
      ...(typeof mapPrimaryModifier === 'boolean' ? { mapPrimaryModifier } : {}),
      ...(this.settings.clipboard === true ? { clipboard: true } : {}),
      ...(this.settings.cursorImages === true ? { cursorImages: true } : {}),
      ...(typeof localCursor === 'boolean' ? { localCursor } : {}),
    }
  }

  private carrierOn(attempt: Attempt): Carrier {
    let pictured!: () => void
    const carrier: Carrier = {
      attempt,
      viewer: new HostViewer(
        attempt.viewerId,
        attempt.path!.lane,
        {
          clip: (event) => {
            if (carrier !== this.hands) return
            if (event.open !== undefined) this.reportClip(carrier, event.open)
            else this.options.send(event)
          },
          control: (message) => this.fromHost(carrier, message),
          packet: (packet) => this.fromPicture(carrier, packet),
          closed: () => this.dropped(carrier),
          warn: (message) => this.options.warn(message),
        },
        this.options.media,
      ),
      held: [],
      packets: [],
      picture: new Promise((resolve) => (pictured = resolve)),
      pictured,
    }
    this.ids.push(attempt.viewerId)
    return carrier
  }

  /** From here on the window's picture is this one's, its frames numbered on from the last. */
  private show(carrier: Carrier): void {
    this.shown = carrier
    this.seqFloor = this.lastSeq
    this.seqBase = null
    for (const message of carrier.held.splice(0)) this.fromHost(carrier, message)
    for (const packet of carrier.packets.splice(0)) this.fromPicture(carrier, packet)
  }

  private announce(carrier: Carrier): void {
    this.announced = carrier
    this.audio.route(carrier.canListen ? (signal) => carrier.viewer.openAudio(signal) : undefined)
    const { attempt, viewer } = carrier
    this.liveAt = performance.now()
    this.options.send({
      type: 'phase',
      phase: 'live',
      routeKind: viewerRouteKind(viewer.lane.routeKind),
      viewerId: viewer.id,
      ...(attempt.path?.nodeName ? { nodeName: attempt.path.nodeName } : {}),
      ...(this.declined ? { nodeDeclined: true } : {}),
    })
    this.tryMedia(carrier)
  }

  private currentPicture(carrier: Carrier, packet: RemoteDesktopVideoPacket): boolean {
    if (carrier.afterSeq === undefined || packet.seq > carrier.afterSeq) return true
    if (packet.kind !== 'config') carrier.viewer.write({ type: 'video.ack', seq: packet.seq })
    return false
  }

  private fromPicture(carrier: Carrier, packet: RemoteDesktopVideoPacket): void {
    if (this.over || !this.currentPicture(carrier, packet)) return
    if (packet.kind === 'key' || packet.kind === 'jpeg') carrier.pictured()
    if (carrier !== this.shown) {
      if (carrier !== this.next) return
      // Only what the window can begin with is worth keeping.
      if (packet.kind === 'config') carrier.packets.length = 0
      carrier.packets.push(packet)
      return
    }
    if (this.seqBase === null) {
      if (packet.kind === 'delta') return
      this.seqBase = this.lastSeq + 1 - packet.seq
    }
    this.lastSeq = packet.seq + this.seqBase
    this.options.send({ type: 'video', packet: { ...packet, seq: this.lastSeq } })
    if (packet.kind === 'config') return
    if (!carrier.hasPicture) {
      carrier.hasPicture = true
      this.tryMedia(carrier)
    }
    if (this.sawPicture) return
    this.sawPicture = true
    this.options.log(`picture after ${this.passed()} ms over ${this.route()}; ${this.ways()}`)
  }

  private fromHost(carrier: Carrier, message: RemoteDesktopHostToViewerControl): void {
    if (this.over) return
    if (
      message.type === 'notice' &&
      message.code === 'screen_locked' &&
      message.afterSeq !== undefined
    ) {
      carrier.afterSeq = message.afterSeq
      carrier.packets = carrier.packets.filter((p) => this.currentPicture(carrier, p))
      if (carrier === this.shown) {
        const afterSeq = this.seqBase === null ? this.lastSeq : message.afterSeq + this.seqBase
        return this.toWindow({ ...message, afterSeq })
      }
    }
    // The sound stays on the old line until the control has moved as well.
    if (message.type === 'audio.mute.state') {
      if (carrier === this.announced) this.toWindow(message)
      return
    }
    // Clipboard changes follow control, which can lag behind the picture.
    if (message.type === 'clipboard.image' || message.type === 'clipboard.files') {
      if (carrier === this.hands) this.toWindow(message)
      return
    }
    if (message.type === 'clipboard' || message.type === 'clipboard.long') {
      if (carrier !== this.hands || this.mode !== 'control' || this.paused) return
      if (this.waiting?.some(({ message }) => message.type === 'clipboard')) return
      this.quietAfter = performance.now() + COPY_WINDOW_MS
      return this.toWindow(message)
    }
    if (message.type === 'mode.changed') {
      if (carrier !== this.hands && carrier !== this.shown) return
      const holder = message.activeController?.viewerId
      // Hide an internal transfer unless we return to the demoted viewer. Older hosts
      // won't send another notice when the cancelled trial closes.
      if (message.mode === 'view' && holder && this.ids.includes(holder)) {
        if (carrier !== this.hands || this.mode === 'view') return
        if (this.next) return void carrier.held.push(message)
        message = { ...message, activeController: null }
      }
      if (message.mode === 'view') {
        // A local switch to view already took effect. Its echo cannot cancel a later request.
        if (holder || this.mode !== 'view') this.watchOnly()
      } else if (this.settings.mode === 'view') return
      else this.mode = 'control'
      return this.toWindow({
        ...message,
        viewerId: this.ids[0]!,
        activeController: this.named(message.activeController),
      })
    }
    if (message.type === 'session.ready') {
      carrier.sharesClipboard = message.clipboard === true
    }
    if (message.type === 'session.ready' || message.type === 'displays.changed') {
      const index = message.activeDisplayIndex
      const id = message.displays.find((d) => d.index === index)?.id
      const previous = carrier.display
      const known = id !== undefined && Number.isSafeInteger(id) && id >= 0
      if (known || previous?.index !== index) {
        carrier.display = { index, id: known ? id : undefined, displays: message.displays }
      }
      if (carrier === this.shown) {
        if (!sameDisplay(this.display, carrier.display)) this.inputTarget++
        this.display = carrier.display
        this.settings.displayIndex = index
        this.displayReport = undefined
        // Only an explicit selection already blocks input in the window. A host replacement
        // must invalidate the painted frame immediately, even at the same display index.
        if (this.selectingDisplay && !sameDisplay(this.display, this.hands?.display)) {
          this.displayReport = message
          return
        }
        this.selectingDisplay = false
      } else if (carrier === this.hands && sameDisplay(this.display, carrier.display)) {
        this.reportDisplay()
      }
    }
    // What a person ended there is over for the window, whichever of its viewers hears of it.
    const over = message.type === 'session.closed' && !remoteDesktopReturnsAfter(message.reason)
    if (carrier !== this.shown && !over) {
      if (
        carrier === this.next ||
        (carrier === this.hands &&
          carrier.afterSeq !== undefined &&
          message.type === 'notice' &&
          (message.code === 'screen_locked' || message.code === 'screen_unlocked'))
      )
        carrier.held.push(message)
      return
    }
    switch (message.type) {
      case 'session.ready':
        return this.ready(carrier, message)
      case 'session.closed':
        this.options.log(
          `${this.route()} ended by the host after ${this.lasted()} s (${message.reason})`,
        )
        this.toWindow({ ...message, viewerId: this.ids[0]! })
        return this.end()
      default:
        this.toWindow(message)
    }
  }

  /** The window enables input as soon as it accepts the new display. */
  private reportDisplay(): void {
    const message = this.displayReport
    if (!message) return
    this.selectingDisplay = false
    this.displayReport = undefined
    if (message.type === 'session.ready') this.ready(this.shown!, { ...message, mode: this.mode })
    else this.toWindow(message)
  }

  private ready(
    carrier: Carrier,
    message: Extract<RemoteDesktopHostToViewerControl, { type: 'session.ready' }>,
  ): void {
    const canListen =
      Array.isArray(message.capabilities) && message.capabilities.includes('audio.listen')
    if (canListen !== carrier.canListen && carrier === this.announced)
      this.audio.route(canListen ? (signal) => carrier.viewer.openAudio(signal) : undefined)
    carrier.canListen = canListen
    const couldSetRate = carrier.canSetRate
    carrier.canSetRate =
      message.codec === 'h264' &&
      Array.isArray(message.capabilities) &&
      message.capabilities.includes('video.rate')
    if (!couldSetRate) this.tryMedia(carrier)
    const { replaces } = this.options.params
    const holder = message.activeController?.viewerId
    // One that only brings the picture so far says nothing about the window's control.
    let mode = this.mode
    if (carrier === this.hands && this.settings.mode !== 'view' && message.mode) mode = message.mode
    // The host has not noticed yet that an earlier viewer of this window lost its line. A newer one
    // hands the control over by itself, unless its owner only lets this window watch.
    const own = !!holder && (holder === replaces || this.ids.includes(holder))
    if (this.mode === 'control' && mode === 'view' && own && !this.options.readsReplaces()) {
      carrier.viewer.write({ type: 'session.takeOver' })
      mode = 'control'
    }
    this.mode = mode
    this.options.send({
      type: 'control',
      sourceViewerId: carrier.viewer.id,
      message: {
        ...message,
        viewerId: this.ids[0]!,
        mode,
        activeController:
          mode === 'control' && message.activeController
            ? { ...message.activeController, viewerId: this.ids[0]! }
            : this.named(message.activeController ?? null),
      },
    })
  }

  private tryMedia(carrier: Carrier): void {
    if (
      !this.live ||
      this.next ||
      carrier !== this.shown ||
      !carrier.hasPicture ||
      !carrier.canSetRate ||
      !carrier.viewer.supportsMedia ||
      carrier.testingMedia
    )
      return
    carrier.testingMedia = true
    void this.runMedia(carrier).finally(() => {
      carrier.testingMedia = false
    })
  }

  private async runMedia(carrier: Carrier): Promise<void> {
    const { viewer } = carrier
    const current = () =>
      !viewer.closed && !this.over && this.shown === carrier && carrier.canSetRate
    let shortest = Infinity
    for (let i = 0; i < 3; i++) {
      if (i) await sleep(200, viewer.signal)
      if (this.paused) await this.watched(viewer.signal)
      if (!current()) return
      const before = performance.now()
      // Only a matching reply can prove this route is fast. A timeout counts as slow.
      const answered = await viewer.readUp(STEADY_ANSWER_MS)
      if (!current()) return
      if (answered) shortest = Math.min(shortest, performance.now() - before)
    }
    if (shortest < 25) return

    let shortRuns = 0
    let failures = 0
    while (current()) {
      if (this.paused) await this.watched(viewer.signal)
      if (!current()) return
      const began = performance.now()
      let switched: number | undefined
      const reason = await viewer.openMedia((path) => {
        switched = performance.now()
        this.options.log(`switched to media (${path}) after ${Math.round(switched - began)} ms`)
      })
      if (!current()) return
      const ran = switched === undefined ? 0 : performance.now() - switched
      if (ran >= 60_000) {
        shortRuns = 0
        failures = 0
      } else shortRuns++
      const wait =
        ran >= 10_000 && shortRuns < 3
          ? 3000
          : BETTER_AFTER_MS[Math.min(failures++, BETTER_AFTER_MS.length - 1)]!
      this.options.log(
        `back from media (${reason}) after ${Math.floor(ran / 1000)} s, next try in ${wait / 1000} s`,
      )
      await sleep(wait, viewer.signal)
    }
  }

  private named(
    controller: RemoteDesktopControllerInfo | null,
  ): RemoteDesktopControllerInfo | null {
    if (!controller || !this.ids.includes(controller.viewerId)) return controller
    return { ...controller, viewerId: this.ids[0]! }
  }

  private toWindow(message: RemoteDesktopHostToViewerControl): void {
    this.options.send({ type: 'control', message })
  }

  /** Looks for a better way while a relay carries the picture, less and less often. */
  private async improve(punch: Attempt | null): Promise<void> {
    const { signal } = this.ending
    let n = 0
    let found = punch
    if (this.options.params.avoidP2p) {
      punch?.giveUp()
      found = null
      n = BETTER_AFTER_MS.length - 1
    }
    while (!this.over) {
      const failure = found ? await this.moveTo(found) : 'not tried yet'
      if (this.over || !failure) return
      found?.giveUp()
      const wait = BETTER_AFTER_MS[Math.min(n++, BETTER_AFTER_MS.length - 1)]!
      this.options.log(
        `still over ${this.route()} (better way: ${failure}); next try in ${wait / 1000} s`,
      )
      await sleep(wait, signal)
      await this.watched(signal)
      if (!this.over) found = await this.better()
    }
  }

  /** Media retries belong to one viewer, but the search for a better route spans the session. */
  private async watched(signal: AbortSignal): Promise<void> {
    while (this.paused && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          signal.removeEventListener('abort', done)
          this.resumeWaiters.delete(done)
          resolve()
        }
        this.resumeWaiters.add(done)
        signal.addEventListener('abort', done, { once: true })
      })
    }
  }

  private async better(): Promise<Attempt> {
    const { signal } = this.ending
    const connect: ConnectWay = (way, options) => this.connect(way, options)
    const direct = new Attempt('direct', connect, signal, true)
    await Promise.race([direct.settled, sleep(TRIAL_DIRECT_MS, signal)])
    if (direct.path) return direct
    direct.giveUp()
    if (this.paused) await this.watched(signal)
    if (signal.aborted) return direct
    return new Attempt('p2p', connect, signal, true)
  }

  /** Moves the picture and then the control to a better way, or says why it stays. */
  private async moveTo(attempt: Attempt): Promise<string | null> {
    const { signal } = this.ending
    await attempt.settled
    if (!attempt.path) return wordFor(attempt.error)
    const { lane } = attempt.path
    for (let i = 0; i < STEADY_ANSWERS; i++) {
      if (i > 0) await sleep(STEADY_EVERY_MS, signal)
      if (this.paused) {
        await this.watched(signal)
        i = 0
      }
      if (this.over || !(await lane.answers(STEADY_ANSWER_MS))) return 'no steady answer'
      if (this.paused) i = -1
    }
    if (this.over) return 'over'
    const from = this.shown!
    const to = this.carrierOn(attempt)
    const beganAt = performance.now()
    this.next = to
    try {
      await to.viewer.openControl(this.openParams('view', from.viewer.id), to.viewer.signal)
      if (!to.viewer.closed) await to.viewer.openVideo(to.viewer.signal)
      await Promise.race([to.picture, sleep(TRIAL_PICTURE_MS, to.viewer.signal)])
    } catch {
      // Told below by the picture that did not come.
    }
    if (this.over) return 'over'
    if (to.viewer.closed || !to.packets.some((packet) => packet.kind !== 'config')) {
      return this.stay('no picture in time')
    }
    if (!sameDisplay(from.display, to.display)) return this.stay('different display')
    const before = this.route()
    const picturedAt = performance.now()
    this.show(to)
    if (!(await this.handOver(from, to))) return this.stay('no control there')
    if (this.over) return 'over'
    this.next = null
    this.announce(to)
    this.options.log(
      `moved from ${before} to ${this.route()} (picture in ${Math.round(picturedAt - beganAt)} ms, ` +
        `control in ${Math.round(performance.now() - picturedAt)} ms)`,
    )
    from.viewer.close()
    from.attempt.giveUp()
    if (to.viewer.closed) this.drop(to)
    return null
  }

  /** A pause can already have cancelled this move while a reply was on its way. */
  private stay(why: string): string {
    const { next: to, hands: from } = this
    if (this.over || !to || !from) return 'cancelled'
    this.next = null
    to.viewer.close()
    if (from.viewer.closed) this.drop(from)
    else if (this.shown === to) {
      this.selectingDisplay = false
      this.displayReport = undefined
      this.show(from)
      if (from.display && !sameDisplay(this.display, from.display)) {
        this.fromHost(from, {
          type: 'displays.changed',
          activeDisplayIndex: from.display.index,
          displays: from.display.displays,
        })
      }
      // Frames nobody acknowledged hold the picture back; resuming clears them and starts anew.
      if (!this.paused) from.viewer.write({ type: 'video.pause', paused: false })
    }
    return why
  }

  /** Moves control after the picture, preserving the order of input for the current display. */
  private async handOver(from: Carrier, to: Carrier): Promise<boolean> {
    const deadline = performance.now() + HANDS_FREE_MS
    const stopped = AbortSignal.any([from.viewer.signal, to.viewer.signal])
    while (this.mode === 'control' && !stopped.aborted) {
      const until = this.pressed.size ? deadline : Math.min(deadline, this.quietAfter)
      const wait = until - performance.now()
      if (wait <= 0) break
      this.quietWait = new AbortController()
      await sleep(wait, AbortSignal.any([stopped, this.quietWait.signal]))
      this.quietWait = undefined
    }
    if (stopped.aborted) return false

    // At the deadline end held gestures on their original stream, before its final ping.
    for (const [name, event] of [...this.pressed].reverse()) {
      from.viewer.write({ type: 'input', event })
      this.released.add(name)
    }
    this.pressed.clear()
    // Keep the decoder on the old stream until the handoff succeeds. A rollback can
    // resume in the middle of a frame split by stream credit.
    if (from.viewer.clip.connected) {
      from.viewer.write({ type: 'clipboard.cancel' })
      from.viewer.clip.withdraw()
    }
    this.waiting = []
    // A view request goes out immediately. A ping sent before it cannot confirm its release.
    const readBy = performance.now() + READ_UP_MS
    do {
      this.sentView = false
      if (!(await from.viewer.readUp(readBy - performance.now()))) break
    } while (this.sentView && !stopped.aborted && performance.now() < readBy)
    const requested = !stopped.aborted && this.mode === 'control'
    const granted = requested && (await to.viewer.requestControl(TAKE_OVER_MS))
    if (this.over || this.next !== to || from.viewer.closed) return false
    if (requested && (!granted || to.viewer.closed) && this.mode === 'control') {
      // Report the failed route, but keep the last confirmed id for both viewers' owner decisions.
      this.drop(to)
      return false
    }
    const moved = !to.viewer.closed
    if (moved) {
      this.reportClip(from, false)
      this.hands = to
      this.reportDisplay()
    }
    const waited = this.waiting
    this.waiting = null
    if (moved) this.reportClip(to)
    for (const { message, target } of waited) this.writeControl(message, target)
    return moved
  }

  private discardInput(): void {
    this.modeRequest = undefined
    for (const { message } of this.waiting ?? []) {
      if (message.type === 'input' || message.type === 'input.releaseAll')
        this.writeControl(message, null)
      else this.reportUnsent(message)
    }
    this.waiting = null
  }

  /** The window takes a text for shared once it was sent, so it has to hear of one that was not. */
  private reportUnsent(message: RemoteDesktopViewerToHostControl): void {
    if (message.type !== 'clipboard' || message.part !== 0) return
    this.options.send({ type: 'clip', viewerId: this.hands?.viewer.id ?? '', unsent: message.id })
  }

  private dropped(carrier: Carrier): void {
    // A trial that never requested control can fail without losing the current controller.
    if (this.over || !this.live || carrier !== this.hands) return
    this.drop(carrier)
  }

  private drop({ attempt: { path }, viewer }: Carrier): void {
    this.discardInput()
    const error = path?.problem?.() ?? null
    const lasted = this.lasted()
    const routeKind = viewerRouteKind(viewer.lane.routeKind)
    const tell = (left: boolean): void => {
      const why = left ? 'host left' : error && wordOf(error)
      this.options.log(`${routeKind} dropped after ${lasted} s${why ? ` (${why})` : ''}`)
      const how = left ? { reason: 'host_disconnected' as const } : { transportDropped: true }
      this.options.send({ type: 'closed', routeKind, ...how })
      this.options.ended()
    }
    this.stop()
    // A host may leave a node without a word: older ones always do, and any may on a bad line.
    const asked = this.options.readsReplaces() ? undefined : path?.hostLeft?.()
    if (asked) void asked.then(tell)
    else tell(false)
  }

  /** The reason to show when no way got through: the punch's, with what a node said beside it. */
  private reason(): unknown {
    const errors = (['direct', 'p2p', 'relay', 'node'] as const).map(
      (way) => this.race.attempts.get(way)?.error,
    )
    const forbidden = errors.find(
      (error) => error instanceof PortRequestError && error.code === 'forbidden',
    )
    if (forbidden) return forbidden
    const [direct, punch, relay, node] = errors
    const { p2pReason } = viewerErrorOf(punch)
    if (node instanceof PortRequestError) {
      const data = { ...(node.data as object), p2pReason: p2pReason ?? 'unsupported' }
      return new PortRequestError({ code: node.code, message: node.message, data })
    }
    const punched = p2pReason && p2pReason !== 'unsupported' && p2pReason !== 'closed'
    // Without a punch it is the relay that could have reached the host, unless it may not be used.
    return punched || viewerErrorOf(relay).code === 'restricted' ? punch : (relay ?? direct)
  }

  private fail(error: unknown): void {
    if (this.over) return
    const told = viewerErrorOf(error)
    this.options.log(`no picture after ${this.passed()} ms (${wordOf(told)}); ${this.ways()}`)
    this.options.send(remoteDesktopRefused(told))
    this.end()
  }

  private end(): void {
    if (this.over) return
    this.stop()
    this.options.ended()
  }

  private stop(): void {
    this.audio.route()
    this.ending.abort(new Error('Viewer closed'))
    for (const carrier of new Set([this.next, this.shown, this.hands])) carrier?.viewer.close()
  }

  private route(): RemoteDesktopRouteKind {
    return viewerRouteKind(this.shown!.viewer.lane.routeKind)
  }

  /** How many seconds the picture ran over the route it has. */
  private lasted(): number {
    return this.live ? Math.round((performance.now() - this.liveAt) / 1000) : 0
  }

  private passed(): number {
    return Math.round(performance.now() - this.beganAt)
  }

  /** How each way went by now, for the log. */
  private ways(): string {
    return [...this.race.attempts.values()]
      .map(({ way, path, error, startedAt, settledAt, steps, tries }) => {
        const notes = [...(tries > 1 ? [`try ${tries}`] : []), ...steps]
        const by = notes.length > 0 ? ` (${notes.join(', ')})` : ''
        if (settledAt === null) return `${way} under way${by}`
        const took = `after ${Math.round(settledAt - startedAt)} ms${by}`
        return path ? `${way} through ${took}` : `${way} ${wordFor(error)} ${took}`
      })
      .join(', ')
  }
}

function wordOf(error: RemoteDesktopViewerError): string {
  return error.relayReason ?? error.p2pReason ?? error.errorReason ?? error.code
}
