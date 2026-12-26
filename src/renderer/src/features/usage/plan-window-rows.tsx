import { useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { PlanLimit } from '@shared/agent-host'
import { projectedAtResetDisplay, type QuotaWindowGroup } from '@shared/plan-quota'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { ProviderMark } from '@renderer/components/providers/provider-mark'
import { GlideList } from '@renderer/components/glide-list'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { countdown, planReset, planResetShort } from '@renderer/features/sidebar/plan-usage'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import {
  clockTime,
  limitLength,
  monthDay,
  monthDayTime,
  planAmount,
  planBalance,
} from '@renderer/lib/format'
import { currentLocale } from '@renderer/lib/i18n'
import { shownPercent } from '@renderer/lib/plan-limit'
import type { WindowChoice } from './model'
import type { UsageCard } from './plan-cards'
import { quotaRange } from './quota-windows'
import type { QuotaCardModel, QuotaWindowItem } from './use-plan-quota'

const HOUR = 60 * 60_000
/** A time ahead in one or two units, rounded to the hour past one: "37m", "2h", "4d 12h". */
function roughly(ms: number): string {
  return (ms < HOUR ? countdown(ms) : countdown(Math.round(ms / HOUR) * HOUR)) ?? ''
}

function sameLocalDay(a: number, b: number): boolean {
  const da = new Date(a)
  const db = new Date(b)
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  )
}

/** A moment as its time today, else with its day. */
export const momentText = (at: number, now: number): string =>
  sameLocalDay(at, now) ? clockTime(at) : monthDayTime(at)

/** Exact reset timestamp with weekday in the active locale. */
function resetWithWeekday(at: number, locale: string): string {
  if (locale.startsWith('zh')) {
    const wd = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(at)
    return `${monthDay(at)}（${wd}）${clockTime(at)}`
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(at)
}

export function formatUnit(unit: string, t: TFunction<'usage'>): string {
  if (unit === 'credits') return t('limits.units.credits')
  if (unit === 'requests') return t('limits.units.premiumRequests')
  return unit
}

export function AccountMark({ card, size }: { card: UsageCard; size: number }) {
  return card.externalSource ? (
    <ProviderMark id={card.externalBrand ?? undefined} name={card.name} size={size} />
  ) : (
    <AgentMark agent={card.agentId} hostId={card.hostId} size={size} />
  )
}

export function groupHeadingText(
  group: QuotaWindowGroup<QuotaWindowItem>,
  t: TFunction<'usage'>,
): string {
  if (group.kind === 'overage') return t('limits.extraUsage')
  if (group.kind === 'all') return t('quota.allModels')
  return group.name ?? t('quota.allModels')
}

export function formatRowStatus(
  item: QuotaWindowItem,
  now: number,
  t: TFunction<'usage'>,
): { text: string; tone: '' | 'idle' | 'warn' | 'bad' } {
  const { status } = item.analysis
  switch (status.kind) {
    case 'idle':
      return { text: t('limits.notStarted'), tone: 'idle' }
    case 'covered':
      return {
        text:
          status.coveredBy === 'resourcePack'
            ? t('quota.usingResourcePack')
            : status.coveredBy === 'credits'
              ? t('quota.usingCredits')
              : t('quota.usingExtraUsage'),
        tone: status.tone === 'neutral' ? '' : 'warn',
      }
    case 'amount': {
      const amt = item.ring.limit.amount!
      return {
        text: planAmount(amt.used, amt.total, amt.unit, formatUnit(amt.unit, t)),
        tone: status.tone === 'bad' ? 'bad' : '',
      }
    }
    case 'recover': {
      if (status.resetsAt !== null) {
        const time = planResetShort(status.resetsAt, now)
        if (time) return { text: t('limits.recoverIn', { time }), tone: 'bad' }
      }
      return { text: t('limits.reached'), tone: 'bad' }
    }
    case 'paceOut': {
      const time = roughly(status.outAt - now)
      return {
        text: time
          ? t('limits.outIn', { time })
          : (planReset(item.ring.limit.resetsAt!, now) ?? ''),
        tone: status.tone,
      }
    }
    case 'reset':
      return { text: planReset(status.resetsAt, now) ?? '', tone: '' }
    default:
      return { text: '', tone: '' }
  }
}

/**
 * One window row: 4-column bar layout, time gone always drawn; hover or focus opens the tooltip,
 * and a window under way opens the account's usage over it.
 */
export function QuotaBarRow({
  card,
  item,
  groupName,
  now,
  dragging,
  inline = false,
  onOpen,
}: {
  card: UsageCard
  item: QuotaWindowItem
  groupName: string | null
  now: number
  dragging: boolean
  inline?: boolean
  onOpen: ((window: WindowChoice) => void) | undefined
}) {
  const { t } = useTranslation('usage')
  const locale = currentLocale()
  const view = useLimitView()
  const [active, setActive] = useState(false)
  const left = view === 'left'
  const { ring, analysis } = item

  const range = onOpen ? quotaRange(card.key, ring.limit, now) : null
  const open = range && onOpen ? () => onOpen(range.choice) : undefined

  const winName = analysis.isOverage ? t('quota.thisMonth') : limitLength(ring.limit)
  const usedShare = Math.min(100, Math.max(0, item.percent)) / 100
  const fillShare = left ? 1 - usedShare : usedShare
  const shownPct = shownPercent(item.percent, view)
  const timeMark =
    analysis.showTimeGone && analysis.passed !== null
      ? left
        ? 1 - analysis.passed
        : analysis.passed
      : null
  const status = formatRowStatus(item, now, t)

  const tipTitle = groupName ? `${groupName} · ${winName}` : winName
  const amt = ring.limit.amount
  const amountText = amt ? planAmount(amt.used, amt.total, amt.unit, formatUnit(amt.unit, t)) : null
  const passedPercent =
    analysis.passed !== null
      ? Math.round((left ? 1 - analysis.passed : analysis.passed) * 100)
      : null

  const pace = analysis.pace
  let paceValue: string | null = null
  let paceTone: '' | 'warn' | 'bad' = ''
  if (pace && !analysis.idle && !analysis.reached) {
    if (pace.outAt !== null) {
      paceValue = t('quota.tip.runsOutAt', { time: momentText(pace.outAt, now) })
      paceTone = analysis.tone === 'bad' ? 'bad' : 'warn'
    } else if (pace.projected !== null) {
      const projected = projectedAtResetDisplay(pace.projected, view)
      paceValue = t(
        projected.mode === 'left'
          ? 'quota.tip.projectedLeftAtReset'
          : 'quota.tip.projectedUsedAtReset',
        { percent: projected.percent },
      )
    }
  }

  const resetExact =
    ring.limit.resetsAt !== null && ring.limit.resetsAt > now
      ? resetWithWeekday(ring.limit.resetsAt, locale)
      : null

  const srText = [
    tipTitle,
    t(left ? 'limits.percentLeft' : 'limits.percentUsed', { percent: shownPct }),
    status.text,
    ...(inline
      ? [
          t(left ? 'limits.percentUsed' : 'limits.percentLeft', { percent: 100 - shownPct }),
          passedPercent !== null
            ? t(left ? 'quota.tip.windowLeft' : 'quota.tip.windowPassed') +
              ' ' +
              passedPercent +
              '%'
            : null,
          paceValue,
          resetExact,
        ]
      : []),
    open ? t('window.open') : null,
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <HoverCard open={active && !dragging} onOpenChange={setActive}>
      <HoverCardTrigger
        delay={40}
        closeDelay={40}
        render={
          // Not a button element, which a card could not be dragged by.
          <div
            role={open ? 'button' : 'group'}
            tabIndex={0}
            aria-label={srText}
            className="k-u-qrow"
            data-active={active || undefined}
            onPointerEnter={() => setActive(true)}
            onPointerLeave={() => setActive(false)}
            onFocus={() => setActive(true)}
            onBlur={() => setActive(false)}
            onClick={open}
            onKeyDown={(event) => {
              if (!open || (event.key !== 'Enter' && event.key !== ' ')) return
              event.preventDefault()
              open()
            }}
          />
        }
      >
        <span aria-hidden className="k-u-qrow__n">
          {winName}
        </span>
        <span
          aria-hidden
          className="k-u-qbar"
          data-tone={analysis.tone}
          data-hl={active || undefined}
        >
          {timeMark !== null && <s style={{ width: `${(timeMark * 100).toFixed(1)}%` }} />}
          {fillShare > 0.001 && <i style={{ width: `${(fillShare * 100).toFixed(1)}%` }} />}
          {timeMark !== null && <b style={{ left: `${(timeMark * 100).toFixed(1)}%` }} />}
        </span>
        <b aria-hidden className="k-u-qrow__p k-num">
          {shownPct}%
        </b>
        <span aria-hidden className="k-u-qrow__t k-num" data-tone={status.tone || undefined}>
          {status.text}
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="center"
        sideOffset={6}
        className="pointer-events-none w-auto min-w-[calc(236px*var(--ui-scale))] max-w-[calc(320px*var(--ui-scale))] p-2.5"
      >
        <div className="k-u-qtip">
          <div className="k-u-qtip__title">
            <AccountMark card={card} size={13} />
            <span>{tipTitle}</span>
          </div>
          <div className="k-u-qtip__r">
            <span>{t(left ? 'quota.tip.left' : 'quota.tip.used')}</span>
            <b className="k-num">{amountText ? `${shownPct}% · ${amountText}` : `${shownPct}%`}</b>
          </div>
          {inline && (
            <div className="k-u-qtip__r">
              <span>{t(left ? 'quota.tip.used' : 'quota.tip.left')}</span>
              <b className="k-num">{100 - shownPct}%</b>
            </div>
          )}
          {passedPercent !== null && (inline || (!analysis.idle && !analysis.reached)) && (
            <div className="k-u-qtip__r">
              <span>{t(left ? 'quota.tip.windowLeft' : 'quota.tip.windowPassed')}</span>
              <b className="k-num">{passedPercent}%</b>
            </div>
          )}
          {paceValue && (
            <div className="k-u-qtip__r" data-tone={paceTone || undefined}>
              <span>{t('quota.tip.atPace')}</span>
              <b className="k-num">{paceValue}</b>
            </div>
          )}
          {analysis.idle && (
            <div className="k-u-qtip__r">
              <span>{t('quota.tip.status')}</span>
              <b>{t('limits.notStarted')}</b>
            </div>
          )}
          {(analysis.covered || (inline && !analysis.idle && status.text)) && (
            <div className="k-u-qtip__r" data-tone={status.tone || undefined}>
              <span>{t('quota.tip.status')}</span>
              <b>{status.text}</b>
            </div>
          )}
          {resetExact && (
            <div className="k-u-qtip__r">
              <span>{t('quota.tip.resets')}</span>
              <b className="k-num">{resetExact}</b>
            </div>
          )}
          {open && <div className="k-u-qtip__empty">{t('window.open')}</div>}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

/** Remaining-only window without a total/percentage: no bar, just the window name and remaining amount. */
export function RemainingOnlyRow({ limit }: { limit: PlanLimit }) {
  const { t } = useTranslation('usage')
  const winName = limitLength(limit)
  const amt = limit.amount
  if (!amt) return null
  const remaining = Math.max(0, amt.total > 0 ? amt.total - amt.used : amt.used)
  const text = planBalance(remaining, amt.unit, formatUnit(amt.unit, t))
  return (
    <div className="k-u-qrow k-u-qrow--plain">
      <span className="k-u-qrow__n">{winName}</span>
      <span className="k-u-qrow__rem k-num">{t('quota.remainingOnly', { amount: text })}</span>
    </div>
  )
}

/** Lead with the tightest group, keeping every window accessible in the same order within a group. */
export function PlanWindows({
  model,
  now,
  dragging = false,
  onOpen,
}: {
  model: QuotaCardModel
  now: number
  dragging?: boolean
  onOpen?: (window: WindowChoice) => void
}) {
  const { t } = useTranslation('usage')
  const { card, groups } = model
  const score = (group: QuotaWindowGroup<QuotaWindowItem>) =>
    Math.max(
      ...group.items.map(
        (item) =>
          (item.analysis.reached ? 300 : item.analysis.status.kind === 'paceOut' ? 150 : 0) +
          item.percent,
      ),
    )
  const ordered = [...groups].sort(
    (a, b) => Number(a.kind === 'overage') - Number(b.kind === 'overage') || score(b) - score(a),
  )
  return (
    <GlideList
      className="k-u-qtbl k-plan-windows"
      rows=".k-u-qrow[role='button']"
      data-faded={card.state === 'failed' || undefined}
    >
      {ordered.map((group, index) => {
        const title = model.showGroupHeadings ? groupHeadingText(group, t) : null
        return (
          <div className={index ? 'k-plan-extra' : 'k-plan-main'} key={group.key}>
            {title && <span className="k-u-qgh">{title}</span>}
            {group.items.map((item) => (
              <QuotaBarRow
                inline
                key={item.ring.limit.window}
                card={card}
                item={item}
                groupName={title}
                now={now}
                dragging={dragging}
                onOpen={onOpen}
              />
            ))}
          </div>
        )
      })}
      {card.unmeasured?.map((limit) => (
        <RemainingOnlyRow limit={limit} key={limit.window} />
      ))}
    </GlideList>
  )
}
