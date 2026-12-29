import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { DragDropProvider, PointerSensor, type DragEndEvent } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import {
  ArrowReloadHorizontalIcon,
  ArrowRight01Icon,
  PieChartIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PlanLimit } from '@shared/agent-host'
import { formatPlanCardAmountRows, resolvePlanCardFaceLayout } from '@shared/plan-limits'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentMark, AgentTile } from '@renderer/components/agents/agent-mark'
import { ProviderMark } from '@renderer/components/providers/provider-mark'
import { LimitViewSwitch } from '@renderer/components/plan-limit-view'
import { PlanRings } from '@renderer/components/plan-rings'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { useHostInfo } from '@renderer/features/session/composer/host-info'
import { PlanPart } from '@renderer/features/session/composer/usage-popover'
import { HostIcon } from '@renderer/features/settings/remote-parts'
import { opensOnPress } from '@renderer/features/theme-components/opens-on-press'
import { LimitsPart } from '@renderer/features/usage/limits-part'
import { ringStroke } from '@renderer/features/usage/plan-cards'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import {
  balanceLabel,
  calendarDate,
  monthDayTime,
  planAmount,
  planBalance,
  windowLabel,
  windowShort,
} from '@renderer/lib/format'
import { LIMIT_TEXT, shownPercent } from '@renderer/lib/plan-limit'
import type { CardResets } from '@renderer/lib/plan-readings'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { prefersReducedMotion } from '@renderer/stores/settings'
import { refreshExternalQuotas, toggleExternalSourceInRing } from '@renderer/stores/external-quotas'
import { movePlanCard, usePlanCardOrder } from '@renderer/stores/plan-order'
import { setUsageView } from '@renderer/stores/usage'
import { ONLINE_HOSTS, openUsage, useViewStore } from '@renderer/stores/view'
import {
  useActiveHostWorkspace,
  useHostName,
  useShownHostAgents,
  useWindowHost,
  useWindowHosts,
} from '@renderer/stores/window-host'
import { apiReadingText } from './api-reading'
import {
  fullWidthCards,
  popoverCards,
  hasModelGroups,
  joinPlanTier,
  planCardModelGroups,
  type ApiReading,
  type PlanCard,
} from './model'
import { readLimits, useReconciledPlanCards } from './plan-cards-data'

/**
 * An account's plan windows: its rings and, from the outer ring in, each window's figure. It
 * opens the Usage page; hovered or focused, it shows every window beside it.
 */
export function PlanLimitCard({
  card,
  index,
  fullWidth = hasModelGroups(card),
  sortHint,
  dragging,
  onOpen,
}: {
  card: PlanCard
  index: number
  fullWidth?: boolean
  sortHint?: string
  dragging: boolean
  onOpen: () => void
}) {
  const { ref, isDragging } = useSortable({
    id: card.key,
    index,
    disabled: !sortHint,
    transition: prefersReducedMotion() ? null : undefined,
  })
  const [detailsOpen, setDetailsOpen] = useState(false)
  const element = {
    ref,
    'aria-describedby': sortHint,
    'aria-keyshortcuts': sortHint && 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight',
    'data-sortable': sortHint ? '' : undefined,
    'data-dragging': isDragging ? '' : undefined,
  }
  return (
    <HoverCard open={detailsOpen && !dragging} onOpenChange={setDetailsOpen}>
      <CardLimits
        card={card}
        place="account"
        onOpen={onOpen}
        root={
          <HoverCardTrigger
            delay={100}
            closeDelay={100}
            render={
              <div
                {...element}
                {...opensOnPress(onOpen)}
                className={cn('min-w-0', fullWidth && 'col-span-2')}
              />
            }
          />
        }
      >
        <HoverCardTrigger
          delay={100}
          closeDelay={100}
          render={
            <button
              {...element}
              type="button"
              onClick={onOpen}
              className={cn(
                'kettu-plan-card min-w-0 rounded-tile outline-none select-none',
                fullWidth && 'col-span-2',
              )}
            />
          }
        >
          <CardFace card={card} fullWidth={fullWidth} />
        </HoverCardTrigger>
      </CardLimits>
      <HoverCardContent side="right" align="start" sideOffset={6} className="w-77 p-3">
        <PlanLimitCardDetails card={card} />
      </HoverCardContent>
    </HoverCard>
  )
}

/** An account's limits as a theme may draw them, on its card and in the details beside it. */
function CardLimits({
  card,
  ...part
}: {
  card: PlanCard
  place: 'account' | 'details'
  holding?: PlanLimit[]
  onOpen?: () => void
  root: ReactElement
  children: ReactNode
}) {
  const hostName = useHostName()
  const all = useWindowHost().kind === 'all'
  const label = card.account?.label
  const full = part.place === 'details'
  return (
    <LimitsPart
      {...part}
      name={full ? card.agentName : card.name}
      agent={card.agentId}
      plan={full && label ? joinPlanTier(label, card.account?.tier) : card.tier}
      host={
        !all
          ? null
          : full
            ? card.hostIds.map(hostName).join(' · ')
            : card.hostScoped
              ? hostName(card.hostId)
              : null
      }
      limits={card.limits}
      balances={card.balances}
      resets={card.resets}
      mark={
        card.externalSourceTitle ? (
          <ProviderMark id={card.externalBrand ?? undefined} name={card.name} size={16} />
        ) : (
          <AgentMark agent={card.agentId} hostId={card.hostId} size={16} />
        )
      }
    />
  )
}

/**
 * 侧边栏单账号套餐限额悬浮详情内容：展示账号头、套餐档位/主机、水波纹分组限额及底部余额与重置次数。
 * 供 `PlanLimitCard`（弹窗内卡片悬浮）与 `PlanRing`（底栏用量环悬浮）共同复用。
 */
export function PlanLimitCardDetails({ card, holding }: { card: PlanCard; holding?: PlanLimit[] }) {
  const hostName = useHostName()
  // 全部主机视图下展示该账号所在的主机列表
  const hosts = useWindowHost().kind === 'all' ? card.hostIds.map(hostName).join(' · ') : null
  const plan = card.account?.label ? joinPlanTier(card.account.label, card.account.tier) : null
  const hasLimits = card.limits.length > 0 || card.api?.reading.kind === 'quota'
  const hasFooter = card.balances.length > 0 || Boolean(card.resets)
  return (
    <CardLimits card={card} place="details" holding={holding} root={<div />}>
      <div className={cn('flex flex-col gap-0.5', hasLimits && 'mb-2.5')}>
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span
            className={cn('flex items-center gap-1.5', plan ? 'max-w-3/5 flex-none' : 'min-w-0')}
          >
            {card.externalSourceTitle ? (
              <ProviderMark id={card.externalBrand ?? undefined} name={card.name} size={18} />
            ) : (
              <AgentTile agent={card.agentId} hostId={card.hostId} size={18} />
            )}
            <span className="min-w-0 truncate text-small font-semibold text-primary">
              {card.agentName}
            </span>
          </span>
          {plan ? (
            <span className="kettu-ctx__tier" title={plan}>
              {plan}
            </span>
          ) : (
            hosts && (
              <span className="min-w-0 shrink truncate text-hint text-tertiary">{hosts}</span>
            )
          )}
        </div>
        {plan && hosts && <span className="min-w-0 truncate text-hint text-tertiary">{hosts}</span>}
      </div>
      {card.api ? (
        <ApiDetails reading={card.api.reading} account={card.account} />
      ) : (
        <>
          {hasLimits && (
            <PlanPart
              limits={card.limits}
              holding={holding}
              account={card.account}
              showHeader={false}
            />
          )}
          {hasFooter && <HoverFooter balances={card.balances} resets={card.resets} />}
        </>
      )}
    </CardLimits>
  )
}

/**
 * A custom API's quota or balance under its name: a quota with a known cap as a plan window with
 * its amount, anything else as one line, which a balance shares with the states it can be in.
 */
function ApiDetails({ reading, account }: { reading: ApiReading; account: PlanCard['account'] }) {
  const { t } = useTranslation('common')
  const view = useLimitView()
  const text = apiReadingText(reading, view)
  return (
    <>
      {reading.kind === 'quota' && (
        <PlanPart
          limits={[
            {
              window: 'key_quota',
              label: text.label,
              usedPercent: reading.usedPercent,
              resetsAt: null,
              state: reading.left <= 0 ? 'reached' : 'ok',
              observedAt: 0,
            },
          ]}
          account={account}
          showHeader={false}
        />
      )}
      {text.value !== null && (
        <div className="kettu-plan-hover__foot">
          <div className="kettu-plan-hover__foot-row">
            <span className="min-w-0 truncate">
              {text.ring ? t(view === 'left' ? 'planView.left' : 'planView.used') : text.label}
            </span>
            <span className="kettu-plan-hover__foot-val tabular">
              <span
                className={cn(
                  text.failed ? 'text-warning' : text.amount === null && 'text-secondary',
                )}
              >
                {text.share ?? text.value}
              </span>
            </span>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * A custom API's card face, laid out as an account's: the quota's ring and share when it has a
 * cap, else the empty ring and its balance or state on the line under it. The dot marks it as
 * what the session runs on.
 */
function ApiCardFace({ card, reading }: { card: PlanCard; reading: ApiReading }) {
  const { t } = useTranslation(['sidebar', 'composer'])
  const view = useLimitView()
  const text = apiReadingText(reading, view)
  const hasFooterRows = text.value !== null
  return (
    <>
      <span className="flex h-4 min-w-0 shrink-0 items-center gap-1.25">
        <AgentMark agent={card.agentId} hostId={card.hostId} size={14} />
        <span className="min-w-0 truncate text-small font-medium text-primary">{card.name}</span>
        <span className="kettu-plan-group__dot" aria-hidden />
        <span className="sr-only">{t('composer:usage.limits.current')}</span>
      </span>
      <span
        className={cn('mt-1.75 flex min-w-0 items-center gap-2.25', !hasFooterRows && 'flex-1')}
      >
        {text.ring ? (
          <PlanRings
            rings={[{ id: 'key_quota', ...text.ring }]}
            size={36}
            stroke={4.5}
            gap={2}
            track="neutral"
            className="size-9"
          />
        ) : (
          <span aria-hidden className="size-9 shrink-0 rounded-full border border-border-soft" />
        )}
        {text.ring && (
          <span className="flex min-w-0 flex-1 justify-between gap-1 text-caption leading-3.25 whitespace-nowrap">
            <span aria-hidden className="min-w-0 truncate text-tertiary">
              {t('sidebar:account.quotaShort')}
            </span>
            <span
              aria-hidden
              className={cn(
                'tabular shrink-0',
                text.ring.level === 'ok' ? 'text-primary' : LIMIT_TEXT[text.ring.level],
              )}
            >
              {text.ring.percent}%
            </span>
            <span className="sr-only">
              {t(view === 'left' ? 'sidebar:account.limitLeft' : 'sidebar:account.limitUsed', {
                window: text.label,
                percent: text.ring.percent,
              })}
            </span>
          </span>
        )}
      </span>
      {hasFooterRows && (
        <span className="mt-1 flex min-w-0 flex-col gap-0.5">
          {text.share ? (
            <span
              className="min-w-0 truncate text-badge leading-3.25 text-tertiary tabular whitespace-nowrap"
              title={text.share}
            >
              {text.share}
            </span>
          ) : (
            <span className="flex min-w-0 justify-between gap-0 text-badge leading-3.25 tracking-tight whitespace-nowrap">
              <span className="min-w-0 truncate text-tertiary">{text.label}</span>
              <span
                className={cn(
                  'shrink-0 tabular',
                  text.failed ? 'text-warning' : text.amount ? 'text-primary' : 'text-secondary',
                )}
              >
                {text.value}
              </span>
            </span>
          )}
        </span>
      )}
    </>
  )
}

function poolRingStroke(count: number): { stroke: number; gap: number } {
  if (count <= 1) return { stroke: 4.2, gap: 0 }
  if (count === 2) return { stroke: 3.8, gap: 1.8 }
  return ringStroke(count, 32)
}

function ResetBadge({ resets, inline = false }: { resets: CardResets; inline?: boolean }) {
  const { t } = useTranslation('usage')
  return (
    <span
      className={cn(
        'flex h-3.5 shrink-0 items-center justify-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--shell-accent)_9%,var(--bg-surface))] px-1.25 text-badge leading-3.5 font-medium text-link tabular',
        !inline && 'absolute -right-1.5 -bottom-px shadow-[0_0_0_1.5px_var(--bg-surface)]',
      )}
    >
      <Icon icon={ArrowReloadHorizontalIcon} size={10} />
      <span aria-hidden>{resets.count}</span>
      <span className="sr-only">{t('resets.count', { count: resets.count })}</span>
    </span>
  )
}

function CardFace({ card, fullWidth }: { card: PlanCard; fullWidth: boolean }) {
  if (card.api) return <ApiCardFace card={card} reading={card.api.reading} />
  return <AccountCardFace card={card} fullWidth={fullWidth} />
}

function AccountCardFace({ card, fullWidth }: { card: PlanCard; fullWidth: boolean }) {
  const { t } = useTranslation(['sidebar', 'composer', 'common', 'usage'])
  const view = useLimitView()
  const windowHost = useWindowHost()
  const hostName = useHostName()
  const hostInfo = useHostInfo(card.hostId)
  const scopedHost = windowHost.kind === 'all' && card.hostScoped ? hostName(card.hostId) : null
  const count = card.windows.length
  const groups = hasModelGroups(card)
  const poolGroups = fullWidth ? planCardModelGroups(card) : null
  const headerResets = poolGroups ? card.resets : null
  const amounts = formatPlanCardAmountRows(
    card.windows.flatMap((window) => {
      if (!window.amount) return []
      const unit =
        window.amount.unit === 'credits'
          ? t('usage:limits.units.credits')
          : window.amount.unit === 'requests'
            ? t('usage:limits.units.premiumRequests')
            : window.amount.unit
      const amount = planAmount(window.amount.used, window.amount.total, window.amount.unit, unit)
      const prefix = windowShort({ kind: window.window, count: null, scope: window.model })
      return [{ id: window.id, prefix, amount }]
    }),
  )
  const { hasFooterRows, centerBody } = resolvePlanCardFaceLayout({
    amountCount: amounts.length,
    balanceCount: card.balances.length,
  })
  return (
    <>
      <span className="flex h-4 min-w-0 shrink-0 items-center gap-1.25">
        {card.externalSourceTitle ? (
          <ProviderMark id={card.externalBrand ?? undefined} name={card.name} size={14} />
        ) : (
          <AgentMark agent={card.agentId} hostId={card.hostId} size={14} />
        )}
        <span className="min-w-0 truncate text-small font-medium text-primary">{card.name}</span>
        {(headerResets || card.tier) && (
          <span className="ml-auto flex shrink-0 items-center gap-1.25">
            {headerResets && <ResetBadge resets={headerResets} inline />}
            {card.tier && (
              <span className="shrink-0 text-badge leading-3.75 font-medium text-tertiary">
                {card.tier}
              </span>
            )}
          </span>
        )}
      </span>
      {scopedHost && (
        <span className="mt-0.5 flex min-w-0 shrink-0 items-center gap-1 text-badge leading-3.5 text-tertiary">
          <HostIcon platform={hostInfo.platform} className="size-2.75 shrink-0" />
          <span className="min-w-0 truncate">{scopedHost}</span>
        </span>
      )}
      {poolGroups ? (
        <span className="kettu-plan-card__pools">
          {poolGroups.map((group) => (
            <span key={group.key} className="kettu-plan-card__pool">
              <span className="kettu-plan-card__pool-name" title={group.fullName}>
                <span aria-hidden>{group.title}</span>
                <span className="sr-only">{group.fullName}</span>
              </span>
              <span className="kettu-plan-card__pool-body">
                <PlanRings
                  rings={[...group.windows].reverse().map((w) => ({
                    id: w.id,
                    percent: shownPercent(w.percent, view),
                    level: w.level,
                  }))}
                  size={32}
                  {...poolRingStroke(group.windows.length)}
                  track="neutral"
                  className="size-8"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  {group.windows.map((w) => {
                    const name = windowLabel({ kind: w.window, count: null, scope: w.model })
                    const short = windowShort({ kind: w.window, count: null, scope: null })
                    return (
                      <span
                        key={w.id}
                        className="flex justify-between gap-1 text-caption leading-3.25 whitespace-nowrap"
                      >
                        <span aria-hidden className="min-w-0 truncate text-tertiary">
                          {short}
                        </span>
                        <span
                          aria-hidden
                          className={cn(
                            'tabular shrink-0',
                            w.level === 'ok' ? 'text-primary' : LIMIT_TEXT[w.level],
                          )}
                        >
                          {shownPercent(w.percent, view)}%
                        </span>
                        <span className="sr-only">
                          {t(
                            view === 'left'
                              ? 'sidebar:account.limitLeft'
                              : 'sidebar:account.limitUsed',
                            {
                              window: name,
                              percent: shownPercent(w.percent, view),
                            },
                          )}
                        </span>
                      </span>
                    )
                  })}
                </span>
              </span>
            </span>
          ))}
        </span>
      ) : (
        <span className={cn('mt-1.75 flex min-w-0 items-center gap-2.25', centerBody && 'flex-1')}>
          <span className="relative flex shrink-0">
            {count > 0 ? (
              <PlanRings
                rings={[...card.windows].reverse().map((w) => ({
                  id: w.id,
                  percent: shownPercent(w.percent, view),
                  level: w.level,
                }))}
                size={36}
                {...(count > 3
                  ? ringStroke(count, 36)
                  : { stroke: count > 2 ? 3.5 : count > 1 ? 4 : 4.5, gap: count > 2 ? 1.5 : 2 })}
                track="neutral"
                className="size-9"
              />
            ) : (
              <span
                aria-hidden
                className="size-9 shrink-0 rounded-full border border-border-soft"
              />
            )}
            {card.resets && <ResetBadge resets={card.resets} />}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-px">
            {card.windows.map((w) => {
              const parts = { kind: w.window, count: null, scope: w.model }
              const name = windowLabel(parts)
              // Model groups have windows of two lengths each, so their lines name the length and
              // the group; another model's line is named for the model alone.
              const short = w.model && !groups ? w.model : windowShort(parts)
              return (
                <span key={w.id} className="flex min-w-0 flex-col gap-px">
                  <span className="flex justify-between gap-1 text-caption leading-3.25 whitespace-nowrap">
                    <span aria-hidden className="min-w-0 truncate text-tertiary">
                      {short}
                    </span>
                    <span
                      aria-hidden
                      className={cn(
                        'tabular shrink-0',
                        w.level === 'ok' ? 'text-primary' : LIMIT_TEXT[w.level],
                      )}
                    >
                      {shownPercent(w.percent, view)}%
                    </span>
                    <span className="sr-only">
                      {t(
                        view === 'left' ? 'sidebar:account.limitLeft' : 'sidebar:account.limitUsed',
                        {
                          window: name,
                          percent: shownPercent(w.percent, view),
                        },
                      )}
                    </span>
                  </span>
                </span>
              )
            })}
          </span>
        </span>
      )}
      {hasFooterRows && (
        <span className="mt-1 flex min-w-0 flex-col gap-0.5">
          {amounts.map(({ id, amount }) => (
            <span
              key={id}
              className="min-w-0 truncate text-badge leading-3.25 text-tertiary tabular whitespace-nowrap"
              title={amount}
            >
              {amount}
            </span>
          ))}
          {card.balances.map((balance) => (
            <span
              key={`${balance.label}/${balance.currency}`}
              className="flex min-w-0 justify-between gap-0 text-badge leading-3.25 tracking-tight whitespace-nowrap"
            >
              <span className="min-w-0 truncate text-tertiary">{balanceLabel(balance.label)}</span>
              <span className="shrink-0 text-primary tabular">
                {planBalance(
                  balance.amount,
                  balance.currency,
                  balance.currency === 'credits'
                    ? t('usage:limits.units.credits')
                    : balance.currency === 'requests'
                      ? t('usage:limits.units.premiumRequests')
                      : balance.currency,
                )}
              </span>
            </span>
          ))}
        </span>
      )}
    </>
  )
}

/** 侧边栏悬浮卡底部紧凑脚注：展示积分/额度余额与重置次数，对齐 L1 精修排版。 */
function HoverFooter({
  balances,
  resets,
}: {
  balances: PlanCard['balances']
  resets: CardResets | null
}) {
  const { t } = useTranslation('usage')
  const now = useNow()
  return (
    <div className="kettu-plan-hover__foot">
      {balances.map((balance) => {
        const expiry =
          balance.expiresAt != null && balance.expiresAt > 0
            ? t(balance.expiresAt <= now ? 'limits.expiredOn' : 'limits.expiresOn', {
                date: calendarDate(balance.expiresAt),
              })
            : null
        const amount = planBalance(
          balance.amount,
          balance.currency,
          balance.currency === 'credits'
            ? t('limits.units.credits')
            : balance.currency === 'requests'
              ? t('limits.units.premiumRequests')
              : balance.currency,
        )
        return (
          <div key={`${balance.label}/${balance.currency}`} className="flex flex-col gap-0.5">
            <div className="kettu-plan-hover__foot-row">
              <span className="min-w-0 truncate">{balanceLabel(balance.label)}</span>
              <span className="kettu-plan-hover__foot-val tabular">{amount}</span>
            </div>
            {expiry && <div className="truncate text-right text-secondary tabular">{expiry}</div>}
          </div>
        )
      })}
      {resets &&
        (resets.each && resets.each.length === 1 ? (
          <div className="kettu-plan-hover__foot-row">
            <span className="min-w-0 truncate">{t('resets.count', { count: resets.count })}</span>
            <span className="kettu-plan-hover__foot-val tabular">
              {resets.each[0]!.until === null
                ? t('resets.never')
                : t('resets.until', { time: monthDayTime(resets.each[0]!.until) })}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            <div className="kettu-plan-hover__foot-row">
              <span className="min-w-0 truncate">{t('resets.count', { count: resets.count })}</span>
              {!resets.each && (
                <span className="kettu-plan-hover__foot-val">{t('resets.unknown')}</span>
              )}
            </div>
            {resets.each?.map((credit) => (
              <div key={credit.id} className="truncate text-right text-secondary tabular">
                {credit.until === null
                  ? t('resets.never')
                  : t('resets.until', { time: monthDayTime(credit.until) })}
              </div>
            ))}
          </div>
        ))}
    </div>
  )
}

/** The popover's buttons that arrow keys step through: the cards and Open Usage. */
const NAVIGABLE = 'button:not([role="radio"]):not([role="switch"])'
const PLAN_CARD_SENSORS = [PointerSensor]

/** Every account's plan cards on an inset panel, a custom API's first, then Open Usage. */
export function PlanPopover({
  currentKey,
  api,
  close,
}: {
  currentKey: string | null
  /** The card of the custom API the ring shows. */
  api: PlanCard | null
  close: () => void
}) {
  const { t } = useTranslation(['sidebar', 'usage'])
  const now = useNow()
  const { nativeCards: accounts, externalSections } = useReconciledPlanCards(now)
  const cards = api ? [api, ...accounts] : accounts
  const current = cards.find((card) => card.key === currentKey) ?? null
  const order = usePlanCardOrder(useShownHostAgents())
  const [draggedCards, setDraggedCards] = useState<PlanCard[] | null>(null)
  const shown = draggedCards ?? popoverCards(cards, current, order)
  const wide = fullWidthCards(shown)
  const sortable = shown.length > 1
  const sortHint = useId()
  const [announcement, setAnnouncement] = useState('')
  const windowHost = useWindowHost()
  const activeWorkspace = useActiveHostWorkspace()
  const windowHostList = useWindowHosts()
  const hostFilter = useViewStore((s) => s.hostFilter)
  const hostName = useHostName()
  const shownKey = windowHostList.map((id) => id ?? '').join('\n')
  useEffect(() => {
    readLimits()
    for (const id of windowHostList) {
      void refreshExternalQuotas(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(NAVIGABLE)?.focus({ preventScroll: true })
  }, [])

  const open = () => {
    close()
    setUsageView('quota')
    openUsage()
  }
  const moveCard = (from: number, to: number) => {
    if (from === to || !shown[from] || !shown[to]) return
    movePlanCard(
      shown.map((card) => card.key),
      from,
      to,
    )
    setAnnouncement(t('account.cardMoved', { name: shown[from].name, position: to + 1 }))
  }
  const finishDrag = (event: DragEndEvent) => {
    setDraggedCards(null)
    const source = event.operation.source
    if (!event.canceled && isSortable(source)) moveCard(source.initialIndex, source.index)
  }
  // Arrow keys move through the cards and the rows under them, in order; the Used / Left switch
  // keeps its own arrow keys.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step || draggedCards || (event.target as HTMLElement).closest('[role="radiogroup"]'))
      return
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>(NAVIGABLE) ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    if (event.altKey) {
      if (!sortable || at < 0 || at >= shown.length) return
      event.preventDefault()
      moveCard(at, at + step)
      const button = buttons[at]
      requestAnimationFrame(() => button.focus())
      return
    }
    const next = buttons[(at + step + buttons.length) % buttons.length]
    if (!next) return
    event.preventDefault()
    next.focus()
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t('account.limits')}
      onKeyDown={onKeyDown}
      className="kettu-plan-pop"
    >
      <div className="kettu-plan-pop__head">
        <span>{t('account.limits')}</span>
        <span className="kettu-plan-pop__host">
          {windowHost.kind === 'all'
            ? activeWorkspace
              ? activeWorkspace.name
              : t(hostFilter === ONLINE_HOSTS ? 'hosts.online' : 'hosts.all')
            : hostName(windowHost.hostId)}
        </span>
        <LimitViewSwitch />
      </div>
      {sortable && (
        <span id={sortHint} className="sr-only">
          {t('account.reorderCards')}
        </span>
      )}
      <span role="status" className="sr-only">
        {announcement}
      </span>
      <div className="relative overflow-hidden rounded-[calc(var(--radius)*5/3)] scroll-fade-y-overlay [--scroll-fade-bg:var(--menu-well)]">
        <div className="kettu-plan-pop__well [scroll-timeline:--scroll-fade-y_y]">
          {shown.length > 0 && (
            <DragDropProvider
              sensors={PLAN_CARD_SENSORS}
              onDragStart={() => setDraggedCards(shown)}
              onDragEnd={finishDrag}
            >
              <div className="grid grid-cols-2 gap-1">
                {shown.map((card, index) => (
                  <PlanLimitCard
                    key={card.key}
                    card={card}
                    index={index}
                    fullWidth={wide[index]}
                    sortHint={sortable ? sortHint : undefined}
                    dragging={draggedCards !== null}
                    onOpen={open}
                  />
                ))}
              </div>
            </DragDropProvider>
          )}
          {externalSections.map((section) => {
            const extWide = fullWidthCards(section.cards)
            return (
              <div
                key={section.prefKey}
                className={cn(
                  'flex flex-col gap-1',
                  shown.length > 0 && 'mt-2 border-t border-(--border-subtle) pt-2',
                )}
              >
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="min-w-0 truncate text-badge font-medium text-tertiary">
                    {section.title}
                  </span>
                  {!section.autoInRing && (
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-badge text-tertiary select-none">
                      <span>{t('usage:quota.external.ringShort')}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={section.inRing}
                        aria-label={t('usage:quota.external.includeInRingAria', {
                          source: section.title,
                        })}
                        className="kettu-plan-pop__switch"
                        onClick={() => toggleExternalSourceInRing(section.prefKey)}
                      />
                    </label>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {section.cards.map((card, index) => (
                    <PlanLimitCard
                      key={card.key}
                      card={card}
                      index={index}
                      fullWidth={extWide[index]}
                      dragging={false}
                      onOpen={open}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <button type="button" onClick={open} className="kettu-plan-pop__row">
        <Icon icon={PieChartIcon} size={16} />
        <span className="min-w-0 flex-1 truncate">{t('account.openUsage')}</span>
        <Icon icon={ArrowRight01Icon} size={14} />
      </button>
    </div>
  )
}
