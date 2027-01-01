// The usage page's data, as the agent host serves it.

import type { AgentId } from './thread'

export type UsageSource = 'kettu' | 'log'

/** Which numbers the page counts: the logs where they are on, or Kettu's record alone. */
export type UsageScope = 'computer' | 'kettu'

/** Optional breakdown drill-down filters applied when computing a usage summary. */
export interface UsageSummaryFilter {
  /** Exact model id, or '' for rows without a recorded model. */
  model?: string
  /** Canonical project path, or '' for no-project and scratch folders. */
  project?: string
}

/** What a token sum carries beside the tokens: how many rows, turns, and what they cost. */
export interface UsageFigures {
  /** The rows summed: one per request in an agent's log, or Kettu's rows. */
  requests: number
  /** Requests whose reported usage was unknown or estimated and excluded from totals. */
  unknownRequests?: number
  /**
   * Kettu's turns, one per turn whatever its models; 0 for imported logs. Of one model, the turns
   * that used it, so a summary's `models` can add up to more than its days.
   */
  turns: number
  /** Dollars over the models with a price; null when none of them is priced. */
  cost: number | null
  /** Tokens of the models without a price, which no cost counts. */
  unpricedTokens: number
  /** Dollars the cache reads saved: cache reads times the input price less the cache read price. */
  cacheSaved: number
}

/** The currency of `UsageFigures.cost`, and of whatever names no other. */
export const DOLLARS = 'USD'

/** The part of a sum billed in one currency, whose amounts are in that currency. */
export interface CurrencyParts extends UsageFigures {
  /** ISO 4217 code, as the provider's price names it. */
  currency: string
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

/** Token counts; `reasoning` is 0 for agents whose output already includes it. */
export interface TokenParts extends UsageFigures {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  /**
   * The sum split by the currency it was billed in, dollars included; absent while all of it is
   * in dollars. The dollar figures beside it take what was billed in another currency at its list
   * price, or as unpriced, as clients that read only those always have.
   */
  currencies?: CurrencyParts[]
}

export interface DayUsage extends TokenParts {
  /** Index into the request's days. */
  day: number
  agentId: AgentId
}

export interface ModelUsage extends TokenParts {
  agentId: AgentId
  model: string
}

export interface ProjectUsage extends TokenParts {
  agentId: AgentId
  /** The working folder, or null when the agent recorded none. */
  project: string | null
  /** The folder is one of Kettu's No project folders. */
  scratch: boolean
  /** The name of the plugin that asked, when it was `models.ask` and no work in a project. */
  plugin?: string
}

const PLUGIN_PROJECT = 'plugin:'

/** What the record holds in place of a project for what a plugin asked models. */
export function pluginProject(pluginId: string): string {
  return `${PLUGIN_PROJECT}${pluginId}`
}

/** The plugin a recorded project stands for; null for a folder. */
export function projectPlugin(project: string | null): string | null {
  return project?.startsWith(PLUGIN_PROJECT) ? project.slice(PLUGIN_PROJECT.length) : null
}

/** A stretch of the asking page's clocks on one UTC offset, until the next zone starts. */
export interface ClockZone {
  from: number
  /** Minutes east of UTC, a multiple of 15. */
  offset: number
}

/**
 * The range to sum by hour of the day, and the page's zones over it, ascending, the first from
 * at or before `from`, so each quarter hour counts into the local hour it began in.
 */
export interface ClockRequest {
  from: number
  to: number
  zones: ClockZone[]
}

export interface HourUsage extends TokenParts {
  /** The local hour of the day, 0 to 23. */
  hour: number
  agentId: AgentId
}

export interface UsageSummary {
  /** None of the reporting computers could read the usage store. */
  unavailable?: true
  days: DayUsage[]
  /** The clock request's range by hour of the day; empty when none was asked. */
  clock: HourUsage[]
  models: ModelUsage[]
  projects: ProjectUsage[]
  /** The source each agent counted from; an agent left out has nothing to count. */
  sources: Partial<Record<AgentId, UsageSource>>
  /** The first quarter hour with usage under those sources, or null with none. */
  first: number | null
  /** The agents with usage under either scope, at any time, so both offer the same agent filter. */
  agents: AgentId[]
  /** The date of the price list the cost was computed with. */
  pricesAsOf: string
}

export interface UsageTotal extends UsageFigures {
  total: number
  byAgent: Partial<Record<AgentId, number>>
  /** As in `TokenParts`. */
  currencies?: CurrencyParts[]
}

export interface ScanProgress {
  files: number
  bytes: number
  doneFiles: number
  doneBytes: number
}

/** One agent's logs, as Settings shows them. */
export interface UsageLogStatus {
  agentId: AgentId
  /** The folders or files its reader looks at. */
  locations: string[]
  /** null until a scan this run succeeds, or when the latest scan failed. */
  found: boolean | null
  /** Requests imported, and the first and last moments they cover. */
  rows: number
  first: number | null
  last: number | null
  syncedAt: number | null
  error: string | null
  /** Present when an earlier instance of the same harness already scans these canonical folders. */
  sharedWith?: AgentId
  /** True when the user turned off local log scanning for this agent in Settings. */
  disabled?: boolean
}

export interface UsageStatus {
  fromComputer: boolean
  /** The scan running now, or null. */
  scanning: ScanProgress | null
  /** When Kettu's own record starts, or null while it is empty. */
  recordSince: number | null
  logs: UsageLogStatus[]
  /** The database could not be opened, or a newer app wrote it. */
  unavailable: boolean
}

export const NO_USAGE: Readonly<Omit<TokenParts, 'currencies'>> = {
  requests: 0,
  turns: 0,
  cost: null,
  unpricedTokens: 0,
  cacheSaved: 0,
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
}

/** A row's total, counting reasoning only where it is reported apart from output. */
export function partsTotal(parts: Omit<TokenParts, 'currencies'>): number {
  return parts.input + parts.output + parts.reasoning + parts.cacheRead + parts.cacheWrite
}

/** Two costs in one currency; null only while neither had a priced model. */
export function addCost(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : a + b
}

const COUNTS = [
  'requests',
  'turns',
  'unpricedTokens',
  'cacheSaved',
  'input',
  'output',
  'reasoning',
  'cacheRead',
  'cacheWrite',
] as const

type Amounts = Omit<TokenParts, 'currencies'>

function addAmounts(sum: Amounts, add: Amounts): void {
  for (const key of COUNTS) sum[key] += add[key]
  if (sum.unknownRequests !== undefined || add.unknownRequests !== undefined) {
    sum.unknownRequests = (sum.unknownRequests ?? 0) + (add.unknownRequests ?? 0)
  }
  sum.cost = addCost(sum.cost, add.cost)
}

/** A sum by the currencies it was billed in; one that names none is all in dollars. */
export function currencyParts(parts: TokenParts): readonly CurrencyParts[] {
  if (parts.currencies) return parts.currencies
  const dollars = { currency: DOLLARS, cost: parts.cost } as CurrencyParts
  for (const key of COUNTS) dollars[key] = parts[key]
  if (parts.unknownRequests !== undefined) dollars.unknownRequests = parts.unknownRequests
  return [dollars]
}

/** One part per currency; amounts in different currencies never add up. */
export function sumCurrencyParts(parts: readonly CurrencyParts[]): CurrencyParts[] {
  const sums = new Map<string, CurrencyParts>()
  for (const part of parts) {
    const sum = sums.get(part.currency)
    if (sum) addAmounts(sum, part)
    else sums.set(part.currency, { ...part })
  }
  return [...sums.values()]
}

/** Adds `add` to `sum`, dollars to dollars and each other currency to its own. */
export function addTokenParts(sum: TokenParts, add: TokenParts): void {
  if (sum.currencies || add.currencies) {
    sum.currencies = sumCurrencyParts(
      [sum, add].flatMap((parts) => (isEmpty(parts) ? [] : currencyParts(parts))),
    )
  }
  addAmounts(sum, add)
}

const isEmpty = (parts: TokenParts): boolean =>
  parts.requests === 0 && !parts.unknownRequests && partsTotal(parts) === 0
