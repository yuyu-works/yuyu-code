// The artwork viewer: switches between items in the gallery or batch with arrows, keyboard or
// touch swipe, zooms cleanly with a compact indicator, and moves its info panel to an expandable
// bottom bar on narrow widths. Escape resets zoom or returns to the originating place.

import { useEffect, useRef, useState } from 'react'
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
import { useActionState, usePage } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { MediaThumb } from './page-media'

function ViewerAction({ button, itemId }: { button: PageButton; itemId: string }) {
  const action = useActionState(button.action, button.disabled, itemId)
  const variant =
    button.variant === 'primary'
      ? 'default'
      : button.variant === 'danger'
        ? 'destructive-outline'
        : button.variant === 'quiet'
          ? 'quiet'
          : 'outline'
  return (
    <Button size="sm" variant={variant} disabled={action.disabled} onClick={action.press}>
      {action.running ? (
        <Spinner className="size-3.5" />
      ) : (
        button.icon && <Glyph icon={PAGE_ICONS[button.icon]} size={14} data-icon="inline-start" />
      )}
      {button.label}
    </Button>
  )
}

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
  const swipeStart = useRef<number | null>(null)

  const setIndex = (next: number) => setView({ start, index: next, zoomed: false })
  const toggleZoom = () => setView({ start, index, zoomed: !zoomed })
  const resetZoom = () => setView({ start, index, zoomed: false })

  const count = node.items.length
  const current = node.items[Math.min(index, Math.max(0, count - 1))]
  const hasPrev = index > 0
  const hasNext = index < count - 1
  const narrow = page.widthClass === 'narrow'
  const showInfo = node.info !== false && !zoomed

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
          setView({ start, index: Math.max(0, index - 1), zoomed: false })
        } else if (node.navigate && current) {
          page.run(node.navigate, { item: current.id })
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        if (index < count - 1) {
          setView({ start, index: Math.min(count - 1, index + 1), zoomed: false })
        } else if (node.navigate && current) {
          page.run(node.navigate, { item: current.id })
        }
      } else if (event.key === 'Escape') {
        if (zoomed) {
          event.preventDefault()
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
        className="kpp-viewer__stage"
        onTouchStart={(event) => {
          swipeStart.current = event.touches[0]?.clientX ?? null
        }}
        onTouchEnd={(event) => {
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
          className="kpp-viewer__canvas"
          onClick={toggleZoom}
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
          <MediaThumb media={current} fit="contain" className="kpp-viewer__media" />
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
          <div className="kpp-viewer__minimap" aria-hidden>
            <MediaThumb media={current} fit="cover" className="kpp-viewer__minimap-thumb" />
            <span className="kpp-viewer__minimap-box" />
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
