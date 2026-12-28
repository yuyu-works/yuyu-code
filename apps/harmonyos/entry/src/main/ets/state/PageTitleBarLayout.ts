// Responsive title-bar inset geometry matching HdsNavigation's glass chrome across phones,
// foldables, and tablets so the centered or start-aligned title never overlaps the back button
// or trailing action buttons at any viewport width or text size.

export interface PageTitleBarInsets {
  edge: number;
  left: number;
  right: number;
  leftAligned: boolean;
}

const CHROME_BUTTON_VP: number = 40;
const CHROME_BUTTON_GAP_VP: number = 8;
const TITLE_CLEARANCE_VP: number = 12;

/** Horizontal outer margin matching HdsNavigation's responsive grid breakpoints. */
export function pageTitleBarEdge(barWidthVp: number): number {
  if (barWidthVp >= 840) return 32;
  if (barWidthVp >= 600) return 24;
  return 16;
}

export function computePageTitleBarInsets(
  barWidthVp: number,
  showBackButton: boolean,
  trailingActionCount: number,
): PageTitleBarInsets {
  const edge = pageTitleBarEdge(barWidthVp);
  const count = Math.max(0, Math.floor(trailingActionCount));
  const leadingChrome = showBackButton ? edge + CHROME_BUTTON_VP + TITLE_CLEARANCE_VP : edge;
  const trailingChrome = count > 0
    ? edge + count * CHROME_BUTTON_VP + (count - 1) * CHROME_BUTTON_GAP_VP + TITLE_CLEARANCE_VP
    : edge;
  const leftAligned = count >= 2;
  if (leftAligned) {
    return { edge, left: leadingChrome, right: trailingChrome, leftAligned: true };
  }
  const symmetric = Math.max(leadingChrome, trailingChrome);
  return { edge, left: symmetric, right: symmetric, leftAligned: false };
}
