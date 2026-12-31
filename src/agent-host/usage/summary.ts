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

// Match SQLite SUM's compensated addition inside each original GROUP BY. Across groups
// the old host added the rounded subtotals in key order. Both steps matter on the wire.
class Amount {
  private sum = 0
  private correction = 0

  add(n: number): void {
    const sum = this.sum
    const next = sum + n
    this.correction += Math.abs(sum) >= Math.abs(n) ? sum - next + n : n - next + sum
    this.sum = next
  }

  value(): number {
    return this.sum + this.correction
  }
}

class Group {
  private readonly cost = new Amount()
  private readonly saved = new Amount()
  private readonly foreign: { cost: Amount; saved: Amount } | null
  private priced = false
  private readonly parts: TokenParts = {
    requests: 0,
    turns: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: null,
    unpricedTokens: 0,
    cacheSaved: 0,
  }

  constructor(
    readonly agentId: AgentId,
    readonly currency: string,
    readonly name: string,
  ) {
    this.foreign = currency === DOLLARS ? null : { cost: new Amount(), saved: new Amount() }
  }

  add(row: PricedBucket, byModel: boolean): void {
    const sum = this.parts
    sum.requests += row[6]
    if (row[7]) sum.unknownRequests = (sum.unknownRequests ?? 0) + row[7]
    sum.turns += byModel ? row[9] : row[8]
    sum.input += row[10]
    sum.output += row[11]
    sum.reasoning += row[12]
    sum.cacheRead += row[13]
    sum.cacheWrite += row[14]
    if (row[15] !== null) {
      this.cost.add(row[15])
      this.priced = true
    }
    sum.unpricedTokens += row[16]
    this.saved.add(row[17])
    if (this.foreign) {
      this.foreign.cost.add(row[18])
      this.foreign.saved.add(row[19])
    }
  }

  finish(): TokenParts {
    const sum = this.parts
    if (this.priced) sum.cost = this.cost.value()
    sum.cacheSaved = this.saved.value()
    if (this.foreign)
      sum.currencies = [
        {
          ...sum,
          currency: this.currency,
          cost: this.foreign.cost.value(),
          cacheSaved: this.foreign.saved.value(),
          unpricedTokens: 0,
        },
      ]
    return sum
  }
}

type Groups = Map<string, Group>

function accumulate(
  groups: Groups,
  key: string,
  name: string,
  row: PricedBucket,
  byModel: boolean,
): void {
  let group = groups.get(key)
  if (!group) {
    group = new Group(row[2], row[5], name)
    groups.set(key, group)
  }
  group.add(row, byModel)
}

function ordered(groups: Groups): Group[] {
  return [...groups.keys()].sort().map((key) => groups.get(key)!)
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
  const days = new Map<string, DayUsage>()
  const hours = new Map<string, HourUsage>()
  const models = new Map<string, ModelUsage>()
  const projects = new Map<string, Project>()
  const dayGroups: Groups = new Map()
  const hourGroups: Groups = new Map()
  const modelGroups: Groups = new Map()
  const projectGroups: Groups = new Map()
  const zones =
    clock?.zones.map((z) => ({ from: Math.floor(z.from / QUARTER_MS), offset: z.offset / 15 })) ??
    []
  const clockFrom = clock ? Math.floor(clock.from / QUARTER_MS) : 0
  const clockTo = clock ? Math.floor(clock.to / QUARTER_MS) : 0
  let day = -1,
    zone = -1,
    previous: number | undefined
  const flushQuarter = () => {
    for (const group of ordered(dayGroups)) {
      const { agentId } = group
      const key = day + '\n' + agentId
      const sum = days.get(key)
      if (sum) addUsageParts(sum, group.finish())
      else days.set(key, { day, agentId, ...group.finish() })
    }
    dayGroups.clear()
  }
  const flushZone = () => {
    for (const group of ordered(hourGroups)) {
      const { agentId, name } = group
      const key = name + '\n' + agentId
      const sum = hours.get(key)
      if (sum) addUsageParts(sum, group.finish())
      else hours.set(key, { hour: Number(name), agentId, ...group.finish() })
    }
    hourGroups.clear()
  }
  for (const row of rows) {
    const [quarter, source, agentId, rawModel, folder, currency] = row
    if (sources[agentId] !== source) continue
    if (quarter !== previous) {
      flushQuarter()
      previous = quarter
      while (day + 1 < quarters.length && quarter >= quarters[day + 1]!) day++
    }
    const modelKey = agentId + '\0' + rawModel + '\0' + currency
    if (day >= 0 && day < quarters.length - 1) accumulate(dayGroups, modelKey, '', row, byModel)
    if (quarter >= from && quarter < to) {
      accumulate(modelGroups, modelKey, rawModel, row, true)
      const key = agentId + '\0' + folder + '\0' + rawModel + '\0' + currency
      accumulate(projectGroups, key, folder, row, byModel)
    }
    if (quarter >= clockFrom && quarter < clockTo) {
      while (zone + 1 < zones.length && quarter >= zones[zone + 1]!.from) {
        flushZone()
        zone++
      }
      if (zone < 0) continue
      const hour = Math.floor(((((quarter + zones[zone]!.offset) % 96) + 96) % 96) / 4)
      const key = String(hour).padStart(2, '0') + '\0' + agentId + '\0' + currency
      accumulate(hourGroups, key, String(hour), row, byModel)
    }
  }
  flushQuarter()
  flushZone()
  for (const group of ordered(modelGroups)) {
    const { agentId, name } = group
    const model = canonicalModel(name)
    const key = agentId + '\n' + model
    const sum = models.get(key)
    if (sum) addUsageParts(sum, group.finish())
    else models.set(key, { agentId, model, ...group.finish() })
  }
  for (const group of ordered(projectGroups)) {
    const { agentId, name } = group
    const key = agentId + '\n' + name
    const sum = projects.get(key)
    if (sum) addUsageParts(sum, group.finish())
    else projects.set(key, { agentId, project: name || null, ...group.finish() })
  }
  return {
    days: [...days.values()],
    clock: [...hours.values()],
    models: [...models.values()],
    projects: [...projects.values()],
    pricesAsOf: PRICES.asOf,
  }
}
