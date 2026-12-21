// Picks in the Bot avatar picker. Bot settings save each pick through the host and pass the avatar
// back only once it is saved, so a pick made sooner has to build on the one before it, not on the
// avatar the props still show, or it undoes that one.
import {
  botAvatarPreset,
  type BotAvatar,
  type BotAvatarOutfit,
  type BotAvatarPalette,
  type BotAvatarPreset,
  type BotAvatarSet,
} from '@shared/bots'

/** A preset's set and outfit as stored, ids only a newer app draws included, so a save keeps them. */
export interface Look {
  set?: string
  outfit?: string
}

export interface PresetPick {
  preset?: BotAvatarPreset
  palette?: BotAvatarPalette
  set?: BotAvatarSet
  outfit?: BotAvatarOutfit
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

/** The character, color and look `avatar` has, or what a pick of a character starts from. */
export function presetBase(avatar: BotAvatar, kept: Look) {
  return {
    preset: (avatar.kind === 'preset' && botAvatarPreset(avatar.preset)) || 'fox',
    palette: avatar.kind === 'image' ? 'fox' : (avatar.palette ?? 'fox'),
    look: avatar.kind === 'preset' ? { set: avatar.set, outfit: avatar.outfit } : kept,
  } satisfies { preset: BotAvatarPreset; palette: BotAvatarPalette; look: Look }
}

/**
 * The avatar a pick in the characters tab makes from the current one. Plush blobs wear nothing, so
 * trying them stores no outfit and puts the one worn away in `worn`, and back with the monsters it
 * goes on again.
 */
export function pickPreset(
  current: BotAvatar,
  kept: Look,
  worn: string | undefined,
  pick: PresetPick,
): { avatar: Extract<BotAvatar, { kind: 'preset' }>; worn: string | undefined } {
  const { preset, palette, look } = presetBase(current, kept)
  let outfit = pick.outfit ?? look.outfit ?? 'none'
  let nextWorn = worn
  if (pick.set === 'blob') {
    nextWorn = look.outfit
    outfit = 'none'
  } else if (pick.set === 'geo') {
    outfit = worn ?? 'none'
  }
  return {
    avatar: {
      kind: 'preset',
      preset: pick.preset ?? preset,
      palette: pick.palette ?? palette,
      set: pick.set ?? look.set ?? 'geo',
      outfit,
    },
    worn: nextWorn,
  }
}
