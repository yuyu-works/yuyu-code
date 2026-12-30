import { Badge } from '@renderer/components/ui/badge'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  LinkSquare02Icon,
  RotateLeft01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import {
  evalGenUiExpr,
  interpolateGenUiText,
  type GenUiButtonNode,
  type GenUiState,
  type GenUiValue,
} from '@shared/genui'
import { GENUI_STATE_SAVE_DEBOUNCE_MS, type GenUiStateSession } from '@shared/genui-state-saver'
import type { GenUiEntry as Entry } from '@shared/thread'
import { toast } from '@renderer/components/ui/toast'
import { copyText } from '@renderer/lib/copy-text'
import { observeOverviewAnswer, useOverviewAnswerObserver } from '../entries/answer-observer'
import { errorMessage, host, sessionHost } from '@renderer/lib/host'
import { cn } from '@renderer/lib/utils'
import { useConnectionStore } from '@renderer/stores/connection'
import { useFindRevealNonce } from '@renderer/stores/find'
import { genUiStateCoordinator } from '@renderer/stores/genui-drafts'
import { isHostOnline, useOtherHost } from '@renderer/stores/hosts'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { rememberCard, useReplyCardsStore } from '@renderer/stores/reply-cards'
import { resolveSessionSidePanel } from '@renderer/features/shell/session-side-panel'
import { openArtifact, openArtifactTab } from '@renderer/stores/view'
import { useEntry, useEntryAnimation } from '../use-thread'
import { revealWaiting } from '../entries/helpers'
import { GenUiHtmlFrame } from './genui-html-frame'
import {
  GenUiButtonView,
  GenUiNodeList,
  type GenUiDraftControls,
  type GenUiRenderContext,
} from './genui-nodes'

const SAVE_DEBOUNCE_MS = GENUI_STATE_SAVE_DEBOUNCE_MS

export interface GenUiCardCallbacks {
  onSaveState?: (state: GenUiState) => Promise<boolean | void> | boolean | void
  onSubmit?: (params: {
    action: string
    label?: string
    summary?: string
    state: GenUiState
    payload?: GenUiState
  }) => Promise<boolean | void> | boolean | void
  onDismiss?: () => Promise<boolean | void> | boolean | void
  onPromote?: (state: GenUiState) => Promise<{ artifactId: string; version: number }> | void
  onOpenArtifact?: (artifactId: string) => void
}

/**
 * Connected thread entry for an inline GenUI card (Tier-1 declarative spec or Tier-2 sandboxed HTML).
 */
export const GenUiEntry = memo(function GenUiEntry({
  sessionId,
  entryId,
}: {
  sessionId: string
  entryId: string
}) {
  const entry = useEntry(sessionId, entryId, 'genui')
  const animation = useEntryAnimation(sessionId, entryId)
  const revealNonce = useFindRevealNonce(sessionId, entryId)
  const overviewAnswer = useOverviewAnswerObserver()
  const kept = useKeptPage(sessionId)
  const summaryHostId = useSessionsStore((state) => {
    const summary = state.byId[sessionId]
    return summary ? hostOfSession(summary) : null
  })
  const hostId = sessionHost(sessionId) ?? summaryHostId
  const localOnline = useConnectionStore(
    (state) => state.agentHost === 'connected' || state.agentHost === 'resuming',
  )
  const otherHost = useOtherHost(hostId)
  const online = !kept && (hostId === null ? localOnline : isHostOnline(otherHost?.connection))

  const callbacks = useMemo<GenUiCardCallbacks>(
    () => ({
      onSaveState: (state) => {
        // A kept page has not yet synced with its host; report unsaved so the draft stays owed.
        if (pageIsKept(sessionId)) return false
        return host('genui.saveState', { sessionId, entryId, state })
      },
      onSubmit: ({ action, label, summary, state, payload }) => {
        if (pageIsKept(sessionId)) return false
        return observeOverviewAnswer(overviewAnswer, () =>
          host('genui.submit', {
            sessionId,
            entryId,
            action,
            ...(label ? { label } : {}),
            ...(summary ? { summary } : {}),
            state,
            ...(payload ? { payload } : {}),
          }),
        )
      },
      onDismiss: () => {
        if (pageIsKept(sessionId)) return false
        return observeOverviewAnswer(
          overviewAnswer,
          () => host('genui.dismiss', { sessionId, entryId }),
          { hint: 'denied' },
        )
      },
      onPromote: (state) => {
        if (pageIsKept(sessionId)) return
        return host('genui.promote', { sessionId, entryId, state }).then((result) => {
          const panel = resolveSessionSidePanel(sessionId)
          if (panel) openArtifactTab(panel, result.artifactId)
          else openArtifact(result.artifactId)
          return result
        })
      },
      onOpenArtifact: (artifactId) => {
        const panel = resolveSessionSidePanel(sessionId)
        if (panel) openArtifactTab(panel, artifactId)
        else openArtifact(artifactId)
      },
    }),
    [sessionId, entryId, overviewAnswer],
  )

  if (!entry) return null
  const stateKey = `${sessionId}:${entryId}`
  return (
    <GenUiCardView
      key={stateKey}
      stateKey={stateKey}
      entry={entry}
      online={online}
      callbacks={callbacks}
      className={animation}
      forceOpenNonce={revealNonce}
    />
  )
})

/**
 * Pure presentation and interaction shell for a GenUI card (Style A: neutral clean surface,
 * 0.5px hairline border, no left accent stripe, quiet 7px fox-orange breathing dot while waiting).
 */
export const GenUiCardView = memo(function GenUiCardView({
  entry,
  stateKey,
  online = true,
  callbacks,
  className,
  forceOpenNonce = 0,
}: {
  entry: Entry
  stateKey?: string
  online?: boolean
  callbacks?: GenUiCardCallbacks
  className?: string
  forceOpenNonce?: number
}) {
  const { t } = useTranslation('session')
  const fieldIdPrefix = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  const cardKey = stateKey ?? entry.id
  const heightMemoryKey = `genui:${cardKey}`
  const rememberedHeight = useReplyCardsStore.getState().byKey[heightMemoryKey]?.height
  const handleHtmlHeightChange = useCallback(
    (height: number) => rememberCard(heightMemoryKey, { height }),
    [heightMemoryKey],
  )
  const [sessionState, setSessionState] = useState<{
    key: string
    saver: GenUiStateSession
  }>(() => ({
    key: cardKey,
    saver: genUiStateCoordinator.open({
      key: cardKey,
      initialState: entry.state,
      status: entry.status,
      delayMs: SAVE_DEBOUNCE_MS,
      online,
      save: callbacks?.onSaveState,
    }),
  }))
  const [draftState, setDraftState] = useState<GenUiState>(() => sessionState.saver.currentDraft())
  if (sessionState.key !== cardKey) {
    const nextSaver = genUiStateCoordinator.open({
      key: cardKey,
      initialState: entry.state,
      status: entry.status,
      delayMs: SAVE_DEBOUNCE_MS,
      online,
      save: callbacks?.onSaveState,
    })
    setSessionState({ key: cardKey, saver: nextSaver })
    setDraftState(nextSaver.currentDraft())
  }
  const saver = sessionState.saver
  const [busy, setBusy] = useState(false)
  const [promoting, setPromoting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(forceOpenNonce > 0)
  const [seenForce, setSeenForce] = useState(forceOpenNonce)
  const draftControlsRef = useRef(new Set<GenUiDraftControls>())
  const registerDraft = useCallback((controls: GenUiDraftControls) => {
    draftControlsRef.current.add(controls)
    return () => {
      draftControlsRef.current.delete(controls)
    }
  }, [])
  const flushDrafts = useCallback(() => {
    for (const controls of draftControlsRef.current) controls.commit()
  }, [])
  const resetDrafts = useCallback(() => {
    for (const controls of draftControlsRef.current) controls.reset()
  }, [])
  if (forceOpenNonce !== seenForce) {
    setSeenForce(forceOpenNonce)
    if (forceOpenNonce > 0) setExpanded(true)
  }

  useEffect(() => {
    saver.setSave(callbacks?.onSaveState)
  }, [callbacks?.onSaveState, saver])

  useEffect(() => {
    saver.setOnline(online)
  }, [online, saver])

  // Sync local state when the agent updates the card in place via `render_ui(id, patchState)`
  // while absorbing stale echoes of earlier local saves without clobbering newer edits.
  const remoteJson = JSON.stringify(entry.state)
  useEffect(() => {
    const reconciled = saver.syncRemote(entry.state, entry.status)
    if (reconciled !== null) {
      setDraftState(reconciled)
    }
  }, [entry.state, entry.status, remoteJson, saver])

  useEffect(() => {
    if (entry.status === 'waiting') revealWaiting(cardRef.current)
  }, [entry.status])

  useEffect(() => {
    saver.attach()
    const unsubscribe = saver.subscribe((next) => {
      setDraftState(next)
    })
    const latest = saver.currentDraft()
    setDraftState((prev) => (JSON.stringify(prev) === JSON.stringify(latest) ? prev : latest))
    const onPageHide = () => {
      void saver.flushIfScheduled()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void saver.flushIfScheduled()
      }
    }
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      saver.dispose()
    }
  }, [saver])

  const handleFieldChange = useCallback(
    (key: string, value: GenUiValue) => {
      setError(null)
      const next = saver.editField(key, value)
      if (next !== null) setDraftState(next)
    },
    [saver],
  )

  const handleHtmlStateChange = useCallback(
    (nextState: GenUiState) => {
      setError(null)
      const next = saver.replaceState(nextState)
      if (next !== null) setDraftState(next)
    },
    [saver],
  )

  const handleReset = useCallback(() => {
    resetDrafts()
    const base = entry.initialState ?? entry.state
    const next = saver.replaceState(base)
    if (next !== null) setDraftState(next)
    setError(null)
  }, [entry.initialState, entry.state, resetDrafts, saver])

  const handleDismiss = useCallback(async () => {
    if (busy || !callbacks?.onDismiss) return
    saver.beginTerminalAction()
    setBusy(true)
    setError(null)
    let succeeded = false
    try {
      const result = await callbacks.onDismiss()
      succeeded = result !== false
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      saver.endTerminalAction(succeeded)
      setBusy(false)
    }
  }, [busy, callbacks, saver])

  const handleSubmitPayload = useCallback(
    async (params: {
      action: string
      label?: string
      summary?: string
      state: GenUiState
      payload?: GenUiState
    }) => {
      if (busy || !callbacks?.onSubmit) return
      saver.beginTerminalAction()
      setBusy(true)
      setError(null)
      let succeeded = false
      try {
        const result = await callbacks.onSubmit(params)
        succeeded = result !== false
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        saver.endTerminalAction(succeeded)
        setBusy(false)
      }
    },
    [busy, callbacks, saver],
  )

  const handlePromote = useCallback(async () => {
    if (entry.artifactId) {
      callbacks?.onOpenArtifact?.(entry.artifactId)
      return
    }
    if (promoting || !online || !callbacks?.onPromote) return
    setPromoting(true)
    setError(null)
    flushDrafts()
    try {
      await saver.commitState(async (latestState) => {
        await callbacks.onPromote!(latestState)
      })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPromoting(false)
    }
  }, [callbacks, entry.artifactId, flushDrafts, online, promoting, saver])

  const handleButton = useCallback(
    async (button: GenUiButtonNode) => {
      const behavior = button.behavior ?? 'submit'
      if (behavior === 'reset') {
        handleReset()
        return
      }
      flushDrafts()
      const latestState = saver.currentDraft()
      if (behavior === 'copy') {
        const text =
          button.copyExpr !== undefined
            ? String(evalGenUiExpr(button.copyExpr, latestState) ?? '')
            : button.copyText !== undefined
              ? interpolateGenUiText(button.copyText, latestState)
              : JSON.stringify(latestState, null, 2)
        toast(t((await copyText(text)) ? 'genui.copied' : 'genui.copyFailed'))
        return
      }
      const summarySource = button.summaryTemplate ?? entry.spec?.footer?.summaryTemplate
      const summary = summarySource
        ? interpolateGenUiText(summarySource, latestState).trim()
        : undefined
      await handleSubmitPayload({
        action: button.actionId,
        label: interpolateGenUiText(button.label, latestState),
        ...(summary ? { summary } : {}),
        state: latestState,
      })
    },
    [entry.spec?.footer?.summaryTemplate, flushDrafts, handleReset, handleSubmitPayload, saver, t],
  )

  const readOnly = entry.status === 'submitted' || entry.status === 'dismissed'
  const isHtml = entry.mode === 'html' && typeof entry.html === 'string' && entry.html.trim() !== ''
  const bodyNodes = entry.spec?.body ?? []

  const ctx = useMemo<GenUiRenderContext>(
    () => ({
      state: draftState,
      readOnly,
      busy,
      idPrefix: fieldIdPrefix,
      onChange: handleFieldChange,
      onButton: (button) => {
        void handleButton(button)
      },
      registerDraft,
    }),
    [busy, draftState, fieldIdPrefix, handleButton, handleFieldChange, readOnly, registerDraft],
  )

  const showPromote =
    (isHtml || Boolean(entry.artifactId)) &&
    Boolean(callbacks?.onPromote || callbacks?.onOpenArtifact)

  // Compact recessed summary bar for settled (submitted / dismissed) cards.
  if (entry.status === 'submitted' || entry.status === 'dismissed') {
    const isSubmitted = entry.status === 'submitted'
    const summaryText = isSubmitted
      ? (entry.submission?.summary ??
        entry.submission?.label ??
        entry.submission?.action ??
        t('genui.submitted'))
      : t('genui.dismissed')
    return (
      <div
        ref={cardRef}
        className={cn('ks-genui-settled', className)}
        data-entry-id={entry.id}
        data-genui-status={entry.status}
      >
        <button
          type="button"
          className="ks-genui-settled__bar"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <HugeiconsIcon
            icon={isSubmitted ? CheckmarkCircle02Icon : CancelCircleIcon}
            size={15}
            strokeWidth={1.9}
            aria-hidden
            className={isSubmitted ? 'ks-genui-settled__icon--ok' : 'ks-genui-settled__icon--muted'}
          />
          <span className="ks-genui-settled__title" data-search-body="">
            {entry.title}
          </span>
          <span aria-hidden className="ks-genui-settled__sep">
            ·
          </span>
          <span className="ks-genui-settled__summary" data-search-body="">
            {summaryText}
          </span>
          <span className="ks-genui-settled__toggle">
            <span>{expanded ? t('genui.collapse') : t('genui.expand')}</span>
            <HugeiconsIcon
              icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
              size={12}
              strokeWidth={1.9}
              aria-hidden
            />
          </span>
        </button>
        {expanded && (
          <div className="ks-genui-settled__detail">
            {isHtml ? (
              <GenUiHtmlFrame
                title={entry.title}
                html={entry.html!}
                initialHeight={rememberedHeight ?? entry.height}
                onHeightChange={handleHtmlHeightChange}
                state={draftState}
                readOnly
                onStateChange={() => {}}
                onSubmit={() => {}}
                onDismiss={() => {}}
              />
            ) : (
              <div className="ks-genui-stack" data-search-body="">
                <GenUiNodeList nodes={bodyNodes} ctx={ctx} />
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  const footerActions = entry.spec?.footer?.actions ?? []
  const footerSummary = entry.spec?.footer?.summaryTemplate
    ? interpolateGenUiText(entry.spec.footer.summaryTemplate, draftState)
    : null
  const isWaiting = entry.status === 'waiting'
  const showFooter = footerActions.length > 0 || Boolean(footerSummary) || isWaiting

  // Detect whether draft state diverges from initialState so Reset button only appears when useful.
  const canReset =
    entry.initialState !== undefined &&
    JSON.stringify(draftState) !== JSON.stringify(entry.initialState)

  return (
    <section
      ref={cardRef}
      className={cn('ks-genui', className)}
      data-entry-id={entry.id}
      data-genui-mode={entry.mode}
      data-genui-status={entry.status}
      aria-label={entry.title}
    >
      <header className="ks-genui__header">
        <div className="ks-genui__title-group" data-search-body="">
          <div className="ks-genui__title-row">
            <h3 className="ks-genui__title">{entry.title}</h3>
          </div>
          {entry.spec?.subtitle && (
            <p className="ks-genui__subtitle">
              {interpolateGenUiText(entry.spec.subtitle, draftState)}
            </p>
          )}
        </div>
        <div className="ks-genui__header-right">
          {isWaiting && <Badge variant="attention">{t('genui.waiting')}</Badge>}
          {showPromote && (
            <button
              type="button"
              className="ks-genui__promote-btn"
              disabled={promoting || busy}
              onClick={() => void handlePromote()}
            >
              <HugeiconsIcon icon={LinkSquare02Icon} size={12} strokeWidth={1.9} aria-hidden />
              <span>
                {entry.artifactId
                  ? t('genui.openArtifact')
                  : promoting
                    ? t('genui.promotingArtifact')
                    : t('genui.promoteArtifact')}
              </span>
            </button>
          )}
          {canReset && (
            <div className="ks-genui__tools">
              <button
                type="button"
                className="ks-genui__icon-btn"
                title={t('genui.reset')}
                aria-label={t('genui.reset')}
                disabled={busy}
                onClick={handleReset}
              >
                <HugeiconsIcon icon={RotateLeft01Icon} size={14} strokeWidth={1.9} aria-hidden />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="ks-genui__body" data-search-body="">
        {isHtml ? (
          <GenUiHtmlFrame
            title={entry.title}
            html={entry.html!}
            initialHeight={rememberedHeight ?? entry.height}
            onHeightChange={handleHtmlHeightChange}
            state={draftState}
            readOnly={readOnly || busy}
            onStateChange={handleHtmlStateChange}
            onSubmit={(params) => {
              void handleSubmitPayload(params)
            }}
            onDismiss={() => {
              void handleDismiss()
            }}
          />
        ) : (
          <GenUiNodeList nodes={bodyNodes} ctx={ctx} />
        )}
      </div>

      {error && (
        <div className="ks-genui__error" role="alert">
          {error}
        </div>
      )}

      {showFooter && (
        <footer className="ks-genui__footer">
          <div className="ks-genui__footer-left">
            {isWaiting ? (
              <button
                type="button"
                className="ks-genui-btn ks-genui-btn--ghost ui-prc__btn--deny"
                disabled={busy}
                onClick={() => void handleDismiss()}
              >
                {t('genui.dismiss')}
              </button>
            ) : (
              footerSummary && <span className="ks-genui__footer-summary">{footerSummary}</span>
            )}
          </div>
          {(footerActions.length > 0 || (isWaiting && footerSummary)) && (
            <div className="ks-genui__footer-actions">
              {isWaiting && footerSummary && (
                <span className="ks-genui__footer-summary">{footerSummary}</span>
              )}
              {footerActions.map((btn, idx) => (
                <GenUiButtonView
                  key={btn.id ?? `${btn.actionId}-${idx}`}
                  button={btn}
                  ctx={ctx}
                  isPrimaryEnter={isWaiting && idx === footerActions.length - 1}
                />
              ))}
            </div>
          )}
        </footer>
      )}
    </section>
  )
})
