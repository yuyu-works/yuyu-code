// A pull request's state in the colors GitHub gives it.

export function pullRequestColor(state: string | undefined, isDark: boolean): string {
  switch (state) {
    case 'merged': return isDark ? '#A371F7' : '#8250DF';
    case 'closed': return isDark ? '#F85149' : '#CF222E';
    case 'draft': return isDark ? '#8B949E' : '#6E7781';
    default: return isDark ? '#3FB950' : '#1A7F37';
  }
}

/** `color` (#RRGGBB) at `alpha` 0..1. */
export function withAlpha(color: string, alpha: number): string {
  const rgb = color.length === 9 ? color.substring(3) : color.substring(1);
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).toUpperCase();
  return `#${a.length < 2 ? '0' + a : a}${rgb}`;
}

/** Whether text in `ink` is meant for a dark ground: what the app draws tells more than the system's mode does. */
export function isDarkInk(ink: string): boolean {
  const rgb = ink.length === 9 ? ink.substring(3) : ink.substring(1);
  const value = parseInt(rgb, 16);
  return ((value >> 16) & 0xFF) * 0.299 + ((value >> 8) & 0xFF) * 0.587 + (value & 0xFF) * 0.114 > 127;
}
