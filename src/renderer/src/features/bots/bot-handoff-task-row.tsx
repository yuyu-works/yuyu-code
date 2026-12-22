import {
  ArrowDataTransferHorizontalIcon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { BotHandoffView, BotView } from '@shared/bots'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, monthDay, runningFor } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/use-now'
import { useBotsStore } from '@renderer/stores/bots'
import { openBot } from '@renderer/stores/view'
import { BotAvatar } from './bot-avatar'
import { useIsPersonalBot } from './personal-agent'
import { resolveHandoffEffectiveState } from './personal-deliverables'

/** A job handed to another Bot, listed in the Tasks section; opens the receiving Bot. */
export function HandoffTaskRow({ bot, handoff }: { bot: BotView; handoff: BotHandoffView }) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const now = useNow()
  const byId = useBotsStore((s) => s.byId)
  const requestsById = useBotsStore((s) => s.requestsById)
  const to = byId[handoff.toBotId]
  const from = handoff.fromBotId ? byId[handoff.fromBotId] : undefined
  const toName = to?.name ?? t('collab.goneBot')
  const reassignedTo = handoff.reassignedTo
  const effective = resolveHandoffEffectiveState({ handoff, requestsById })
  const tone = effective.tone
  const cancelled = useIsPersonalBot(bot.id) && tone === 'cancelled'
  const isActive =
    tone === 'running' || tone === 'needs_you' || tone === 'waiting_host' || tone === 'queued'
  const until = isActive ? now : (handoff.endedAt ?? now)
  const took = runningFor(Math.max(0, until - handoff.createdAt))
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const endedAt = handoff.endedAt ?? handoff.createdAt
  const timeText = endedAt >= day.getTime() ? clockTime(endedAt) : monthDay(endedAt)
  const open = () => openBot(handoff.toBotId)

  const desc =
    handoff.fromBotId === bot.id
      ? t('collab.handedTo', { name: toName })
      : t('collab.passedOn', {
          from: from?.name ?? t('collab.goneBot'),
          to: toName,
        })

  const tile = reassignedTo ? (
    <Glyph icon={ArrowDataTransferHorizontalIcon} size={15} />
  ) : isActive ? (
    <BotAvatar
      avatar={to?.avatar ?? { kind: 'monogram', text: '?', palette: 'slate' }}
      name={toName}
      botId={handoff.toBotId}
      size={16}
    />
  ) : tone === 'done' ? (
    <Glyph icon={CheckmarkCircle02Icon} size={16} />
  ) : tone === 'expired' ? (
    <Glyph icon={Clock01Icon} size={15} />
  ) : (
    <Glyph icon={Cancel01Icon} size={16} />
  )

  return (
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
      <span className="kbp-it__tile" data-tone={tone === 'done' ? 'done' : undefined}>
        {tile}
      </span>
      <span className="kbp-it__main">
        <span className="kbp-it__t" title={handoff.title}>
          {handoff.title}
        </span>
        <span className="kbp-it__d">{desc}</span>
        <span className="kbp-it__m">
          {reassignedTo ? (
            <span>
              {reassignedTo.kind === 'self'
                ? t('yuyu:personalAgent.ticket.status.reassignedSelf')
                : t('yuyu:personalAgent.ticket.status.reassignedTo', {
                    name: byId[reassignedTo.botId]?.name ?? reassignedTo.botName ?? '',
                  })}
            </span>
          ) : tone === 'needs_you' ? (
            <>
              <span className="kbp-fdot" aria-hidden />
              <span>{t('yuyu:personalAgent.ticket.status.needsYou')}</span>
            </>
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
                  : cancelled
                    ? t('yuyu:personalAgent.ticket.status.cancelled')
                    : t('yuyu:personalAgent.ticket.status.failed')}
              </span>
              <span className="kbp-sep-dot">·</span>
              <span>{timeText}</span>
            </>
          )}
        </span>
      </span>
    </div>
  )
}
