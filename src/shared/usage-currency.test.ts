import { describe, expect, it } from 'vitest'
import { addTokenParts, type CurrencyParts, type TokenParts } from './usage'
import { costsOf, currenciesOf, partsIn, savingsOf, unpricedTokensOf } from './usage-currency'

const part = (
  currency: string,
  input: number,
  cost: number | null,
  over: Partial<CurrencyParts> = {},
): CurrencyParts => ({
  currency,
  requests: 1,
  turns: 1,
  cost,
  unpricedTokens: cost === null ? input : 0,
  cacheSaved: 0,
  input,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  ...over,
})

const dollars = (input: number, cost: number | null): TokenParts => {
  const figures: TokenParts & { currency?: string } = part('USD', input, cost)
  delete figures.currency
  return figures
}

/** A sum whose dollar figures stand at 1000 for what was billed in other currencies. */
const split = (...currencies: CurrencyParts[]): TokenParts => {
  const sum: TokenParts = { ...dollars(0, null), requests: 0, turns: 0 }
  for (const item of currencies) addTokenParts(sum, { ...item, currencies: [item] })
  return { ...sum, cost: 1000 }
}

describe('usage in several currencies', () => {
  it('puts dollars first and the others by their tokens, not by their amounts', () => {
    const sums = [
      split(part('JPY', 50, 1240), part('CNY', 200, 18.4)),
      dollars(1, 0.01),
      split(part('EUR', 100, 18.25), part('FREE', 900, 0)),
    ]
    expect(currenciesOf(sums)).toEqual(['USD', 'CNY', 'EUR', 'JPY'])
    expect(currenciesOf([split(part('EUR', 1, 1), part('CNY', 1, 1))])).toEqual(['CNY', 'EUR'])
    expect(currenciesOf([dollars(5, null), dollars(5, 0)])).toEqual([])
  })

  it('lists an amount per currency and never adds two', () => {
    const sums = [
      split(part('USD', 10, 3, { cacheSaved: 1 }), part('CNY', 10, 18, { cacheSaved: 2 })),
      split(part('CNY', 10, 0.4)),
      dollars(10, 0.2),
    ]
    expect(costsOf(sums)).toEqual([
      { currency: 'USD', amount: 3.2 },
      { currency: 'CNY', amount: 18.4 },
    ])
    expect(costsOf(sums, ['CNY'])).toEqual([{ currency: 'CNY', amount: 18.4 }])
    expect(savingsOf(sums, ['USD', 'CNY', 'EUR'])).toEqual([
      { currency: 'USD', amount: 1 },
      { currency: 'CNY', amount: 2 },
    ])
  })

  it('tells free models from those without a price', () => {
    expect(costsOf([dollars(10, 0)])).toEqual([{ currency: 'USD', amount: 0 }])
    expect(costsOf([split(part('CNY', 10, 0))], ['CNY', 'EUR'])).toEqual([
      { currency: 'CNY', amount: 0 },
    ])
    expect(costsOf([dollars(10, null)])).toEqual([])
    expect(unpricedTokensOf(split(part('USD', 10, null), part('CNY', 5, 1)))).toBe(10)
  })

  it('reads only what was billed in a currency among several', () => {
    const sum = split(part('USD', 10, null), part('CNY', 30, 18))
    expect(partsIn(sum, 'CNY', false)).toEqual(dollars(30, 18))
    expect(partsIn(sum, 'USD', false)).toEqual(dollars(10, null))
    expect(partsIn(sum, 'EUR', false)).toMatchObject({ input: 0, requests: 0, cost: null })
    expect(partsIn(dollars(10, 1), 'CNY', false)).toMatchObject({ input: 0, cost: null })
  })

  it('keeps every token while one currency is the only one', () => {
    const mixed = split(part('USD', 10, null), part('CNY', 30, 18))
    expect(partsIn(mixed, 'CNY', true)).toMatchObject({
      input: 40,
      requests: 2,
      cost: 18,
      unpricedTokens: 10,
    })
    expect(partsIn(dollars(10, 0), 'CNY', true).cost).toBe(0)
    expect(partsIn(dollars(10, null), 'CNY', true).cost).toBeNull()
    const plain = dollars(10, 1)
    expect(partsIn(plain, 'USD', true)).toBe(plain)
  })
})
