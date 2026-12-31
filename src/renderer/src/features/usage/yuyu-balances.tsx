import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { money, balanceRank } from '@shared/yuyu/usage-accounts'
import { ProviderMark } from '@renderer/components/providers/provider-mark'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { PlanRings } from '@renderer/components/plan-rings'
import { openHostSettingsItem } from '@renderer/features/settings/host-sections'
import { hostAt } from '@renderer/lib/host'
import { balanceLabel, longAgo, monthDay } from '@renderer/lib/format'
import { currentLocale } from '@renderer/lib/i18n'
import { syncHostModelProviderBalance } from '@renderer/stores/agent-providers'
import { useHostName } from '@renderer/stores/window-host'
import { setUsageView, useUsageStore } from '@renderer/stores/usage'
import type { PlanQuotaState } from './use-plan-quota'
import type { Wallet, Wallets } from './yuyu-money'
import './yuyu-balances.css'

function amount(n: number, currency: string) {
  if (currency === 'CNY' || currency === 'USD')
    return (currency === 'CNY' ? '¥' : '$') + n.toFixed(2)
  return (
    n.toLocaleString(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
    ' ' +
    currency
  )
}
function settings(w: Wallet) {
  if (w.provider) openHostSettingsItem(w.hostId, 'providers', w.provider.id)
  else if (w.card) openHostSettingsItem(w.hostId, 'agents', w.card.agentId)
}
async function site(w: Wallet) {
  const id = w.provider?.presetId
  if (id) {
    try {
      const { useProvidersStore } = await import('@renderer/stores/providers')
      const presets =
        useProvidersStore.getState().byHost[w.hostId ?? '']?.presets ??
        (await hostAt(w.hostId, 'providers.presets', undefined))
      const preset = presets.presets.find((p) => p.id === id)
      const url = preset?.dashboardUrl || preset?.keyUrl
      if (url) {
        const { openExternalUrl } = await import('@renderer/features/settings/providers/helpers')
        openExternalUrl(url)
        return
      }
    } catch {
      // Older computers may only expose provider settings.
    }
  }
  settings(w)
}

function Brand({ w }: { w: Wallet }) {
  const host = useHostName()
  return (
    <button
      type="button"
      className="y-name"
      title={w.name + ' · ' + host(w.hostId)}
      onClick={() => settings(w)}
    >
      <ProviderMark
        id={w.provider?.id}
        presetId={w.provider?.presetId}
        icon={w.provider?.icon}
        name={w.name}
        size={18}
      />
      <b>{w.name}</b>
      {w.showHost && <small className="y-wallet-host">{host(w.hostId)}</small>}
    </button>
  )
}
function Figure({ w }: { w: Wallet }) {
  const { t } = useTranslation('yuyu')
  const { t: u } = useTranslation('usage')
  const m = money(w)
  const value =
    m.kind === 'quota'
      ? amount(m.left, m.currency)
      : m.kind === 'amount' || m.kind === 'out'
        ? amount(m.amount, m.currency)
        : m.kind === 'failed' && m.old !== null
          ? amount(m.old, m.currency)
          : null
  return (
    <strong
      className={value ? 'y-usage-number' : undefined}
      data-level={
        balanceRank(m) < 2
          ? 'bad'
          : m.kind === 'failed'
            ? 'faded'
            : m.kind === 'quota'
              ? m.tone
              : undefined
      }
    >
      {value ??
        (m.kind === 'unlimited'
          ? t('usagePage.unlimited')
          : m.kind === 'key'
            ? t('usagePage.invalid')
            : m.kind === 'unread'
              ? u('limits.reading')
              : t('usagePage.failed'))}
    </strong>
  )
}
function WalletCard({ w, quota }: { w: Wallet; quota: PlanQuotaState }) {
  const { t } = useTranslation('yuyu')
  const { t: u } = useTranslation('usage')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const retry = async () => {
    if (w.card) {
      quota.retryCard(w.card.key, w.card.failureTarget)
      return
    }
    if (!w.provider || busy) return
    setBusy(true)
    setError(false)
    try {
      const providerId = w.provider.id
      const balance = await hostAt(w.hostId, 'providers.refreshBalance', { providerId })
      syncHostModelProviderBalance(w.hostId, providerId, balance)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const m = money(w)
  const out = balanceRank(m) === 0
  const parts = w.balance?.parts?.filter((p) => p.kind !== 'remaining') ?? []
  const summary =
    m.kind === 'key'
      ? t('usagePage.invalidHint', { name: w.name })
      : out
        ? t('usagePage.out')
        : m.kind === 'unlimited'
          ? t('usagePage.uncapped')
          : m.kind === 'amount' && !parts.length
            ? t('usagePage.remaining')
            : null
  return (
    <article className="k-u-card y-wallet">
      <Brand w={w} />
      {m.kind === 'quota' ? (
        <div className="y-cap">
          <PlanRings
            size={80}
            stroke={6}
            gap={2}
            rings={[{ id: w.id, level: m.tone, percent: m.percent }]}
          />
          <dl>
            <dt>{u('quota.tip.used')}</dt>
            <dd className="y-usage-number" data-level={m.tone}>
              {m.percent}%
            </dd>
            <dt>{t('usagePage.cap')}</dt>
            <dd className="y-usage-number">{amount(m.limit, m.currency)}</dd>
            <dt>{u('quota.tip.left')}</dt>
            <dd className="y-usage-number">{amount(m.left, m.currency)}</dd>
          </dl>
        </div>
      ) : (
        <div className="y-sum">
          <Figure w={w} />
          {summary ? (
            <small>{summary}</small>
          ) : (
            <div data-level={m.kind === 'failed' ? 'faded' : undefined}>
              {parts.map((p, i) => (
                <dl key={i}>
                  <dt>
                    {p.kind === 'topped_up'
                      ? t('usagePage.topup')
                      : p.kind === 'granted'
                        ? t('usagePage.gift')
                        : balanceLabel(p.label ?? p.kind)}
                  </dt>
                  <dd className="y-usage-number">{amount(p.amount, p.currency)}</dd>
                </dl>
              ))}
            </div>
          )}
        </div>
      )}
      <footer>
        {m.kind === 'failed' || error ? (
          <>
            <b data-level="bad">{t('usagePage.failed')}</b>
            {m.kind === 'failed' && m.old !== null && m.at > 0 && (
              <span>{t('usagePage.old', { ago: longAgo(m.at, quota.now) })}</span>
            )}
          </>
        ) : w.agents.length > 0 ? (
          <>
            <span>{t('usagePage.agents', { count: w.agents.length })}</span>
            <span className="y-users">
              {w.agents.slice(0, 4).map((agent) => (
                <AgentMark key={agent} agent={agent} hostId={w.hostId} size={14} />
              ))}
            </span>
          </>
        ) : null}
        {out ? (
          <button type="button" className="k-u-qbtn" onClick={() => void site(w)}>
            {w.provider?.presetId ? t('usagePage.add') : u('subscription.settings')}
          </button>
        ) : m.kind === 'key' ? (
          <button className="k-u-qbtn" type="button" onClick={() => settings(w)}>
            {t('usagePage.changeKey')}
          </button>
        ) : m.kind === 'failed' || m.kind === 'unread' ? (
          <button type="button" className="k-u-qbtn" disabled={busy} onClick={() => void retry()}>
            {busy ? u('limits.reading') : u('error.retry')}
          </button>
        ) : null}
      </footer>
    </article>
  )
}

function Blind({ data }: { data: Wallets }) {
  const { t } = useTranslation('yuyu')
  const { t: u } = useTranslation('usage')
  return data.blind.length ? (
    <section className="k-u-card y-blind">
      <header className="k-u-card__head">
        <h3>{t(data.visible.length ? 'usagePage.blind' : 'usagePage.siteTitle')}</h3>
        <small>{t('usagePage.noApi')}</small>
      </header>
      {data.blind.map((w) => (
        <div key={w.id}>
          <Brand w={w} />
          <button type="button" onClick={() => void site(w)}>
            {w.provider?.presetId ? t('usagePage.checkSite') : u('subscription.settings')} ↗
          </button>
        </div>
      ))}
    </section>
  ) : null
}

function Spend({ data }: { data: Wallets }) {
  const tile = useUsageStore((s) => s.tile)
  const { t } = useTranslation('yuyu')
  const blind = !data.visible.length
  const { sums, kind } = data.totals
  const days = tile?.days ?? []
  const currencies = blind
    ? [...new Set(days.flatMap((d) => d.costs?.map((v) => v.currency) ?? []))]
    : sums.map((s) => s.currency)
  if (!currencies.length) return null
  return (
    <section className="k-u-card y-spend">
      <header className="k-u-card__head">
        <h3>
          {t(blind ? 'usagePage.lastMonth' : kind === 'keys' ? 'usagePage.keys' : 'usagePage.sum')}
        </h3>
        {!blind && <small>{t('usagePage.known')}</small>}
      </header>
      {currencies.map((currency) => {
        const values = days.map((d) => d.costs?.find((v) => v.currency === currency)?.amount)
        const peak = Math.max(0, ...values.map((v) => v ?? 0))
        const sum = (n: number) => values.slice(-n).reduce<number>((s, v) => s + (v ?? 0), 0)
        const total = blind ? sum(30) : sums.find((v) => v.currency === currency)!.amount
        return (
          <div key={currency}>
            <strong className="y-usage-number">{amount(total, currency)}</strong>
            {peak > 0 && (
              <>
                <div className="y-spark">
                  {days.map((day, i) => (
                    <i
                      key={day.day}
                      style={{ height: ((values[i] ?? 0) / peak) * 100 + '%' }}
                      title={
                        monthDay(day.day) +
                        ' · ' +
                        (values[i] === undefined ? '—' : amount(values[i]!, currency))
                      }
                    />
                  ))}
                </div>
                <small>
                  {t('usagePage.lastWeek', { amount: amount(sum(7) / 7, currency) })} ·{' '}
                  {t('usagePage.month')}
                </small>
              </>
            )}
          </div>
        )
      })}
      {blind && (
        <button type="button" onClick={() => setUsageView('usage')}>
          {t('usagePage.stats')} ›
        </button>
      )}
    </section>
  )
}

export function walletTotal(totals: Wallets['totals']) {
  return totals.sums.map((v) => amount(v.amount, v.currency)).join(' + ')
}

export function WalletStrip({ data }: { data: Wallets }) {
  const host = useHostName()
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  return (
    <section className="y-stats">
      <header className="y-heading">
        <h2>{t('limits.balance')}</h2>
        <span className="y-meta">
          {data.needs
            ? y('usagePage.attention', { n: data.needs })
            : walletTotal(data.totals) || y('usagePage.metered')}
        </span>
      </header>
      <div className="k-u-card y-wallet-strip">
        {(data.visible.length ? data.visible : data.blind).map((w) => (
          <button type="button" key={w.id} onClick={() => setUsageView('quota')}>
            <ProviderMark
              name={w.name}
              id={w.provider?.id}
              icon={w.provider?.icon}
              presetId={w.provider?.presetId}
              size={20}
            />
            <span className="y-wallet-label">
              <span>{w.name}</span>
              {w.showHost && <small className="y-wallet-host">{host(w.hostId)}</small>}
            </span>
            {data.visible.length ? <Figure w={w} /> : <small>{y('usagePage.blind')}</small>}
          </button>
        ))}
      </div>
    </section>
  )
}
export function Balances({ data, quota }: { data: Wallets; quota: PlanQuotaState }) {
  const { t } = useTranslation('yuyu')
  const { t: u } = useTranslation('usage')
  const blind = !data.visible.length
  return (
    <section className="y-wallets">
      <header className="y-heading">
        <h2>
          {data.only
            ? blind
              ? t('usagePage.metered')
              : t('usagePage.providers', { count: data.visible.length })
            : u('quota.external.kindProvider')}
        </h2>
        <span className="y-meta">
          {data.needs
            ? t('usagePage.attention', { n: data.needs })
            : !blind && t('usagePage.metered')}
        </span>
      </header>
      <div className={data.only ? 'y-columns' : undefined} data-blind={blind || undefined}>
        {blind ? (
          data.only && <Spend data={data} />
        ) : (
          <div className="y-money-cards" data-mixed={!data.only || undefined}>
            {data.visible.map((w) => (
              <WalletCard key={w.id} w={w} quota={quota} />
            ))}
          </div>
        )}
        <aside className="y-side">
          {data.only && !blind && <Spend data={data} />}
          <Blind data={data} />
        </aside>
      </div>
      {data.only && (
        <p className="k-u-qnone">{t(blind ? 'usagePage.noRead' : 'usagePage.billed')}</p>
      )}
    </section>
  )
}
