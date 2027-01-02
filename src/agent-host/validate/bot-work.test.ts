import { describe, expect, it } from 'vitest'
import { createValidators } from '../validate'

const validate = createValidators('darwin')
const draft = { agentId: 'codex', name: 'A', handle: 'a' }
const work = { agentId: 'claude-code', model: 'sonnet', effort: null }

describe('Bot work requests', () => {
  it('distinguishes an edit from a reset and an older client', () => {
    const update = (changes: object) => validate['bots.update']({ botId: 'a', changes }).changes
    expect(validate['bots.create']({ ...draft, work }).work).toEqual(work)
    expect(update({ work })).toEqual({ work })
    expect(update({ work: null })).toEqual({ work: null })
    expect(update({ name: 'B' })).toEqual({ name: 'B' })
    for (const bad of [{}, { ...work, mode: 'full' }, { ...work, model: 1 }, { agentId: '?' }]) {
      expect(() => update({ work: bad })).toThrow()
      expect(() => validate['bots.create']({ ...draft, work: bad })).toThrow()
    }
  })

  it('bounds the time span and accepts only session IDs on the serving host', () => {
    const lookup = validate['usage.sessions']
    const params = { from: 0, to: 86_400_000, sessionIds: ['s'] }
    expect(lookup(params)).toEqual(params)
    for (const patch of [
      { sessionIds: [] },
      { sessionIds: [''] },
      { sessionIds: Array(10_001).fill('s') },
      { botId: 'b' },
      { to: 0 },
      { to: 26 * 3_600_000 },
    ]) {
      expect(() => lookup({ ...params, ...patch })).toThrow()
    }
    const spend = { botId: 'b', from: 0, to: 25 * 3_600_000 }
    expect(validate['bots.spend'](spend)).toEqual(spend)
    expect(() => validate['bots.spend']({ ...spend, from: -1 })).toThrow()
  })
})
