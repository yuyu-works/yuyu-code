import { Cancel01Icon, CheckmarkCircle02Icon, Clock01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { localStartOfDay } from '@shared/bot-today-tasks'
import type { BotHandoffView, BotView } from '@shared/bots'
import { waitingWords } from '@renderer/lib/host-words'
import { Button } from '@renderer/components/ui/button'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, monthDay, runningFor } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/use-now'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { openBot } from '@renderer/stores/view'
import { BotAvatar } from './bot-avatar'
import { TaskPart } from './bot-task-part'
import { isCutOffRequest, isInteractiveRowTarget } from './bot-tasks'
import { useJobNote, useMovedTo } from './job-state'
import { useIsPersonalBot } from './personal-agent'
import { resolveHandoffEffectiveState } from './personal-deliverables'
import { JobState } from './personal-job-state'

/** Where a job the assistant handed out stands, in its receipt's words. */
function AssistantJobState({ handoff, ended }: { handoff: BotHandoffView; ended: string }) {
  const { t } = useTranslation('yuyu')
  const requestsById = useBotsStore((s) => s.requestsById)
  const { tone, linkedRequest: request } = resolveHandoffEffectiveState({ handoff, requestsById })
  const host = useResolvedHostLabel(request?.targetHostId, request?.targetHostName)
  const note = useJobNote(tone, request, request?.startedAt ?? handoff.createdAt)
  const over =
    tone === 'done' ||
    tone === 'failed' ||
    tone === 'expired' ||
    tone === 'cancelled' ||
    tone === 'reassigned'
  const asked = tone === 'needs_you' && request ? waitingWords(request) : null
  return (
    <JobState
      tone={tone}
      words={
        asked
          ? t('personalAgent.ticket.asksYou', {
              question: asked,
            })
          : tone === 'waiting_host' && host
            ? t('personalAgent.ticket.waitingFor', { host })
            : request && isCutOffRequest(request)
              ? t('personalAgent.ticket.cutOff')
              : undefined
      }
      note={over ? ended : note}
      reassignedTo={handoff.reassignedTo}
    />
  )
}

function useHandoffDisplay(bot: BotView, handoff: BotHandoffView, now: number) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const to = useBotsStore((s) => s.byId[handoff.toBotId])
  const from = useBotsStore((s) => (handoff.fromBotId ? s.byId[handoff.fromBotId] : undefined))
  const toName = to?.name ?? t('collab.goneBot')
  const endedAt = handoff.endedAt ?? handoff.createdAt
  const timeText = endedAt >= localStartOfDay(now) ? clockTime(endedAt) : monthDay(endedAt)
  const desc =
    handoff.fromBotId === bot.id
      ? t('collab.handedTo', { name: toName })
      : t('collab.passedOn', {
          from: from?.name ?? t('collab.goneBot'),
          to: toName,
        })
  return { t, to, toName, desc, timeText, open: () => openBot(handoff.toBotId) }
}

/** A job handed to another Bot, listed in the Tasks section; opens the receiving Bot. */
export function HandoffTaskRow({ bot, handoff }: { bot: BotView; handoff: BotHandoffView }) {
  const now = useNow()
  const { t, to, toName, desc, timeText, open } = useHandoffDisplay(bot, handoff, now)
  const requestsById = useBotsStore((s) => s.requestsById)
  const assistant = useIsPersonalBot(bot.id)
  const movedTo = useMovedTo(handoff.reassignedTo)
  const effective = resolveHandoffEffectiveState({ handoff, requestsById })
  const tone = effective.tone
  const isActive =
    tone === 'running' || tone === 'needs_you' || tone === 'waiting_host' || tone === 'queued'
  const until = isActive ? now : (handoff.endedAt ?? now)
  const took = runningFor(Math.max(0, until - handoff.createdAt))

  const tile =
    assistant || isActive ? (
      <BotAvatar
        avatar={to?.avatar ?? { kind: 'monogram', text: '?', palette: 'slate' }}
        name={toName}
        botId={handoff.toBotId}
        size={assistant ? 18 : 16}
      />
    ) : tone === 'done' ? (
      <Glyph icon={CheckmarkCircle02Icon} size={16} />
    ) : tone === 'expired' ? (
      <Glyph icon={Clock01Icon} size={15} />
    ) : (
      <Glyph icon={Cancel01Icon} size={16} />
    )

  const reassignedText =
    handoff.reassignedTo?.kind === 'self'
      ? t('yuyu:personalAgent.ticket.status.reassignedSelf')
      : t('yuyu:personalAgent.ticket.status.reassignedTo', { name: movedTo })
  const partState =
    tone === 'failed' || tone === 'expired' || tone === 'cancelled' || tone === 'reassigned'
      ? 'ended'
      : tone
  const outcome =
    tone === 'needs_you'
      ? t('yuyu:personalAgent.ticket.status.needsYou')
      : tone === 'waiting_host'
        ? t('yuyu:personalAgent.ticket.status.waitingHost')
        : tone === 'queued'
          ? t('yuyu:personalAgent.ticket.status.queued')
          : tone === 'running'
            ? t('profile.workingTime', { time: took })
            : tone === 'done'
              ? t('yuyu:personalAgent.ticket.status.done')
              : tone === 'expired'
                ? t('yuyu:personalAgent.ticket.status.expired')
                : tone === 'cancelled'
                  ? t('yuyu:personalAgent.ticket.status.cancelled')
                  : tone === 'reassigned'
                    ? reassignedText
                    : t('yuyu:personalAgent.ticket.status.failed')

  return (
    <TaskPart
      kind="handoff"
      state={partState}
      title={handoff.title}
      detail={desc}
      status={outcome}
      working={tone === 'running'}
      time={isActive ? null : timeText}
      mark={tile}
      actions={null}
      onOpen={open}
    >
      <div
        role="button"
        tabIndex={0}
        className="kbp-it"
        data-clickable=""
        onClick={open}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open()
          }
        }}
      >
        <span
          className="kbp-it__tile"
          data-tone={tone === 'done' && !assistant ? 'done' : undefined}
        >
          {tile}
        </span>
        <span className="kbp-it__main">
          <span className="kbp-it__t" title={handoff.title}>
            {handoff.title}
          </span>
          <span className="kbp-it__d">{desc}</span>
          <span className="kbp-it__m">
            {assistant ? (
              <AssistantJobState handoff={handoff} ended={timeText} />
            ) : tone === 'needs_you' ? (
              <span className="kbp-status-tag" data-tone="attention">
                {t('yuyu:personalAgent.ticket.status.needsYou')}
              </span>
            ) : tone === 'waiting_host' ? (
              <>
                <span>{t('yuyu:personalAgent.ticket.status.waitingHost')}</span>
                {effective.linkedRequest?.targetHostName && (
                  <>
                    <span className="kbp-sep-dot">·</span>
                    <span>{effective.linkedRequest.targetHostName}</span>
                  </>
                )}
              </>
            ) : tone === 'queued' ? (
              <span>{t('yuyu:personalAgent.ticket.status.queued')}</span>
            ) : tone === 'running' ? (
              <>
                <TurnDots phase="working" className="text-(--thread-fox)" />
                <span>{t('profile.workingTime', { time: took })}</span>
              </>
            ) : tone === 'expired' ? (
              <>
                <span>{t('yuyu:personalAgent.ticket.status.expired')}</span>
                <span className="kbp-sep-dot">·</span>
                <span>{timeText}</span>
              </>
            ) : (
              <>
                <span>
                  {tone === 'done'
                    ? t('yuyu:personalAgent.ticket.status.done')
                    : tone === 'cancelled'
                      ? t('yuyu:personalAgent.ticket.status.cancelled')
                      : tone === 'reassigned'
                        ? reassignedText
                        : t('yuyu:personalAgent.ticket.status.failed')}
                </span>
                <span className="kbp-sep-dot">·</span>
                <span>{timeText}</span>
              </>
            )}
          </span>
        </span>
      </div>
    </TaskPart>
  )
}

/** Shared icon button for dismissing an item from the "Not done" dock or sheet. */
export function NotDoneDismissButton({
  title,
  disabled,
  onClick,
}: {
  title: string
  disabled?: boolean
  onClick: () => void
}) {
  const { t } = useTranslation('bots')
  const label = title.trim() ? t('tasks.dismissNamed', { title }) : t('tasks.dismiss')
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={disabled}
      aria-label={label}
      title={t('tasks.dismiss')}
      onClick={onClick}
    >
      <Glyph icon={Cancel01Icon} size={13} />
    </Button>
  )
}

/** Single-item "Not done" dock entry for a failed outgoing handoff. */
export function NotDoneSingleHandoff({
  bot,
  handoff,
  now,
  busy = false,
  onDismiss,
}: {
  bot: BotView
  handoff: BotHandoffView
  now: number
  busy?: boolean
  onDismiss?: () => void
}) {
  const { t, desc, timeText, open } = useHandoffDisplay(bot, handoff, now)
  const sub = `${t('tasks.groups.notDone')} · ${desc}`

  return (
    <div className="kbp-dock" data-single="true">
      <div
        role="button"
        tabIndex={0}
        className="kbp-dock__single"
        onClick={(event) => {
          if (isInteractiveRowTarget(event.target)) return
          open()
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open()
          }
        }}
      >
        <span className="kbp-sdot kbp-sdot--bad" aria-hidden="true" />
        <span className="kbp-dock__single-copy">
          <span className="kbp-dock__single-title" title={handoff.title}>
            {handoff.title}
          </span>
          <span className="kbp-dock__single-sub" title={sub}>
            {sub}
          </span>
        </span>
        {onDismiss ? (
          <span className="kbp-dock__single-acts">
            <span className="kbp-row__end pr-1">{timeText}</span>
            <NotDoneDismissButton title={handoff.title} disabled={busy} onClick={onDismiss} />
          </span>
        ) : (
          <span className="kbp-row__end pr-1">{timeText}</span>
        )}
      </div>
    </div>
  )
}

/** Multi-item "Not done" sheet row for a failed outgoing handoff; clicking opens the target Bot. */
export function NotDoneHandoffRow({
  bot,
  handoff,
  now,
  busy = false,
  onOpen,
  onDismiss,
}: {
  bot: BotView
  handoff: BotHandoffView
  now: number
  busy?: boolean
  onOpen: () => void
  onDismiss?: () => void
}) {
  const { t, desc, timeText, open } = useHandoffDisplay(bot, handoff, now)
  const metaText = `${desc} · ${t('handoff.backFailed')}`
  const activate = () => {
    onOpen()
    open()
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className="kbp-row"
      data-has-hover-act={onDismiss ? '' : undefined}
      onClick={(event) => {
        if (isInteractiveRowTarget(event.target)) return
        activate()
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          activate()
        }
      }}
    >
      <span className="kbp-row__mk">
        <span className="kbp-sdot kbp-sdot--bad" aria-hidden="true" />
      </span>
      <span className="kbp-row__main">
        <span className="kbp-row__top">
          <span className="kbp-row__title" title={handoff.title}>
            {handoff.title}
          </span>
          <span className="kbp-row__end">{timeText}</span>
        </span>
        <span className="kbp-row__meta">
          <span className="kbp-shrink" title={metaText}>
            {metaText}
          </span>
        </span>
      </span>
      {onDismiss && (
        <span className="kbp-hover-pill" aria-label={t('tasks.quickActions')}>
          <NotDoneDismissButton title={handoff.title} disabled={busy} onClick={onDismiss} />
        </span>
      )}
    </div>
  )
}
