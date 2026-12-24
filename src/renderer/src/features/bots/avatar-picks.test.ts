import { describe, expect, it } from 'vitest'
import {
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
  botAvatarOutfit,
  isBotAvatar,
  keepStoredAvatarLook,
  normalizeBotAvatar,
  type BotAvatar,
} from '@shared/bots'
import {
  currentAvatar,
  FIRST_CHARACTER,
  pickPreset,
  sendPick,
  showAvatar,
  type Picks,
  type PresetAvatar,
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
      const avatar = pickPreset(currentAvatar(picks), FIRST_CHARACTER, change)
      picks = sendPick(picks, avatar)
      return avatar
    }

    // A plush monster, then a color 130 ms later, both before the first save is back.
    const plush = pick({ set: 'blob', preset: 'owl' })
    const amber = pick({ palette: 'amber' })
    expect(amber).toEqual({ ...saved, set: 'blob', palette: 'amber' })

    // The first save comes back, here twice, and the picker keeps building on the color.
    picks = showAvatar(picks, { ...plush })
    picks = showAvatar(picks, { ...plush })
    expect(currentAvatar(picks)).toEqual(amber)
    expect(pick({ set: 'blob', preset: 'fox' })).toEqual({ ...amber, preset: 'fox' })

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

describe('what a pick in the characters tab stores', () => {
  const pick = (stored: BotAvatar, change: PresetPick) =>
    pickPreset(stored, FIRST_CHARACTER, change)

  it('is read by every app out there, whatever the group and the character', () => {
    const before: PresetAvatar = { kind: 'preset', preset: 'owl', palette: 'indigo' }
    for (const set of BOT_AVATAR_SETS) {
      for (const preset of BOT_AVATAR_PRESETS) {
        const stored = pick(before, { set, preset })
        expect(isBotAvatar(stored)).toBe(true)
        expect(normalizeBotAvatar(stored)).toEqual(stored)
        // Apps from before the sets take the first three; the ones since then also know these sets.
        expect(stored).toEqual({ kind: 'preset', preset, palette: 'indigo', set })
      }
    }
  })

  it('leaves a set and an outfit the pick does not name as they were stored', () => {
    const plain: PresetAvatar = { kind: 'preset', preset: 'owl', palette: 'indigo' }
    expect(pick(plain, {})).toEqual(plain)
    expect(pick(plain, { palette: 'rose' })).toEqual({ ...plain, palette: 'rose' })

    const newer: PresetAvatar = { ...plain, set: 'robot', outfit: 'cape' }
    expect(pick(newer, { palette: 'rose' })).toEqual({ ...newer, palette: 'rose' })
    expect(pick(newer, { set: 'geo', preset: 'bat' })).toEqual({
      ...newer,
      set: 'geo',
      preset: 'bat',
    })
  })

  it('keeps the outfit through a plush monster, which every app draws without one', () => {
    const crowned: PresetAvatar = {
      kind: 'preset',
      preset: 'lion',
      palette: 'sage',
      set: 'geo',
      outfit: 'crown',
    }
    const plush = pick(crowned, { set: 'blob', preset: 'bat' })
    expect(plush).toEqual({ ...crowned, set: 'blob', preset: 'bat' })
    expect(botAvatarOutfit(plush)).toBe('none')
    expect(keepStoredAvatarLook(plush, crowned)).toEqual(plush)
    expect(pick(plush, { set: 'geo', preset: 'lion' })).toEqual(crowned)
  })

  it('comes back to the character kept while a monogram, an image or a pack avatar was on', () => {
    const kept: PresetAvatar = {
      kind: 'preset',
      preset: 'bat',
      palette: 'plum',
      set: 'blob',
      outfit: 'crown',
    }
    const packed: BotAvatar = {
      kind: 'pack',
      packId: 'origami',
      avatarId: 'owl',
      mode: 'tinted',
      palette: 'rose',
      file: 'avatar-idle.svg',
    }
    expect(pickPreset({ kind: 'image', file: 'avatar.webp' }, kept, {})).toEqual(kept)
    expect(pickPreset(packed, kept, {})).toEqual(kept)
    // A monogram is drawn in one of the same colors, so its color stays.
    const monogram: BotAvatar = { kind: 'monogram', text: 'AB', palette: 'sage' }
    expect(pickPreset(monogram, kept, {})).toEqual({ ...kept, palette: 'sage' })
  })

  it('reads a preset id from before the animals as its animal', () => {
    const legacy = { kind: 'preset', preset: 'architect', palette: 'sage' } as unknown as BotAvatar
    expect(pick(legacy, { palette: 'rose' })).toEqual({
      kind: 'preset',
      preset: 'fox',
      palette: 'rose',
    })
  })
})
