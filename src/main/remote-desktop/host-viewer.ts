import type { ComputerAct, RemoteComputerCallResult } from '@shared/computer-use'
import type { PortChannel } from '@shared/port-channel'
import type {
  RemoteDesktopCodec,
  RemoteDesktopDisplay,
  RemoteDesktopHostToPluginControl,
  RemoteDesktopMode,
  RemoteDesktopQuality,
  RemoteDesktopSessionStats,
  RemoteDesktopVideoPacket,
  RemoteDesktopVideoStreamDecoder,
} from '@shared/remote-desktop'
import type { CursorCopies, InputGate } from '@shared/remote-desktop-copies'
import type { AgentPicture } from './agent-picture'
import type { CaptureGate } from './capture-gate'
import type { ControlWrites } from './control-writes'
import type { DataLaneOutputSink } from './lane-port'
import type { RemoteDesktopPluginViewerStreams } from './plugin-bridge'

/** Identity attached to every incoming local, remote, or automated Agent Remote Desktop stream. */
export interface RemoteDesktopCaller {
  kind: 'local' | 'remote' | 'agent'
  deviceId: string
  deviceName: string
  via: 'direct' | 'p2p' | 'relay' | 'local'
  /** Opaque, host-only identity of the dedicated socket owning both streams. */
  rdSessionId?: string
  /** Caller authorization role; isolated external Bot sessions are always rejected. */
  role?: 'owner' | 'bot'
  /** Present when `kind === 'agent'`: identifies the calling Agent & session for overlay/hub provenance. */
  agent?: {
    agentId: string
    agentName: string
    sourceHostName: string
    sourceSessionId: string
    sessionTitle?: string
  }
}

export interface ClientPortEntry {
  readonly port: PortChannel
  readonly caller: RemoteDesktopCaller
  readonly viewerIds: Set<string>
}

export interface VideoAckMetrics {
  recvAtUs?: number
  bytes?: number
  decodeMs?: number
}

export interface AgentVisionSession {
  readonly key: string
  readonly deviceId: string
  readonly sourceSessionId: string
  readonly viewerId: string
  readonly agentId: string
  readonly agentName: string
  readonly sourceHostName: string
  readonly sessionTitle: string
  lastAction: 'read' | 'act' | null
  lastAct: ComputerAct | null
  actSeq: number
  idleTimer: ReturnType<typeof setTimeout> | null
  readonly picture: AgentPicture
}

export type AgentOpenOutcome =
  | { ok: true; session: AgentVisionSession; viewer: ViewerRecord }
  | { ok: false; failure: RemoteComputerCallResult }

export interface InFlightAgentOpen {
  readonly key: string
  readonly deviceId: string
  readonly sourceSessionId: string
  aborted: 'stopped' | 'released' | 'disconnected' | 'disabled' | null
  promise: Promise<AgentOpenOutcome>
}

export interface ViewerRecord {
  readonly viewerId: string
  readonly caller: RemoteDesktopCaller
  /** The viewer this one said it takes the place of, as the device named it. */
  readonly replaces: string | null
  /** Opening took control from another viewer, whose own end no longer locks the screen. */
  readonly tookControl: boolean
  readonly portEntry: ClientPortEntry | null
  readonly pluginStreams: RemoteDesktopPluginViewerStreams
  capture?: CaptureGate
  noPicture?: import('./no-picture').NoPicture
  readonly videoDecoder: RemoteDesktopVideoStreamDecoder
  mode: RemoteDesktopMode
  quality: RemoteDesktopQuality
  codec: RemoteDesktopCodec
  displayIndex: number
  mapPrimaryModifier: boolean
  /** The viewer chose `mapPrimaryModifier` itself, so the computer's setting does not replace it. */
  readonly ownModifierMap: boolean
  readonly cursorImages: boolean
  /** Whether it can take part in sharing the clipboard. */
  clipboard: boolean
  clip?: import('./clipboard').HostClip
  paused: boolean
  width: number
  height: number
  hardwareEncoder: boolean
  /** Optional raw binary Data Lane stream attached for zero-base64 `rd/video` delivery. */
  dataLaneVideo: (DataLaneOutputSink & { controlId?: symbol }) | null
  /** Optional raw binary Data Lane stream attached for `rd/control` delivery. */
  dataLaneControl:
    (DataLaneOutputSink & { id: symbol; input: InputGate; cursors?: CursorCopies }) | null
  /** Unacknowledged RPC frame sequence numbers (bounded only by runaway safety net). */
  inFlightSeqs: number[]
  /** Set once on extreme runaway RPC backlog so deltas drop cleanly until the next IDR arrives. */
  waitingForKeyframe: boolean
  /** Packet-boundary framing cursor for zero-copy raw binary Data Lane `rd/video` streaming. */
  dataLanePacketRemaining: number
  dataLaneSkippingPacket: boolean
  dataLaneHeaderPending: Uint8Array
  dataLaneConfigPending: { buf: Uint8Array; filled: number } | null
  dataLaneWaitingForKeyframe: boolean
  /** True when the active Data Lane video sink needs a `config` before the next `key` frame. */
  dataLaneNeedsConfig: boolean
  /** Latest `avcC` config packet cached for fallback replay before recovery keyframes. */
  lastConfigPacket: RemoteDesktopVideoPacket | null
  /** An explicit request survives a late ack for a config discarded before confirmation. */
  needsConfigReplay: boolean | 'requested'
  /** Avoids emitting a duplicate `config` when the previous RPC packet was already `config`. */
  lastDeliveredWasConfig: boolean
  /** Start after the RPC reply or the standalone video lane acknowledgement. */
  pendingStart: Extract<RemoteDesktopHostToPluginControl, { type: 'session.start' }> | null
  /** Key codes sent by this viewer with no matching key-up yet. */
  readonly pressedKeys: Set<string>
  inputGeneration: number
  inputTarget: {
    paste?: Promise<void>
    image?: import('./image-paste').ImagePaste
    /** Last text write delayed by an image, including automatic clipboard sync. */
    late?: Promise<void>
  }
  displayId?: number
  readonly writes: ControlWrites
  /** True from a `no_active_display` notice until a display is back. */
  noActiveDisplayNotified?: boolean
  closing: boolean
}

export function invalidateCachedConfig(viewer: ViewerRecord): void {
  viewer.lastConfigPacket = null
  viewer.dataLaneConfigPending = null
  viewer.dataLaneNeedsConfig = true
  viewer.needsConfigReplay = true
}

export function displayChanges(
  before: readonly RemoteDesktopDisplay[],
  after: readonly RemoteDesktopDisplay[],
) {
  const previous = new Map(before.map((d) => [d.index, d]))
  const displays = new Map(after.map((d) => [d.index, d]))
  const changed = new Set<number>()
  for (const [index, prev] of previous) {
    const next = displays.get(index)
    if (!next || next.id !== prev.id || next.width !== prev.width || next.height !== prev.height)
      changed.add(index)
  }
  return { displays, changed, layoutChanged: changed.size > 0 || displays.size !== previous.size }
}

export function updateDisplayConfig(
  viewer: ViewerRecord,
  index: number,
  { displays, changed }: ReturnType<typeof displayChanges>,
  viewers: Iterable<ViewerRecord>,
): void {
  const active = displays.get(index)
  if (active) {
    viewer.width = active.width
    viewer.height = active.height
  }
  if (viewer.lastConfigPacket !== null && viewer.lastConfigPacket.displayIndex !== index)
    invalidateCachedConfig(viewer)
  if (!changed.size) return
  for (const other of viewers) {
    if (changed.has(other.displayIndex)) invalidateCachedConfig(other)
  }
}

export function viewerStats(msg: RemoteDesktopSessionStats): RemoteDesktopSessionStats {
  return {
    fps: msg.fps,
    bitrateBps: msg.bitrateBps,
    estimatedBandwidthBps: msg.estimatedBandwidthBps,
    width: msg.width,
    height: msg.height,
    rttMs: msg.rttMs,
    minRttMs: msg.minRttMs,
    queueDelayMs: msg.queueDelayMs,
    decodeMs: msg.decodeMs,
    inFlightFrames: msg.inFlightFrames,
    inFlightBytes: msg.inFlightBytes,
    droppedFrames: msg.droppedFrames,
    keyframesLastMinute: msg.keyframesLastMinute,
    idrReasons: msg.idrReasons,
    timing: msg.timing,
    hardware: msg.hardware,
    localCursor: msg.localCursor,
  }
}
