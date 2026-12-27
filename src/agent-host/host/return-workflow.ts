import type { FromSession } from '@shared/thread'
import type { TaskView } from '@shared/workflow'
import type { AgentHost } from '../host'
import { deliveryOf } from '../workflow/views'
import {
  finalStepDisplayName,
  formatWorkflowCompletionReport,
  selectFinalTaskRounds,
  workflowCompletionFromSession,
  type FinalStepOutcome,
} from '../workflow/completion-report'

type DeliveryHost = Pick<
  AgentHost,
  'agents' | 'bots' | 'diagnostics' | 'dispatcher' | 'sessions' | 'tasks' | 'workflowSuggestions'
>

/** Return the card to its source and decide whether a report should start another turn. */
export async function returnWorkflow(
  host: DeliveryHost,
  view: TaskView,
  written: boolean,
): Promise<void> {
  const from = view.from
  if (!from) return
  const writtenBy = written
    ? (host.workflowSuggestions.draftAgent(view.workflowId) ??
      host.sessions.sessionAgent(from.sessionId))
    : null
  const source = host.sessions.sessionInfo(from.sessionId)
  const hold =
    source?.origin === 'user' &&
    !source.startedBy &&
    !source.botId &&
    !host.bots.botIdOfMainSession(from.sessionId) &&
    !host.bots.botIdOfChat(from.sessionId) &&
    !host.tasks.fromOutside(view.id) &&
    !host.tasks.startOf(view.id)?.channel
  const delivery = deliveryOf(view, writtenBy, Date.now())
  try {
    if (!hold || view.status === 'cancelled')
      await host.sessions.taskDelivered(from.sessionId, delivery)
  } catch (error) {
    host.diagnostics.log('warn', `Could not deliver task ${view.id}: ${(error as Error).message}`)
  }
  if (view.status !== 'done' && view.status !== 'dropped') return
  try {
    const finalRounds = selectFinalTaskRounds(view)
    const finalSteps: FinalStepOutcome[] = await Promise.all(
      finalRounds.map(async (round) => {
        let latestReply: string | null = null
        if (round.sessionId) {
          if (round.hostId) {
            try {
              const inspected = await host.dispatcher.inspectRemoteSession(
                round.hostId,
                round.sessionId,
              )
              latestReply = inspected.lastReply
            } catch (error) {
              host.diagnostics.log(
                'warn',
                `Could not inspect remote workflow step ${round.hostId}:${round.sessionId}: ${(error as Error).message}`,
              )
            }
          } else if (host.sessions.has(round.sessionId)) {
            await host.sessions.waitForTurnIdle(round.sessionId, 15_000).catch(() => {})
            latestReply = await host.sessions.lastReply(round.sessionId).catch(() => null)
          }
        }
        const agentName = round.by ? host.agents.name(round.by.agentId) || round.by.agentId : null
        return {
          round,
          stepName: finalStepDisplayName(view, round),
          agentName,
          latestReply,
        }
      }),
    )
    const reportText = formatWorkflowCompletionReport(view, finalSteps, undefined, hold)
    if (hold) {
      const last = finalSteps.at(-1)
      const conclusion = last?.round.note?.trim() || last?.latestReply?.trim()
      await host.sessions.taskDelivered(
        from.sessionId,
        {
          ...delivery,
          heldForUser: true,
          ...(conclusion ? { conclusion: conclusion.split('\n')[0] } : {}),
        },
        reportText,
      )
      return
    }
    const reportFrom: FromSession = {
      ...workflowCompletionFromSession(view, finalSteps, Date.now()),
      ...(host.tasks.fromOutside(view.id) ? { outside: true as const } : {}),
    }
    await host.sessions.deliverWorkflowReport(from.sessionId, reportText, reportFrom)
  } catch (error) {
    host.diagnostics.log(
      'warn',
      `Could not report workflow completion for task ${view.id}: ${(error as Error).message}`,
    )
  }
}
