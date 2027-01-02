export interface DesktopSize {
  width: number;
  height: number;
}

export interface DesktopRect extends DesktopSize {
  x: number;
  y: number;
  fit?: boolean;
}

// Sizes are in vp. The insets are the system areas a finger cannot use.
export interface DesktopSpace {
  width: number;
  height: number;
  top: number;
  bottom: number;
  side: number;
  aspect: number;
  showsLatency?: boolean;
  shortcuts?: boolean;
  buttons?: boolean;
}

export interface DesktopLayout {
  // A phone on its side has the toolbar at the right instead of the bottom.
  sideways: boolean;
  // What neither the toolbar nor the system covers.
  free: DesktopRect;
  picture: DesktopRect;
  bar: DesktopRect;
  latency: DesktopRect;
  // All windows, Desktop, Keyboard, Controls.
  cells: DesktopRect[];
  left: DesktopRect;
  right: DesktopRect;
  middle: DesktopRect;
  wheel: DesktopRect;
  panel: DesktopRect;
  // The panel comes from the right instead of the bottom.
  aside: boolean;
  shortcuts?: DesktopRect;
}

export const DESKTOP_DISC = 52;
export const DESKTOP_WHEEL_WIDTH = 28;
export const DESKTOP_WHEEL_THUMB = 32;
export const DESKTOP_KEY_ROW = 56;
export const DESKTOP_PANEL_SIDE = 14;
export const DESKTOP_TILE_GAP = 10;
export const DESKTOP_HAND_HEIGHT = 44;
export const DESKTOP_HAND_GAP = 8;
export const DESKTOP_HAND_LIFT = 52;
export const DESKTOP_HAND_SIDE_WIDTH = 64;

const TARGET = 64;
const WHEEL_WIDTH = 48;
const WHEEL_HEIGHT = 112;
const BAR_HEIGHT = 64;
const BAR_WIDTH = 76;
const BAR_NARROW = 64;
const BAR_MAX = 480;
const PICTURE_GAP = 12;
const BUTTON_STEP = 96;
const BUTTON_STEP_BESIDE = 72;
const TILE = 80;
const TILE_LEAST = 72;
// The row of keys: 17 of them, with a gap after every four up to the last five.
const KEYS = 17;
const KEY_STEP = 54;
const KEY_GROUP_GAP = 9;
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

export function within(inner: DesktopRect, outer: DesktopRect): boolean {
  return inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width &&
    inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height;
}

function isPhone(width: number, height: number): boolean { return Math.min(width, height) < 600; }

// As near the middle as the free part lets it. What is too large for that part is shown whole,
// under what covers the screen if need be.
function place(length: number, screen: number, start: number, end: number): number {
  const middle = (screen - length) / 2;
  if (length <= end - start) return clamp(middle, start, end - length);
  return Math.max(0, Math.min(middle, end - length));
}

export function desktopPicture(
  width: number, height: number, aspect: number, free: DesktopRect = rect(0, 0, width, height),
): DesktopRect {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  // A tablet can do with a little less and keep a Dock or a taskbar clear of the toolbar.
  const room = isPhone(width, height) && !free.fit ? rect(0, 0, width, height) : free;
  const w = Math.min(room.width, room.height * ratio);
  const h = Math.min(room.height, room.width / ratio);
  return rect(place(w, width, free.x, free.x + free.width), place(h, height, free.y, free.y + free.height), w, h);
}

// The window shrinks for the system keyboard. The desktop keeps the height it has without it.
export function desktopHeight(area: number, windowHeight: number): number {
  return windowHeight - area > 80 ? windowHeight : area;
}

export function desktopLayout(space: DesktopSpace): DesktopLayout {
  const width = Math.max(1, space.width);
  const height = Math.max(1, space.height);
  const phone = isPhone(width, height);
  const sideways = phone && width > height;
  const cells: DesktopRect[] = [];
  let free: DesktopRect;
  let picture: DesktopRect;
  let bar: DesktopRect;
  let latency: DesktopRect;
  let left: DesktopRect;
  let middle: DesktopRect;
  let wheel: DesktopRect;
  let step = BUTTON_STEP;
  if (sideways) {
    const barWidth = clamp(desktopPicture(width, height, space.aspect).x - space.side, BAR_NARROW, BAR_WIDTH);
    bar = rect(width - barWidth - space.side, 0, barWidth + space.side, height);
    // The status bar is hidden, and the camera is at one of the sides.
    free = rect(space.side, 0, bar.x - space.side, height - space.bottom);
    picture = desktopPicture(width, height, space.aspect, free);
    const top = space.showsLatency ? Math.max(8, space.side / 2) + 44 : 0;
    latency = rect(bar.x, 0, barWidth, top);
    const bottom = space.showsLatency ? space.bottom / 2 : space.bottom;
    const cell = (height - top - bottom) / 4;
    // Turning the phone puts what was at the right end at the top.
    for (let i = 3; i >= 0; i--) {
      const extra = i === 3 && space.showsLatency ? bottom : 0;
      cells.push(rect(bar.x, top + cell * i, barWidth, cell + extra));
    }
    left = around(width / 2 - step / 2, height - Math.max(64, space.bottom + TARGET / 2 + 4), TARGET, TARGET);
    middle = around(bar.x - 88, height / 2, TARGET, TARGET);
    wheel = rect(bar.x - WHEEL_WIDTH, (height - WHEEL_HEIGHT) / 2, WHEEL_WIDTH, WHEEL_HEIGHT);
  } else {
    const barWidth = Math.min(width, BAR_MAX);
    bar = rect((width - barWidth) / 2, height - space.bottom - BAR_HEIGHT, barWidth, BAR_HEIGHT);
    const beside = !phone && bar.x - space.side >= 212;
    latency = rect(space.side + 4, beside ? bar.y + BAR_HEIGHT / 2 - 24 : space.top, 212, 48);
    free = rect(space.side, space.top, width - 2 * space.side, bar.y - space.top);
    picture = desktopPicture(width, height, space.aspect, free);
    for (let i = 0; i < 4; i++) cells.push(rect(bar.x + barWidth / 4 * i, bar.y, barWidth / 4, BAR_HEIGHT));
    if (bar.x >= 3 * BUTTON_STEP_BESIDE + WHEEL_WIDTH) {
      // A wide tablet has room for them beside the toolbar, off the picture.
      step = BUTTON_STEP_BESIDE;
      left = rect(width - 88 - TARGET / 2 - 2 * step, bar.y, TARGET, TARGET);
      middle = rect(left.x + 2 * step, bar.y, TARGET, TARGET);
      wheel = rect(width - 32 - WHEEL_WIDTH / 2, bar.y + BAR_HEIGHT - WHEEL_HEIGHT, WHEEL_WIDTH, WHEEL_HEIGHT);
    } else {
      left = around(width / 2 - step / 2, bar.y - 60, TARGET, TARGET);
      if (!phone && space.buttons !== false) {
        // The picture goes up as far as it can, so that these leave a Dock clear, too.
        free.height = clamp(picture.height, left.y - free.y, free.height);
        picture = desktopPicture(width, height, space.aspect, free);
      }
      // Below the picture. A phone without room there has them float on it, above the left and right buttons.
      const inset = (TARGET - DESKTOP_DISC) / 2;
      const row = Math.min(picture.y + picture.height + PICTURE_GAP - inset, phone ? left.y - TARGET : left.y);
      middle = rect(width - 88 - TARGET / 2, row, TARGET, TARGET);
      wheel = rect(width - 32 - WHEEL_WIDTH / 2, Math.min(row + inset, bar.y - WHEEL_HEIGHT - PICTURE_GAP),
        WHEEL_WIDTH, WHEEL_HEIGHT);
    }
  }
  const right = rect(left.x + step, left.y, TARGET, TARGET);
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
  const layout: DesktopLayout = {
    sideways, free, picture, bar, latency, cells, left, right, middle, wheel, panel, aside: !phone || sideways,
  };
  if (space.shortcuts) placeHandShortcuts(layout, space);
  return layout;
}

// The four toolbar buttons never move. Hand shortcuts sit above the bottom bar (portrait/tablet)
// or inside the left gutter (landscape, mirroring the right toolbar when the gutter is tight).
function placeHandShortcuts(plan: DesktopLayout, space: DesktopSpace): void {
  const width = Math.max(1, space.width);
  const height = Math.max(1, space.height);
  const side = space.side;
  const bar = plan.bar;
  const free = plan.free;
  if (plan.sideways) {
    const room = Math.max(DESKTOP_HAND_HEIGHT, height - space.bottom);
    const pad = Math.min(24, Math.max(8, Math.floor((room - DESKTOP_HAND_HEIGHT) / 2)));
    const stripHeight = Math.max(DESKTOP_HAND_HEIGHT, room - 2 * pad);
    const gutter = plan.picture.x - side;
    if (gutter >= DESKTOP_HAND_SIDE_WIDTH + 5) {
      const stripX = Math.max(side, plan.picture.x - DESKTOP_HAND_SIDE_WIDTH - 5);
      plan.shortcuts = rect(stripX, pad, DESKTOP_HAND_SIDE_WIDTH, stripHeight);
      free.x = stripX + DESKTOP_HAND_SIDE_WIDTH;
      free.width = Math.max(1, bar.x - free.x);
    } else {
      plan.shortcuts = rect(side, pad, DESKTOP_HAND_SIDE_WIDTH, stripHeight);
      free.x = side + DESKTOP_HAND_SIDE_WIDTH;
      free.width = Math.max(1, bar.x - free.x);
      plan.picture = desktopPicture(width, height, space.aspect, free);
    }
    return;
  }

  // Portrait phone, unfolded foldable, and tablet: 44 high, 8 vp above the four bottom buttons.
  const stripY = bar.y - DESKTOP_HAND_LIFT;
  let stripWidth = Math.max(1, width - 2 * side);
  const strip = rect(side, stripY, stripWidth, DESKTOP_HAND_HEIGHT);
  const buttonsBesideBar = plan.left.y >= bar.y;
  if (buttonsBesideBar) {
    // Wide tablet: mouse buttons sit beside the bottom bar; keep clear of the tall scroll wheel.
    if (space.buttons !== false && overlaps(strip, plan.wheel)) {
      stripWidth = Math.max(120, plan.wheel.x - side - 8);
      strip.width = stripWidth;
    }
  } else {
    // Lift mouse buttons above the hand strip so left, right, middle and wheel stay clear.
    const oldLeftY = plan.left.y;
    plan.left.y -= DESKTOP_HAND_LIFT;
    plan.right.y -= DESKTOP_HAND_LIFT;
    if (plan.middle.y === oldLeftY) {
      plan.middle.y = Math.max(space.top, plan.middle.y - DESKTOP_HAND_LIFT);
    } else if (overlaps(plan.right, plan.middle)) {
      plan.middle.y = Math.max(space.top, plan.right.y - TARGET);
    } else if (overlaps(strip, plan.middle)) {
      plan.middle.y = Math.max(space.top, strip.y - TARGET);
    }
    plan.wheel.y = Math.min(plan.wheel.y, strip.y - WHEEL_HEIGHT - DESKTOP_HAND_GAP);
    if (plan.wheel.y < space.top) plan.wheel.y = Math.max(0, space.top);
  }
  plan.shortcuts = strip;

  const phone = isPhone(width, height);
  if (!phone) {
    const ceiling = space.buttons !== false && !buttonsBesideBar
      ? Math.min(strip.y, plan.left.y, plan.middle.y)
      : strip.y;
    free.height = Math.max(1, Math.min(free.height, ceiling - free.y));
    plan.picture = desktopPicture(width, height, space.aspect, free);
  } else {
    free.height = Math.max(1, strip.y - free.y);
    plan.picture = desktopPicture(width, height, space.aspect, free);
  }
}

export const DESKTOP_HAND_PAD: number = 8;
export const DESKTOP_HAND_ITEM_GAP: number = 6;
export const DESKTOP_HAND_CAP_PAD_H: number = 13;
export const DESKTOP_HAND_CAP_BORDER: number = 0.75;
export const DESKTOP_HAND_MIN_CAP: number = 60;

export function shortcutCapWidth(contentWidth: number, room: number): number {
  const maxCap = Math.max(DESKTOP_HAND_MIN_CAP, room - DESKTOP_HAND_MIN_CAP);
  const natural = Math.ceil(contentWidth + DESKTOP_HAND_CAP_PAD_H * 2 + DESKTOP_HAND_CAP_BORDER * 2 + 1);
  return Math.min(maxCap, Math.max(DESKTOP_HAND_MIN_CAP, natural));
}

// Keep natural widths when everything fits. When overflowing, add the smallest extra (0..32)
// that leaves the rightmost visible key peeking 30%..70% past the edge.
export function fitShortcutWidths(natural: number[], room: number): number[] {
  if (natural.length === 0) return [];
  const gap = DESKTOP_HAND_ITEM_GAP;
  const pad = DESKTOP_HAND_PAD;
  const maxCap = Math.max(DESKTOP_HAND_MIN_CAP, room - DESKTOP_HAND_MIN_CAP);
  const clamped = natural.map((width: number): number =>
    Math.min(maxCap, Math.max(DESKTOP_HAND_MIN_CAP, Math.ceil(width))));
  let total = 0;
  for (let i = 0; i < clamped.length; i++) total += clamped[i];
  if (total + gap * (clamped.length - 1) + 2 * pad <= room) return clamped;
  for (let extra = 0; extra <= 32; extra++) {
    let x = pad;
    for (let i = 0; i < clamped.length; i++) {
      const width = Math.min(maxCap, clamped[i] + extra);
      const ratio = (room - x) / width;
      if (ratio >= 0.3 && ratio <= 0.7) {
        return clamped.map((base: number): number => Math.min(maxCap, base + extra));
      }
      x += width + gap;
      if (x >= room) break;
    }
  }
  return clamped;
}

export interface CompactMacFace {
  stacked: boolean;
  iconSize: number;
  textScale: number;
}

export interface FittedWindowsFace {
  lines: string[];
  textScale: number;
}

// Keep a Mac keycap on one line when it fits; otherwise stack modifier icons above the main key,
// shrinking icons down to minIconSize (11) and the main key down to minTextScale (0.75) as needed.
export function fitCompactMacFace(
  modCount: number,
  mainText: string,
  iconSize: number,
  gap: number,
  room: number,
  measure: (text: string, scale: number) => number,
  minIconSize: number = 11,
  minTextScale: number = 0.75,
): CompactMacFace {
  if (room <= 0) return { stacked: false, iconSize, textScale: 1 };
  const floorIcon = Math.min(iconSize, minIconSize);
  const mainFull = mainText.length > 0 ? measure(mainText, 1) : 0;
  const parts = modCount + (mainText.length > 0 ? 1 : 0);
  const singleWidth = modCount * iconSize + Math.max(0, parts - 1) * gap + mainFull;
  if (singleWidth <= room) return { stacked: false, iconSize, textScale: 1 };

  const bestTextScale = (avail: number): number => {
    if (mainText.length === 0 || measure(mainText, 1) <= avail) return 1;
    if (measure(mainText, minTextScale) > avail) return minTextScale;
    let lo = minTextScale;
    let hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      if (measure(mainText, mid) <= avail) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  if (modCount <= 0) {
    return { stacked: false, iconSize, textScale: bestTextScale(room) };
  }

  const iconsFull = modCount * iconSize + (modCount - 1) * gap;
  let stackedIcon = iconSize;
  if (iconsFull > room) {
    const raw = (room - (modCount - 1) * gap) / modCount;
    stackedIcon = Math.max(floorIcon, Math.min(iconSize, Math.floor(raw * 10) / 10));
  }
  return { stacked: true, iconSize: stackedIcon, textScale: bestTextScale(room) };
}

export function splitWindowsShortcutTokens(symbol: string): string[] {
  if (!symbol) return [];
  const tokens: string[] = [];
  let start = 0;
  for (let i = 0; i < symbol.length; i++) {
    if (symbol[i] === '+' && i > start) {
      tokens.push(symbol.slice(start, i));
      start = i + 1;
    }
  }
  if (start < symbol.length) tokens.push(symbol.slice(start));
  return tokens;
}

// Break a Windows combo only after '+' (keeping '+' with the preceding key) to minimize the wider
// of the two lines, then shrink text until both lines fit without breaking any key name.
export function fitWindowsShortcutFace(
  symbol: string,
  room: number,
  measure: (text: string, scale: number) => number,
  minTextScale: number = 0.5,
): FittedWindowsFace {
  if (!symbol) return { lines: [], textScale: 1 };
  if (room <= 0) return { lines: [symbol], textScale: 1 };
  if (measure(symbol, 1) <= room) return { lines: [symbol], textScale: 1 };

  const tokens = splitWindowsShortcutTokens(symbol);
  let lines: string[] = [symbol];
  if (tokens.length > 1) {
    let bestWidth = Number.POSITIVE_INFINITY;
    for (let splitAt = 1; splitAt < tokens.length; splitAt++) {
      const line1 = tokens.slice(0, splitAt).join('+') + '+';
      const line2 = tokens.slice(splitAt).join('+');
      const widest = Math.max(measure(line1, 1), measure(line2, 1));
      if (widest < bestWidth) {
        bestWidth = widest;
        lines = [line1, line2];
      }
    }
  }

  const fits = (scale: number): boolean => {
    for (let i = 0; i < lines.length; i++) {
      if (measure(lines[i], scale) > room) return false;
    }
    return true;
  };

  if (fits(1)) return { lines, textScale: 1 };
  if (!fits(minTextScale)) return { lines, textScale: minTextScale };
  let lo = minTextScale;
  let hi = 1;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return { lines, textScale: lo };
}

// Keep <= 4 CJK chars on one line when they fit; split 5 chars as 2+3 and 6..8 chars as 4+rest.
export function verticalShortcutCaption(name: string, fitsFour: boolean = true): string {
  if (!/^[㐀-鿿]+$/.test(name)) return name;
  if (name.length <= 4 || !fitsFour) return name;
  if (name.length === 5) return name.slice(0, 2) + '\n' + name.slice(2);
  if (name.length <= 8) return name.slice(0, 4) + '\n' + name.slice(4);
  return name;
}

// The top inset depends on whether the latency label is visible above the picture.
export function desktopNoticeBounds(plan: DesktopLayout, panelOpen: boolean): DesktopRect {
  const free = plan.free;
  const right = panelOpen && plan.aside ? plan.panel.x : free.x + free.width;
  const room = Math.max(0, right - free.x);
  const width = clamp(room - 24, 0, 480);
  return rect(free.x + (room - width) / 2, free.y, width, free.height);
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

// Text grows with the system's only as far as its longest part, `ems` wide, still fits on a line.
export function desktopTextScale(room: number, size: number, ems: number): number {
  return clamp(room / (size * ems), 1, 1.3);
}

// How far the keys above the keyboard are apart. The edge of the row cuts through one of them, which
// tells that there are more.
export function desktopKeyStep(room: number): number {
  if (room >= KEYS * KEY_STEP + 3 * KEY_GROUP_GAP) return KEY_STEP;
  for (let whole = KEYS - 1; whole > 0; whole--) {
    const keys = room - KEY_GROUP_GAP * Math.min(3, Math.floor(whole / 4));
    if (keys / (whole + 0.3) >= KEY_STEP) return Math.max(KEY_STEP, keys / (whole + 0.7));
  }
  return KEY_STEP;
}

// How far the picture moves up to keep the pointer above the keyboard and its row of keys.
export function desktopLift(pointerY: number, picture: DesktopRect, visible: number): number {
  const end = visible - DESKTOP_KEY_ROW;
  const covered = picture.y + picture.height - end;
  if (covered <= 0) return 0;
  return clamp(pointerY + POINTER_ROOM - end, 0, covered + POINTER_ROOM / 2);
}
