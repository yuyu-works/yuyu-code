// Where a button's menu opens, and how tall its page is.

const GAP: number = 6;
/** Kept free at the window's edge; with less the system moves the menu beside the button and over it. */
const EDGE: number = 84;
const LEAST: number = 160;

export const POP_BACK_ROW: number = 40;
export const POP_HEAD_ROW: number = 28;
export const POP_LINE_ROOM: number = 10.5;

export interface PopPlace {
  /** From a button in the window's lower half it opens upwards, and a shorter page keeps to the button. */
  up: boolean;
  /** The tallest it may be there; a longer page scrolls. */
  room: number;
}

export function popPlace(top: number, height: number, windowHeight: number): PopPlace {
  const up = top + height / 2 > windowHeight / 2;
  return { up, room: Math.max(LEAST, (up ? top : windowHeight - top - height) - GAP - EDGE) };
}

/** The height of the page shown, whatever the one before it had; `room` is 0 where the system finds the place. */
export function popHeight(kinds: string[], further: boolean, row: number, padding: number, room: number): number {
  let height = 2 * padding + (further ? POP_BACK_ROW : 0);
  for (let i = 0; i < kinds.length; i++) {
    height += kinds[i] === 'line' ? POP_LINE_ROOM : kinds[i] === 'head' ? POP_HEAD_ROW : row;
  }
  return room > 0 ? Math.min(height, room) : height;
}
