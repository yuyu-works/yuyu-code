// How the model a role suggests is written: by its name, never as the id of a provider's model.

import { useCallback } from 'react'
import { formatModelChoiceLabel } from '@shared/model-choice-label'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useHostModelProviders } from '@renderer/stores/agent-providers'

/** Names the model for the agent it goes with on `hostId`, null being this computer. */
export function useSuggestedModelLabel(
  hostId: string | null,
): (agent: string | undefined, model: string | undefined) => string | null {
  const { providers } = useHostModelProviders(hostId)
  const options = useAgentOptionsStore((s) => optionsOn(s, hostId))
  return useCallback(
    (agent, model) =>
      formatModelChoiceLabel({
        model,
        providers,
        options: Object.entries(options).find(([id]) => id === agent)?.[1],
      }),
    [options, providers],
  )
}
