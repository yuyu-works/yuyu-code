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
import type { ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import type { WatchedCursor } from '@renderer/features/remote-desktop/desktop-cursor'

export type RemoteDesktopSessionPhase =
  'connecting' | 'p2p' | 'reconnecting' | 'live' | 'paused' | 'closed' | 'error'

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
  closeReason?: RemoteDesktopCloseReason
}
