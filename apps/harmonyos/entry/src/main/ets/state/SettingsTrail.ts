// The way back inside You: the pages under the one that shows, in the order they were opened. A page opened from
// outside, such as from search, has none under it.

export interface SettingsPlace<Page> {
  page: Page;
  trail: Page[];
}

/** The trail after another page opens over `from`. */
export function settingsForward<Page>(trail: Page[], from: Page): Page[] {
  return trail.concat([from]);
}

/**
 * Where back leads, or undefined when it leaves You. Beside its list, `beside`, the list itself is no page to go
 * back to.
 */
export function settingsBack<Page>(trail: Page[], beside: boolean): SettingsPlace<Page> | undefined {
  if (trail.length === 0 || (beside && trail.length === 1)) return undefined;
  return { page: trail[trail.length - 1], trail: trail.slice(0, trail.length - 1) };
}
