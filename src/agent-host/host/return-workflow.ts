import { cleanBotLabel } from '@shared/bot-prompts'
import { plainLine } from '@shared/plain-line'
import type { FromSession } from '@shared/thread'
import { cutText } from '@shared/whole-text'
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

const MAX_CONCLUSION_CHARS = 300

/** The first line with something to say, without its Markdown: a card has one line for it. */
function conclusionOf(outcome: FinalStepOutcome | undefined): string | undefined {
  const text = outcome?.round.note?.trim() || outcome?.latestReply?.trim() || ''
  const lines = text.split('\n').filter((line) => plainLine(line))
  const line = lines.find((item) => !/^\s*#{1,6}\s/.test(item)) ?? lines[0]
  return line && cutText(cleanBotLabel(plainLine(line)), MAX_CONCLUSION_CHARS)
}

/** Whether the task ended again since `view`: that end returns results of its own. */
function endedAgain(host: DeliveryHost, view: TaskView): boolean {
  try {
    const { endedAt } = host.tasks.get(view.id)
    return endedAt !== null && endedAt !== view.endedAt
  } catch {
    // Deleted since. What it came to still belongs to its conversation.
    return false
  }
}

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
    const finalSteps: FinalStepOutcome[] = selectFinalTaskRounds(view).map((round) => ({
      round,
      stepName: finalStepDisplayName(view, round),
      agentName: round.by ? host.agents.name(round.by.agentId) || round.by.agentId : null,
      latestReply: null,
    }))
    const readReplies = async () => {
      await Promise.all(
        finalSteps.map(async (step) => {
          const { round } = step
          if (!round.sessionId) return
          if (round.hostId) {
            try {
              const inspected = await host.dispatcher.inspectRemoteSession(
                round.hostId,
                round.sessionId,
              )
              step.latestReply = inspected.lastReply
            } catch (error) {
              host.diagnostics.log(
                'warn',
                `Could not inspect remote workflow step ${round.hostId}:${round.sessionId}: ${(error as Error).message}`,
              )
            }
          } else if (host.sessions.has(round.sessionId)) {
            await host.sessions.waitForTurnIdle(round.sessionId, 15_000).catch(() => {})
            step.latestReply = await host.sessions.lastReply(round.sessionId).catch(() => null)
          }
        }),
      )
    }
    const report = () => formatWorkflowCompletionReport(view, finalSteps, undefined, hold)
    if (hold) {
      // The result and its attachments are already known. A late reply may fill in details
      // only until the user takes this report with their next message.
      const conclusion = conclusionOf(finalSteps.at(-1))
      await host.sessions.taskDelivered(
        from.sessionId,
        { ...delivery, heldForUser: true, ...(conclusion ? { conclusion } : {}) },
        report(),
        {
          current: () => !endedAgain(host, view),
          read: async () => {
            await readReplies()
            if (!finalSteps.some((step) => step.latestReply)) return null
            return { text: report(), conclusion: conclusionOf(finalSteps.at(-1)) }
          },
        },
      )
      return
    }
    await readReplies()
    if (endedAgain(host, view)) return
    const reportFrom: FromSession = {
      ...workflowCompletionFromSession(view, finalSteps, Date.now()),
      ...(host.tasks.fromOutside(view.id) ? { outside: true as const } : {}),
    }
    await host.sessions.deliverWorkflowReport(from.sessionId, report(), reportFrom)
  } catch (error) {
    host.diagnostics.log(
      'warn',
      `Could not report workflow completion for task ${view.id}: ${(error as Error).message}`,
    )
  }
}
