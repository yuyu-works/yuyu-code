import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { ArrowUpRight01Icon, Calendar03Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { enUS, zhCN } from 'react-day-picker/locale'
import { useTranslation } from 'react-i18next'
import type { AgentSubscription } from '@shared/agent-subscription'
import { canEditSubscription, type AccountPlan } from '@shared/plan-subscriptions'
import { localDay } from '@shared/remote/relay-report'
import { Icon } from '@renderer/components/affect/app-shell'
import { GlideList } from '@renderer/components/glide-list'
import { Button } from '@renderer/components/ui/button'
import { Calendar, CalendarDayButton } from '@renderer/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { calendarDate, monthDay, sentTime } from '@renderer/lib/format'
import { currentLocale } from '@renderer/lib/i18n'
import { useHostName } from '@renderer/stores/window-host'
import { useSubscriptionEdit } from './use-subscription-edit'
import './subscription-controls.css'

// The host sends civil dates. A bare ISO day would be parsed as midnight UTC.
function atNoon(day: string) {
  return new Date(day + 'T12:00:00').getTime()
}

export function SubscriptionDateText({
  subscription,
  today,
  full = false,
}: {
  subscription: AgentSubscription
  today: string
  full?: boolean
}) {
  const { t } = useTranslation('usage')
  const { date, renews } = subscription
  if (!date) return t('subscription.fill')
  const day = (full ? calendarDate : monthDay)(atNoon(date.day))
  if (date.source === 'estimated') {
    return t(renews ? 'subscription.estimateRenewal' : 'subscription.estimateExpiry', { date: day })
  }
  if (date.day < today) return t('subscription.passed', { date: day })
  return t(renews ? 'subscription.renewal' : 'subscription.expiry', { date: day })
}

export function SubscriptionSource({
  subscription,
  days,
}: {
  subscription: AgentSubscription
  days?: number
}) {
  const { t } = useTranslation('usage')
  const { date } = subscription
  if (!date) return t('subscription.missing')
  const source =
    date.source === 'estimated'
      ? t('subscription.estimated')
      : date.source === 'user'
        ? t('subscription.entered')
        : date.asOf
          ? t('subscription.exactAsOf', { date: monthDay(atNoon(date.asOf)) })
          : date.checkedAt !== undefined
            ? t('subscription.checked', { time: sentTime(date.checkedAt) })
            : t('subscription.exact')
  return days !== undefined && days > 0
    ? t('subscription.daysAndSource', { count: days, source })
    : source
}

type Edit = ReturnType<typeof useSubscriptionEdit>

export function SubscriptionErrors({ edit, disabled }: { edit: Edit; disabled: boolean }) {
  const { t } = useTranslation('usage')
  const name = useHostName()
  if (!edit.failedHosts.length && !edit.unavailable) return null
  const names = (ids: (string | null)[]) => ids.map(name).join(t('subscription.hostSeparator'))
  const messages = [
    edit.connected.length > 0 && t('subscription.failed', { hosts: names(edit.connected) }),
    edit.disconnected.length > 0 &&
      t('subscription.disconnected', { hosts: names(edit.disconnected) }),
    edit.unavailable && t('subscription.unavailable'),
  ].filter(Boolean)
  return (
    <div role="alert" className="k-sub-error">
      {messages.join(currentLocale() === 'zh-CN' ? '' : ' ')}
      <button
        type="button"
        className="k-u-qfoot__link"
        disabled={disabled || (!edit.unavailable && !edit.connected.length)}
        onClick={() => (edit.unavailable ? edit.change(edit.unavailable) : edit.retry())}
      >
        {t('error.retry')}
      </button>
      <button
        type="button"
        className="k-u-qfoot__link"
        disabled={edit.busy}
        onClick={() => edit.dismiss(edit.unavailable ? 'unavailable' : 'failed')}
      >
        {t('banner.dismiss')}
      </button>
    </div>
  )
}

function DateCell({
  plan,
  today,
  edit,
  compact,
  lastRead,
}: {
  plan: AccountPlan
  today: string
  edit: Edit
  compact?: 'cards' | 'list'
  lastRead?: string
}) {
  const { t: y } = useTranslation('yuyu')
  const { t } = useTranslation('usage')
  const name = useHostName()
  const { subscription, attention } = plan
  const { failedHosts, busy, saving } = edit
  const status = busy
    ? t('subscription.saving')
    : failedHosts.length === 1
      ? t('subscription.notSaved', { host: name(failedHosts[0]!) })
      : failedHosts.length
        ? t('subscription.notSavedCount', { count: failedHosts.length })
        : undefined
  const line = (text: string | null) => (
    <small
      aria-live="polite"
      title={status ?? text ?? undefined}
      data-error={(!busy && edit.connected.length > 0) || undefined}
    >
      {status ?? text}
    </small>
  )
  if (compact && subscription?.stopped)
    return (
      <>
        <b>{y('usagePage.stoppedOn', { date: monthDay(subscription.stopped.at) })}</b>
        {status && line(null)}
      </>
    )
  if (compact && attention === 'login')
    return (
      <b>
        {lastRead
          ? y(compact === 'list' ? 'usagePage.readShort' : 'usagePage.lastRead', { ago: lastRead })
          : '—'}
      </b>
    )
  if (subscription?.stopped)
    return (
      <>
        <b data-tone="bad">{t('subscription.stopped')}</b>
        {line(t('subscription.stoppedOn', { date: monthDay(subscription.stopped.at) }))}
      </>
    )
  if (attention === 'login')
    return (
      <>
        <b data-tone="attention">{t('subscription.loginLabel')}</b>
        {line(t('subscription.loginDate'))}
      </>
    )
  if (!subscription) return null
  if (saving?.day)
    return (
      <>
        <b>
          <SubscriptionDateText
            subscription={{ ...subscription, date: { day: saving.day, source: 'user' } }}
            today={today}
          />
        </b>
        {line(null)}
      </>
    )
  const { date } = subscription
  if (!date)
    return (
      <>
        {edit.editable && <b className="k-sub-fill">{t('subscription.fill')}</b>}
        {(!compact || status) && line(t('subscription.missing'))}
      </>
    )
  const count = Math.round((atNoon(date.day) - atNoon(today)) / 86_400_000)
  const soon = attention === 'soon'
  const day = monthDay(atNoon(date.day))
  const source =
    date.source === 'user'
      ? t('subscription.manual')
      : date.asOf
        ? t('subscription.asOf', { date: monthDay(atNoon(date.asOf)) })
        : null
  if (compact) {
    const shown = date.source === 'estimated' ? t('subscription.estimate', { date: day }) : day
    return (
      <>
        <b title={source ?? undefined}>
          {soon || !subscription.renews
            ? t('limits.expiresOn', { date: shown })
            : date.day < today
              ? t('subscription.passed', { date: shown })
              : y('usagePage.renewsOn', { date: shown })}
        </b>
        {line(!soon && count > 0 ? t('subscription.left', { count }) : null)}
      </>
    )
  }
  const detail = soon
    ? date.source === 'estimated'
      ? t('subscription.estimate', { date: day })
      : day
    : count > 0
      ? t(source ? 'subscription.leftShort' : 'subscription.left', { count })
      : count === 0
        ? t('subscription.renewsToday')
        : date.source !== 'user'
          ? t('subscription.unchecked')
          : null
  return (
    <>
      <b data-tone={soon ? 'attention' : undefined}>
        {soon ? (
          count === 0 ? (
            t('subscription.today')
          ) : (
            t('subscription.soon', { count })
          )
        ) : (
          <SubscriptionDateText subscription={subscription} today={today} />
        )}
      </b>
      {line(
        detail && source
          ? t('subscription.sourceLine', {
              detail,
              source: source[0]!.toLowerCase() + source.slice(1),
            })
          : (detail ?? source),
      )}
    </>
  )
}

function calendarLocale() {
  return currentLocale() === 'zh-CN' ? zhCN : enUS
}

function SubscriptionDayButton(props: ComponentProps<typeof CalendarDayButton>) {
  // DayPicker moves its focus marker. The shared button leaves DOM focus to us.
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (props.modifiers.focused) ref.current?.focus()
  }, [props.modifiers.focused])
  const button = { ...props, locale: calendarLocale(), ref }
  return <CalendarDayButton {...button} />
}

export function SubscriptionCalendar({
  today,
  initial,
  disabled,
  onCancel,
  onSave,
}: {
  today: string
  initial?: string
  disabled: boolean
  onCancel: () => void
  onSave: (day: string) => void
}) {
  const { t } = useTranslation('usage')
  const [day, setDay] = useState(initial ?? today)
  const selected = new Date(atNoon(day))
  return (
    <div className="k-sub-calendar">
      <b>{t('subscription.pick')}</b>
      <p>{t('subscription.guide')}</p>
      <Calendar
        mode="single"
        required
        autoFocus
        locale={calendarLocale()}
        components={{ DayButton: SubscriptionDayButton }}
        weekStartsOn={1}
        selected={selected}
        defaultMonth={selected}
        onSelect={(value) => setDay(localDay(value.getTime()))}
      />
      {day < today && <p role="status">{t('subscription.past')}</p>}
      <footer>
        <Button variant="ghost" onClick={onCancel}>
          {t('subscription.cancel')}
        </Button>
        <Button disabled={disabled} onClick={() => onSave(day)}>
          {t('subscription.save', { date: monthDay(selected.getTime()) })}
        </Button>
      </footer>
    </div>
  )
}

export function RenewalSwitch({
  renews,
  disabled,
  onChange,
}: {
  renews: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  const { t } = useTranslation('usage')
  return (
    <label className="k-sub-switch">
      <span>
        {t('subscription.automatic')}
        <small>{t(renews ? 'subscription.automaticHint' : 'subscription.automaticOffHint')}</small>
      </span>
      <button
        type="button"
        role="switch"
        aria-label={t('subscription.automatic')}
        className="k-u-qswitch"
        disabled={disabled}
        aria-checked={renews}
        onClick={() => onChange(!renews)}
      />
    </label>
  )
}

export function SubscriptionLink({
  plan,
  primary = false,
}: {
  plan: AccountPlan
  primary?: boolean
}) {
  const { t } = useTranslation('usage')
  if (!plan.subscription) return null
  const { harnessId: harness, account } = plan.target.agent
  const googlePlan =
    (harness === 'antigravity' || harness === 'gemini') &&
    /^Google AI (Pro|Ultra|Ultra Lite)$/i.test(account?.label.trim() ?? '')
  const url =
    harness === 'claude-code'
      ? 'https://claude.ai/settings/billing'
      : harness === 'codex'
        ? 'https://chatgpt.com/'
        : googlePlan
          ? 'https://one.google.com/settings'
          : null
  if (!url) return null
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={harness === 'codex' ? t('subscription.chatgptBilling') : undefined}
      className={primary ? 'k-u-qbtn k-u-qbtn--lg' : 'k-sub-item'}
    >
      <Icon icon={ArrowUpRight01Icon} size={14} />
      {t(primary ? 'subscription.renew' : 'subscription.manage')}
    </a>
  )
}

export function SubscriptionControls({
  plan,
  name,
  now,
  away,
  direct,
  cardView,
  lastRead,
  notice,
  onSpend,
  onUsage,
  onSettings,
  onRecheck,
  recheck,
  action,
  external,
}: {
  plan?: AccountPlan
  name: string
  now: number
  away: boolean
  direct?: boolean
  cardView?: boolean
  lastRead?: string
  notice?: ReactNode
  onSpend?: () => void
  onUsage?: () => void
  onSettings: () => void
  onRecheck?: () => void
  recheck?: 'reading' | 'failed'
  external?: boolean
  action?: ReactNode
}) {
  const { t } = useTranslation('usage')
  const hostName = useHostName()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const wasEditing = useRef(false)
  const editButton = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open && wasEditing.current && !editing) {
      // Saving temporarily disables the edit button. Keep focus inside the open menu.
      const button = editButton.current
      if (button && !button.disabled) button.focus()
      else popup.current?.focus()
    }
    wasEditing.current = editing
  }, [open, editing])
  const dateId = useId()
  const menuId = useId()
  const edit = useSubscriptionEdit(plan)
  const subscription = plan?.subscription
  const today = localDay(now)
  const disabled = away || edit.busy || recheck === 'reading'
  const canEdit =
    edit.editable &&
    subscription &&
    plan?.attention !== 'login' &&
    canEditSubscription(plan.target.agent)
  const showDate = plan && (subscription || plan.attention)
  return (
    <Popover
      open={open}
      onOpenChange={(value, details) => {
        setOpen(value)
        setEditing(Boolean(value && direct && canEdit && details.trigger?.id === dateId))
      }}
    >
      {notice ??
        (showDate ? (
          <PopoverTrigger id={dateId} className="k-sub-date k-num">
            {cardView && plan.attention !== 'login' && <Icon icon={Calendar03Icon} size={13} />}
            <DateCell
              edit={edit}
              plan={plan}
              today={today}
              compact={direct ? (cardView ? 'cards' : 'list') : undefined}
              lastRead={lastRead}
            />
          </PopoverTrigger>
        ) : (
          <span aria-hidden />
        ))}
      <div className="k-sub-actions">
        {action ??
          (plan?.attention === 'login' ? (
            <button
              type="button"
              className="k-u-qbtn k-u-qbtn--lg"
              disabled={away}
              onClick={onSettings}
            >
              {t('subscription.signIn')}
            </button>
          ) : (
            plan && plan.attention && <SubscriptionLink plan={plan} primary />
          ))}
        <PopoverTrigger
          id={menuId}
          className="k-sub-more"
          aria-label={t('subscription.more', { name })}
        >
          <Icon icon={MoreHorizontalIcon} size={16} />
        </PopoverTrigger>
      </div>
      <PopoverContent ref={popup} align="end" className="k-sub-pop" aria-label={name}>
        {recheck === 'failed' && plan && (
          <div role="alert" className="k-sub-error">
            {t('subscription.recheckFailed', { hosts: hostName(plan.target.hostId) })}
          </div>
        )}
        <SubscriptionErrors edit={edit} disabled={disabled || !canEdit} />
        {editing && canEdit ? (
          <SubscriptionCalendar
            today={today}
            initial={subscription.date?.day}
            disabled={disabled}
            onCancel={() => setEditing(false)}
            onSave={(day) => {
              edit.change({ day })
              setEditing(false)
            }}
          />
        ) : (
          <GlideList rows=".k-sub-item" className="k-sub-options">
            {subscription && plan && (
              <>
                <header>
                  <b>
                    {!edit.editable && !subscription.date ? (
                      t('subscription.unknown')
                    ) : (
                      <SubscriptionDateText subscription={subscription} today={today} full />
                    )}
                  </b>
                  <p>
                    <SubscriptionSource subscription={subscription} />
                  </p>
                </header>
                {canEdit && (
                  <>
                    <RenewalSwitch
                      renews={subscription.renews}
                      disabled={disabled}
                      onChange={(renews) => edit.change({ renews })}
                    />
                    <button
                      ref={editButton}
                      type="button"
                      className="k-sub-item"
                      disabled={disabled}
                      onClick={() => setEditing(true)}
                    >
                      {t(subscription.date ? 'subscription.edit' : 'subscription.fill')}
                    </button>
                    {subscription.date?.source === 'user' && (
                      <button
                        type="button"
                        className="k-sub-item"
                        disabled={disabled}
                        onClick={() => edit.change({ day: null })}
                      >
                        {t('subscription.clear')}
                      </button>
                    )}
                    {subscription.renewsSet && (
                      <button
                        type="button"
                        className="k-sub-item"
                        disabled={disabled}
                        onClick={() => edit.change({ renews: null })}
                      >
                        {t('subscription.reset')}
                      </button>
                    )}
                  </>
                )}
                <SubscriptionLink plan={plan} />
                {plan.target.agent.harnessId === 'codex' && (
                  <p className="px-2.5">{t('subscription.chatgptBilling')}</p>
                )}
                {onRecheck && (
                  <button
                    type="button"
                    className="k-sub-item"
                    disabled={disabled}
                    onClick={onRecheck}
                  >
                    {t('subscription.recheck')}
                  </button>
                )}
                <hr />
              </>
            )}
            {onSpend && (
              <button
                type="button"
                className="k-sub-item"
                onClick={() => {
                  setOpen(false)
                  onSpend()
                }}
              >
                {t('resets.use')}
              </button>
            )}
            {onUsage && (
              <button
                type="button"
                className="k-sub-item"
                onClick={() => {
                  setOpen(false)
                  onUsage()
                }}
              >
                {t('quota.viewAccountUsage')}
              </button>
            )}
            <button
              type="button"
              className="k-sub-item"
              disabled={away}
              onClick={() => {
                setOpen(false)
                onSettings()
              }}
            >
              {t(external ? 'quota.external.manage' : 'subscription.settings')}
            </button>
          </GlideList>
        )}
      </PopoverContent>
    </Popover>
  )
}
