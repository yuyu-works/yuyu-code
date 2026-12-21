// The colors a palette gives a figure, as tokens: its body's color and, from the palette across
// the wheel, what it wears and the plush set's signs. tools/yuyu/bot-figures.mjs writes the phone
// apps' palettes from these.
import type { BotAvatarPalette } from '@shared/bots'

/** The palette's main color fills the body. */
export const FIGURE_PAPER: Record<BotAvatarPalette, string> = {
  fox: 'var(--bot-avatar-fox-paper)',
  slate: 'var(--bot-avatar-slate-paper)',
  sage: 'var(--bot-avatar-sage-paper)',
  indigo: 'var(--bot-avatar-indigo-paper)',
  amber: 'var(--bot-avatar-amber-paper)',
  rose: 'var(--bot-avatar-rose-paper)',
  cyan: 'var(--bot-avatar-cyan-paper)',
  plum: 'var(--bot-avatar-plum-paper)',
}

/**
 * The palette across the wheel, for what a figure wears and the plush set's signs: blue on warm
 * bodies, orange on cool ones.
 */
export const FIGURE_ACCENT: Record<BotAvatarPalette, BotAvatarPalette> = {
  fox: 'indigo',
  slate: 'amber',
  sage: 'rose',
  indigo: 'amber',
  amber: 'indigo',
  rose: 'cyan',
  cyan: 'fox',
  plum: 'amber',
}
export const FIGURE_BADGE: Record<BotAvatarPalette, BotAvatarPalette> = {
  fox: 'indigo',
  amber: 'indigo',
  rose: 'indigo',
  plum: 'indigo',
  slate: 'fox',
  sage: 'fox',
  indigo: 'fox',
  cyan: 'fox',
}

/** The figure's color variables for a palette: the body, the accent and the plush set's badge. */
export function figureColors(palette: BotAvatarPalette) {
  return {
    '--c': FIGURE_PAPER[palette] ?? FIGURE_PAPER.fox,
    '--ym-accent': FIGURE_PAPER[FIGURE_ACCENT[palette] ?? 'indigo'],
    '--ym-badge': FIGURE_PAPER[FIGURE_BADGE[palette] ?? 'indigo'],
  }
}
