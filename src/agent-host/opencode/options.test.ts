import { describe, expect, it } from 'vitest'
import { CONFIG, configOptions, type Offer } from './options'

describe('opencode configOptions', () => {
  const offer: Offer = {
    models: [
      {
        providerID: 'anthropic',
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        variants: [{ id: 'high' }],
      },
      {
        providerID: 'kettu_deepseek',
        id: 'deepseek-reasoner',
        name: 'DeepSeek Reasoner',
        variants: [{ id: 'max' }],
      },
    ],
    agents: [],
    commands: [],
    skills: [],
    defaultModel: { providerID: 'kettu_deepseek', id: 'deepseek-reasoner' },
  }

  it('excludes Kettu-managed kettu_* providers from native model choices and default fallback', () => {
    const opts = configOptions(offer, { model: null, agent: null })
    const modelOpt = opts.find((o) => o.id === CONFIG.model)
    expect(modelOpt).toBeDefined()
    expect(modelOpt?.value).toBe('anthropic/claude-sonnet-4-6')
    expect(modelOpt?.choices?.map((c) => c.value)).toEqual(['anthropic/claude-sonnet-4-6'])
  })

  it('only labels unrenamed OpenCode modes and keeps the selected id', () => {
    const agents = [
      { id: 'build', name: 'build', mode: 'primary' },
      { id: 'plan', name: 'My plan', mode: 'primary' },
      { id: 'code', name: 'code', mode: 'primary' },
    ]
    const options = configOptions({ ...offer, agents }, { model: null, agent: 'plan' })
    const mode = options.find((o) => o.id === CONFIG.mode)
    expect(mode?.value).toBe('plan')
    expect(mode?.choices).toEqual([
      { value: 'build', name: 'build', nameTemplate: { key: 'yuyuMode.build' } },
      { value: 'plan', name: 'My plan' },
      { value: 'code', name: 'code' },
    ])
  })

  it('keeps active kettu_* session model value and effort variants while excluding kettu_* choices', () => {
    const opts = configOptions(offer, {
      model: { providerID: 'kettu_deepseek', id: 'deepseek-reasoner', variant: 'max' },
      agent: null,
    })
    const modelOpt = opts.find((o) => o.id === CONFIG.model)
    expect(modelOpt?.value).toBe('kettu_deepseek/deepseek-reasoner')
    expect(modelOpt?.choices?.map((c) => c.value)).toEqual(['anthropic/claude-sonnet-4-6'])

    const effortOpt = opts.find((o) => o.id === CONFIG.effort)
    expect(effortOpt?.value).toBe('max')
    expect(effortOpt?.choices?.map((c) => c.value)).toEqual(['max', 'default'])
  })
})
