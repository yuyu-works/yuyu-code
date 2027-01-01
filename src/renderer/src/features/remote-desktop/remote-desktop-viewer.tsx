// Built-in Desktop & Web Remote Desktop Viewer:
// Thin UI layer backed by the global keep-alive session store (`remote-desktop-sessions.ts`), so
// navigating back to the Remote Desktop hub (`< Remote Desktop`) or switching to a chat session
// suspends video streaming (`video.pause: true`, zero bandwidth) with a 5-minute keep-alive window
// and resumes instantaneously on return. Explicit Disconnect tears down the connection cleanly.

import { isPageHidden, subscribePageVisibility } from '@renderer/lib/page-hidden'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type CompositionEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  CommandIcon,
  ComputerIcon,
  ComputerProtectionIcon,
  DashboardSpeed01Icon,
  EyeIcon,
  VolumeHighIcon,
  VolumeOffIcon,
  FullScreenIcon,
  InformationCircleIcon,
  MinimizeScreenIcon,
  MoreHorizontalIcon,
  PictureInPictureOnIcon,
  SquareLock02Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import type { ShortcutKey } from '@shared/remote-desktop-shortcuts'
import type { Platform } from '@shared/platform'
import {
  fitRemoteDesktopViewport,
  normalizeRemoteDesktopCoords,
  type RemoteDesktopNoticeCode,
  type RemoteDesktopQuality,
  type RemoteDesktopRouteKind,
  type RemoteDesktopSize,
} from '@shared/remote-desktop'
import { privacyButton } from '@shared/remote-desktop-privacy'
import { PRIVACY_SCREEN } from '@shared/yuyu/features'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { ProtectedPortalContext } from '@renderer/components/ui/protected-surface-context'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { SHEET_HEAD } from '@renderer/features/shell/sheet'
import { isMac, isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import {
  attachRemoteDesktopViewer,
  changeRemoteDesktopQuality,
  detachRemoteDesktopViewer,
  disconnectRemoteDesktopSession,
  offerRemoteDesktopClipboard,
  canDropRemoteDesktopFiles,
  pasteIntoRemoteDesktop,
  reconnectRemoteDesktopSession,
  remoteDesktopRouteCopyKey,
  remoteDesktopSessionKey,
  selectRemoteDesktopDisplay,
  sendRemoteDesktopInput,
  sendRemoteDesktopKeyEvent,
  sendRemoteDesktopShortcut,
  setRemoteDesktopDocumentHidden,
  takeOverRemoteDesktopSession,
  toggleRemoteDesktopPrivacy,
  toggleRemoteDesktopReadOnly,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopAttachOptions,
} from '@renderer/stores/remote-desktop-sessions'
import { RelayFailure } from './relay-failure'
import { CaptureFailure } from './capture-failure'
import { ClipboardBanner } from './clipboard-banner'
import { LockOverlay } from './lock-overlay'
import { useFileConfirmation } from './use-file-confirmation'
import { ViewerCursor } from './watched-cursor'
import { ReadOnlyTag } from './read-only-tag'
import { useDisplayWindows } from './use-display-windows'
import { useRemotePointer } from './remote-pointer'
import { formatRemoteDesktopViewerError, p2pReasonCopyKey } from './viewer-error'
import { ShortcutEditor } from './shortcut-editor'
import { ShortcutMenuItems } from './shortcut-menu'
import { useShortcutSettings, type ScreenShortcuts } from './shortcut-settings'
import { ShortcutAccess } from './shortcut-access'
import { useSystemKeys } from './use-system-keys'
import { useWebHostStore } from '@renderer/stores/web-host'
import { MuteItem, MuteNotice } from './viewer-mute'
import { ViewerSound } from './viewer-sound'
import { useViewerBarFold } from './viewer-bar-fold'
import { useViewerFullscreen } from './viewer-fullscreen'
import { shrinkScreen, type SmallScreenOrigin } from './small-screen'
import './remote-desktop-viewer.css'

export interface RemoteDesktopViewerProps {
  hostId: string | null
  hostPlatform?: Platform
  screenShortcuts?: ScreenShortcuts
  /** The computer's name, in the bar and the messages. */
  name: string
  /** How the computer is reached, until the connection says. */
  routeKind: RemoteDesktopRouteKind
  /** Control-session route label shown in the HUD when video uses a dedicated relay node. */
  sessionRoute?: string
  /** A window of its own knows no reason, only that it connects again by itself. */
  reconnectHint?: 'stopping' | 'updating' | 'offline' | 'automatic'
  /** What the bar holds before the name and at its end: the way back, room for the window's own. */
  barStart?: ReactNode
  barEnd?: ReactNode
  /** Whether the bar starts in the window's top left corner. */
  cornered?: boolean
  /** Moves the screen to a window of its own, or back from it. */
  move?: {
    icon: IconSvgElement
    label: string
    disabled?: boolean
    busy?: boolean
    run: () => void
  }
  /** How to connect, when this viewer is the one that does. */
  attach?: RemoteDesktopAttachOptions
  smallWindow?: SmallScreenOrigin
  /** The standalone window has no route settings or topology page. */
  hideRouteTools?: boolean
  /** Called with the last captured JPEG frame before disconnect/unload (used by standalone windows). */
  onThumbnail?: (dataUrl: string) => void
}

const THUMBNAIL_MAX_WIDTH = 960

/** Why the host's screen saver keeps the picture away. */
const SCREEN_SAVER_COPY = {
  screen_saver_view_only: 'viewer.screenSaver.viewOnly',
  screen_saver_protected: 'viewer.screenSaver.protected',
  screen_saver_active: 'viewer.screenSaver.active',
} as const satisfies Partial<Record<RemoteDesktopNoticeCode, string>>

function supportsWebCodecs(): boolean {
  return typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function'
}

function normalizedCoords(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  return normalizeRemoteDesktopCoords(canvas.getBoundingClientRect(), clientX, clientY)
}

function measureStageContentSize(stage: HTMLElement): RemoteDesktopSize {
  const style = window.getComputedStyle(stage)
  const padX =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
  const padY =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
  return {
    width: Math.max(0, stage.clientWidth - padX),
    height: Math.max(0, stage.clientHeight - padY),
  }
}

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
    return offscreen.toDataURL('image/jpeg', 0.85)
  } catch {
    return null
  }
}

/**
 * A computer's screen with its bar, for the main window's page and for a window of its own. It asks
 * nothing of the app around it, which a window of its own does not load.
 */
export function RemoteDesktopViewer({
  hostId,
  hostPlatform,
  screenShortcuts,
  name: displayName,
  routeKind: fallbackRouteKind,
  sessionRoute,
  reconnectHint,
  barStart,
  barEnd,
  cornered = false,
  move,
  smallWindow,
  attach,
  hideRouteTools = false,
  onThumbnail,
}: RemoteDesktopViewerProps) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const { t: common } = useTranslation('common')
  const sessionKey = remoteDesktopSessionKey(hostId)
  const session = useRemoteDesktopSessionsStore((s) => s.byKey[sessionKey] ?? null)

  const webCodecsAvailable = useMemo(() => supportsWebCodecs(), [])
  const [stageSize, setStageSize] = useState<RemoteDesktopSize | null>(null)
  const [captureShortcuts, setCaptureShortcuts] = useState(false)
  const [hudOpen, setHudOpen] = useState(false)
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false)
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [shortcutOpen, setShortcutOpen] = useState(false)
  const [editing, setEditing] = useState<string>()
  const shortcutFocus = useRef<'screen' | 'editor' | null>(null)
  const shortcuts = useShortcutSettings(
    shortcutOpen || !!editing || moreOpen,
    hostId,
    hostPlatform,
    screenShortcuts,
    !!editing,
    session?.viewerId,
  )
  const [switching, setSwitching] = useState(false)
  const [paintedSessionKey, setPaintedSessionKey] = useState<string | null>(null)
  const [pageNode, setPageNode] = useState<HTMLDivElement | null>(null)
  const pageRef = useRef<HTMLDivElement | null>(null)
  const setPage = useCallback((el: HTMLDivElement | null) => {
    pageRef.current = el
    setPageNode(el)
  }, [])
  const fullscreen = useViewerFullscreen(pageRef)
  const attachRef = useRef(attach)
  const onThumbnailRef = useRef(onThumbnail)
  useEffect(() => {
    onThumbnailRef.current = onThumbnail
  }, [onThumbnail])

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const imeRef = useRef<HTMLTextAreaElement | null>(null)
  const hudWrapRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)
  const hasDrawnLiveFrameRef = useRef(false)

  const siblings = useDisplayWindows(session, attach?.additional, pageNode?.ownerDocument)
  const phase = session?.phase ?? 'connecting'
  const computer = hostId ?? useWebHostStore.getState().host?.id ?? ''
  const sound = useMemo(
    () =>
      new ViewerSound(
        computer,
        undefined,
        hostId === null,
        hostId === null || typeof window === 'undefined'
          ? undefined
          : window.kettu?.remoteDesktop?.soundPreference,
      ),
    [computer, hostId],
  )
  const speaker = useSyncExternalStore(sound.subscribe, sound.snapshot, sound.snapshot)
  const [opus, setOpus] = useState(false)
  const offersAudio = !!session?.ownLane && session.capabilities.includes('audio.listen')
  useEffect(() => {
    if (
      !offersAudio ||
      typeof AudioDecoder !== 'function' ||
      typeof AudioContext !== 'function' ||
      typeof AudioWorkletNode !== 'function' ||
      typeof Worker !== 'function'
    )
      return
    let disposed = false
    void AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
      .then(({ supported }) => {
        if (!disposed) setOpus(supported === true)
      })
      .catch(() => {
        if (!disposed) setOpus(false)
      })
    return () => {
      disposed = true
    }
  }, [offersAudio])
  const canListen = offersAudio && opus
  const listenDisabled = phase !== 'live' || !!speaker.pending
  const audioStatus = speaker.pending
    ? t('viewer.readingAudio')
    : speaker.reconnecting
      ? t('viewer.reconnectingAudio')
      : null
  const listenTitle = audioStatus ?? t(speaker.on ? 'viewer.stopListening' : 'viewer.listen')
  useEffect(() => {
    sound.available(canListen && !listenDisabled)
  }, [sound, canListen, listenDisabled])
  const reconnecting = phase === 'reconnecting' || phase === 'reconnecting-p2p'
  const mode = session?.mode ?? 'control'
  const controls = phase === 'live' && mode === 'control'
  useEffect(() => sound.control(controls), [sound, controls])
  const offersMute = controls && !!speaker.canMute
  const quality = session?.quality ?? null
  const codec = session?.codec ?? (webCodecsAvailable ? 'h264' : 'jpeg')
  const displays = session?.displays ?? []
  const showEditor = !!editing && !!shortcuts.os
  const localKeys =
    shortcutOpen ||
    showEditor ||
    moreOpen ||
    (displayMenuOpen && displays.length > 1) ||
    qualityMenuOpen
  const activeDisplayIndex = session?.activeDisplayIndex ?? 0
  const activeController = session?.activeController ?? null
  const agentOperator = siblings.peer ? null : (session?.agentOperator ?? null)
  const hasFirstFrame = session?.hasFirstFrame ?? false
  const heldFrame = session?.heldFrame ?? false
  const cursorIncluded = session?.cursorIncluded ?? true
  const cursor = session?.cursor ?? { x: 0.5, y: 0.5, visible: false, shape: 'arrow' as const }
  const notice = session?.notice ?? null
  const noActiveDisplay = phase === 'live' && notice?.code === 'no_active_display'
  const displayAsleep = phase === 'live' && notice?.code === 'display_asleep'
  const displayWaiting = phase === 'live' && notice?.code === 'display_waiting'
  const locked = phase === 'live' ? (session?.locked ?? null) : null
  const captureFailed =
    phase === 'live' && (!locked || session?.unlocking) && notice?.code === 'capture_failed'
  const [dismissedPermission, dismissPermission] = useState<typeof notice>(null)
  const permissionLost =
    phase === 'live' && notice?.code === 'permission_lost' && notice !== dismissedPermission
  // A display that is asleep, or not there, is the nearer reason for having no picture.
  const lockedDark = locked === 'dark' && !displayAsleep && !noActiveDisplay && !captureFailed
  const screenSaver =
    phase === 'live' && !locked && notice && notice.code in SCREEN_SAVER_COPY
      ? SCREEN_SAVER_COPY[notice.code as keyof typeof SCREEN_SAVER_COPY]
      : null
  const wakesOnInput = displayAsleep && mode === 'control'
  const [wakeRequest, setWakeRequest] = useState<typeof notice>(null)
  const waking = wakesOnInput && wakeRequest === notice
  const closedReason = session?.closedReason ?? null
  const viewerError = session?.viewerError ?? null
  const consent = session?.relayConsent
  const cancelRelay = useRef<HTMLButtonElement>(null)
  const viewerId = session?.viewerId ?? null
  const privacy = PRIVACY_SCREEN ? session?.privacy : null
  const cancelCover = useRef<HTMLButtonElement>(null)
  const [confirmCover, setConfirmCover] = useState<typeof privacy>(null)
  const privacyLive = phase === 'live' && viewerId !== null
  const privacyControl = privacy && privacyButton(privacy, privacyLive, isWeb)
  const privacyReasonId = useId()
  const showPrivacyReason =
    privacyLive && privacy?.state === 'on' && !privacy.removable && privacy.pending === null
  const privacyTitle =
    privacy?.state === 'on'
      ? privacy.removable
        ? t('viewer.uncoverScreen')
        : t('viewer.privacyScreenRestricted')
      : t('viewer.privacyScreenHint', { host: displayName })
  const hostStats = session?.hostStats ?? null
  const sharing = phase === 'live' && mode === 'control' && session?.sharesClipboard === true
  const [draggingFiles, setDraggingFiles] = useState(false)
  const canDrop = () => !isWeb && canDropRemoteDesktopFiles(hostId)
  useEffect(() => {
    if (!draggingFiles) return
    const clear = () => setDraggingFiles(false)
    window.addEventListener('dragend', clear)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('blur', clear)
    }
  }, [draggingFiles])
  const { handlers, onPointerDown, blur } = useRemotePointer(
    hostId,
    phase === 'live' && mode === 'control' && (hasFirstFrame || wakesOnInput),
    canvasRef,
    hostPlatform,
  )
  const hasBlankOverlay =
    captureFailed ||
    noActiveDisplay ||
    displayAsleep ||
    lockedDark ||
    Boolean(screenSaver) ||
    phase === 'closed' ||
    phase === 'error'
  const canCompose =
    phase === 'live' && mode === 'control' && hasFirstFrame && !heldFrame && !hasBlankOverlay
  const modeRef = useRef(mode)
  const canComposeRef = useRef(canCompose)
  const resetImeSink = useCallback(() => {
    composingRef.current = false
    const el = imeRef.current
    if (!el) return
    el.value = ''
    el.removeAttribute('data-composing')
  }, [])
  useLayoutEffect(() => {
    modeRef.current = mode
    canComposeRef.current = canCompose
    if (!canCompose) resetImeSink()
  }, [mode, canCompose, resetImeSink])
  useLayoutEffect(() => {
    resetImeSink()
  }, [hostId, viewerId, activeDisplayIndex, resetImeSink])

  // Manual retries reuse the session key. Automatic retries keep their painted canvas.
  const resetPicture =
    !heldFrame &&
    (phase === 'closed' ||
      phase === 'error' ||
      (!hasFirstFrame && (phase === 'connecting' || phase === 'p2p')))
  if (paintedSessionKey !== null && (resetPicture || paintedSessionKey !== sessionKey))
    setPaintedSessionKey(null)
  useLayoutEffect(() => {
    if (resetPicture) hasDrawnLiveFrameRef.current = false
  }, [resetPicture])

  const drawFrameToCanvas = useCallback(
    (source: VideoFrame | ImageBitmap, width: number, height: number) => {
      const canvas = canvasRef.current
      if (!canvas) return false
      if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width
        canvas.height = height
        canvasCtxRef.current = null
      }
      let ctx = canvasCtxRef.current
      if (!ctx) {
        ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        canvasCtxRef.current = ctx
      }
      if (!ctx || ctx.isContextLost?.()) return false
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      if (!hasDrawnLiveFrameRef.current) {
        hasDrawnLiveFrameRef.current = true
        setPaintedSessionKey(sessionKey)
        if (onThumbnailRef.current) {
          const thumb = captureCanvasThumbnail(canvas)
          if (thumb) onThumbnailRef.current(thumb)
        }
      }
      return true
    },
    [sessionKey],
  )

  const resizeCanvas = useCallback((width: number, height: number) => {
    const canvas = canvasRef.current
    if (!canvas || width <= 0 || height <= 0) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      canvasCtxRef.current = null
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
      if (cancelled || hasDrawnLiveFrameRef.current) return
      if (useRemoteDesktopSessionsStore.getState().byKey[sessionKey]?.lastFrameDataUrl !== dataUrl)
        return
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

  // Attach to (or start) the global keep-alive session on mount; suspend on unmount.
  useEffect(() => {
    hasDrawnLiveFrameRef.current = false
    const canvas = canvasRef.current
    const captureThumbnail = (): string | null =>
      hasDrawnLiveFrameRef.current ? captureCanvasThumbnail(canvas) : null
    const sink = {
      audio: sound,
      captureThumbnail,
      cover() {
        hasDrawnLiveFrameRef.current = false
        if (!canvas) return
        const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
        ctx?.clearRect(0, 0, canvas.width, canvas.height)
        if (onThumbnailRef.current) {
          const blank = captureCanvasThumbnail(canvas)
          if (blank) onThumbnailRef.current(blank)
        }
      },
      canvas,
      drawFrame: drawFrameToCanvas,
      resizeCanvas,
    }
    attachRemoteDesktopViewer(hostId, displayName, sink, attachRef.current)

    // Listening follows the attached viewer, even when hidden.
    const onVisibility = (hidden: boolean): void => {
      if (hidden) resetImeSink()
      setRemoteDesktopDocumentHidden(hostId, hidden, sink)
    }
    onVisibility(isPageHidden())
    const off = subscribePageVisibility(onVisibility)
    const onBeforeUnload = (): void => {
      sound.attach(null)
      if (!onThumbnailRef.current) return
      const thumbnail = captureThumbnail()
      if (thumbnail) onThumbnailRef.current(thumbnail)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      off()
      window.removeEventListener('beforeunload', onBeforeUnload)
      const thumbnail = captureThumbnail()
      if (thumbnail) onThumbnailRef.current?.(thumbnail)
      detachRemoteDesktopViewer(hostId, thumbnail, sink)
    }
  }, [hostId, displayName, drawFrameToCanvas, resizeCanvas, sound, resetImeSink])

  useEffect(() => {
    window.addEventListener('blur', resetImeSink)
    return () => window.removeEventListener('blur', resetImeSink)
  }, [resetImeSink])

  // Track the available inner content box of `.k-rd-stage` so `.k-rd-viewport` always scales
  // proportionally (both down and up) to fill the stage at any quality tier or window size.
  useEffect(() => {
    if (!sharing) return
    const away = () => offerRemoteDesktopClipboard(hostId, false)
    const offer = () => offerRemoteDesktopClipboard(hostId, true)
    if (document.hasFocus()) offer()
    else away()
    window.addEventListener('blur', away)
    window.addEventListener('focus', offer)
    return () => {
      window.removeEventListener('blur', away)
      window.removeEventListener('focus', offer)
    }
  }, [hostId, sharing])

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const updateSize = (width: number, height: number): void => {
      const nextWidth = Number.isFinite(width) && width > 0 ? width : 0
      const nextHeight = Number.isFinite(height) && height > 0 ? height : 0
      setStageSize((prev) =>
        prev && prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      )
    }
    const syncFromDom = (): void => {
      const measured = measureStageContentSize(stage)
      updateSize(measured.width, measured.height)
    }
    syncFromDom()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (!entry) return
        const box = entry.contentBoxSize?.[0]
        const width = box ? box.inlineSize : entry.contentRect.width
        const height = box ? box.blockSize : entry.contentRect.height
        updateSize(width, height)
      })
      observer.observe(stage)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', syncFromDom)
    return () => window.removeEventListener('resize', syncFromDom)
  }, [])

  // Close diagnostics popover on outside pointerdown or Escape.
  useEffect(() => {
    if (!hudOpen) return
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      if (hudWrapRef.current && !hudWrapRef.current.contains(event.target as Node)) {
        setHudOpen(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (hudWrapRef.current?.contains(document.activeElement)) {
          hudWrapRef.current.querySelector('button')?.focus()
        }
        setHudOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [hudOpen])

  const focusInputSink = useCallback(() => {
    imeRef.current?.focus({ preventScroll: true })
  }, [])

  /** An input method shows its candidates by the input, so that goes where the user clicked. */
  const placeInputSink = useCallback((x: number, y: number) => {
    imeRef.current?.style.setProperty('--sink-x', `${x * 100}%`)
    imeRef.current?.style.setProperty('--sink-y', `${y * 100}%`)
  }, [])

  // Any key wakes the display, so keys go to the computer unless something else here has the focus.
  useEffect(() => {
    if (wakesOnInput && document.activeElement === document.body) focusInputSink()
  }, [wakesOnInput, focusInputSink])

  // Full screen, there is nothing of this app's to use a shortcut on but the bar.
  const capturing = !localKeys && (captureShortcuts || (fullscreen.active && mode === 'control'))
  const confirmingPrivacy = !!confirmCover && confirmCover === privacy && !privacyControl?.disabled
  const localOverlay = localKeys || hudOpen || confirmingPrivacy || !!consent
  useLayoutEffect(() => {
    if (localOverlay) blur()
  }, [localOverlay, blur])
  const confirmation = useFileConfirmation(imeRef)
  const inStage = useCallback(
    (target: EventTarget | null) => {
      const node = target as Node | null
      return !!(stageRef.current?.contains(node) || confirmation.contains(node))
    },
    [confirmation],
  )
  const showShortcutAccess = useSystemKeys(
    hostId,
    // Without its permission the host takes no input, whether or not the banner was dismissed.
    capturing &&
      !localOverlay &&
      (wakesOnInput || (hasFirstFrame && !hasBlankOverlay && notice?.code !== 'permission_lost')),
    phase,
    mode,
    fullscreen.active ? 'fullscreen' : pageRef,
    inStage,
  )

  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const down = event.type === 'keydown'
      const onBar = confirmation.contains(event.target as Node)
      if (!onBar && event.target !== imeRef.current && event.target !== stageRef.current) return
      if (localOverlay || confirmation.local(event)) return
      if (
        down &&
        composingRef.current &&
        event.key === 'Escape' &&
        !event.nativeEvent.isComposing &&
        event.keyCode !== 229
      ) {
        resetImeSink()
      }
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
        { captureShortcuts: capturing },
      )
      if (down && intercept) {
        if (wakesOnInput) setWakeRequest(notice)
        event.preventDefault()
        event.stopPropagation()
      }
    },
    [capturing, confirmation, hostId, localOverlay, resetImeSink, wakesOnInput, notice],
  )

  const handleStageBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (inStage(event.target) && !inStage(event.relatedTarget)) {
        resetImeSink()
        blur()
      }
    },
    [blur, inStage, resetImeSink],
  )

  // Something may have been copied in this window since.
  const handleStageFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (!inStage(event.relatedTarget)) offerRemoteDesktopClipboard(hostId)
    },
    [hostId, inStage],
  )

  const handleTogglePrivacy = (): void => {
    if (!privacy || privacyControl?.disabled) return
    if (privacy.state === 'on') {
      blur()
      toggleRemoteDesktopPrivacy(hostId)
    } else setConfirmCover(privacy)
  }

  const handleToggleCaptureShortcuts = useCallback(() => {
    blur()
    setCaptureShortcuts((v) => !v)
  }, [blur])

  const syncCompositionBox = useCallback((hasText: boolean) => {
    imeRef.current?.toggleAttribute(
      'data-composing',
      canComposeRef.current && composingRef.current && hasText,
    )
  }, [])

  const handleCompositionStart = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = canComposeRef.current
      syncCompositionBox(event.data.length > 0 || (imeRef.current?.value.length ?? 0) > 0)
    },
    [syncCompositionBox],
  )

  const handleCompositionUpdate = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      syncCompositionBox(event.data.length > 0)
    },
    [syncCompositionBox],
  )

  const handleCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      const text = composingRef.current && canComposeRef.current ? event.data : ''
      resetImeSink()
      if (text) {
        sendRemoteDesktopInput(hostId, { kind: 'text', text })
      }
    },
    [hostId, resetImeSink],
  )

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      if (modeRef.current !== 'control') return
      const text = event.clipboardData.getData('text/plain')
      const files = Array.from(event.clipboardData.files)
      event.preventDefault()
      pasteIntoRemoteDesktop(hostId, text, files)
    },
    [hostId],
  )

  const handleDisconnect = useCallback(() => {
    const thumb = hasDrawnLiveFrameRef.current ? captureCanvasThumbnail(canvasRef.current) : null
    if (thumb) onThumbnailRef.current?.(thumb)
    disconnectRemoteDesktopSession(hostId, 'user', thumb)
  }, [hostId])

  const handleTakeOver = useCallback(async () => {
    setSwitching(true)
    try {
      await takeOverRemoteDesktopSession(hostId)
    } finally {
      setSwitching(false)
    }
  }, [hostId])

  const handleToggleReadOnly = useCallback(async () => {
    setSwitching(true)
    try {
      await toggleRemoteDesktopReadOnly(hostId)
    } finally {
      setSwitching(false)
    }
  }, [hostId])

  const handleSelectDisplay = useCallback(
    async (index: number) => {
      await selectRemoteDesktopDisplay(hostId, index)
    },
    [hostId],
  )

  const handleChangeQuality = useCallback(
    async (next: RemoteDesktopQuality) => {
      await changeRemoteDesktopQuality(hostId, next)
    },
    [hostId],
  )

  const otherController =
    phase === 'live' &&
    mode === 'view' &&
    activeController &&
    activeController.viewerId !== viewerId &&
    !siblings.peer
      ? activeController
      : null

  const effectiveRouteKind = session?.routeKind ?? fallbackRouteKind
  const confirmedVideoRelay =
    session?.routeKind === 'relay' && (phase === 'live' || phase === 'paused')
  const viaNode =
    (phase === 'live' || reconnecting) && effectiveRouteKind === 'rd-relay' && session?.nodeName
  const routeLabel = viaNode
    ? t('viewer.relay.via', { node: viaNode })
    : t(remoteDesktopRouteCopyKey(effectiveRouteKind, confirmedVideoRelay))
  const effectiveRttMs =
    session?.rttMs ??
    (hostStats && hostStats.rttMs > 0 ? Math.max(1, Math.round(hostStats.rttMs)) : null)
  const effectiveDecodeMs =
    session?.decodeMs ??
    (hostStats && hostStats.decodeMs > 0 ? Math.max(1, Math.round(hostStats.decodeMs)) : null)
  const effectiveFps =
    (session?.fps ?? 0) > 0 ? (session?.fps ?? 0) : hostStats ? Math.round(hostStats.fps) : 0
  const headlineLatency = effectiveRttMs
  const showStats =
    !hasBlankOverlay && !consent && (heldFrame || (phase === 'live' && hasFirstFrame))
  const statsLabel = !showStats
    ? undefined
    : headlineLatency !== null
      ? t('viewer.statsLatency', {
          route: routeLabel,
          latency: headlineLatency,
          fps: effectiveFps,
        })
      : t('viewer.stats', { route: routeLabel, fps: effectiveFps })

  const formatRateKbps = (kbps: number): string =>
    kbps >= 1000
      ? t('viewer.hud.mbpsValue', { value: (kbps / 1000).toFixed(1) })
      : kbps > 0
        ? t('viewer.hud.kbpsValue', { value: Math.round(kbps) })
        : t('viewer.hud.na')

  const effectiveBitrateKbps =
    (session?.bitrateKbps ?? 0) > 0
      ? (session?.bitrateKbps ?? 0)
      : hostStats
        ? Math.round(hostStats.bitrateBps / 1000)
        : 0
  const bitrateLabel = formatRateKbps(effectiveBitrateKbps)
  const bweLabel = hostStats
    ? formatRateKbps(Math.round(hostStats.estimatedBandwidthBps / 1000))
    : t('viewer.hud.na')
  const encodeLabel = hostStats
    ? t('viewer.hud.encodeValue', {
        ms: t('viewer.hud.msValue', {
          value: (Math.round(hostStats.timing.encodeMs * 10) / 10).toFixed(1),
        }),
        mode: t(hostStats.hardware ? 'viewer.hud.hw' : 'viewer.hud.sw'),
      })
    : t('viewer.hud.na')
  const sessionResolution = session?.resolution ?? null
  const hostStatsWidth = hostStats?.width ?? 0
  const hostStatsHeight = hostStats?.height ?? 0
  const effectiveResolution = useMemo<RemoteDesktopSize | null>(
    () =>
      sessionResolution ??
      (hostStatsWidth > 0 && hostStatsHeight > 0
        ? { width: hostStatsWidth, height: hostStatsHeight }
        : null),
    [sessionResolution, hostStatsWidth, hostStatsHeight],
  )
  const viewportSize = useMemo(
    () => fitRemoteDesktopViewport(stageSize, effectiveResolution),
    [stageSize, effectiveResolution],
  )
  const viewportStyle = useMemo(
    () =>
      viewportSize
        ? { width: `${viewportSize.width}px`, height: `${viewportSize.height}px` }
        : undefined,
    [viewportSize],
  )
  const effectiveIdrPerMin = Math.max(session?.idrPerMin ?? 0, hostStats?.keyframesLastMinute ?? 0)
  const effectiveDroppedFrames = (session?.droppedFrames ?? 0) + (hostStats?.droppedFrames ?? 0)

  const displayOptions = displays.map((d) => ({
    value: String(d.index),
    label: (siblings.open && d.name.trim()) || t('viewer.displayIndex', { index: d.index + 1 }),
  }))
  const qualityOptions: { value: RemoteDesktopQuality; label: string }[] = [
    { value: 'smooth', label: t('viewer.quality.smooth') },
    { value: 'auto', label: t('viewer.quality.auto') },
    { value: 'crisp', label: t('viewer.quality.crisp') },
    { value: 'native', label: t('viewer.quality.native') },
  ]
  const currentQualityLabel =
    qualityOptions.find((o) => o.value === quality)?.label ?? t('viewer.quality.label')
  const currentDisplayLabel = t('viewer.displayIndex', { index: activeDisplayIndex + 1 })

  const displayLabel =
    displayOptions.find((o) => o.value === String(activeDisplayIndex))?.label ?? currentDisplayLabel
  const title =
    displays.length > 1 && siblings.open ? displayName + '　' + displayLabel : displayName
  const displayItems = displayOptions.map((o) => (
    <div key={o.value} className="flex items-center gap-1">
      <DropdownMenuRadioItem className="min-w-0 flex-1" value={o.value}>
        <span className="max-w-52 truncate">{o.label}</span>
      </DropdownMenuRadioItem>
      {siblings.open && Number(o.value) !== activeDisplayIndex && (
        <DropdownMenuItem
          className="text-secondary"
          aria-label={t('viewer.newWindow') + ' · ' + o.label}
          onClick={() => siblings.open?.(Number(o.value), hostPlatform)}
        >
          {t('viewer.newWindow')}
        </DropdownMenuItem>
      )}
    </div>
  ))
  const { barRef, folded } = useViewerBarFold(
    [
      title,
      statsLabel,
      currentQualityLabel,
      currentDisplayLabel,
      displays.length,
      cornered,
      fullscreen.active,
      showShortcutAccess,
      Boolean(move),
      Boolean(smallWindow),
      offersMute,
    ].join('|'),
    privacyControl?.visible ?? false,
    canListen,
  )
  const shortcutsFolded = folded.includes('shortcuts')
  const hasMoreItems =
    offersMute ||
    folded.includes('quality') ||
    shortcutsFolded ||
    (folded.includes('display') && displays.length > 1) ||
    folded.includes('readOnly') ||
    folded.includes('sound') ||
    folded.includes('privacy')
  const shortcutTarget = JSON.stringify([sessionKey, phase, viewerId, shortcuts.link])
  const [previousTarget, setPreviousTarget] = useState(shortcutTarget)
  if (previousTarget !== shortcutTarget) {
    setPreviousTarget(shortcutTarget)
    setShortcutOpen(false)
    setMoreOpen(false)
    setEditing(undefined)
  }
  if (moreOpen && !hasMoreItems) setMoreOpen(false)
  if (shortcutOpen && shortcutsFolded) setShortcutOpen(false)
  if (displayMenuOpen && (displays.length < 2 || folded.includes('display')))
    setDisplayMenuOpen(false)
  if (qualityMenuOpen && folded.includes('quality')) setQualityMenuOpen(false)
  const changed = shortcuts.scope !== undefined && shortcuts.scope !== editing
  if (editing && (!shortcuts.reload || changed)) setEditing(undefined)
  const anyMenuOpen = localKeys || hudOpen
  const barHidden = fullscreen.active && !fullscreen.barShown && !anyMenuOpen
  const moving = useRef(false)
  const latestMove = useRef({ sessionKey, move })
  useLayoutEffect(() => {
    latestMove.current = { sessionKey, move }
  }, [sessionKey, move])
  const moveScreen = async () => {
    if (moving.current) return
    if (!fullscreen.active) return move?.run()
    moving.current = true
    try {
      blur()
      await fullscreen.toggle()
      const { sessionKey: key, move: next } = latestMove.current
      if (!pageRef.current || key !== sessionKey || !next || next.busy || next.disabled) return
      const now = useRemoteDesktopSessionsStore.getState().byKey[sessionKey]
      if (!now || now.phase !== phase || now.viewerId !== viewerId) return
      next.run()
    } finally {
      moving.current = false
    }
  }
  const openRouteTools = async (tool: 'route' | 'measure') => {
    blur()
    setHudOpen(false)
    if (fullscreen.active) await fullscreen.toggle()
    if (tool === 'route') {
      const { openSettingsRow } = await import('@renderer/stores/view')
      openSettingsRow('remote', null, 'relay-overrides')
    } else {
      const { openTopology } = await import('@renderer/stores/topology')
      openTopology({ details: true })
    }
  }
  const fullscreenLabel = t(fullscreen.active ? 'viewer.exitFullscreen' : 'viewer.fullscreen')
  const toggleFullscreen = (fromKeyboard: boolean): void => {
    blur()
    setHudOpen(false)
    setMoreOpen(false)
    setShortcutOpen(false)
    setDisplayMenuOpen(false)
    setQualityMenuOpen(false)
    void fullscreen.toggle()
    // Tab belongs to the remote computer once the input sink has focus.
    if (!fromKeyboard) focusInputSink()
  }
  const showWatchedCursor =
    phase === 'live' &&
    hasFirstFrame &&
    !cursorIncluded &&
    mode === 'view' &&
    !siblings.automatic &&
    cursor.visible
  const isRestrictedError =
    phase === 'error' &&
    (viewerError?.officialRelayRestricted === true || viewerError?.code === 'restricted')

  const reconnectMessage =
    (reconnecting || heldFrame) &&
    (reconnectHint === 'automatic' ? (
      t('viewer.reconnectingAutomatically')
    ) : (
      <>
        {t('viewer.reconnecting')}
        {reconnectHint && (
          <small className="k-rd-reconnect-hint">
            {t(`viewer.reconnectHint.${reconnectHint}`, { host: displayName })}
          </small>
        )}
      </>
    ))
  const reconnectButton = (
    <button
      type="button"
      className="k-rd-btn"
      data-v="primary"
      onClick={() => reconnectRemoteDesktopSession(hostId, displayName)}
    >
      {t('viewer.reconnect')}
    </button>
  )
  const connectingMessage = reconnecting
    ? reconnectMessage
    : phase === 'p2p'
      ? t('viewer.connectingP2p', { host: displayName })
      : phase === 'connecting'
        ? t('viewer.connecting', { host: displayName })
        : displayWaiting
          ? t('yuyu:remoteDesktop.displayWaiting')
          : t('viewer.waitingFrame')
  // Nothing to look at yet, and nothing on screen that says why.
  const waiting =
    ((phase === 'connecting' || phase === 'p2p') && !consent) ||
    reconnecting ||
    (phase === 'live' && !hasFirstFrame && !session?.resumingPreview && !hasBlankOverlay)

  const showReadOnlyTag =
    !siblings.automatic && mode === 'view' && phase === 'live' && hasFirstFrame && !hasBlankOverlay

  // While control is full screen the toggle edits the preference for when it ends.
  const captureLabel = fullscreen.active
    ? `${t('viewer.exitFullscreen')} → ${t('viewer.captureShortcuts')}`
    : t('viewer.captureShortcuts')
  const captureTooltip = fullscreen.active
    ? `${captureLabel} · ${t('viewer.captureShortcutsFullscreen')}`
    : t(isMac ? 'viewer.captureShortcutsMac' : 'viewer.captureShortcutsOther')
  const shortcutFinalFocus = () => {
    const target = shortcutFocus.current
    shortcutFocus.current = null
    return target === 'screen' ? imeRef.current : target !== 'editor'
  }
  const shortcutOS = shortcuts.os
  const literal = session?.capabilities?.includes('input.literal') === true
  const sendShortcut =
    canCompose &&
    session?.shortcutFrame &&
    paintedSessionKey === sessionKey &&
    notice?.code !== 'permission_lost' &&
    shortcutOS
      ? (key: ShortcutKey) => sendRemoteDesktopShortcut(hostId, key, shortcutOS)
      : undefined
  const shortcutItems = (
    <ShortcutMenuItems
      settings={shortcuts}
      host={displayName}
      canCapture={phase === 'live' && mode === 'control'}
      capture={captureShortcuts}
      literal={literal}
      toggle={(pointer) => {
        if (fullscreen.active || (pointer && !captureShortcuts)) shortcutFocus.current = 'screen'
        handleToggleCaptureShortcuts()
      }}
      send={
        sendShortcut &&
        ((key) => {
          sendShortcut(key)
          shortcutFocus.current = 'screen'
        })
      }
      edit={() => {
        shortcutFocus.current = 'editor'
        setEditing(shortcuts.scope)
      }}
    />
  )
  const readOnlyTooltip = t('viewer.readOnlyHint')
  const posterUrl =
    !hasBlankOverlay && !heldFrame && paintedSessionKey !== sessionKey
      ? (session?.lastFrameDataUrl ?? null)
      : null

  return (
    <div
      ref={setPage}
      data-kettu-region="remote-desktop"
      data-fullscreen={fullscreen.active || undefined}
      className="k-rd-page"
      onKeyDown={handleKey}
      onKeyUp={handleKey}
      onBlur={handleStageBlur}
    >
      <ProtectedPortalContext value={fullscreen.active ? pageNode : null}>
        {showEditor && (
          <ShortcutEditor
            settings={shortcuts}
            literal={literal}
            send={sendShortcut}
            close={() => setEditing(undefined)}
            finalFocus={imeRef}
          />
        )}
        {fullscreen.active && (
          <button
            type="button"
            className="k-rd-edge"
            aria-label={t('viewer.showToolbar')}
            {...fullscreen.edge}
            onClick={(event) => {
              if (event.detail === 0) hudWrapRef.current?.querySelector('button')?.focus()
            }}
          >
            <span />
          </button>
        )}
        <header
          ref={barRef}
          data-fold={folded.join(' ')}
          data-more={offersMute || undefined}
          data-kettu-region="topbar"
          data-corner-head={fullscreen.active ? undefined : ''}
          className={cn('k-rd-header', !fullscreen.active && ['app-region-drag', SHEET_HEAD])}
          data-cornered={(cornered && !fullscreen.active) || undefined}
          data-hidden={barHidden || undefined}
          {...fullscreen.bar}
        >
          {!fullscreen.active && barStart}
          <div className="k-rd-header__left">
            <strong className="k-rd-host-name" title={title}>
              {title}
            </strong>
            <div ref={hudWrapRef} className="k-rd-stats-wrap app-region-no-drag">
              <button
                type="button"
                className="k-rd-t k-rd-stats"
                aria-expanded={hudOpen}
                aria-haspopup="dialog"
                aria-label={t('viewer.hud.buttonTitle')}
                aria-description={statsLabel}
                title={t('viewer.hud.buttonTitle')}
                onClick={() => setHudOpen((open) => !open)}
              >
                <Icon icon={DashboardSpeed01Icon} size={15} />
                {showStats && (
                  <>
                    <span className="k-rd-route">{routeLabel}</span>
                    {headlineLatency !== null && (
                      <span>{t('viewer.hud.msValue', { value: headlineLatency })}</span>
                    )}
                    <span>{t('viewer.hud.fpsValue', { value: effectiveFps })}</span>
                  </>
                )}
              </button>
              {hudOpen && (
                <div
                  className="k-rd-hud-popover app-region-no-drag"
                  role="dialog"
                  aria-label={t('viewer.hud.title')}
                >
                  <dl className="k-rd-hud-grid">
                    <dt>{t('viewer.hud.transport')}</dt>
                    <dd>{routeLabel}</dd>
                    {viaNode && sessionRoute && (
                      <>
                        <dt>{t('viewer.relay.sessionRoute')}</dt>
                        <dd>{sessionRoute}</dd>
                      </>
                    )}
                    <dt>{t('viewer.hud.rtt')}</dt>
                    <dd>
                      {effectiveRttMs !== null
                        ? t('viewer.hud.msValue', { value: effectiveRttMs })
                        : t('viewer.hud.na')}
                    </dd>
                    <dt>{t('viewer.hud.fps')}</dt>
                    <dd>{t('viewer.hud.fpsValue', { value: effectiveFps })}</dd>
                    <dt>{t('viewer.hud.resolution')}</dt>
                    <dd>
                      {effectiveResolution
                        ? `${effectiveResolution.width} × ${effectiveResolution.height}`
                        : t('viewer.hud.na')}
                    </dd>
                    <dt>{t('viewer.hud.bitrate')}</dt>
                    <dd>{bitrateLabel}</dd>
                    {hostStats && (
                      <>
                        <dt>{t('viewer.hud.bwe')}</dt>
                        <dd>{bweLabel}</dd>
                        <dt>{t('viewer.hud.encode')}</dt>
                        <dd>{encodeLabel}</dd>
                      </>
                    )}
                    <dt>{t('viewer.hud.decode')}</dt>
                    <dd>
                      {effectiveDecodeMs !== null
                        ? t('viewer.hud.msValue', { value: effectiveDecodeMs })
                        : t('viewer.hud.na')}
                    </dd>
                    <dt>{t('viewer.hud.idrRate')}</dt>
                    <dd>{effectiveIdrPerMin}</dd>
                    <dt>{t('viewer.hud.dropped')}</dt>
                    <dd>{effectiveDroppedFrames}</dd>
                  </dl>
                  {!isWeb && !hideRouteTools && (
                    <div className="k-rd-route-actions">
                      <button
                        type="button"
                        className="k-rd-btn"
                        onClick={() => void openRouteTools('route')}
                      >
                        {t('viewer.hud.dedicatedRoute')}
                      </button>
                      <button
                        type="button"
                        className="k-rd-btn"
                        onClick={() => void openRouteTools('measure')}
                      >
                        {t('viewer.hud.measure')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="k-rd-header__right app-region-no-drag">
            {displays.length > 1 && (
              <DropdownMenu open={displayMenuOpen} onOpenChange={setDisplayMenuOpen}>
                <DropdownMenuTrigger
                  className="k-rd-t k-rd-bar-display"
                  disabled={phase !== 'live'}
                  aria-label={currentDisplayLabel}
                  title={t('viewer.display')}
                >
                  <span>{currentDisplayLabel}</span>
                  <Icon icon={ArrowDown01Icon} size={12} stroke={2.2} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={String(activeDisplayIndex)}
                    onValueChange={(val) => {
                      if (Number(val) !== activeDisplayIndex) void handleSelectDisplay(Number(val))
                    }}
                  >
                    {displayItems}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <DropdownMenu open={qualityMenuOpen} onOpenChange={setQualityMenuOpen}>
              <DropdownMenuTrigger
                className="k-rd-t k-rd-bar-quality"
                disabled={phase !== 'live'}
                aria-label={
                  quality
                    ? t('viewer.quality.current', { quality: currentQualityLabel })
                    : currentQualityLabel
                }
                title={t('viewer.quality.label')}
              >
                <span>{currentQualityLabel}</span>
                <Icon icon={ArrowDown01Icon} size={12} stroke={2.2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={quality}
                  onValueChange={(next) => {
                    if (next !== quality) void handleChangeQuality(next as RemoteDesktopQuality)
                  }}
                >
                  {qualityOptions.map((o) => (
                    <DropdownMenuRadioItem key={o.value} value={o.value} closeOnClick>
                      {o.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu open={shortcutOpen} onOpenChange={setShortcutOpen}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <DropdownMenuTrigger
                      className="k-rd-t k-rd-i k-rd-bar-shortcuts"
                      aria-pressed={captureShortcuts}
                      aria-label={captureTooltip}
                      disabled={phase !== 'live'}
                    />
                  }
                >
                  <Icon icon={CommandIcon} size={17} stroke={1.7} />
                </TooltipTrigger>
                <TooltipContent side="bottom">{captureTooltip}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent
                align="end"
                className="w-[222px] max-w-(--available-width)"
                finalFocus={shortcutFinalFocus}
              >
                {shortcutItems}
              </DropdownMenuContent>
            </DropdownMenu>

            {showShortcutAccess && <ShortcutAccess />}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="k-rd-t k-rd-i k-rd-bar-readonly"
                    aria-pressed={mode === 'view'}
                    aria-label={readOnlyTooltip}
                    disabled={
                      phase !== 'live' || switching || !!otherController || siblings.automatic
                    }
                    onClick={() => void handleToggleReadOnly()}
                  />
                }
              >
                <Icon icon={EyeIcon} size={17} stroke={1.7} />
              </TooltipTrigger>
              <TooltipContent side="bottom">{readOnlyTooltip}</TooltipContent>
            </Tooltip>

            {canListen && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="k-rd-t k-rd-i k-rd-bar-sound"
                      aria-pressed={speaker.on}
                      aria-label={listenTitle}
                      disabled={listenDisabled}
                      onClick={sound.toggle}
                    />
                  }
                >
                  <Icon icon={speaker.on ? VolumeHighIcon : VolumeOffIcon} size={17} stroke={1.7} />
                </TooltipTrigger>
                <TooltipContent side="bottom">{listenTitle}</TooltipContent>
              </Tooltip>
            )}
            {privacyControl?.visible && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="k-rd-t k-rd-i k-rd-bar-privacy"
                      aria-pressed={privacyControl.pressed}
                      aria-busy={privacy?.pending !== null}
                      aria-label={t('viewer.privacyScreen')}
                      aria-description={privacyTitle}
                      aria-disabled={showPrivacyReason || undefined}
                      disabled={privacyControl.disabled && !showPrivacyReason}
                      onClick={privacyControl.disabled ? undefined : handleTogglePrivacy}
                    />
                  }
                >
                  <Icon icon={ComputerProtectionIcon} size={17} stroke={1.7} />
                </TooltipTrigger>
                <TooltipContent side="bottom">{privacyTitle}</TooltipContent>
              </Tooltip>
            )}
            <DropdownMenu open={moreOpen && hasMoreItems} onOpenChange={setMoreOpen}>
              <DropdownMenuTrigger
                className="k-rd-t k-rd-i k-rd-bar-more"
                aria-label={t('viewer.more')}
                title={t('viewer.more')}
              >
                <Icon icon={MoreHorizontalIcon} size={17} stroke={1.7} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" finalFocus={shortcutFinalFocus}>
                {folded.includes('display') && displays.length > 1 && (
                  <>
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{t('viewer.display')}</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={String(activeDisplayIndex)}
                        disabled={phase !== 'live'}
                        onValueChange={(val) => {
                          if (Number(val) !== activeDisplayIndex)
                            void handleSelectDisplay(Number(val))
                        }}
                      >
                        {displayItems}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                {folded.includes('quality') && (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t('viewer.quality.label')}</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={quality}
                      disabled={phase !== 'live'}
                      onValueChange={(next) => {
                        if (next !== quality) void handleChangeQuality(next as RemoteDesktopQuality)
                      }}
                    >
                      {qualityOptions.map((o) => (
                        <DropdownMenuRadioItem key={o.value} value={o.value}>
                          {o.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                )}
                {(shortcutsFolded || folded.includes('readOnly')) && (
                  <>
                    <DropdownMenuSeparator />
                    {shortcutsFolded && (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger disabled={phase !== 'live'} title={captureTooltip}>
                          <Icon icon={CommandIcon} size={15} />
                          {captureLabel}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-[222px] max-w-(--available-width)">
                          {shortcutItems}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    )}
                    {shortcutsFolded && showShortcutAccess && <ShortcutAccess menu />}
                    {folded.includes('readOnly') && (
                      <DropdownMenuCheckboxItem
                        checked={mode === 'view'}
                        disabled={
                          phase !== 'live' || switching || !!otherController || siblings.automatic
                        }
                        title={readOnlyTooltip}
                        onCheckedChange={() => void handleToggleReadOnly()}
                      >
                        <Icon icon={EyeIcon} size={15} />
                        {t('viewer.readOnly')}
                      </DropdownMenuCheckboxItem>
                    )}
                  </>
                )}
                {canListen && folded.includes('sound') && (
                  <DropdownMenuCheckboxItem
                    checked={speaker.on}
                    disabled={listenDisabled}
                    onCheckedChange={sound.toggle}
                  >
                    <Icon icon={speaker.on ? VolumeHighIcon : VolumeOffIcon} size={15} />
                    {audioStatus ?? t('viewer.listen')}
                  </DropdownMenuCheckboxItem>
                )}
                {offersMute && (
                  <>
                    {folded.includes('quality') && !folded.includes('shortcuts') && (
                      <DropdownMenuSeparator />
                    )}
                    <MuteItem sound={sound} speaker={speaker} />
                  </>
                )}
                {privacyControl?.visible && folded.includes('privacy') && (
                  <DropdownMenuCheckboxItem
                    checked={privacyControl.pressed}
                    disabled={privacyControl.disabled}
                    title={privacyControl.disabled ? undefined : privacyTitle}
                    aria-label={t('viewer.privacyScreen')}
                    aria-describedby={showPrivacyReason ? privacyReasonId : undefined}
                    className={
                      showPrivacyReason
                        ? 'data-disabled:opacity-100 [&>svg]:mt-1 [&>svg]:self-start [&>svg]:opacity-40'
                        : undefined
                    }
                    onCheckedChange={handleTogglePrivacy}
                  >
                    <Icon icon={ComputerProtectionIcon} size={15} />
                    <span className="flex min-w-0 grow flex-col">
                      <span className={showPrivacyReason ? 'opacity-40' : undefined}>
                        {t('viewer.privacyScreen')}
                      </span>
                      {showPrivacyReason && (
                        <span
                          id={privacyReasonId}
                          className="w-0 min-w-full text-small text-tertiary whitespace-normal wrap-anywhere"
                        >
                          {privacyTitle}
                        </span>
                      )}
                    </span>
                  </DropdownMenuCheckboxItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <i className="k-rd-div" aria-hidden />

            {!isWeb && smallWindow && window.kettu.smallScreen && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="k-rd-t k-rd-i"
                      aria-label={t('viewer.smallWindow.shrink')}
                      disabled={phase !== 'live' || !hasFirstFrame || switching || move?.busy}
                      onClick={async () => {
                        if (!session || !canvasRef.current) return
                        const source = canvasRef.current
                        setSwitching(true)
                        try {
                          if (fullscreen.active) await fullscreen.toggle()
                          if (source.isConnected)
                            await shrinkScreen(session, source, hostPlatform, smallWindow)
                        } finally {
                          setSwitching(false)
                        }
                      }}
                    />
                  }
                >
                  <Icon icon={PictureInPictureOnIcon} size={17} stroke={1.7} />
                </TooltipTrigger>
                <TooltipContent side="bottom">{t('viewer.smallWindow.shrink')}</TooltipContent>
              </Tooltip>
            )}
            {move && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="k-rd-t k-rd-i"
                      aria-label={move.label}
                      aria-busy={move.busy || undefined}
                      data-busy={move.busy ? '' : undefined}
                      disabled={move.disabled || move.busy || switching}
                      onClick={() => void moveScreen()}
                    />
                  }
                >
                  {move.busy ? (
                    <span className="k-rd-bar-spin" aria-hidden />
                  ) : (
                    <Icon icon={move.icon} size={17} stroke={1.7} />
                  )}
                </TooltipTrigger>
                <TooltipContent side="bottom">{move.label}</TooltipContent>
              </Tooltip>
            )}

            {fullscreen.available && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="k-rd-t k-rd-i"
                      aria-label={fullscreenLabel}
                      onClick={(event) => toggleFullscreen(event.detail === 0)}
                    />
                  }
                >
                  <Icon
                    icon={fullscreen.active ? MinimizeScreenIcon : FullScreenIcon}
                    size={17}
                    stroke={1.7}
                  />
                </TooltipTrigger>
                <TooltipContent side="bottom">{fullscreenLabel}</TooltipContent>
              </Tooltip>
            )}

            <button
              type="button"
              className="k-rd-btn k-rd-disconnect"
              data-v="danger"
              disabled={phase === 'closed'}
              onClick={handleDisconnect}
            >
              {t('viewer.disconnect')}
            </button>
          </div>
          {!fullscreen.active && barEnd}
        </header>

        {confirmingPrivacy && (
          <AlertDialog open onOpenChange={(open) => !open && setConfirmCover(null)}>
            <AlertDialogContent initialFocus={cancelCover}>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('viewer.privacyScreen')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('viewer.privacyScreenHint', { host: displayName })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel ref={cancelCover}>{common('actions.cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirmCover(null)
                    // Never turn a stale cover request into an uncover after another viewer acts.
                    if (
                      useRemoteDesktopSessionsStore.getState().byKey[sessionKey]?.privacy ===
                      confirmCover
                    )
                      toggleRemoteDesktopPrivacy(hostId)
                  }}
                >
                  {t('viewer.coverScreen')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <div className="k-rd-banners">
          {canListen && speaker.error && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t(`viewer.${speaker.error}`)}</span>
              </span>
              <button type="button" className="k-rd-btn" onClick={sound.dismissError}>
                {common('actions.dismiss')}
              </button>
            </div>
          )}
          <MuteNotice sound={sound} speaker={speaker} />
          {privacyControl?.warning && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t('viewer.privacyScreenFailed', { host: displayName })}</span>
              </span>
            </div>
          )}

          {otherController && (
            <div className="k-rd-banner" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={InformationCircleIcon} size={15} />
                <span>{t('viewer.takeOverBanner', { device: otherController.deviceName })}</span>
              </span>
              <button
                type="button"
                className="k-rd-btn"
                data-v="primary"
                disabled={switching}
                onClick={() => void handleTakeOver()}
              >
                {t('viewer.takeOverAction')}
              </button>
            </div>
          )}

          {phase === 'live' && agentOperator && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t('viewer.agentBanner', { agent: agentOperator.agentName })}</span>
              </span>
            </div>
          )}

          {phase === 'live' && (!webCodecsAvailable || codec === 'jpeg') && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t('viewer.jpegFallbackBanner')}</span>
              </span>
            </div>
          )}

          {phase === 'live' && notice?.code === 'uipi_blocked' && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t('viewer.uipiBanner')}</span>
              </span>
            </div>
          )}

          {locked === 'pictured' && (
            <div className="k-rd-banner" data-tone="warning" role="status">
              <span className="k-rd-banner__lead">
                <Icon icon={SquareLock02Icon} size={15} />
                <span>
                  {t(
                    session?.lockAfterSeq === undefined
                      ? 'viewer.locked.banner'
                      : 'viewer.locked.title',
                  )}
                </span>
              </span>
            </div>
          )}

          {permissionLost && (
            <div className="k-rd-banner" data-tone="danger" role="alert">
              <span className="k-rd-banner__lead">
                <Icon icon={Alert02Icon} size={15} />
                <span>{t('viewer.permissionLostBanner')}</span>
              </span>
              {reconnectButton}
              <button type="button" className="k-rd-btn" onClick={() => dismissPermission(notice)}>
                {common('actions.dismiss')}
              </button>
            </div>
          )}

          <ClipboardBanner
            capturing={capturing}
            canvas={canvasRef}
            hostId={hostId}
            host={displayName}
            confirmation={confirmation}
          />
        </div>

        <div
          ref={stageRef}
          className="k-rd-stage"
          onPointerDownCapture={siblings.activate}
          onDragOver={(event) => {
            const accepts = canDrop() && event.dataTransfer.types.includes('Files')
            setDraggingFiles(accepts)
            if (accepts) {
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = 'copy'
            }
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDraggingFiles(false)
          }}
          onDrop={(event) => {
            setDraggingFiles(false)
            if (canDrop() && event.dataTransfer.files.length) {
              event.preventDefault()
              event.stopPropagation()
              pasteIntoRemoteDesktop(hostId, '', Array.from(event.dataTransfer.files), true)
            }
          }}
          tabIndex={-1}
          data-captures-keys={(phase === 'live' && mode === 'control' && capturing) || undefined}
          onFocus={handleStageFocus}
        >
          {draggingFiles && sharing && canDrop() && (
            <div className="k-rd-banner k-rd-drop-hint" role="status">
              {t('viewer.clipboard.dropHint')}
            </div>
          )}
          <div
            className="k-rd-viewport"
            data-rd-screen={sessionKey}
            data-waiting={(waiting && !heldFrame) || undefined}
            style={viewportStyle}
          >
            {posterUrl && <img className="k-rd-poster" src={posterUrl} alt="" draggable={false} />}
            <canvas
              ref={canvasRef}
              className="k-rd-canvas"
              aria-label={t('viewer.canvasLabel', { host: displayName })}
              data-readonly={mode === 'view'}
              onPointerMoveCapture={
                wakesOnInput && !waking ? () => setWakeRequest(notice) : undefined
              }
              data-poster={posterUrl ? 'true' : undefined}
              {...handlers}
              onPointerDown={(event) => {
                if (wakesOnInput && !waking) setWakeRequest(notice)
                const point = normalizedCoords(event.currentTarget, event.clientX, event.clientY)
                placeInputSink(point.x, point.y)
                focusInputSink()
                onPointerDown?.(event)
              }}
              onContextMenu={(e) => e.preventDefault()}
            />
            <ReadOnlyTag
              key={sessionKey}
              canvas={canvasRef}
              watching={mode === 'view' && !siblings.automatic}
              visible={showReadOnlyTag}
              blocked={localOverlay}
              unavailable={!!otherController || notice?.code === 'permission_lost'}
              switching={switching}
              onControl={handleToggleReadOnly}
            />
            <textarea
              ref={imeRef}
              className="k-rd-ime-sink"
              aria-hidden
              tabIndex={-1}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              onCompositionStart={handleCompositionStart}
              onCompositionUpdate={handleCompositionUpdate}
              onCompositionEnd={handleCompositionEnd}
              onBlur={resetImeSink}
              onPaste={handlePaste}
              onChange={(e) => {
                if (!composingRef.current) {
                  e.target.value = ''
                  e.target.removeAttribute('data-composing')
                  return
                }
                syncCompositionBox(e.target.value.length > 0)
              }}
            />
            {showWatchedCursor && (
              <ViewerCursor
                cursor={cursor}
                platform={hostPlatform}
                width={viewportSize?.width}
                display={displays.find((display) => display.index === activeDisplayIndex)}
                frameWidth={effectiveResolution?.width}
              />
            )}
          </div>

          {consent && (
            <AlertDialog open onOpenChange={(open) => !open && consent.answer(false)}>
              <AlertDialogContent initialFocus={cancelRelay}>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t('viewer.relay.ask', { node: consent.nodeName })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>{t('viewer.relay.privacy')}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel ref={cancelRelay}>
                    {common('actions.cancel')}
                  </AlertDialogCancel>
                  <AlertDialogAction onClick={() => consent.answer(true)}>
                    {t('viewer.relay.allow')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {waiting && heldFrame && (
            <p className="k-rd-reconnecting" role="status">
              {displayWaiting ? connectingMessage : reconnectMessage}
            </p>
          )}
          {waiting && !heldFrame && (
            <div
              className="k-rd-overlay"
              data-soft={posterUrl ? '' : undefined}
              role="status"
              aria-live="polite"
            >
              {posterUrl ? (
                <div className="k-rd-wait">
                  <span className="k-rd-wait__knob">
                    <span className="k-rd-wait__spin" aria-hidden />
                  </span>
                  <span>{connectingMessage}</span>
                </div>
              ) : (
                <div className="k-rd-empty">
                  <span className="k-rd-empty__icon" aria-hidden>
                    <span className="k-rd-wait__spin k-rd-wait__spin--sm" />
                  </span>
                  <p>{connectingMessage}</p>
                </div>
              )}
            </div>
          )}

          {(noActiveDisplay || captureFailed) && (
            <div
              className="k-rd-overlay"
              data-locked={locked === 'dark' || undefined}
              data-soft={(captureFailed && !locked) || undefined}
              role="status"
            >
              <CaptureFailure notice={notice} reconnect={reconnectButton} />
            </div>
          )}

          {displayAsleep && (
            <div
              className="k-rd-overlay"
              data-locked={locked === 'dark' || undefined}
              data-passthrough={wakesOnInput || undefined}
              role="status"
            >
              <div className="k-rd-empty">
                <span className="k-rd-empty__icon" aria-hidden>
                  <Icon icon={ComputerIcon} size={18} />
                </span>
                <h2>{t('viewer.displayAsleep.title')}</h2>
                {wakesOnInput && (
                  <p>
                    {t(waking ? 'viewer.displayAsleep.waking' : 'viewer.displayAsleep.wakeHint')}
                  </p>
                )}
              </div>
            </div>
          )}

          {lockedDark && (
            <LockOverlay afterSeq={session?.lockAfterSeq} unlocking={session?.unlocking} />
          )}

          {screenSaver && (
            <div className="k-rd-overlay" role="status">
              <div className="k-rd-empty">
                <span className="k-rd-empty__icon" aria-hidden>
                  <Icon icon={ComputerIcon} size={18} />
                </span>
                <h2>{t('viewer.screenSaver.title')}</h2>
                <p>{t(screenSaver)}</p>
              </div>
            </div>
          )}

          {(phase === 'closed' || phase === 'error') && (
            <div className="k-rd-overlay" role="status">
              <div className="k-rd-empty">
                <span className="k-rd-empty__icon" aria-hidden>
                  <Icon icon={phase === 'error' ? Alert02Icon : ComputerIcon} size={18} />
                </span>
                {phase === 'error' && viewerError?.relayReason ? (
                  <RelayFailure error={viewerError} />
                ) : isRestrictedError ? (
                  <>
                    <h2>{t('viewer.p2p.restrictedTitle')}</h2>
                    <p>
                      {viewerError?.p2pReason
                        ? t(p2pReasonCopyKey(viewerError.p2pReason))
                        : t('viewer.p2p.restrictedSummary')}
                    </p>
                    <div className="k-rd-guidance">
                      <p className="k-rd-guidance__title">{t('viewer.p2p.guidanceTitle')}</p>
                      <ul>
                        <li>{t('viewer.p2p.guidanceLan')}</li>
                        <li>{t('viewer.p2p.guidanceIpv6')}</li>
                        <li>{t('viewer.p2p.guidanceOwnRelay')}</li>
                      </ul>
                    </div>
                  </>
                ) : phase === 'error' ? (
                  <>
                    <h2>{t('viewer.errorTitle')}</h2>
                    <p>{formatRemoteDesktopViewerError(viewerError, t)}</p>
                  </>
                ) : (
                  <>
                    <h2>{t('viewer.disconnected')}</h2>
                    <p>
                      {closedReason ? t(`viewer.closed.${closedReason}`) : t('viewer.disconnected')}
                    </p>
                  </>
                )}
                {reconnectButton}
              </div>
            </div>
          )}
        </div>
      </ProtectedPortalContext>
    </div>
  )
}

export default RemoteDesktopViewer
