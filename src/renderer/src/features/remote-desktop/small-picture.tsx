import {
  useSyncExternalStore,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { fitRemoteDesktopViewport } from '@shared/remote-desktop'
import { displayController } from '@renderer/stores/remote-desktop-control'
import { useTranslation } from 'react-i18next'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@renderer/components/affect/app-shell'
import type { Platform } from '@shared/platform'
import {
  attachRemoteDesktopViewer,
  type RemoteDesktopCanvasSink,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'
import type { ViewerSound } from './viewer-sound'
import { ViewerCursor } from './watched-cursor'
import './small-screen.css'

export function SmallPicture({
  child,
  sound,
  opus,
  initial,
  platform,
  source,
  close,
  restore,
  onSink,
}: {
  child: Window
  sound: ViewerSound
  opus: boolean
  initial: RemoteDesktopSessionSnapshot
  platform?: Platform
  source: HTMLCanvasElement
  close: () => void
  restore: () => void
  onSink?: (sink: RemoteDesktopCanvasSink) => void
}) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const { hostId, key } = initial
  const session = useRemoteDesktopSessionsStore((s) => s.byKey[key])
  const canvas = useRef<HTMLCanvasElement>(null)
  const [paneActive, setPaneActive] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null)
  const moved = useRef(false)
  const current = session ?? initial
  const { phase, mode, locked, notice, activeController, displays, activeDisplayIndex } = current
  const speaker = useSyncExternalStore(sound.subscribe, sound.snapshot, sound.snapshot)
  const listen =
    opus && phase === 'live' && !speaker.pending && current.capabilities.includes('audio.listen')
  useEffect(() => sound.available(listen), [sound, listen])
  useEffect(() => sound.control(phase === 'live' && mode === 'control'), [sound, phase, mode])
  const display = displays.find((d) => d.index === activeDisplayIndex)
  const size = () => ({ width: child.innerWidth, height: child.innerHeight })
  const [stage, setStage] = useState(size)
  const viewport = fitRemoteDesktopViewport(stage, current.resolution) ?? stage
  const status = () => {
    if (current.relayConsent) return t('viewer.smallWindow.restore')
    if (phase === 'error' || phase === 'closed') return t('viewer.disconnected')
    if (phase !== 'live') return t('viewer.reconnecting')
    if (locked) return t('viewer.locked.title')
    if (notice?.code === 'capture_failed') return t('viewer.waitingFrame')
    if (notice?.code === 'screen_saver_protected') return t('viewer.smallWindow.password')
    if (notice?.code === 'permission_lost') return t('viewer.permissionLostBanner')
    if (notice?.code === 'uipi_blocked') return t('viewer.uipiBanner')
    if (notice?.code === 'display_asleep') return t('viewer.displayAsleep.title')
    if (notice?.code === 'no_active_display') return t('viewer.noActiveDisplay.title')
    if (notice?.code === 'display_waiting') return t('yuyu:remoteDesktop.displayWaiting')
    if (notice?.code === 'screen_saver_active' || notice?.code === 'screen_saver_view_only')
      return t('viewer.screenSaver.title')
    if (!current.hasFirstFrame) return t('viewer.waitingFrame')
    if (mode === 'view' && !displayController(current))
      return activeController ? t('viewer.smallWindow.taken') : t('viewer.readOnly')
    if (paneActive) return t('viewer.readOnly')
    return null
  }
  const message = status()
  const label = message ?? (current.watchOnly ? t('viewer.readOnly') : null)
  const hidden =
    phase !== 'live' ||
    !!locked ||
    !current.hasFirstFrame ||
    !!current.relayConsent ||
    (!!notice &&
      [
        'permission_lost',
        'capture_failed',
        'display_asleep',
        'no_active_display',
        'display_waiting',
        'screen_saver_active',
        'screen_saver_protected',
        'screen_saver_view_only',
      ].includes(notice.code))
  useLayoutEffect(() => {
    const picture = canvas.current!
    function resizeCanvas(width: number, height: number) {
      if (picture.width !== width) picture.width = width
      if (picture.height !== height) picture.height = height
    }
    function drawFrame(
      frame: VideoFrame | ImageBitmap | HTMLCanvasElement,
      width: number,
      height: number,
    ) {
      resizeCanvas(width, height)
      const context = picture.getContext('2d', { alpha: false, desynchronized: true })
      if (!context || context.isContextLost?.()) return false
      context.drawImage(frame, 0, 0, width, height)
      return true
    }
    drawFrame(source, source.width, source.height)
    let last = -Infinity
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: VideoFrame | undefined
    const clear = () => {
      clearTimeout(timer)
      pending?.close()
      pending = undefined
      timer = undefined
      last = -Infinity
    }
    const sink: RemoteDesktopCanvasSink = {
      canvas: picture,
      audio: sound,
      small: { setPaneActive },
      interactive: false,
      resizeCanvas,
      cover() {
        clear()
        picture.getContext('2d')?.clearRect?.(0, 0, picture.width, picture.height)
        sink.small?.mirror?.cover?.()
      },
      drawFrame(frame, width, height) {
        const mirror = sink.small?.mirror
        if (mirror && mirror.drawFrame(frame, width, height) !== false)
          sink.small?.mirrorPainted?.()
        const now = performance.now()
        const wait = 100 - (now - last)
        if (wait <= 0 || picture.width !== width || picture.height !== height) {
          clear()
          last = now
          return drawFrame(frame, width, height)
        }
        // The decoder closes the frame on return. Keep just the last frame of a burst.
        if (typeof VideoFrame !== 'undefined') {
          pending?.close()
          pending =
            frame instanceof VideoFrame ? frame.clone() : new VideoFrame(frame, { timestamp: 0 })
          timer ??= setTimeout(() => {
            timer = undefined
            if (!pending) return
            drawFrame(pending, width, height)
            last = performance.now()
            pending.close()
            pending = undefined
          }, wait)
        }
        return true
      },
    }
    onSink?.(sink)
    attachRemoteDesktopViewer(hostId, initial.hostName, sink)
    return clear
  }, [hostId, initial, source, sound, onSink])
  useEffect(() => {
    const resize = () => setStage({ width: child.innerWidth, height: child.innerHeight })
    child.addEventListener('resize', resize)
    return () => child.removeEventListener('resize', resize)
  }, [child])
  useEffect(() => {
    if (!session) queueMicrotask(close)
  }, [session, close])

  function down(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as Element).closest('button')) return
    moved.current = false
    drag.current = {
      id: event.pointerId,
      x: event.screenX,
      y: event.screenY,
      left: child.screenX,
      top: child.screenY,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  return (
    <main
      className="k-rd-page k-rd-small"
      onPointerDown={down}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start || start.id !== event.pointerId) return
        const dx = event.screenX - start.x
        const dy = event.screenY - start.y
        if (!moved.current && Math.hypot(dx, dy) < 4) return
        moved.current = true
        child.moveTo(start.left + dx, start.top + dy)
      }}
      onPointerUp={() => {
        drag.current = null
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onClick={() => {
        if (!moved.current) restore()
        moved.current = false
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="k-rd-small-picture" style={viewport} hidden={hidden}>
        <canvas ref={canvas} aria-label={initial.hostName} />
        {phase === 'live' &&
          mode === 'view' &&
          !current.cursorIncluded &&
          current.cursor.visible && (
            <ViewerCursor
              cursor={current.cursor}
              platform={platform}
              width={viewport.width}
              display={display}
              frameWidth={current.resolution?.width}
            />
          )}
      </div>
      <header>
        <span>{initial.hostName}</span>
        <button
          type="button"
          aria-label={t('entry.close')}
          onClick={(event) => {
            event.stopPropagation()
            close()
          }}
        >
          <Icon icon={Cancel01Icon} size={15} stroke={2} />
        </button>
      </header>
      {label && (
        <div role="status" title={label}>
          {label}
        </div>
      )}
      {!hidden && <footer>{t('viewer.smallWindow.enlarge')}</footer>}
    </main>
  )
}
