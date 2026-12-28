import { ArrowDataTransferHorizontalIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, RetrySwitchAgentParams } from '@shared/agent-host'
import { decodeProviderModelChoice } from '@shared/agent-providers'
import { isLeftBotChat } from '@shared/bots'
import { isWorktreeUnreadable } from '@shared/git'
import { isCandidateAccountReady, selectLimitBackupAccount } from '@shared/limit-account-fallback'
import { evaluateSwitchAgentAvailability, offersRetryWithAgent } from '@shared/limit-reached-notice'
import { failedTurnRetryContent, isLatestLimitContinueNotice, type AgentId } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import { Glyph } from '@renderer/features/shell/glyph'
import { botHost, sessionHost } from '@renderer/lib/host'
import { newestLimits } from '@renderer/lib/plan-readings'
import { i18n } from '@renderer/lib/i18n'
import { useNow } from '@renderer/lib/use-now'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { usableBoundProvidersFor, useHostModelProviders } from '@renderer/stores/agent-providers'
import { useAgentSwitchStore } from '@renderer/stores/agent-switch'
import {
  agentsOn,
  isCurrentAgentChoice,
  usableAgents,
  useAgentsStore,
  usePlanReadings,
} from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { isHostOnline, otherHosts, useHostsStore, useOtherHost } from '@renderer/stores/hosts'
import { useKeptPage } from '@renderer/stores/kept-page'
import {
  findProjectForSession,
  isProjectArchived,
  useProjectsStore,
} from '@renderer/stores/projects'
import { hostOfSession, sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { openBotManage } from '@renderer/stores/view'
import { useHostAway } from '@renderer/stores/window-host'
import { AgentMenu } from './new-session/agent-menu'
import { canStart } from './new-session/start-options'
import { TrayButton } from './tray-state'
import { useLimitRetryNoticeId, useSessionView } from './use-thread'

interface Props {
  sessionId: string
  retrying: boolean
  onChoose: (target: RetrySwitchAgentParams) => void
  /** Startup and sign-in failures have no retryable turn notice. */
  tray?: boolean
  /** The retryable failure that owns this row. */
  noticeId?: string
}

const blockedHint = {
  unconfirmed: 'limitReached.unconfirmed',
  loading_agents: 'limitReached.loadingAgents',
  no_other_agent: 'limitReached.noOtherAgent',
  held_outside: 'limitReached.heldOutside',
  unavailable_session: 'limitReached.unavailable',
  running: 'limitReached.unavailable',
} as const

/** A Bot's own chats can open its defaults without changing this chat or retrying it. */
function BotChatSettings({ botId, tray }: { botId: string; tray: boolean }) {
  const { t } = useTranslation('bots')
  const exists = useBotsStore((s) => !!s.byId[botId])
  const home = useBotsStore((s) => s.homes[botId] ?? botHost(botId))
  const away = useHostAway(home)
  if (!exists || away) return null
  const open = () => openBotManage(botId, 'agent')
  return tray ? (
    <TrayButton variant="quiet" onClick={open}>
      {t('manage.botSettings')}
    </TrayButton>
  ) : (
    <Button type="button" size="compact" variant="outline" onClick={open}>
      {t('manage.botSettings')}
    </Button>
  )
}

/** Open the Bot's settings or choose an agent and retry the failed turn. */
export function BotWorkRetryActions(props: Props) {
  const limitNoticeId = useLimitRetryNoticeId(props.sessionId)
  const limit = limitNoticeId !== undefined && limitNoticeId === props.noticeId
  const botId = useSessionsStore((s) => {
    const chat = s.byId[props.sessionId]
    return chat?.origin === 'bot_main' && !isLeftBotChat(chat) ? chat.bot?.botId : null
  })
  const show = useSessionsStore((s) => {
    const summary = s.byId[props.sessionId]
    // A Bot's home may not have confirmed support yet. Explain the missing action in place.
    if (limit && summary?.origin === 'bot_work' && !summary.canRetryBotWorkWithAgent) return true
    return offersRetryWithAgent(summary, props.noticeId, limitNoticeId)
  })
  if (botId) return <BotChatSettings botId={botId} tray={!!props.tray} />
  return show ? <WorkAgentMenu {...props} limit={limit} /> : null
}

function WorkAgentMenu({
  sessionId,
  noticeId,
  retrying,
  onChoose,
  tray = false,
  limit,
}: Props & { limit: boolean }) {
  const { t } = useTranslation('session')
  const summary = useSessionsStore((s) => s.byId[sessionId])
  const session = useSessionView(sessionId)
  const hostId = summary ? hostOfSession(summary) : null
  const remote = useOtherHost(hostId)
  const away = hostId !== null && !isHostOnline(remote?.connection)
  const kept = useKeptPage(sessionId)
  const agentsLoaded = useAgentsStore((s) =>
    hostId === null ? s.loaded : s.hostsLoaded[hostId] === true,
  )
  const pending = useAgentSwitchStore((s) => !!s.pending[sessionId])
  const archived = useSessionsStore((s) => sessionArchived(s.byId, sessionId))
  const projectArchived = useProjectsStore((s) => {
    if (!summary || summary.scratch) return false
    const owner = findProjectForSession(s.projects, summary)
    return !!owner && isProjectArchived(owner)
  })
  const statuses = useAgentsStore(
    useShallow((s) => {
      const { order, byId } = agentsOn(s, hostId)
      return usableAgents(order, byId)
    }),
  )
  const readings = usePlanReadings()
  const hostOptions = useAgentOptionsStore((s) => optionsOn(s, hostId))
  const { providers, configs } = useHostModelProviders(hostId)
  const now = useNow()
  if (!summary || !session) return null
  const current = session.agentId
  const eligible = (status: AgentStatus) =>
    status.id !== current &&
    isCandidateAccountReady(status) &&
    canStart(status) &&
    (configs[status.id]?.officialDisabled !== true ||
      usableBoundProvidersFor(status.id, configs[status.id], providers).length > 0)
  const alternatives = statuses.filter(eligible)
  const availability = evaluateSwitchAgentAvailability({
    status: session.status,
    origin: summary.origin,
    currentAgentId: current,
    canRetryBotWorkWithAgent: summary.canRetryBotWorkWithAgent,
    retryableFailure: !tray,
    lastTurnReason: summary.lastTurn?.reason,
    candidates: alternatives.map(({ id }) => ({ id, startable: true })),
    agentsLoaded,
    heldOutside: session.heldOutside,
    archived: archived || projectArchived,
    away,
    locked:
      kept ||
      sessionHost(sessionId) !== hostId ||
      hostOfSession(session) !== hostId ||
      (limit && (pending || summary.agentId !== current)),
    unreadableWorktree:
      summary.worktree?.state === 'gone' && isWorktreeUnreadable(summary.worktree),
  })
  if (!availability.available) {
    if (!limit) return null
    return (
      <span role="status" className="min-w-0 text-small wrap-anywhere text-secondary">
        {t(away ? 'limitReached.offline' : blockedHint[availability.reason])}
      </span>
    )
  }

  const backup =
    summary.lastTurn?.reason === 'limit' && !summary.provider
      ? selectLimitBackupAccount({
          currentAgentId: current,
          sourceConfig: session.config,
          summaryModel: summary.model,
          now,
          candidates: alternatives
            .filter((agent) => configs[agent.id]?.officialDisabled !== true)
            .map((agent) => ({
              id: agent.id,
              name: agent.name,
              state: agent.state,
              config: hostOptions[agent.id]?.config,
              levels: hostOptions[agent.id]?.levels,
              limits: newestLimits(readings, agent),
            })),
        })
      : null
  const retry = (target: RetrySwitchAgentParams) => {
    if (retrying || sessionHost(sessionId) !== hostId) return
    const latest = useSessionsStore.getState().byId[sessionId]
    if (!latest || hostOfSession(latest) !== hostId || latest.origin !== summary.origin) return
    if (latest.origin === 'bot_work' && !latest.canRetryBotWorkWithAgent) return
    if (hostId !== null) {
      const host = otherHosts(useHostsStore.getState()).find((h) => h.id === hostId)
      if (!isHostOnline(host?.connection)) return
    }
    if (limit) {
      const replica = useThreadsStore.getState().replicas[sessionId]
      const view = replica?.state?.session
      const source = statuses.find((agent) => agent.id === current)
      if (
        !view ||
        replica.kept ||
        view.heldOutside ||
        hostOfSession(view) !== hostId ||
        view.agentId !== current ||
        latest.agentId !== current ||
        (source && !isCurrentAgentChoice(hostId, source)) ||
        latest.bot?.requestId !== summary.bot?.requestId ||
        latest.lastTurn?.reason !== 'limit' ||
        latest.lastTurn.endedAt !== summary.lastTurn?.endedAt ||
        !noticeId ||
        !isLatestLimitContinueNotice(replica.state, noticeId) ||
        !failedTurnRetryContent(replica, noticeId, latest.worktree) ||
        useAgentSwitchStore.getState().pending[sessionId]
      ) {
        return
      }
    }
    const candidate = limit
      ? alternatives.find((agent) => agent.id === target.agentId)
      : agentsOn(useAgentsStore.getState(), hostId).byId[target.agentId]
    if (!candidate || !eligible(candidate) || (limit && !isCurrentAgentChoice(hostId, candidate))) {
      return
    }
    onChoose(target)
  }
  const choose = (agentId: AgentId, model: string | null) => {
    const decoded = model && decodeProviderModelChoice(model)
    if (decoded) {
      const route = usableBoundProvidersFor(agentId, configs[agentId], providers).find(
        ({ provider }) => provider.id === decoded.providerId,
      )
      if (!route) return
      retry({
        agentId,
        provider: {
          providerId: decoded.providerId,
          model: decoded.modelId,
          protocol: route.protocol,
        },
        language: i18n.language,
      })
      return
    }
    const options = hostOptions[agentId]
    const key = options?.config.find((option) => option.category === 'model')?.id ?? 'model'
    retry({
      agentId,
      options: model ? { [key]: model } : {},
      provider: null,
      language: i18n.language,
    })
  }

  return (
    <>
      <AgentMenu
        agentId={null}
        only={eligible}
        onChoose={choose}
        hostId={hostId}
        align={tray ? 'end' : 'start'}
        trigger={
          tray ? (
            <TrayButton variant="quiet" disabled={retrying}>
              {t('limitReached.switchAgent')}
            </TrayButton>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="compact"
              disabled={retrying}
              data-limit-switch-agent=""
            >
              <Glyph icon={ArrowDataTransferHorizontalIcon} size={14} data-icon="inline-start" />
              {t('limitReached.switchAgent')}
            </Button>
          )
        }
      />
      {backup && (
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={retrying}
          data-limit-retry-backup=""
          onClick={() =>
            retry({
              agentId: backup.agentId,
              options: backup.options,
              provider: null,
              language: i18n.language,
            })
          }
        >
          <Glyph icon={RefreshIcon} size={14} data-icon="inline-start" />
          {t('limitReached.retryWithBackup', { agent: backup.name })}
        </Button>
      )}
    </>
  )
}
