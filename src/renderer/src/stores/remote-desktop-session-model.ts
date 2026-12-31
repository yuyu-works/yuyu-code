// Pure types and snapshot constructors for the global Remote Desktop viewer session pool.

import type { HostConnection } from '@shared/remote/hosts'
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
import type { ScreenHandover } from '@shared/screen-window'
import type { RemoteDesktopSessionSnapshot as LiveSnapshot } from './remote-desktop-sessions'
import type { DesktopCursor } from '@renderer/features/remote-desktop/desktop-cursor'
import type { DisplaySleep } from '@renderer/features/remote-desktop/display-sleep'
import type { FrameMetrics } from '@renderer/features/remote-desktop/frame-metrics'
import type { attachRemoteWheel } from '@renderer/features/remote-desktop/remote-wheel'
import type { ClipboardNotice, ViewerClipboard } from '@shared/remote-desktop-viewer-clipboard'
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
  quality: RemoteDesktopQuality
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
  canvas?: { style: Pick<CSSStyleDeclaration, 'cursor'> } | null
  cursorStyle?: Pick<CSSStyleDeclaration, 'transform'>
  interactive?: boolean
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
  key: string
  hostId: string | null
  hostName: string
  connectEpoch: number
  pendingIntent: boolean
  /** Only a pane's own request to watch may be upgraded by opening the desktop. */
  paneView: boolean
  /** The initial control open counts as the pane’s one automatic request. */
  paneAsked?: boolean
  /** A demotion outlives the pane, including a retry after idle expiry. */
  paneBlocked?: boolean
  probe?: { modeChanged: boolean }
  handBack?: { viewerId: string; cancel: () => void }
  grantedMode?: RemoteDesktopMode
  handoff?: RemoteDesktopMode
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
  decodeStartByTs: Map<number, { seq: number; display: number; startedAt: number; fresh: boolean }>
  deferredAcks: DeferredVideoAck[]
  metrics: FrameMetrics
  jpeg: RemoteDesktopVideoPacket | null
  lastKeyframeReqAt: number
  retryPicture?: ReturnType<typeof setTimeout>
  sleep: DisplaySleep
  /** When the notice that the computer is locked came. */
  lockedAt: number
  pingSeq: number
  privacyTimer?: ReturnType<typeof setTimeout>
  pingTimer: ReturnType<typeof setInterval> | null
  connectTimer: ReturnType<typeof setTimeout> | null
  watchdogTimers: ReturnType<typeof setTimeout>[]
  comeback: RemoteDesktopComeback
  /** The picture's line broke, and none has come since. */
  returning: boolean
  returnTimer: ReturnType<typeof setTimeout> | null
  idleTimer: ReturnType<typeof setTimeout> | null
  documentHidden: boolean
  moves: PointerMoves
  pointer: DesktopCursor
  keyTracker: RemoteDesktopKeyTracker
  wheel?: ReturnType<typeof attachRemoteWheel>
  clipboard: ViewerClipboard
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

export interface RemoteDesktopAttachOptions {
  initialMode?: RemoteDesktopMode
  quality?: RemoteDesktopQuality
  /** The screen continues in another window of this app. */
  handover?: boolean
  /** The main window binds its return to this attachment, never to another live session. */
  onAttach?: (current: () => boolean, granted: () => RemoteDesktopMode | undefined) => void
  replaces?: string
  watchOnly?: ScreenHandover['watchOnly']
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

export function isLostRemoteDesktopHost(connection: HostConnection): boolean {
  if (connection.state === 'stopped') return true
  return (
    connection.state === 'offline' &&
    (connection.relay === 'wrong_account' || connection.relay === 'signed_out')
  )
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
    quality: 'auto',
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

export function modeForOpen(
  entry: ManagedSession,
  options?: RemoteDesktopAttachOptions & { automatic?: boolean },
) {
  // Only an automatic retry continues the granted mode. A pane or a busy host did not set
  // the user's preference. A handover continues the other window's actual session.
  const watchOnly = options?.handover ? options.watchOnly : entry.snapshot.watchOnly
  const pane = options?.initialMode !== undefined && !options.handover
  const blocked = pane && (entry.paneBlocked || !mayControl(entry.snapshot))
  const mode = options?.automatic
    ? entry.snapshot.mode
    : watchOnly || blocked
      ? 'view'
      : (options?.initialMode ?? 'control')
  entry.handoff = undefined
  if (!options?.automatic) {
    entry.paneView = pane && mode === 'view'
    entry.paneAsked = pane && options.initialMode === 'control'
  }
  return { mode, watchOnly }
}

export function hostMode(
  entry: ManagedSession,
  {
    mode,
    activeController,
    viewerId,
  }: Pick<LiveSnapshot, 'mode' | 'activeController' | 'viewerId'>,
): Partial<LiveSnapshot> {
  const { snapshot, handBack } = entry
  if (entry.probe) entry.probe.modeChanged = true
  entry.grantedMode = mode
  let watchOnly = snapshot.watchOnly
  if (mode === 'control') {
    entry.paneBlocked = false
    entry.paneView = false
    if (watchOnly === 'owner') watchOnly = undefined
  } else if (snapshot.mode === 'control' && !entry.paneView) {
    // A local hand-back first reports no controller, then the agent on newer hosts.
    if (handBack && handBack.viewerId === viewerId && !activeController) {
      entry.paneView = true
    } else {
      entry.paneBlocked = true
      if (!activeController && !watchOnly) watchOnly = 'owner'
    }
  }
  if (mode === 'view') handBack?.cancel()
  return { mode, activeController, watchOnly }
}

export function occupied(session: LiveSnapshot): boolean {
  return !!session.activeController && session.activeController.viewerId !== session.viewerId
}

export function mayControl(session: LiveSnapshot): boolean {
  return !session.watchOnly && !occupied(session) && !session.agentOperator
}

export function planHandoff(entry: ManagedSession, options?: RemoteDesktopAttachOptions): void {
  entry.handoff = undefined
  if (options?.handover) {
    entry.paneView = false
    return
  }
  if (options?.initialMode === 'view') entry.paneAsked = false
  if (
    options?.initialMode === 'view' ||
    (!options?.initialMode && entry.snapshot.watchOnly === 'user')
  ) {
    entry.handoff = 'view'
  } else if (!options?.initialMode && entry.paneView) {
    entry.handoff = 'control'
  }
}

export function takeHandoff(entry: ManagedSession): RemoteDesktopMode | undefined {
  const { handoff, snapshot } = entry
  if (!handoff || snapshot.phase !== 'live' || !snapshot.attached || !snapshot.viewerId) return
  // A control grant for the departing page can arrive after the pane mounts.
  if (handoff === 'view' && snapshot.mode === 'view') {
    entry.paneView = true
    return
  }
  entry.handoff = undefined
  entry.paneView = handoff === 'view'
  if (snapshot.mode !== handoff) return handoff
}

export function handoverMode(
  session: LiveSnapshot,
  entry: ManagedSession | undefined,
  fromCard: boolean,
): Pick<ScreenHandover, 'mode' | 'watchOnly' | 'replaces'> {
  const { watchOnly } = session
  const mode = watchOnly
    ? 'view'
    : fromCard && entry?.paneView && mayControl(session)
      ? 'control'
      : session.mode
  const replaces =
    session.mode === 'control' && (entry?.comeback.params().replaces ?? session.viewerId)
  return { mode, ...(watchOnly ? { watchOnly } : {}), ...(replaces ? { replaces } : {}) }
}
