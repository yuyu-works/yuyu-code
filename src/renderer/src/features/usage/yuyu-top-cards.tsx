import {
  Fragment,
  memo,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  ArrowRight01Icon,
  ChartLineData01Icon,
  DashboardSpeed02Icon,
} from '@hugeicons/core-free-icons'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { shallow } from 'zustand/shallow'
import { summarizeQuotaCards, type QuotaTileSummary } from '@shared/plan-quota'
import { count } from '@shared/yuyu/usage-accounts'
import { SUBSCRIPTION_ACCOUNTS } from '@shared/yuyu/features'
import { Icon } from '@renderer/components/affect/app-shell'
import { PlanRings } from '@renderer/components/plan-rings'
import { Trans } from '@renderer/components/trans'
import { countdown, planReset, planResetShort } from '@renderer/features/sidebar/plan-usage'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import { useTokenUnit } from '@renderer/hooks/use-token-unit'
import { costsShort, limitLength, planBalance, tokens, usd } from '@renderer/lib/format'
import { shownPercent, type LimitView } from '@renderer/lib/plan-limit'
import { useUsageStore, type UsageTileSnapshot, type UsageViewMode } from '@renderer/stores/usage'
import { useBarReading } from './bar-reading'
import { Bars } from './bars'
import { TILE_SPARK_DAYS, type UsageTileDay } from './model'
import { formatCardFailure, formatRowStatus, formatUnit } from './plan-window-format'
import { AccountMark } from './plan-window-rows'
import { dayText } from './text'
import {
  sameReading,
  type PlanQuotaState,
  type QuotaCardModel,
  type QuotaWindowItem,
} from './use-plan-quota'
import type { Board } from './yuyu-board'
import { walletNotes, walletTotal, walletWord, type Wallets } from './yuyu-money'
import { compactDial } from './yuyu-rings'
import './yuyu-top-cards.css'

const MAX_TILE_RINGS = 4
const TILE_LINES = 4
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

interface Tab {
  id: string
  panelId: string
  selected: boolean
  buttonRef: RefObject<HTMLButtonElement | null>
  onSwitch: (view: UsageViewMode, moveFocus?: boolean) => void
}

function tabKey(
  event: KeyboardEvent<HTMLButtonElement>,
  current: UsageViewMode,
  onSwitch: Tab['onSwitch'],
) {
  let next: UsageViewMode
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
    next = current === 'usage' ? 'quota' : 'usage'
  else if (event.key === 'Home') next = 'usage'
  else if (event.key === 'End') next = 'quota'
  else return
  event.preventDefault()
  onSwitch(next, true)
}

export function UsageTopCards({
  today,
  loading,
  board,
  quota,
  wallets,
  view,
  panelId,
  usageTabId,
  quotaTabId,
  usageTabRef,
  quotaTabRef,
  onSwitch,
}: {
  today: number
  loading: boolean
  board: Board
  quota: PlanQuotaState
  wallets: Wallets
  view: UsageViewMode
  panelId: string
  usageTabId: string
  quotaTabId: string
  usageTabRef: Tab['buttonRef']
  quotaTabRef: Tab['buttonRef']
  onSwitch: Tab['onSwitch']
}) {
  const { t } = useTranslation('usage')
  const tile = useUsageStore((s) => s.tile)
  const { t: y } = useTranslation('yuyu')
  const { only, visible, needs } = wallets
  const balance = useMemo(() => (only ? walletTotal(wallets) : null), [only, wallets])
  const balanceNote = !only
    ? null
    : [
        visible.length && y('usagePage.providers', { count: visible.length }),
        needs && y('usagePage.attention', { n: needs }),
        ...walletNotes(wallets, y),
      ]
        .filter(Boolean)
        .join(' · ') || y('usagePage.blind')
  const { matches, counts, top } = board
  const { summaryCards, summary, now } = quota
  // The filter strip counts matches before narrowing to a status or a reset time.
  const filtered = board.matches.length !== board.all.length
  const filteredCards = useMemo(
    () => (filtered ? matches.map((a) => a.model) : null),
    [filtered, matches],
  )
  const filteredSummary = useMemo(
    () => filteredCards && summarizeQuotaCards(filteredCards, now),
    [filteredCards, now],
  )
  const externalOnly = !board.all.length && top.length > 0
  const shownCounts = useMemo(
    () => (externalOnly ? count(top) : counts),
    [externalOnly, top, counts],
  )
  return (
    <div
      className="k-u-tiles"
      role="tablist"
      aria-label={t(wallets.only ? 'page.title' : 'tabs.label')}
    >
      <UsageTile
        tile={tile}
        today={today}
        loading={!tile && loading}
        selected={view === 'usage'}
        id={usageTabId}
        panelId={panelId}
        buttonRef={usageTabRef}
        onSwitch={onSwitch}
      />
      <QuotaTile
        cards={filteredCards ?? summaryCards}
        counts={shownCounts}
        summary={filteredSummary ?? summary}
        now={now}
        filtered={filtered}
        balance={balance}
        balanceNote={balanceNote}
        balanceWord={walletWord(wallets, y)}
        keysOnly={wallets.keysOnly}
        selected={view === 'quota'}
        id={quotaTabId}
        panelId={panelId}
        buttonRef={quotaTabRef}
        onSwitch={onSwitch}
      />
    </div>
  )
}

// A range change can deliver the same thirty days in a fresh snapshot.
const UsageTile = memo(
  UsageSummaryTile,
  ({ tile: a, ...prev }, { tile: b, ...next }) => shallow(prev, next) && sameReading(a, b),
)
const QuotaTile = memo(
  QuotaSummaryTile,
  ({ cards: a, counts: x, summary: s, ...prev }, { cards: b, counts: y, summary: t, ...next }) =>
    shallow(prev, next) &&
    shallow(x, y) &&
    shallow(s, t) &&
    a.length === b.length &&
    (a === b || a.slice(0, MAX_TILE_RINGS).every((card, i) => card === b[i])),
)

function tileCost(days: readonly UsageTileDay[], fallback: number | null) {
  const totals = new Map<string, number>()
  for (const day of days) {
    for (const { currency, amount } of day.costs ?? []) {
      if (amount > 0) totals.set(currency, (totals.get(currency) ?? 0) + amount)
    }
  }
  return totals.size
    ? costsShort(Array.from(totals, ([currency, amount]) => ({ currency, amount })))
    : fallback
      ? usd(fallback)
      : ''
}

/** Splits a formatted compact count like "1.9B" into its digits and unit suffix. */
function splitCompactCount(value: string): { num: string; unit: string | null } {
  const match = /^([0-9.,]+)\s*([^\d.,\s].*)$/.exec(value.trim())
  if (!match) return { num: value, unit: null }
  return { num: match[1]!, unit: match[2]! }
}

const NO_TILE_DAYS: readonly number[] = Array.from({ length: TILE_SPARK_DAYS }, () => 0)

/**
 * Usage summary tile: today's tokens, last-30-days total and est. cost, and a 30-day sparkline. The
 * day under the pointer takes the place of today and of the total. Figures read on an earlier day
 * give its date, until today's arrive.
 */
function UsageSummaryTile({
  tile,
  today,
  loading,
  selected,
  id,
  panelId,
  buttonRef,
  onSwitch,
}: Tab & {
  tile: UsageTileSnapshot | null
  today: number
  loading: boolean
}) {
  const { t } = useTranslation('usage')
  const tokenUnit = useTokenUnit()
  const reading = useBarReading(TILE_SPARK_DAYS)
  const read = tile && reading.at !== null ? tile.days[reading.at] : undefined
  const last30Cost = useMemo(() => (tile ? tileCost(tile.days, tile.last30Cost) : ''), [tile])

  let num: ReactNode
  let foot: ReactNode
  let viz: ReactNode

  if (loading) {
    num = <span aria-hidden className="k-u-tile__sknum" />
    foot = <span aria-hidden className="k-u-tile__skfoot" />
    viz = (
      <span
        aria-hidden
        className="k-u-spark"
        data-skeleton=""
        style={{ '--n': TILE_SPARK_DAYS, '--gap': '2px' } as CSSProperties}
      >
        {Array.from({ length: TILE_SPARK_DAYS }, (_, i) => (
          <i key={i} style={{ height: `${24 + ((i * 19) % 52)}%` }} />
        ))}
      </span>
    )
  } else if (!tile || tile.unavailable) {
    num = <span>—</span>
    foot = null
    viz = <Bars values={NO_TILE_DAYS} reading={reading} />
  } else {
    const { todayTokens: todayCount, last30Tokens } = tile
    const { num: digits, unit } = splitCompactCount(tokens(read?.tokens ?? todayCount, tokenUnit))
    const shownDay = read?.day ?? tile.today

    num = (
      <>
        <span>
          {digits}
          {unit && <small>{unit}</small>}
        </span>
        <em>{shownDay === today ? t('tabs.todayTokens') : dayText(shownDay)}</em>
      </>
    )
    if (read) {
      const cost = tileCost([read], read.cost)
      foot =
        read.tokens === 0 ? (
          t('figures.none')
        ) : (
          <Trans
            t={t}
            i18nKey={cost ? 'tabs.dayCost' : 'tabs.day'}
            values={{
              count: read.requests,
              requests: tokens(read.requests, tokenUnit),
              cost,
            }}
            components={{ b: <b /> }}
          />
        )
    } else if (last30Tokens === 0) {
      foot = t('tabs.noRecentUsage')
    } else if (last30Cost) {
      foot = (
        <Trans
          t={t}
          i18nKey="tabs.last30Cost"
          values={{ tokens: tokens(last30Tokens, tokenUnit), cost: last30Cost }}
          components={{ b: <b /> }}
        />
      )
    } else {
      foot = (
        <Trans
          t={t}
          i18nKey="tabs.last30"
          values={{ tokens: tokens(last30Tokens, tokenUnit) }}
          components={{ b: <b /> }}
        />
      )
    }
    viz = <Bars values={tile.days.map((day) => day.tokens)} reading={reading} />
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      role="tab"
      id={id}
      aria-selected={selected}
      aria-controls={panelId}
      tabIndex={selected ? 0 : -1}
      className="k-u-tile"
      onClick={() => onSwitch('usage')}
      onKeyDown={(event) => tabKey(event, 'usage', onSwitch)}
    >
      <span className="k-u-tile__txt">
        <span className="k-u-tile__head">
          <Icon icon={ChartLineData01Icon} size={15} />
          <b>{t('tabs.usage')}</b>
          {!selected && (
            <span className="k-u-tile__go">
              <Icon icon={ArrowRight01Icon} size={14} />
            </span>
          )}
        </span>
        <span className="k-u-tile__num k-num">{num}</span>
        <span className="k-u-tile__foot">{foot}</span>
      </span>
      <span className="k-u-tile__viz">{viz}</span>
    </button>
  )
}

function QuotaSummaryTile({
  cards,
  counts,
  summary,
  now,
  balance,
  balanceNote,
  balanceWord,
  keysOnly,
  filtered,
  selected,
  id,
  panelId,
  buttonRef,
  onSwitch,
}: Tab & {
  cards: readonly QuotaCardModel[]
  counts: Board['counts']
  summary: QuotaTileSummary
  now: number
  balance: string | null
  balanceNote: string | null
  balanceWord: string
  keysOnly: boolean
  filtered: boolean
}) {
  const { t: y } = useTranslation('yuyu')
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => tabKey(event, 'quota', onSwitch)
  const { t } = useTranslation('usage')
  const view = useLimitView()
  const [readKey, setReadKey] = useState<string | null>(null)
  const shown = balance !== null ? [] : cards.slice(0, MAX_TILE_RINGS)
  const extra = cards.length - shown.length
  // One account has its windows beside its ring already.
  const alone = shown.length === 1 ? shown[0]! : null
  const read = alone ? undefined : shown.find((item) => item.key === readKey)

  let num: ReactNode
  let foot: ReactNode
  let viz: ReactNode

  if (balance !== null) {
    num = balance ? (
      <span title={balance}>{balance}</span>
    ) : (
      <span className="k-u-tile__word">{balanceWord}</span>
    )
    foot = balanceNote
  } else if (filtered && !cards.length) {
    num = (
      <span className="k-u-tile__word" data-muted="">
        {y('usagePage.none')}
      </span>
    )
    foot = t('limits.accounts', { count: 0 })
  } else if (summary.kind === 'none') {
    num = (
      <span className="k-u-tile__word" data-muted="">
        {t('quota.tile.none')}
      </span>
    )
    foot = t('quota.tile.noneFoot')
    viz = (
      <span aria-hidden className="k-u-ring">
        <span className="k-u-ring__dial" data-empty="" />
      </span>
    )
  } else if (summary.kind === 'loading') {
    num = <span aria-hidden className="k-u-tile__sknum" />
    foot = <span aria-hidden className="k-u-tile__skfoot" />
    const slots = Math.min(summary.count, MAX_TILE_RINGS)
    viz = (
      <span aria-hidden className="k-u-rings">
        {Array.from({ length: slots }, (_, i) => (
          <span key={i} className="k-u-ring">
            <span className="k-u-ring__dial" data-skeleton="" />
          </span>
        ))}
      </span>
    )
  } else {
    const resetShort =
      summary.kind !== 'attention' && summary.nextResetAt
        ? planResetShort(summary.nextResetAt, now)
        : null
    if (summary.kind === 'attention') {
      num = (
        <>
          <span data-tone={summary.stopped ? 'bad' : 'warn'}>{counts.need}</span>
          <em>{t('subscription.attention', { count: counts.need })}</em>
        </>
      )
      foot = (
        <Trans
          t={t}
          i18nKey="subscription.counts"
          values={{ ...summary }}
          components={{ b: <b /> }}
        />
      )
    } else {
      const n = counts.used || counts.early
      if (n) {
        num = (
          <>
            <span data-tone={counts.used ? 'bad' : 'warn'}>{n}</span>
            <em>{counts.used ? t('limits.reached') : y('usagePage.early')}</em>
          </>
        )
      } else {
        num = (
          <span className="k-u-tile__word">
            {counts.blank === cards.length ? y('usagePage.blank') : t('quota.tile.ok')}
          </span>
        )
      }
      const tightest = !n && summary.kind === 'ok' ? summary.tightestPercent : null
      foot = (
        <>
          {tightest !== null && (
            <Trans
              t={t}
              i18nKey="quota.tile.tightest"
              values={{ percent: tightest }}
              components={{ b: <b /> }}
            />
          )}
          {tightest !== null && resetShort && ' · '}
          {resetShort && (
            <Trans
              t={t}
              i18nKey="quota.tile.nextReset"
              values={{ time: resetShort }}
              components={{ b: <b /> }}
            />
          )}
          {tightest === null && !resetShort && t('limits.accounts', { count: cards.length })}
        </>
      )
    }

    viz = (
      <span
        aria-hidden
        className="k-u-rings"
        data-reading={read ? '' : undefined}
        onPointerLeave={() => setReadKey(null)}
      >
        {shown.map((item) => (
          <AccountRing
            key={item.key}
            model={item}
            view={view}
            on={item === read}
            onRead={() => setReadKey(item.key)}
          />
        ))}
        {extra > 0 && (
          <span className="k-u-ring" onPointerEnter={() => setReadKey(null)}>
            <span className="k-u-ring__dial" data-more="">
              +{extra}
            </span>
            <b>{t('quota.tile.more')}</b>
          </span>
        )}
      </span>
    )
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      role="tab"
      id={id}
      aria-selected={selected}
      aria-controls={panelId}
      tabIndex={selected ? 0 : -1}
      className="k-u-tile k-u-tile--quota"
      data-alone={alone ? '' : undefined}
      data-balance={balance !== null ? '' : undefined}
      onClick={() => onSwitch('quota')}
      aria-live={SUBSCRIPTION_ACCOUNTS ? 'polite' : undefined}
      onBlur={SUBSCRIPTION_ACCOUNTS ? () => setReadKey(null) : undefined}
      onKeyDown={
        SUBSCRIPTION_ACCOUNTS && shown.length > 1
          ? (event) => {
              if (event.key === 'Escape') setReadKey(null)
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return onKeyDown(event)
              event.preventDefault()
              const index = read ? shown.indexOf(read) : -1
              const next =
                event.key === 'ArrowDown' ? index + 1 : index < 0 ? shown.length - 1 : index - 1
              setReadKey(shown[next]?.key ?? null)
            }
          : onKeyDown
      }
    >
      {SUBSCRIPTION_ACCOUNTS && shown.length > 1 && (
        <span className="sr-only">{t('subscription.ringHint')}</span>
      )}
      {read ? (
        <span className="k-u-tile__txt">
          <span className="k-u-tile__head k-u-who">
            <AccountMark card={read.card} size={15} />
            <b>{read.name}</b>
            {read.tier && <span>{read.tier}</span>}
          </span>
          <AccountWindows model={read} view={view} now={now} />
        </span>
      ) : (
        <span className="k-u-tile__txt">
          <span className="k-u-tile__head">
            <Icon icon={DashboardSpeed02Icon} size={15} />
            <b>
              {balance !== null && keysOnly
                ? y('usagePage.keys')
                : t(balance !== null ? 'limits.balance' : 'quota.title')}
            </b>
            {!selected && (
              <span className="k-u-tile__go">
                <Icon icon={ArrowRight01Icon} size={14} />
              </span>
            )}
          </span>
          <span className="k-u-tile__num k-num">{num}</span>
          <span className="k-u-tile__foot">{foot}</span>
        </span>
      )}
      {alone && summary.kind !== 'loading' && (
        <span className="k-u-tile__alone">
          <span className="k-u-who">
            <b>{alone.name}</b>
            {alone.tier && <span>{alone.tier}</span>}
          </span>
          <AccountWindows model={alone} view={view} now={now} />
        </span>
      )}
      <span className="k-u-tile__viz">{viz}</span>
    </button>
  )
}
/** An account in the Quota summary tile: its circles around its agent's icon, its fullest window. */
function AccountRing({
  model,
  view,
  on,
  onRead,
}: {
  model: QuotaCardModel
  view: LimitView
  on: boolean
  onRead: () => void
}) {
  const { t } = useTranslation('usage')
  const { card, main } = model
  const blocked =
    model.attention === 'stopped' || model.attention === 'login' ? model.attention : null
  const { circles, percent } = useMemo(() => compactDial(main, view), [main, view])
  return (
    <span
      className="k-u-ring"
      data-blocked={blocked ?? undefined}
      data-on={on || undefined}
      onPointerEnter={onRead}
    >
      <span
        className="k-u-ring__dial"
        data-skeleton={circles.length === 0 && card.state === 'reading' ? '' : undefined}
        data-empty={circles.length === 0 && card.state !== 'reading' ? '' : undefined}
      >
        {circles.length > 0 && (
          <PlanRings rings={circles} size={44} stroke={3.2} gap={1.8} track="neutral" />
        )}
        <AccountMark card={card} size={16} />
      </span>
      <b className="k-num">
        {blocked
          ? t(blocked === 'stopped' ? 'subscription.stopped' : 'subscription.login')
          : percent}
      </b>
    </span>
  )
}

/** An account's windows in the tile, a line each: how much is used and what comes next. */
function AccountWindows({
  model,
  view,
  now,
}: {
  model: QuotaCardModel
  view: LimitView
  now: number
}) {
  const { t } = useTranslation('usage')
  const { card, groups } = model
  if (model.attention === 'stopped' || model.attention === 'login') {
    return (
      <span className="k-u-wins__note">
        {t(model.attention === 'stopped' ? 'subscription.stopHint' : 'subscription.loginHint')}
      </span>
    )
  }
  const failure = card.state === 'failed' ? formatCardFailure(card, t) : null
  const items = groups.flatMap((group) => group.items.map((item) => ({ item, group })))
  const wallets = card.totals?.length ? card.totals : (card.balances ?? [])
  if (items.length === 0) {
    if (!failure && wallets.length > 0) {
      return (
        <span className="k-u-wins__note">
          {t('limits.balance')}{' '}
          <span className="k-num">
            {wallets
              .map((w) => planBalance(w.amount, w.currency, formatUnit(w.currency, t)))
              .join(' · ')}
          </span>
        </span>
      )
    }
    return (
      <span className="k-u-wins__note" data-tone={failure ? 'bad' : undefined}>
        {failure
          ? failure.summary
          : t(card.state === 'reading' ? 'limits.readingShort' : 'limits.notYet')}
      </span>
    )
  }
  const lines = failure ? TILE_LINES - 1 : TILE_LINES
  const listed =
    items.length > lines
      ? [...items].sort((a, b) => b.item.percent - a.item.percent).slice(0, lines - 1)
      : items
  return (
    <span className="k-u-wins">
      {listed.map(({ item, group }) => {
        const length = limitLength(item.ring.limit)
        const status = tileStatus(item, now, t)
        return (
          <Fragment key={item.ring.limit.window}>
            <span className="k-u-wins__name">
              {group.kind === 'overage' ? (
                <i>{t('limits.extraUsage')}</i>
              ) : (
                <>
                  {group.name && <i>{group.name}</i>} {length}
                </>
              )}
            </span>
            <b className="k-num">{shownPercent(item.percent, view)}%</b>
            <em data-tone={status.tone || undefined}>{status.text}</em>
          </Fragment>
        )
      })}
      {listed.length < items.length && (
        <span className="k-u-wins__line">
          {t('quota.tile.moreWindows', { count: items.length - listed.length })}
        </span>
      )}
      {failure && (
        <span className="k-u-wins__line" data-tone="bad">
          {failure.summary}
        </span>
      )}
    </span>
  )
}

/** `formatRowStatus` for the tile, which has room for a time in one unit: "5h", "3d". */
function tileStatus(
  item: QuotaWindowItem,
  now: number,
  t: TFunction<'usage'>,
): ReturnType<typeof formatRowStatus> {
  const { status } = item.analysis
  const ahead = (at: number): number => {
    const unit = at - now >= DAY ? DAY : at - now >= HOUR ? HOUR : 60_000
    return Math.max(1, Math.round((at - now) / unit)) * unit
  }
  if (status.kind === 'paceOut') {
    const time = countdown(ahead(status.outAt))
    if (time) return { text: t('quota.tile.outIn', { time }), tone: status.tone }
  } else if (status.kind === 'reset') {
    return { text: planReset(now + ahead(status.resetsAt), now) ?? '', tone: '' }
  } else if (status.kind === 'recover' && status.resetsAt !== null) {
    const time = countdown(ahead(status.resetsAt))
    if (time) return { text: t('limits.recoverIn', { time }), tone: 'bad' }
  }
  return formatRowStatus(item, now, t)
}
