// A provider added in Settings › Model providers is off in every agent, so adding one is not yet
// enough to send a message. Agents that can do nothing without it get it turned on.

import { resolveProviderRoute, supportsModelProviders } from '@shared/agent-providers'
import type { ModelProvider } from '@shared/providers'
import type { AgentId } from '@shared/thread'
import { listedInstalled } from '@renderer/features/agents/readiness'
import { hostAt } from '@renderer/lib/host'
import { setAgentProviderConfig } from '@renderer/stores/agent-providers'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'

/** How long the caller waits: an agent that first has to be installed is turned on later. */
const WAIT_MS = 3_000

/**
 * Turns a new provider on for each installed agent that is not signed in and has no provider yet,
 * where it connects directly. Returns the names of the agents that can be used by now.
 */
export async function turnOnForIdleAgents(
  hostId: string | null,
  provider: ModelProvider,
): Promise<string[]> {
  const { byId, order } = agentsOn(useAgentsStore.getState(), hostId)
  const ready = new Set<string>()
  const turnedOn = order.map(async (id) => {
    const status = byId[id]
    if (!status || status.disabled || status.registered === false) return
    if (!listedInstalled(status) || (status.signIn === 'signed-in' && status.account)) return
    if (!supportsModelProviders(status.harnessId)) return
    if (resolveProviderRoute(status.harnessId, provider).kind !== 'direct') return
    if (status.signIn !== 'required' && !(await askedAndSignedOut(hostId, id))) return
    const config = await hostAt(hostId, 'agentProviders.get', { agentId: id })
    if (config.bindings.length > 0) return
    const next = await hostAt(hostId, 'agentProviders.setSelected', {
      agentId: id,
      selections: [{ providerId: provider.id }],
    })
    setAgentProviderConfig(hostId, id, next)
    ready.add(id)
  })
  // One that fails stays as it was; its own page still turns the provider on.
  await Promise.race([
    Promise.allSettled(turnedOn),
    new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
  ])
  return order.filter((id) => ready.has(id)).map((id) => byId[id]!.name)
}

/** Without an account at hand the state is a guess: an agent says whose it is when asked. */
async function askedAndSignedOut(hostId: string | null, agentId: AgentId): Promise<boolean> {
  await hostAt(hostId, 'agents.refreshAccount', { agentId })
  const latest = await hostAt(hostId, 'agents.list', undefined)
  return latest.find((status) => status.id === agentId)?.signIn === 'required'
}
