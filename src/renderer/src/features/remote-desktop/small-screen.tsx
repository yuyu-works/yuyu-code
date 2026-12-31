import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { fitRemoteDesktopViewport } from '@shared/remote-desktop'
import { displayController } from '@renderer/stores/remote-desktop-control'
import { smallScreens, useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import { useTranslation } from 'react-i18next'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { Icon } from '@renderer/components/affect/app-shell'
import type { Platform } from '@shared/platform'
import {
  attachRemoteDesktopViewer,
  detachRemoteDesktopViewer,
  disconnectRemoteDesktopSession,
  releaseRemoteDesktopInputs,
  switchDisplayControl,
  pasteIntoRemoteDesktop,
  offerRemoteDesktopClipboard,
  type RemoteDesktopCanvasSink,
  sendRemoteDesktopKeyEvent,
  setRemoteDesktopCanvasInteractive,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'
import { useRemotePointer } from './remote-pointer'
import { ViewerCursor } from './watched-cursor'
import './small-screen.css'

export interface SmallScreenOrigin {
  restore: (show: () => boolean) => void
  close: () => void
}

function SmallPicture({
  child,
  initial,
  platform,
  source,
  close,
  restore,
}: {
  child: Window
  initial: RemoteDesktopSessionSnapshot
  platform?: Platform
  source: HTMLCanvasElement
  close: () => void
  restore: () => void
}) {
  const { t } = useTranslation('remoteDesktop')
  const { hostId, key } = initial
  const session = useRemoteDesktopSessionsStore((s) => s.byKey[key])
  const canvas = useRef<HTMLCanvasElement>(null)
  const [control, setControl] = useState(false)
  const [paneActive, setPaneActive] = useState(false)
  const [focused, setFocused] = useState(true)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const current = session ?? initial
  const { phase, mode, locked, notice, activeController, displays, activeDisplayIndex } = current
  const display = displays.find((d) => d.index === activeDisplayIndex)
  const name = display?.name?.trim() || t('viewer.displayIndex', { index: activeDisplayIndex + 1 })
  const size = () => ({ width: child.innerWidth, height: child.innerHeight })
  const [stage, setStage] = useState(size)
  const viewport = fitRemoteDesktopViewport(stage, current.resolution) ?? stage
  const status = () => {
    if (current.relayConsent) return t('viewer.smallWindow.restore')
    if (phase === 'error' || phase === 'closed') return t('viewer.disconnected')
    if (phase !== 'live') return t('viewer.reconnecting')
    if (locked) return t('viewer.locked.title')
    if (notice?.code === 'screen_saver_protected') return t('viewer.smallWindow.password')
    if (notice?.code === 'permission_lost') return t('viewer.permissionLostBanner')
    if (notice?.code === 'uipi_blocked') return t('viewer.uipiBanner')
    if (notice?.code === 'display_asleep') return t('viewer.displayAsleep.title')
    if (notice?.code === 'no_active_display') return t('viewer.noActiveDisplay.title')
    if (notice?.code === 'display_waiting') return t('yuyu:remoteDesktop.displayWaiting')
    if (notice?.code === 'screen_saver_active' || notice?.code === 'screen_saver_view_only')
      return t('viewer.screenSaver.title')
    if (mode === 'view' && !displayController(current))
      return activeController ? t('viewer.smallWindow.taken') : t('viewer.readOnly')
    if (paneActive) return t('viewer.readOnly')
    if (!current.hasFirstFrame) return t('viewer.waitingFrame')
    return null
  }
  const message = status()
  const label = message ?? (current.watchOnly ? t('viewer.readOnly') : null)
  const active = control && focused && !message && mode === 'control'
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
    const sink: RemoteDesktopCanvasSink = {
      canvas: picture,
      small: { setPaneActive },
      interactive: false,
      resizeCanvas,
      drawFrame(frame, width, height) {
        const drawn = drawFrame(frame, width, height)
        sink.small?.mirror?.drawFrame(frame, width, height)
        return drawn
      },
    }
    attachRemoteDesktopViewer(hostId, initial.hostName, sink)
  }, [hostId, initial, source])
  useEffect(() => {
    const resize = () => setStage({ width: child.innerWidth, height: child.innerHeight })
    child.addEventListener('resize', resize)
    const blur = () => {
      setRemoteDesktopCanvasInteractive(hostId, canvas.current, false)
      setFocused(false)
    }
    const focus = () => setFocused(true)
    child.addEventListener('blur', blur)
    child.addEventListener('focus', focus)
    return () => {
      child.removeEventListener('resize', resize)
      child.removeEventListener('blur', blur)
      child.removeEventListener('focus', focus)
    }
  }, [child, hostId])
  useEffect(() => {
    if (!session) queueMicrotask(close)
  }, [session, close])
  useLayoutEffect(() => {
    if (message || mode === 'view') setControl(false)
    setRemoteDesktopCanvasInteractive(hostId, canvas.current, active)
    if (active) canvas.current?.focus()
    return () => {
      if (active) releaseRemoteDesktopInputs(hostId)
    }
  }, [active, message, hostId, mode])
  useEffect(() => {
    if (active && current.sharesClipboard && child.document.hasFocus())
      offerRemoteDesktopClipboard(hostId)
  }, [active, child, current.sharesClipboard, hostId])
  const pointer = useRemotePointer(hostId, active, canvas, platform)

  function down(event: PointerEvent<HTMLCanvasElement>) {
    if (control) {
      setFocused(true)
      event.currentTarget.focus()
      pointer.onPointerDown?.(event)
    } else if (event.button === 0) {
      drag.current = { x: event.screenX - child.screenX, y: event.screenY - child.screenY }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
  }

  return (
    <main className="k-rd-page k-rd-small" data-active={control || undefined}>
      <div className="k-rd-small-picture" style={viewport} hidden={locked === 'dark'}>
        <canvas
          onBlur={active ? pointer.blur : undefined}
          ref={canvas}
          tabIndex={control ? 0 : -1}
          aria-label={initial.hostName}
          {...pointer.handlers}
          onPointerDown={down}
          onPointerMove={(e) => {
            if (drag.current) child.moveTo(e.screenX - drag.current.x, e.screenY - drag.current.y)
            else pointer.handlers.onPointerMove?.(e)
          }}
          onPointerUp={(e) => {
            drag.current = null
            pointer.handlers.onPointerUp?.(e)
          }}
          onLostPointerCapture={(e) => {
            drag.current = null
            pointer.handlers.onLostPointerCapture?.(e)
          }}
          onDoubleClick={control ? pointer.handlers.onDoubleClick : restore}
          onPaste={(event) => {
            if (!active) return
            const text = event.clipboardData.getData('text/plain')
            if (!text) return
            event.preventDefault()
            pasteIntoRemoteDesktop(hostId, text)
          }}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (
              active &&
              e.key !== 'Tab' &&
              sendRemoteDesktopKeyEvent(hostId, 'down', e.nativeEvent)
            )
              e.preventDefault()
          }}
          onKeyUp={(e) => {
            if (active && e.key !== 'Tab' && sendRemoteDesktopKeyEvent(hostId, 'up', e.nativeEvent))
              e.preventDefault()
          }}
        />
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
        <span>
          {initial.hostName}
          {displays.length > 1 ? '　' + name : ''}
        </span>
        <button type="button" aria-label={t('entry.close')} onClick={close}>
          <Icon icon={Cancel01Icon} size={16} />
        </button>
      </header>
      {label && (
        <div role="status" title={label}>
          {label}
        </div>
      )}
      <footer>
        {!message && (
          <button
            type="button"
            onClick={() => {
              if (!control && mode === 'view') switchDisplayControl(hostId, true)
              setControl(!control)
            }}
          >
            {t(control ? 'viewer.smallWindow.watch' : 'viewer.smallWindow.control')}
          </button>
        )}
        <button type="button" onClick={restore}>
          {t('viewer.smallWindow.restore')}
        </button>
      </footer>
    </main>
  )
}

/** Render into a separate native window without creating another viewer or video stream. */
export async function shrinkScreen(
  initial: RemoteDesktopSessionSnapshot,
  source: HTMLCanvasElement,
  platform: Platform | undefined,
  origin: SmallScreenOrigin,
) {
  const { hostId, key } = initial
  const { width, height } = initial.resolution ?? source
  const name = await window.kettu.smallScreen?.(width / height)
  const current = useRemoteDesktopSessionsStore.getState().byKey[key]
  if (
    !name ||
    !source.isConnected ||
    current?.phase !== 'live' ||
    current.viewerId !== initial.viewerId ||
    (hostId && useScreenWindowsStore.getState().opening[hostId]) ||
    smallScreens.getState()[key]
  )
    return
  const child = window.open('about:blank', name)
  if (!child) return
  const doc = child.document
  doc.title = current.hostName
  for (const el of document.head.querySelectorAll('link[rel="stylesheet"],style'))
    doc.head.append(el.cloneNode(true))
  const theme = () => {
    for (const attr of document.documentElement.attributes)
      doc.documentElement.setAttribute(attr.name, attr.value)
  }
  theme()
  const observer = new MutationObserver(theme)
  observer.observe(document.documentElement, { attributes: true })
  const root = createRoot(doc.body)
  let done = false
  function finish(restore: boolean) {
    if (done) return false
    done = true
    observer.disconnect()
    child!.removeEventListener('pagehide', close)
    if (!restore) {
      disconnectRemoteDesktopSession(hostId)
      detachRemoteDesktopViewer(hostId)
      origin.close()
    }
    smallScreens.setState((s) => {
      const next = { ...s }
      delete next[key]
      return next
    }, true)
    root.unmount()
    if (!child!.closed) child!.close()
    if (restore) window.focus()
    return true
  }
  const restore = () => origin.restore(() => finish(true))
  const close = () => finish(false)
  child.addEventListener('pagehide', close)
  flushSync(() =>
    root.render(
      <SmallPicture
        child={child}
        initial={current}
        source={source}
        platform={platform}
        restore={restore}
        close={close}
      />,
    ),
  )
  smallScreens.setState({ [key]: { restore, focus: () => child.focus() } })
}
