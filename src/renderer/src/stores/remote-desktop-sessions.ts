// Viewer transports and decoders outlive the canvas. Detached sessions pause until idle expiry.

import { inputCanvas, setCanvasInteractive, syncNativeCursor } from './remote-desktop-canvas'
import { isPageHidden } from '@renderer/lib/page-hidden'
import { createViewerControl, ViewerAccess, latestChoice } from './remote-desktop-control'
import {
  bindRemoteDesktopPruner,
  isRemoteDesktopSessionAlive,
  useRemoteDesktopSessionsStore,
} from './remote-desktop-session-store'
export {
  getReenterableRemoteDesktopSession,
  pruneRemoteDesktopSessions,
  isRemoteDesktopSessionAlive,
  useRemoteDesktopSessionsStore,
} from './remote-desktop-session-store'
import { useScreenWindowsStore } from './screen-window-list'
import type { ScreenChoice, ScreenHandover } from '@shared/screen-window'
import {
  awaitingUnlockPicture,
  canReportCaptureFailure,
  closeDecoder,
  fitCanvas,
  lockedPicture,
  reconnectingPicture,
  thumbnail,
  pictureSuspended,
  waitingForPicture,
  remoteDesktopRouteCopyKey,
  remoteDesktopSessionKey,
  type ManagedSession,
  type RemoteDesktopCanvasSink,
  type RemoteDesktopAttachOptions,
  type RemoteDesktopCursorState,
  type RemoteDesktopLastConnection,
  type RemoteDesktopRouteCopyKey,
  type RemoteDesktopTransportAdapter,
} from './remote-desktop-session-model'
import {
  avcCodecFromConfig,
  isRemoteDesktopErrorReason,
  isRemoteDesktopNoticeCode,
  knownRemoteDesktopCapabilities,
  REMOTE_DESKTOP_CLICKS_CAPABILITY,
  REMOTE_DESKTOP_IDLE_SUSPEND_MS,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
  RemoteDesktopKeyTracker,
  RemoteDesktopOpenEventBuffer,
  RemoteDesktopPictureTarget,
  remoteDesktopNoticeAfter,
  repeatedRemoteDesktopModifier,
  supportsRemoteDesktopInput,
  type RemoteDesktopCloseReason,
  type RemoteDesktopCodec,
  type RemoteDesktopEvent,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopInputEvent,
  type RemoteDesktopKeyboardInputLike,
  type RemoteDesktopMode,
  type RemoteDesktopModifierFlagsLike,
  type RemoteDesktopQuality,
  type RemoteDesktopRouteKind,
  type RemoteDesktopSessionStats,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerError,
} from '@shared/remote-desktop'
import { createShortcutSender, forgetShortcutFrame } from './remote-desktop-shortcut-input'
import { RemoteDesktopComeback, remoteDesktopReturnsAfter } from '@shared/remote-desktop-comeback'
import { deviceClipboard, DesktopClipboard } from './remote-desktop-clipboard'
import { isClipboardImage } from '@shared/remote-desktop-clipboard'
import { PointerMoves, roundedPosition } from '@shared/remote-desktop-moves'
import {
  attachRemoteWheel,
  type WheelPlatforms,
} from '@renderer/features/remote-desktop/remote-wheel'
import { DisplaySleep } from '@renderer/features/remote-desktop/display-sleep'
import { FrameMetrics } from '@renderer/features/remote-desktop/frame-metrics'
import { DesktopCursor } from '@renderer/features/remote-desktop/desktop-cursor'
import { errorMessage } from '@renderer/lib/host'
import {
  openRemoteDesktopBinaryViewer,
  requestRemoteDesktop,
  subscribeRemoteDesktop,
} from '@renderer/features/remote-desktop/remote-desktop-client'
import {
  startPingLoop,
  trackPictureViewer,
  watchFirstFrame,
  clearPing,
  clearConnectTimer,
  clearPictureRetry,
  clearWatchdogs,
  clearIdleTimer,
} from './remote-desktop-timers'
import {
  remoteDesktopStop,
  waitForRemoteDesktopReturn,
  watchOpening,
} from './remote-desktop-return'
import { useWebHostStore } from './web-host'
import { loadQuality, qualityParams, rememberQuality, sendQuality } from './remote-desktop-quality'
import { togglePrivacy, updatePrivacy } from './remote-desktop-privacy'
import {
  createEmptySnapshot,
  type RemoteDesktopSessionPhase as ViewerPhase,
  type RemoteDesktopSessionSnapshot as ViewerSnapshot,
  type RemoteDesktopActivityEntry,
  type ViewerCloseReason,
} from './remote-desktop-snapshot'
export {
  type RemoteDesktopCanvasSink,
  remoteDesktopRouteCopyKey,
  remoteDesktopSessionKey,
  type RemoteDesktopActivityEntry,
  type RemoteDesktopAttachOptions,
  type RemoteDesktopCursorState,
  type RemoteDesktopLastConnection,
  type RemoteDesktopRouteCopyKey,
  type RemoteDesktopTransportAdapter,
}

export type RemoteDesktopSessionPhase = ViewerPhase | 'reconnecting-p2p'
export interface RemoteDesktopSessionSnapshot extends Omit<ViewerSnapshot, 'phase'>, ScreenChoice {
  phase: RemoteDesktopSessionPhase
  displayPeers?: string[] | null
  /** A paused picture can remain clear while the new canvas is still input-locked. */
  resumingPreview?: boolean
  lastConnection?: RemoteDesktopLastConnection | null
}

export interface RemoteDesktopSessionsState {
  byKey: Record<string, RemoteDesktopSessionSnapshot>
  lastActiveKey: string | null
  recentActivity: RemoteDesktopActivityEntry[]
}

const KEYFRAME_REQUEST_THROTTLE_MS = 300
const CONNECT_TIMEOUT_MS = 30_000
const MAX_RECENT_ACTIVITY = 12

function isOpening(phase: RemoteDesktopSessionPhase): boolean {
  return isRemoteDesktopSessionAlive(phase) && phase !== 'live' && phase !== 'paused'
}

function defaultSupportsWebCodecs(): boolean {
  return typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function'
}

const DEFAULT_TRANSPORT: RemoteDesktopTransportAdapter = {
  openBinaryViewer: openRemoteDesktopBinaryViewer,
  request: requestRemoteDesktop,
  subscribe: subscribeRemoteDesktop,
  supportsWebCodecs: defaultSupportsWebCodecs,
  now: () => Date.now(),
  monotonicMs: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  idleSuspendMs: REMOTE_DESKTOP_IDLE_SUSPEND_MS,
}

let transport: RemoteDesktopTransportAdapter = DEFAULT_TRANSPORT
const managed = new Map<string, ManagedSession>()
let activityCounter = 1

const { applyHandoff, probe, controlled, syncDisplay, ...viewerControl } = createViewerControl(
  managed,
  getOrCreateEntry,
  (...args) => transport.request(...args),
  commitSnapshot,
  releaseEntryInputs,
)
export const {
  switchDisplayControl,
  prepareCardWindow,
  remoteDesktopHandover,
  alignComputerPane,
  takeOverComputer,
  paneMode,
  canControlPane,
  mergeWindowChoice,
  markHandBack,
  handBackComputer,
  setRemoteDesktopMode,
  takeOverRemoteDesktopSession,
  toggleRemoteDesktopReadOnly,
} = viewerControl

export function setRemoteDesktopCanvasInteractive(
  hostId: string | null,
  canvas: RemoteDesktopCanvasSink['canvas'],
  interactive: boolean,
): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (entry) setCanvasInteractive(entry, canvas, interactive)
}

function showWatchedCursor(entry: ManagedSession): void {
  if (entry.snapshot.mode !== 'view') return
  const cursor = entry.pointer.watched(entry.snapshot.cursor)
  if (cursor && cursor !== entry.snapshot.cursor) commitSnapshot(entry, { cursor })
}

function commitSnapshot(
  entry: ManagedSession,
  patch: Partial<RemoteDesktopSessionSnapshot>,
  options?: { setLastActive?: boolean; confirmingSelection?: boolean },
): void {
  if (patch.locked !== undefined) patch.unlocking = false
  else if (patch.unlocking && entry.snapshot.locked === 'pictured') patch.locked = 'dark'
  const index = patch.activeDisplayIndex ?? entry.snapshot.activeDisplayIndex
  const switched = index !== entry.snapshot.activeDisplayIndex
  const replaced = patch.displays && entry.target.replaced(index, patch.displays)
  const restored =
    patch.displays && patch.notice === null && entry.snapshot.notice?.code === 'no_active_display'
  const wasPainted = entry.snapshot.hasFirstFrame
  const invalidated = entry.target.selecting && (wasPainted || entry.jpeg || entry.decoder)
  const reset = switched || replaced || restored || invalidated
  // A static screen's only frame can beat the change report, even during the first wait.
  const changedDisplay = entry.snapshot.viewerId !== null && (patch.displays || patch.viewerId)
  if (
    entry.snapshot.notice?.code === 'capture_failed' &&
    (reset || patch.locked || (patch.phase && patch.phase !== 'live'))
  )
    patch.notice = null
  if (reset || (patch.phase && patch.phase !== 'live' && patch.phase !== 'paused'))
    patch.resumingPreview = false
  if (reset) {
    clearPictureRetry(entry)
    entry.lastKeyframeReqAt = -Infinity
    if (wasPainted || entry.snapshot.notice?.code === 'display_asleep') releaseEntryInputs(entry)
    else entry.clipboard.cancelInput()
    entry.jpeg = null
    closeDecoder(entry)
    if (wasPainted || (!entry.watchdogTimers.length && (switched || replaced || restored))) {
      patch.hasFirstFrame = false
      if (entry.snapshot.phase === 'live' && !entry.documentHidden)
        scheduleFirstFrameWatchdog(entry)
    }
  }
  if (patch.mode === 'view' || (patch.phase && patch.phase !== 'live')) {
    entry.wheel?.stop()
    entry.moves.clear()
    entry.clipboard.cancelInput(true)
    if (patch.mode === 'view') entry.keyTracker.clear()
    if (patch.mode === 'view' && entry.snapshot.mode === 'control')
      entry.clipboard.forgetSharedText()
  }
  if (patch.mode && patch.mode !== entry.snapshot.mode && !patch.cursor) {
    const cursor = patch.mode === 'view' ? entry.pointer.watched() : undefined
    patch.cursor = cursor ?? { x: 0.5, y: 0.5, visible: false, shape: 'arrow' }
  }
  if (patch.hasFirstFrame === false || patch.attached === false) patch.shortcutFrame = false
  if ('locked' in patch) patch.lockAfterSeq = patch.locked ? entry.afterSeq : undefined
  entry.snapshot = { ...entry.snapshot, ...patch }
  if (patch.phase || patch.viewerId || patch.activeDisplayIndex !== undefined || patch.watchOnly)
    syncDisplay(entry, patch)
  if (reset && (wasPainted || restored || changedDisplay)) recoverDisplay(entry)
  else if (options?.confirmingSelection) recoverDisplay(entry, false)
  syncNativeCursor(entry)
  useRemoteDesktopSessionsStore.setState((state) => ({
    byKey: { ...state.byKey, [entry.key]: entry.snapshot },
    ...(options?.setLastActive ? { lastActiveKey: entry.key } : {}),
  }))
}

function upsertActivity(
  entry: ManagedSession,
  status: RemoteDesktopActivityEntry['status'],
  closeReason?: ViewerCloseReason,
): void {
  const now = transport.now()
  if (!entry.activityId) {
    entry.activityId = `rd-act-${now}-${activityCounter++}`
  }
  const id = entry.activityId
  useRemoteDesktopSessionsStore.setState((state) => {
    const existing = state.recentActivity.find((item) => item.id === id)
    const nextItem: RemoteDesktopActivityEntry = existing
      ? {
          ...existing,
          hostName: entry.hostName,
          routeKind: entry.snapshot.routeKind ?? existing.routeKind,
          status,
          endedAt: status === 'closed' ? (existing.endedAt ?? now) : null,
          ...(closeReason ? { closeReason } : {}),
        }
      : {
          id,
          hostId: entry.hostId,
          hostName: entry.hostName,
          routeKind: entry.snapshot.routeKind,
          nodeName: entry.snapshot.nodeName,
          startedAt: entry.snapshot.connectedAt ?? now,
          endedAt: status === 'closed' ? now : null,
          status,
          ...(closeReason ? { closeReason } : {}),
        }
    const rest = state.recentActivity.filter((item) => item.id !== id)
    return { recentActivity: [nextItem, ...rest].slice(0, MAX_RECENT_ACTIVITY) }
  })
}

/** Closes the entry of a connection that went live, unless it is closed already. */
function closeOpenActivity(entry: ManagedSession): void {
  const { recentActivity } = useRemoteDesktopSessionsStore.getState()
  const current = recentActivity.find((item) => item.id === entry.activityId)
  if (current && current.status !== 'closed') upsertActivity(entry, 'closed', 'host_disconnected')
}

function lastConnectionPatch(
  { snapshot }: ManagedSession,
  closeReason: RemoteDesktopCloseReason = 'host_disconnected',
): Partial<RemoteDesktopSessionSnapshot> {
  const { connectedAt, routeKind, phase } = snapshot
  if (connectedAt === null || !isRemoteDesktopSessionAlive(phase)) return {}
  return {
    lastConnection: { startedAt: connectedAt, endedAt: transport.now(), routeKind, closeReason },
  }
}

function nowMonotonicUs(): number {
  return Math.round(transport.monotonicMs() * 1000)
}

function sendAck(
  entry: ManagedSession,
  ack: { seq: number; recvAtUs?: number; bytes?: number; decodeMs?: number },
): void {
  if (entry.binary) {
    entry.binary.send({
      type: 'video.ack',
      seq: ack.seq,
      ...(ack.recvAtUs !== undefined ? { recvAtUs: ack.recvAtUs } : {}),
      ...(ack.bytes !== undefined ? { bytes: ack.bytes } : {}),
      ...(ack.decodeMs !== undefined ? { decodeMs: Math.round(ack.decodeMs * 10) / 10 } : {}),
    })
    return
  }
  const id = entry.snapshot.viewerId
  if (!id) return
  void transport
    .request(entry.hostId, 'remoteDesktop.ack', {
      viewerId: id,
      seq: ack.seq,
      ...(ack.recvAtUs !== undefined ? { recvAtUs: ack.recvAtUs } : {}),
      ...(ack.bytes !== undefined ? { bytes: ack.bytes } : {}),
      ...(ack.decodeMs !== undefined ? { decodeMs: Math.round(ack.decodeMs * 10) / 10 } : {}),
    })
    .catch(() => {})
}

function flushDeferredAcks(entry: ManagedSession): void {
  if (entry.decoder && entry.decoder.decodeQueueSize > 2) return
  const queued = entry.deferredAcks.splice(0)
  for (const ack of queued) sendAck(entry, ack)
}

function requestFreshKeyframe(entry: ManagedSession, force = false): void {
  if (entry.snapshot.notice?.code === 'display_asleep' && !entry.sleep.waking) return
  const now = transport.monotonicMs()
  const wait = entry.lastKeyframeReqAt + KEYFRAME_REQUEST_THROTTLE_MS - now
  if (!force && wait > 0) {
    if (!entry.snapshot.hasFirstFrame && entry.retryPicture === undefined) {
      entry.retryPicture = setTimeout(() => {
        entry.retryPicture = undefined
        recoverDisplay(entry)
      }, Math.ceil(wait))
    }
    return
  }
  clearPictureRetry(entry)
  entry.lastKeyframeReqAt = now

  if (entry.binary) return entry.binary.send({ type: 'video.requestKeyframe' })
  const { viewerId } = entry.snapshot
  if (!viewerId) return
  const { hostId, connectEpoch, target } = entry
  const { revision } = target
  const current = () => entry.connectEpoch === connectEpoch && entry.snapshot.viewerId === viewerId
  void transport.request(hostId, 'remoteDesktop.requestKeyframe', { viewerId }).catch(async () => {
    if (!current() || revision !== target.revision) return
    try {
      await transport.request(hostId, 'remoteDesktop.pause', { viewerId, paused: true })
      if (current())
        await transport.request(hostId, 'remoteDesktop.pause', { viewerId, paused: false })
    } catch {
      // Subsequent frames or the watchdog will retry.
    }
  })
}

function sendPause(entry: ManagedSession, paused: boolean): void {
  if (entry.binary) {
    entry.binary.send({ type: 'video.pause', paused })
    return
  }
  const id = entry.snapshot.viewerId
  if (!id) return
  void transport
    .request(entry.hostId, 'remoteDesktop.pause', { viewerId: id, paused })
    .catch(() => {})
}

/** Sends input in the order it was given, a paste that is not on its way yet included. */
function sendInputToEntry(entry: ManagedSession, event: RemoteDesktopInputEvent): void {
  const epoch = entry.connectEpoch
  entry.clipboard.noteInput(event)
  const generation = entry.clipboard.generation
  const send = () => {
    if (
      entry.connectEpoch === epoch &&
      generation === entry.clipboard.generation &&
      controlled(entry.hostId, event) === entry &&
      (entry.snapshot.notice?.code !== 'display_asleep' ||
        entry.sleep.takeWake(event, transport.monotonicMs()))
    )
      return sendInputNow(entry, roundedPosition(event))
  }
  const write = () => entry.clipboard.afterPaste(event, send)
  if (event.kind === 'mouseMove') return entry.moves.move(write)
  entry.moves.flush()
  void write()
}

function sendInputNow(
  entry: ManagedSession,
  event: RemoteDesktopInputEvent,
): void | Promise<unknown> {
  if (entry.binary) {
    entry.binary.send({ type: 'input', event })
    return
  }
  const id = entry.snapshot.viewerId
  if (!id) return
  void transport
    .request(entry.hostId, 'remoteDesktop.input', { viewerId: id, event })
    .catch(() => {})
}

function sendReleaseAllToEntry(entry: ManagedSession): void {
  if (entry.binary) {
    entry.binary.send({ type: 'input.releaseAll' })
    return
  }
  const id = entry.snapshot.viewerId
  if (!id) return
  void transport.request(entry.hostId, 'remoteDesktop.releaseAll', { viewerId: id }).catch(() => {})
}

function clipboardOf(entry: () => ManagedSession, hostId: string | null): DesktopClipboard {
  return new DesktopClipboard({
    own: deviceClipboard(),
    hostId,
    fileAction: (m) => entry().binary?.send(m),
    active: () => {
      const { mode, sharesClipboard, locked } = entry().snapshot
      return mode === 'control' && sharesClipboard && !locked
    },
    aim: (id) => entry().binary?.send({ type: 'clipboard.target', id }),
    send: (part) => entry().binary?.send(part),
    type: (event) => sendInputNow(entry(), event),
    say: (clipboardNotice) => {
      const session = entry()
      if (session.snapshot.clipboardNotice === clipboardNotice) return
      // A display reset already publishes the snapshot that cancels this progress.
      if (!clipboardNotice && session.target.selecting)
        session.snapshot = { ...session.snapshot, clipboardNotice }
      else commitSnapshot(session, { clipboardNotice })
    },
  })
}

function releaseEntryInputs(entry: ManagedSession, all = false): void {
  entry.clipboard.cancelInput(all)
  entry.moves.clear()
  entry.wheel?.stop()
  if (entry.snapshot.phase !== 'live' || entry.snapshot.mode !== 'control') {
    entry.keyTracker.clear()
    return
  }
  for (const event of entry.keyTracker.releaseAll()) sendInputNow(entry, event)
  sendReleaseAllToEntry(entry)
}

function scheduleConnectTimeout(entry: ManagedSession, epoch: number): void {
  clearConnectTimer(entry)
  const timeoutMs = transport.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  entry.connectTimer = setTimeout(() => {
    entry.connectTimer = null
    if (entry.connectEpoch !== epoch) return
    if (!isOpening(entry.snapshot.phase)) return
    connectionFailed(entry, { code: 'timeout', errorReason: 'connect_timeout', message: '' })
  }, timeoutMs)
}

function scheduleFirstFrameWatchdog(entry: ManagedSession): void {
  watchFirstFrame(
    entry,
    () => {
      if (entry.snapshot.resumingPreview) commitSnapshot(entry, { resumingPreview: false })
      recoverDisplay(entry, false)
    },
    () => {
      const message = 'No new picture arrived. Try again.'
      connectionFailed(entry, { code: 'frame_timeout', message }, true)
    },
  )
}

function recordDrop(entry: ManagedSession): void {
  const sample = entry.metrics.drop(transport.monotonicMs())
  if (sample) commitSnapshot(entry, sample)
}

type ViewerNotice = Extract<RemoteDesktopHostToViewerControl, { type: 'notice' }>
function applyNotice(entry: ManagedSession, event: Omit<ViewerNotice, 'type'>): void {
  const { code, message, afterSeq } = event
  if (!isRemoteDesktopNoticeCode(code)) return
  const asleep = entry.snapshot.notice?.code === 'display_asleep'
  if (code === 'screen_locked') {
    entry.afterSeq = afterSeq
    clearWatchdogs(entry)
    releaseEntryInputs(entry, true)
    if (afterSeq === undefined) {
      entry.lockedAt = transport.monotonicMs()
      return commitSnapshot(entry, { locked: 'dark' })
    }
    // Only a numbered host reports sleep again if the display is still off.
    if (asleep) entry.sleep.clear()
    commitSnapshot(entry, {
      ...lockedPicture(entry, afterSeq),
      ...(asleep ? { notice: null } : {}),
    })
    if (asleep && waitingForPicture(entry)) requestFreshKeyframe(entry, true)
    return
  }
  if (code === 'screen_unlocked') {
    if (entry.snapshot.locked && entry.keyTracker.size) releaseEntryInputs(entry)
    if (!asleep && entry.snapshot.hasFirstFrame) return commitSnapshot(entry, { locked: null })
    if (!asleep && awaitingUnlockPicture(entry)) return
    if (asleep) entry.sleep.clear()
    clearWatchdogs(entry)
    commitSnapshot(entry, { unlocking: true, ...(asleep ? { notice: null } : {}) })
    return recoverDisplay(entry)
  }
  const shown = entry.snapshot.notice
  const notice = remoteDesktopNoticeAfter(shown, { code, message }, entry.snapshot.hasFirstFrame)
  if (notice === shown) return
  if (code === 'capture_failed' && !canReportCaptureFailure(entry)) return
  if (code === 'display_asleep' || code === 'capture_failed') {
    releaseEntryInputs(entry)
    if (code === 'display_asleep' || awaitingUnlockPicture(entry)) clearWatchdogs(entry)
    else clearPictureRetry(entry)
    entry.jpeg = null
    entry.decodeStartByTs.clear()
    if (code === 'display_asleep') entry.sleep.start(nowMonotonicUs())
    else entry.sleep.clear()
    const cover = code === 'display_asleep' && entry.snapshot.locked === 'pictured'
    commitSnapshot(entry, { notice, hasFirstFrame: false, ...(cover ? { locked: 'dark' } : {}) })
    return
  }
  if (code === 'permission_lost' || code === 'no_active_display') releaseEntryInputs(entry)
  entry.sleep.clear()
  commitSnapshot(entry, { notice })
  if (awaitingUnlockPicture(entry)) {
    if (pictureSuspended(entry)) clearWatchdogs(entry)
    else if (!entry.watchdogTimers.length) recoverDisplay(entry)
  } else if (code === 'display_ready' && shown?.code === 'capture_failed')
    scheduleFirstFrameWatchdog(entry)
}

function recordFrameMetrics(
  entry: ManagedSession,
  seq: number,
  nextDecodeMs?: number,
  width?: number,
  height?: number,
): void {
  const now = transport.monotonicMs()
  entry.drawnSeq = seq
  entry.target.presented()
  const metrics = entry.metrics.frame(now, nextDecodeMs)
  const prevRes = entry.snapshot.resolution
  const resolution =
    width && height
      ? prevRes && prevRes.width === width && prevRes.height === height
        ? prevRes
        : { width, height }
      : prevRes

  const awake = entry.sleep.waking || entry.snapshot.notice?.code === 'capture_failed'
  const pictured =
    awaitingUnlockPicture(entry) ||
    (entry.snapshot.locked === 'dark' &&
      (entry.afterSeq !== undefined || now - entry.lockedAt > 3_000))
  if (entry.sleep.waking && entry.keyTracker.size) releaseEntryInputs(entry)
  if (awake) entry.sleep.clear()
  if (entry.watchdogTimers.length || entry.retryPicture !== undefined) clearWatchdogs(entry)
  entry.returning = false
  if (
    !metrics &&
    entry.snapshot.hasFirstFrame &&
    entry.snapshot.shortcutFrame &&
    !entry.snapshot.heldFrame &&
    !awake &&
    !pictured &&
    resolution === prevRes
  )
    return
  commitSnapshot(entry, {
    hasFirstFrame: true,
    shortcutFrame: !entry.documentHidden,
    resumingPreview: false,
    heldFrame: false,
    lastFrameDataUrl: null,
    ...(awake || entry.snapshot.notice?.code === 'display_waiting' ? { notice: null } : {}),
    ...(pictured ? { locked: entry.snapshot.unlocking ? null : ('pictured' as const) } : {}),
    resolution,
    ...metrics,
  })
}

function processVideoPacket(entry: ManagedSession, packet: RemoteDesktopVideoPacket): void {
  const bytes = packet.payload
  const packetBytes = bytes.byteLength + REMOTE_DESKTOP_VIDEO_HEADER_BYTES
  const recvAtUs = nowMonotonicUs()
  if (
    !entry.target.accepts(packet.displayIndex) ||
    (entry.afterSeq !== undefined && packet.seq <= entry.afterSeq)
  ) {
    if (packet.kind !== 'config') sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
    return
  }
  if (entry.snapshot.cursorIncluded !== packet.cursorIncluded) {
    commitSnapshot(entry, { cursorIncluded: packet.cursorIncluded })
  }
  entry.metrics.packet(transport.monotonicMs(), packetBytes, packet.kind === 'key')
  const waking = entry.sleep.waking
  const fresh = packet.kind !== 'config' && entry.sleep.fresh(packet.timestampUs, recvAtUs)
  if (!waking && entry.sleep.waking) {
    // A late pre-sleep JPEG must not occupy the decoder slot of the only wake frame.
    entry.jpeg = null
    if (!entry.documentHidden) scheduleFirstFrameWatchdog(entry)
  }

  if (packet.kind === 'jpeg') {
    if (entry.jpeg) {
      recordDrop(entry)
      sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
      return
    }
    sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
    // A new display or connection drops this packet, even if it later chooses the same index.
    entry.jpeg = packet
    const startedAt = transport.monotonicMs()
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blob = new Blob([copy], { type: 'image/jpeg' })
    void createImageBitmap(blob)
      .then((bitmap) => {
        const width = bitmap.width
        const height = bitmap.height
        try {
          if (!fresh || entry.jpeg !== packet || !entry.target.accepts(packet.displayIndex)) return
          if (!entry.sink || entry.sink.drawFrame(bitmap, width, height) === false) return
        } finally {
          bitmap.close()
        }
        const elapsed = transport.monotonicMs() - startedAt
        recordFrameMetrics(entry, packet.seq, elapsed, width, height)
        sendAck(entry, { seq: packet.seq, decodeMs: elapsed })
      })
      .catch(() => {})
      .finally(() => {
        if (entry.jpeg !== packet) return
        entry.jpeg = null
        if (!entry.snapshot.hasFirstFrame) recoverDisplay(entry, false)
      })
    return
  }

  if (!transport.supportsWebCodecs()) {
    sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
    return
  }

  if (packet.kind === 'config') {
    closeDecoder(entry)
    const codecString = avcCodecFromConfig(bytes)
    const description = new Uint8Array(bytes.byteLength)
    description.set(bytes)
    let decoded = false
    try {
      const decoder = new VideoDecoder({
        output: (frame) => {
          if (entry.decoder !== decoder) return frame.close()
          decoded = true
          const meta = entry.decodeStartByTs.get(frame.timestamp)
          entry.decodeStartByTs.delete(frame.timestamp)
          const elapsed = meta ? transport.monotonicMs() - meta.startedAt : undefined
          if (decoder.decodeQueueSize > 1 || !meta?.fresh || !entry.target.accepts(meta.display)) {
            frame.close()
            recordDrop(entry)
            if (meta && elapsed !== undefined) sendAck(entry, { seq: meta.seq, decodeMs: elapsed })
            flushDeferredAcks(entry)
            return
          }
          const width = frame.displayWidth || frame.codedWidth
          const height = frame.displayHeight || frame.codedHeight
          try {
            if (entry.sink && entry.sink.drawFrame(frame, width, height) !== false)
              recordFrameMetrics(entry, meta.seq, elapsed, width, height)
          } finally {
            if (!entry.snapshot.hasFirstFrame) recoverDisplay(entry, false)
            frame.close()
            sendAck(entry, { seq: meta.seq, decodeMs: elapsed })
            flushDeferredAcks(entry)
          }
        },
        error: () => {
          if (entry.decoder !== decoder) return
          if (!decoded) entry.hardwareDecodingFailed = true
          closeDecoder(entry)
          requestFreshKeyframe(entry)
        },
      })
      decoder.configure({
        codec: codecString,
        description,
        // Chromium decodes only in hardware when asked to prefer it.
        hardwareAcceleration: entry.hardwareDecodingFailed ? 'no-preference' : 'prefer-hardware',
        optimizeForLatency: true,
      })
      entry.decoder = decoder
      entry.configSeq = packet.seq
      entry.decoderNeedsKey = true
    } catch {
      closeDecoder(entry)
      requestFreshKeyframe(entry)
    }
    return
  }

  const decoder = entry.decoder
  if (!decoder || decoder.state !== 'configured') {
    sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
    requestFreshKeyframe(entry)
    return
  }
  if (entry.decoderNeedsKey && packet.kind !== 'key') {
    sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
    requestFreshKeyframe(entry)
    return
  }

  if (decoder.decodeQueueSize > 2) {
    entry.deferredAcks.push({ seq: packet.seq, recvAtUs, bytes: packetBytes })
    if (entry.deferredAcks.length > 32) entry.deferredAcks.shift()
  } else {
    sendAck(entry, { seq: packet.seq, recvAtUs, bytes: packetBytes })
  }

  try {
    const chunkData = new Uint8Array(bytes.byteLength)
    chunkData.set(bytes)
    // A host timestamp can repeat across a canvas handoff. Correlate decoder outputs locally.
    const ts = ++entry.decodeId
    entry.decodeStartByTs.set(ts, {
      seq: packet.seq,
      display: packet.displayIndex,
      startedAt: transport.monotonicMs(),
      fresh,
    })
    if (entry.decodeStartByTs.size > 24) {
      const oldestKey = entry.decodeStartByTs.keys().next().value
      if (oldestKey !== undefined) entry.decodeStartByTs.delete(oldestKey)
    }
    const chunk = new EncodedVideoChunk({
      type: packet.kind === 'key' ? 'key' : 'delta',
      timestamp: ts,
      data: chunkData,
    })
    decoder.decode(chunk)
    entry.decoderNeedsKey = false
  } catch {
    requestFreshKeyframe(entry)
  }
}

function teardownTransport(entry: ManagedSession, notifyRemoteClose: boolean): void {
  entry.access.disconnect()
  entry.clipboard.cancelInput(true)
  clearTimeout(entry.privacyTimer)
  entry.wheel?.stop()
  entry.moves.clear()
  entry.pointer.attach(undefined)
  entry.pointer = new DesktopCursor()
  entry.keyTracker.clear()
  clearPing(entry)
  clearConnectTimer(entry)
  clearWatchdogs(entry)
  clearIdleTimer(entry)
  entry.endOpening?.()
  entry.cancelReturn?.()
  entry.cancelReturn = null
  entry.jpeg = null
  entry.openBuffer?.clear()
  entry.openBuffer = null
  entry.rpcUnsub?.()
  entry.rpcUnsub = null
  entry.binaryUnsub?.()
  entry.binaryUnsub = null
  entry.sink?.audio?.attach(null)
  const activeBinary = entry.binary
  entry.binary = null
  activeBinary?.close()
  closeDecoder(entry)
  const viewerId = entry.snapshot.viewerId
  if (notifyRemoteClose && !activeBinary && viewerId) {
    void transport.request(entry.hostId, 'remoteDesktop.close', { viewerId }).catch(() => {})
  }
}

/** Keep the last visible picture while reopening a broken line. */
function comeBack(entry: ManagedSession, immediate = false): void {
  entry.returning = true
  commitSnapshot(entry, {
    viewerId: null,
    relayConsent: undefined,
    phase: 'reconnecting',
    ...updatePrivacy(entry, { type: 'reconnecting' }),
    ...reconnectingPicture(entry),
    lockAfterSeq: undefined,
    hasFirstFrame: false,
    fps: 0,
    rttMs: null,
    decodeMs: null,
    bitrateKbps: 0,
    idrPerMin: 0,
    droppedFrames: 0,
    hostStats: null,
    capabilities: [],
  })
  const reopen = () => startConnection(entry, { automatic: true })
  if (immediate) return reopen()
  const now = transport.monotonicMs()
  entry.cancelReturn = waitForRemoteDesktopReturn(entry.hostId, entry.comeback, now, reopen)
}

/** A connection that brought no picture: the next try for one that broke, else the reason. */
function connectionFailed(
  entry: ManagedSession,
  viewerError: RemoteDesktopViewerError,
  notifyRemoteClose = false,
): void {
  const retry = entry.endOpening?.(viewerError)
  entry.connectEpoch += 1
  teardownTransport(entry, notifyRemoteClose)
  if (entry.returning && entry.snapshot.attached && entry.comeback.possibleAfter(viewerError)) {
    return comeBack(entry, retry)
  }
  finishSession(entry, viewerError)
  closeOpenActivity(entry)
}

/** The host ended the session. */
function sessionClosed(entry: ManagedSession, reason: RemoteDesktopCloseReason): void {
  entry.connectEpoch += 1
  teardownTransport(entry, false)
  if (entry.snapshot.attached && remoteDesktopReturnsAfter(reason)) {
    entry.comeback.dropped(transport.monotonicMs())
    return comeBack(entry)
  }
  finishSession(entry, reason)
  upsertActivity(entry, 'closed', reason)
}

function finishSession(
  entry: ManagedSession,
  result: ViewerCloseReason | RemoteDesktopViewerError,
  provided?: string | null,
  moved = false,
): void {
  entry.pendingIntent = false
  const reason = typeof result === 'string' && result !== 'user_disconnected' ? result : undefined
  commitSnapshot(entry, {
    ...(typeof result === 'string'
      ? { phase: 'closed', closedReason: result }
      : { phase: 'error', viewerError: result }),
    ...updatePrivacy(entry, { type: 'ended' }),
    ...(moved ? {} : lastConnectionPatch(entry, reason)),
    lastFrameDataUrl: thumbnail(entry, provided),
    attached: entry.sink !== null,
    ...(entry.snapshot.activeController?.viewerId === entry.snapshot.viewerId
      ? { activeController: null, agentOperator: null }
      : {}),
    viewerId: null,
    relayConsent: undefined,
    pausedAt: null,
    pauseExpiresAt: null,
    fps: 0,
    bitrateKbps: 0,
  })
}

function applyDisplays(
  entry: ManagedSession,
  change: Pick<RemoteDesktopSessionSnapshot, 'displays' | 'activeDisplayIndex'>,
  ready?: Partial<RemoteDesktopSessionSnapshot>,
): void {
  const { displays, activeDisplayIndex } = change
  const selecting = entry.target.selecting
  const index = entry.target.report(activeDisplayIndex, displays)
  const restored =
    entry.snapshot.notice?.code === 'no_active_display' &&
    displays.some((display) => display.index === activeDisplayIndex)
  commitSnapshot(
    entry,
    {
      ...ready,
      ...(!ready || displays.length ? { displays } : {}),
      activeDisplayIndex: index,
      ...(restored ? { notice: null } : {}),
    },
    { confirmingSelection: selecting },
  )
}

function recoverDisplay(entry: ManagedSession, force = true): void {
  if (!waitingForPicture(entry) || pictureSuspended(entry)) return
  if (awaitingUnlockPicture(entry) && !entry.watchdogTimers.length)
    scheduleFirstFrameWatchdog(entry)
  if (!entry.target.selecting) requestFreshKeyframe(entry, force)
}

type ConnectionOptions = RemoteDesktopAttachOptions & {
  bypassP2pBackoff?: boolean
  /** Continues the dropped connection: its activity entry, start time and last picture stay. */
  automatic?: boolean
  retry?: boolean
}

function startConnection(entry: ManagedSession, options?: ConnectionOptions): void {
  if (entry.hostId === null && remoteDesktopStop(null)) return forgetRemoteDesktopHost(null)
  const { mode: requestedMode, ...selection } = entry.access.open(entry.snapshot, options)
  const lastFrameDataUrl = thumbnail(entry)
  const previous = options?.automatic ? {} : lastConnectionPatch(entry)
  teardownTransport(entry, true)
  const epoch = ++entry.connectEpoch
  if (options?.automatic) watchOpening(entry)
  else {
    closeOpenActivity(entry)
    entry.activityId = null
    entry.returning = false
    entry.comeback = new RemoteDesktopComeback()
  }
  entry.metrics = new FrameMetrics()
  entry.target = new RemoteDesktopPictureTarget()
  entry.lastKeyframeReqAt = 0

  const requestedCodec: RemoteDesktopCodec = transport.supportsWebCodecs() ? 'h264' : 'jpeg'
  const quality = loadQuality(entry, options?.quality)
  commitSnapshot(
    entry,
    {
      hostName: entry.hostName,
      lastFrameDataUrl,
      ...previous,
      phase: options?.automatic ? 'reconnecting' : 'connecting',
      privacy: options?.automatic ? entry.snapshot.privacy : null,
      relayConsent: undefined,
      mode: requestedMode,
      quality: quality instanceof Promise ? undefined : quality,
      ...selection,
      cursor: { x: 0.5, y: 0.5, visible: false, shape: 'arrow' },
      cursorIncluded: true,
      viewerId: null,
      codec: requestedCodec,
      hasFirstFrame: false,
      resumingPreview: false,
      notice: null,
      locked: null,
      closedReason: null,
      viewerError: null,
      fps: 0,
      rttMs: null,
      decodeMs: null,
      bitrateKbps: 0,
      idrPerMin: 0,
      droppedFrames: 0,
      hostStats: null,
      capabilities: [],
      ...(options?.automatic
        ? {}
        : { routeKind: null, nodeName: undefined, connectedAt: null, heldFrame: false }),
      pausedAt: null,
      pauseExpiresAt: null,
    },
    { setLastActive: true },
  )
  scheduleConnectTimeout(entry, epoch)
  if (!(quality instanceof Promise)) return openViewer(entry, epoch, options)
  void quality.then((selected) => {
    if (entry.connectEpoch !== epoch) return
    if (selected) commitSnapshot(entry, { quality: selected })
    openViewer(entry, epoch, options)
  })
}

function openViewer(entry: ManagedSession, epoch: number, options?: ConnectionOptions): void {
  const pictureViewer = trackPictureViewer(entry, commitSnapshot)
  const { mode: requestedMode, codec: requestedCodec } = entry.snapshot
  const continuing = !!(options?.automatic || options?.replaces)

  const retrying = options?.automatic || options?.bypassP2pBackoff || options?.retry
  const displayIndex =
    options?.displayIndex ?? (retrying ? entry.snapshot.activeDisplayIndex : undefined)
  const openParams = () => ({
    mode: requestedMode,
    ...(displayIndex !== undefined ? { displayIndex } : {}),
    ...qualityParams(entry),
    ...(options?.replaces ? { replaces: options.replaces } : {}),
    codec: requestedCodec,
    localCursor: true,
    cursorImages: true,
  })
  const startLegacyRpc = (fallbackRoute?: RemoteDesktopRouteKind): void => {
    if (entry.connectEpoch !== epoch) return
    entry.sink?.audio?.attach(null)
    entry.binary = null
    commitSnapshot(entry, {
      ownLane: false,
      ...updatePrivacy(entry, { type: 'ended' }),
      ...(fallbackRoute ? { routeKind: fallbackRoute } : {}),
    })
    const openBuffer = new RemoteDesktopOpenEventBuffer()
    entry.openBuffer = openBuffer

    const applyEvent = (event: RemoteDesktopEvent): void => {
      if (entry.connectEpoch !== epoch) return
      switch (event.type) {
        case 'remoteDesktop.status': {
          entry.access.probe = undefined
          const { displays, activeController, agentOperator } = event.status
          const { target } = entry
          const index = target.status(displays, (revision) => {
            // Publish the new index first. A newer user choice takes precedence.
            queueMicrotask(() => {
              const { viewerId } = entry.snapshot
              if (viewerId && entry.target === target && target.revision === revision)
                void writeDisplaySelection(entry, viewerId)
            })
          })
          commitSnapshot(entry, {
            activeController,
            agentOperator,
            ...(displays.length
              ? { displays, activeDisplayIndex: index ?? entry.snapshot.activeDisplayIndex }
              : {}),
          })
          break
        }
        case 'remoteDesktop.frame':
          if (event.viewerId !== entry.snapshot.viewerId) return
          processVideoPacket(entry, {
            kind: event.kind,
            displayIndex: event.displayIndex,
            cursorIncluded: event.cursorIncluded,
            hardwareEncoded: event.hardwareEncoded,
            seq: event.seq,
            timestampUs: event.timestampUs,
            width: event.width,
            height: event.height,
            payload: event.data instanceof Uint8Array ? event.data : new Uint8Array(0),
          })
          break
        case 'remoteDesktop.cursorImage':
        case 'remoteDesktop.cursor': {
          if (event.viewerId !== entry.snapshot.viewerId) return
          const images = entry.snapshot.capabilities.includes('cursor.image')
          if (event.type === 'remoteDesktop.cursorImage') entry.pointer.add(event.image, images)
          else entry.pointer.receive(event, images)
          showWatchedCursor(entry)
          break
        }
        case 'remoteDesktop.displays':
          if (event.viewerId !== entry.snapshot.viewerId) return
          applyDisplays(entry, event)
          break
        case 'remoteDesktop.modeChanged':
          if (event.viewerId !== entry.snapshot.viewerId) return
          commitSnapshot(entry, entry.access.changed(entry.snapshot, event))
          applyHandoff(entry)
          break
        case 'remoteDesktop.notice':
          if (event.viewerId !== entry.snapshot.viewerId) return
          applyNotice(entry, event)
          break
        case 'remoteDesktop.stats':
          if (event.viewerId !== entry.snapshot.viewerId) return
          if (entry.metrics.hostDue(transport.monotonicMs()))
            commitSnapshot(entry, { hostStats: event.stats })
          break
        case 'remoteDesktop.closed':
          if (event.viewerId !== entry.snapshot.viewerId) return
          sessionClosed(entry, event.reason)
          break
      }
    }

    entry.rpcUnsub = transport.subscribe(entry.hostId, (event) => {
      if (entry.connectEpoch !== epoch || entry.openBuffer !== openBuffer) return
      openBuffer.push(event, applyEvent)
    })

    void transport
      .request(entry.hostId, 'remoteDesktop.open', openParams())
      .then((res) => {
        if (entry.connectEpoch !== epoch) {
          openBuffer.clear()
          void transport
            .request(entry.hostId, 'remoteDesktop.close', { viewerId: res.viewerId })
            .catch(() => {})
          return
        }
        entry.endOpening?.()
        clearConnectTimer(entry)
        pictureViewer(res.viewerId)
        fitCanvas(entry, res.width, res.height)
        commitSnapshot(entry, {
          viewerId: res.viewerId,
          mode: res.mode,
          ...entry.access.ready(res.mode, requestedMode, !!res.activeController, continuing),
          codec: res.codec,
          displays: res.displays,
          activeDisplayIndex: entry.target.report(res.activeDisplayIndex, res.displays),
          activeController: res.activeController,
          capabilities: knownRemoteDesktopCapabilities(res.capabilities),
          resolution:
            res.width > 0 && res.height > 0 ? { width: res.width, height: res.height } : null,
          phase: 'live',
          connectedAt: entry.snapshot.connectedAt ?? transport.now(),
        })
        const { routeKind } = entry.snapshot
        entry.comeback.live(routeKind ?? undefined, undefined, transport.monotonicMs())
        upsertActivity(entry, 'live')
        openBuffer.resolve(res.viewerId, applyEvent)
        if (entry.connectEpoch === epoch) watchLive(entry)
      })
      .catch((err) => {
        openBuffer.clear()
        if (entry.connectEpoch !== epoch) return
        const msg = errorMessage(err)
        const rawData = (err as { data?: Record<string, unknown> } | null)?.data
        connectionFailed(entry, {
          code: (err as { code?: string } | null)?.code ?? 'unavailable',
          message: msg,
          ...(isRemoteDesktopErrorReason(rawData?.errorReason)
            ? { errorReason: rawData.errorReason }
            : {}),
          ...(rawData?.officialRelayRestricted === true ? { officialRelayRestricted: true } : {}),
          ...(typeof rawData?.p2pReason === 'string' ? { p2pReason: rawData.p2pReason } : {}),
        })
      })
  }

  const applyBinaryControl = (msg: RemoteDesktopHostToViewerControl, source?: string): void => {
    if (entry.connectEpoch !== epoch) return
    switch (msg.type) {
      case 'session.ready': {
        pictureViewer(source ?? msg.viewerId)
        entry.sink?.audio?.output?.(msg.capabilities)
        if (msg.agentOperator !== undefined) entry.access.probe = undefined
        entry.clipboard.supportsImages =
          msg.clipboard === true && !!msg.capabilities?.includes('clipboard.image')
        fitCanvas(entry, msg.width, msg.height)
        applyDisplays(entry, msg, {
          viewerId: msg.viewerId,
          ...(msg.mode ? { mode: msg.mode } : {}),
          ...entry.access.ready(msg.mode, requestedMode, !!msg.activeController, continuing),
          codec: msg.codec,
          capabilities: knownRemoteDesktopCapabilities(msg.capabilities, true),
          ...updatePrivacy(entry, msg),
          ...(msg.activeController !== undefined ? { activeController: msg.activeController } : {}),
          ...(msg.agentOperator !== undefined ? { agentOperator: msg.agentOperator } : {}),
          sharesClipboard: msg.clipboard === true,
          ...(msg.width > 0 && msg.height > 0
            ? { resolution: { width: msg.width, height: msg.height } }
            : {}),
        })
        applyHandoff(entry)
        break
      }
      case 'displays.changed':
        applyDisplays(entry, msg)
        break
      case 'cursor.image':
      case 'cursor.state': {
        const images = entry.snapshot.capabilities.includes('cursor.image')
        if (msg.type === 'cursor.image') entry.pointer.add(msg, images)
        else entry.pointer.receive(msg, images)
        showWatchedCursor(entry)
        break
      }
      case 'mode.changed':
        if (entry.snapshot.viewerId && msg.viewerId !== entry.snapshot.viewerId) return
        commitSnapshot(entry, entry.access.changed(entry.snapshot, msg))
        applyHandoff(entry)
        break
      case 'audio.mute.state':
        entry.sink?.audio?.receive(msg)
        break
      case 'privacy.changed':
        if (entry.snapshot.viewerId) commitSnapshot(entry, updatePrivacy(entry, msg))
        break
      case 'notice':
        applyNotice(entry, msg)
        break
      case 'session.stats': {
        if (!entry.metrics.hostDue(transport.monotonicMs())) break
        const hostStats: RemoteDesktopSessionStats & { type?: string } = { ...msg }
        delete hostStats.type
        commitSnapshot(entry, { hostStats })
        break
      }
      case 'session.closed':
        sessionClosed(entry, msg.reason)
        break
      case 'clipboard.files':
        return entry.clipboard.fileStatus(msg)
      case 'clipboard.image':
        return entry.clipboard.imageStatus(msg.status, msg.id)
      case 'clipboard':
      case 'clipboard.long':
        if (!controlled(entry.hostId) || inputCanvas(entry)?.interactive === false) {
          entry.clipboard.forgetSharedText()
        } else if (msg.type === 'clipboard') void entry.clipboard.receive(msg)
        else commitSnapshot(entry, { clipboardNotice: { kind: 'long' } })
        break
      case 'session.pong': {
        const rtt = Math.max(1, Math.round(transport.monotonicMs() - msg.sentAtMs))
        commitSnapshot(entry, { rttMs: rtt })
        break
      }
    }
  }

  const binary = transport.openBinaryViewer(entry.hostId, {
    ...openParams(),
    clipboard: true,
    ...(options?.bypassP2pBackoff ? { bypassP2pBackoff: true } : {}),
    ...(options?.automatic ? entry.comeback.params() : {}),
  })

  if (binary) {
    entry.binary = binary
    entry.sink?.audio?.attach(binary)
    entry.clipboard.reset()
    commitSnapshot(entry, { ownLane: true })
    entry.binaryUnsub = binary.onMessage((inbound) => {
      if (entry.connectEpoch !== epoch || entry.binary !== binary) return
      switch (inbound.type) {
        case 'clip':
          if (binary.writeClip) entry.clipboard.lane(inbound, binary.writeClip)
          break
        case 'rd-consent': {
          if (!entry.snapshot.attached || !binary.answerConsent) {
            disconnectRemoteDesktopSession(entry.hostId, 'cancelled')
            return
          }
          clearConnectTimer(entry)
          const relayConsent = {
            nodeName: inbound.nodeName,
            answer(allow: boolean) {
              // A reply belongs to the open that asked, even if the user has since retried.
              if (entry.connectEpoch !== epoch || entry.snapshot.relayConsent !== relayConsent)
                return
              commitSnapshot(entry, { relayConsent: undefined })
              scheduleConnectTimeout(entry, epoch)
              entry.comeback.nodeDeclined = !allow
              binary.answerConsent?.(allow)
            },
          }
          commitSnapshot(entry, { relayConsent })
          break
        }
        case 'phase':
          if (inbound.routeKind && (inbound.routeKind !== 'rd-relay' || inbound.phase === 'live')) {
            commitSnapshot(entry, { routeKind: inbound.routeKind })
          }
          if (inbound.phase === 'live') {
            const { viewerId } = inbound
            pictureViewer(viewerId)
            entry.endOpening?.()
            clearConnectTimer(entry)
            const keepLive = entry.snapshot.attached || entry.pendingIntent
            const moved = entry.snapshot.phase === 'live' || entry.snapshot.phase === 'paused'
            if (moved && viewerId && viewerId !== entry.comeback.params().replaces) {
              entry.sink?.audio?.moved?.()
              entry.access.handBack?.cancel()
              entry.access.cancelRequest()
              if (waitingForPicture(entry) && !entry.snapshot.locked && !pictureSuspended(entry))
                scheduleFirstFrameWatchdog(entry)
            }
            entry.comeback.live(inbound.routeKind, viewerId, transport.monotonicMs())
            commitSnapshot(entry, {
              phase: keepLive ? 'live' : 'paused',
              nodeName: inbound.routeKind === 'rd-relay' ? inbound.nodeName : undefined,
              relayConsent: undefined,
              connectedAt: entry.snapshot.connectedAt ?? transport.now(),
            })
            upsertActivity(entry, keepLive ? 'live' : 'paused')
            if (entry.connectEpoch === epoch && (!moved || entry.documentHidden)) watchLive(entry)
          } else {
            if (inbound.routeKind === 'rd-relay') scheduleConnectTimeout(entry, epoch)
            if (!entry.returning) commitSnapshot(entry, { phase: inbound.phase })
          }
          break
        case 'control':
          applyBinaryControl(inbound.message, inbound.sourceViewerId)
          break
        case 'audio':
        case 'audio-ended':
        case 'audio-error':
          entry.sink?.audio?.receive(inbound)
          break
        case 'video':
          if (entry.snapshot.routeKind?.includes('relay'))
            entry.clipboard.picture(inbound.packet.payload.length)
          processVideoPacket(entry, inbound.packet)
          break
        case 'fallback-rpc':
          entry.clipboard.supportsImages = false
          clearPing(entry)
          clearPictureRetry(entry)
          releaseEntryInputs(entry)
          entry.target = new RemoteDesktopPictureTarget()
          commitSnapshot(entry, { hasFirstFrame: false, phase: 'connecting', viewerId: null })
          entry.jpeg = null
          closeDecoder(entry)
          entry.binaryUnsub?.()
          entry.binaryUnsub = null
          binary.close()
          entry.binary = null
          startLegacyRpc(inbound.routeKind)
          break
        case 'error':
          connectionFailed(entry, inbound.error)
          break
        case 'closed':
          // Whatever carried it, a picture whose line broke while somebody watches comes back.
          if (!inbound.transportDropped || !entry.snapshot.attached) {
            sessionClosed(entry, inbound.reason ?? 'host_disconnected')
            break
          }
          entry.connectEpoch += 1
          teardownTransport(entry, false)
          entry.comeback.dropped(transport.monotonicMs())
          comeBack(entry)
          break
      }
    })
  } else {
    startLegacyRpc('local')
  }

  void probe(entry, true)
}

function getOrCreateEntry(hostId: string | null, hostName: string): ManagedSession {
  const key = remoteDesktopSessionKey(hostId)
  const existing = managed.get(key)
  if (existing) {
    if (hostName && existing.hostName !== hostName) {
      existing.hostName = hostName
      commitSnapshot(existing, { hostName })
    }
    return existing
  }
  const codec: RemoteDesktopCodec = transport.supportsWebCodecs() ? 'h264' : 'jpeg'
  const initial = createEmptySnapshot(key, hostId, hostName, codec)
  const entry: ManagedSession = {
    key,
    hostId,
    hostName,
    connectEpoch: 0,
    pendingIntent: false,
    access: new ViewerAccess(),
    target: new RemoteDesktopPictureTarget(),
    activityId: null,
    sink: null,
    binary: null,
    binaryUnsub: null,
    rpcUnsub: null,
    openBuffer: null,
    decoder: null,
    decoderNeedsKey: true,
    hardwareDecodingFailed: false,
    decodeId: 0,
    decodeStartByTs: new Map(),
    deferredAcks: [],
    metrics: new FrameMetrics(),
    jpeg: null,
    lastKeyframeReqAt: 0,
    sleep: new DisplaySleep(),
    lockedAt: 0,
    pingSeq: 1,
    pingTimer: null,
    connectTimer: null,
    watchdogTimers: [],
    comeback: new RemoteDesktopComeback(),
    returning: false,
    cancelReturn: null,
    idleTimer: null,
    documentHidden: false,
    moves: new PointerMoves(() => transport.monotonicMs()),
    pointer: new DesktopCursor(),
    keyTracker: new RemoteDesktopKeyTracker(),
    clipboard: clipboardOf(() => entry, hostId),
    snapshot: { ...initial, phase: 'closed', lastConnection: null },
  }
  managed.set(key, entry)
  return entry
}

/** Attach a canvas, reusing the live or paused connection when possible. */
export function attachRemoteDesktopViewer(
  hostId: string | null,
  hostName: string,
  sink: RemoteDesktopCanvasSink,
  options?: RemoteDesktopAttachOptions,
): void {
  const entry = getOrCreateEntry(hostId, hostName)
  if (entry.sink?.small && options?.initialMode && !options.handover) {
    entry.sink.small.mirror = sink
    if (entry.snapshot.phase === 'live') requestFreshKeyframe(entry, true)
    return
  }
  const small = sink.small || entry.sink?.small
  const wasHidden = entry.documentHidden
  entry.documentHidden = isPageHidden()
  const changed = entry.sink !== sink
  if (changed) {
    if (entry.sink) releaseEntryInputs(entry)
    entry.sink?.audio?.attach(null)
    entry.access.cancelRequest()
    forgetShortcutFrame(entry)
  }
  entry.sink = sink
  if (changed && entry.snapshot.clipboardNotice?.kind === 'files') entry.clipboard.rebindOffer()
  sink.audio?.attach(entry.binary)
  sink.audio?.output?.(entry.snapshot.capabilities)
  entry.pendingIntent = false
  clearIdleTimer(entry)
  const phase = entry.snapshot.phase
  // A floating viewer borrows the connection. Restoring the page must respect its own choice.
  if (small) {
    const paused = wasHidden
    entry.documentHidden = false
    commitSnapshot(entry, { hasFirstFrame: false })
    if (!sink.small && !options?.initialMode && entry.snapshot.watchOnly) {
      entry.access.attach(entry.snapshot)
      applyHandoff(entry)
    }
    if (phase === 'live') {
      if (paused) sendPause(entry, false)
      requestFreshKeyframe(entry, true)
      scheduleFirstFrameWatchdog(entry, entry.connectEpoch)
    }
    return
  }

  const reuse =
    !options?.handover ||
    ((options.watchOnly || options.initialMode === 'view') &&
      entry.snapshot.mode === 'view' &&
      (phase === 'live' || phase === 'paused'))
  const attached = () => {
    const epoch = entry.connectEpoch
    const current = () => entry.connectEpoch === epoch && entry.sink === sink
    options?.onAttach?.(
      current,
      () => entry.access.granted,
      (choice) => {
        if (!current()) return
        entry.access.intent = 'pane-watch'
        commitSnapshot(entry, latestChoice(entry.snapshot, choice))
        applyHandoff(entry)
      },
    )
  }
  if (reuse && isRemoteDesktopSessionAlive(phase) && entry.connectEpoch > 0) {
    if (options?.handover && options.quality && options.quality !== entry.snapshot.quality) {
      commitSnapshot(entry, { quality: options.quality })
      void sendQuality(entry, options.quality, transport.request)
    }
    const selection = entry.access.attach(entry.snapshot, options)
    const resume = phase === 'paused'
    const { hasFirstFrame, lastFrameDataUrl, resumingPreview } = entry.snapshot
    const preview = resume && !!lastFrameDataUrl && (hasFirstFrame || resumingPreview)
    commitSnapshot(
      entry,
      {
        attached: true,
        ...selection,
        ...(changed ? { hasFirstFrame: false, resumingPreview: preview } : {}),
        heldFrame: false,
        ...(resume ? { phase: 'live' as const, pausedAt: null, pauseExpiresAt: null } : {}),
      },
      { setLastActive: true },
    )
    if (resume) upsertActivity(entry, 'live')
    if (resume || phase === 'live') {
      if (entry.documentHidden) clearWatchdogs(entry)
      else {
        if (resume || wasHidden) sendPause(entry, false)
        if (!awaitingUnlockPicture(entry)) requestFreshKeyframe(entry, true)
      }
      watchLive(entry)
    }
    attached()
    return
  }

  commitSnapshot(entry, { attached: true }, { setLastActive: true })
  startConnection(entry, options)
  attached()
}

// An unclaimed hub connection follows the same suspend and expiry as a detached viewer.
function watchLive(entry: ManagedSession): void {
  if (!entry.snapshot.attached) {
    if (!entry.pendingIntent) return sendPause(entry, true)
    clearIdleTimer(entry)
    entry.idleTimer = setTimeout(() => detachRemoteDesktopViewer(entry.hostId), 2_000)
    return
  }
  applyHandoff(entry)
  startPingLoop(entry, () => transport.monotonicMs())
  const { hasFirstFrame, resumingPreview } = entry.snapshot
  if (entry.documentHidden) sendPause(entry, true)
  else if (awaitingUnlockPicture(entry)) recoverDisplay(entry)
  else if (!hasFirstFrame && !(resumingPreview && entry.watchdogTimers.length))
    scheduleFirstFrameWatchdog(entry)
}

export function connectRemoteDesktopSession(
  hostId: string | null,
  hostName: string,
  options?: { intent?: 'page' | 'window'; bypassP2pBackoff?: boolean },
): void {
  const existing = managed.get(remoteDesktopSessionKey(hostId))
  const retry = existing && !isRemoteDesktopSessionAlive(existing.snapshot.phase)
  const entry = retry ? existing : getOrCreateEntry(hostId, hostName)
  if (retry && hostName) entry.hostName = hostName
  entry.pendingIntent = !entry.snapshot.attached
  if (isRemoteDesktopSessionAlive(entry.snapshot.phase)) return
  startConnection(entry, { bypassP2pBackoff: options?.bypassP2pBackoff })
}

/** Pause a live connection until idle expiry or cancel a pending one. Ignore replaced sinks. */
export function detachRemoteDesktopViewer(
  hostId: string | null,
  thumbnailDataUrl?: string | null,
  expectedSink?: RemoteDesktopCanvasSink,
): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry) return
  if (expectedSink && entry.sink?.small?.mirror === expectedSink) {
    const small = entry.sink.small
    if (entry.access.action?.state === 'checking') entry.access.cancelRequest()
    if (expectedSink.interactive) releaseEntryInputs(entry)
    delete small.mirror
    small.setPaneActive(false)
    syncNativeCursor(entry)
    return
  }
  if (expectedSink && entry.sink !== expectedSink) return
  const lastFrameDataUrl = thumbnail(entry, thumbnailDataUrl)
  entry.pendingIntent = false
  entry.sink?.audio?.attach(null)
  entry.sink = null
  entry.access.cancelRequest()
  const phase = entry.snapshot.phase

  if (phase === 'live') {
    releaseEntryInputs(entry)
    clearPing(entry)
    // The same poster keeps its original deadlines, even across a second pause.
    const resumingPreview =
      entry.snapshot.resumingPreview &&
      entry.watchdogTimers.length > 0 &&
      lastFrameDataUrl === entry.snapshot.lastFrameDataUrl
    if (resumingPreview) clearPictureRetry(entry)
    else clearWatchdogs(entry)
    sendPause(entry, true)
    const now = transport.now()
    const expiresAt = now + transport.idleSuspendMs
    commitSnapshot(entry, {
      attached: false,
      phase: 'paused',
      resumingPreview,
      pausedAt: now,
      pauseExpiresAt: expiresAt,
      fps: 0,
      bitrateKbps: 0,
      lastFrameDataUrl,
    })
    upsertActivity(entry, 'paused')
    clearIdleTimer(entry)
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null
      disconnectRemoteDesktopSession(hostId, 'idle_timeout')
    }, transport.idleSuspendMs)
    return
  }

  if (isOpening(phase)) {
    // Cancel in-flight connections if the user navigated away before the stream became live.
    disconnectRemoteDesktopSession(hostId, 'cancelled', lastFrameDataUrl)
    return
  }

  commitSnapshot(entry, { attached: false, lastFrameDataUrl })
}

/** Explicitly disconnects a live or suspended Remote Desktop session and releases host resources. */
export function disconnectRemoteDesktopSession(
  hostId: string | null,
  origin: 'user' | 'idle_timeout' | 'moved' | 'cancelled' = 'user',
  thumbnailDataUrl?: string | null,
): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry) return
  if (hostId && origin === 'user') useScreenWindowsStore.getState().cancelMove?.(hostId)
  releaseEntryInputs(entry)
  entry.connectEpoch += 1
  teardownTransport(entry, true)
  let reason: ViewerCloseReason = 'host_disconnected'
  if (origin === 'user') reason = 'user_disconnected'
  if (origin === 'idle_timeout') reason = origin
  const wasEverConnected = entry.snapshot.connectedAt !== null
  finishSession(entry, reason, thumbnailDataUrl, origin === 'moved')
  if (origin === 'moved') {
    // It goes on in its own window, so nothing ended.
    const id = entry.activityId
    entry.activityId = null
    useRemoteDesktopSessionsStore.setState((state) => ({
      recentActivity: state.recentActivity.filter((item) => item.id !== id),
    }))
  } else if (wasEverConnected) {
    upsertActivity(entry, 'closed', reason)
  }
}

/** Stores an in-memory last rendered frame (never persisted to disk) for a computer's hub card. */
export function setRemoteDesktopLastFrame(
  hostId: string | null,
  hostName: string,
  dataUrl: string,
): void {
  if (!dataUrl) return
  const entry = getOrCreateEntry(hostId, hostName)
  if (entry.snapshot.locked === 'dark' || entry.snapshot.lastFrameDataUrl === dataUrl) return
  commitSnapshot(entry, { lastFrameDataUrl: dataUrl })
}

/** Records that a screen window session ended, updating the card's last-connection summary. */
export function recordRemoteDesktopWindowClosed(
  hostId: string,
  hostName: string,
  startedAt: number | null,
  routeKind: RemoteDesktopRouteKind | null,
  selection: ScreenChoice = {},
): void {
  if (startedAt === null) return
  const entry = getOrCreateEntry(hostId, hostName)
  commitSnapshot(entry, {
    ...latestChoice(entry.snapshot, selection),
    lastConnection: {
      startedAt,
      endedAt: transport.now(),
      routeKind: routeKind ?? entry.snapshot.routeKind,
      closeReason: 'host_disconnected',
    },
  })
}

/**
 * Surfaces a connection failure on a computer's hub card (e.g. when opening in its own window fails).
 * Refuses to overwrite a still-alive connection so active transports and pause timers are never orphaned.
 */
export function recordRemoteDesktopConnectError(
  hostId: string | null,
  hostName: string,
  error: RemoteDesktopViewerError,
): void {
  const existing = managed.get(remoteDesktopSessionKey(hostId))
  if (existing && isRemoteDesktopSessionAlive(existing.snapshot.phase)) return
  const entry = getOrCreateEntry(hostId, hostName)
  entry.pendingIntent = false
  clearIdleTimer(entry)
  commitSnapshot(entry, {
    phase: 'error',
    viewerError: error,
    pausedAt: null,
    pauseExpiresAt: null,
    fps: 0,
    bitrateKbps: 0,
  })
}

/** Drops all in-memory session state (including last frame thumbnail) for an unpaired or lost host. */
export function forgetRemoteDesktopHost(hostId: string | null): void {
  const key = remoteDesktopSessionKey(hostId)
  const entry = managed.get(key)
  if (!entry) return
  const alive = isRemoteDesktopSessionAlive(entry.snapshot.phase)
  if (alive) releaseEntryInputs(entry)
  entry.connectEpoch += 1
  teardownTransport(entry, alive)
  managed.delete(key)
  useRemoteDesktopSessionsStore.setState((state) => {
    if (!(key in state.byKey) && state.lastActiveKey !== key) return state
    const byKey = { ...state.byKey }
    delete byKey[key]
    return {
      byKey,
      recentActivity: state.recentActivity.filter((item) => item.hostId !== hostId),
      lastActiveKey: state.lastActiveKey === key ? null : state.lastActiveKey,
    }
  })
}

// The web page's own host is never in the paired host list.
useWebHostStore.subscribe(({ host }) => {
  if (host?.connection.state === 'stopped') forgetRemoteDesktopHost(null)
})

bindRemoteDesktopPruner((kept) => {
  const selfKey = remoteDesktopSessionKey(null)
  for (const key of [...managed.keys()]) {
    if (key !== selfKey && !kept.has(key)) forgetRemoteDesktopHost(key)
  }
})

/** Forces a fresh reconnect for `hostId`, bypassing P2P failure backoff. */
export function reconnectRemoteDesktopSession(
  hostId: string | null,
  hostName?: string,
  options?: { initialMode?: RemoteDesktopMode },
): void {
  const entry = getOrCreateEntry(hostId, hostName ?? '')
  startConnection(entry, {
    bypassP2pBackoff: true,
    initialMode: options?.initialMode,
    retry: entry.snapshot.attached && !options?.initialMode,
  })
}

export function toggleRemoteDesktopPrivacy(hostId: string | null): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (entry) togglePrivacy(entry, (patch) => commitSnapshot(entry, patch))
}

/** Pauses or resumes video delivery when the browser tab or Electron window hides/shows. */
export function setRemoteDesktopDocumentHidden(
  hostId: string | null,
  hidden: boolean,
  expectedSink?: RemoteDesktopCanvasSink,
): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry || entry.sink?.small || (expectedSink && entry.sink !== expectedSink)) return
  if (entry.documentHidden === hidden && entry.cancelReturn === null) return
  if (entry.documentHidden !== hidden) {
    forgetShortcutFrame(entry)
    commitSnapshot(entry, { shortcutFrame: false })
  }
  entry.documentHidden = hidden
  // Somebody looks again: the next try need not wait for its turn.
  if (!hidden && entry.cancelReturn) startConnection(entry, { automatic: true })
  if (!entry.snapshot.attached || entry.snapshot.phase !== 'live') return
  if (hidden) {
    if (entry.snapshot.notice?.code === 'capture_failed') commitSnapshot(entry, { notice: null })
    releaseEntryInputs(entry)
    clearWatchdogs(entry)
  }
  sendPause(entry, hidden)
  if (!hidden) {
    if (awaitingUnlockPicture(entry)) return recoverDisplay(entry)
    requestFreshKeyframe(entry, true)
    // A hidden page pauses the watchdog; re-arm it on return if no picture has arrived yet.
    if (!entry.snapshot.hasFirstFrame) {
      scheduleFirstFrameWatchdog(entry)
    }
  }
}

/** Whether the host takes which click in a row a press is. */
export function remoteDesktopTakesClicks(hostId: string | null): boolean {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  return entry?.snapshot.capabilities.includes(REMOTE_DESKTOP_CLICKS_CAPABILITY) ?? false
}

export function remoteDesktopTakesSideButtons(hostId: string | null): boolean {
  return controlled(hostId)?.snapshot.capabilities.includes('input.sideButtons') ?? false
}

/** Tie the canvas to the same release paths as keys, before a mode change or disconnect. */
export function attachRemoteDesktopWheel(
  hostId: string | null,
  canvas: HTMLCanvasElement,
  platforms: WheelPlatforms,
): (() => void) | undefined {
  // The pointer stays mounted across wake. Only registration can precede the first draw.
  const entry = controlled(hostId, 'bind')
  if (!entry) return
  entry.wheel?.detach()
  const wheel = attachRemoteWheel(canvas, {
    ...platforms,
    canScroll: () => controlled(hostId) === entry,
    canZoom: () => entry.snapshot.capabilities.includes('input.zoom'),
    keys: entry.keyTracker,
    reconcile: (flags) => reconcileRemoteDesktopModifiers(hostId, flags),
    send: (event) => sendRemoteDesktopInput(hostId, event),
  })
  entry.wheel = wheel
  return () => {
    if (entry.wheel !== wheel) return
    wheel.detach()
    entry.wheel = undefined
  }
}

export const sendRemoteDesktopShortcut = createShortcutSender(controlled, sendRemoteDesktopInput)

export function sendRemoteDesktopInput(
  hostId: string | null,
  event: RemoteDesktopInputEvent,
): void {
  const entry = controlled(hostId, event)
  if (!entry || !supportsRemoteDesktopInput(entry.snapshot.capabilities, event)) return
  if (event.kind === 'mouseButton' || event.kind === 'text') entry.wheel?.finish()
  if (event.kind === 'mouseButton' && event.action === 'down')
    for (const key of entry.clipboard.finishV(entry.keyTracker)) sendInputToEntry(entry, key)
  entry.keyTracker.recordEvent(event)
  sendInputToEntry(entry, event)
}

export function ownsClipboard(hostId: string | null, canvas: HTMLCanvasElement | null): boolean {
  const entry = controlled(hostId)
  return !!entry && !entry.snapshot.locked && !!canvas && entry.sink?.canvas === canvas
}

export function canDropRemoteDesktopFiles(hostId: string | null): boolean {
  const entry = controlled(hostId)
  if (!entry?.binary || entry.snapshot.locked) return false
  // The stage also handles drops that need a reminder to turn on sharing.
  return !entry.snapshot.sharesClipboard || entry.clipboard.filesConnected
}

export function pasteIntoRemoteDesktop(
  hostId: string | null,
  text: string,
  files: File[] = [],
  drop = false,
): void {
  const entry = controlled(hostId)
  if (!entry) return
  if (entry.snapshot.locked && (files.length || drop)) return entry.clipboard.cancelInput()
  entry.wheel?.finish()
  const shares = !!entry.binary && entry.snapshot.sharesClipboard
  if (!entry.snapshot.sharesClipboard && (drop || (!text && files.some(isClipboardImage))))
    commitSnapshot(entry, { clipboardNotice: { kind: 'sharingOff' } })
  const events = entry.clipboard.fromEvent(entry.keyTracker, shares, text, files, drop)
  for (const event of events) sendInputToEntry(entry, event)
}

export function offerRemoteDesktopClipboard(id: string | null, focused?: boolean): void {
  if (focused != null) managed.get(remoteDesktopSessionKey(id))?.clipboard.windowFocus(focused)
  if (focused === false) return
  const entry = controlled(id)
  if (entry?.binary && entry.snapshot.sharesClipboard) void entry.clipboard.offer()
}

export function copyRemoteDesktopText(hostId: string | null, text: string): void {
  void managed.get(remoteDesktopSessionKey(hostId))?.clipboard.write(text)
}

export function dismissRemoteDesktopClipboardNotice(hostId: string | null): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (entry) commitSnapshot(entry, { clipboardNotice: null })
}

/** Returns whether the DOM event should be intercepted. */
export function sendRemoteDesktopKeyEvent(
  hostId: string | null,
  action: 'down' | 'up',
  key: RemoteDesktopKeyboardInputLike,
  options?: { captureShortcuts?: boolean; dom?: boolean },
): boolean {
  const entry = controlled(hostId, action)
  if (!entry) return false
  if (action !== 'down' || !repeatedRemoteDesktopModifier(key)) entry.wheel?.finish()
  const plan = entry.clipboard.key(entry.keyTracker, action, key, options)
  for (const event of plan.events) sendInputToEntry(entry, event)
  return plan.intercept
}

/** Heals any tracked modifier whose flag is no longer active on a newer pointer/key event. */
export function reconcileRemoteDesktopModifiers(
  hostId: string | null,
  flags: RemoteDesktopModifierFlagsLike,
): void {
  const entry = controlled(hostId)
  if (!entry) return
  for (const key of entry.clipboard.finishV(entry.keyTracker, flags)) sendInputToEntry(entry, key)
  for (const key of entry.keyTracker.reconcileModifiers(flags)) sendInputToEntry(entry, key)
}

/**
 * Releases all viewer-tracked pressed keys (for backwards compatibility with older plugins)
 * and sends `input.releaseAll` so the remote host clears any held keys, modifiers, or buttons.
 */
export function releaseRemoteDesktopInputs(hostId: string | null): void {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry) return
  releaseEntryInputs(entry)
}

export async function selectRemoteDesktopDisplay(
  hostId: string | null,
  index: number,
): Promise<void> {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry || entry.snapshot.activeDisplayIndex === index) return
  const { viewerId } = entry.snapshot
  if (!viewerId && !entry.binary) return
  entry.endOpening?.()
  entry.target.select(index, entry.snapshot.displays)
  commitSnapshot(entry, { activeDisplayIndex: index })
  if (entry.binary) {
    entry.binary.send({ type: 'session.selectDisplay', displayIndex: index })
    return
  }
  if (viewerId) await writeDisplaySelection(entry, viewerId)
}

async function writeDisplaySelection(entry: ManagedSession, viewerId: string): Promise<void> {
  const epoch = entry.connectEpoch
  const target = entry.target
  const current = () =>
    entry.target === target && entry.connectEpoch === epoch && entry.snapshot.viewerId === viewerId
  const active = await target.writeSelection(
    (displayIndex) =>
      transport.request(entry.hostId, 'remoteDesktop.selectDisplay', { viewerId, displayIndex }),
    current,
  )
  if (!current() || active === undefined || !target.accepts(active)) return
  if (active !== entry.snapshot.activeDisplayIndex) {
    commitSnapshot(entry, {
      activeDisplayIndex: active,
      ...(entry.snapshot.notice?.code === 'display_waiting' ? { notice: null } : {}),
    })
  }
  recoverDisplay(entry)
}

export async function changeRemoteDesktopQuality(
  hostId: string | null,
  quality: RemoteDesktopQuality,
): Promise<void> {
  const entry = managed.get(remoteDesktopSessionKey(hostId))
  if (!entry || !rememberQuality(entry, quality)) return
  commitSnapshot(entry, { quality })
  await sendQuality(entry, quality, transport.request)
}

/** Disconnects every live or suspended session (called on window unload). */
export function disconnectAllRemoteDesktopSessions(): void {
  for (const entry of managed.values()) {
    if (isRemoteDesktopSessionAlive(entry.snapshot.phase)) {
      disconnectRemoteDesktopSession(entry.hostId, 'cancelled')
    }
  }
}

/** Test-only helper to swap transport adapter and reset store state cleanly between cases. */
export function resetRemoteDesktopSessionsForTest(
  nextTransport?: Partial<RemoteDesktopTransportAdapter>,
): void {
  for (const entry of managed.values()) {
    entry.connectEpoch += 1
    teardownTransport(entry, false)
  }
  managed.clear()
  activityCounter = 1
  transport = nextTransport ? { ...DEFAULT_TRANSPORT, ...nextTransport } : DEFAULT_TRANSPORT
  useRemoteDesktopSessionsStore.setState({
    byKey: {},
    lastActiveKey: null,
    recentActivity: [],
  })
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', disconnectAllRemoteDesktopSessions)
}
