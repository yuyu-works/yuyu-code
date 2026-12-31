import { useTranslation } from 'react-i18next'
import { localDay } from '@shared/remote/relay-report'
import { dialWindows, kindOf, line, lead } from '@shared/yuyu/usage-accounts'
import { PlanRings } from '@renderer/components/plan-rings'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import { shownPercent } from '@renderer/lib/plan-limit'
import { limitLength, monthDay, longAgo } from '@renderer/lib/format'
import { useHostName } from '@renderer/stores/window-host'
import { HoverCard, HoverCardTrigger, HoverCardContent } from '@renderer/components/ui/hover-card'
import { AccountMark, QuotaBarRow, RemainingOnlyRow } from './plan-window-rows'
import { momentText } from './plan-window-format'
import { ringStroke } from './plan-cards'
import type { WindowChoice } from './model'
import type { Account } from './yuyu-board'
import { compactDial } from './yuyu-rings'
import { countdown } from '@renderer/features/sidebar/plan-usage'
import { viewAccount } from './yuyu-names'

type Props = { a: Account; now: number }
export function Attention({ a }: { a: Account }) {
  const { t } = useTranslation('usage')
  if (!a.attention) return null
  const label =
    a.attention === 'stopped'
      ? t('subscription.stopped')
      : a.attention === 'login'
        ? t('subscription.loginLabel')
        : a.days
          ? t('subscription.soon', { count: a.days })
          : t('subscription.today')
  return (
    <span className="y-tag" data-level={a.attention === 'soon' ? 'warn' : 'bad'} title={label}>
      {label}
    </span>
  )
}
export function ResetText({ a, now }: Props) {
  const { t } = useTranslation('yuyu')
  const status = line(a)
  const time = status.at === null ? null : countdown(status.at - now)
  const until =
    time && status.at !== null && status.at - now < 3600000
      ? t('usagePage.minutes', { count: Math.max(1, Math.floor((status.at - now) / 60000)) })
      : time
  return (
    <span
      className="y-when"
      title={status.at === null ? undefined : momentText(status.at, now)}
      data-level={
        status.kind === 'back'
          ? 'bad'
          : status.kind === 'early' || status.kind === 'covered'
            ? 'warn'
            : undefined
      }
    >
      {status.kind === 'covered'
        ? t('usagePage.covered')
        : !until
          ? '—'
          : t(status.kind === 'early' ? 'usagePage.outIn' : 'usagePage.after', { time: until })}
    </span>
  )
}
export function Dial({
  a,
  now,
  onOpen,
  dragging = false,
  preview = false,
  failure,
}: Props & {
  onOpen?: (w: WindowChoice) => void
  dragging?: boolean
  preview?: boolean
  failure?: string
}) {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  const view = useLimitView()
  const { model } = a
  const { card } = model
  const blocked = a.attention === 'login' || a.attention === 'stopped'
  const all = blocked ? [] : dialWindows(a)
  const windows = all.slice(0, 3)
  const rings = windows
    .map(({ w }) => ({
      id: w.item.ring.limit.window,
      level: w.item.analysis.ringLevel,
      percent: shownPercent(w.percent, view),
      passed: w.item.analysis.showTimeGone ? w.item.analysis.passed : null,
    }))
    .reverse()
  return (
    <div className="y-dial" data-faded={card.state === 'failed' || undefined}>
      <PlanRings
        size={80}
        rings={rings.length ? rings : [{ id: 'empty', percent: 0, level: 'ok' }]}
        track={rings.length ? 'tint' : 'neutral'}
        {...ringStroke(rings.length, 80)}
      />
      <div className="y-lines">
        {blocked ? (
          <span>{y(a.attention === 'login' ? 'usagePage.loginHint' : 'usagePage.stopHint')}</span>
        ) : windows.length ? (
          windows.map(({ w, label }) => (
            <QuotaBarRow
              compact
              key={w.item.ring.limit.window}
              label={label}
              groupName={null}
              item={w.item}
              card={card}
              now={now}
              dragging={dragging}
              onOpen={onOpen}
            />
          ))
        ) : card.unmeasured?.length ? (
          <RemainingOnlyRow limit={card.unmeasured[0]!} />
        ) : (
          <span>
            {failure ??
              t(
                card.state === 'failed'
                  ? 'limits.failedNote'
                  : card.state === 'reading'
                    ? 'limits.reading'
                    : card.noPlanUsage
                      ? 'quota.noPlanUsage'
                      : 'limits.notYet',
              )}
          </span>
        )}
        {all.length > 3 && <small>{y('usagePage.extra', { n: all.length - 3 })}</small>}
        {preview && !blocked && card.state === 'failed' && card.readAt && (
          <small>{t('limits.lastRead', { ago: longAgo(card.readAt, now) })}</small>
        )}
      </div>
    </div>
  )
}

export function RowBars({
  a,
  now,
  onOpen,
  dragging,
  failure,
}: Props & { onOpen?: (w: WindowChoice) => void; dragging: boolean; failure?: string }) {
  const main = lead(a).sort((x, y) => (y.minutes ?? 0) - (x.minutes ?? 0))
  const { card } = a.model
  const slots = main.length === 1 && main[0]?.minutes === 300 ? [null, main[0]] : [main[0], main[1]]
  return (
    <>
      {slots.map((w, i) => (
        <div className="y-bar" key={i} data-faded={a.state === 'failed' || undefined}>
          {w ? (
            <QuotaBarRow
              compact
              card={card}
              item={w.item}
              now={now}
              groupName={null}
              dragging={dragging}
              onOpen={onOpen}
            />
          ) : !i && card.unmeasured?.[0] ? (
            <RemainingOnlyRow limit={card.unmeasured[0]} />
          ) : a.state === 'reading' ? (
            <span className="k-u-qbar" aria-busy />
          ) : (
            '—'
          )}
        </div>
      ))}
      {failure ? (
        <span className="y-when y-failure" title={failure}>
          {failure}
        </span>
      ) : (
        <ResetText a={a} now={now} />
      )}
    </>
  )
}

export function StatisticsCard({ a, now }: Props) {
  const { t } = useTranslation('usage')
  const { card, windows } = a.model
  const next = windows
    .filter((w) => w.resetsAt !== null && w.resetsAt > now)
    .sort((x, y) => x.resetsAt! - y.resetsAt!)[0]
  return (
    <div className="k-u-card y-plan">
      <header>
        <HoverCard>
          <HoverCardTrigger
            render={<button type="button" className="y-name" onClick={() => viewAccount(card)} />}
          >
            <AccountMark card={card} size={19} />
            <b>{card.name}</b>
          </HoverCardTrigger>
          <HoverCardContent className="y-float">
            <Preview a={a} now={now} />
          </HoverCardContent>
        </HoverCard>
        {a.attention ? (
          <Attention a={a} />
        ) : (
          card.tier && <span className="k-u-qtier">{card.tier}</span>
        )}
      </header>
      <Dial
        a={a}
        now={now}
        onOpen={card.externalSource ? undefined : (window) => viewAccount(card, window)}
      />
      {next && (
        <div className="y-end">
          <span>
            {t('limits.nextReset', {
              window: limitLength(next.ring.limit),
              time: countdown(next.resetsAt! - now),
            })}
          </span>
        </div>
      )}
    </div>
  )
}

export function Preview({ a, now }: Props) {
  const { t: y } = useTranslation('yuyu')
  const { t } = useTranslation('usage')
  const host = useHostName()
  const { card } = a.model
  const sub = card.accountPlan?.subscription
  const date = sub?.date
  const dateLabel = date
    ? date.source === 'estimated'
      ? sub.renews
        ? 'subscription.estimateRenewal'
        : 'subscription.estimateExpiry'
      : date.day < localDay(now)
        ? 'subscription.passed'
        : sub.renews
          ? 'subscription.renewal'
          : 'subscription.expiry'
    : null
  const footer = sub?.stopped
    ? y('usagePage.stoppedOn', { date: monthDay(sub.stopped.at) })
    : a.attention === 'login'
      ? card.readAt
        ? y('usagePage.lastRead', { ago: longAgo(card.readAt, now) })
        : '—'
      : date && dateLabel
        ? t(dateLabel, { date: monthDay(new Date(date.day + 'T12:00:00').getTime()) })
        : null
  return (
    <div className="y-plan y-preview">
      <header>
        <AccountMark card={card} size={19} />
        <b>{card.name}</b>
        {a.attention ? (
          <Attention a={a} />
        ) : (
          card.tier && <span className="k-u-qtier">{card.tier}</span>
        )}
      </header>
      <Dial a={a} now={now} preview />
      <small>{[...new Set(card.places.map((p) => host(p.hostId)))].join(' · ')}</small>
      {(footer || card.places.length > 0) && (
        <div className="y-end">
          {footer && <span>{footer}</span>}
          {!card.externalSource && card.places.length > 0 && (
            <button type="button" onClick={() => viewAccount(card)}>
              {t('quota.viewAccountUsage')} ›
            </button>
          )}
        </div>
      )}
    </div>
  )
}
export function Mini({ a, now }: Props) {
  const { t } = useTranslation('usage')
  const view = useLimitView()
  const { card } = a.model
  const dial = compactDial(a.model.windows, view)
  const kind = kindOf(a)
  const blocked = a.attention === 'stopped' || a.attention === 'login'
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={65}
        render={<button type="button" className="y-mini" onClick={() => viewAccount(card)} />}
      >
        <span>
          <PlanRings
            size={50}
            stroke={4}
            gap={2}
            rings={
              blocked || !dial.circles.length
                ? [{ id: 'empty', percent: 0, level: 'ok' }]
                : dial.circles
            }
            track={blocked ? 'neutral' : 'tint'}
          />
          <AccountMark card={card} size={19} />
        </span>
        <b>{card.name}</b>
        {a.attention ? (
          <Attention a={a} />
        ) : (
          <strong
            className="y-usage-number"
            data-level={kind === 'used' ? 'bad' : kind === 'early' ? 'warn' : undefined}
          >
            {kind === 'used' ? t('limits.reached') : dial.percent}
          </strong>
        )}
      </HoverCardTrigger>
      <HoverCardContent className="y-float">
        <Preview a={a} now={now} />
      </HoverCardContent>
    </HoverCard>
  )
}
