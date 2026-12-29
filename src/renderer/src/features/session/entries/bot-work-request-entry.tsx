import { memo, useEffect, useMemo, useRef } from 'react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import type { ToolEntry } from '@shared/thread'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { sessionFolder } from '@renderer/lib/session-folder'
import { hostOfSessionKey, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { hostPath } from '@renderer/lib/host-paths'
import { cn } from '@renderer/lib/utils'
import { agentName as agentLabel } from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openSession } from '@renderer/stores/view'
import { useEntry, useEntryAnimation } from '../use-thread'
import { ElicitationCard, ElicitationSettled } from './elicitation-card'
import { revealWaiting } from './helpers'
import { PermissionEntry } from './permission-card'
import { WorkChangesNoticeProvider } from './work-changes-notice'
import { hasOmittedWorkChanges } from './work-changes-state'
import { PersonalAskCard, PersonalAsked } from './personal-ask-card'
import { PlanCard, PlanSettled } from './plan-card'
import { AnsweredAsk } from './question-card'
import { AskCard } from './question-round'
import { quickQuestion } from './question-state'

/**
 * An escalated request from one of a Bot's work sessions, rendered in the Bot's main chat using
 * Kettu's native permission, question, plan, or elicitation card under a link to the work session.
 * In the assistant's chat, the Bot whose job asks is named instead.
 */
export const BotWorkRequestEntry = memo(function BotWorkRequestEntry({
  sessionId,
  entryId,
}: {
  sessionId: string
  entryId: string
}) {
  const { t } = useTranslation(['bots', 'session', 'yuyu'])
  const entry = useEntry(sessionId, entryId, 'bot_work_request')
  const animation = useEntryAnimation(sessionId, entryId)
  const home = hostOfSessionKey(sessionId)
  const workHostId = entry ? resolveRecordTargetHost(home, entry.workHostId) : null
  const host = useResolvedHostLabel(entry?.workHostId, entry?.workHostName, home)
  const workSessionId = sessionKeyForHost(entry?.workSessionId, workHostId)
  const workSummary = useSessionsStore((s) => (workSessionId ? s.byId[workSessionId] : undefined))
  // A job the assistant handed out asks here in the name of the Bot doing it.
  const asker = entry?.askedBy
  const askingBot = useBotsStore((s) => (asker ? s.byId[asker.botId] : undefined))
  const askerName = askingBot?.name ?? asker?.botName
  const ref = useRef<HTMLDivElement>(null)
  const permission = entry?.permission ?? null

  useEffect(() => {
    if (permission) revealWaiting(ref.current)
  }, [permission])

  const synthetic = useMemo<ToolEntry | null>(() => {
    if (!entry) return null
    return {
      kind: 'tool',
      id: entry.id,
      title: entry.toolTitle,
      titleTemplate: entry.toolTitleTemplate,
      toolKind: entry.toolKind,
      status: entry.permission ? 'pending' : 'completed',
      locations: entry.locations,
      content: entry.content ?? [],
      ...(entry.rawInput !== undefined ? { rawInput: entry.rawInput } : {}),
      ...(entry.commandInput ? { commandInput: entry.commandInput } : {}),
      ...(entry.reason ? { description: entry.reason } : {}),
      permission: entry.permission,
      permissionResult: entry.permissionResult,
      ...(entry.permission?.plan ? { planVersion: 1 } : {}),
      ...(entry.permission?.elicitation
        ? {
            elicitation: {
              server: entry.permission.elicitation.server,
              kind: entry.permission.elicitation.kind,
              ...(entry.permission.elicitation.kind === 'url'
                ? { url: entry.permission.elicitation.url }
                : {}),
            },
          }
        : {}),
    }
  }, [entry])

  if (!entry || !synthetic) return null

  const workAgentName = askerName ?? agentLabel(entry.workAgentId, workHostId)
  const workFolder =
    workSummary && (!entry.workHostId || workHostId)
      ? hostPath(sessionFolder(workSummary))
      : (entry.workProjectPath ?? '')
  const target = (
    <span className="text-xs wrap-anywhere text-secondary">
      {markHidden(host || entry.workHostId || home || t('bots:thisComputer'))} ·{' '}
      {workFolder ? markHidden(workFolder) : t('bots:work.projectUnknown')}
    </span>
  )
  const openWork = () => {
    openSession(workSessionId ?? entry.workSessionId, workSummary?.projectPath ?? '')
  }

  const job = (
    <button
      type="button"
      className="inline-flex min-w-0 items-center gap-0.5 rounded-sm font-medium text-secondary outline-none transition-colors hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline"
      onClick={openWork}
    >
      <span className="truncate">{entry.workSessionTitle}</span>
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        strokeWidth={1.9}
        aria-hidden
        className="size-3 shrink-0 opacity-70"
      />
    </button>
  )

  let card: React.ReactNode
  const result = entry.permissionResult
  if (asker && askerName) {
    const from = { id: asker.botId, name: askerName, avatar: askingBot?.avatar }
    const asks = quickQuestion(permission?.questions)
    const answers = !permission && typeof result === 'object' ? result?.questions : undefined
    if (permission && asks) {
      return (
        <div data-entry-id={entry.id} className={cn('min-w-0', animation)}>
          <PersonalAskCard
            key={permission.requestId}
            ref={ref}
            sessionId={sessionId}
            requestId={permission.requestId}
            asker={from}
            job={
              <>
                {job}
                {target}
              </>
            }
            question={asks}
          />
        </div>
      )
    }
    if (answers?.length === 1 && typeof result === 'object') {
      return (
        <div data-entry-id={entry.id} className={cn('min-w-0', animation)}>
          <PersonalAsked
            ref={ref}
            asker={from}
            asked={answers[0]!}
            device={result?.device?.name ?? null}
          />
        </div>
      )
    }
  }
  if (permission) {
    const common = {
      ref,
      sessionId,
      entry: synthetic,
      agentName: workAgentName,
      className: 'min-w-0',
    }
    if (permission.plan) {
      card = <PlanCard key={permission.requestId} {...common} allowStop={false} />
    } else if (permission.elicitation) {
      card = <ElicitationCard key={permission.requestId} {...common} />
    } else if (permission.questions) {
      card = (
        <AskCard
          key={permission.requestId}
          {...common}
          agentIdOverride={entry.workAgentId}
          hostIdOverride={workHostId}
          askingBotId={asker?.botId}
        />
      )
    } else {
      card = (
        <WorkChangesNoticeProvider onOpen={hasOmittedWorkChanges(entry) ? openWork : null}>
          <PermissionEntry
            key={permission.requestId}
            {...common}
            projectPath={workFolder}
            media={[]}
            agentIdOverride={entry.workAgentId}
            hostIdOverride={workHostId}
            configSessionId={workSessionId ?? entry.workSessionId}
            hideStepCard
          />
        </WorkChangesNoticeProvider>
      )
    }
  } else if (typeof result === 'object' && result?.questions) {
    card = (
      <div ref={ref} data-entry-id={entry.id} className="min-w-0">
        <AnsweredAsk questions={result.questions} device={result.device?.name ?? null} />
      </div>
    )
  } else if (synthetic.planVersion !== undefined) {
    card = (
      <div ref={ref} data-entry-id={entry.id} className="min-w-0">
        <PlanSettled sessionId={sessionId} entry={synthetic} />
      </div>
    )
  } else if (synthetic.elicitation) {
    card = (
      <div ref={ref} data-entry-id={entry.id} className="min-w-0">
        <ElicitationSettled sessionId={sessionId} entry={synthetic} />
      </div>
    )
  } else {
    card = (
      <PermissionEntry
        ref={ref}
        sessionId={sessionId}
        entry={synthetic}
        projectPath={workFolder}
        agentName={workAgentName}
        media={[]}
        agentIdOverride={entry.workAgentId}
        hostIdOverride={workHostId}
        configSessionId={workSessionId ?? entry.workSessionId}
        hideStepCard
      />
    )
  }

  return (
    <div data-entry-id={entry.id} className={cn('flex min-w-0 flex-col gap-1.5', animation)}>
      <div className="ks-from__head">
        {asker && askerName ? (
          <>
            {askingBot && (
              <BotAvatar avatar={askingBot.avatar} name={askerName} botId={asker.botId} size={16} />
            )}
            <span className="shrink-0">
              <b className="font-semibold text-foreground">{askerName}</b>{' '}
              {t('yuyu:personalAgent.asksYou')}
            </span>
          </>
        ) : (
          <>
            <AgentMark agent={entry.workAgentId} size={12} hostId={workHostId} />
            <span>{t('bots:work.escalatedFrom')}</span>
          </>
        )}
        {job}
      </div>
      {target}
      {card}
    </div>
  )
})
