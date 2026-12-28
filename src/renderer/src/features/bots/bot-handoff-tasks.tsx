import type { BotRequest, BotView } from '@shared/bots'
import { HandoffTaskRow } from './bot-handoff-task-row'
import type { BotTaskExtra } from './bot-task-extras'
import { resolveHandoffEffectiveState } from './personal-deliverables'

/**
 * The jobs `bot` handed to other Bots, and the jobs those passed on: rows of its Tasks marked with
 * the Bot doing them, placed in their true live group (`you`, `running`, `queued`, `host`, or
 * `done`) based on linked specialist requests. Jobs handed to `bot` itself are its own work, and
 * a job reassigned since is listed once, where it went. The panel uses only the done keys for
 * Today and Not done so a handoff with a live specialist request stays in its active group.
 */
export function handoffTaskRows(
  bot: BotView,
  requestsById: Readonly<Record<string, BotRequest>> = {},
): BotTaskExtra[] {
  return (bot.handoffs ?? [])
    .filter((handoff) => handoff.toBotId !== bot.id && !handoff.reassignedTo)
    .map((handoff) => {
      const effective = resolveHandoffEffectiveState({ handoff, requestsById })
      const isDone = effective.taskGroup === 'done'
      return {
        key: `handoff:${handoff.id}`,
        group: effective.taskGroup,
        at: isDone ? (handoff.endedAt ?? handoff.createdAt) : handoff.createdAt,
        chatSessionId: handoff.fromBotId === bot.id ? handoff.fromSessionId : null,
        node: <HandoffTaskRow key={handoff.id} bot={bot} handoff={handoff} />,
      }
    })
}
