import { describe, expect, it } from 'vitest'
import { botChatStart } from './bots'
import { externalBotValidators as validate } from './external-bots'
import { agentIdField } from './fields'

describe('the methods about external Bots', () => {
  it('rejects hosted connections even with a known provider and well-formed key', () => {
    const connect = validate['bots.externalConnect']
    expect(() => connect({ provider: 'cue', apiKey: 'abc-123' })).toThrow(
      expect.objectContaining({ code: 'invalid_params' }),
    )
    for (const bad of [
      null,
      { provider: 'other' },
      { provider: 'cue', color: 'pink' },
      { provider: 'cue', apiKey: 'abc\r\nx-other: 1' },
      { provider: 'cue', apiKey: 'a'.repeat(513) },
      { provider: 'cue', ownSignIn: 'yes' },
    ]) {
      expect(() => connect(bad)).toThrow()
    }
  })

  it('change only what a client may change', () => {
    const update = validate['bots.externalUpdate']
    const more = { provider: 'dots', handoffAllowed: [{ botId: 'x', at: 1 }] }
    expect(update({ botId: 'b', receive: false, color: null, ...more })).toEqual({
      botId: 'b',
      receive: false,
      color: null,
    })
    expect(() => update({ receive: true })).toThrow()
  })
})

describe('botChatStart', () => {
  it('rejects a hosted account without silently dropping the requested mode', () => {
    expect(botChatStart({ agentId: 'codex', mode: 'agent' })).toEqual({
      agentId: 'codex',
      mode: 'agent',
    })
    const agentId = 'external~muse-0123456789ab'
    for (const mode of ['read-only', 'full-access']) {
      expect(() => botChatStart({ agentId, model: null, mode })).toThrow(
        expect.objectContaining({ code: 'invalid_params' }),
      )
    }
  })
})

describe('agentIdField', () => {
  it('takes no external account for an agent to run something on', () => {
    expect(agentIdField({ agentId: 'claude-code' }, 'agentId')).toBe('claude-code')
    const agentId = 'external~muse-0123456789ab'
    expect(() => agentIdField({ agentId }, 'agentId')).toThrow('valid agent id')
  })
})
