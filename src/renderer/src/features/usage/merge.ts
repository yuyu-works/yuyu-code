// One account's part of the usage page, picked from what each computer answered.

import type { AgentId } from '@shared/thread'
import type { UsageSummary } from '@shared/usage'
import { mergeSummaries } from '@shared/usage-merge'
import type { UsagePage } from '@renderer/stores/usage'

/** An agent on one computer, null being this one. */
export interface UsagePlace {
  hostId: string | null
  agentId: AgentId
}

/** Each computer's answers behind a page, before they are added up: the same ones in each part. */
export interface HostSummaries {
  /** By host; a host that did not answer all that was asked is absent. */
  summaries: ReadonlyMap<string | null, UsageSummary>
  /** The sums the trend is drawn from when they are not the days'. */
  hours: ReadonlyMap<string | null, UsageSummary>
  /** Yesterday up to the same time, when today is set against it. */
  sameTime: ReadonlyMap<string | null, UsageSummary>
}

/** The hosts' summaries as one, with the rows of `places` alone. */
function mergePlaces(
  summaries: ReadonlyMap<string | null, UsageSummary>,
  places: readonly UsagePlace[],
): UsageSummary {
  return mergeSummaries(
    [...summaries].map(([hostId, summary]) => {
      const ids = new Set(places.filter((p) => p.hostId === hostId).map((p) => p.agentId))
      const kept = <T extends { agentId: AgentId }>(rows: readonly T[]): T[] =>
        rows.filter((row) => ids.has(row.agentId))
      return {
        ...summary,
        days: kept(summary.days),
        // A host from before the hours of the day answers without them.
        clock: kept(summary.clock ?? []),
        models: kept(summary.models),
        projects: kept(summary.projects),
        sources: Object.fromEntries(
          Object.entries(summary.sources).filter(([agentId]) => ids.has(agentId as AgentId)),
        ),
      }
    }),
  )
}

/**
 * The page with one account's usage: an agent's id alone does not tell its account, since each
 * computer's default Codex may be signed in to another. The agents listed stay all of the page's.
 */
export function pageOfPlaces(page: UsagePage, places: readonly UsagePlace[]): UsagePage {
  const { summaries, hours, sameTime } = page.byHost
  const missing = page.missing.filter((hostId) => places.some((place) => place.hostId === hostId))
  return {
    ...page,
    missing,
    unread: missing.length > 0 && !places.some((place) => summaries.has(place.hostId)),
    summary: mergePlaces(summaries, places),
    hours: page.hours && { ...page.hours, summary: mergePlaces(hours, places) },
    sameTime:
      sameTime.size && places.every(({ hostId }) => !summaries.has(hostId) || sameTime.has(hostId))
        ? mergePlaces(sameTime, places)
        : null,
  }
}
