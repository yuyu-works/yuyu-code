// The worker reads a priced bucket once, in quarter order. The three spans are independent:
// dayStarts covers the heatmap, from/to the breakdowns, and clock the hours of the day.
import type { AgentId } from '@shared/thread'
import {
  DOLLARS,
  type ClockRequest,
  type DayUsage,
  type HourUsage,
  type ModelUsage,
  type TokenParts,
  type UsageSource,
} from '@shared/usage'
import type { DbSummary, SourceMap } from './db'
import { addUsageParts, canonicalModel, PRICES, QUARTER_MS } from './model'

// Column order of rangeBuckets. Reading arrays avoids allocating a property map per bucket.
export type PricedBucket = [
  quarter: number,
  source: UsageSource,
  agentId: AgentId,
  model: string,
  project: string,
  currency: string,
  requests: number,
  unknownRequests: number,
  turns: number,
  modelTurns: number,
  input: number,
  output: number,
  reasoning: number,
  cacheRead: number,
  cacheWrite: number,
  cost: number | null,
  unpricedTokens: number,
  cacheSaved: number,
  billed: number,
  saved: number,
]

function parts(row: PricedBucket, byModel: boolean): TokenParts {
  const sum: TokenParts = {
    requests: row[6],
    turns: byModel ? row[9] : row[8],
    input: row[10],
    output: row[11],
    reasoning: row[12],
    cacheRead: row[13],
    cacheWrite: row[14],
    cost: row[15],
    unpricedTokens: row[16],
    cacheSaved: row[17],
  }
  if (row[7]) sum.unknownRequests = row[7]
  const currency = row[5]
  if (currency !== DOLLARS)
    sum.currencies = [{ ...sum, currency, cost: row[18], cacheSaved: row[19], unpricedTokens: 0 }]
  return sum
}

// The common one-currency case needs no per-field lookup or currency array.
function add(sum: TokenParts, value: TokenParts): void {
  if (sum.currencies || value.currencies) return addUsageParts(sum, value)
  sum.input += value.input
  sum.output += value.output
  sum.reasoning += value.reasoning
  sum.cacheRead += value.cacheRead
  sum.cacheWrite += value.cacheWrite
  sum.requests += value.requests
  if (value.unknownRequests)
    sum.unknownRequests = (sum.unknownRequests ?? 0) + value.unknownRequests
  sum.turns += value.turns
  if (value.cost !== null) sum.cost = (sum.cost ?? 0) + value.cost
  sum.cacheSaved += value.cacheSaved
  sum.unpricedTokens += value.unpricedTokens
}

export function collectSummary(
  rows: Iterable<PricedBucket>,
  quarters: number[],
  from: number,
  to: number,
  sources: SourceMap,
  clock: ClockRequest | undefined,
  byModel: boolean,
): DbSummary {
  type Project = DbSummary['projects'][number]
  const agents = new Map<
    AgentId,
    {
      days: Map<number, DayUsage>
      hours: Map<number, HourUsage>
      models: Map<string, ModelUsage>
      projects: Map<string, Project>
    }
  >()
  const days: DayUsage[] = []
  const hours: HourUsage[] = []
  const models: ModelUsage[] = []
  const projects: Project[] = []
  const names = new Map<string, string>()
  const zones =
    clock?.zones.map((z) => ({ from: Math.floor(z.from / QUARTER_MS), offset: z.offset / 15 })) ??
    []
  const clockFrom = clock ? Math.floor(clock.from / QUARTER_MS) : 0
  const clockTo = clock ? Math.floor(clock.to / QUARTER_MS) : 0
  let day = -1,
    zone = -1
  for (const row of rows) {
    const [quarter, source, agentId, rawModel, folder] = row
    if (sources[agentId] !== source) continue
    let sums = agents.get(agentId)
    if (!sums) {
      sums = { days: new Map(), hours: new Map(), models: new Map(), projects: new Map() }
      agents.set(agentId, sums)
    }
    const value = parts(row, byModel)
    while (day + 1 < quarters.length && quarter >= quarters[day + 1]!) day++
    if (day >= 0 && day < quarters.length - 1) {
      const sum = sums.days.get(day)
      if (sum) add(sum, value)
      else {
        const item = { day, agentId, ...value }
        sums.days.set(day, item)
        days.push(item)
      }
    }
    if (quarter >= from && quarter < to) {
      let model = names.get(rawModel)
      if (model === undefined) {
        model = canonicalModel(rawModel)
        names.set(rawModel, model)
      }
      const total = sums.models.get(model)
      const modelValue = byModel || row[8] === row[9] ? value : parts(row, true)
      if (total) add(total, modelValue)
      else {
        const item = { agentId, model, ...modelValue }
        sums.models.set(model, item)
        models.push(item)
      }
      const project = sums.projects.get(folder)
      if (project) add(project, value)
      else {
        const item = { agentId, project: folder || null, ...value }
        sums.projects.set(folder, item)
        projects.push(item)
      }
    }
    if (quarter >= clockFrom && quarter < clockTo) {
      while (zone + 1 < zones.length && quarter >= zones[zone + 1]!.from) zone++
      if (zone < 0) continue
      // Euclidean modulo keeps both negative epochs and western offsets in [0, 23].
      const hour = Math.floor(((((quarter + zones[zone]!.offset) % 96) + 96) % 96) / 4)
      const sum = sums.hours.get(hour)
      if (sum) add(sum, value)
      else {
        const item = { hour, agentId, ...value }
        sums.hours.set(hour, item)
        hours.push(item)
      }
    }
  }
  return {
    days,
    clock: hours.sort((a, b) => a.hour - b.hour),
    models,
    projects,
    pricesAsOf: PRICES.asOf,
  }
}
