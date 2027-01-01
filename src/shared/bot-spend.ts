/** Amounts in their original currencies. An absent price contributes tokens only. */
export interface SessionSpend {
  costs: Record<string, number>
  tokens: number
  unpricedTokens: number
}

export interface BotSpend {
  chat: SessionSpend
  work: SessionSpend
  missingHosts: string[]
}

export interface SpendRange {
  /** Local midnight and the following midnight, in epoch milliseconds, end exclusive. */
  from: number
  to: number
}

export const SPEND_BATCH = 10_000

export function sumSpend(values: SessionSpend[]): SessionSpend {
  const sum: SessionSpend = { costs: {}, tokens: 0, unpricedTokens: 0 }
  for (const value of values) {
    sum.tokens += value.tokens
    sum.unpricedTokens += value.unpricedTokens
    for (const [code, cost] of Object.entries(value.costs)) {
      sum.costs[code] = (sum.costs[code] ?? 0) + cost
    }
  }
  return sum
}
