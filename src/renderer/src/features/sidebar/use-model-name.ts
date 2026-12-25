import type { SessionSummary } from '@shared/agent-host'
import { formatModelChoiceLabel } from '@shared/model-choice-label'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useHostModelProviders } from '@renderer/stores/agent-providers'
import { hostOfSession } from '@renderer/stores/sessions'

/** The session's model by the name its agent gives it, or as the agent names it when not known. */
export function useModelName(summary: SessionSummary | null): string | null {
  const hostId = summary ? hostOfSession(summary) : null
  const options = useAgentOptionsStore((s) =>
    summary ? optionsOn(s, hostId)[summary.agentId] : undefined,
  )
  const { providers } = useHostModelProviders(hostId)
  if (!summary?.model) return null
  return formatModelChoiceLabel({
    agentId: summary.agentId,
    model: summary.model,
    options,
    providers,
  })
}
