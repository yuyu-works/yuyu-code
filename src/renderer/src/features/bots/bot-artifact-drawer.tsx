// Resizable right-side Artifact Viewer drawer mounted inside BotWorkbench so clicking a
// deliverable card opens live preview + export right beside the Personal Agent conversation.

import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import {
  ArrowExpand01Icon,
  ArrowShrink01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  File01Icon,
  RefreshIcon,
  WifiDisconnected01Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { portErrorCode } from '@shared/port-rpc'
import { onAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { ErrorBoundary, ErrorBoundaryFallback } from '@renderer/components/ui/error-boundary'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph } from '@renderer/features/shell/glyph'
import { createShellResizeDeferrer } from '@renderer/features/shell/shell-resize'
import { onHost } from '@renderer/lib/host-paths'
import { cn } from '@renderer/lib/utils'
import { useBackLayersStore } from '@renderer/stores/back-layers'
import {
  MAX_BOT_BROWSER_WIDTH,
  MIN_BOT_BROWSER_CHAT_WIDTH,
  MIN_BOT_BROWSER_WIDTH,
  resolveBotBrowserLayout,
  type BotArtifactPreviewTarget,
} from '@renderer/stores/bot-panel'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { useOverlayStore } from '@renderer/stores/overlays'
import { openArtifact } from '@renderer/stores/view'
import './personal-agent.css'

const DEFAULT_BOT_ARTIFACT_WIDTH = 620

const ArtifactViewer = lazy(() => import('@renderer/features/artifacts/artifact-viewer'))

export function BotArtifactDrawer({
  target,
  panel,
  containerRef,
  onClose,
}: {
  target: BotArtifactPreviewTarget
  panel: string
  containerRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  const { t } = useTranslation('yuyu')
  const [preferredWidth, setPreferredWidth] = useState(DEFAULT_BOT_ARTIFACT_WIDTH)
  const [sheetWidth, setSheetWidth] = useState(0)
  const [maximized, setMaximized] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [retrySeq, setRetrySeq] = useState(0)
  const drawerRef = useRef<HTMLElement>(null)
  const liveDragWidthRef = useRef<number | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const sourceHost = useOtherHost(target.hostId ?? null)
  const sourceOffline = Boolean(target.hostId && sourceHost && isAway(sourceHost.connection))

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const sync = (width: number) => {
      const next = Math.round(width)
      if (next > 0) setSheetWidth((prev) => (prev === next ? prev : next))
    }
    sync(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const resizeDefer = createShellResizeDeferrer(el, () => sync(el.clientWidth))
    const observer = new ResizeObserver(([entry]) => {
      if (resizeDefer.defer()) return
      if (entry) sync(entry.contentRect.width)
    })
    observer.observe(el)
    return () => {
      resizeDefer.dispose()
      observer.disconnect()
    }
  }, [containerRef])

  const layout = resolveBotBrowserLayout(sheetWidth, preferredWidth)
  const overlay = layout.overlay && !maximized

  useEffect(() => () => dragCleanupRef.current?.(), [])
  useEffect(() => {
    if (maximized || overlay) dragCleanupRef.current?.()
  }, [maximized, overlay])
  useLayoutEffect(() => {
    const live = liveDragWidthRef.current
    if (live === null || !drawerRef.current) return
    drawerRef.current.style.setProperty('--kbp-browser-w', `${live}px`)
  })

  useEffect(
    () =>
      onAppEvent((event) => {
        if (event.kind !== 'close-side-tab') return
        onClose()
      }),
    [onClose],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (Object.keys(useOverlayStore.getState().dismissible).length > 0) return
      if (Object.keys(useBackLayersStore.getState().layers).length > 0) return
      if (!maximized && !overlay) return
      event.preventDefault()
      if (maximized) setMaximized(false)
      else onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [maximized, onClose, overlay])

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || maximized || overlay) return
    dragCleanupRef.current?.()
    const drawerEl = drawerRef.current
    const container = containerRef.current
    const handle = event.currentTarget
    if (!drawerEl) return

    const containerRect = container?.getBoundingClientRect()
    const scale =
      container && container.offsetWidth > 0 && containerRect && containerRect.width > 0
        ? containerRect.width / container.offsetWidth
        : 1
    const available = container?.clientWidth || sheetWidth
    const maxRoom =
      available > 0
        ? Math.min(
            MAX_BOT_BROWSER_WIDTH,
            Math.max(MIN_BOT_BROWSER_WIDTH, available - MIN_BOT_BROWSER_CHAT_WIDTH),
          )
        : MAX_BOT_BROWSER_WIDTH

    event.preventDefault()
    const pointerId = event.pointerId
    handle.setPointerCapture?.(pointerId)

    const startX = event.clientX
    const startWidth = layout.width
    container?.setAttribute('data-resizing', '')
    setResizing(true)

    let lastAppliedWidth = startWidth
    let moved = false
    let finished = false

    const finish = (commit: boolean): void => {
      if (finished) return
      finished = true
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onCancel)
      handle.removeEventListener('lostpointercapture', onUp)
      dragCleanupRef.current = null
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture?.(pointerId)
      liveDragWidthRef.current = null
      if (commit && moved) {
        drawerEl.style.setProperty('--kbp-browser-w', `${lastAppliedWidth}px`)
        setPreferredWidth(lastAppliedWidth)
      } else if (!commit && moved) {
        drawerEl.style.setProperty('--kbp-browser-w', `${startWidth}px`)
      }
      container?.removeAttribute('data-resizing')
      setResizing(false)
    }

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      if (moveEvent.buttons === 0) {
        finish(true)
        return
      }
      const next = Math.round(
        Math.min(
          maxRoom,
          Math.max(MIN_BOT_BROWSER_WIDTH, startWidth - (moveEvent.clientX - startX) / scale),
        ),
      )
      if (next === lastAppliedWidth) return
      moved = true
      lastAppliedWidth = next
      liveDragWidthRef.current = next
      drawerEl.style.setProperty('--kbp-browser-w', `${next}px`)
    }

    const onUp = () => finish(true)
    const onCancel = () => finish(false)

    dragCleanupRef.current = () => finish(false)
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onCancel)
    handle.addEventListener('lostpointercapture', onUp)
  }

  const drawerStyle = maximized
    ? undefined
    : ({ '--kbp-browser-w': `${layout.width}px` } as CSSProperties)
  const heading = target.title?.trim() || t('personalAgent.deliverables.drawerTitle')
  const viewerProjectPath = target.projectPath
    ? onHost(target.hostId ?? null, target.projectPath)
    : null

  return (
    <>
      {overlay && <div className="kbp-browser-backdrop" aria-hidden="true" onClick={onClose} />}
      <section
        ref={drawerRef}
        aria-label={heading}
        data-bot-artifact-drawer=""
        data-maximized={maximized ? '' : undefined}
        className={cn(
          'kbp-browser',
          overlay && 'kbp-browser--overlay',
          maximized && 'kbp-browser--maximized',
          resizing && 'kbp-browser--resizing',
        )}
        style={drawerStyle}
      >
        {!overlay && !maximized && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('personalAgent.deliverables.drawerTitle')}
            tabIndex={0}
            className="kbp-divider-handle"
            data-separator={resizing ? 'active' : undefined}
            onPointerDown={handleResizePointerDown}
            onDoubleClick={() => setPreferredWidth(DEFAULT_BOT_ARTIFACT_WIDTH)}
          />
        )}
        <header className="kbp-browser__head app-region-no-drag">
          <div className="kbp-browser__title">
            <Glyph icon={File01Icon} size={14} className="shrink-0 text-(--icon-default)" />
            <span className="truncate" title={heading}>
              {heading}
            </span>
          </div>

          <div className="kbp-browser__tools">
            {!sourceOffline && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('personalAgent.deliverables.openFull')}
                      onClick={() => openArtifact(target.artifactId)}
                    />
                  }
                >
                  <Glyph icon={ArrowUpRight01Icon} size={15} />
                </TooltipTrigger>
                <TooltipContent>{t('personalAgent.deliverables.openFull')}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={
                      maximized
                        ? t('personalAgent.deliverables.restoreViewer')
                        : t('personalAgent.deliverables.maximizeViewer')
                    }
                    aria-pressed={maximized}
                    className={maximized ? 'bg-selected text-foreground' : undefined}
                    onClick={() => setMaximized((prev) => !prev)}
                  />
                }
              >
                <Glyph icon={maximized ? ArrowShrink01Icon : ArrowExpand01Icon} size={15} />
              </TooltipTrigger>
              <TooltipContent>
                {maximized
                  ? t('personalAgent.deliverables.restoreViewer')
                  : t('personalAgent.deliverables.maximizeViewer')}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('personalAgent.deliverables.closeViewer')}
                    onClick={onClose}
                  />
                }
              >
                <Glyph icon={Cancel01Icon} size={15} />
              </TooltipTrigger>
              <TooltipContent>{t('personalAgent.deliverables.closeViewer')}</TooltipContent>
            </Tooltip>
          </div>
        </header>

        <div className="kpa-art-drawer__body">
          {sourceOffline ? (
            <div className="kpa-art-drawer__offline" role="status">
              <Glyph icon={WifiDisconnected01Icon} size={24} className="text-(--warning)" />
              <b>{t('personalAgent.deliverables.drawerOfflineTitle')}</b>
              <p>
                {t('personalAgent.deliverables.drawerOfflineDesc', {
                  host: sourceHost?.name ?? '',
                })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="dialog"
                onClick={() => setRetrySeq((n) => n + 1)}
              >
                <Glyph icon={RefreshIcon} size={14} />
                {t('personalAgent.deliverables.drawerRetry')}
              </Button>
            </div>
          ) : (
            <ErrorBoundary
              label="bot-artifact-drawer"
              resetKey={`${target.artifactId}:${retrySeq}`}
              fallback={({ error, reset }) =>
                portErrorCode(error) === 'host_offline' ? (
                  <div className="kpa-art-drawer__offline" role="status">
                    <Glyph icon={WifiDisconnected01Icon} size={24} className="text-(--warning)" />
                    <b>{t('personalAgent.deliverables.drawerOfflineTitle')}</b>
                    <p>
                      {t('personalAgent.deliverables.drawerOfflineDesc', {
                        host: sourceHost?.name ?? '',
                      })}
                    </p>
                    <Button type="button" variant="outline" size="dialog" onClick={reset}>
                      <Glyph icon={RefreshIcon} size={14} />
                      {t('personalAgent.deliverables.drawerRetry')}
                    </Button>
                  </div>
                ) : (
                  <ErrorBoundaryFallback error={error} onRetry={reset} />
                )
              }
            >
              <Suspense
                fallback={
                  <div className="flex flex-col gap-3 p-4">
                    <Skeleton className="h-5 w-44" />
                    <Skeleton className="h-48 w-full" />
                    <Skeleton className="h-24 w-3/4" />
                  </div>
                }
              >
                <ArtifactViewer
                  key={`${target.artifactId}:${retrySeq}`}
                  where="panel"
                  id={target.artifactId}
                  panel={`bot-artifact:${panel}`}
                  projectPath={viewerProjectPath}
                  maximized={maximized}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      </section>
    </>
  )
}
