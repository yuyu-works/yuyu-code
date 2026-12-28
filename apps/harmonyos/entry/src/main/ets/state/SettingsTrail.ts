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
 * back to. With an explicit root, a lone parent reached through a direct link is still a page.
 */
export function settingsBack<Page>(trail: Page[], beside: boolean, root?: Page): SettingsPlace<Page> | undefined {
  if (trail.length === 0 || (beside && trail.length === 1 && (root === undefined || trail[0] === root))) return undefined;
  return { page: trail[trail.length - 1], trail: trail.slice(0, trail.length - 1) };
}

export interface SettingsRouteLike {
  kind: string;
}

/** Index of the active Settings root route in a navigation stack, or -1 when outside Settings. */
export function settingsRouteIndex<R extends SettingsRouteLike>(stack: readonly R[]): number {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].kind === 'settings') return i;
  }
  return -1;
}

/**
 * Replaces any detail routes pushed above the Settings root with `next` so picking a computer
 * or workspace destination from the wide Settings sidebar updates the detail pane without
 * leaving Settings or stacking sibling pages.
 */
export function replaceAfterSettingsRoute<R extends SettingsRouteLike>(stack: readonly R[], next: R): R[] {
  const idx = settingsRouteIndex(stack);
  if (idx < 0) return stack.concat([next]);
  return stack.slice(0, idx + 1).concat([next]);
}

/** Returns to the Settings root route so a Settings sub-page picked in the sidebar is visible. */
export function truncateToSettingsRoute<R extends SettingsRouteLike>(stack: readonly R[]): R[] {
  const idx = settingsRouteIndex(stack);
  if (idx < 0 || idx === stack.length - 1) return stack.slice();
  return stack.slice(0, idx + 1);
}

/** Leaves Settings and every detail route pushed on top of it. */
export function closeFromSettingsRoute<R extends SettingsRouteLike>(stack: readonly R[]): R[] {
  const idx = settingsRouteIndex(stack);
  if (idx < 0) return stack.slice();
  return stack.slice(0, idx);
}
