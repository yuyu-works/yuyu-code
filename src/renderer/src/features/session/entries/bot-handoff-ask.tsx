// The card a Bot sends before it hands on work from outside that may only read, or any work to an
// account at another service: the job the other Bot would be given, and yes or no.

import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight02Icon,
  Cancel01Icon,
  CancelCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { hasCompleteHandoffText, type BotHandoffAsk } from '@shared/bot-handoff-ask'
import { handoffParts } from '@shared/yuyu/shown-parts'
import { markHidden } from '@shared/hidden-text'
import { EXTERNAL_NAMES } from '@shared/external-bots'
import type { BotTargetAccessEntry } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { Icon } from '@renderer/components/affect/app-shell'
import { PermissionRequest } from '@renderer/components/affect/permission-request'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Trans } from '@renderer/components/trans'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { host } from '@renderer/lib/host'
import { containsActiveElement } from '@renderer/lib/protected-surface'
import { cn } from '@renderer/lib/utils'
import { useBotsStore } from '@renderer/stores/bots'
import { hasMarkedHidden, hasMarkedHiddenLines, markHiddenLines } from './approval-text'
import { useSessionsStore } from '@renderer/stores/sessions'
import { revealWaiting } from './helpers'
import {
  isVerticallyClipped,
  RequestFoldsContext,
  useCardRequestFolds,
  useMeasuredOverflow,
  useRegisterRequestFold,
} from './request-folds'
import { HiddenTextNotice } from './tool-parts'
import { useAnswering } from './use-answering'

export function BotHandoffAskCard({
  sessionId,
  entry,
  handoff,
  className,
}: {
  sessionId: string
  entry: BotTargetAccessEntry
  handoff: BotHandoffAsk
  className?: string
}) {
  const { t } = useTranslation(['bots', 'session'])
  const { answering, error, away, send } = useAnswering(sessionId)
  const bot = useBotsStore((s) => s.byId[entry.botId])
  // One of the user's own sessions hands it over, rather than a Bot.
  const agentId = useSessionsStore((s) => (entry.botId ? undefined : s.byId[sessionId]?.agentId))
  const card = useRef<HTMLDivElement>(null)
  const jobRef = useRef<HTMLDivElement>(null)
  const folds = useCardRequestFolds()
  const [expanded, setExpanded] = useState(false)
  const complete = hasCompleteHandoffText(handoff)
  const text = typeof handoff.text === 'string' ? handoff.text : ''
  const overflows = useMeasuredOverflow(jobRef, expanded, text)
  useRegisterRequestFold(!expanded, () => setExpanded(true), {
    folds,
    element: () => jobRef.current,
    isFolded: () => overflows || isVerticallyClipped(jobRef.current),
    contentKey: text,
  })
  const displayBotName = markHidden(entry.botName)
  const displayName = markHidden(handoff.name)
  const displayHandle = markHidden(handoff.handle)
  const displayText = markHiddenLines(text)
  const hiddenDetected =
    hasMarkedHidden(entry.botName, handoff.name, handoff.handle) || hasMarkedHiddenLines(text)
  const title = t('bots:targetAccess.handoffTitle', { handle: displayHandle })

  useEffect(() => {
    revealWaiting(card.current)
  }, [])

  const answer = async (allow: boolean) => {
    if (allow && (!complete || handoff.external || folds.interceptAllow(true))) return
    const focused = containsActiveElement(card.current)
    const decision = allow ? 'allow_once' : 'decline'
    const sent = await send(decision, () =>
      host('sessions.answerBotTargetAccess', {
        sessionId,
        entryId: entry.id,
        ...(entry.grantRevision !== undefined ? { grantRevision: entry.grantRevision } : {}),
        decision,
        ...(allow
          ? { projectMode: 'all_projects' as const, projectPaths: [], shown: handoffParts(handoff) }
          : {}),
      }),
    )
    if (sent && focused) emitAppEvent({ kind: 'focus-composer' })
  }

  return (
    <div ref={card} data-entry-id={entry.id} className={cn('min-w-0', className)}>
      <ProtectedSurface surface="permission" scope="thread" elevated>
        <RequestFoldsContext value={folds}>
          <PermissionRequest
            className="ks-permission ks-bot-access"
            agent={{
              name: displayBotName,
              avatar: bot ? (
                <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={20} />
              ) : agentId ? (
                <AgentMark agent={agentId} size={20} />
              ) : undefined,
            }}
            action={title}
            target={displayName}
            toolIcon={<Icon icon={ArrowRight02Icon} size={12} />}
            risk="risky"
            reason={
              <div className="flex flex-col items-start gap-1">
                <div
                  ref={jobRef}
                  className="ks-bot-access__job whitespace-pre-wrap wrap-anywhere"
                  style={expanded ? { maxHeight: 'none', overflowY: 'visible' } : undefined}
                >
                  {handoff.external && (
                    <p>
                      {t('bots:targetAccess.handoffLeaves', {
                        name: EXTERNAL_NAMES[handoff.external.provider],
                      })}
                    </p>
                  )}
                  {displayText}
                </div>
                {!complete && <p role="alert">{t('bots:targetAccess.handoffIncomplete')}</p>}
                {(overflows || expanded) && (
                  <button
                    type="button"
                    className="ks-routine-rows__more"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((prev) => !prev)}
                  >
                    {expanded
                      ? t('session:routineChange.showLess')
                      : t('session:routineChange.showAll')}
                  </button>
                )}
              </div>
            }
            scopes={['once']}
            decision={null}
            allowDisabled={!complete || Boolean(handoff.external)}
            onAllowIntercept={() => folds.interceptAllow(true)}
            onDecisionChange={(next) => {
              if (next) void answer(next.allow)
            }}
            revocable={false}
            disabled={answering !== null || away}
            labels={{
              title: () => title,
              risk: () => t('bots:targetAccess.needsConfirm'),
              allow: () => (
                <>
                  <Icon icon={Tick02Icon} size={14} />
                  {t('bots:targetAccess.handoffAllow')}
                </>
              ),
              deny: (
                <>
                  <Icon icon={Cancel01Icon} size={14} />
                  {t('bots:targetAccess.handoffDecline')}
                </>
              ),
            }}
          >
            {hiddenDetected ? <HiddenTextNotice /> : undefined}
          </PermissionRequest>
        </RequestFoldsContext>
        {error && (
          <p role="alert" className="ks-card-error">
            {error}
          </p>
        )}
      </ProtectedSurface>
    </div>
  )
}

/** What the owner answered, as one quiet line. */
export function BotHandoffAskLine({
  entry,
  handoff,
  className,
}: {
  entry: BotTargetAccessEntry
  handoff: BotHandoffAsk
  className?: string
}) {
  const { t } = useTranslation('bots')
  const decision = entry.outcome?.decision
  const always = decision === 'allow_permanent'
  const allowed = decision === 'allow_once' || always
  return (
    <div data-entry-id={entry.id} className={cn('ks-settings-line', className)}>
      <HugeiconsIcon
        icon={allowed ? Tick02Icon : CancelCircleIcon}
        strokeWidth={1.9}
        aria-hidden
        className="size-3.5 shrink-0"
      />
      <span className="min-w-0 truncate">
        {allowed ? (
          <Trans
            t={t}
            i18nKey={always ? 'targetAccess.handoffAlwaysLine' : 'targetAccess.handoffAllowedLine'}
            values={{ handle: handoff.handle }}
            components={{ b: <b /> }}
          />
        ) : (
          t(
            decision === 'expired'
              ? 'targetAccess.handoffExpiredLine'
              : 'targetAccess.handoffDeclinedLine',
            { handle: handoff.handle },
          )
        )}
      </span>
    </div>
  )
}
