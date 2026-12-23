// A provider its user went to connect for one agent, as YUYU.API from the letter New session's pet
// brings: once it is added on this computer, that agent gets it turned on as well.
import { create } from 'zustand'
import type { AgentId } from '@shared/thread'

interface WantedProvider {
  presetId: string
  agentId: AgentId
}

const useWantedProviderStore = create<{ wanted: WantedProvider | null }>()(() => ({
  wanted: null,
}))

/** Null when nobody is to get it turned on. */
export function wantProvider(wanted: WantedProvider | null): void {
  useWantedProviderStore.setState({ wanted })
}

const agentFor = (wanted: WantedProvider | null, hostId: string | null, presetId: string | null) =>
  wanted && hostId === null && wanted.presetId === presetId ? wanted.agentId : null

/** The agent that a provider of this preset is wanted for. */
export function useWantedFor(hostId: string | null, presetId: string | null): AgentId | null {
  return useWantedProviderStore((s) => agentFor(s.wanted, hostId, presetId))
}

/** The same as one is added, and only once: what its user turns off later stays off. */
export function takeWantedFor(hostId: string | null, presetId: string | null): AgentId | null {
  const agentId = agentFor(useWantedProviderStore.getState().wanted, hostId, presetId)
  if (agentId) wantProvider(null)
  return agentId
}
