export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Sizes are in vp. The insets are the system areas a finger cannot use.
export interface DesktopSpace {
  width: number;
  height: number;
  bottom: number;
  side: number;
  aspect: number;
}

export interface DesktopLayout {
  // A phone on its side has the toolbar at the right instead of the bottom.
  sideways: boolean;
  picture: DesktopRect;
  bar: DesktopRect;
  // All windows, Desktop, Keyboard, Controls.
  cells: DesktopRect[];
  // The picture reaches under the toolbar.
  shaded: boolean;
  left: DesktopRect;
  right: DesktopRect;
  middle: DesktopRect;
  wheel: DesktopRect;
  panel: DesktopRect;
  // The panel comes from the right instead of the bottom.
  aside: boolean;
}

export const DESKTOP_DISC = 52;
export const DESKTOP_WHEEL_WIDTH = 28;
export const DESKTOP_WHEEL_THUMB = 32;
export const DESKTOP_KEY_ROW = 56;
export const DESKTOP_PANEL_SIDE = 14;
export const DESKTOP_TILE_GAP = 10;

const TARGET = 64;
const WHEEL_WIDTH = 48;
const WHEEL_HEIGHT = 112;
const BAR_HEIGHT = 64;
const BAR_WIDTH = 76;
const BAR_NARROW = 64;
const BAR_MAX = 480;
const PICTURE_GAP = 12;
const TILE = 80;
const TILE_LEAST = 72;
// Around the pointer, so that what it points at stays readable above the keyboard.
const POINTER_ROOM = 48;

function rect(x: number, y: number, width: number, height: number): DesktopRect {
  return { x, y, width, height };
}

function around(x: number, y: number, width: number, height: number): DesktopRect {
  return rect(x - width / 2, y - height / 2, width, height);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function overlaps(a: DesktopRect, b: DesktopRect): boolean {
  const gap = 0.001;
  return a.x + a.width > b.x + gap && b.x + b.width > a.x + gap &&
    a.y + a.height > b.y + gap && b.y + b.height > a.y + gap;
}

export function desktopPicture(width: number, height: number, aspect: number): DesktopRect {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const w = Math.min(width, height * ratio);
  const h = Math.min(height, width / ratio);
  return rect((width - w) / 2, (height - h) / 2, w, h);
}

// The window shrinks for the system keyboard. The desktop keeps the height it has without it.
export function desktopHeight(area: number, windowHeight: number): number {
  return windowHeight - area > 80 ? windowHeight : area;
}

export function desktopLayout(space: DesktopSpace): DesktopLayout {
  const width = Math.max(1, space.width);
  const height = Math.max(1, space.height);
  const picture = desktopPicture(width, height, space.aspect);
  const pictureEnd = picture.y + picture.height;
  const phone = Math.min(width, height) < 600;
  const sideways = phone && width > height;
  const cells: DesktopRect[] = [];
  let bar: DesktopRect;
  let left: DesktopRect;
  let middle: DesktopRect;
  let wheel: DesktopRect;
  if (sideways) {
    // Narrower rather than over the picture.
    const barWidth = clamp(width - picture.x - picture.width - space.side, BAR_NARROW, BAR_WIDTH);
    bar = rect(width - barWidth - space.side, 0, barWidth + space.side, height);
    const cell = (height - space.bottom) / 4;
    // Turning the phone puts what was at the right end at the top.
    for (let i = 3; i >= 0; i--) cells.push(rect(bar.x, cell * i, barWidth, cell));
    left = around(width / 2 - 48, height - Math.max(64, space.bottom + TARGET / 2 + 4), TARGET, TARGET);
    middle = around(bar.x - 88, height / 2, TARGET, TARGET);
    wheel = rect(bar.x - WHEEL_WIDTH, (height - WHEEL_HEIGHT) / 2, WHEEL_WIDTH, WHEEL_HEIGHT);
  } else {
    const barWidth = Math.min(width, BAR_MAX);
    bar = rect((width - barWidth) / 2, height - space.bottom - BAR_HEIGHT, barWidth, BAR_HEIGHT);
    for (let i = 0; i < 4; i++) cells.push(rect(bar.x + barWidth / 4 * i, bar.y, barWidth / 4, BAR_HEIGHT));
    left = around(width / 2 - 48, bar.y - 60, TARGET, TARGET);
    // Below the picture. Without room there, they float on it, above the left and right buttons.
    const inset = (TARGET - DESKTOP_DISC) / 2;
    const row = Math.min(pictureEnd + PICTURE_GAP - inset, left.y - TARGET);
    middle = rect(width - 88 - TARGET / 2, row, TARGET, TARGET);
    wheel = rect(width - 32 - WHEEL_WIDTH / 2, Math.min(row + inset, bar.y - WHEEL_HEIGHT - PICTURE_GAP),
      WHEEL_WIDTH, WHEEL_HEIGHT);
  }
  const right = rect(left.x + 96, left.y, TARGET, TARGET);
  let panel: DesktopRect;
  if (!phone) {
    panel = rect(width - 360, 0, 360, bar.y);
  } else if (sideways) {
    const panelWidth = Math.min(330, bar.x);
    panel = rect(bar.x - panelWidth, 0, panelWidth, height);
  } else {
    const panelHeight = Math.min(height * 0.45, bar.y);
    panel = rect(0, bar.y - panelHeight, width, panelHeight);
  }
  return {
    sideways, picture, bar, cells, shaded: overlaps(picture, bar), left, right, middle, wheel, panel,
    aside: !phone || sideways,
  };
}

// Tiles that do not all fit leave half of one at the edge, which tells that there are more. Larger
// text makes them wider, so that a long word stays whole.
export function desktopTileWidth(panel: number, count: number, textScale: number): number {
  const grown = 1 + (clamp(textScale, 1, 1.3) - 1) * 2 / 3;
  const least = TILE_LEAST * grown;
  const fit = (panel - 2 * DESKTOP_PANEL_SIDE + DESKTOP_TILE_GAP) / count - DESKTOP_TILE_GAP;
  if (fit >= least) return Math.min(TILE * grown, fit);
  const room = panel - DESKTOP_PANEL_SIDE;
  const whole = Math.max(1, Math.floor((room - least / 2) / (least + DESKTOP_TILE_GAP)));
  return (room - whole * DESKTOP_TILE_GAP) / (whole + 0.5);
}

// How far the picture moves up to keep the pointer above the keyboard and its row of keys.
export function desktopLift(pointerY: number, picture: DesktopRect, visible: number): number {
  const end = visible - DESKTOP_KEY_ROW;
  const covered = picture.y + picture.height - end;
  if (covered <= 0) return 0;
  return clamp(pointerY + POINTER_ROOM - end, 0, covered + POINTER_ROOM / 2);
}
