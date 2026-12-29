import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowDataTransferHorizontalIcon, PieChartIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import {
  decodeProviderModelChoice,
  resolveProviderRoute,
  routeUpstreamProtocol,
  supportsModelProviders,
} from '@shared/agent-providers'
import { SUBSCRIPTION_NOTICES } from '@shared/subscription-expiry'
import type { LastTurn } from '@shared/agent-host'
import { harnessOf } from '@shared/agents'
import { isQuotaLimitLastTurn } from '@shared/at-limit'
import { isWorktreeUnreadable } from '@shared/git'
import { selectLimitBackupAccount } from '@shared/limit-account-fallback'
import { showsLimitNotice, type LimitNoticeRef } from '@shared/limit-notice-memory'
import {
  evaluateSwitchAgentAvailability,
  formatLimitResetTime,
  resolveLimitReachedNotice,
} from '@shared/limit-reached-notice'
import { planAccountKey } from '@shared/plan-accounts'
import { hostKnownSince, SINCE_KETTU_0_1_112 } from '@shared/yuyu/kettu-version'
import type { AgentId, ConfigOption, SessionProviderView } from '@shared/thread'
import { retrySession } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph } from '@renderer/features/shell/glyph'
import { resetTime } from '@renderer/lib/format'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { errorMessage, host, sessionHost } from '@renderer/lib/host'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { errorMessage, host } from '@renderer/lib/host'
=======
import { errorMessage, host } from '@renderer/lib/host'
import {
  dispatchCancelContinue,
  dispatchPlanContinue,
  remoteSessionActionError,
} from '@renderer/lib/remote-session-compat'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
import { hostOfPath } from '@renderer/lib/host-paths'
import { currentLocale, i18n } from '@renderer/lib/i18n'
import { newestLimits } from '@renderer/lib/plan-readings'
import { useNow } from '@renderer/lib/use-now'
import { hostVersionOf } from '@renderer/lib/workflow-host-save'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useHostModelProviders } from '@renderer/stores/agent-providers'
import {
  dropStagedSwitch,
  setPendingSwitch,
  useAgentSwitchStore,
} from '@renderer/stores/agent-switch'
import {
  agentsOn,
  isAgentRemoved,
  usableAgents,
  useAgentsStore,
  usePlanReadings,
} from '@renderer/stores/agents'
import { isHostOnline, useOtherHost } from '@renderer/stores/hosts'
import {
  limitNoticeShown,
  limitsRead,
  muteLimitNotice,
  useLimitNoticesStore,
} from '@renderer/stores/limit-notices'
import {
  findProjectForSession,
  isProjectArchived,
  useProjectsStore,
} from '@renderer/stores/projects'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { setUsageHostFilter, useUsageStore } from '@renderer/stores/usage'
import { openUsage, THIS_COMPUTER } from '@renderer/stores/view'
import { carriedProvider } from './composer/carried-provider'
import { setDraftDelegateTarget } from './composer/delegation'
import { ButtonAgentMark, HoldMark } from './limit-marks'
import { AgentMenu } from './new-session/agent-menu'
import { canStart } from './new-session/start-options'
import { useLimitRetryNoticeId, useSessionView } from './use-thread'

const valuesOf = (config: readonly ConfigOption[]): Record<string, string | boolean> =>
  Object.fromEntries(config.map((o) => [o.id, o.value]))

function spaceAfterLatin(name: string, locale: string): string {
  return locale.startsWith('zh') && /[A-Za-z0-9]$/.test(name) ? `${name} ` : name
}

/** Shows a limit's notice unless it was told elsewhere in this period, and records it as told. */
function OncePerPeriod({ notice, children }: { notice: LimitNoticeRef; children: ReactNode }) {
  const { account, window, kind, resetsAt, by } = notice
  const now = useNow()
  const shows = useLimitNoticesStore((s) => showsLimitNotice(s.shown, notice, now))
  useEffect(() => {
    if (shows) limitNoticeShown({ account, window, kind, resetsAt, by })
  }, [shows, account, window, kind, resetsAt, by])
  return shows ? children : null
}

/**
 * The stopped session keeps its controls. Only a note about other models is shown once per
 * period. A suggested account is used only when the user explicitly retries with it.
 */
export const LimitReachedNotice = memo(function LimitReachedNotice({
  sessionId,
  agentName,
  locked = false,
}: {
  sessionId: string
  agentName: string
  /** True when the enclosing surface locks messaging (for example a paused Bot). */
  locked?: boolean
}) {
  const { t } = useTranslation('session')
  const keptPage = useKeptPage(sessionId)
  const summaryProjectPath = useSessionsStore((s) => s.byId[sessionId]?.projectPath)
  const summaryProjectOwner = useSessionsStore((s) => s.byId[sessionId]?.projectOwner)
  const summaryScratch = useSessionsStore((s) => s.byId[sessionId]?.scratch ?? false)
  const summaryAgentId = useSessionsStore((s) => s.byId[sessionId]?.agentId ?? null)
  const summaryOrigin = useSessionsStore((s) => s.byId[sessionId]?.origin)
  const summaryModel = useSessionsStore((s) => s.byId[sessionId]?.model ?? null)
  const summaryWaitingBackground = useSessionsStore(
    (s) => s.byId[sessionId]?.phase === 'waiting_background',
  )
  const unreadableWorktree = useSessionsStore((s) => {
    const wt = s.byId[sessionId]?.worktree
    return Boolean(wt?.state === 'gone' && isWorktreeUnreadable(wt))
  })
  const limitLastTurnFlat = useSessionsStore(
    useShallow((s) => {
      const turn = s.byId[sessionId]?.lastTurn
      if (!isQuotaLimitLastTurn(turn)) return null
      return {
        reason: turn.reason,
        failureReason: turn.failureReason,
        endedAt: turn.endedAt,
        continuesAt: turn.continuesAt,
        hasLimit: turn.limit !== undefined,
        limitWindow: turn.limit?.window,
        limitLabel: turn.limit?.label,
        limitAccount: turn.limit?.account,
        limitResetsAt: turn.limit?.resetsAt ?? null,
      }
    }),
  )
  const limitLastTurn = useMemo<LastTurn | null>(() => {
    if (!limitLastTurnFlat) return null
    return {
      reason: limitLastTurnFlat.reason,
      ...(limitLastTurnFlat.failureReason
        ? { failureReason: limitLastTurnFlat.failureReason }
        : {}),
      endedAt: limitLastTurnFlat.endedAt,
      ...(limitLastTurnFlat.continuesAt !== undefined
        ? { continuesAt: limitLastTurnFlat.continuesAt }
        : {}),
      ...(limitLastTurnFlat.hasLimit &&
      limitLastTurnFlat.limitWindow !== undefined &&
      limitLastTurnFlat.limitLabel !== undefined &&
      limitLastTurnFlat.limitAccount !== undefined
        ? {
            limit: {
              window: limitLastTurnFlat.limitWindow,
              label: limitLastTurnFlat.limitLabel,
              account: limitLastTurnFlat.limitAccount,
              resetsAt: limitLastTurnFlat.limitResetsAt,
            },
          }
        : {}),
    }
  }, [limitLastTurnFlat])
  const lastTurnEndedAt = useSessionsStore((s) => s.byId[sessionId]?.lastTurn?.endedAt ?? 0)
  const summaryExists = summaryProjectPath !== undefined && summaryOrigin !== undefined
  const session = useSessionView(sessionId)
  const hostId = summaryProjectPath !== undefined ? hostOfPath(summaryProjectPath) : null
  const otherHost = useOtherHost(hostId)
  const away = hostId !== null && !isHostOnline(otherHost?.connection)
  const sessionIsArchived = useSessionsStore((s) => sessionArchived(s.byId, sessionId))
  const projectArchived = useProjectsStore((s) => {
    if (summaryProjectPath === undefined || summaryScratch) return false
    const owner = findProjectForSession(s.projects, {
      projectPath: summaryProjectPath,
      projectOwner: summaryProjectOwner,
    })
    return Boolean(owner && isProjectArchived(owner))
  })
  const archived = sessionIsArchived || projectArchived
  const agentId = session?.agentId ?? summaryAgentId
  const agent = useAgentsStore((s) => (agentId ? agentsOn(s, hostId).byId[agentId] : undefined))
  const agentRemoved = useAgentsStore((s) => (agentId ? isAgentRemoved(s, agentId, hostId) : false))
  const agentOff = agent?.disabled === true
  const hasPendingSwitch = useAgentSwitchStore((s) => Boolean(s.pending[sessionId]))
  const agentsLoaded = useAgentsStore((s) =>
    hostId === null ? s.loaded : s.hostsLoaded[hostId] === true,
  )
  const agentStatuses = useAgentsStore(
    useShallow((s) => {
      const { order, byId } = agentsOn(s, hostId)
      return usableAgents(order, byId)
    }),
  )
  const hostOptions = useAgentOptionsStore((s) => optionsOn(s, hostId))
  const { providers: hostProviders, configs: hostProviderConfigs } = useHostModelProviders(hostId)
  const inlineRetry = useLimitRetryNoticeId(sessionId) !== undefined
  const readings = usePlanReadings()
  const agentOfficialDisabled = Boolean(
    agent &&
    (agent.officialDisabled === true ||
      (supportsModelProviders(agent.harnessId) &&
        hostProviderConfigs[agent.id]?.officialDisabled === true)),
  )
  const limits = useMemo(
    () => (agent && !agentOfficialDisabled ? newestLimits(readings, agent) : []),
    [readings, agent, agentOfficialDisabled],
  )
  const accountKey = (agent && planAccountKey(agent)) ?? `${hostId ?? ''}\n${agentId ?? ''}`
  useEffect(() => limitsRead(accountKey, limits), [accountKey, limits])
  const now = useNow()
  // The session and agent whose retry/toggle was started; another session or agent starts unpressed.
  const retryKey = `${sessionId}\n${agentId ?? ''}`
  const [retryingKey, setRetryingKey] = useState<string | null>(null)
  const [togglingContinue, setTogglingContinue] = useState(false)
  const retryingBackup = retryingKey === retryKey

  const candidates = useMemo(
    () =>
      agentStatuses.map((status) => ({
        id: status.id,
        registered: status.registered,
        disabled: status.disabled,
        hidden: status.hidden,
        startable: canStart(status),
      })),
    [agentStatuses],
  )

  const backup = useMemo(() => {
    if (inlineRetry || !agentId || !session || !summaryExists) return null
    return selectLimitBackupAccount({
      currentAgentId: agentId,
      sourceConfig: session.config,
      summaryModel,
      now,
      candidates: agentStatuses
        .filter(
          (status) =>
            !(
              supportsModelProviders(status.harnessId) &&
              hostProviderConfigs[status.id]?.officialDisabled === true
            ),
        )
        .map((status) => ({
          id: status.id,
          name: status.name,
          state: status.state,
          registered: status.registered,
          disabled: status.disabled,
          hidden: status.hidden,
          uninstalled: status.uninstalled,
          signIn: status.signIn,
          credentialExpired: status.credentialExpired,
          subscription: status.subscription,
          startable: canStart(status),
          config: hostOptions[status.id]?.config,
          levels: hostOptions[status.id]?.levels,
          limits: newestLimits(readings, status),
        })),
    })
  }, [
    inlineRetry,
    agentId,
    session,
    summaryExists,
    summaryModel,
    now,
    agentStatuses,
    hostOptions,
    readings,
    hostProviderConfigs,
  ])

  if (!summaryExists || !session || !agentId) return null
  if (SUBSCRIPTION_NOTICES && agent?.subscription?.stopped) return null

  const status = session.status
  const waitingBackground =
    status === 'running' && (session.waitingBackground === true || summaryWaitingBackground)

  const notice = resolveLimitReachedNotice({
    status,
    waitingBackground,
    origin: summaryOrigin,
    config: session.config,
    summaryModel,
    limits,
    lastTurn: limitLastTurn,
    provider: session.provider,
    pendingProvider: session.pendingProvider,
    accountLabel: agent?.account?.label,
    agentName,
    hasPendingSwitch,
    mustSwitch: agentRemoved || agentOff,
    archived,
    away,
    unreadableWorktree,
    locked: locked || sessionHost(sessionId) !== hostId,
    now,
  })
  if (!notice) return null

  const noticeRef: LimitNoticeRef = {
    account: accountKey,
    window: notice.window,
    kind: notice.kind,
    resetsAt: notice.resetsAt,
    // The stopped session keeps its card; a note that needs nothing goes with the next turn.
    by: notice.kind === 'stopped' ? sessionId : `${sessionId}:${lastTurnEndedAt}`,
  }
  const resetText = formatLimitResetTime(notice.resetsAt, now, currentLocale())
  const resetBadge = resetText ? t('limitReached.resets', { time: resetText }) : null

  const handleViewUsage = () => {
    const currentFilter = useUsageStore.getState().hostFilter
    if (currentFilter !== null) {
      const target = hostId ?? THIS_COMPUTER
      if (currentFilter !== target) setUsageHostFilter(target)
    }
    openUsage()
  }

  const commonActions = (
    <>
      <Button variant="outline" size="sm" onClick={handleViewUsage} data-limit-view-usage="">
        <Glyph icon={PieChartIcon} size={14} data-icon="inline-start" />
        {t('limitReached.viewUsage')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => muteLimitNotice(noticeRef)}
        data-limit-mute=""
      >
        {t('limitReached.mute')}
      </Button>
    </>
  )

  if (notice.kind === 'other_models') {
    return (
      <OncePerPeriod notice={noticeRef}>
        <section
          className="ks-limit-notice ks-limit-notice--note"
          role="status"
          aria-label={t('limitReached.otherModels')}
          data-limit-other-models=""
          data-limit-window={notice.window}
        >
          <span className="ks-limit-notice__ring" aria-hidden="true" />
          <div className="ks-limit-notice__body">
            <div className="ks-limit-notice__head">
              <h3 className="ks-limit-notice__title">{t('limitReached.otherModels')}</h3>
              {resetBadge && <span className="ks-limit-notice__reset tabular">{resetBadge}</span>}
            </div>
            {notice.account && <p className="ks-limit-notice__account">{notice.account}</p>}
            <div className="ks-limit-notice__actions">{commonActions}</div>
          </div>
        </section>
      </OncePerPeriod>
    )
  }

  const switchAvailability = evaluateSwitchAgentAvailability({
    status,
    waitingBackground,
    origin: summaryOrigin,
    currentAgentId: agentId,
    candidates,
    agentsLoaded,
    heldOutside: session.heldOutside === true,
    archived,
    away,
    unreadableWorktree,
    locked,
  })

  const canRetryWithBackup =
    backup !== null && switchAvailability.available && limitLastTurn !== null
  const version = hostVersionOf(hostId)
  const canPlan = version === null || hostKnownSince(version, SINCE_KETTU_0_1_112)
  const locale = currentLocale()
  const spacedAgent = spaceAfterLatin(agentName, locale)
  const planned = notice.continuesAt !== null
  const continueClock = planned ? resetTime(notice.continuesAt!, now) : null
  const resetClock = notice.resetsAt !== null ? resetTime(notice.resetsAt, now) : null
  const holdTitle = planned
    ? t('limitReached.hold.waitingTitle', { time: continueClock })
    : t('limitReached.hold.stoppedTitle')
  const holdBody = planned
    ? notice.resetsAt !== null
      ? t('limitReached.hold.waitingOwn', { agent: spacedAgent })
      : t('limitReached.hold.waitingRetry', { agent: spacedAgent })
    : resetClock
      ? t('limitReached.hold.stoppedWithReset', { agent: spacedAgent, time: resetClock })
      : notice.resetPassed
        ? t('limitReached.hold.stoppedAfterReset', { agent: spacedAgent })
        : t('limitReached.hold.stoppedUnknown', { agent: spacedAgent })

  const handleCancelContinue = () => {
    if (pageIsKept(sessionId) || togglingContinue || retryingBackup) return
    setTogglingContinue(true)
    dispatchCancelContinue(sessionId)
      .catch((e: unknown) =>
        toast(
          remoteSessionActionError(
            'sessions.cancelContinue',
            sessionId,
            e,
            t('continueLimit.cancelFailed'),
          ),
        ),
      )
      .finally(() => setTogglingContinue(false))
  }

  const handlePlanContinue = () => {
    if (!canPlan) return
    if (pageIsKept(sessionId) || togglingContinue || retryingBackup) return
    setTogglingContinue(true)
    dispatchPlanContinue(sessionId)
      .catch((e: unknown) => toast(remoteSessionActionError('sessions.planContinue', sessionId, e)))
      .finally(() => setTogglingContinue(false))
  }

  const handleContinueNow = () => {
    if (pageIsKept(sessionId) || togglingContinue || retryingBackup) return
    setTogglingContinue(true)
    retrySession(sessionId)
      .catch((e: unknown) => toast(errorMessage(e)))
      .finally(() => setTogglingContinue(false))
  }

  const disabledHint = !switchAvailability.available
    ? switchAvailability.reason === 'held_outside'
      ? t('limitReached.heldOutside')
      : switchAvailability.reason === 'loading_agents'
        ? t('limitReached.loadingAgents')
        : t('limitReached.noOtherAgent')
    : null

  const handleSetOption = (optionId: string, value: string | boolean) => {
    if (pageIsKept(sessionId)) return
    void host('sessions.setConfigOption', { sessionId, optionId, value }).catch((e: unknown) =>
      toast(errorMessage(e)),
    )
  }

  const handleChooseAgent = (chosenAgentId: AgentId, modelValue: string | null) => {
    if (pageIsKept(sessionId)) return
    dropStagedSwitch(sessionId)
    setDraftDelegateTarget(sessionId, null)
    const decoded = modelValue ? decodeProviderModelChoice(modelValue) : null
    if (decoded) {
      const provider = hostProviders.find((p) => p.id === decoded.providerId)
      const binding = hostProviderConfigs[chosenAgentId]?.bindings.find(
        (b) => b.providerId === decoded.providerId,
      )
      const protocol = provider
        ? routeUpstreamProtocol(resolveProviderRoute(harnessOf(chosenAgentId), provider, binding))
        : null
      const nextProvider: SessionProviderView = {
        providerId: decoded.providerId,
        model: decoded.modelId,
        ...(protocol ? { protocol } : {}),
      }
      if (chosenAgentId === session.agentId) {
        void host('sessions.setProvider', {
          sessionId,
          provider: nextProvider,
          sameProtocol: true,
        }).catch((e: unknown) => toast(errorMessage(e)))
        emitAppEvent({ kind: 'focus-composer', sessionId })
        return
      }
      setPendingSwitch(sessionId, {
        agentId: chosenAgentId,
        values: {},
        provider: nextProvider,
        summarize: false,
      })
      emitAppEvent({ kind: 'focus-composer', sessionId })
      return
    }
    if (chosenAgentId === session.agentId) {
      const own = session.config.find((o) => o.category === 'model')
      if (own && modelValue !== null && modelValue !== own.value) {
        handleSetOption(own.id, modelValue)
      }
      emitAppEvent({ kind: 'focus-composer', sessionId })
      return
    }
    const entry = optionsOn(useAgentOptionsStore.getState(), hostId)[chosenAgentId]
    const modelId = entry?.config.find((o) => o.category === 'model')?.id ?? 'model'
    const carried =
      modelValue === null
        ? carriedProvider(
            chosenAgentId,
            session.provider ?? null,
            hostProviders,
            hostProviderConfigs,
          )
        : null
    setPendingSwitch(sessionId, {
      agentId: chosenAgentId,
      values: modelValue !== null ? { [modelId]: modelValue } : {},
      ...(carried ? { provider: carried } : {}),
      summarize: false,
    })
    emitAppEvent({ kind: 'focus-composer', sessionId })
  }

  const handleRetryWithBackup = () => {
    if (pageIsKept(sessionId)) return
    if (!backup || retryingBackup || togglingContinue) return
    setRetryingKey(retryKey)
    setDraftDelegateTarget(sessionId, null)
    const language = i18n.language || undefined
    retrySession(sessionId, {
      switchAgent: {
        agentId: backup.agentId,
        options: backup.options,
        provider: null,
        ...(language ? { language } : {}),
      },
    })
      .then((result) => {
        if (result === 'skipped') setRetryingKey(null)
      })
      .catch((e: unknown) => {
        toast(errorMessage(e))
        setRetryingKey(null)
      })
  }

  return (
    <section
      className="ks-limit-hold"
      role="status"
      aria-label={holdTitle}
      data-limit-reached-notice=""
      data-limit-window={notice.window}
      data-limit-state={planned ? 'waiting' : 'stopped'}
    >
      <HoldMark agentId={agentId} hostId={hostId} waiting={planned} />
      <div className="ks-limit-hold__body">
        <h3 className="ks-limit-hold__title tabular">{holdTitle}</h3>
        <p className="ks-limit-hold__text">{holdBody}</p>
        <div className="ks-limit-hold__actions">
          {planned ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={keptPage || togglingContinue || retryingBackup}
              onClick={handleCancelContinue}
              data-limit-cancel-continue=""
            >
              {t('limitReached.hold.dontContinue')}
            </Button>
          ) : notice.resetPassed ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={keptPage || togglingContinue || retryingBackup}
              onClick={handleContinueNow}
              data-limit-continue-now=""
            >
              {t('limitReached.hold.continueNow')}
            </Button>
          ) : canPlan ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={keptPage || togglingContinue || retryingBackup}
              onClick={handlePlanContinue}
              data-limit-plan-continue=""
            >
              {t('limitReached.hold.continueAtReset')}
            </Button>
          ) : null}
          {canRetryWithBackup && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={keptPage || retryingBackup || togglingContinue}
              title={
                backup.remainingPercent !== null
                  ? t('limitReached.backupAvailable', {
                      agent: backup.name,
                      percent: backup.remainingPercent,
                    })
                  : t('limitReached.backupAvailableNoPercent', { agent: backup.name })
              }
              onClick={handleRetryWithBackup}
              data-limit-retry-backup=""
            >
              {retryingBackup ? (
                <Spinner className="size-3.5" />
              ) : (
                <ButtonAgentMark agentId={backup.agentId} hostId={hostId} />
              )}
              {t('limitReached.retryWithBackup', { agent: backup.name })}
            </Button>
          )}
          {inlineRetry ? null : switchAvailability.available ? (
            <AgentMenu
              agentId={session.agentId}
              values={valuesOf(session.config)}
              liveConfig={session.config.length > 0 ? session.config : undefined}
              onValues={handleSetOption}
              onChoose={handleChooseAgent}
              hostId={hostId}
              align="start"
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={keptPage || togglingContinue || retryingBackup}
                  data-limit-switch-agent=""
                >
                  <Glyph
                    icon={ArrowDataTransferHorizontalIcon}
                    size={14}
                    data-icon="inline-start"
                  />
                  {t('limitReached.hold.switchAgent')}
                </Button>
              }
            />
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-description={disabledHint ?? undefined}
                      disabled
                      data-limit-switch-agent=""
                    >
                      <Glyph
                        icon={ArrowDataTransferHorizontalIcon}
                        size={14}
                        data-icon="inline-start"
                      />
                      {t('limitReached.hold.switchAgent')}
                    </Button>
                  </span>
                }
              />
              {disabledHint && <TooltipContent side="top">{disabledHint}</TooltipContent>}
            </Tooltip>
          )}
        </div>
      </div>
    </section>
  )
})
