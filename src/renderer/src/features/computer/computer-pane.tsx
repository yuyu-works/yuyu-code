import { isPageHidden, subscribePageVisibility } from '@renderer/lib/page-hidden'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  ComputerIcon,
  Cursor02Icon,
  DashboardSquare01Icon,
  LinkSquare02Icon,
  StopIcon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import { AnimatePresence } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { useBotWorkReadOnly } from '@renderer/stores/bots'
import { computerControl, type ComputerAct } from '@shared/computer-use'
import type { ActiveControl } from '@shared/control'
import type { RemoteDesktopMode } from '@shared/remote-desktop'
import type { ComputerUseView } from '@shared/thread'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { ControlPointer } from '@renderer/components/control/control-pointer'
import { PillDock } from '@renderer/components/control/pill-dock'
import { SurfaceLight } from '@renderer/components/control/surface-light'
import { SurfacePill } from '@renderer/components/control/surface-pill'
import { useControlAgent } from '@renderer/components/control/use-control-agent'
import {
  PaneBody,
  PaneContext,
  PaneEmpty,
  PaneIcon,
  PaneSpinner,
  PanelButton,
} from '@renderer/features/shell/panel-button'
import { createShellResizeDeferrer } from '@renderer/features/shell/shell-resize'
import { useAppIcon } from '@renderer/features/session/app-icon'
import { useSessionView } from '@renderer/features/session/use-thread'
import { useRemotePointer } from '@renderer/features/remote-desktop/remote-pointer'
import { CaptureFailure } from '@renderer/features/remote-desktop/capture-failure'
import { ClipboardBanner } from '@renderer/features/remote-desktop/clipboard-banner'
import { LockOverlay } from '@renderer/features/remote-desktop/lock-overlay'
import { useFileConfirmation } from '@renderer/features/remote-desktop/use-file-confirmation'
import { formatRemoteDesktopViewerError } from '@renderer/features/remote-desktop/viewer-error'
import { errorMessage, host } from '@renderer/lib/host'
import { isMac } from '@renderer/lib/platform'
import { agentName } from '@renderer/stores/agents'
import {
  attachRemoteDesktopViewer,
  detachRemoteDesktopViewer,
  reconnectRemoteDesktopSession,
  remoteDesktopSessionKey,
  selectRemoteDesktopDisplay,
  sendRemoteDesktopInput,
  sendRemoteDesktopKeyEvent,
  setRemoteDesktopCanvasInteractive,
  setRemoteDesktopDocumentHidden,
  setRemoteDesktopMode,
  alignComputerPane,
  paneMode,
  canControlPane,
  takeOverComputer,
  handBackComputer,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSmallScreen } from '@renderer/stores/screen-window-list'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { openRemoteDesktop, panelSession } from '@renderer/stores/view'
import './computer-pane.css'

/** The real window's corner in points: macOS draws its windows rounder than the others. */
const WINDOW_RADIUS = isMac ? 14 : 8
const THUMBNAIL_MAX_WIDTH = 480

function captureCanvasThumbnail(canvas: HTMLCanvasElement | null): string | null {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null
  try {
    const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / canvas.width)
    const width = Math.max(1, Math.round(canvas.width * scale))
    const height = Math.max(1, Math.round(canvas.height * scale))
    const offscreen = document.createElement('canvas')
    offscreen.width = width
    offscreen.height = height
    const ctx = offscreen.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(canvas, 0, 0, width, height)
    return offscreen.toDataURL('image/jpeg', 0.72)
  } catch {
    return null
  }
}

type Capture =
  | { state: 'starting' }
  | { state: 'live'; stream: MediaStream }
  | { state: 'failed'; permission: boolean }

/**
 * The live picture of the window `windowId`, which main picks for the page: the window the
 * session holding the computer uses, and only it. It starts again when the agent moves to
 * another window, and stops when the pane closes.
 */
function useWindowCapture(windowId: number | null): { capture: Capture; retry: () => void } {
  const [capture, setCapture] = useState<Capture>({ state: 'starting' })
  const [attempt, setAttempt] = useState(0)
  const [shown, setShown] = useState({ windowId, attempt })
  if (shown.windowId !== windowId || shown.attempt !== attempt) {
    setShown({ windowId, attempt })
    setCapture({ state: 'starting' })
  }
  useEffect(() => {
    if (windowId === null) return
    let live = true
    let stream: MediaStream | null = null
    const fail = async () => {
      const status = await window.kettu.computer.status().catch(() => null)
      if (!live) return
      const recording = status?.screenRecording ?? null
      setCapture({ state: 'failed', permission: recording !== null && recording !== 'granted' })
    }
    navigator.mediaDevices
      .getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false })
      .then((got) => {
        stream = got
        if (!live) {
          got.getTracks().forEach((track) => track.stop())
          return
        }
        // The window closed, or the app quit.
        got.getVideoTracks()[0]?.addEventListener('ended', () => void fail())
        setCapture({ state: 'live', stream: got })
      })
      .catch(() => void fail())
    return () => {
      live = false
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [windowId, attempt])
  return { capture, retry: () => setAttempt((n) => n + 1) }
}

/**
 * The video of the window, fitted to the stage and never past its own size, its corners rounded
 * as the real window's are. While the agent has the app, its light runs around the window and its
 * pointer goes where each action lands.
 */
function WindowVideo({
  stream,
  label,
  agent,
  act,
  pointer,
}: {
  stream: MediaStream
  label: string
  /** The agent has the app: its light and pointer show. */
  agent: boolean
  act: ComputerAct | null
  pointer: { id: string; name: string }
}) {
  const stage = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [box, setBox] = useState<{ width: number; height: number; radius: number } | null>(null)

  useLayoutEffect(() => {
    const element = video.current
    const frame = stage.current
    if (!element || !frame) return
    element.srcObject = stream
    // The picture is the window's pixels: its size and its corner scale with it.
    const measure = () => {
      const { videoWidth, videoHeight } = element
      if (!videoWidth || !videoHeight) return
      const natural = videoWidth / devicePixelRatio
      const scale = Math.min(
        frame.clientWidth / natural,
        frame.clientHeight / (videoHeight / devicePixelRatio),
        1,
      )
      const width = Math.floor(natural * scale)
      const height = Math.floor((videoHeight / devicePixelRatio) * scale)
      const radius = Math.max(4, Math.round(WINDOW_RADIUS * scale * 10) / 10)
      setBox((last) =>
        last?.width === width && last.height === height && last.radius === radius
          ? last
          : { width, height, radius },
      )
    }
    const resizeDefer = createShellResizeDeferrer(frame, measure)
    const observer = new ResizeObserver(() => {
      if (resizeDefer.defer()) return
      measure()
    })
    observer.observe(frame)
    element.addEventListener('loadedmetadata', measure)
    element.addEventListener('resize', measure)
    return () => {
      resizeDefer.dispose()
      observer.disconnect()
      element.removeEventListener('loadedmetadata', measure)
      element.removeEventListener('resize', measure)
      element.srcObject = null
    }
  }, [stream])

  const at =
    box && act && act.x !== null && act.y !== null
      ? { x: act.x * box.width, y: act.y * box.height }
      : null
  return (
    <div ref={stage} className="kp-cframe">
      <div
        className="kp-cwin-box"
        style={box ? { width: box.width, height: box.height, borderRadius: box.radius } : undefined}
      >
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          aria-label={label}
          className="kp-cwin"
          style={{ borderRadius: box?.radius ?? WINDOW_RADIUS }}
        />
        <AnimatePresence>
          {agent && box && (
            <SurfaceLight
              key="light"
              placement="outside"
              act={act?.seq ?? 0}
              at={at}
              radius={box.radius}
            />
          )}
        </AnimatePresence>
        {agent && at && (
          <ControlPointer
            id={pointer.id}
            name={pointer.name}
            at={at}
            click={act?.kind === 'click' ? act.seq : 0}
          />
        )}
      </div>
    </div>
  )
}

/**
 * Embedded live watch and direct-takeover canvas for a paired remote computer.
 * Attaches to the global keep-alive `remote-desktop-sessions` pool in read-only `'view'` mode
 * while the agent operates, unlocks interactive `'control'` directly on the canvas on Take over
 * or `asks`, and hands off seamlessly to the full `RemoteDesktopViewer` without reconnecting.
 */
function RemoteScreenWatch({
  hostId,
  hostName,
  control,
  readOnly,
  act,
  pointer,
  turn,
  onNudge,
  onOpenFull,
}: {
  hostId: string
  hostName: string
  control: ActiveControl
  readOnly: boolean
  act: ComputerAct | null
  pointer: { id: string; name: string }
  turn?: number | null
  onNudge: () => void
  onOpenFull: () => void
}) {
  const { t } = useTranslation(['session', 'yuyu'])
  const { t: trd } = useTranslation(['remoteDesktop', 'yuyu'])
  const sessionKey = remoteDesktopSessionKey(hostId)
  const small = useSmallScreen(hostId)
  const session = useRemoteDesktopSessionsStore((s) => s.byKey[sessionKey] ?? null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const imeRef = useRef<HTMLTextAreaElement | null>(null)
  // React clears the DOM ref before the detach effect takes the thumbnail.
  const drawnCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const [box, setBox] = useState<{ width: number; height: number; radius: number } | null>(null)
  const [intrinsicSize, setIntrinsicSize] = useState<{ width: number; height: number } | null>(null)

  const [paintedMirror, setPaintedMirror] = useState<typeof small>()
  const askId = control.kind === 'asks' ? control.ask.id : undefined
  const asleep = session?.phase === 'live' && session.notice?.code === 'display_asleep'
  const interactive =
    (!small || paintedMirror === small || asleep) &&
    !readOnly &&
    (control.kind === 'you' || control.kind === 'asks') &&
    session?.phase === 'live' &&
    session.mode === 'control' &&
    (session.hasFirstFrame || asleep) &&
    canControlPane(hostId, pointer.id, turn, askId)
  const interactiveRef = useRef(interactive)
  const bindCanvas = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      canvasRef.current = canvas
      canvasCtxRef.current = null
      if (!canvas) return
      drawnCanvasRef.current = null
      setRemoteDesktopCanvasInteractive(hostId, canvas, interactiveRef.current)
    },
    [hostId],
  )
  useLayoutEffect(() => {
    interactiveRef.current = interactive
    setRemoteDesktopCanvasInteractive(hostId, canvasRef.current, interactive)
  }, [hostId, interactive])

  const { handlers, onPointerDown, blur } = useRemotePointer(hostId, interactive, canvasRef)

  const initialModeRef = useRef<RemoteDesktopMode>('view')
  useLayoutEffect(() => {
    const mode = paneMode(hostId, pointer.id, turn, askId)
    initialModeRef.current = readOnly || control.kind === 'agent' ? 'view' : mode
  }, [askId, control.kind, hostId, pointer.id, readOnly, session, turn])

  const drawFrameToCanvas = useCallback(
    (source: VideoFrame | ImageBitmap, width: number, height: number) => {
      const canvas = canvasRef.current
      if (!canvas) return false
      if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width
        canvas.height = height
        canvasCtxRef.current = null
        setIntrinsicSize((prev) =>
          prev?.width === width && prev.height === height ? prev : { width, height },
        )
      }
      let ctx = canvasCtxRef.current
      if (!ctx) {
        ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        canvasCtxRef.current = ctx
      }
      if (!ctx || ctx.isContextLost?.()) return false
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      if (small && drawnCanvasRef.current !== canvas) setPaintedMirror(small)
      drawnCanvasRef.current = canvas
      return true
    },
    [small],
  )

  const resizeCanvas = useCallback((width: number, height: number) => {
    const canvas = canvasRef.current
    if (!canvas || width <= 0 || height <= 0) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      canvasCtxRef.current = null
      setIntrinsicSize((prev) =>
        prev?.width === width && prev.height === height ? prev : { width, height },
      )
    }
  }, [])

  // Paint cached last frame immediately when resuming from a background keep-alive pause.
  useEffect(() => {
    const existing = useRemoteDesktopSessionsStore.getState().byKey[sessionKey]
    const dataUrl = existing?.lastFrameDataUrl
    if (!dataUrl) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled || drawnCanvasRef.current) return
      const current = useRemoteDesktopSessionsStore.getState().byKey[sessionKey]
      if (current?.locked || current?.lastFrameDataUrl !== dataUrl) return
      const canvas = canvasRef.current
      if (!canvas) return
      const width = existing.resolution?.width || img.naturalWidth
      const height = existing.resolution?.height || img.naturalHeight
      if (width > 0 && height > 0) {
        canvas.width = width
        canvas.height = height
        canvasCtxRef.current = null
        const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        canvasCtxRef.current = ctx
        ctx?.drawImage(img, 0, 0, width, height)
      }
    }
    img.src = dataUrl
    return () => {
      cancelled = true
    }
  }, [sessionKey])

  // Attach to (or start) the global keep-alive Remote Desktop session on mount.
  useEffect(() => {
    drawnCanvasRef.current = null
    const sink = {
      // Retry replaces the canvas without remounting this pane.
      get canvas() {
        return canvasRef.current
      },
      cover() {
        drawnCanvasRef.current = null
        setPaintedMirror(undefined)
        const canvas = canvasRef.current
        if (!canvas) return
        const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        ctx?.clearRect(0, 0, canvas.width, canvas.height)
      },
      interactive: interactiveRef.current,
      drawFrame: drawFrameToCanvas,
      resizeCanvas,
    }
    attachRemoteDesktopViewer(hostId, hostName, sink, { initialMode: initialModeRef.current })
    const onVisibility = (hidden: boolean) => setRemoteDesktopDocumentHidden(hostId, hidden, sink)
    onVisibility(isPageHidden())
    const off = subscribePageVisibility(onVisibility)
    return () => {
      off()
      const thumbnail = captureCanvasThumbnail(drawnCanvasRef.current)
      detachRemoteDesktopViewer(hostId, thumbnail, sink)
    }
  }, [hostId, hostName, drawFrameToCanvas, resizeCanvas])

  // Keep viewer mode aligned with take-over / asks / hand-back transitions (including composer dock Done).
  const wasOperating = useRef(false)
  useEffect(() => {
    const previous = wasOperating.current
    wasOperating.current = control.kind !== 'agent' && (!small || interactive)
    if (!session || session.phase !== 'live') return
    if (!readOnly && (control.kind === 'you' || control.kind === 'asks')) {
      alignComputerPane(hostId, canvasRef.current, pointer.id, turn, askId)
    } else if (control.kind === 'agent' && previous) {
      void setRemoteDesktopMode(hostId, 'view')
    }
  }, [askId, control, hostId, interactive, pointer.id, readOnly, session, turn, small])

  const resolutionWidth = session?.resolution?.width ?? intrinsicSize?.width ?? 1600
  const resolutionHeight = session?.resolution?.height ?? intrinsicSize?.height ?? 1000

  useLayoutEffect(() => {
    const frame = stageRef.current
    if (!frame) return
    const measure = () => {
      if (frame.clientWidth <= 0 || frame.clientHeight <= 0) return
      const scale = Math.min(
        frame.clientWidth / resolutionWidth,
        frame.clientHeight / resolutionHeight,
      )
      const width = Math.max(1, Math.floor(resolutionWidth * scale))
      const height = Math.max(1, Math.floor(resolutionHeight * scale))
      const radius = Math.max(
        4,
        Math.min(WINDOW_RADIUS, Math.round(WINDOW_RADIUS * Math.min(width / 520, 1) * 10) / 10),
      )
      setBox((last) =>
        last?.width === width && last.height === height && last.radius === radius
          ? last
          : { width, height, radius },
      )
    }
    measure()
    const resizeDefer = createShellResizeDeferrer(frame, measure)
    const observer = new ResizeObserver(() => {
      if (resizeDefer.defer()) return
      measure()
    })
    observer.observe(frame)
    return () => {
      resizeDefer.dispose()
      observer.disconnect()
    }
  }, [resolutionWidth, resolutionHeight])

  const confirmation = useFileConfirmation(imeRef)
  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const onBar = confirmation.contains(event.target as Node)
      if (!onBar && event.target !== imeRef.current && event.target !== canvasRef.current) return
      const down = event.type === 'keydown'
      if (!interactiveRef.current || confirmation.local(event)) return
      const intercept = sendRemoteDesktopKeyEvent(
        hostId,
        down ? 'down' : 'up',
        {
          code: event.code,
          repeat: event.repeat,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          keyCode: event.keyCode,
        },
        { captureShortcuts: false },
      )
      if (down && intercept) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    [confirmation, hostId],
  )

  const handleStageBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (
        interactiveRef.current &&
        !event.currentTarget.contains(event.relatedTarget as Node | null)
      ) {
        blur()
      }
    },
    [blur],
  )

  const handleCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      const text = event.data
      if (imeRef.current) imeRef.current.value = ''
      if (text && interactiveRef.current) {
        sendRemoteDesktopInput(hostId, { kind: 'text', text })
      }
    },
    [hostId],
  )

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      if (!interactiveRef.current) return
      const text = event.clipboardData.getData('text/plain')
      if (!text) return
      event.preventDefault()
      sendRemoteDesktopInput(hostId, { kind: 'text', text })
    },
    [hostId],
  )

  const retryConnect = useCallback(() => {
    reconnectRemoteDesktopSession(hostId, hostName, { initialMode: initialModeRef.current })
  }, [hostId, hostName])

  const phase = session?.phase ?? 'connecting'
  const showErrorState = phase === 'error' || phase === 'closed'
  const lockedDark = phase !== 'reconnecting' && session?.locked === 'dark'
  const failure =
    phase === 'live' &&
    (session?.notice?.code === 'no_active_display' ||
      ((!session?.locked || session.unlocking) && session?.notice?.code === 'capture_failed'))
      ? session.notice
      : null
  const showCover = asleep || lockedDark || !!failure
  const awaitingMirror = !!small && paintedMirror !== small
  const awaitsFrame = !showErrorState && !showCover && (!session?.hasFirstFrame || awaitingMirror)
  const waitingMessage =
    phase === 'live' && !session?.locked && session?.notice?.code === 'display_waiting'
      ? trd('yuyu:remoteDesktop.displayWaiting')
      : awaitingMirror && phase === 'live'
        ? trd('viewer.waitingFrame')
        : null
  const showStatus =
    awaitsFrame && (session?.heldFrame || (waitingMessage && session?.lastFrameDataUrl))
  const showConnecting = awaitsFrame && !showStatus && !session?.lastFrameDataUrl
  const at =
    box && act && act.x !== null && act.y !== null
      ? { x: act.x * box.width, y: act.y * box.height }
      : null

  return (
    <div
      ref={stageRef}
      className="kp-cframe"
      onKeyDown={handleKey}
      onKeyUp={handleKey}
      onBlur={handleStageBlur}
    >
      {interactive && (
        <ClipboardBanner
          confirmation={confirmation}
          canvas={canvasRef}
          hostId={hostId}
          host={hostName}
        />
      )}
      <textarea
        ref={imeRef}
        className="kp-cwin-ime"
        aria-hidden
        tabIndex={-1}
        onCompositionEnd={handleCompositionEnd}
        onPaste={handlePaste}
      />
      {showErrorState ? (
        <PaneEmpty
          icon={<PaneIcon icon={ComputerIcon} size={20} />}
          title={
            phase === 'error'
              ? session?.viewerError?.officialRelayRestricted
                ? t('computerPane.remoteRelayBlocked', { host: hostName })
                : t('computerPane.failed')
              : t('computerPane.remoteTitle', { agent: pointer.name, host: hostName })
          }
          text={
            phase === 'error' && !session?.viewerError?.officialRelayRestricted
              ? session?.viewerError
                ? formatRemoteDesktopViewerError(session.viewerError, trd)
                : t('computerPane.remoteHint', { host: hostName })
              : t('computerPane.remoteHint', { host: hostName })
          }
        >
          <span className="flex gap-1.5">
            <button type="button" className="kp-btn" onClick={retryConnect}>
              {t('computerPane.retry')}
            </button>
            <button type="button" className="kp-btn" onClick={onOpenFull}>
              {t('computerPane.openRemoteDesktop')}
            </button>
          </span>
        </PaneEmpty>
      ) : (
        <div
          className="kp-cwin-box"
          style={
            box ? { width: box.width, height: box.height, borderRadius: box.radius } : undefined
          }
        >
          <canvas
            ref={bindCanvas}
            aria-label={hostName}
            className={interactive ? 'kp-cwin kp-cwin--interactive' : 'kp-cwin'}
            style={{ borderRadius: box?.radius ?? WINDOW_RADIUS }}
            {...handlers}
            onPointerDown={(event) => {
              if (control.kind === 'agent') return onNudge()
              if (!onPointerDown) return
              imeRef.current?.focus({ preventScroll: true })
              onPointerDown(event)
            }}
            onContextMenu={(event) => {
              if (interactiveRef.current) event.preventDefault()
            }}
          />
          {(asleep || failure) && (
            <div
              className="k-rd-overlay"
              data-locked={lockedDark || undefined}
              data-passthrough={(asleep && interactive) || undefined}
              data-soft={(failure?.code === 'capture_failed' && !lockedDark) || undefined}
              role="status"
            >
              {failure ? (
                <CaptureFailure
                  pane
                  notice={failure}
                  reconnect={
                    <button type="button" className="kp-btn" onClick={retryConnect}>
                      {trd('viewer.reconnect')}
                    </button>
                  }
                />
              ) : (
                <div className="k-rd-empty">
                  <h2>{trd('viewer.displayAsleep.title')}</h2>
                  {interactive && <p>{trd('viewer.displayAsleep.wakeHint')}</p>}
                </div>
              )}
            </div>
          )}
          {lockedDark && !asleep && !failure && (
            <LockOverlay compact afterSeq={session.lockAfterSeq} unlocking={session.unlocking} />
          )}
          {showStatus && (
            <p className="kp-cwin-line" role="status">
              {waitingMessage ?? trd('viewer.reconnecting')}
            </p>
          )}
          {showConnecting && (
            <div className="kp-cwin-overlay">
              <PaneEmpty
                icon={<PaneSpinner />}
                title={waitingMessage ?? t('computerPane.remoteConnecting', { host: hostName })}
              />
            </div>
          )}
          <AnimatePresence>
            {control.kind === 'agent' && box && (
              <SurfaceLight
                key="light"
                placement="outside"
                act={act?.seq ?? 0}
                at={at}
                radius={box.radius}
              />
            )}
          </AnimatePresence>
          {!showCover && !showConnecting && control.kind === 'agent' && at && (
            <ControlPointer
              id={pointer.id}
              name={pointer.name}
              at={at}
              click={act?.kind === 'click' ? act.seq : 0}
            />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The side panel's Computer pane: the one window the session's agent uses, live, and nothing else
 * of the screen — or an embedded live Remote Desktop watch/takeover view when the agent operates
 * a paired remote computer.
 */
export default function ComputerPane({ panel }: { panel: string }) {
  const { t } = useTranslation(['session', 'yuyu'])
  const sessionId = panelSession(panel)
  const summary = useSessionsStore((s) => (sessionId ? s.byId[sessionId] : undefined))
  const session = useSessionView(sessionId ?? '')
  const hostId = summary ? hostOfSession(summary) : null
  const agent = summary ? agentName(summary.agentId, hostId) : ''
  const view: ComputerUseView | null = session?.computer ?? null
  const remoteHost = view?.remoteHost ?? null
  const windowId = hostId === null && !remoteHost && view?.window ? view.window.id : null
  const { capture, retry } = useWindowCapture(windowId)
  const [showError, setShowError] = useState<string | null>(null)
  const [nudge, setNudge] = useState(0)
  const icon = useAppIcon(!remoteHost ? (view?.appPath ?? null) : null)
  const app = view?.app ?? null
  const activeControl = view ? computerControl(view.control, view.ask) : null
  const paused = activeControl?.kind === 'you' || activeControl?.kind === 'asks'
  const readOnly = useBotWorkReadOnly(summary)
  const controlAgent = useControlAgent(summary?.agentId ?? null, hostId)
  const { t: tc } = useTranslation('control')
  const rdSession = useRemoteDesktopSessionsStore((s) =>
    remoteHost ? (s.byKey[remoteDesktopSessionKey(remoteHost.hostId)] ?? null) : null,
  )
  const small = useSmallScreen(remoteHost?.hostId ?? null)

  const control = (method: 'computer.takeOver' | 'computer.handBack') => {
    if (!sessionId || readOnly) return
    setShowError(null)
    const computer = hostId === null ? remoteHost?.hostId : undefined
    const result =
      method === 'computer.handBack'
        ? handBackComputer(sessionId, computer)
        : takeOverComputer(
            sessionId,
            computer,
            session?.turnStartedAt,
            'pane',
            () => useThreadsStore.getState().replicas[sessionId]?.state?.session,
          )
    result.catch((error: unknown) => setShowError(errorMessage(error)))
  }

  const takeOver = () => {
    if (!sessionId || readOnly) return
    control('computer.takeOver')
  }

  const handBack = () => {
    if (!sessionId || readOnly) return
    control('computer.handBack')
  }

  const stop = () => {
    if (!sessionId || readOnly) return
    setShowError(null)
    host('computer.stop', { sessionId }).catch((error: unknown) =>
      setShowError(errorMessage(error)),
    )
  }

  const show = () => {
    if (!sessionId) return
    setShowError(null)
    host('computer.show', { sessionId }).catch((error: unknown) =>
      setShowError(errorMessage(error)),
    )
  }

  let body: ReactNode
  if (hostId !== null) {
    body = (
      <PaneEmpty
        icon={<PaneIcon icon={ComputerIcon} size={20} />}
        title={t('computerPane.elsewhere')}
      />
    )
  } else if (!view || !activeControl) {
    body = (
      <PaneEmpty
        icon={<PaneIcon icon={ComputerIcon} size={20} />}
        title={t('computerPane.idle', { agent })}
        text={t('computerPane.idleHint')}
      />
    )
  } else if (remoteHost) {
    // The floating viewer can keep painting while this pane changes computers or displays.
    const index = small ? rdSession?.activeDisplayIndex : undefined
    const displayId = rdSession?.displays.find((d) => d.index === index)?.id
    body = (
      <RemoteScreenWatch
        key={JSON.stringify([remoteHost.hostId, index, displayId])}
        hostId={remoteHost.hostId}
        hostName={remoteHost.hostName}
        control={activeControl}
        readOnly={readOnly}
        act={view.act ?? null}
        pointer={{ id: sessionId ?? '', name: agent }}
        turn={session?.turnStartedAt}
        onNudge={() => setNudge((n) => n + 1)}
        onOpenFull={() => openRemoteDesktop(remoteHost.hostId, remoteHost.hostName)}
      />
    )
  } else if (!view.window) {
    body =
      view.surface === 'screen' ? (
        <PaneEmpty
          icon={<PaneIcon icon={ComputerIcon} size={20} />}
          title={app ?? t('computerPane.title')}
          text={t('computerPane.note', { agent })}
        />
      ) : (
        <PaneEmpty
          icon={<PaneIcon icon={ComputerIcon} size={20} />}
          title={t('computerPane.noWindow', { agent })}
          text={t('computerPane.noWindowHint')}
        />
      )
  } else if (capture.state === 'starting') {
    body = <PaneEmpty icon={<PaneSpinner />} title={t('computerPane.starting')} />
  } else if (capture.state === 'failed') {
    body = capture.permission ? (
      <PaneEmpty
        icon={<PaneIcon icon={ComputerIcon} size={20} />}
        title={t('computerPane.noPermission')}
        text={t('computerPane.noPermissionHint')}
      >
        <button
          type="button"
          className="kp-btn"
          onClick={() => void window.kettu.computer.requestPermission('screen-recording')}
        >
          {t('computerPane.allow')}
        </button>
      </PaneEmpty>
    ) : (
      <PaneEmpty
        icon={<PaneIcon icon={ComputerIcon} size={20} />}
        title={t('computerPane.failed')}
        text={t('computerPane.hiddenHint')}
      >
        <span className="flex gap-1.5">
          <button type="button" className="kp-btn" onClick={show}>
            {app ? t('computerPane.show', { app }) : t('computerPane.showApp')}
          </button>
          <button type="button" className="kp-btn" onClick={retry}>
            {t('computerPane.retry')}
          </button>
        </span>
      </PaneEmpty>
    )
  } else {
    body = (
      <WindowVideo
        stream={capture.stream}
        label={view.window.title ?? app ?? ''}
        agent={!paused}
        act={view.act ?? null}
        pointer={{ id: sessionId ?? '', name: agent }}
      />
    )
  }

  return (
    <PaneBody data-computer-panel="">
      <PaneContext
        tools={
          view && hostId === null ? (
            <>
              {remoteHost && rdSession && rdSession.displays.length > 1 && (
                <span className="kp-cdisplays">
                  {rdSession.displays.map((display) => (
                    <button
                      key={display.index}
                      type="button"
                      className="kp-cdisplay-btn"
                      data-active={
                        display.index === rdSession.activeDisplayIndex ? 'true' : undefined
                      }
                      aria-label={t('computerPane.remoteDisplayLabel', {
                        index: display.index + 1,
                      })}
                      onClick={() =>
                        void selectRemoteDesktopDisplay(remoteHost.hostId, display.index)
                      }
                    >
                      {display.index + 1}
                    </button>
                  ))}
                </span>
              )}
              {!remoteHost && view.window && (
                <PanelButton
                  label={app ? t('computerPane.show', { app }) : t('computerPane.showApp')}
                  onClick={show}
                >
                  <PaneIcon icon={LinkSquare02Icon} />
                </PanelButton>
              )}
              {remoteHost && (
                <PanelButton
                  label={t('computerPane.openRemoteDesktop')}
                  onClick={() => openRemoteDesktop(remoteHost.hostId, remoteHost.hostName)}
                >
                  <PaneIcon icon={LinkSquare02Icon} />
                </PanelButton>
              )}
              {!readOnly && (
                <>
                  <PanelButton
                    label={
                      activeControl?.kind === 'asks'
                        ? tc('actions.done')
                        : paused
                          ? tc('actions.handBack')
                          : tc('actions.takeOver')
                    }
                    pressed={paused}
                    onClick={() => (paused ? handBack() : takeOver())}
                  >
                    <PaneIcon icon={Cursor02Icon} />
                  </PanelButton>
                  <PanelButton
                    label={t('computerBar.stopLabel')}
                    className="kp-tool--stop"
                    onClick={stop}
                  >
                    <PaneIcon icon={StopIcon} />
                  </PanelButton>
                </>
              )}
            </>
          ) : undefined
        }
      >
        {view && remoteHost ? (
          <span className="kp-cph">
            <PaneIcon icon={ComputerIcon} />
            <b>{remoteHost.hostName}</b>
            {app && <span>{app}</span>}
            {rdSession?.phase === 'live' && rdSession.hasFirstFrame && (
              <span className="kp-cph__live" data-paused={paused || undefined}>
                {paused ? t('computerPane.paused') : t('computerPane.live')}
              </span>
            )}
          </span>
        ) : view && app ? (
          <span className="kp-cph">
            {icon ? (
              <img src={icon} alt="" className="kp-cph__icon" draggable={false} />
            ) : (
              <PaneIcon icon={DashboardSquare01Icon} />
            )}
            <b>{app}</b>
            {view.window?.title && view.window.title !== app && <span>{view.window.title}</span>}
            {view.window && capture.state === 'live' && (
              <span className="kp-cph__live" data-paused={paused || undefined}>
                {paused ? t('computerPane.paused') : t('computerPane.live')}
              </span>
            )}
          </span>
        ) : (
          <span className="kp-ctx__place">
            <b>{t('computerPane.title')}</b>
          </span>
        )}
      </PaneContext>
      <div className="kp-body">
        {showError && (
          <p role="alert" className="kp-alert">
            {showError}
          </p>
        )}
        <div className="kp-cstage" data-control={activeControl?.kind ?? 'idle'}>
          {body}
          <PillDock kind="computer" className="kp-cpill">
            <AnimatePresence>
              {view && activeControl && hostId === null && (
                <SurfacePill
                  key="pill"
                  control={activeControl}
                  mark={
                    controlAgent && (
                      <AgentMark agent={controlAgent.id} size={14} dot={controlAgent.dot} />
                    )
                  }
                  agentName={agent}
                  scope={remoteHost ? remoteHost.hostName : tc('scope.app')}
                  nudge={nudge}
                  readOnly={readOnly}
                  onTakeOver={takeOver}
                  onHandBack={handBack}
                  onDone={handBack}
                />
              )}
            </AnimatePresence>
          </PillDock>
        </div>
        {view && hostId === null && (
          <p className="kp-cnote">
            <PaneIcon icon={ViewIcon} size={13} />
            {remoteHost
              ? !readOnly &&
                paused &&
                rdSession?.mode === 'control' &&
                sessionId &&
                canControlPane(
                  remoteHost.hostId,
                  sessionId,
                  session?.turnStartedAt,
                  activeControl.kind === 'asks' ? activeControl.ask.id : undefined,
                )
                ? t('computerPane.remoteInteractiveNote', { host: remoteHost.hostName })
                : t('computerPane.remoteWatchNote', { host: remoteHost.hostName })
              : t('computerPane.note', { agent })}
          </p>
        )}
      </div>
    </PaneBody>
  )
}
