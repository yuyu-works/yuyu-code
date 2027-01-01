import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sumSpend, type BotSpend, type SessionSpend } from '@shared/bot-spend'
import type { HostStatus } from '@shared/remote/hosts'
import { BOT_WORK_SPEND_FEATURE } from '@shared/remote/protocol'
import { addDays, dayOf } from '@renderer/features/usage/model'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { costs, tokens } from '@renderer/lib/format'
import { botHost, hostAt } from '@renderer/lib/host'
import {
  isPageHidden,
  isWindowUnfocused,
  subscribePageVisibility,
  subscribeWindowBlurred,
} from '@renderer/lib/page-visibility'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore, useHostWelcomes } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'

const REFRESH_MS = 60_000

// Only the Bot's home computer sees the connections used for the spend query.
// Missing hosts are labels, so a match must be unambiguous.
function missingReason(names: string[], hosts: readonly HostStatus[] | null | undefined) {
  if (!hosts) return 'unknown'
  const seen = new Set<string>()
  let offline = 0
  for (const name of names) {
    const matches = hosts.filter((h) => h.name === name || h.displayName === name || h.id === name)
    if (matches.length !== 1) return 'unknown'
    const { id, connection } = matches[0]!
    if (seen.has(id)) return 'unknown'
    seen.add(id)
    if (connection.state !== 'online') offline++
    else if (connection.features?.includes(BOT_WORK_SPEND_FEATURE)) return 'unknown'
  }
  if (!offline) return 'outdated'
  return offline === names.length ? 'offline' : 'mixed'
}

function MissingSpend({ names, home }: { names: string[]; home: string | null }) {
  const { t } = useTranslation('bots')
  const reason = useHostsStore((s) =>
    missingReason(names, home === null && !isWeb ? s.status?.hosts : null),
  )
  const values = { host: names[0]!, count: names.length }
  return (
    <small>
      {names.length === 1 && reason !== 'mixed'
        ? t(`profile.spendMissing.one.${reason}`, values)
        : t(`profile.spendMissing.many.${reason}`, values)}
    </small>
  )
}

export function BotProfileSpend({ botId }: { botId: string }) {
  const home = botHost(botId)
  const supported = useHostWelcomes(home, BOT_WORK_SPEND_FEATURE)
  const enabled = useSettingsStore((s) => s.settings.usage.fromComputer)
  return enabled && supported ? <Today key={botId} botId={botId} home={home} /> : null
}

function Today({ botId, home }: { botId: string; home: string | null }) {
  const { t } = useTranslation(['bots', 'usage'])
  const ref = useRef<HTMLDivElement>(null)
  const [spend, setSpend] = useState<BotSpend | null>()
  useEffect(() => {
    let stopped = false
    let visible = false
    let pending = false
    let next = 0
    let previousDay: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    function refresh() {
      clearTimeout(timer)
      if (stopped || pending || !visible || isPageHidden() || isWindowUnfocused()) return
      const now = Date.now()
      if (next > now) {
        timer = setTimeout(refresh, next - now)
        return
      }
      pending = true
      next = now + REFRESH_MS
      const from = dayOf(now)
      hostAt(home, 'bots.spend', { botId, from, to: addDays(from, 1) })
        .catch(() => null)
        .then((value) => {
          if (stopped) return
          // A failed refresh keeps today's last reading, never yesterday's.
          if (value !== null || previousDay !== from) setSpend(value)
          previousDay = from
          pending = false
          refresh()
        })
    }
    const observer = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]!.isIntersecting
      refresh()
    })
    // The header has a size even when there is nothing to show yet.
    observer.observe(ref.current!.parentElement!)
    const stopPage = subscribePageVisibility(refresh)
    const stopFocus = subscribeWindowBlurred(refresh)
    return () => {
      stopped = true
      clearTimeout(timer)
      observer.disconnect()
      stopPage()
      stopFocus()
    }
  }, [home, botId])

  return (
    <div ref={ref} className="kbp-id__spend" title={t('usage:nav.costEstimate')}>
      {spend === null && t('profile.spendUnavailable')}
      {spend && <BotSpendSummary spend={spend} home={home} />}
    </div>
  )
}

export function BotSpendSummary({ spend, home }: { spend: BotSpend; home: string | null }) {
  const { t } = useTranslation(['bots', 'usage'])
  const unit = useTokenUnit()
  function amount(part: SessionSpend) {
    const money = costs(
      Object.entries(part.costs).map(([currency, amount]) => ({ currency, amount })),
    )
    const count = money ? part.unpricedTokens : part.tokens
    return [money, count && t('usage:units.tokens', { value: tokens(count, unit) })]
      .filter(Boolean)
      .join(' + ')
  }
  const lines: string[] = []

  const total = amount(sumSpend([spend.chat, spend.work]))
  const chat = amount(spend.chat)
  const work = amount(spend.work)
  if (total) lines.push(t('profile.spendToday', { amount: total }))
  if (chat) lines.push(t('profile.spendChat', { amount: chat }))
  if (work) lines.push(t('profile.spendWork', { amount: work }))

  return (
    <>
      {lines.map((line, index) => (
        <span key={index}>
          {index > 0 && ' · '}
          {line}
        </span>
      ))}
      {spend.missingHosts.length > 0 && <MissingSpend names={spend.missingHosts} home={home} />}
    </>
  )
}
