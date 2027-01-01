import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { dayOf } from '@renderer/features/usage/model'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { limitLabel, longAgo, tokens } from '@renderer/lib/format'
import { limitPercent } from '@renderer/lib/plan-limit'
import { accountAgents, tightestAccountOf } from '@renderer/lib/plan-readings'
import { useNow } from '@renderer/lib/use-now'
import { usePlanReadings } from '@renderer/stores/agents'
import { useSettingsStore } from '@renderer/stores/settings'
import { loadToday, useUsageStore } from '@renderer/stores/usage'
import { useActiveHostId, useHostName, useShownHostAgents } from '@renderer/stores/window-host'
import { costText } from './usage-row'

export function useTodayCachedText(): string {
  const { t } = useTranslation('usage')
  const cached = useUsageStore((s) => s.todayCached)
  const hostName = useHostName()
  const now = useNow()
  return cached
    .map(({ hostId, readAt }) => {
      const last = t('limits.lastRead', { ago: longAgo(readAt, now) })
      return `${hostName(hostId)} · ${last}`
    })
    .join(' · ')
}

/**
 * Returns the concise live value shown at the end of the Classic Usage row (today's tokens,
 * estimated cost, or tightest plan limit) so the Activity bar Usage tooltip displays the exact
 * same signal.
 */
export function useUsageTooltipText(): string | null {
  const { t } = useTranslation(['sidebar', 'usage'])
  const mode = useSettingsStore((s) => s.settings.usage.sidebar)
  const tokenUnit = useTokenUnit()
  const view = useLimitView()
  const activeHost = useActiveHostId()
  const shownAgents = useShownHostAgents()
  const readings = usePlanReadings()
  const today = useUsageStore((s) => (mode === 'today' ? s.today : 0))
  const costs = useUsageStore((s) => (mode === 'cost' ? s.todayCosts : null))
  const cached = useTodayCachedText()
  const now = useNow()
  const day = dayOf(now)

  useEffect(() => {
    if (mode === 'today' || mode === 'cost') void loadToday()
  }, [mode, day])

  if (mode === 'off') return null
  if (mode === 'today' || mode === 'cost') {
    const value = mode === 'cost' ? costText(costs ?? []) : today && tokens(today, tokenUnit)
    if (!value) return null
    const label = t('sidebar:activityBar.signals.usageToday', { value })
    return cached ? `${label} · ${cached}` : label
  }
  const accounts = accountAgents(shownAgents, readings)
  const tightest = tightestAccountOf(accounts, now, activeHost)
  if (!tightest) return null
  const {
    account: { name },
    limit,
  } = tightest
  const percent = `${limitPercent(limit, view) ?? 0}%`
  return t(view === 'left' ? 'usage:nav.limitLeft' : 'usage:nav.limit', {
    agent: name,
    limit: limitLabel(limit),
    percent,
  })
}
