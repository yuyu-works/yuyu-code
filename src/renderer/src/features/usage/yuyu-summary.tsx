import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { count, states, resetRows, dueRows } from '@shared/yuyu/usage-accounts'
import { LimitViewSwitch } from '@renderer/components/plan-limit-view'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import { shownPercent } from '@renderer/lib/plan-limit'
import { limitLength, monthDay } from '@renderer/lib/format'
import { AGENT_NAMES } from '@renderer/stores/agents'
import { AccountMark } from './plan-window-rows'
import { countdown } from '@renderer/features/sidebar/plan-usage'
import { useLabels, ordinal, type Account } from './yuyu-board'
import { AccountGrid, Legend } from './yuyu-grid'
import { Mini, StatisticsCard } from './yuyu-dials'
import { viewAccount } from './yuyu-names'
type Props = { items: Account[]; now: number; onSlot: (slot: number) => void }
const slots = [
  'usagePage.slot0',
  'usagePage.slot1',
  'usagePage.slot2',
  'usagePage.slot3',
  'usagePage.slot4',
  'usagePage.slot5',
] as const
const dues = [
  'usagePage.due0',
  'usagePage.due1',
  'usagePage.due2',
  'usagePage.due3',
  'usagePage.due4',
  'usagePage.due5',
] as const
export function Slot({ slot }: { slot: number }) {
  const { t } = useTranslation('yuyu')
  return t(slots[slot]!)
}
export function Summary({ items, stats = false }: { items: Account[]; stats?: boolean }) {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  const labels = useLabels()
  const counts = count(items)
  const pending = items.filter((a) => a.state === 'reading').length
  const summary = states
    .filter((k) => counts[k] > 0)
    .map((k) => y('usagePage.summary', { n: counts[k], label: labels[k] }))
    .join(' · ')
  const accounts = t('limits.accounts', { count: items.length })
  return (
    <header className="y-heading">
      <h2>{stats ? t('limits.title') : accounts}</h2>
      <span className="y-meta">
        {[
          stats && accounts,
          summary,
          pending && y('usagePage.progress', { n: items.length - pending, total: items.length }),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {stats && items.length >= 17 ? (
        <Legend />
      ) : (
        <span className="y-track-key">{t('limits.passedKey')}</span>
      )}
      {stats && <LimitViewSwitch />}
    </header>
  )
}

function Soon({ items, now, stats }: { items: Account[]; now: number; stats: boolean }) {
  const view = useLimitView()
  const { t } = useTranslation('usage')
  const rows = items
    .flatMap((a) => {
      const next = a.model.windows
        .filter((w) => w.resetsAt !== null && w.resetsAt > now && w.resetsAt <= now + 7 * 86400000)
        .sort((x, y) => x.resetsAt! - y.resetsAt!)[0]
      return next ? [{ a, next }] : []
    })
    .sort((x, y) => x.next.resetsAt! - y.next.resetsAt!)
    .slice(0, stats ? (items.length >= 4 ? 6 : 5) : 16)
  if (!rows.length) return <p>{t('limits.resets.none')}</p>
  return (
    <div className="y-times" data-stats={stats || undefined}>
      {rows.map(({ a, next }) => (
        <button type="button" key={a.id} onClick={() => viewAccount(a.model.card)}>
          <span data-level={next.analysis.reached && !next.analysis.covered ? 'bad' : undefined}>
            {countdown(next.resetsAt! - now)}
          </span>
          <AccountMark card={a.model.card} size={14} />
          <b className="y-window" title={a.model.name}>
            <span>{a.model.name}</span> <small>· {limitLength(next.ring.limit)}</small>
          </b>
          {stats && (
            <strong className="y-usage-number" data-level={next.analysis.ringLevel}>
              {next.analysis.reached ? t('limits.reached') : `${shownPercent(next.percent, view)}%`}
            </strong>
          )}
        </button>
      ))}
    </div>
  )
}
export function Side({ items, now, onSlot, stats = false }: Props & { stats?: boolean }) {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  const grouped = items.length >= 17
  const totals = useMemo(
    () => (grouped ? resetRows(items, now, ordinal) : []),
    [grouped, items, now],
  )
  const due = useMemo(() => (!stats && items.length > 24 ? dueRows(items) : []), [stats, items])
  const dated =
    !stats && !due.length
      ? items
          .filter((a) => a.days !== null || a.attention === 'stopped')
          .sort((a, b) => (a.days ?? -Infinity) - (b.days ?? -Infinity))
      : []
  const marks = new Map(items.map((a) => [a.agent, a.model.card]))
  return (
    <aside className="y-side">
      <section className="k-u-card">
        <header className="k-u-card__head">
          <h3>{t('limits.resets.title')}</h3>
          <small>
            {grouped
              ? y('usagePage.usedCount', { count: totals.reduce((sum, row) => sum + row.total, 0) })
              : t('limits.resets.next')}
          </small>
        </header>
        {!grouped ? (
          <Soon items={items} now={now} stats={stats} />
        ) : (
          <div className="y-timeline y-reset-slots">
            {totals.map((row, i) => {
              const kinds = Object.entries(row.by)
                .map(([agent, n]) => {
                  const card = marks.get(agent)!
                  return { agent, n, card, name: AGENT_NAMES[card.harnessId] ?? agent }
                })
                .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
              const more = kinds.slice(3).reduce((sum, kind) => sum + kind.n, 0)
              const detail = kinds.map(({ name, n }) => name + ' ' + n).join(' · ')
              return (
                <button
                  type="button"
                  key={i}
                  className="y-slot"
                  title={detail || undefined}
                  disabled={!row.total}
                  onClick={() => onSlot(i)}
                >
                  <span>
                    <Slot slot={i} />
                  </span>
                  <span className="y-kinds">
                    {kinds.slice(0, 3).map(({ agent, n, card }) => (
                      <span key={agent} className="y-usage-number">
                        <AccountMark card={card} size={14} />
                        {n}
                      </span>
                    ))}
                    {more > 0 && <span className="y-usage-number">+{more}</span>}
                  </span>
                  <b className="y-usage-number">
                    {row.total ? y('usagePage.groupCount', { count: row.total }) : '—'}
                  </b>
                </button>
              )
            })}
          </div>
        )}
      </section>
      {!!(due.length || dated.length) && (
        <section className="k-u-card">
          <header className="k-u-card__head">
            <h3>{y('usagePage.date')}</h3>
            <small>{y(due.length ? 'usagePage.renewals' : 'usagePage.byDate')}</small>
          </header>
          <div className="y-timeline">
            {due.map((n, i) => (
              <div className="y-slot" data-level={i === 0 ? 'bad' : undefined} key={i}>
                <span>{y(dues[i]!)}</span>
                <span className="y-track">
                  <i style={{ width: (n / Math.max(...due)) * 100 + '%' }} />
                </span>
                <b className="y-usage-number">
                  {n ? y('usagePage.groupCount', { count: n }) : '—'}
                </b>
              </div>
            ))}
          </div>
          <div className="y-times" data-dates="">
            {dated.map(({ model: { card, expiresOn }, id, attention, days }) => {
              const date = card.accountPlan?.subscription?.date
              const day = expiresOn ? monthDay(new Date(expiresOn + 'T12:00:00').getTime()) : '—'
              return (
                <button key={id} type="button" onClick={() => viewAccount(card)}>
                  <span>
                    {date?.source === 'estimated' ? t('subscription.estimate', { date: day }) : day}
                  </span>
                  <AccountMark card={card} size={14} />
                  <b title={card.name}>{card.name}</b>
                  <span
                    data-level={attention === 'stopped' ? 'bad' : attention ? 'warn' : undefined}
                  >
                    {attention === 'stopped'
                      ? t('subscription.stopped')
                      : days !== null && days > 0
                        ? t('subscription.left', { count: days })
                        : ''}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}
    </aside>
  )
}

export const StatisticsPlans = memo(function StatisticsPlans({ items, now, onSlot }: Props) {
  if (!items.length) return null
  return (
    <section className="y-stats">
      <Summary items={items} stats />
      <div className="y-columns">
        {items.length >= 17 ? (
          <AccountGrid items={items} now={now} />
        ) : items.length > 3 ? (
          <div className="k-u-card y-minis">
            {items.map((a) => (
              <Mini key={a.id} a={a} now={now} />
            ))}
          </div>
        ) : (
          <div className="y-few">
            {items.map((a) => (
              <StatisticsCard key={a.id} a={a} now={now} />
            ))}
          </div>
        )}
        <Side items={items} now={now} onSlot={onSlot} stats />
      </div>
    </section>
  )
})
