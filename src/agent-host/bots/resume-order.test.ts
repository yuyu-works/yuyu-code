import { describe, expect, it } from 'vitest'
import { SINCE_KETTU_0_1_107 } from '@shared/yuyu/kettu-version'
import { resumeFrom, resumeFromOutside } from './resume-order'

describe('resumeFromOutside version requirement', () => {
  it('refuses older peers with the Yuyu Code release version instead of an upstream Kettu number', () => {
    const bot = {
      id: 'bot-1',
      name: 'Ops',
      avatar: { kind: 'preset' as const, preset: 'fox' as const, palette: 'amber' as const },
    }
    const from = resumeFrom(bot, 'cut')
    let caught: unknown
    try {
      resumeFromOutside(
        bot,
        from,
        { level: 'read', asker: { access: 'ask' } },
        { hostName: 'OldMac' },
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const message = (caught as Error).message
    expect(message).toContain('OldMac')
    expect(message).toContain(SINCE_KETTU_0_1_107)
    expect(message).not.toContain('0.1.98')
  })

  it('propagates outside origin and level when the peer supports per-turn outside levels', () => {
    const bot = {
      id: 'bot-1',
      name: 'Ops',
      avatar: { kind: 'preset' as const, preset: 'fox' as const, palette: 'amber' as const },
    }
    const from = resumeFrom(bot, 'cut')
    const result = resumeFromOutside(
      bot,
      from,
      { level: 'read', asker: { access: 'act' } },
      { hostName: 'NewMac', outsideTurns: true },
    )
    expect(result.outside).toBe(true)
    expect(result.access).toBe('ask')
    expect(result.bot).toMatchObject({ id: 'bot-1', level: 'read' })
  })
})
