import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { sumSpend, type BotSpend, type SessionSpend } from '@shared/bot-spend'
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
import { useHostWelcomes } from '@renderer/stores/hosts'

const REFRESH_MS = 60_000

export function BotProfileSpend({ botId }: { botId: string }) {
  const home = botHost(botId)
  const supported = useHostWelcomes(home, BOT_WORK_SPEND_FEATURE)
  return supported ? <Today key={botId} botId={botId} home={home} /> : null
}

function Today({ botId, home }: { botId: string; home: string | null }) {
  const { t } = useTranslation(['bots', 'usage'])
  const unit = useTokenUnit()
  const ref = useRef<HTMLDivElement>(null)
  const [spend, setSpend] = useState<BotSpend | null>()
  useEffect(() => {
    let stopped = false
    let visible = false
    let pending = false
    let next = 0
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
          setSpend(value)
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
  if (spend === null) lines.push(t('profile.spendUnavailable'))
  if (spend) {
    const total = amount(sumSpend([spend.chat, spend.work]))
    const chat = amount(spend.chat)
    const work = amount(spend.work)
    if (total) lines.push(t('profile.spendToday', { amount: total }))
    if (chat) lines.push(t('profile.spendChat', { amount: chat }))
    if (work) lines.push(t('profile.spendWork', { amount: work }))
    for (const host of spend.missingHosts) lines.push(t('profile.spendMissing', { host }))
  }
  return (
    <div ref={ref} className="kbp-id__spend" title={t('usage:nav.costEstimate')}>
      {lines.map((line, index) => (
        <span key={index}>
          {index > 0 && ' · '}
          {line}
        </span>
      ))}
    </div>
  )
}
