// Picks in the Bot avatar picker. Bot settings save each pick through the host and pass the avatar
// back only once it is saved, so a pick made sooner has to build on the one before it, not on the
// avatar the props still show, or it undoes that one.
import {
  botAvatarPreset,
  type BotAvatar,
  type BotAvatarPalette,
  type BotAvatarPreset,
  type BotAvatarSet,
} from '@shared/bots'

export type PresetAvatar = Extract<BotAvatar, { kind: 'preset' }>

/** The character a Bot that never had one starts from. */
export const FIRST_CHARACTER: PresetAvatar = { kind: 'preset', preset: 'fox', palette: 'fox' }

/** What a pick changes: a character comes with its set, a color comes alone. */
export interface PresetPick {
  preset?: BotAvatarPreset
  palette?: BotAvatarPalette
  set?: BotAvatarSet
}

/** The picks sent and not shown back yet, oldest first, and the avatar the props show. */
export interface Picks {
  sent: readonly BotAvatar[]
  shown: BotAvatar
}

const fields = (avatar: BotAvatar) =>
  JSON.stringify(
    Object.entries(avatar)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )

/** Whether two avatars are the same, field by field. */
export const sameAvatar = (a: BotAvatar, b: BotAvatar): boolean => fields(a) === fields(b)

/** The avatar the picker shows and builds on: its last pick, until that one comes back. */
export const currentAvatar = (picks: Picks): BotAvatar => picks.sent.at(-1) ?? picks.shown

export const sendPick = (picks: Picks, avatar: BotAvatar): Picks => ({
  ...picks,
  sent: [...picks.sent, avatar],
})

/**
 * The picks once the props show `shown`: an earlier pick coming back changes nothing, the last one
 * settles them all, and an avatar changed elsewhere shows at once.
 */
export function showAvatar(picks: Picks, shown: BotAvatar): Picks {
  const last = picks.sent.at(-1)
  const earlier = picks.sent.some((avatar) => sameAvatar(avatar, shown))
  return {
    sent: last && !sameAvatar(last, shown) && earlier ? picks.sent : [],
    shown,
  }
}

/**
 * The character `avatar` shows, or `kept` while it shows none. A monogram is drawn in one of the
 * same colors, so its color stays.
 */
export function presetBase(avatar: BotAvatar, kept: PresetAvatar): PresetAvatar {
  if (avatar.kind === 'preset') {
    return { ...avatar, preset: botAvatarPreset(avatar.preset) ?? FIRST_CHARACTER.preset }
  }
  return avatar.kind === 'monogram' ? { ...kept, palette: avatar.palette } : kept
}

/**
 * The avatar a pick in the characters tab makes. What the pick does not name stays as stored: an
 * outfit, which no app draws any more, and a set only a newer app draws.
 */
export function pickPreset(current: BotAvatar, kept: PresetAvatar, pick: PresetPick): PresetAvatar {
  return { ...presetBase(current, kept), ...pick }
}
