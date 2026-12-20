import { ArrowDataTransferHorizontalIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus, RetrySwitchAgentParams } from '@shared/agent-host'
import { decodeProviderModelChoice } from '@shared/agent-providers'
import { isWorktreeUnreadable } from '@shared/git'
import { isCandidateAccountReady, selectLimitBackupAccount } from '@shared/limit-account-fallback'
import { evaluateSwitchAgentAvailability } from '@shared/limit-reached-notice'
import type { AgentId } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import { Glyph } from '@renderer/features/shell/glyph'
import { newestLimits } from '@renderer/lib/plan-readings'
import { i18n } from '@renderer/lib/i18n'
import { useNow } from '@renderer/lib/use-now'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { usableBoundProvidersFor, useHostModelProviders } from '@renderer/stores/agent-providers'
import { agentsOn, usableAgents, useAgentsStore, usePlanReadings } from '@renderer/stores/agents'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import {
  findProjectForSession,
  isProjectArchived,
  useProjectsStore,
} from '@renderer/stores/projects'
import { hostOfSession, sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { AgentMenu } from './new-session/agent-menu'
import { canStart } from './new-session/start-options'
import { TrayButton } from './tray-state'
import { useSessionView } from './use-thread'

interface Props {
  sessionId: string
  retrying: boolean
  onChoose: (target: RetrySwitchAgentParams) => void
  /** Startup and sign-in failures have no retryable turn notice. */
  tray?: boolean
  /** Notice id marked by the host as an account or model failure. */
  noticeId?: string
}

/** The work thread has no composer to consume a pending switch. Choose and retry in one request. */
export function BotWorkRetryActions(props: Props) {
  const available = useSessionsStore((s) => {
    const summary = s.byId[props.sessionId]
    return (
      (summary?.origin === 'bot_work' && summary.canRetryBotWorkWithAgent === true) ||
      (summary?.origin === 'user' &&
        props.noticeId !== undefined &&
        summary.lastTurn?.reason === 'failed' &&
        summary.lastTurn.switchAgentNoticeId === props.noticeId)
    )
  })
  return available ? <WorkAgentMenu {...props} /> : null
}

function WorkAgentMenu({ sessionId, retrying, onChoose, tray = false }: Props) {
  const { t } = useTranslation('session')
  const summary = useSessionsStore((s) => s.byId[sessionId])
  const session = useSessionView(sessionId)
  const hostId = summary ? hostOfSession(summary) : null
  const remote = useOtherHost(hostId)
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
    heldOutside: session.heldOutside,
    archived: archived || projectArchived,
    away: hostId !== null && (!remote || isAway(remote.connection)),
    unreadableWorktree:
      summary.worktree?.state === 'gone' && isWorktreeUnreadable(summary.worktree),
  })
  if (!availability.available) return null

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
  const choose = (agentId: AgentId, model: string | null) => {
    if (retrying || !alternatives.some((a) => a.id === agentId)) return
    const decoded = model && decodeProviderModelChoice(model)
    if (decoded) {
      const route = usableBoundProvidersFor(agentId, configs[agentId], providers).find(
        ({ provider }) => provider.id === decoded.providerId,
      )
      if (!route) return
      onChoose({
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
    onChoose({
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
            onChoose({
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
