// A platform 2 plugin's own page, drawn on the main sheet with the app's components and tokens.
// The header stays outside the plugin tree so the plugin can never cover its provenance badge,
// Back, Manage or window controls. Switching between wide and narrow keeps the same DOM tree so
// typed text, image order, focus and scroll position stay intact.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Alert02Icon,
  ArrowLeft01Icon,
  ArrowReloadHorizontalIcon,
  File01Icon,
  Settings02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import {
  isPageIcon,
  pageWidthClass,
  PLUGIN_PAGE_LIMITS,
  type PageParams,
  type PageWidthClass,
} from '@shared/plugin-pages'
import { newSessionInPlace } from '@renderer/app/actions'
import { backTo, canShow } from '@renderer/app/history'
import { Button } from '@renderer/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@renderer/components/ui/empty'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { FILL, Turning } from '@renderer/components/ui/turning'
import { openPluginPage } from '@renderer/features/marketplace/plugin-landing'
import { Glyph } from '@renderer/features/shell/glyph'
import { usePluginSurfaces } from '@renderer/stores/plugin-surfaces'
import {
  openMarketplace,
  openPluginPageView,
  openSession,
  useViewStore,
  type PluginPageReturn,
} from '@renderer/stores/view'
import { pageTitle } from './entries'
import { PluginOriginPill } from './origin-badge'
import { PageContext, type PageContextValue } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { PageActionButton, PageNodes } from './page-nodes'
import { usePluginPage } from './use-plugin-page'
import './plugin-pages.css'

export interface PluginPageProps {
  hostId: string | null
  pluginId: string
  pageId: string
  params: PageParams
  returnTo?: PluginPageReturn
  restore?: { scrollTop: number; focusId?: string }
}

function trimHistory(
  entry: PluginPageReturn | undefined,
  depth: number = PLUGIN_PAGE_LIMITS.history,
): PluginPageReturn | undefined {
  if (!entry || depth <= 0) return undefined
  if (entry.kind !== 'page') return entry
  return { ...entry, returnTo: trimHistory(entry.returnTo, depth - 1) }
}

export default function PluginPage({
  hostId,
  pluginId,
  pageId,
  params,
  returnTo,
  restore,
}: PluginPageProps) {
  const { t, i18n } = useTranslation(['plugin-pages', 'common'])
  const { pages: surfaces, loaded } = usePluginSurfaces(hostId)
  const settingsOpen = useViewStore((s) => s.settings.open)
  const shellId = useId()
  const shellRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const restoredRef = useRef(false)
  const [widthClass, setWidthClass] = useState<PageWidthClass>('wide')

  const surface = surfaces.find((item) => item.pluginId === pluginId) ?? null
  const pageDecl = surface?.pages.find((item) => item.id === pageId) ?? null
  const title = surface ? pageTitle(surface, pageId, i18n.language) : null
  const pageIcon =
    pageDecl?.icon && isPageIcon(pageDecl.icon) ? PAGE_ICONS[pageDecl.icon] : File01Icon

  // Observe the page sheet's own inline size so wide <-> narrow flips with hysteresis.
  useEffect(() => {
    const element = shellRef.current
    if (!element) return
    const update = (width: number) => {
      if (width <= 0) return
      setWidthClass((current) => pageWidthClass(width, current))
    }
    update(element.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box) update(box.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const leaveToReturn = useCallback(
    (target: PluginPageReturn | undefined, samePluginAllowed: boolean) => {
      if (!target) {
        newSessionInPlace()
        return
      }
      if (target.kind === 'session') {
        openSession(target.sessionId, target.projectPath)
        return
      }
      if (target.kind === 'marketplace') {
        openMarketplace({ item: target.item, tab: 'installed' })
        return
      }
      if (samePluginAllowed) {
        const previous = {
          kind: 'plugin-page' as const,
          hostId,
          pluginId,
          pageId: target.pageId,
          params: target.params,
          returnTo: target.returnTo,
          restore: { scrollTop: target.scrollTop, focusId: target.focusId },
        }
        if (canShow(previous)) backTo(previous, () => openPluginPageView(previous))
        else newSessionInPlace()
        return
      }
      // Walk past pages of the now-disabled plugin to reach the session or marketplace behind them.
      let cursor: PluginPageReturn | undefined = target.returnTo
      while (cursor && cursor.kind === 'page') cursor = cursor.returnTo
      if (cursor?.kind === 'session') openSession(cursor.sessionId, cursor.projectPath)
      else if (cursor?.kind === 'marketplace')
        openMarketplace({ item: cursor.item, tab: 'installed' })
      else newSessionInPlace()
    },
    [hostId, pluginId],
  )

  // When a plugin is disabled or removed while open, leave its page and return where it came from.
  useEffect(() => {
    if (loaded && (!surface || !pageDecl || !title)) {
      leaveToReturn(returnTo, false)
    }
  }, [loaded, surface, pageDecl, title, returnTo, leaveToReturn])

  const openSubpage = useCallback(
    (nextPage: string, nextParams: PageParams) => {
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const focusNode = activeEl?.closest<HTMLElement>('[data-kpp-focus]')
      const focusId = shellRef.current?.dataset.kppLastFocus || focusNode?.dataset.kppFocus
      const nextReturn: PluginPageReturn = {
        kind: 'page',
        pageId,
        params,
        label: title ?? pageId,
        scrollTop: scrollRef.current?.scrollTop ?? 0,
        focusId,
        returnTo: trimHistory(returnTo, PLUGIN_PAGE_LIMITS.history - 1),
      }
      openPluginPageView({
        hostId,
        pluginId,
        pageId: nextPage,
        params: nextParams,
        returnTo: nextReturn,
      })
    },
    [hostId, pluginId, pageId, params, title, returnTo],
  )

  const page = usePluginPage({ hostId, pluginId, pageId, params }, widthClass, {
    visible: !settingsOpen,
    onOpen: openSubpage,
  })

  // Restore scroll position and keyboard focus once the page returned to is drawn again.
  useEffect(() => {
    if (!restore || restoredRef.current || page.state.status !== 'ready') return
    restoredRef.current = true
    const scroller = scrollRef.current
    if (scroller) scroller.scrollTop = restore.scrollTop
    if (restore.focusId) {
      requestAnimationFrame(() => {
        const target = shellRef.current?.querySelector<HTMLElement>(
          `[data-kpp-focus="${CSS.escape(restore.focusId!)}"]`,
        )
        target?.focus({ preventScroll: true })
      })
    }
  }, [restore, page.state.status])

  const manage = useCallback(() => {
    openPluginPage(pluginId, { hostId, tab: 'installed' })
  }, [pluginId, hostId])

  const goBack = useCallback(() => {
    leaveToReturn(returnTo, true)
  }, [leaveToReturn, returnTo])

  const { setValue, discard, values, run, busy, mediaUrl, state, refreshing, reload } = page

  const fill = useCallback(
    (field: string, text: string) => {
      setValue(field, text)
      const root = document.getElementById(shellId)
      const element = root?.querySelector<HTMLElement>(`[data-kpp-field="${CSS.escape(field)}"]`)
      if (element) {
        element.focus()
        if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
          element.setSelectionRange(text.length, text.length)
        }
      }
    },
    [setValue, shellId],
  )

  const markFocus = useCallback(
    (id: string) => {
      const root = document.getElementById(shellId)
      if (root) root.dataset.kppLastFocus = id
    },
    [shellId],
  )

  const frozen = state.status === 'ready' && Boolean(state.problem)
  const context = useMemo<PageContextValue | null>(
    () =>
      surface
        ? {
            surface,
            values,
            setValue,
            discard,
            run,
            busy,
            frozen,
            widthClass,
            mediaUrl,
            fill,
            manage,
            back: returnTo ? goBack : undefined,
            markFocus,
          }
        : null,
    [
      surface,
      values,
      setValue,
      discard,
      run,
      busy,
      frozen,
      widthClass,
      mediaUrl,
      fill,
      manage,
      returnTo,
      goBack,
      markFocus,
    ],
  )

  const backTargetLabel = returnTo
    ? returnTo.kind === 'page'
      ? returnTo.label
      : returnTo.kind === 'session'
        ? returnTo.label || t('nav.session')
        : returnTo.label || t('nav.marketplace')
    : null

  const hasAside = state.status === 'ready' && Boolean(state.data.aside?.length)
  const headerActions = state.status === 'ready' ? (state.data.actions ?? []) : []
  const narrow = widthClass === 'narrow'

  return (
    <div
      id={shellId}
      ref={shellRef}
      className="kpp"
      data-width={widthClass}
      data-state={state.status}
    >
      {/* Host-owned header outside the plugin tree: provenance, Back and Manage cannot be covered. */}
      <header className="kpp-head app-region-drag" data-narrow={narrow || undefined}>
        <div className="kpp-head__row">
          <div className="kpp-head__lead app-region-no-drag">
            {returnTo && backTargetLabel && (
              <Button
                variant="quiet"
                size="icon-sm"
                className="kpp-head__back"
                aria-label={t('nav.backTo', { target: backTargetLabel })}
                title={t('nav.backTo', { target: backTargetLabel })}
                onClick={goBack}
              >
                <Glyph icon={ArrowLeft01Icon} size={16} />
              </Button>
            )}
            <span className="kpp-head__icon" aria-hidden>
              <Glyph icon={pageIcon} size={17} />
            </span>
            <h1 className="kpp-head__title">{title ?? pageId}</h1>
            {!narrow && surface && <PluginOriginPill surface={surface} />}
          </div>
          <div className="kpp-head__tools app-region-no-drag">
            {context && headerActions.length > 0 && (
              <PageContext.Provider value={context}>
                <span className="kpp-head__actions">
                  {headerActions.map((button) => (
                    <PageActionButton key={button.action} node={button} />
                  ))}
                </span>
              </PageContext.Provider>
            )}
            <Button
              variant="quiet"
              size="icon-sm"
              className="kpp-head__refresh"
              data-busy={refreshing || undefined}
              aria-label={t('header.refresh')}
              title={t('header.refresh')}
              disabled={refreshing || state.status === 'loading'}
              onClick={reload}
            >
              {refreshing ? (
                <svg width={15} height={15} viewBox="0 0 24 24" fill="none" aria-hidden>
                  <Turning spin="kpp-turn">
                    <HugeiconsIcon
                      icon={ArrowReloadHorizontalIcon}
                      strokeWidth={1.9}
                      color="currentColor"
                      style={FILL}
                    />
                  </Turning>
                </svg>
              ) : (
                <Glyph icon={ArrowReloadHorizontalIcon} size={15} />
              )}
            </Button>
            <Button variant="outline" size="sm" className="kpp-head__manage" onClick={manage}>
              <Glyph icon={Settings02Icon} size={14} data-icon="inline-start" />
              <span>{t('header.manage')}</span>
            </Button>
          </div>
        </div>
        {narrow && surface && (
          <div className="kpp-head__origin-row app-region-no-drag">
            <PluginOriginPill surface={surface} />
          </div>
        )}
      </header>

      <div ref={scrollRef} className="kpp-scroll">
        {state.status === 'loading' && (
          <div className="kpp-loading" aria-busy="true">
            <Skeleton className="kpp-skel-hero" />
            <div className="kpp-skel-grid">
              <Skeleton className="kpp-skel-tile" />
              <Skeleton className="kpp-skel-tile" />
              <Skeleton className="kpp-skel-tile" />
            </div>
          </div>
        )}

        {state.status === 'error' && (
          <Empty className="kpp-empty">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Glyph icon={Alert02Icon} size={20} />
              </EmptyMedia>
              <EmptyTitle>{t(`error.${state.error.code}`)}</EmptyTitle>
              {state.error.detail && <EmptyDescription>{state.error.detail}</EmptyDescription>}
            </EmptyHeader>
            <EmptyContent>
              <div className="kpp-error-actions">
                <Button size="sm" variant="outline" onClick={reload}>
                  {t('header.retry')}
                </Button>
                <Button size="sm" variant="ghost" onClick={manage}>
                  {t('header.manage')}
                </Button>
              </div>
            </EmptyContent>
          </Empty>
        )}

        {state.status === 'ready' && context && (
          <PageContext.Provider value={context}>
            {state.problem && (
              <div className="kpp-banner" role="alert">
                <Glyph icon={Alert02Icon} size={15} />
                <span className="kpp-banner__text">
                  <b>{t(`error.${state.problem.code}`)}</b>
                  {state.problem.detail && <span> — {state.problem.detail}</span>}
                </span>
                <Button size="xs" variant="outline" onClick={reload}>
                  {t('header.retry')}
                </Button>
              </div>
            )}
            <div className="kpp-layout" data-width={widthClass} data-split={hasAside || undefined}>
              <main className="kpp-main">
                <PageNodes nodes={state.data.body} />
              </main>
              {hasAside && (
                <aside className="kpp-aside" aria-label={t('aside.label')}>
                  <PageNodes nodes={state.data.aside!} />
                </aside>
              )}
            </div>
          </PageContext.Provider>
        )}
      </div>
    </div>
  )
}
