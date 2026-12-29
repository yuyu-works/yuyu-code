// Where a button's menu opens, and how tall its page is.

const GAP: number = 6;
/** Kept free at the window's edge; with less the system moves the menu beside the button and over it. */
const EDGE: number = 84;
const LEAST: number = 160;

export const POP_BACK_ROW: number = 40;
export const POP_HEAD_ROW: number = 28;
export const POP_LINE_ROOM: number = 10.5;
export const POP_ACTIONS_ROW: number = 68;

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
    height += kinds[i] === 'line' ? POP_LINE_ROOM : kinds[i] === 'head' ? POP_HEAD_ROW :
      kinds[i] === 'actions' ? POP_ACTIONS_ROW : row;
  }
  return room > 0 ? Math.min(height, room) : height;
}

/** Button and safe host in the same vp coordinate system, including in a sheet or a split pane. */
export interface PopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PopAnchor extends PopRect {
  /** Distinguishes triggers sharing the same overlay when an exit is interrupted. */
  id?: string;
  hostWidth: number;
  hostHeight: number;
  prefer?: 'up' | 'down';
  end?: boolean;
  plus?: boolean;
}

export interface PopLayout {
  start: PopRect;
  card: PopRect;
  up: boolean;
}

const MARGIN: number = 12;

/** Resolve both rectangles before drawing the first frame. A long page scrolls on the roomier side. */
export function popLayout(anchor: PopAnchor, pageWidth: number, pageHeight: number, bottomInset: number = 0): PopLayout {
  const width = Math.min(pageWidth, Math.max(0, anchor.hostWidth - 2 * MARGIN));
  const left = anchor.x + (anchor.end ? anchor.width - width : 0);
  const x = Math.max(MARGIN, Math.min(left, anchor.hostWidth - width - MARGIN));
  const bottom = Math.max(0, anchor.hostHeight - bottomInset);
  const top = Math.min(anchor.y, bottom);
  const above = Math.max(0, top - GAP - MARGIN);
  const below = Math.max(0, bottom - anchor.y - anchor.height - GAP - MARGIN);
  const preferUp = anchor.prefer === undefined ? above > below : anchor.prefer === 'up';
  const up = (preferUp ? above : below) >= pageHeight ? preferUp : above > below;
  const height = Math.min(pageHeight, up ? above : below);
  const y = up ? top - GAP - height : anchor.y + anchor.height + GAP;
  const slice = anchor.width > 280 ? 44 : anchor.width;
  const startX = anchor.x + (anchor.end ? anchor.width - slice : 0);
  return {
    start: { x: startX, y: anchor.y, width: slice, height: anchor.height },
    card: { x, y, width, height },
    up,
  };
}
