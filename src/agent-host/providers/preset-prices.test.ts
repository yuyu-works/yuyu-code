// A preset's price is what a turn is billed at, ahead of the bundled price list, so a wrong one shows
// as a wrong cost. Where both give a model's price in dollars, they have to be close.

import { expect, it } from 'vitest'
import type { ModelPrice } from '@shared/providers'
import { normalizeModel, priceFor } from '../usage/model'
import { loadBundledProviderManifest } from './manifest'

/** How many times one price may be the other. */
const CLOSE = 1.25

/** Presets whose price is meant to differ from the list's, and why. */
const DIFFERENT: Record<string, string> = {
  'yuyu deepseek-v4.1-flash': 'YUYU.API has its own output and cache read rates.',
  'openrouter deepseek/deepseek-r1': 'An open model: the list has the price of another host.',
  'mistral mistral-large-latest':
    'The list has the first Mistral Large, the name is now the fourth.',
}

/** The kinds of token whose prices are too far apart; the list has 0 for a price it lacks. */
function farApart(price: ModelPrice, listed: NonNullable<ReturnType<typeof priceFor>>): string[] {
  return (['input', 'output', 'cacheRead', 'cacheWrite'] as const).filter((kind) => {
    const own = price[kind]
    const other = listed[kind] * 1_000_000
    return own !== undefined && other > 0 && (own > other * CLOSE || other > own * CLOSE)
  })
}

it('prices preset models in dollars as the price list does', () => {
  const compared: string[] = []
  const different: string[] = []
  for (const preset of loadBundledProviderManifest().presets) {
    for (const { id, price } of preset.models) {
      const listed = priceFor(normalizeModel(id))
      if (price?.currency !== 'USD' || !listed) continue
      compared.push(`${preset.id} ${id}`)
      if (farApart(price, listed).length > 0) different.push(`${preset.id} ${id}`)
    }
  }
  expect(compared).toContain('anthropic claude-opus-4-5')
  expect(different.sort()).toEqual(Object.keys(DIFFERENT).sort())
})
