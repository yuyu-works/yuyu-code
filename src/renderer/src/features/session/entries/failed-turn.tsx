import { useState } from 'react'
import {
  Alert02Icon,
  AlertCircleIcon,
  ArrowRight01Icon,
  Cancel01Icon,
  Clock01Icon,
  RefreshIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import type { RetrySwitchAgentParams } from '@shared/agent-host'
import { FailedTurnRetry, retryTurnId } from '@shared/continue-turn'
import { isLeftBotChat } from '@shared/bots'
import { resolveLimitContinueDisplay } from '@shared/limit-reached-notice'
import { failedTurnRetryContent, isLatestLimitContinueNotice } from '@shared/thread'
import { retrySession } from '@renderer/app/actions'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { CopyButton } from '@renderer/features/git/copy-button'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { limitPhrase, resetTime, tokens } from '@renderer/lib/format'
import { errorMessage, host } from '@renderer/lib/host'
import { useClock } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { openHostSettingsItem } from '@renderer/features/settings/host-sections'
import { openProvidersSettings } from '@renderer/stores/agent-providers'
import { useFindRevealNonce } from '@renderer/stores/find'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { dismissTurnFailedNotice, useThreadsStore } from '@renderer/stores/threads'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { BotWorkRetryActions } from '../bot-work-retry-actions'
import { ConfirmedLink } from '../link-confirm'
import { ProviderSettingsButton } from '../provider-settings-button'
import { FailedActions } from '../session-states'
import { splitLinks } from './text-links'

function useFailedTurnRetry(sessionId: string, entryId: string) {
  const kept = useKeptPage(sessionId)
  const worktree = useSessionsStore((s) => s.byId[sessionId]?.worktree)
  const readOnly = useSessionsStore((s) => isLeftBotChat(s.byId[sessionId]))
  const retryable = useThreadsStore((s) =>
    readOnly ? null : failedTurnRetryContent(s.replicas[sessionId], entryId, worktree),
  )
  const last = useSessionsStore((s) => {
    const summary = s.byId[sessionId]
    return summary?.supportsTargetedRetry ? summary.lastTurn : undefined
  })
  const turnId = useThreadsStore((s) =>
    retryTurnId(s.replicas[sessionId]?.state?.byId[entryId], last),
  )
  const content = kept || !turnId ? null : retryable
  const [attempt] = useState(() => new FailedTurnRetry())
  const [retrying, setRetrying] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const retry = (switchAgent?: RetrySwitchAgentParams) => {
    if (pageIsKept(sessionId) || !content || !turnId) return
    const summary = useSessionsStore.getState().byId[sessionId]
    const replica = useThreadsStore.getState().replicas[sessionId]
    const current = failedTurnRetryContent(replica, entryId, summary?.worktree)
    if (!current || isLeftBotChat(summary)) return
    const failure = { noticeId: entryId, turnId }
    setFailed(null)
    attempt
      .run(() => retrySession(sessionId, { content: current, switchAgent, failure }), setRetrying)
      .catch((e: unknown) => setFailed(errorMessage(e)))
  }
  return { content, hasRetry: retryable !== null, retrying, failed, retry }
}

/**
 * Retry and Report a problem under the notice of a failed turn, while it ends the latest turn and
 * the session is free. Retry sends the turn's message again under its own entry (or continues in
 * place when the loaded page was cut after the turn's opening prompt).
 */
export function FailedTurnActions({
  sessionId,
  entryId,
  error,
  providerKey,
}: {
  sessionId: string
  entryId: string
  /** What the report carries as the error. */
  error: string
  /** Set when a model gateway refused the turn: the way to its key goes first. */
  providerKey?: { providerId: string | null }
}) {
  const { t } = useTranslation('session')
  const { content, hasRetry, retrying, failed, retry } = useFailedTurnRetry(sessionId, entryId)
  const agentId = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.agentId)
  const hostId = useSessionsStore((s) => {
    const summary = s.byId[sessionId]
    return summary ? hostOfSession(summary) : null
  })
  if (!hasRetry) return null
  const checkKey = () =>
    providerKey?.providerId
      ? openHostSettingsItem(hostId, 'providers', providerKey.providerId)
      : openHostSettingsItem(hostId, 'agents', agentId ?? null)
  return (
    <>
      <FailedActions
        action={
          providerKey &&
          content && (
            <Button type="button" size="compact" onClick={checkKey}>
              {t('failed.checkProviderKey')}
            </Button>
          )
        }
        className="col-start-2 mt-2 min-w-0"
        onRetry={content ? () => retry() : undefined}
        retrying={retrying}
        report={{ hostId, sessionId, ...(agentId ? { agentId } : {}) }}
        origin="turn"
        error={error}
      >
        <BotWorkRetryActions
          sessionId={sessionId}
          noticeId={entryId}
          retrying={retrying}
          onChoose={retry}
        />
        {content && <ProviderSettingsButton sessionId={sessionId} />}
      </FailedActions>
      {failed && (
        <p className="col-start-2 mt-1 min-w-0 text-small wrap-anywhere text-danger">{failed}</p>
      )}
    </>
  )
}

/**
 * Actions under a protocol conversion failure notice: "Use another provider" and "Retry".
 */
export function ProtocolConversionFailedActions({
  sessionId,
  entryId,
}: {
  sessionId: string
  entryId: string
}) {
  const { t } = useTranslation(['session', 'common'])
  const { content, retrying, failed, retry } = useFailedTurnRetry(sessionId, entryId)
  if (!content) return null
  const useAnotherProvider = (): void => {
    const trigger = document.querySelector<HTMLElement>('[data-model-picker-trigger]')
    if (trigger) {
      trigger.click()
      return
    }
    openProvidersSettings()
  }
  return (
    <>
      <div className="col-start-2 mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
        <Button type="button" size="compact" onClick={useAnotherProvider}>
          {t('protocolConversion.useAnotherProvider')}
        </Button>
        <Button
          type="button"
          size="compact"
          variant="outline"
          disabled={retrying}
          onClick={() => retry()}
        >
          {retrying ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <HugeiconsIcon
              icon={RefreshIcon}
              strokeWidth={1.9}
              aria-hidden
              data-icon="inline-start"
            />
          )}
          {t('common:actions.retry')}
        </Button>
        <BotWorkRetryActions sessionId={sessionId} retrying={retrying} onChoose={retry} />
        <ProviderSettingsButton sessionId={sessionId} />
      </div>
      {failed && (
        <p className="col-start-2 mt-1 min-w-0 text-small wrap-anywhere text-danger">{failed}</p>
      )}
    </>
  )
}

/**
 * Under the notice of a turn that a used-up plan window stopped: when Kettu sends the session a
 * message to carry on, why automatic continue was paused up front (cold cache), or that the user
 * stopped it. Only the thread's last error notice shows it.
 */
export function LimitContinueLine({ sessionId, entryId }: { sessionId: string; entryId: string }) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const lastTurn = useSessionsStore((s) => s.byId[sessionId]?.lastTurn)
  const fallbackContextTokens = useThreadsStore((s) => {
    const usage = s.replicas[sessionId]?.state?.session.usage
    return usage && !usage.pending && usage.used > 0 ? usage.used : null
  })
  const latest = useThreadsStore((s) =>
    isLatestLimitContinueNotice(s.replicas[sessionId]?.state, entryId),
  )
  const worktree = useSessionsStore((s) => s.byId[sessionId]?.worktree)
  const cannotRetryWork = useThreadsStore((s) => {
    const replica = s.replicas[sessionId]
    return (
      latest &&
      lastTurn?.reason === 'limit' &&
      replica?.state?.session.origin === 'bot_work' &&
      failedTurnRetryContent(replica, entryId, worktree) === null
    )
  })
  const tokenUnit = useTokenUnit()
  const [stopping, setStopping] = useState(false)
  const coldCacheResetsAt =
    lastTurn?.reason === 'limit' &&
    lastTurn.continuePaused?.reason === 'cold_cache' &&
    typeof lastTurn.limit?.resetsAt === 'number'
      ? lastTurn.limit.resetsAt
      : null
  const coldCacheResetLabel = useClock((now) => {
    if (coldCacheResetsAt === null) return ''
    return now >= coldCacheResetsAt ? 'passed' : resetTime(coldCacheResetsAt, now)
  })
  const displayNow =
    coldCacheResetsAt !== null
      ? coldCacheResetLabel === 'passed'
        ? coldCacheResetsAt
        : coldCacheResetsAt - 1
      : 0
  const display = resolveLimitContinueDisplay(lastTurn, displayNow, fallbackContextTokens)
  if (!latest || !display) return null
  const limit = lastTurn?.limit ? limitPhrase(lastTurn.limit) : ''
  if (display.kind === 'cold_cache') {
    const tokenText =
      display.contextTokens !== null ? tokens(display.contextTokens, tokenUnit) : null
    const headline =
      display.phase === 'waiting'
        ? limit
          ? t('continueLimit.coldCacheTitleWithLimit', { time: coldCacheResetLabel, limit })
          : t('continueLimit.coldCacheTitle', { time: coldCacheResetLabel })
        : display.phase === 'reset'
          ? limit
            ? t('continueLimit.coldCacheTitleResetWithLimit', { limit })
            : t('continueLimit.coldCacheTitleReset')
          : t('continueLimit.coldCacheTitleNoTime')
    const detail =
      display.phase === 'reset'
        ? tokenText
          ? t('continueLimit.coldCacheDetailReset', { tokens: tokenText })
          : t('continueLimit.coldCacheDetailResetNoTokens')
        : tokenText
          ? t('continueLimit.coldCacheDetail', { tokens: tokenText })
          : t('continueLimit.coldCacheDetailNoTokens')
    return (
      <div
        className="col-start-2 mt-2 flex min-w-0 items-start gap-1.5 text-small"
        data-limit-continue-state="cold-cache"
        data-limit-continue-phase={display.phase}
      >
        <HugeiconsIcon
          icon={Alert02Icon}
          strokeWidth={1.9}
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-warning"
        />
        <div className="min-w-0 space-y-0.5" data-selectable="">
          <p className="min-w-0 font-medium wrap-anywhere tabular text-warning">{headline}</p>
          <p className="min-w-0 wrap-anywhere text-secondary">{detail}</p>
          {cannotRetryWork && <p className="text-secondary">{t('limitReached.unavailable')}</p>}
        </div>
      </div>
    )
  }
  const planned = display.kind === 'planned'
  const statusText = planned
    ? limit
      ? t('continueLimit.plannedWithLimit', { time: resetTime(display.continuesAt), limit })
      : t('continueLimit.planned', { time: resetTime(display.continuesAt) })
    : t('continueLimit.off')
  const stop = (): void => {
    if (pageIsKept(sessionId)) return
    setStopping(true)
    host('sessions.cancelContinue', { sessionId })
      .catch(() => toast(t('continueLimit.cancelFailed')))
      .finally(() => setStopping(false))
  }
  return (
    <div
      className={cn(
        'col-start-2 mt-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-small',
        planned ? 'text-foreground' : 'text-secondary',
      )}
    >
      <span className="inline-flex min-w-0 items-start gap-1.5" data-selectable="">
        <HugeiconsIcon
          icon={Clock01Icon}
          strokeWidth={1.9}
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0"
        />
        <span className={cn('min-w-0 wrap-anywhere tabular', planned && 'font-medium')}>
          {statusText}
        </span>
      </span>
      {planned && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={stopping || kept}
          onClick={stop}
        >
          {t('continueLimit.cancel')}
        </Button>
      )}
    </div>
  )
}

function errorPreviewLine(title: string, description?: string): string {
  const source = (description?.trim() || title).replace(/\r\n/g, '\n')
  return (
    source
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? title
  )
}

/**
 * Compact neutral summary bar for a `turn_failed` notice that has already recovered or been
 * superseded by subsequent output/turns. Collapses by default to avoid visual clutter while
 * letting the user expand full error details for troubleshooting or permanently dismiss it.
 */
export function RecoveredTurnFailedNotice({
  sessionId,
  entryId,
  title,
  description,
  className,
}: {
  sessionId: string
  entryId: string
  title: string
  description?: string
  className?: string
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const [expanded, setExpanded] = useState(false)
  const [dismissing, setDismissing] = useState(false)
  const revealNonce = useFindRevealNonce(sessionId, entryId)
  const [lastRevealNonce, setLastRevealNonce] = useState(revealNonce)
  if (revealNonce > lastRevealNonce) {
    setLastRevealNonce(revealNonce)
    if (!expanded) setExpanded(true)
  }

  const preview = errorPreviewLine(title, description)
  const fullError = description ? `${title}\n${description}` : title

  const dismiss = (): void => {
    if (pageIsKept(sessionId) || dismissing) return
    setDismissing(true)
    dismissTurnFailedNotice(sessionId, entryId).catch(() => {
      setDismissing(false)
      toast(t('thread.turnFailedRecovered.dismissFailed'))
    })
  }

  return (
    <div
      className={cn('ks-recovered-notice', className)}
      data-entry-id={entryId}
      data-expanded={expanded || undefined}
    >
      <div className="ks-recovered-notice__row">
        <button
          type="button"
          className="ks-recovered-notice__toggle-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          <HugeiconsIcon
            icon={AlertCircleIcon}
            size={14}
            strokeWidth={1.9}
            aria-hidden
            className="ks-recovered-notice__icon"
          />
          <span className="ks-recovered-notice__summary">
            {t('thread.turnFailedRecovered.summary')}
          </span>
          {preview && (
            <>
              <span aria-hidden className="ks-recovered-notice__sep">
                ·
              </span>
              <span className="ks-recovered-notice__preview" title={preview} data-search-body="">
                {preview}
              </span>
            </>
          )}
          <span className="ks-recovered-notice__toggle">
            <span>
              {expanded
                ? t('thread.turnFailedRecovered.collapse')
                : t('thread.turnFailedRecovered.expand')}
            </span>
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              size={12}
              strokeWidth={1.9}
              aria-hidden
              className="ks-recovered-notice__caret"
            />
          </span>
        </button>
        <button
          type="button"
          className="ks-recovered-notice__dismiss"
          aria-label={t('thread.turnFailedRecovered.dismiss')}
          title={t('thread.turnFailedRecovered.dismiss')}
          disabled={dismissing || kept}
          onClick={dismiss}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      {expanded && (
        <div className="ks-recovered-notice__detail" data-selectable="">
          <div className="ks-recovered-notice__detail-head">
            <span className="ks-recovered-notice__detail-title" data-search-body="">
              {title}
            </span>
            <CopyButton
              text={fullError}
              label={t('thread.turnFailedRecovered.copy')}
              className="shrink-0"
            />
          </div>
          {description && (
            <p className="ks-recovered-notice__detail-body" data-search-body="">
              {splitLinks(description).map((part, i) =>
                part.type === 'link' ? <ConfirmedLink key={i} url={part.url} /> : part.text,
              )}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
