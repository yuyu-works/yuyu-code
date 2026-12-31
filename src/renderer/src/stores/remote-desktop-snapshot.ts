import type {
  RemoteDesktopAgentOperator,
  RemoteDesktopCloseReason,
  RemoteDesktopCodec,
  RemoteDesktopControllerInfo,
  RemoteDesktopDisplay,
  RemoteDesktopMode,
  RemoteDesktopNoticeCode,
  RemoteDesktopQuality,
  RemoteDesktopRouteKind,
  RemoteDesktopSessionStats,
  RemoteDesktopViewerError,
} from '@shared/remote-desktop'
import type { RemoteDesktopPrivacy } from '@shared/remote-desktop-privacy'
import type { ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import type { WatchedCursor } from '@renderer/features/remote-desktop/desktop-cursor'

export type RemoteDesktopSessionPhase =
  'connecting' | 'p2p' | 'reconnecting' | 'live' | 'paused' | 'closed' | 'error'

export type ViewerCloseReason = RemoteDesktopCloseReason | 'user_disconnected'

export interface RemoteDesktopCanvasSink {
  canvas?: { style: Pick<CSSStyleDeclaration, 'cursor'> } | null
  interactive?: boolean
  drawFrame(source: VideoFrame | ImageBitmap, width: number, height: number): boolean | void
  cover?(): void
  captureThumbnail?(): string | null
  resizeCanvas(width: number, height: number): void
}

export interface DeferredVideoAck {
  seq: number
  recvAtUs: number
  bytes: number
}

export interface RemoteDesktopSessionSnapshot {
  key: string
  hostId: string | null
  hostName: string
  phase: RemoteDesktopSessionPhase
  attached: boolean
  routeKind: RemoteDesktopRouteKind | null
  nodeName?: string
  relayConsent?: { nodeName: string; answer(allow: boolean): void }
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
  /** The canvas still shows the last picture of a connection that broke. */
  heldFrame: boolean
  cursorIncluded: boolean
  cursor: WatchedCursor
  privacy?: RemoteDesktopPrivacy | null
  notice: { code: RemoteDesktopNoticeCode; message: string } | null
  /** Whether the computer shares its clipboard with the device that controls it. */
  sharesClipboard: boolean
  clipboardNotice: ClipboardNotice | null
  /** The computer is locked: with pictures of it still coming, or with none since. */
  locked: 'pictured' | 'dark' | null
  closedReason: ViewerCloseReason | null
  viewerError: RemoteDesktopViewerError | null
  fps: number
  rttMs: number | null
  decodeMs: number | null
  bitrateKbps: number
  resolution: { width: number; height: number } | null
  idrPerMin: number
  droppedFrames: number
  hostStats: RemoteDesktopSessionStats | null
  /** What the host takes beyond the base protocol. */
  capabilities: string[]
  connectedAt: number | null
  pausedAt: number | null
  pauseExpiresAt: number | null
  lastFrameDataUrl: string | null
}

export interface RemoteDesktopActivityEntry {
  id: string
  hostId: string | null
  hostName: string
  routeKind: RemoteDesktopRouteKind | null
  nodeName?: string
  startedAt: number
  endedAt: number | null
  status: 'live' | 'paused' | 'closed'
  closeReason?: ViewerCloseReason
}

export function createEmptySnapshot(
  key: string,
  hostId: string | null,
  hostName: string,
  codec: RemoteDesktopCodec,
): RemoteDesktopSessionSnapshot {
  return {
    key,
    hostId,
    hostName,
    phase: 'connecting',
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
    heldFrame: false,
    cursorIncluded: true,
    cursor: { x: 0.5, y: 0.5, visible: false, shape: 'arrow' },
    privacy: null,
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
    capabilities: [],
    connectedAt: null,
    pausedAt: null,
    pauseExpiresAt: null,
    lastFrameDataUrl: null,
  }
}
