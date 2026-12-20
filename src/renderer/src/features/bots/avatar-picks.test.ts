import { describe, expect, it } from 'vitest'
import type { BotAvatar } from '@shared/bots'
import {
  currentAvatar,
  pickPreset,
  sendPick,
  showAvatar,
  type Picks,
  type PresetPick,
} from './avatar-picks'

describe('Bot avatar picks while their saves are on the way', () => {
  it('builds each pick on the one before it, not on the avatar still shown', () => {
    const saved: BotAvatar = {
      kind: 'preset',
      preset: 'owl',
      palette: 'indigo',
      set: 'geo',
      outfit: 'glasses',
    }
    let picks: Picks = { sent: [], shown: saved }
    const pick = (change: PresetPick) => {
      const { avatar } = pickPreset(currentAvatar(picks), {}, undefined, change)
      picks = sendPick(picks, avatar)
      return avatar
    }

    // The plush set, then a color 130 ms later, both before the first save is back.
    const plush = pick({ set: 'blob' })
    const amber = pick({ palette: 'amber' })
    expect(amber).toEqual({
      kind: 'preset',
      preset: 'owl',
      palette: 'amber',
      set: 'blob',
      outfit: 'none',
    })

    // The first save comes back, here twice, and the picker keeps building on the color.
    picks = showAvatar(picks, { ...plush })
    picks = showAvatar(picks, { ...plush })
    expect(currentAvatar(picks)).toEqual(amber)
    expect(pick({ preset: 'fox' })).toMatchObject({ preset: 'fox', palette: 'amber', set: 'blob' })

    // The last save settles them all.
    const last = picks.sent.at(-1)!
    picks = showAvatar(picks, { ...last })
    expect(picks.sent).toEqual([])
    expect(currentAvatar(picks)).toEqual(last)

    // An avatar changed elsewhere shows at once, even with a pick still on its way.
    pick({ palette: 'rose' })
    const elsewhere: BotAvatar = { kind: 'monogram', text: 'AB', palette: 'sage' }
    picks = showAvatar(picks, elsewhere)
    expect(currentAvatar(picks)).toEqual(elsewhere)
  })
})
