import type { HostParams } from '@shared/agent-host'
import type { FromDevice } from '@shared/thread'
import type { BotManager } from '../bots/manager'
import type { SessionManager } from '../sessions'

/** Check the displayed revision before either the Bot handoff or the direct session answer. */
export async function respondPermission(
  { sessions, bots }: { sessions: SessionManager; bots: BotManager },
  params: HostParams<'permissions.respond'>,
  from?: FromDevice,
): Promise<void> {
  const { sessionId, requestId, version, optionId, note, answers, values } = params
  if (version !== undefined) sessions.checkPermissionVersion(sessionId, requestId, version)
  const answer = answers
    ? { answers }
    : values
      ? { values }
      : { optionId: optionId!, ...(note === undefined ? {} : { note }) }
  // Work relayed through a Bot must settle both cards and release the Bot's slot together.
  if (sessions.asksInBotChat(sessionId)) {
    const handled = await bots.answerWorkPermissionFromUser(sessionId, requestId, answer, from)
    if (handled) return
  }
  await sessions.respond(sessionId, requestId, answer, from)
}
