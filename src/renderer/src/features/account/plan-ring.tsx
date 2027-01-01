import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PartBoundary } from '@renderer/components/part-boundary'
import type { AgentStatus, ProviderBalance } from '@shared/agent-host'
import {
  decodeProviderModelChoice,
  resolveAgentDefaultProviderView,
  resolveBotActiveProvider,
} from '@shared/agent-providers'
import { harnessOf } from '@shared/agents'
import { selectPlanRingExternalCardKey } from '@shared/external-quotas'
import { limitsForModel, modelOptionForValue } from '@shared/plan-limits'
import { planAccountKeys } from '@shared/plan-accounts'
import type { AgentId, ConfigOption, SessionProviderView } from '@shared/thread'
import { Popover } from '@renderer/components/affect/app-shell'
import { PlanRings } from '@renderer/components/plan-rings'
import { Spinner } from '@renderer/components/ui/spinner'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { useLimitView } from '@renderer/hooks/use-limit-view'
import {
  balanceLabel,
  exhaustedSecondaryText,
  planBalance,
  windowShort,
} from '@renderer/lib/format'
import { botHost, errorMessage } from '@renderer/lib/host'
import { shownPercent } from '@renderer/lib/plan-limit'
import { accountCardKey, ownKey } from '@renderer/lib/plan-readings'
import {
  resolveBotShownChat,
  resolveShownAgent,
  resolveShownSessionId,
  type ShownAgentTarget,
} from '@renderer/lib/plan-ring-agent'
import { uiScale } from '@renderer/lib/ui-scale'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { isSelect } from '@renderer/features/session/composer/options'
import { startConfig } from '@renderer/features/session/new-session/start-options'
import { useStartConfig } from '@renderer/features/session/new-session/use-start-config'
import { focusedPane } from '@renderer/features/split/layout'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import {
  isAgentOfficialDisabled,
  useAgentProviderConfig,
  useAgentProvidersStore,
  useHostModelProviders,
} from '@renderer/stores/agent-providers'
import { useAgentSwitchStore } from '@renderer/stores/agent-switch'
import { agentName, agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { refreshExternalQuotas } from '@renderer/stores/external-quotas'
import { botEmptyStartKey, resolveBotEmptyStart, useBotsStore } from '@renderer/stores/bots'
import { useOverlayPresence } from '@renderer/stores/overlays'
import { pendingForPane, usePendingSession } from '@renderer/stores/pending-sessions'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useShownProviderStore } from '@renderer/stores/shown-provider'
import { useThreadsStore } from '@renderer/stores/threads'
import { planLimitWays, readLimitsThrough } from '@renderer/stores/usage'
import { newSessionViewHost, useViewStore } from '@renderer/stores/view'
import { useHostName, useShownHostAgents, useWindowHost } from '@renderer/stores/window-host'
import { apiReadingText } from './api-reading'
import {
  closeFootPopovers,
  closeHoverFootPopovers,
  hasOtherFootPopoverOpen,
  useFootPopover,
} from './menu-close'
import {
  apiCard,
  balanceTotal,
  bareCard,
  hasRingDisplay,
  resolvePlanRingCard,
  ringCardRef,
  ringSummaryFor,
  type PlanCard,
  type RingCardRef,
} from './model'
import { useReconciledPlanCards } from './plan-cards-data'
import { PlanLimitCardDetails, PlanPopover } from './plan-ring-lazy'
import { UsageButton } from './usage-button'

/**
 * 判断该 agent 是否适合在窗口过期时静默自动补刷：
 * - 已运行中（ready）的 agent 直接复用现有进程；
 * - Google Antigravity 通过一次性 `agy usage --json` 读取，不会拉起常驻后台进程，因此在 available 且已登录态也允许立刻补刷。
 */
function canRefreshExpiredAgent(
  agent: ReturnType<typeof agentsOn>['byId'][AgentId] | undefined,
  hostId: string | null,
): boolean {
  if (
    !agent ||
    agent.disabled ||
    agent.signIn === 'required' ||
    isAgentOfficialDisabled(useAgentProvidersStore.getState().byHost, hostId, agent)
  ) {
    return false
  }
  if (agent.state === 'ready') return true
  return agent.harnessId === 'antigravity' && agent.state === 'available'
}

/**
 * 窗口重置时间已过时自动补刷对应卡片配额：对普通 agent 仅走已运行进程，对 Antigravity 也支持空闲直读。
 */
function refreshExpiredCard(cardKey: string): boolean {
  const state = useAgentsStore.getState()
  for (const [wayKey, ways] of planLimitWays()) {
    if (wayKey !== cardKey && !cardKey.startsWith(`${wayKey}:`)) continue
    const eligible = ways.filter((way) =>
      canRefreshExpiredAgent(agentsOn(state, way.hostId).byId[way.agentId], way.hostId),
    )
    if (eligible.length === 0) continue
    readLimitsThrough(eligible).catch((error: unknown) =>
      console.warn(`Could not read the plan limits: ${errorMessage(error)}`),
    )
    return true
  }
  return false
}

function expiredWindowKey(card: PlanCard | null, now: number): string | null {
  if (!card) return null
  const expired = card.limits
    .filter(
      (limit) =>
        limit.resetsAt !== null && limit.resetsAt <= now && limit.observedAt < limit.resetsAt,
    )
    .map((limit) => `${limit.window}@${limit.resetsAt}`)
  return expired.length > 0 ? `${card.key}\n${expired.join(',')}` : null
}

interface ShownPlanTarget extends ShownAgentTarget {
  key: string | null
  model: ConfigOption | undefined
  /** The shown agent as its host reports it. */
  status: AgentStatus | undefined
}

/**
 * Resolves the viewed session, Bot chat, or New session's target agent, active Model API provider,
 * account card key, and active model option so the sidebar PlanRing stays aligned with the
 * composer tray.
 */
function useShownPlanTarget(): ShownPlanTarget {
  const main = useViewStore((s) => s.main)
  const projectPath = useViewStore((s) => s.projectPath)
  const bot = useBotsStore((s) => (main.kind === 'bot' ? s.byId[main.botId] : undefined))
  const shownChatId = useBotsStore((s) =>
    main.kind === 'bot' ? (s.chatShown?.[main.botId] ?? null) : null,
  )
  const botHome = useBotsStore((s) =>
    main.kind === 'bot' ? (s.homes?.[main.botId] ?? null) : null,
  )
  const botChat = useMemo(() => resolveBotShownChat(bot, shownChatId), [bot, shownChatId])
  const emptyStartKey =
    main.kind === 'bot' && bot && botChat.emptyChatId
      ? botEmptyStartKey(bot.id, botChat.emptyChatId)
      : null
  const emptyStart = useBotsStore((s) =>
    emptyStartKey ? (s.emptyStart?.[emptyStartKey] ?? null) : null,
  )
  const targetSessionId = resolveShownSessionId(main, botChat)
  const summary = useSessionsStore((s) => (targetSessionId ? s.byId[targetSessionId] : undefined))
  const threadSession = useThreadsStore((s) =>
    targetSessionId ? s.replicas[targetSessionId]?.state?.session : undefined,
  )
  const pendingSwitch = useAgentSwitchStore((s) =>
    targetSessionId ? (s.pending[targetSessionId] ?? null) : null,
  )
  // The provider the session's composer shows, a switch the agent has not taken yet included.
  const composerProviderId = useShownProviderStore((s) =>
    targetSessionId ? s.sessions[targetSessionId]?.providerId : undefined,
  )
  const focusedPaneId = useViewStore((s) => focusedPane(s.layout).id)
  const draft = useShownProviderStore((s) =>
    main.kind === 'new' ? s.drafts[focusedPaneId] : undefined,
  )
  // Once sent, New session shows the session it is starting in its composer's place.
  const starting = usePendingSession((s) =>
    main.kind === 'new' ? pendingForPane(s, focusedPaneId) : null,
  )
  const newPane = useViewStore((s) => {
    const view = main.kind === 'new' ? focusedPane(s.layout).view : null
    return view?.kind === 'new' ? view : null
  })
  const projects = useProjectsStore((s) => (newPane ? s.projects : null))
  // The host New session's screen starts on: a project still selected on another host is not it.
  const newSessionHostId = useMemo(
    () => (newPane ? newSessionViewHost(newPane, projectPath, projects ?? []) : null),
    [newPane, projectPath, projects],
  )
  const botHostId = main.kind === 'bot' ? (botHome ?? botHost(main.botId)) : null

  const target = useMemo(
    () =>
      resolveShownAgent({
        main,
        newSessionHostId,
        startingSession: starting,
        bot,
        botHostId,
        botChat,
        botEmptyAgentId: emptyStart?.agentId ?? null,
        summary,
        threadSession,
        pendingSwitch,
      }),
    [
      main,
      newSessionHostId,
      starting,
      bot,
      botHostId,
      botChat,
      emptyStart?.agentId,
      summary,
      threadSession,
      pendingSwitch,
    ],
  )

  const shownHosts = useShownHostAgents()
  const targetHostId = target.agent?.hostId ?? null
  const targetAgentId = target.agent?.agentId ?? null
  const status = useAgentsStore((s) =>
    targetAgentId ? agentsOn(s, targetHostId).byId[targetAgentId] : undefined,
  )
  const { config: providerConfig, providers } = useAgentProviderConfig(targetHostId, targetAgentId)
  const providersByHost = useAgentProvidersStore((s) => s.byHost)
  const cachedEntry = useAgentOptionsStore((s) =>
    targetAgentId ? optionsOn(s, targetHostId)[targetAgentId] : undefined,
  )

  const newSessionConfig = useStartConfig(
    main.kind === 'new' && targetAgentId ? targetAgentId : null,
    undefined,
    targetHostId,
  )

  // A New session or unsent Bot chat starts on what its composer shows: the provider picked there,
  // else the Bot's model or the agent's default provider.
  const unsentBot =
    main.kind === 'bot' && bot && botChat.activeChat?.sessionId === null ? bot : null
  const provider = useMemo<SessionProviderView | null>(() => {
    const newModel = newSessionConfig?.find((o) => o.category === 'model' && isSelect(o))?.value
    const decoded = typeof newModel === 'string' ? decodeProviderModelChoice(newModel) : null
    // The model that goes with a provider only its composer names, when it can be told.
    const named = (providerId: string | null): SessionProviderView | null =>
      providerId === null
        ? null
        : target.provider?.providerId === providerId
          ? target.provider
          : decoded?.providerId === providerId
            ? { providerId, model: decoded.modelId }
            : { providerId, model: '' }
    // What the composer shows wins, unless a switch to another agent names its own provider.
    if (composerProviderId !== undefined && !pendingSwitch) return named(composerProviderId)
    if (!targetAgentId || (main.kind !== 'new' && !unsentBot)) return target.provider
    // A session being started runs on the provider its first message named, else the default.
    if (starting) {
      if (starting.provider !== undefined) return starting.provider
    } else if (draft?.agentId === targetAgentId && draft.hostId === targetHostId) {
      return named(draft.providerId)
    } else if (main.kind === 'new' && decoded) {
      return named(decoded.providerId)
    }
    const route = {
      harnessId: harnessOf(targetAgentId),
      providerConfig,
      providers,
      missingNativeSignIn:
        status !== undefined && (status.signIn === 'required' || status.account?.kind === 'none'),
    }
    return unsentBot
      ? resolveBotActiveProvider({
          ...route,
          botModel: resolveBotEmptyStart(unsentBot, emptyStart).model,
          officialModelValues: cachedEntry?.config
            .find((o) => o.category === 'model' && isSelect(o))
            ?.choices?.map((choice) => choice.value),
        })
      : resolveAgentDefaultProviderView(route)
  }, [
    composerProviderId,
    pendingSwitch,
    targetAgentId,
    targetHostId,
    target.provider,
    main.kind,
    unsentBot,
    starting,
    draft,
    newSessionConfig,
    providerConfig,
    providers,
    status,
    emptyStart,
    cachedEntry,
  ])

  const key = useMemo(() => {
    if (!targetAgentId || provider || !status) return null
    if (isAgentOfficialDisabled(providersByHost, targetHostId, status)) return null
    const keys = planAccountKeys(shownHosts.flatMap(({ agents }) => agents))
    const account = keys.of(status)
    return account === null ? ownKey(targetHostId, targetAgentId) : accountCardKey(account)
  }, [targetAgentId, provider, status, providersByHost, targetHostId, shownHosts])

  const model = useMemo<ConfigOption | undefined>(() => {
    if (!targetAgentId) return undefined
    if (provider) return modelOptionForValue(undefined, provider.model)
    const cachedModel = cachedEntry?.config.find((o) => o.category === 'model' && isSelect(o))
    if (main.kind === 'new') {
      return newSessionConfig?.find((o) => o.category === 'model' && isSelect(o)) ?? cachedModel
    }
    if (main.kind === 'bot' && bot && botChat.activeChat && botChat.activeChat.sessionId === null) {
      const resolvedEmpty = resolveBotEmptyStart(bot, emptyStart)
      return resolvedEmpty.model
        ? modelOptionForValue(cachedModel, resolvedEmpty.model)
        : cachedModel
    }
    if (pendingSwitch) {
      const pendingConfig = cachedEntry
        ? startConfig(cachedEntry, pendingSwitch.values, { startMode: true })
        : []
      const pendingModel = pendingConfig.find((o) => o.category === 'model' && isSelect(o))
      if (pendingModel) return pendingModel
      const pickedModel =
        typeof pendingSwitch.values.model === 'string' ? pendingSwitch.values.model : null
      return modelOptionForValue(cachedModel, pickedModel)
    }
    const liveModel = threadSession?.config.find((o) => o.category === 'model' && isSelect(o))
    if (liveModel) {
      const pendingValue =
        typeof liveModel.pending?.value === 'string' ? liveModel.pending.value.trim() : ''
      return pendingValue ? modelOptionForValue(liveModel, pendingValue) : liveModel
    }
    const fallbackModelValue = summary?.model ?? (main.kind === 'bot' ? (bot?.model ?? null) : null)
    return modelOptionForValue(cachedModel, fallbackModelValue)
  }, [
    targetAgentId,
    provider,
    cachedEntry,
    main.kind,
    newSessionConfig,
    bot,
    botChat.activeChat,
    emptyStart,
    pendingSwitch,
    threadSession?.config,
    summary?.model,
  ])

  return { ...target, provider, key, model, status }
}

/** Rings that fit 20 px, by how many there are. */
function ringSizes(count: number): { stroke: number; gap: number } {
  if (count <= 1) return { stroke: 2.5, gap: 0 }
  if (count === 2) return { stroke: 2.2, gap: 1.2 }
  if (count === 3) return { stroke: 1.8, gap: 1 }
  const scale = 4 / count
  return { stroke: 1.5 * scale, gap: 0.75 * scale }
}

/** A balance in its currency, or in its own units, such as credits, by their shown name. */
function balanceText(
  balance: Omit<ProviderBalance, 'label'>,
  units: Record<string, string>,
): string {
  return planBalance(balance.amount, balance.currency, units[balance.currency] ?? balance.currency)
}

function sameRingCardRef(a: RingCardRef | null, b: RingCardRef | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.key === b.key &&
    a.hostId === b.hostId &&
    a.agentId === b.agentId &&
    a.email === b.email &&
    a.providerId === b.providerId &&
    a.accountId === b.accountId &&
    Boolean(a.external) === Boolean(b.external)
  )
}

/**
 * The current account's plan windows or balance, with a popover for all accounts; without either,
 * the way to Usage while the sidebar hides its page.
 */
export function PlanRing({
  placement = 'footer',
  tabIndex,
}: {
  placement?: 'footer' | 'activity-bar'
  tabIndex?: number
} = {}) {
  const inBar = placement === 'activity-bar'
  const { t } = useTranslation(['sidebar', 'composer', 'usage', 'common'])
  const now = useNow()
  const shownTarget = useShownPlanTarget()
  const {
    hasAgent,
    key: nativeShownKey,
    agent: shownAgent,
    model: activeModel,
    provider: activeProvider,
    status: shownStatus,
  } = shownTarget
  const activeModelValue = typeof activeModel?.value === 'string' ? activeModel.value : null
  const { ringCards: cards } = useReconciledPlanCards(
    now,
    shownAgent ? shownAgent.hostId : undefined,
  )
  const shownKey = useMemo(() => {
    if (activeProvider && shownAgent) {
      return selectPlanRingExternalCardKey({
        cards: cards.map((card) => ({
          key: card.key,
          hostId: card.hostId,
          hostIds: card.hostIds,
          name: card.name,
          externalSourceTitle: card.externalSourceTitle,
          externalPooled: card.externalPooled,
          externalRoutes: card.externalRoutes,
          limits: card.limits,
          hasBalances: balanceTotal(card.balances) !== null,
          hasDisplay: hasRingDisplay(card),
        })),
        hostId: shownAgent.hostId,
        providerId: activeProvider.providerId,
        model: activeModel,
      })
    }
    return nativeShownKey
  }, [activeProvider, shownAgent, cards, activeModel, nativeShownKey])
  const windowHost = useWindowHost()
  const hostName = useHostName()
  const view = useLimitView()
  const [open, setOpen] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const closePlanPopover = useMemo(() => () => setOpen(false), [])
  useFootPopover('plan', open, closePlanPopover, true)
  const [kept, setKept] = useState<RingCardRef | null>(
    () => resolvePlanRingCard(cards, shownKey, null, hasAgent, activeModelValue).kept,
  )
  useOverlayPresence(open, { dismissible: true })

  // The custom API the ring follows: the shown session's, else on a page without an agent the one
  // it showed last. Its balance is the one Settings reads and refreshes. An external source that
  // reports this API's limits says more, so its card shows instead.
  const api =
    activeProvider && shownAgent
      ? shownKey === null
        ? { ...shownAgent, providerId: activeProvider.providerId }
        : null
      : !hasAgent && kept?.providerId !== undefined
        ? { hostId: kept.hostId, agentId: kept.agentId, providerId: kept.providerId }
        : null
  const apiProviders = useHostModelProviders(api?.hostId ?? shownAgent?.hostId ?? null)
  const apiAgentName = useAgentsStore((s) =>
    api ? agentsOn(s, api.hostId).byId[api.agentId]?.name : undefined,
  )
  const shownApi = api
    ? apiCard({
        ...api,
        harnessId: harnessOf(api.agentId),
        agentName: apiAgentName ?? agentName(api.agentId, api.hostId),
        provider: apiProviders.loaded
          ? apiProviders.providers.find((provider) => provider.id === api.providerId)
          : undefined,
        fallbackName: t('sidebar:account.customApi'),
      })
    : null

  const { card, kept: nextKept } = shownApi
    ? { card: shownApi, kept: ringCardRef(shownApi) }
    : resolvePlanRingCard(cards, shownKey, kept, hasAgent, activeModelValue)
  if (!sameRingCardRef(kept, nextKept)) setKept(nextKept)
  const keptKey = card?.key ?? null

  const expiredKey = expiredWindowKey(card, now)
  const externalSourceKey = card?.externalSourceKey ?? null
  const cardHostId = card?.hostId ?? null
  const cardRefreshable = useAgentsStore((s) =>
    card && !externalSourceKey
      ? card.hostIds.some((hostId) =>
          canRefreshExpiredAgent(agentsOn(s, hostId).byId[card.agentId], hostId),
        )
      : false,
  )
  const lastExpiredRef = useRef<string | null>(null)
  useEffect(() => {
    if (!expiredKey || !keptKey) {
      lastExpiredRef.current = null
      return
    }
    if (lastExpiredRef.current === expiredKey) return
    if (externalSourceKey) {
      lastExpiredRef.current = expiredKey
      void refreshExternalQuotas(cardHostId, { sourceKey: externalSourceKey })
      return
    }
    if (!cardRefreshable) return
    if (refreshExpiredCard(keptKey)) {
      lastExpiredRef.current = expiredKey
    }
  }, [expiredKey, keptKey, cardRefreshable, externalSourceKey, cardHostId])

  const matchesShownAgent =
    card !== null &&
    shownAgent !== null &&
    shownKey !== null &&
    (card.key === shownKey || (!shownKey.includes('\0ext:') && card.key.startsWith(`${shownKey}:`)))
  const activeRingSummary =
    card && matchesShownAgent && activeModel && card.harnessId !== 'opencode'
      ? ringSummaryFor(card.harnessId, card.limits, card.windows, now, activeModel)
      : null
  const activeHolding =
    card && matchesShownAgent && activeModel && card.harnessId !== 'opencode'
      ? limitsForModel(card.limits, activeModel)
      : undefined
  const windows = activeRingSummary?.ringWindows ?? card?.ringWindows ?? []
  const exhaustedSecondary = activeRingSummary?.exhaustedSecondary ?? card?.exhaustedSecondary ?? []
  const secondaryNote = exhaustedSecondaryText(exhaustedSecondary)
  const balance = card && windows.length === 0 ? balanceTotal(card.balances) : null
  const pending = useAgentsStore(
    (s) =>
      shownAgent !== null &&
      !activeProvider &&
      agentsOn(s, shownAgent.hostId).byId[shownAgent.agentId]?.limitsPending === true,
  )
  // With Usage out of the sidebar, the ring's place still leads there. Not before the agents are
  // known, or the button would flash where the ring is about to be.
  const usageHidden = useSettingsStore((s) => s.settings.appearance.sidebarHidden.includes('usage'))
  const agentsLoaded = useAgentsStore((s) => s.loaded)
  // An agent without limits of its own, such as one on an API key, keeps an empty ring that opens
  // the panel while other accounts have limits.
  const bare =
    !pending && card === null && hasAgent && shownAgent && shownStatus && cards.some(hasRingDisplay)
      ? bareCard(shownAgent.hostId, shownStatus)
      : null
  const ringCard =
    card !== null && (card.api !== undefined || windows.length > 0 || balance !== null)
      ? card
      : bare
  if (!ringCard && open) setOpen(false)
  if (!ringCard && hoverOpen) setHoverOpen(false)
  if (!ringCard) {
    // The agent was switched to an account whose limits are not read yet.
    return pending ? (
      <span
        role="status"
        aria-label={t('usage:limits.reading')}
        title={t('usage:limits.reading')}
        className={inBar ? 'kettu-ab-btn kettu-ab-ring' : 'ui-as-icon-btn ui-as-user-action'}
      >
        <Spinner aria-hidden className="size-4" />
      </span>
    ) : usageHidden && agentsLoaded ? (
      <UsageButton placement={placement} tabIndex={tabIndex} />
    ) : null
  }

  const accountLabel =
    windowHost.kind === 'all' && ringCard.hostScoped
      ? `${ringCard.name} · ${hostName(ringCard.hostId)}`
      : ringCard.name
  const units: Record<string, string> = {
    credits: t('usage:limits.units.credits'),
    requests: t('usage:limits.units.premiumRequests'),
  }
  const apiText = ringCard.api ? apiReadingText(ringCard.api.reading, view) : null
  const apiAmount = inBar ? null : (apiText?.amount ?? null)
  let label: string
  if (apiText) {
    const reading = apiText.ring
      ? [
          t(view === 'left' ? 'sidebar:account.ringWindowLeft' : 'sidebar:account.ringWindow', {
            window: apiText.label,
            percent: apiText.ring.percent,
          }),
          t('sidebar:account.ringReading', {
            label: t('common:planView.left'),
            value: apiText.value,
          }),
        ].join(' · ')
      : apiText.value !== null
        ? t('sidebar:account.ringReading', { label: apiText.label, value: apiText.value })
        : null
    label = reading
      ? t('sidebar:account.ring', { account: accountLabel, windows: reading })
      : accountLabel
  } else if (ringCard === bare) {
    const plan = ringCard.account?.label
    label = plan
      ? t('sidebar:account.ring', { account: accountLabel, windows: plan })
      : accountLabel
  } else if (balance) {
    const amount = balanceText(balance, units)
    label =
      balance.wallets.length > 1
        ? t('sidebar:account.ringBalanceWallets', {
            account: accountLabel,
            amount,
            wallets: balance.wallets
              .map((w) => `${balanceLabel(w.label)} ${balanceText(w, units)}`)
              .join(' · '),
          })
        : t('sidebar:account.ringBalance', { account: accountLabel, amount })
  } else {
    const base = t('sidebar:account.ring', {
      account: accountLabel,
      windows: windows
        .map((w) =>
          t(view === 'left' ? 'sidebar:account.ringWindowLeft' : 'sidebar:account.ringWindow', {
            window: windowShort({ kind: w.window, count: null, scope: w.model }),
            percent: shownPercent(w.percent, view),
          }),
        )
        .join(' · '),
    })
    label = secondaryNote ? `${base} · ${secondaryNote}` : base
  }

  const toggle = () => {
    if (!open) {
      closeFootPopovers('plan')
      setHoverOpen(false)
    }
    setOpen(!open)
  }

  return (
    <span className={inBar ? 'ui-as-anchor kettu-ab-ring-anchor' : 'kettu-plan-ring'}>
      <HoverCard
        open={hoverOpen && !open}
        onOpenChange={(next) => {
          if (next) {
            if (open || hasOtherFootPopoverOpen('plan', true)) {
              setHoverOpen(false)
              return
            }
            closeHoverFootPopovers('plan')
          }
          setHoverOpen(open ? false : next)
        }}
      >
        <HoverCardTrigger
          delay={350}
          closeDelay={120}
          render={
            <button
              type="button"
              data-ab-item={inBar ? 'planRing' : undefined}
              tabIndex={tabIndex}
              aria-label={t('sidebar:account.ringButton', { limit: label })}
              aria-expanded={open}
              aria-haspopup="dialog"
              data-open={inBar && open ? '' : undefined}
              onClick={toggle}
              className={cn(
                inBar
                  ? 'kettu-ab-btn kettu-ab-ring'
                  : 'ui-as-icon-btn ui-as-user-action kettu-plan-ring__button',
                (balance || apiAmount !== null) &&
                  (inBar ? 'kettu-ab-ring--amount' : 'kettu-plan-ring__button--amount'),
              )}
            />
          }
        >
          {apiText ? (
            <>
              <PlanRings
                rings={[{ id: 'api', percent: 0, level: 'ok', ...apiText.ring }]}
                size={20}
                {...ringSizes(1)}
                track="neutral"
                className="size-5"
              />
              {apiAmount !== null && (
                <span className="tabular text-small text-secondary">{apiAmount}</span>
              )}
            </>
          ) : balance ? (
            <span className="tabular text-small text-secondary">{balanceText(balance, units)}</span>
          ) : (
            <PlanRings
              rings={
                ringCard === bare
                  ? [{ id: 'none', percent: 0, level: 'ok' }]
                  : [...windows].reverse().map((w) => ({
                      id: w.id,
                      percent: shownPercent(w.percent, view),
                      level: w.level,
                    }))
              }
              size={20}
              {...ringSizes(Math.max(1, windows.length))}
              track="neutral"
              className="size-5"
            />
          )}
        </HoverCardTrigger>
        <HoverCardContent
          side={inBar ? 'right' : 'top'}
          align={inBar ? 'end' : 'center'}
          alignOffset={0}
          sideOffset={inBar ? 10 * uiScale() : 8}
          collisionPadding={8}
          className="w-77 max-w-[calc(100vw-16px)] p-3"
        >
          <PartBoundary>
            <PlanLimitCardDetails card={ringCard} holding={activeHolding} />
          </PartBoundary>
        </HoverCardContent>
      </HoverCard>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        side={inBar ? 'right' : 'top'}
        className={cn(
          'ui-as-user-pop kettu-plan-ring__pop',
          inBar && 'kettu-ab-pop kettu-ab-plan-pop',
        )}
      >
        {open && (
          <PartBoundary>
            <PlanPopover
              currentKey={ringCard.key}
              api={ringCard.api ? ringCard : null}
              close={() => setOpen(false)}
            />
          </PartBoundary>
        )}
      </Popover>
    </span>
  )
}
