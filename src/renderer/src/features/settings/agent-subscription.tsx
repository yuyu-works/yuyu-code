import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { planAccountKeys } from '@shared/plan-accounts'
import { samePlanOwner } from '@shared/plan-subscriptions'
import { localDay } from '@shared/remote/relay-report'
import {
  affectedCounts,
  moveSubscriptionWork,
  subscriptionDetail,
  subscriptionRecheckFailed,
  subscriptionWork,
  type SubscriptionWork,
} from '@shared/subscription-detail'
import { GlideList } from '@renderer/components/glide-list'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { pickerAlternatives } from '@renderer/features/session/new-session/picker-subscription'
import { useStartModels } from '@renderer/features/session/new-session/use-start-config'
import { limitLength, monthDay, monthDayTime, limitLabel } from '@renderer/lib/format'
import { newestLimits, newestReadings } from '@renderer/lib/plan-readings'
import { clockTime, useNow } from '@renderer/lib/use-now'
import { agentsOn, listedAgents, useAgentsStore, usePlanReadings } from '@renderer/stores/agents'
import {
  getHostProviderState,
  useAgentProvidersStore,
  useHostModelProviders,
  withOfficialDisabledAgents,
} from '@renderer/stores/agent-providers'
import { useHostScope, useSettingsHostStore } from '@renderer/stores/host-scope'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { openUsageAccount, reachable, setUsageHostFilter } from '@renderer/stores/usage'
import { openUsage } from '@renderer/stores/view'
import { useHostName } from '@renderer/stores/window-host'
import { cardRings, usageCards, type UsageCard } from '../usage/plan-cards'
import { PlanWindows } from '../usage/plan-window-rows'
import {
  SubscriptionCalendar,
  SubscriptionDateText,
  SubscriptionLink,
  SubscriptionSource,
} from '../usage/subscription-controls'
import { analyzeCardModel } from '../usage/use-plan-quota'
import { SubscriptionEdits, useSubscriptionEdit } from '../usage/use-subscription-edit'
import { ColorRow } from './agent-danger'
import { percent } from './agent-helpers'
import { AgentIconRow } from './agent-icon-row'
import { CommandLine, Pill, SetButton, SettingSwitch } from './controls'
import { GroupLabel, RowFrame, RowGroup, RowText } from './rows'
import '../usage/usage.css'
import './agent-subscription.css'

type Detail = NonNullable<ReturnType<typeof subscriptionDetail>>
export interface AgentPlanView {
  detail?: Detail
  card?: UsageCard
  limits: readonly PlanLimit[]
  now: number
  offline: boolean
}

/** Use the quota page's account places, readings and date precedence, independent of its filter. */
export function AgentSubscriptionPage({
  status,
  children,
}: {
  status: AgentStatus
  children: (view: AgentPlanView) => ReactNode
}) {
  const { hostId } = useHostScope()
  const now = useNow()
  const online = useHostsStore(
    useShallow((s) =>
      otherHosts(s)
        .filter((h) => h.connection.state === 'online')
        .map((h) => h.id),
    ),
  )
  const offline = hostId !== null && !online.includes(hostId)
  const ids = useMemo(() => (offline ? [hostId] : [null, ...online]), [hostId, offline, online])
  const lists = useAgentsStore(useShallow((s) => ids.map((id) => agentsOn(s, id))))
  const configs = useAgentProvidersStore((s) => s.byHost)
  const view = useMemo(() => {
    const hosts = ids.map((id, i) => ({
      hostId: id,
      agents: withOfficialDisabledAgents(listedAgents(lists[i]!), configs, id),
    }))
    const readings = newestReadings(hosts)
    const card = usageCards(hosts, readings, {}, {}, now, true).cards.find((c) =>
      c.places.some((p) => p.agentId === status.id && p.hostId === hostId),
    )
    const detail = subscriptionDetail({ hostId, agent: status }, localDay(now), card?.accountPlan)
    return { now, offline, card, detail, limits: newestLimits(readings, status) }
  }, [ids, lists, configs, now, status, hostId, offline])
  const selection = useSettingsHostStore((s) => s)
  const scope = useMemo(
    () => ({
      hostId,
      current: () =>
        selection.hostId === hostId &&
        useSettingsHostStore.getState() === selection &&
        reachable(hostId),
    }),
    [hostId, selection],
  )
  return <SubscriptionEdits scope={scope}>{children(view)}</SubscriptionEdits>
}

export function SubscriptionBadge({ detail }: { detail: Detail }) {
  const { t } = useTranslation('usage')
  const { attention, days } = detail
  return (
    <Pill
      tone={attention === 'stopped' ? 'error' : 'attention'}
      className={attention === 'stopped' ? 'k-detail-stop' : undefined}
    >
      {attention === 'stopped'
        ? t('subscription.stopped')
        : attention === 'login'
          ? t('subscription.loginLabel')
          : days === 0
            ? t('subscription.today')
            : t('subscription.soon', { count: days })}
    </Pill>
  )
}

export function SignInLocation() {
  const { hostId } = useHostScope()
  const name = useHostName()
  const { t } = useTranslation('agents')
  return t('detail.terminalHost', { host: name(hostId) })
}

export function AccountHint() {
  const { hostId } = useHostScope()
  const name = useHostName()
  const { t } = useTranslation('agents')
  return (
    <p className="ui-sg-hint">
      {hostId === null ? t('detail.private') : t('detail.remote', { host: name(hostId) })}
    </p>
  )
}

export function LoginRecovery({
  command,
  clear,
  busy,
  agent,
}: {
  command?: string
  clear?: () => void
  busy: boolean
  agent: string
}) {
  const { t } = useTranslation('agents')
  const { hostId } = useHostScope()
  const name = useHostName()
  return (
    <>
      {command && (
        <RowFrame text={<RowText name={t('detail.terminal')} />}>
          <CommandLine command={command} />
        </RowFrame>
      )}
      {clear && (
        <RowFrame
          text={
            <RowText
              name={t('detail.stillFailed')}
              description={
                hostId === null
                  ? t('detail.clearLocal', { agent })
                  : t('detail.clearRemote', { agent, host: name(hostId) })
              }
            />
          }
        >
          <SetButton variant="destructive" disabled={busy} onClick={clear}>
            {t('detail.clear')}
          </SetButton>
        </RowFrame>
      )}
    </>
  )
}

export function SubscriptionRows({
  status,
  detail,
  now,
  offline,
}: {
  status: AgentStatus
  detail: Detail
  now: number
  offline: boolean
}) {
  const { t } = useTranslation(['usage', 'agents'])
  const { request, hostId } = useHostScope()
  const name = useHostName()
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const edit = useSubscriptionEdit(detail)
  const { subscription, days, attention } = detail
  const { date, stopped } = subscription
  const disabled = offline || edit.busy || checking
  const today = localDay(now)
  const counts = affectedCounts(subscription)
  const recheck = async () => {
    setChecking(true)
    setFailed(false)
    try {
      const method = stopped ? 'agents.refreshLimits' : 'agents.refreshAccount'
      await request(method, { agentId: status.id, force: true })
      const current = agentsOn(useAgentsStore.getState(), hostId).byId[status.id]
      setFailed(subscriptionRecheckFailed(subscription, current))
    } catch {
      setFailed(true)
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      {attention !== 'login' && (
        <div className="k-detail-date" data-tone={attention}>
          <div>
            <b className="k-num">
              {stopped ? (
                t('subscription.stoppedDate', { date: monthDay(stopped.at) })
              ) : date ? (
                <SubscriptionDateText subscription={subscription} today={today} full />
              ) : (
                t('subscription.unknown')
              )}
            </b>
            <p>
              {stopped ? (
                t('subscription.stopReason', { time: monthDayTime(stopped.at) })
              ) : !date ? (
                t('subscription.unknownHint')
              ) : detail.recheck ? (
                t('subscription.unchecked')
              ) : (
                <SubscriptionSource subscription={subscription} days={days} />
              )}
            </p>
          </div>
          <div className="k-sub-actions">
            {detail.recheck && (
              <SetButton
                variant="ghost"
                disabled={disabled}
                loading={checking}
                onClick={() => void recheck()}
              >
                {t('subscription.recheck')}
              </SetButton>
            )}
            {detail.edit && (
              <Popover
                open={open && !offline}
                onOpenChange={(next) => {
                  if (!next || !disabled) setOpen(next)
                }}
              >
                <PopoverTrigger
                  className="k-detail-calendar k-u-qbtn k-u-qbtn--lg"
                  aria-disabled={disabled}
                  disabled={offline}
                >
                  {t(date ? 'subscription.change' : 'subscription.fill')}
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="k-sub-pop"
                  aria-label={t('subscription.pick')}
                >
                  <SubscriptionCalendar
                    initial={date?.day}
                    today={today}
                    disabled={disabled}
                    onCancel={() => setOpen(false)}
                    onSave={(day) => {
                      setOpen(false)
                      edit.change({ day })
                    }}
                  />
                </PopoverContent>
              </Popover>
            )}
            {(date || stopped) && <SubscriptionLink plan={detail} primary={detail.renew} />}
          </div>
        </div>
      )}
      {failed && detail.recheck && (
        <p role="alert" className="k-sub-error">
          {t('subscription.recheckFailed', { hosts: name(hostId) })}
        </p>
      )}
      {counts.length > 0 && (
        <RowFrame
          text={
            <RowText
              name={t(stopped ? 'agents:detail.stopped' : 'agents:detail.stops')}
              description={counts
                .map(([kind, count]) => t(`agents:detail.${kind}`, { count }))
                .join(t('agents:detail.separator'))}
            />
          }
        >
          <MoveAccount status={status} now={now} offline={offline} />
        </RowFrame>
      )}
      {detail.automatic && (
        <RowFrame
          text={
            <RowText
              name={t('subscription.automatic')}
              description={t(
                subscription.renews
                  ? 'subscription.automaticHint'
                  : 'subscription.automaticOffHint',
              )}
            />
          }
        >
          <SettingSwitch
            label={t('subscription.automatic')}
            checked={subscription.renews}
            disabled={disabled}
            onChange={(renews) => edit.change({ renews })}
          />
        </RowFrame>
      )}
      {edit.failed.length > 0 && (
        <p className="k-sub-error" role="alert">
          {t('subscription.failed', {
            hosts: [...new Set(edit.failed.map(({ target }) => name(target.hostId)))].join(', '),
          })}
          <SetButton disabled={disabled || !detail.automatic} onClick={edit.retry}>
            {t('error.retry')}
          </SetButton>
        </p>
      )}
      {edit.unavailable && (
        <p className="k-sub-error" role="alert">
          {t('subscription.unavailable')}
          <SetButton
            disabled={disabled || !detail.automatic}
            onClick={() => edit.change(edit.unavailable)}
          >
            {t('error.retry')}
          </SetButton>
        </p>
      )}
    </>
  )
}

export function UsageLink({ card, offline }: { card: UsageCard; offline: boolean }) {
  const { t } = useTranslation('usage')
  return (
    <SetButton
      size="sm"
      variant="ghost"
      disabled={offline}
      onClick={() => {
        setUsageHostFilter(null)
        openUsageAccount({
          card: card.key,
          name: card.name,
          tier: card.tier,
          agentId: card.agentId,
          hostId: card.hostId,
          places: card.places,
        })
        openUsage()
      }}
    >
      {t('quota.viewAccountUsage')}
    </SetButton>
  )
}

export function DetailWindows({ view }: { view: AgentPlanView }) {
  const { t } = useTranslation('agents')
  const { card, detail, now, limits } = view
  if (detail?.attention === 'stopped' || detail?.attention === 'login') {
    const time = Math.max(0, ...limits.map((limit) => limit.observedAt))
    const usage = cardRings(limits, now)
      .map(({ limit: l }) =>
        t('detail.used', {
          window: limits.some((other) => other !== l && limitLength(other) === limitLength(l))
            ? limitLabel(l)
            : limitLength(l),
          amount: percent(l, 'used'),
        }),
      )
      .join(t('detail.separator'))
    const reason = t(detail.attention === 'login' ? 'detail.loginUsage' : 'detail.stopUsage')
    return (
      <p className="k-detail-history">
        {time > 0 && usage ? t('detail.last', { reason, time: monthDayTime(time), usage }) : reason}
      </p>
    )
  }
  return (
    card && (
      <div className="k-detail-windows">
        <PlanWindows model={analyzeCardModel({ ...card, accountPlan: detail }, now)} now={now} />
      </div>
    )
  )
}

export function AppearanceGroup({ status }: { status: AgentStatus }) {
  const { t } = useTranslation('agents')
  return (
    <section className="k-group k-detail-appearance">
      <GroupLabel group={{ id: 'appearance', label: t('detail.appearance') }} />
      <RowGroup>
        <AgentIconRow status={status} compact />
        {status.color && <ColorRow status={status} />}
      </RowGroup>
    </section>
  )
}

function MoveAccount({
  status,
  now,
  offline,
}: {
  status: AgentStatus
  now: number
  offline: boolean
}) {
  const { t } = useTranslation(['agents', 'common'])
  const { hostId, request } = useHostScope()
  const agents = useAgentsStore(useShallow((s) => listedAgents(agentsOn(s, hostId))))
  const ids = useMemo(() => agents.map((a) => a.id), [agents])
  const models = useStartModels(hostId, ids)
  const readings = usePlanReadings()
  const { configs, providers, loaded } = useHostModelProviders(hostId)
  const keys = planAccountKeys(agents)
  const source = keys.of(status)
  const choices = pickerAlternatives(
    status,
    agents,
    now,
    models,
    readings,
    configs,
    providers,
  ).filter(({ status: other }) => !source || keys.of(other) !== source)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<AgentStatus>()
  const [items, setItems] = useState<SubscriptionWork[]>([])
  const [retry, setRetry] = useState(false)
  const [error, setError] = useState(false)
  const focus = useRef<HTMLDivElement>(null)
  const valid = (to: AgentStatus) => {
    const current = agentsOn(useAgentsStore.getState(), hostId)
    const config = getHostProviderState(hostId)
    return (
      reachable(hostId) &&
      useSettingsHostStore.getState().hostId === hostId &&
      samePlanOwner(status, current.byId[status.id]) &&
      config?.loaded &&
      pickerAlternatives(
        status,
        listedAgents(current),
        clockTime(),
        models,
        readings,
        config.configs,
        config.providers,
      ).some((c) => samePlanOwner(to, c.status))
    )
  }
  const list = async () => {
    const [{ routines, problem }, { bots }] = await Promise.all([
      request('routines.list', undefined),
      request('bots.list', undefined),
    ])
    if (problem) throw new Error('unavailable')
    return subscriptionWork(status.id, routines, bots, models.get(status.id)?.id)
  }
  const prepare = async (to: AgentStatus) => {
    setChoice(to)
    setBusy(true)
    setError(false)
    try {
      const work = await list()
      if (valid(to)) setItems(work)
      else setError(true)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
      focus.current?.focus()
    }
  }
  const move = async (to: AgentStatus) => {
    setBusy(true)
    setError(false)
    try {
      const current = await list()
      const changes = { agentId: to.id }
      const failed = await moveSubscriptionWork(items, current, async (item) => {
        if (!valid(to)) throw new Error('unavailable')
        if (item.kind === 'routines')
          await request('routines.update', { routineId: item.id, changes })
        else await request('bots.update', { botId: item.id, changes })
      })
      setItems(failed)
      setRetry(failed.length > 0)
      if (!failed.length) {
        setChoice(undefined)
        setOpen(false)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
      focus.current?.focus()
    }
  }
  if (!loaded || (!choices.length && !choice)) return null
  const label = (a: AgentStatus) =>
    [a.name, a.account?.label, a.account?.email].filter(Boolean).join(' · ')
  return (
    <Popover
      open={open && !offline}
      onOpenChange={(value) => {
        if (busy) return
        setOpen(value)
        if (!value && !retry) {
          setChoice(undefined)
          setItems([])
          setError(false)
        }
      }}
    >
      <PopoverTrigger className="k-u-qbtn k-u-qbtn--lg" disabled={offline}>
        {t('detail.move')}
      </PopoverTrigger>
      <PopoverContent className="k-sub-pop" align="end" aria-label={t('detail.move')}>
        {!choice ? (
          <GlideList className="k-sub-options" rows=".k-sub-item">
            {choices.map(({ status: to }) => (
              <button
                type="button"
                className="k-sub-item wrap-anywhere"
                key={to.id}
                onClick={() => void prepare(to)}
              >
                {label(to)}
              </button>
            ))}
          </GlideList>
        ) : (
          <div className="k-detail-confirm" tabIndex={-1} ref={focus} aria-live="polite">
            <b>{t(retry ? 'detail.failed' : 'detail.confirm', { name: label(choice) })}</b>
            {items.map((item) => (
              <p key={item.kind + item.id}>
                {t(item.kind === 'bots' ? 'detail.bot' : 'detail.routine', { name: item.name })}
              </p>
            ))}
            {error ? (
              <p role="alert">{t('detail.unavailable')}</p>
            ) : (
              !busy && !items.length && <p>{t('detail.empty')}</p>
            )}
            <div className="k-sub-actions">
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setChoice(undefined)
                  setRetry(false)
                  setItems([])
                  setError(false)
                  setOpen(false)
                }}
              >
                {t('common:actions.cancel')}
              </SetButton>
              {(items.length > 0 || error || busy) && (
                <SetButton
                  variant="primary"
                  loading={busy}
                  disabled={busy || !choices.some((c) => samePlanOwner(choice, c.status))}
                  onClick={() => void (items.length ? move(choice) : prepare(choice))}
                >
                  {t(retry || error ? 'common:actions.retry' : 'detail.apply')}
                </SetButton>
              )}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
