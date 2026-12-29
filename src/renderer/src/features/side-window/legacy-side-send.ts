import type { RunningSend } from '@shared/settings'
import type { AgentId, SideChatView } from '@shared/thread'
import { useSettingsStore } from '@renderer/stores/settings'
import { sideOverride } from '@renderer/stores/side-chat'

/** Side questions have no quick replies. Fall back to Send now as the main composer does. */
export function legacySideMode(mode: RunningSend): 'queue' | 'steer' {
  return mode === 'quickReply' ? 'steer' : mode
}

/** Both the side input and /btw ask on the main session on older hosts. */
export function legacySideSend(
  sessionId: string,
  side: SideChatView | undefined,
  answerAgent?: AgentId | null,
  mode = legacySideMode(useSettingsStore.getState().settings.general.runningSend),
) {
  const { agentId, model, effort, fast } = sideOverride(sessionId)
  const running = side?.entries.some((entry) => entry.status === 'answering')
  return {
    agentId:
      side?.route === 'none'
        ? (answerAgent ?? side.answerAgent ?? undefined)
        : (agentId ?? undefined),
    mode: running && side?.canSteer ? mode : ('queue' as const),
    overrides: {
      ...(model !== null ? { model } : {}),
      ...(effort !== null ? { effort } : {}),
      ...(fast !== null ? { fast } : {}),
    },
  }
}
