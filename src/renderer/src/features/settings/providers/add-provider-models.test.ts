import { describe, expect, it } from 'vitest'
import type { ProviderModel, ProviderTestResult } from '@shared/providers'
import { modelsAfterConnect } from './add-provider-models'
import { groupModelsByMaker } from './model-makers'

type Found = ProviderTestResult['models'][number]

function found(id: string): Found {
  return { id, contextWindow: 128_000 }
}

function model(id: string): ProviderModel {
  return { id, contextWindow: 128_000, price: null, enabled: false, source: 'synced' }
}

describe('modelsAfterConnect', () => {
  it('orders discovered models by popularity and leaves non-chat models unticked', () => {
    const result = modelsAfterConnect(
      null,
      [],
      [
        found('bge-m3'),
        found('dall-e-3'),
        found('whisper-1'),
        found('gpt-4o-2024-08-06'),
        found('gpt-5-mini'),
        found('gpt-5'),
        found('claude-sonnet-4-5'),
      ],
      false,
    )

    const ids = result.map((m) => m.id)
    expect(ids.indexOf('gpt-5')).toBeLessThan(ids.indexOf('gpt-5-mini'))
    expect(ids.indexOf('gpt-5-mini')).toBeLessThan(ids.indexOf('gpt-4o-2024-08-06'))
    expect(ids.indexOf('claude-sonnet-4-5')).toBeLessThan(ids.indexOf('dall-e-3'))
    expect(ids.indexOf('gpt-4o-2024-08-06')).toBeLessThan(ids.indexOf('bge-m3'))

    const enabled = new Set(result.filter((m) => m.enabled).map((m) => m.id))
    expect(enabled.has('gpt-5')).toBe(true)
    expect(enabled.has('claude-sonnet-4-5')).toBe(true)
    expect(enabled.has('dall-e-3')).toBe(false)
    expect(enabled.has('whisper-1')).toBe(false)
    expect(enabled.has('bge-m3')).toBe(false)
  })

  it('never picks non-chat models as starters in a large catalog', () => {
    const nonChat = Array.from({ length: 32 }, (_, i) => found(`text-embedding-v${i + 1}`))
    const chat = [found('acme-chat-2'), found('acme-chat-1')]
    const result = modelsAfterConnect(null, [], [...nonChat, ...chat], false)
    const enabled = result.filter((m) => m.enabled).map((m) => m.id)
    expect(enabled).toEqual(['acme-chat-2', 'acme-chat-1'])
  })
})

describe('groupModelsByMaker', () => {
  it('orders models within each maker family and ranks makers by popularity', () => {
    const groups = groupModelsByMaker([
      model('flux-pro'),
      model('gpt-4o-2024-08-06'),
      model('gpt-5-mini'),
      model('gpt-5'),
      model('claude-3-5-haiku'),
      model('claude-sonnet-4-5'),
    ])

    const openai = groups.find((g) => g.models.some((m) => m.id === 'gpt-5'))
    expect(openai?.models.map((m) => m.id)).toEqual(['gpt-5', 'gpt-5-mini', 'gpt-4o-2024-08-06'])

    const anthropic = groups.find((g) => g.models.some((m) => m.id === 'claude-sonnet-4-5'))
    expect(anthropic?.models.map((m) => m.id)).toEqual(['claude-sonnet-4-5', 'claude-3-5-haiku'])

    // Pure non-chat maker group falls to the end.
    expect(groups.at(-1)?.models.map((m) => m.id)).toEqual(['flux-pro'])
  })
})
