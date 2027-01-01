// Session types, decoder cleanup and snapshot constructors for the global Remote Desktop viewer session pool.

import type { HostConnection } from '@shared/remote/hosts'
import { REMOTE_DESKTOP_PICTURELESS_NOTICES } from '@shared/remote-desktop-notices'
import type {
  RemoteDesktopAgentOperator,
  RemoteDesktopBinaryViewerHandle,
  RemoteDesktopBinaryViewerOpenParams,
  RemoteDesktopKeyTracker,
  RemoteDesktopOpenEventBuffer,
  RemoteDesktopPictureTarget,
  RemoteDesktopVideoPacket,
  RemoteDesktopCloseReason,
  RemoteDesktopCodec,
  RemoteDesktopControllerInfo,
  RemoteDesktopCursorShape,
  RemoteDesktopDisplay,
  RemoteDesktopMode,
  RemoteDesktopNoticeCode,
  RemoteDesktopQuality,
  RemoteDesktopRouteKind,
  RemoteDesktopSessionStats,
  RemoteDesktopViewerError,
} from '@shared/remote-desktop'
import type { RemoteDesktopComeback } from '@shared/remote-desktop-comeback'
import type { PointerMoves } from '@shared/remote-desktop-moves'
import type { ViewerAccess } from './remote-desktop-control'
import type { ScreenChoice } from '@shared/screen-window'
import type { RemoteDesktopSessionSnapshot as LiveSnapshot } from './remote-desktop-sessions'
import type { DesktopCursor } from '@renderer/features/remote-desktop/desktop-cursor'
import type { DisplaySleep } from '@renderer/features/remote-desktop/display-sleep'
import type { FrameMetrics } from '@renderer/features/remote-desktop/frame-metrics'
import type { attachRemoteWheel } from '@renderer/features/remote-desktop/remote-wheel'
import type { ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import type { DesktopClipboard } from './remote-desktop-clipboard'
import type {
  requestRemoteDesktop,
  subscribeRemoteDesktop,
} from '@renderer/features/remote-desktop/remote-desktop-client'

export type RemoteDesktopSessionPhase =
  'connecting' | 'p2p' | 'reconnecting-p2p' | 'live' | 'paused' | 'closed' | 'error'

export interface RemoteDesktopCursorState {
  x: number
  y: number
  visible: boolean
  shape: RemoteDesktopCursorShape
}

export interface RemoteDesktopLastConnection {
  startedAt: number
  endedAt: number
  routeKind: RemoteDesktopRouteKind | null
  closeReason?: RemoteDesktopCloseReason
}

export interface RemoteDesktopSessionSnapshot {
  key: string
  hostId: string | null
  hostName: string
  phase: RemoteDesktopSessionPhase
  attached: boolean
  routeKind: RemoteDesktopRouteKind | null
  /** Whether the picture has a lane of its own, which a window of its own needs. */
  ownLane: boolean
  viewerId: string | null
  mode: RemoteDesktopMode
  quality?: RemoteDesktopQuality
  codec: RemoteDesktopCodec
  displays: RemoteDesktopDisplay[]
  activeDisplayIndex: number
  activeController: RemoteDesktopControllerInfo | null
  agentOperator: RemoteDesktopAgentOperator | null
  hasFirstFrame: boolean
  cursorIncluded: boolean
  cursor: RemoteDesktopCursorState
  notice: { code: RemoteDesktopNoticeCode; message: string } | null
  /** Whether the computer shares its clipboard with the device that controls it. */
  sharesClipboard: boolean
  clipboardNotice: ClipboardNotice | null
  /** The computer is locked: with pictures of it still coming, or with none since. */
  locked: 'pictured' | 'dark' | null
  unlocking?: boolean
  closedReason: RemoteDesktopCloseReason | null
  viewerError: RemoteDesktopViewerError | null
  fps: number
  rttMs: number | null
  decodeMs: number | null
  bitrateKbps: number
  resolution: { width: number; height: number } | null
  idrPerMin: number
  droppedFrames: number
  hostStats: RemoteDesktopSessionStats | null
  connectedAt: number | null
  pausedAt: number | null
  pauseExpiresAt: number | null
  lastFrameDataUrl: string | null
  lastConnection: RemoteDesktopLastConnection | null
}

export interface RemoteDesktopCanvasSink {
  audio?: Pick<
    import('../features/remote-desktop/viewer-sound').ViewerSound,
    'attach' | 'receive'
  > & {
    output?(capabilities: string[] | undefined): void
    moved?(): void
  }
  canvas?: { style: Pick<CSSStyleDeclaration, 'cursor'> } | null
  interactive?: boolean
  cover?(): void
  drawFrame(source: VideoFrame | ImageBitmap, width: number, height: number): boolean | void
  captureThumbnail?(): string | null
  resizeCanvas(width: number, height: number): void
}

interface DeferredVideoAck {
  seq: number
  recvAtUs: number
  bytes: number
}

export interface ManagedSession {
  qualityKey?: string | null
  key: string
  hostId: string | null
  hostName: string
  connectEpoch: number
  pendingIntent: boolean
  access: ViewerAccess
  target: RemoteDesktopPictureTarget
  activityId: string | null
  sink: RemoteDesktopCanvasSink | null
  binary: RemoteDesktopBinaryViewerHandle | null
  binaryUnsub: (() => void) | null
  rpcUnsub: (() => void) | null
  openBuffer: RemoteDesktopOpenEventBuffer | null
  decoder: VideoDecoder | null
  decoderNeedsKey: boolean
  /** Whether decoding in hardware failed, as it does without a decoder for it. */
  hardwareDecodingFailed: boolean
  decodeId: number
  decodeStartByTs: Map<number, { seq: number; display: number; startedAt: number; fresh: boolean }>
  deferredAcks: DeferredVideoAck[]
  metrics: FrameMetrics
  jpeg: RemoteDesktopVideoPacket | null
  lastKeyframeReqAt: number
  retryPicture?: ReturnType<typeof setTimeout>
  sleep: DisplaySleep
  lockedAt: number
  afterSeq?: number
  drawnSeq?: number
  configSeq?: number
  pingSeq: number
  privacyTimer?: ReturnType<typeof setTimeout>
  pingTimer: ReturnType<typeof setInterval> | null
  connectTimer: ReturnType<typeof setTimeout> | null
  watchdogTimers: ReturnType<typeof setTimeout>[]
  comeback: RemoteDesktopComeback
  /** The picture's line broke, and none has come since. */
  returning: boolean
  cancelReturn: (() => void) | null
  endOpening?: (error?: RemoteDesktopViewerError) => boolean
  idleTimer: ReturnType<typeof setTimeout> | null
  documentHidden: boolean
  moves: PointerMoves
  pointer: DesktopCursor
  keyTracker: RemoteDesktopKeyTracker
  wheel?: ReturnType<typeof attachRemoteWheel>
  clipboard: DesktopClipboard
  snapshot: LiveSnapshot
}

export interface RemoteDesktopTransportAdapter {
  openBinaryViewer(
    hostId: string | null,
    params?: RemoteDesktopBinaryViewerOpenParams,
  ): RemoteDesktopBinaryViewerHandle | null
  request: typeof requestRemoteDesktop
  subscribe: typeof subscribeRemoteDesktop
  supportsWebCodecs(): boolean
  now(): number
  monotonicMs(): number
  idleSuspendMs: number
  connectTimeoutMs?: number
}

export interface RemoteDesktopSessionsState {
  byKey: Record<string, RemoteDesktopSessionSnapshot>
  lastActiveKey: string | null
}

export interface RemoteDesktopAttachOptions extends ScreenChoice {
  initialMode?: RemoteDesktopMode
  quality?: RemoteDesktopQuality
  /** The screen continues in another window of this app. */
  handover?: boolean
  /** The main window binds its return to this attachment, never to another live session. */
  onAttach?: (
    current: () => boolean,
    granted: () => RemoteDesktopMode | undefined,
    watch: (choice: ScreenChoice) => void,
  ) => void
  replaces?: string
}

export function syncNativeCursor(entry: ManagedSession): void {
  const { phase, mode, cursorIncluded, hasFirstFrame } = entry.snapshot
  entry.pointer.attach(
    phase === 'live' &&
      mode === 'control' &&
      entry.sink?.interactive !== false &&
      hasFirstFrame &&
      !cursorIncluded
      ? entry.sink?.canvas?.style
      : undefined,
  )
}

/** Sizes a canvas that shows nothing yet; one with a picture takes the size of the next one. */
export function fitCanvas(entry: ManagedSession, width: number, height: number): void {
  const { hasFirstFrame, heldFrame } = entry.snapshot
  if (width > 0 && height > 0 && !hasFirstFrame && !heldFrame) {
    entry.sink?.resizeCanvas(width, height)
  }
}

export function remoteDesktopSessionKey(hostId: string | null): string {
  return hostId ?? 'self'
}

export function isRemoteDesktopSessionAlive(phase: RemoteDesktopSessionPhase): boolean {
  return (
    phase === 'connecting' ||
    phase === 'p2p' ||
    phase === 'reconnecting-p2p' ||
    phase === 'live' ||
    phase === 'paused'
  )
}

export function remoteDesktopLoss(connection: HostConnection) {
  if (connection.state === 'stopped') return connection.reason
  if (
    connection.state === 'offline' &&
    (connection.relay === 'wrong_account' || connection.relay === 'signed_out')
  )
    return connection.relay
  return null
}

export type RemoteDesktopRouteCopyKey =
  | 'viewer.route.lan-direct'
  | 'viewer.route.direct'
  | 'viewer.route.p2p'
  | 'viewer.route.own-relay'
  | 'viewer.route.rd-relay'
  | 'viewer.route.ssh'
  | 'viewer.route.local'
  | 'viewer.route.relay'
  | 'viewer.route.qualityRelay'

/**
 * Resolves the i18n key for a Remote Desktop route.
 * `'relay'` is only labeled Quality relay when confirmed to carry a live/paused Remote Desktop
 * video stream (sponsor/main relays reject video); uncertain or fallback states stay generic Relay.
 */
export function remoteDesktopRouteCopyKey(
  routeKind: RemoteDesktopRouteKind,
  confirmedVideoRelay: boolean,
): RemoteDesktopRouteCopyKey {
  if (routeKind === 'relay') {
    return confirmedVideoRelay ? 'viewer.route.qualityRelay' : 'viewer.route.relay'
  }
  return `viewer.route.${routeKind}`
}

export function createEmptyRemoteDesktopSnapshot(
  key: string,
  hostId: string | null,
  hostName: string,
  codec: RemoteDesktopCodec,
): RemoteDesktopSessionSnapshot {
  return {
    key,
    hostId,
    hostName,
    phase: 'closed',
    attached: false,
    routeKind: null,
    ownLane: false,
    viewerId: null,
    mode: 'control',
    codec,
    displays: [],
    activeDisplayIndex: 0,
    activeController: null,
    agentOperator: null,
    hasFirstFrame: false,
    cursorIncluded: true,
    cursor: { x: 0.5, y: 0.5, visible: false, shape: 'arrow' },
    notice: null,
    sharesClipboard: false,
    clipboardNotice: null,
    locked: null,
    closedReason: null,
    viewerError: null,
    fps: 0,
    rttMs: null,
    decodeMs: null,
    bitrateKbps: 0,
    resolution: null,
    idrPerMin: 0,
    droppedFrames: 0,
    hostStats: null,
    connectedAt: null,
    pausedAt: null,
    pauseExpiresAt: null,
    lastFrameDataUrl: null,
    lastConnection: null,
  }
}

// The cover stays up after unlock until a fresh picture actually reaches the canvas.
export function awaitingUnlockPicture(entry: ManagedSession): boolean {
  return entry.snapshot.unlocking === true
}

export function canReportCaptureFailure(entry: ManagedSession): boolean {
  const { phase, attached, locked, unlocking } = entry.snapshot
  return phase === 'live' && attached && !entry.documentHidden && (!locked || !!unlocking)
}

export function waitingForPicture(entry: ManagedSession): boolean {
  const { phase, attached, hasFirstFrame } = entry.snapshot
  return phase === 'live' && attached && !entry.documentHidden && !hasFirstFrame
}

export function displayUnavailable(entry: ManagedSession): boolean {
  const code = entry.snapshot.notice?.code
  return !!code && REMOTE_DESKTOP_PICTURELESS_NOTICES.has(code) && !entry.sleep.waking
}

export function pictureSuspended(entry: ManagedSession): boolean {
  return entry.snapshot.notice?.code === 'permission_lost' || displayUnavailable(entry)
}

/** Video can reach the canvas or its decoder before the corresponding control notice. */
export function lockedPicture(entry: ManagedSession, afterSeq: number): Partial<LiveSnapshot> {
  if (entry.jpeg && entry.jpeg.seq <= afterSeq) entry.jpeg = null
  if (entry.configSeq !== undefined && entry.configSeq <= afterSeq) closeDecoder(entry)
  const pictured =
    entry.snapshot.hasFirstFrame && entry.drawnSeq !== undefined && entry.drawnSeq > afterSeq
  if (!pictured) entry.sink?.cover?.()
  return {
    locked: pictured ? 'pictured' : 'dark',
    hasFirstFrame: pictured,
    resumingPreview: false,
    lastFrameDataUrl: null,
    heldFrame: false,
  }
}

export function thumbnail(entry: ManagedSession, provided?: string | null): string | null {
  if (entry.snapshot.locked === 'dark') return null
  return provided || entry.sink?.captureThumbnail?.() || entry.snapshot.lastFrameDataUrl
}

/** Clear a covered canvas before the window switches to its reconnecting view. */
export function reconnectingPicture(entry: ManagedSession): Partial<LiveSnapshot> {
  const { locked, hasFirstFrame, heldFrame } = entry.snapshot
  if (locked === 'dark' || (locked === 'pictured' && entry.afterSeq === undefined)) {
    entry.sink?.cover?.()
    return { heldFrame: false, lastFrameDataUrl: null }
  }
  return { heldFrame: hasFirstFrame || heldFrame }
}

export function closeDecoder(entry: ManagedSession): void {
  const decoder = entry.decoder
  entry.decoder = null
  entry.configSeq = undefined
  entry.decoderNeedsKey = true
  entry.decodeStartByTs.clear()
  entry.deferredAcks.length = 0
  if (decoder && decoder.state !== 'closed') {
    try {
      decoder.close()
    } catch {
      // Ignore already-closed decoder errors.
    }
  }
}
