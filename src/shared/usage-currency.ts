// Sums read by the currency they were billed in. Amounts in different currencies are never added,
// converted or compared; a reader shows them side by side, or one currency at a time.

import {
  currencyParts,
  DOLLARS,
  NO_USAGE,
  partsTotal,
  type CurrencyParts,
  type TokenParts,
  type UsageFigures,
} from './usage'

export interface Amount {
  currency: string
  amount: number
}

/** A sum of usage, with its tokens by kind or without. */
type Sum = UsageFigures & { currencies?: CurrencyParts[] }

/** Each currency's own figures; a sum that names no currency is all in dollars. */
function* figuresOf(sum: Sum): Generator<{ currency: string; tokens: number } & UsageFigures> {
  if (!sum.currencies) yield { ...sum, currency: DOLLARS, tokens: 0 }
  else for (const part of sum.currencies) yield { ...part, tokens: partsTotal(part) }
}

/**
 * The currencies the sums have a cost in: dollars first, the others by the tokens billed in them,
 * the most first. One whose models were all free is left out.
 */
export function currenciesOf(sums: readonly Sum[]): string[] {
  const billed = new Map<string, { cost: number; tokens: number }>()
  for (const sum of sums) {
    for (const { currency, cost, tokens } of figuresOf(sum)) {
      const known = billed.get(currency) ?? { cost: 0, tokens: 0 }
      billed.set(currency, { cost: known.cost + (cost ?? 0), tokens: known.tokens + tokens })
    }
  }
  return [...billed.keys()]
    .filter((currency) => billed.get(currency)!.cost > 0)
    .sort(
      (a, b) =>
        Number(b === DOLLARS) - Number(a === DOLLARS) ||
        billed.get(b)!.tokens - billed.get(a)!.tokens ||
        (a < b ? -1 : 1),
    )
}

function amounts(
  sums: readonly Sum[],
  order: readonly string[],
  of: (figures: UsageFigures) => number,
): Amount[] {
  return order.flatMap((currency) => {
    let amount = 0
    for (const sum of sums) {
      for (const figures of figuresOf(sum)) if (figures.currency === currency) amount += of(figures)
    }
    return amount > 0 ? [{ currency, amount }] : []
  })
}

/**
 * What the sums cost, an amount per currency in the given order. Where every priced model was
 * free that is nothing in one currency; with no priced model there is no amount.
 */
export function costsOf(
  sums: readonly Sum[],
  order: readonly string[] = currenciesOf(sums),
): Amount[] {
  const costs = amounts(sums, order, (figures) => figures.cost ?? 0)
  if (costs.length > 0) return costs
  for (const sum of sums) {
    for (const { currency, cost } of figuresOf(sum)) {
      if (cost !== null) return [{ currency: order[0] ?? currency, amount: 0 }]
    }
  }
  return []
}

/** What the sums' cache reads saved, an amount per currency in the given order. */
export function savingsOf(sums: readonly Sum[], order: readonly string[]): Amount[] {
  return amounts(sums, order, (figures) => figures.cacheSaved)
}

/** Tokens no currency has a price for. */
export function unpricedTokensOf(sum: Sum): number {
  let tokens = 0
  for (const figures of figuresOf(sum)) tokens += figures.unpricedTokens
  return tokens
}

/**
 * The sum in one currency. `only` is for usage billed in no other: it keeps every token, with the
 * amounts in that currency, and a model that was free in another one is free in it. Otherwise only
 * what was billed in the currency counts, and tokens without a price count as dollars'.
 */
export function partsIn<T extends TokenParts>(parts: T, currency: string, only: boolean): T {
  if (!parts.currencies && currency === DOLLARS) return parts
  const split = currencyParts(parts)
  const own = split.find((part) => part.currency === currency)
  const whole = { ...parts }
  delete whole.currencies
  if (only) {
    const priced = split.some((part) => part.cost !== null)
    return {
      ...whole,
      cost: own?.cost ?? (priced ? 0 : null),
      cacheSaved: own?.cacheSaved ?? 0,
      unpricedTokens: unpricedTokensOf(parts),
    }
  }
  const figures: TokenParts & { currency?: string } = { ...(own ?? NO_USAGE) }
  delete figures.currency
  return { ...whole, ...figures }
}
