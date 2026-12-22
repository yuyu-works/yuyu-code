// The artwork viewer: switches between items in the gallery or batch with arrows, keyboard or
// touch swipe, zooms using real dimensions so every edge scrolls into view with a scroll-synced
// minimap and pointer-drag panning, and moves its info panel to an expandable bottom bar on narrow
// widths. Escape resets zoom or returns to the originating place.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  InformationCircleIcon,
  ZoomInAreaIcon,
  ZoomOutAreaIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageButton, PageMediaViewer } from '@shared/plugin-pages'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Glyph } from '@renderer/features/shell/glyph'
import { longAgo } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/use-now'
import {
  centeredScroll,
  crossedDragThreshold,
  minimapBoxSize,
  minimapViewport,
  zoomedMediaSize,
  type MinimapRect,
  type Size,
} from './media-viewer-model'
import { useActionState, usePage } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { MediaThumb } from './page-media'

function ViewerAction({ button, itemId }: { button: PageButton; itemId: string }) {
  const { t } = useTranslation('plugin-pages')
  const action = useActionState(button.action, button.disabled, itemId)
  const variant =
    button.variant === 'primary'
      ? 'default'
      : button.variant === 'danger'
        ? 'destructive-outline'
        : button.variant === 'quiet'
          ? 'quiet'
          : 'outline'
  const note = button.hint ?? (button.cost === 'maybe' ? t('summary.maybeCost') : undefined)
  const btn = (
    <Button size="sm" variant={variant} disabled={action.disabled} onClick={action.press}>
      {action.running ? (
        <Spinner className="size-3.5" />
      ) : (
        button.icon && <Glyph icon={PAGE_ICONS[button.icon]} size={14} data-icon="inline-start" />
      )}
      {button.label}
    </Button>
  )
  if (!note) return btn
  return (
    <span className="kpp-btn-wrap">
      {btn}
      <span className="kpp-btn-hint" data-cost={button.cost === 'maybe' || undefined}>
        {note}
      </span>
    </span>
  )
}

interface PanDrag {
  pointerId: number
  startX: number
  startY: number
  startLeft: number
  startTop: number
  moved: boolean
}

const FULL_MINIMAP: MinimapRect = { left: 0, top: 0, width: 100, height: 100 }

export function MediaViewer({ node }: { node: PageMediaViewer }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const now = useNow()
  const start = Math.max(
    0,
    node.items.findIndex((item) => item.id === node.itemRef || item.ref === node.itemRef),
  )
  const [view, setView] = useState<{ start: number; index: number; zoomed: boolean }>({
    start,
    index: start,
    zoomed: false,
  })
  const index = view.start === start ? view.index : start
  const zoomed = view.start === start ? view.zoomed : false
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [canvasSize, setCanvasSize] = useState<Size>({ width: 0, height: 0 })
  const [viewport, setViewport] = useState<MinimapRect>(FULL_MINIMAP)
  const [panning, setPanning] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const swipeStart = useRef<number | null>(null)
  const dragRef = useRef<PanDrag | null>(null)
  const suppressClickRef = useRef(false)
  const needsCenterRef = useRef(false)

  const count = node.items.length
  const current = node.items[Math.min(index, Math.max(0, count - 1))]
  const hasPrev = index > 0
  const hasNext = index < count - 1
  const narrow = page.widthClass === 'narrow'
  const showInfo = node.info !== false && !zoomed

  const setIndex = (next: number) => {
    needsCenterRef.current = false
    setView({ start, index: next, zoomed: false })
  }
  const toggleZoom = () => {
    const nextZoomed = !zoomed
    needsCenterRef.current = nextZoomed
    setView({ start, index, zoomed: nextZoomed })
  }
  const resetZoom = () => {
    needsCenterRef.current = false
    setView({ start, index, zoomed: false })
  }

  const zoomedSize = useMemo(
    () =>
      zoomed && current
        ? zoomedMediaSize(canvasSize.width, canvasSize.height, current.width, current.height)
        : null,
    [zoomed, current, canvasSize.width, canvasSize.height],
  )

  const syncViewport = useCallback(
    (media: Size | null) => {
      const el = canvasRef.current
      if (!el || !media || media.width <= 0 || media.height <= 0) return
      const next = minimapViewport({
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        mediaWidth: media.width,
        mediaHeight: media.height,
      })
      setViewport((prev) =>
        Math.abs(prev.left - next.left) < 0.05 &&
        Math.abs(prev.top - next.top) < 0.05 &&
        Math.abs(prev.width - next.width) < 0.05 &&
        Math.abs(prev.height - next.height) < 0.05
          ? prev
          : next,
      )
    },
    [],
  )

  // Measure the overflow-hidden stage box so scrollbars inside the canvas never cause resize loops.
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const width = el.clientWidth
      const height = el.clientHeight
      if (width <= 0 || height <= 0) return
      setCanvasSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [zoomed, narrow])

  // Center the initial scroll offset on zoom-in and keep the minimap synced on resize.
  useLayoutEffect(() => {
    const stage = stageRef.current
    const el = canvasRef.current
    if (!zoomed || !stage || !el || !zoomedSize || zoomedSize.width <= 0 || zoomedSize.height <= 0)
      return
    // Wait for the state update queued by the stage measurement effect when zooming resizes the stage.
    if (stage.clientWidth !== canvasSize.width || stage.clientHeight !== canvasSize.height) return
    if (needsCenterRef.current) {
      needsCenterRef.current = false
      const target = centeredScroll(
        zoomedSize.width,
        zoomedSize.height,
        el.clientWidth,
        el.clientHeight,
      )
      el.scrollLeft = target.left
      el.scrollTop = target.top
    }
    syncViewport(zoomedSize)
  }, [zoomed, zoomedSize, canvasSize.width, canvasSize.height, syncViewport])

  const step = (delta: -1 | 1) => {
    const next = index + delta
    if (next >= 0 && next < count) {
      setIndex(next)
    } else if (node.navigate && current) {
      page.run(node.navigate, { item: current.id })
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      )
        return
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        if (index > 0) {
          needsCenterRef.current = false
          setView({ start, index: Math.max(0, index - 1), zoomed: false })
        } else if (node.navigate && current) {
          page.run(node.navigate, { item: current.id })
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (index < count - 1) {
          needsCenterRef.current = false
          setView({ start, index: Math.min(count - 1, index + 1), zoomed: false })
        } else if (node.navigate && current) {
          page.run(node.navigate, { item: current.id })
        }
      } else if (event.key === 'Escape') {
        if (zoomed) {
          event.preventDefault()
          needsCenterRef.current = false
          setView({ start, index, zoomed: false })
        } else if (page.back) {
          event.preventDefault()
          page.back()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [start, index, count, zoomed, page, node.navigate, current])

  if (!current) return null

  const minimapSize = minimapBoxSize(current.width, current.height)
  const zoomedStyle =
    zoomed && zoomedSize && zoomedSize.width > 0 && zoomedSize.height > 0
      ? { width: `${zoomedSize.width}px`, height: `${zoomedSize.height}px` }
      : undefined

  const infoContent = (
    <div className="kpp-viewer__info-body">
      {current.prompt && (
        <div className="kpp-viewer__block">
          <span className="kpp-viewer__label">{t('viewer.prompt')}</span>
          <p className="kpp-viewer__prompt">{current.prompt}</p>
        </div>
      )}
      <dl className="kpp-viewer__dl">
        {current.meta && (
          <>
            <dt>{t('viewer.params')}</dt>
            <dd>{current.meta}</dd>
          </>
        )}
        {current.service && (
          <>
            <dt>{t('viewer.service')}</dt>
            <dd>{current.service}</dd>
          </>
        )}
        {current.time !== undefined && (
          <>
            <dt>{t('viewer.time')}</dt>
            <dd>{longAgo(current.time, now)}</dd>
          </>
        )}
        {current.source && (
          <>
            <dt>{t('viewer.source')}</dt>
            <dd>{current.source}</dd>
          </>
        )}
        {current.fields?.map((field, i) => (
          <div key={i} className="kpp-viewer__pair">
            <dt>{field.label}</dt>
            <dd data-mono={field.mono || undefined}>{field.value}</dd>
          </div>
        ))}
      </dl>
      {node.actions && node.actions.length > 0 && (
        <div className="kpp-viewer__actions">
          {node.actions.map((button) => (
            <ViewerAction key={button.action} button={button} itemId={current.id} />
          ))}
        </div>
      )}
    </div>
  )

  return (
    <div className="kpp-viewer" data-narrow={narrow || undefined} data-zoomed={zoomed || undefined}>
      <div
        ref={stageRef}
        className="kpp-viewer__stage"
        onTouchStart={(event) => {
          if (zoomed) return
          swipeStart.current = event.touches[0]?.clientX ?? null
        }}
        onTouchEnd={(event) => {
          if (zoomed) {
            swipeStart.current = null
            return
          }
          const from = swipeStart.current
          swipeStart.current = null
          const to = event.changedTouches[0]?.clientX
          if (from === null || to === undefined) return
          const delta = to - from
          if (delta > 48) step(-1)
          else if (delta < -48) step(1)
        }}
      >
        {(hasPrev || node.navigate) && (
          <Button
            variant="outline"
            size="icon-sm"
            className="kpp-viewer__nav kpp-viewer__nav--prev"
            aria-label={t('viewer.prev')}
            disabled={!hasPrev && !node.navigate}
            onClick={() => step(-1)}
          >
            <Glyph icon={ArrowLeft01Icon} size={16} />
          </Button>
        )}
        <div
          ref={canvasRef}
          className="kpp-viewer__canvas"
          data-panning={panning || undefined}
          onScroll={() => syncViewport(zoomedSize)}
          onPointerDown={(event) => {
            if (!zoomed || event.button !== 0 || event.pointerType === 'touch') return
            const el = canvasRef.current
            if (!el) return
            dragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              startLeft: el.scrollLeft,
              startTop: el.scrollTop,
              moved: false,
            }
            suppressClickRef.current = false
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current
            const el = canvasRef.current
            if (!drag || !el || drag.pointerId !== event.pointerId) return
            const dx = event.clientX - drag.startX
            const dy = event.clientY - drag.startY
            if (!drag.moved) {
              if (!crossedDragThreshold(dx, dy)) return
              drag.moved = true
              setPanning(true)
              try {
                el.setPointerCapture?.(event.pointerId)
              } catch {
                // Synthetic pointer events may not have an active pointer id to capture.
              }
            }
            el.scrollLeft = drag.startLeft - dx
            el.scrollTop = drag.startTop - dy
            syncViewport(zoomedSize)
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current
            if (!drag || drag.pointerId !== event.pointerId) return
            dragRef.current = null
            if (drag.moved) {
              suppressClickRef.current = true
              setPanning(false)
              try {
                canvasRef.current?.releasePointerCapture?.(event.pointerId)
              } catch {
                // Ignore if capture was never acquired or already released.
              }
            }
          }}
          onPointerCancel={(event) => {
            const drag = dragRef.current
            if (!drag || drag.pointerId !== event.pointerId) return
            dragRef.current = null
            if (drag.moved) {
              setPanning(false)
              try {
                canvasRef.current?.releasePointerCapture?.(event.pointerId)
              } catch {
                // Ignore if capture was never acquired or already released.
              }
            }
          }}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false
              return
            }
            toggleZoom()
          }}
          role="button"
          tabIndex={0}
          aria-label={zoomed ? t('viewer.zoomOut') : t('viewer.zoomIn')}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggleZoom()
            }
          }}
        >
          <MediaThumb
            media={current}
            fit="contain"
            className="kpp-viewer__media"
            style={zoomedStyle}
          />
        </div>
        {(hasNext || node.navigate) && (
          <Button
            variant="outline"
            size="icon-sm"
            className="kpp-viewer__nav kpp-viewer__nav--next"
            aria-label={t('viewer.next')}
            disabled={!hasNext && !node.navigate}
            onClick={() => step(1)}
          >
            <Glyph icon={ArrowRight01Icon} size={16} />
          </Button>
        )}
        <div className="kpp-viewer__bar">
          {count > 1 && (
            <span className="kpp-viewer__count">
              {index + 1} / {count}
            </span>
          )}
          <Button variant="outline" size="xs" onClick={zoomed ? resetZoom : toggleZoom}>
            <Glyph
              icon={zoomed ? ZoomOutAreaIcon : ZoomInAreaIcon}
              size={13}
              data-icon="inline-start"
            />
            {zoomed ? t('viewer.fit') : t('viewer.zoom')}
          </Button>
        </div>
        {zoomed && (
          <div
            className="kpp-viewer__minimap"
            style={{ width: `${minimapSize.width}px`, height: `${minimapSize.height}px` }}
            aria-hidden
          >
            <MediaThumb media={current} fit="contain" className="kpp-viewer__minimap-thumb" />
            <span
              className="kpp-viewer__minimap-box"
              style={{
                left: `${viewport.left}%`,
                top: `${viewport.top}%`,
                width: `${viewport.width}%`,
                height: `${viewport.height}%`,
              }}
            />
          </div>
        )}
      </div>
      {showInfo && !narrow && (
        <aside className="kpp-viewer__side" aria-label={t('viewer.info')}>
          {infoContent}
        </aside>
      )}
      {showInfo && narrow && (
        <div className="kpp-viewer__drawer" data-open={drawerOpen || undefined}>
          <button
            type="button"
            className="kpp-viewer__drawer-toggle"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((open) => !open)}
          >
            <Glyph icon={InformationCircleIcon} size={15} />
            <span>{t('viewer.info')}</span>
            <Glyph icon={drawerOpen ? ArrowDown01Icon : ArrowUp01Icon} size={14} />
          </button>
          {drawerOpen && infoContent}
        </div>
      )}
    </div>
  )
}
