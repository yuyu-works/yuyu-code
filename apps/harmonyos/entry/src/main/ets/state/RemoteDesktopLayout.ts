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
  shortcutToolbar?: boolean;
  shortcuts?: boolean;
  buttons?: boolean;
  shortcutCount?: number;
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
  const fixedToolbar = space.shortcutToolbar || space.shortcuts;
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
    // Reserve the same toolbar before and after the first frame, even with latency hidden.
    const room = height - space.bottom;
    const slot = Math.max(8, space.side / 2) + 44;
    const reserveLabel = fixedToolbar ? room >= slot + 4 * 44 : space.showsLatency;
    const barWidth = clamp(desktopPicture(width, height, fixedToolbar ? 0 : space.aspect).x - space.side,
      BAR_NARROW, BAR_WIDTH);
    bar = rect(width - barWidth - space.side, 0, barWidth + space.side, height);
    // The status bar is hidden, and the camera is at one of the sides.
    free = rect(space.side, 0, bar.x - space.side, height - space.bottom);
    picture = desktopPicture(width, height, space.aspect, free);
    const top = reserveLabel ? slot : 0;
    latency = rect(bar.x, 0, barWidth, top);
    let bottom = reserveLabel ? space.bottom / 2 : space.bottom;
    // If half the inset would cover part of the last 44 vp, divide only the safe height.
    if (fixedToolbar && reserveLabel && (height - top - bottom) / 4 - bottom < 44) bottom = space.bottom;
    const cell = (height - top - bottom) / 4;
    // Turning the phone puts what was at the right end at the top.
    for (let i = 3; i >= 0; i--) {
      const extra = i === 3 && reserveLabel ? bottom : 0;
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
  if (space.shortcuts) reserveShortcuts(layout, space);
  if (fixedToolbar && !sideways && space.showsLatency) {
    // The label starts 8 vp inside this slot and can grow to its full width on a poor connection.
    const hit = rect(latency.x + 8, latency.y, latency.width, latency.height);
    if (overlaps(hit, layout.picture) || overlaps(hit, bar) ||
      (layout.shortcuts && overlaps(hit, layout.shortcuts)) ||
      (space.buttons !== false && [left, right, middle, wheel].some((spot: DesktopRect): boolean => overlaps(hit, spot)))) {
      latency.height = 0;
    }
  }
  return layout;
}

function reserveShortcuts(plan: DesktopLayout, space: DesktopSpace): void {
  const width = space.width;
  const height = space.height;
  const side = space.side;
  const bar = plan.bar;
  const free = plan.free;
  if (plan.sideways) {
    // Measure the original gutter, before reserving space for either column.
    if (desktopPicture(width, height, space.aspect).x - side < 66) return;
    const room = height - space.bottom;
    if (!plan.latency.height || (space.buttons !== false && room < WHEEL_HEIGHT + 3 * DESKTOP_DISC)) return;
    const count = (space.shortcutCount ?? 5) + 1;
    const stripHeight = Math.min(room - 12, count * 54 - 6);
    if (stripHeight < 48 || bar.x - side < 200) return;
    free.x = side + 66;
    free.width = bar.x - free.x;
    if (space.buttons !== false) {
      // Keep the full height of the picture. The two thumbs can reach the
      // keys and the mouse independently, including on a short phone.
      const size = clamp((room - WHEEL_HEIGHT - 12) / 3, DESKTOP_DISC, TARGET);
      const gap = Math.min(8, Math.max(0, (room - WHEEL_HEIGHT - 3 * size) / 3));
      const x = bar.x - TARGET / 2;
      const y = (room - WHEEL_HEIGHT - 3 * (size + gap)) / 2;
      plan.wheel = rect(x - WHEEL_WIDTH / 2, y, WHEEL_WIDTH, WHEEL_HEIGHT);
      const first = y + WHEEL_HEIGHT + gap + size / 2;
      plan.middle = around(x, first, size, size);
      plan.left = around(x, first + size + gap, size, size);
      plan.right = around(x, first + 2 * (size + gap), size, size);
      free.width -= TARGET + 4;
    }
    free.fit = true;
    plan.picture = desktopPicture(width, height, space.aspect, free);
    plan.shortcuts = rect(plan.picture.x - 62, Math.floor((room - stripHeight) / 2), 58, stripHeight);
    return;
  }
  if (plan.aside) {
    // Narrow tablets still leave a scrollable strip and four full toolbar targets.
    if (bar.x - side < 160) {
      bar.x = side + 160;
      bar.width = Math.min(BAR_MAX, width - side - bar.x);
      for (let i = 0; i < 4; i++) plan.cells[i] = rect(bar.x + bar.width * i / 4, bar.y, bar.width / 4, bar.height);
    }
    plan.shortcuts = rect(side + 8, bar.y + 10, bar.x - side - 16, 44);
    plan.latency.y = space.top;
  } else {
    const strip = rect(side + 8, bar.y - 54, width - 2 * side - 16, 44);
    plan.shortcuts = strip;
    plan.left.y -= 52;
    plan.right.y -= 52;
    if (overlaps(plan.right, plan.middle)) plan.middle.y = plan.right.y - TARGET;
    plan.wheel.y = Math.min(plan.wheel.y, strip.y - WHEEL_HEIGHT - 4);
    free.height = strip.y - free.y;
  }
  if (space.buttons !== false) {
    const bottom = Math.min(plan.left.y, plan.middle.y, plan.wheel.y);
    free.height = Math.min(free.height, Math.max(1, bottom - free.y - 4));
  }
  free.fit = true;
  plan.picture = desktopPicture(width, height, space.aspect, free);
}

// Widen complete buttons just enough to show half of the next one. A long
// custom name can scroll by itself. It must not squeeze another key.
export function shortcutWidths(labels: string[], room: number, textScale: number): number[] {
  const scale = clamp(textScale, 1, 1.5);
  const widths = labels.map(label => {
    let ems = 0;
    for (const ch of label) ems += /[a-z0-9 ]/.test(ch) ? 0.66 : 1;
    return Math.max(52, Math.ceil(24 + ems * 14.5 * scale));
  });
  widths.push(48);
  if (widths.reduce((sum, value) => sum + value + 6, -6) <= room) return widths;
  if (widths.length > 1) {
    widths[1] = Math.min(widths[1], Math.max(52, (room - 52 - 6) * 2));
    widths[0] = Math.min(widths[0], Math.max(52, room - 6 - widths[1] / 2));
  }
  let used = 0;
  let last = -1;
  let extra = 0;
  for (let i = 0; i < widths.length; i++) {
    const remaining = room - used - widths[i] / 2;
    if (remaining < 0) break;
    last = i;
    extra = remaining;
    used += widths[i] + 6;
  }
  if (last > 0) {
    for (let i = 0; i < last; i++) widths[i] += extra / last;
  }
  return widths;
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
