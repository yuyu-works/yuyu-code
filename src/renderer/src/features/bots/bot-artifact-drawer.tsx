// Resizable right-side Artifact Viewer drawer mounted inside BotWorkbench so clicking a
// deliverable card opens live preview + export right beside the Personal Agent conversation.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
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
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { Button } from '@renderer/components/ui/button'
import { ErrorBoundary, ErrorBoundaryFallback } from '@renderer/components/ui/error-boundary'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { resolveArtifactPreviewRoute } from '@renderer/features/artifacts/proxy'
import type { ViewerError } from '@renderer/features/artifacts/use-artifact'
import { Glyph } from '@renderer/features/shell/glyph'
import { createShellResizeDeferrer } from '@renderer/features/shell/shell-resize'
import { botHost, hintArtifactHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import { useBackLayersStore } from '@renderer/stores/back-layers'
import {
  MAX_BOT_BROWSER_WIDTH,
  MIN_BOT_BROWSER_CHAT_WIDTH,
  MIN_BOT_BROWSER_WIDTH,
  resolveBotBrowserLayout,
  stepBotArtifactDrawerWidth,
  type BotArtifactPreviewTarget,
} from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { useOverlayStore } from '@renderer/stores/overlays'
import { openArtifact } from '@renderer/stores/view'
import { BotDrawerHead } from './bot-drawer-head'
import './personal-agent.css'

const DEFAULT_BOT_ARTIFACT_WIDTH = 620

const ArtifactViewer = lazyPart(() => import('@renderer/features/artifacts/artifact-viewer'))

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
  const [offlineTargetKey, setOfflineTargetKey] = useState<string | null>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const liveDragWidthRef = useRef<number | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const botHome = useBotsStore((s) => s.homes[target.botId] ?? null) ?? botHost(target.botId)
  const botHomeHost = useOtherHost(botHome)
  const sourceHost = useOtherHost(target.hostId ?? null)
  const effectiveDirectHost =
    !target.hostId || (botHome !== null && target.hostId === botHome) ? botHomeHost : sourceHost
  const directHostKnown = Boolean(effectiveDirectHost)
  const directHostAway = Boolean(effectiveDirectHost && isAway(effectiveDirectHost.connection))
  const botHomeAway = Boolean(botHome !== null && botHomeHost && isAway(botHomeHost.connection))
  const route = useMemo(
    () =>
      resolveArtifactPreviewRoute({
        isWeb,
        botHome,
        targetHostId: target.hostId ?? null,
        sessionId: target.sessionId ?? null,
        directHostKnown,
        directHostAway,
      }),
    [botHome, target.hostId, target.sessionId, directHostKnown, directHostAway],
  )

  // Hint only when opening directly against a reachable paired host; never hint in proxy mode.
  if (route.mode === 'direct' && route.directHintHostId !== null) {
    hintArtifactHost(target.artifactId, route.directHintHostId)
  }

  const targetKey = `${target.artifactId}:${target.hostId ?? ''}:${target.sessionId ?? ''}:${retrySeq}`
  const viewerOffline = offlineTargetKey === targetKey
  const sourceOffline = route.knownOffline || botHomeAway || viewerOffline

  const handleViewerError = useCallback(
    (error: ViewerError | null) => {
      if (error === 'hostOffline') {
        setOfflineTargetKey(targetKey)
      } else {
        setOfflineTargetKey((prev) => (prev === targetKey ? null : prev))
      }
    },
    [targetKey],
  )

  const retryOffline = () => {
    setOfflineTargetKey(null)
    setRetrySeq((n) => n + 1)
  }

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
  const maxRoom =
    sheetWidth > 0
      ? Math.min(
          MAX_BOT_BROWSER_WIDTH,
          Math.max(MIN_BOT_BROWSER_WIDTH, Math.floor(sheetWidth - MIN_BOT_BROWSER_CHAT_WIDTH)),
        )
      : MAX_BOT_BROWSER_WIDTH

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
    const dragMaxRoom =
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
          dragMaxRoom,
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

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (maximized || overlay) return
    const available = containerRef.current?.clientWidth || sheetWidth
    const next = stepBotArtifactDrawerWidth(layout.width, available, event.key, event.shiftKey)
    if (next === undefined) return
    event.preventDefault()
    setPreferredWidth(next)
  }

  const drawerStyle = maximized
    ? undefined
    : ({ '--kbp-browser-w': `${layout.width}px` } as CSSProperties)
  const heading = target.title?.trim() || t('personalAgent.deliverables.drawerTitle')
  const viewerProjectPath =
    route.mode === 'direct' && target.projectPath
      ? onHost(route.directHintHostId, target.projectPath)
      : null
  const offlineHostName = botHomeAway
    ? botHomeHost?.name
    : (effectiveDirectHost?.name ?? sourceHost?.name)
  const offlineDescription = offlineHostName
    ? t('personalAgent.deliverables.drawerOfflineDesc', { host: offlineHostName })
    : t('personalAgent.deliverables.offlineGeneric')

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
        <BotDrawerHead left={maximized ? 0 : sheetWidth - layout.width}>
          <div className="kbp-browser__title">
            <Glyph icon={File01Icon} size={14} className="shrink-0 text-(--icon-default)" />
            <span className="truncate" title={heading}>
              {heading}
            </span>
          </div>

          <div className="kbp-browser__tools">
            {!sourceOffline && route.mode === 'direct' && (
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
        </BotDrawerHead>

        <div className="kpa-art-drawer__body">
          {sourceOffline ? (
            <div className="kpa-art-drawer__offline" role="status">
              <Glyph icon={WifiDisconnected01Icon} size={24} className="text-(--warning)" />
              <b>{t('personalAgent.deliverables.drawerOfflineTitle')}</b>
              <p>{offlineDescription}</p>
              <Button type="button" variant="outline" size="dialog" onClick={retryOffline}>
                <Glyph icon={RefreshIcon} size={14} />
                {t('personalAgent.deliverables.drawerRetry')}
              </Button>
            </div>
          ) : (
            <ErrorBoundary
              label="bot-artifact-drawer"
              resetKey={targetKey}
              fallback={({ error, reset }) =>
                portErrorCode(error) === 'host_offline' ? (
                  <div className="kpa-art-drawer__offline" role="status">
                    <Glyph icon={WifiDisconnected01Icon} size={24} className="text-(--warning)" />
                    <b>{t('personalAgent.deliverables.drawerOfflineTitle')}</b>
                    <p>{offlineDescription}</p>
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
              <PartBoundary
                fallback={
                  <div className="flex flex-col gap-3 p-4">
                    <Skeleton className="h-5 w-44" />
                    <Skeleton className="h-48 w-full" />
                    <Skeleton className="h-24 w-3/4" />
                  </div>
                }
              >
                <ArtifactViewer
                  key={targetKey}
                  where="panel"
                  id={target.artifactId}
                  panel={`bot-artifact:${panel}`}
                  projectPath={viewerProjectPath}
                  maximized={maximized}
                  proxy={route.proxy}
                  onErrorChange={handleViewerError}
                />
              </PartBoundary>
            </ErrorBoundary>
          )}
        </div>
        {!overlay && !maximized && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('personalAgent.deliverables.drawerTitle')}
            aria-valuenow={layout.width}
            aria-valuemin={MIN_BOT_BROWSER_WIDTH}
            aria-valuemax={maxRoom}
            tabIndex={0}
            className="kbp-divider-handle app-region-no-drag"
            data-separator={resizing ? 'active' : undefined}
            onPointerDown={handleResizePointerDown}
            onKeyDown={handleResizeKeyDown}
            onDoubleClick={() => setPreferredWidth(DEFAULT_BOT_ARTIFACT_WIDTH)}
          />
        )}
      </section>
    </>
  )
}
