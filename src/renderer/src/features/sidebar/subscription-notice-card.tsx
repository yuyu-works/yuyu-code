import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { SubscriptionReminder } from '@shared/subscription-reminders'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { openHostSettingsItem } from '@renderer/features/settings/host-sections'
import { Glyph } from '@renderer/features/shell/glyph'
import { NoticeCard } from '@renderer/features/updates/update-notice'
import { monthDay } from '@renderer/lib/format'
import { dismissSubscriptions } from '@renderer/stores/subscription-notices'
import { setUsageHostFilter, setUsageView } from '@renderer/stores/usage'
import { openUsage, THIS_COMPUTER } from '@renderer/stores/view'
import { subscriptionLabel } from './notices'

const calendarDate = (day: string) => monthDay(Date.parse(`${day}T12:00:00`))

export function SubscriptionNoticeCard({ items }: { items: readonly SubscriptionReminder[] }) {
  const { t } = useTranslation('sidebar')
  const first = items[0]!
  const label = subscriptionLabel(items)
  const single = items.length === 1
  const detail = () => {
    if (!single) {
      const stopped = items.filter((item) => item.kind === 'stopped').length
      const soon = items.length - stopped
      if (!soon) return t('subscription.stoppedCount', { count: stopped })
      if (!stopped) return t('subscription.soonCount', { count: soon })
      return t('subscription.combined', { stopped, soon })
    }
    if (first.kind === 'soon') {
      const { date } = first
      const day = calendarDate(date.day)
      if (date.source === 'estimated') return t('subscription.estimated', { day })
      if (date.source === 'user') return t('subscription.user', { day })
      if (date.asOf) return t('subscription.asOf', { day, checked: calendarDate(date.asOf) })
      return t('subscription.exact', { day })
    }
    const { routines, bots } = first
    const affected = [
      routines ? t('subscription.routines', { count: routines }) : null,
      bots ? t('subscription.bots', { count: bots }) : null,
    ].filter(Boolean)
    return affected.length
      ? t('subscription.affected', { work: affected.join(t('subscription.and')) })
      : t('subscription.reason')
  }
  const subtitle = detail()
  const onOpen = () => {
    if (single) return openHostSettingsItem(first.hostId, 'agents', first.agentId)
    const sameHost = items.every((item) => item.hostId === first.hostId)
    setUsageHostFilter(sameHost ? (first.hostId ?? THIS_COMPUTER) : null)
    setUsageView('quota')
    openUsage()
  }
  return (
    <NoticeCard
      icon={
        <span className="flex shrink-0 items-center -space-x-1.5">
          {items.slice(0, 2).map((item) => (
            <AgentMark
              key={item.keys[0]}
              agent={item.agentId}
              hostId={item.hostId}
              size={single ? 20 : 18}
              dot={null}
              className="rounded-full bg-(--shell-card)"
            />
          ))}
        </span>
      }
      text={
        <span className="flex items-center gap-1">
          <span className="min-w-0 flex-1 wrap-anywhere">
            {label}
            <span className="block text-small font-normal text-(--shell-muted)">{subtitle}</span>
          </span>
          <Glyph icon={ArrowRight01Icon} size={14} className="shrink-0 text-(--shell-faint)" />
        </span>
      }
      label={label}
      detail={subtitle}
      onOpen={onOpen}
      onDismiss={() => dismissSubscriptions(items)}
    />
  )
}
