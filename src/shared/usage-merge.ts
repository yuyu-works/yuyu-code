// Usage read from several hosts with the same days and clock, added up as one host's.

import { harnessOf, type AgentId, type HarnessId } from './agents'
import { addTokenParts, type TokenParts, type UsageSummary } from './usage'

function mergeRows<T extends TokenParts>(lists: readonly T[][], key: (row: T) => string): T[] {
  const rows = new Map<string, T>()
  for (const list of lists) {
    for (const row of list) {
      const id = key(row)
      const was = rows.get(id)
      if (!was) {
        rows.set(id, row)
        continue
      }
      const sum = { ...was }
      addTokenParts(sum, row)
      rows.set(id, sum)
    }
  }
  return [...rows.values()]
}

/**
 * The hosts' summaries as one. Agents of the same id on two hosts, as each one's default Claude
 * Code, count as one agent; another host's projects already name their host in their path.
 */
export function mergeSummaries(summaries: readonly UsageSummary[]): UsageSummary {
  if (summaries.length === 1) return summaries[0]!
  const firsts = summaries.map((s) => s.first).filter((first): first is number => first !== null)
  const sources: UsageSummary['sources'] = {}
  for (const summary of summaries) {
    for (const [agentId, source] of Object.entries(summary.sources)) {
      sources[agentId as keyof typeof sources] ??= source
    }
  }
  return {
    ...(summaries.every((s) => s.unavailable) ? { unavailable: true } : {}),
    days: mergeRows(
      summaries.map((s) => s.days),
      (row) => `${row.day}\n${row.agentId}`,
    ),
    clock: mergeRows(
      summaries.map((s) => s.clock),
      (row) => `${row.hour}\n${row.agentId}`,
    ),
    models: mergeRows(
      summaries.map((s) => s.models),
      (row) => JSON.stringify([row.agentId, row.model]),
    ),
    projects: mergeRows(
      summaries.map((s) => s.projects),
      (row) => JSON.stringify([row.agentId, row.project]),
    ),
    sources,
    first: firsts.length > 0 ? Math.min(...firsts) : null,
    agents: [...new Set(summaries.flatMap((s) => s.agents))],
    pricesAsOf: summaries[0]!.pricesAsOf,
  }
}

/** Accounts share a log reader name. Keep the order in which their harnesses first appear. */
export function usageLogHarnesses(ids: readonly AgentId[]): HarnessId[] {
  return [...new Set(ids.map(harnessOf))]
}
