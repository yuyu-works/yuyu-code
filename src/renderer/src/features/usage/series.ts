import { harnessOf, sortAgentIds, type AgentId, type HarnessId } from '@shared/thread'
import { series } from '@shared/yuyu/usage-accounts'
import { AGENT_NAMES, agentName, agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { usageHosts } from '@renderer/stores/usage'
import { seriesColor, type TrendBar } from './model'

/** Keep the chart and account breakdown on the same palette. Legend state uses harness IDs. */
export function usageTrend(bars: TrendBar[], order: readonly AgentId[], single: boolean) {
  const seen = new Set<AgentId>()
  for (const bar of bars) {
    for (const [id, value] of Object.entries(bar.byAgent)) {
      if (value && value > 0) seen.add(id as AgentId)
    }
  }
  const kinds = sortAgentIds(new Set([...seen].map(harnessOf)), order.map(harnessOf))
  const groups = series(kinds)
  const colors = new Map<string, string>()
  const targets = new Map<string, HarnessId>()
  const labels = new Map<AgentId, string | null>()
  for (const group of groups) {
    const id = group.agents[0] as HarnessId
    labels.set(
      id,
      !group.color ? null : group.agents.length > 1 ? 'Google' : (AGENT_NAMES[id] ?? id),
    )
    for (const kind of group.agents) {
      colors.set(kind, group.color ? seriesColor(group.color - 1) : 'var(--share-rest)')
      targets.set(kind, id)
    }
  }
  const color = (id: AgentId) => colors.get(harnessOf(id)) ?? 'var(--share-rest)'
  if (single) return { bars, series: [...seen], color, labels: null }
  const grouped = bars.map((bar) => {
    const byAgent: TrendBar['byAgent'] = {}
    for (const [id, value] of Object.entries(bar.byAgent)) {
      const key = targets.get(harnessOf(id as AgentId))
      if (key && value) byAgent[key] = (byAgent[key] ?? 0) + value
    }
    return { ...bar, byAgent }
  })
  return { bars: grouped, series: [...labels.keys()], color, labels }
}

function addedAgentSlug(agentId: AgentId): string | null {
  const tilde = agentId.indexOf('~')
  return tilde >= 0 && tilde < agentId.length - 1 ? agentId.slice(tilde + 1) : null
}

/**
 * An agent's name on the first of the shown hosts that has it, or its harness's.
 * For removed/unlisted added instances (`<harness>~<slug>`), keep the slug visible so it is never
 * confused with the default instance of the same harness. When `peers` is provided and two distinct
 * agents share the exact same display name, disambiguate added instances with their slug.
 */
export function usageAgentName(agentId: AgentId, peers?: readonly AgentId[]): string {
  const state = useAgentsStore.getState()
  let resolved: string | null = null
  for (const hostId of usageHosts()) {
    const name = agentsOn(state, hostId).byId[agentId]?.name
    if (name) {
      resolved = name
      break
    }
  }
  const slug = addedAgentSlug(agentId)
  if (!resolved) {
    const fallback = agentName(agentId)
    // When an added instance is no longer present in live/settings lists, `agentName` falls back to
    // the bare harness name; append the slug so two distinct accounts never display identical names.
    if (slug && fallback === agentName(harnessOf(agentId))) {
      return `${fallback} (${slug})`
    }
    resolved = fallback
  }
  if (slug && peers && peers.length > 1) {
    const collides = peers.some((other) => other !== agentId && usageAgentName(other) === resolved)
    if (collides) return `${resolved} (${slug})`
  }
  return resolved
}
