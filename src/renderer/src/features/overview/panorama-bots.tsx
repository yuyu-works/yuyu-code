// The Bots on the panorama, a card each. Their figures share a stage, so they notice one another.
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { BotView } from '@shared/bots'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { botEndings } from '@renderer/features/bots/bot-scene'
import { botDoneTodayCount } from '@renderer/features/bots/bot-tasks'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { createStage, type Stage } from '@renderer/features/bots/yuyu/stage'
import { botHost } from '@renderer/lib/host'
import { useNow } from '@renderer/lib/use-now'
import { requestsOfBot, useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHost } from '@renderer/stores/hosts'

/** Whoever is still here keeps their seat, and newcomers take the free ones. */
function reseat(seats: readonly string[], ids: readonly string[]): readonly string[] {
  const fresh = ids.filter((id) => !seats.includes(id))
  if (fresh.length === 0 && seats.every((id) => ids.includes(id))) return seats
  const kept = seats.flatMap((id) => (ids.includes(id) ? id : (fresh.shift() ?? [])))
  return [...kept, ...fresh]
}

export const PanoramaBots = memo(function PanoramaBots({ bots }: { bots: readonly BotView[] }) {
  const { t } = useTranslation('overview')
  const [stage] = useState(createStage)
  // Work changes their order, and none may jump away while the others look at it.
  const [seats, setSeats] = useState<readonly string[]>([])
  const seated = reseat(
    seats,
    bots.map((bot) => bot.id),
  )
  if (seated !== seats) setSeats(seated)

  return (
    <section className="k-ov-section" aria-label={t('workbench.panorama.bots.title')}>
      <div className="k-ov-sec-head">
        <div className="k-ov-sec-head__left">
          <h2 className="k-ov-sec-title">{t('workbench.panorama.bots.title')}</h2>
          <span className="k-ov-sec-meta">
            {t('workbench.panorama.bots.enabledCount', { count: bots.length })}
          </span>
        </div>
      </div>
      <div className="k-ov-bot-grid">
        {seated.map((id) => {
          const bot = bots.find((each) => each.id === id)
          return bot && <BotCard key={id} bot={bot} stage={stage} />
        })}
      </div>
    </section>
  )
})

/** The card opens the Bot's chat; a click on its figure is a poke. */
const BotCard = memo(function BotCard({ bot, stage }: { bot: BotView; stage: Stage }) {
  const { t } = useTranslation('overview')
  const home = useOtherHost(useBotsStore((s) => s.homes[bot.id] ?? botHost(bot.id)))
  const scene = useMemo(() => botEndings(bot.id), [bot.id])
  const now = useNow()
  const requests = useBotsStore(useShallow((s) => requestsOfBot(s.requestsById, bot.id)))
  const doneToday = useMemo(() => botDoneTodayCount(requests, now), [requests, now])
  const isBusy = bot.status === 'running' || bot.activeCount > 0
  const isNeedsYou = bot.status === 'needs_you' || bot.needsYouCount > 0
  const statusTone = isNeedsYou ? 'waiting' : isBusy ? 'running' : 'ok'
  const statusLabel = isNeedsYou
    ? t('workbench.panorama.bots.needsYou')
    : isBusy
      ? t('workbench.panorama.bots.busy')
      : t('workbench.panorama.bots.idle')
  const detailLine = isBusy
    ? `${t('workbench.panorama.bots.activeJobs', { count: Math.max(1, bot.activeCount) })}${t('separator')}${t('workbench.panorama.bots.todayCount', { count: doneToday })}`
    : `${t('workbench.panorama.bots.standby')}${t('separator')}${t('workbench.panorama.bots.todayCount', { count: doneToday })}`

  return (
    <button
      type="button"
      className="k-ov-bot-card"
      onClick={() => openBotChat(bot.id, bot.mainSessionId, null)}
    >
      <BotAvatar
        avatar={bot.avatar}
        name={bot.name}
        botId={bot.id}
        size={56}
        status={home && isAway(home.connection) ? undefined : bot.status}
        interactive="in-card"
        scene={scene}
        stage={stage}
      />
      <span className="k-ov-bot-card__text">
        <span className="k-ov-bot-card__name" dir="auto">
          {bot.name}
        </span>
        <span className="k-ov-bot-card__sub">{detailLine}</span>
        <span className="k-ov-bot-card__status">
          <span className="k-ov-dot" data-tone={statusTone} aria-hidden="true" />
          <span>{statusLabel}</span>
        </span>
      </span>
    </button>
  )
})
