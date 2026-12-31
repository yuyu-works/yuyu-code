import { describe, expect, it } from 'vitest'
import type { CurrencyParts, DayUsage, TokenParts, UsageSummary, UsageTotal } from './usage'
import { currencyParts, partsTotal, sumCurrencyParts } from './usage'
import { mergeSummaries, usageLogHarnesses } from './usage-merge'

const part = (currency: string, input: number, cost: number | null): CurrencyParts => ({
  currency,
  requests: 1,
  turns: 1,
  cost,
  unpricedTokens: cost === null ? input : 0,
  cacheSaved: cost === null ? 0 : cost / 10,
  input,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
})

/** A day whose dollar figures are `dollars`, whatever currencies it was billed in. */
function day(index: number, dollars: CurrencyParts, currencies?: CurrencyParts[]): DayUsage {
  const figures: TokenParts & { currency?: string } = { ...dollars }
  delete figures.currency
  return { ...figures, day: index, agentId: 'codex', ...(currencies ? { currencies } : {}) }
}

const summary = (days: DayUsage[]): UsageSummary => ({
  days,
  clock: [],
  models: [],
  projects: [],
  sources: { codex: 'kettu' },
  first: null,
  agents: ['codex'],
  pricesAsOf: '2026-12-01',
})

const costs = (row: DayUsage) =>
  Object.fromEntries(currencyParts(row).map((item) => [item.currency, item.cost]))

describe('usage merged from several computers', () => {
  it('adds each currency to its own, and an older host to the dollars', () => {
    const yuan = summary([day(0, part('USD', 100, null), [part('CNY', 100, 18)])])
    const both = summary([
      day(0, { ...part('USD', 300, 3), requests: 2, turns: 2 }, [
        part('USD', 100, 1),
        part('CNY', 150, 2),
        part('EUR', 50, 4),
      ]),
      day(1, part('USD', 10, 0.5)),
    ])
    const older = summary([day(0, part('USD', 40, 0.25))])

    const merged = mergeSummaries([yuan, both, older])
    const [first, second] = merged.days
    expect(costs(first!)).toEqual({ USD: 1.25, CNY: 20, EUR: 4 })
    // The dollar figures stay the plain sum of what each host gives older clients.
    expect(first).toMatchObject({ cost: 3.25, unpricedTokens: 100, input: 440, requests: 4 })
    expect(currencyParts(first!).reduce((sum, item) => sum + partsTotal(item), 0)).toBe(440)
    expect(second).toEqual(both.days[1])
    expect(second!.currencies).toBeUndefined()

    // The hosts' own answers are kept for the next merge, so none may change.
    expect(costs(yuan.days[0]!)).toEqual({ CNY: 18 })
    expect(costs(both.days[0]!)).toEqual({ USD: 1, CNY: 2, EUR: 4 })
  })

  it('counts unknown requests even on rows with no tokens or known requests', () => {
    const unknown = { ...part('USD', 0, null), requests: 0, turns: 0, unknownRequests: 2 }
    const yuan = { ...unknown, currency: 'CNY', unknownRequests: 3 }
    const [row] = mergeSummaries([
      summary([day(0, unknown)]),
      summary([day(0, yuan, [yuan])]),
      summary([day(0, part('USD', 5, null))]),
      summary([day(0, unknown)]),
    ]).days
    expect(row).toMatchObject({ requests: 1, unknownRequests: 7, input: 5 })
    expect(row!.currencies).toMatchObject([
      { currency: 'USD', unknownRequests: 4, requests: 1 },
      { currency: 'CNY', unknownRequests: 3, requests: 0 },
    ])
  })

  it('gives dollars alone no split, and keeps an unpriced sum without a cost', () => {
    const merged = mergeSummaries([
      summary([day(0, part('USD', 5, null))]),
      summary([day(0, part('USD', 7, null))]),
    ])
    expect(merged.days).toHaveLength(1)
    expect(merged.days[0]).toMatchObject({ cost: null, unpricedTokens: 12 })
    expect(merged.days[0]!.currencies).toBeUndefined()
  })

  it("adds up the sidebar's totals the same way", () => {
    const total: UsageTotal = {
      ...part('USD', 0, 2),
      total: 30,
      byAgent: {},
      currencies: [part('USD', 10, 2), part('CNY', 20, 9)],
    }
    const sum = sumCurrencyParts([...total.currencies!, part('CNY', 5, null)])
    expect(sum.map(({ currency, cost, input }) => [currency, cost, input])).toEqual([
      ['USD', 2, 10],
      ['CNY', 9, 25],
    ])
  })
})

it('groups usage logs by harness in first-seen order even without a default account', () => {
  expect(usageLogHarnesses(['codex~work', 'claude-code', 'codex~home', 'claude-code~two'])).toEqual(
    ['codex', 'claude-code'],
  )
  expect(usageLogHarnesses([])).toEqual([])
})
