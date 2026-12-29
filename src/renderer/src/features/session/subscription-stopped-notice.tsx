import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Alert02Icon, ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { AgentStatus } from '@shared/agent-host'
import { showsStoppedSubscription } from '@shared/limit-reached-notice'
import type { TurnFailedNoticeState } from '@shared/thread'
import { Button, buttonVariants } from '@renderer/components/ui/button'
import { Glyph } from '@renderer/features/shell/glyph'
import { cn } from '@renderer/lib/utils'
import { useAgentSwitchStore } from '@renderer/stores/agent-switch'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { isHostOnline, useOtherHost } from '@renderer/stores/hosts'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { BotWorkRetryActions } from './bot-work-retry-actions'
import { RetryButtonRef, useFailedTurnRetry } from './use-failed-turn-retry'
import { renewalPage, useSubscriptionCheck } from './subscription-check'

interface NoticeProps {
  sessionId: string
  entryId: string
  error: string
  className?: string
}

export function SubscriptionStoppedNotice({
  fallback,
  noticeState,
  ...props
}: NoticeProps & {
  noticeState: TurnFailedNoticeState
  fallback: ReactNode
}) {
  const { sessionId } = props
  const restoreRetry = useRef(false)
  const retryButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (restoreRetry.current) {
      restoreRetry.current = false
      retryButton.current?.focus()
    }
  })
  const summary = useSessionsStore((s) => s.byId[sessionId])
  const hostId = summary ? hostOfSession(summary) : null
  const session = useThreadsStore((s) => s.replicas[sessionId]?.state?.session)
  const pendingSwitch = useAgentSwitchStore((s) => !!s.pending[sessionId])
  const agent = useAgentsStore((s) =>
    summary ? agentsOn(s, hostId).byId[summary.agentId] : undefined,
  )
  if (
    !agent ||
    !showsStoppedSubscription({ summary, session, agent, noticeState, pendingSwitch })
  ) {
    return <RetryButtonRef value={retryButton}>{fallback}</RetryButtonRef>
  }
  return <StoppedCard {...props} status={agent} hostId={hostId} restoreRetry={restoreRetry} />
}

function StoppedCard({
  sessionId,
  entryId,
  error,
  className,
  status,
  hostId,
  restoreRetry,
}: NoticeProps & { status: AgentStatus; hostId: string | null; restoreRetry: RefObject<boolean> }) {
  const { t } = useTranslation(['session', 'agents'])
  const titleId = useId()
  const card = useRef<HTMLElement>(null)
  const remote = useOtherHost(hostId)
  const online = hostId === null || isHostOnline(remote?.connection)
  const { check, recheck } = useSubscriptionCheck(status, hostId)
  const { content, retrying, failed, retry } = useFailedTurnRetry(sessionId, entryId)
  const url = renewalPage(status)
  const account = [status.account?.label, status.account?.email].filter(Boolean).join(' · ')

  // Only move focus when the action being replaced still has it.
  useLayoutEffect(() => {
    const element = card.current
    return () => {
      restoreRetry.current = !!element?.contains(document.activeElement)
    }
  }, [restoreRetry])

  const renderStopped = (canSwitch: boolean, actions: ReactNode) => (
    <>
      <p className="ks-limit-notice__note">
        {t(canSwitch ? 'subscriptionStopped.switch' : 'subscriptionStopped.renew')}
      </p>
      <div className="ks-limit-notice__actions">
        {actions}
        {url && (
          <a
            className={buttonVariants({ variant: 'outline', size: 'compact' })}
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            <Glyph icon={ArrowUpRight01Icon} size={14} />
            {t('agents:pickerSubscription.renew')}
          </a>
        )}
        {online && status.capabilities.reports && (
          <Button
            type="button"
            variant="ghost"
            size="compact"
            aria-disabled={check === 'checking'}
            onClick={() => void recheck()}
          >
            {t(
              check === 'checking'
                ? 'agents:pickerSubscription.checking'
                : 'agents:pickerSubscription.recheck',
            )}
          </Button>
        )}
      </div>
    </>
  )
  return (
    <section ref={card} aria-labelledby={titleId} className={cn('ks-limit-notice', className)}>
      <Glyph icon={Alert02Icon} size={20} className="shrink-0 text-danger" />
      <div className="ks-limit-notice__body">
        <h3 id={titleId} className="ks-limit-notice__title">
          {t('subscriptionStopped.title', { name: status.name })}
        </h3>
        {account && (
          <p dir="auto" className="ks-limit-notice__account">
            {account}
          </p>
        )}
        {content && online ? (
          <BotWorkRetryActions
            sessionId={sessionId}
            noticeId={entryId}
            retrying={retrying}
            onChoose={retry}
            renderStopped={renderStopped}
          />
        ) : (
          renderStopped(false, null)
        )}
        {check === 'failed' && (
          <p role="alert" className="mt-1 text-small text-danger">
            {t('agents:pickerSubscription.failed')}
          </p>
        )}
        {failed && (
          <p role="alert" className="mt-1 text-small text-danger">
            {failed}
          </p>
        )}
        <details className="mt-2 text-small text-secondary">
          <summary className="w-fit rounded-sm focus-ring">
            {t('subscriptionStopped.original')}
          </summary>
          <p data-selectable="" className="mt-1 whitespace-pre-wrap select-text">
            {error}
          </p>
        </details>
      </div>
    </section>
  )
}
