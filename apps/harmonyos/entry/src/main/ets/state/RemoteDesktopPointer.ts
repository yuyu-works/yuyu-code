export type DesktopCursorShape =
  | 'arrow'
  | 'ibeam'
  | 'pointingHand'
  | 'crosshair'
  | 'resizeHorizontal'
  | 'resizeVertical';

export interface DesktopPointerPoint {
  x: number;
  y: number;
}

export interface DesktopPointerBar {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  rotateX?: number;
  rotateY?: number;
  angle?: number;
}

export interface DesktopPointerSpec {
  shape: DesktopCursorShape;
  hotspot: DesktopPointerPoint;
  solid: boolean;
  lines: DesktopPointerPoint[][];
  bars: DesktopPointerBar[];
}

// A 56 vp canvas centered on the hotspot leaves room for every shape and the drag ring without clipping.
export const DESKTOP_POINTER_CANVAS = 56;
export const DESKTOP_POINTER_HOTSPOT = 28;

function pt(x: number, y: number): DesktopPointerPoint {
  return { x, y };
}

export function desktopCursorShape(value: unknown): DesktopCursorShape {
  if (typeof value !== 'string') return 'arrow';
  switch (value) {
    case 'arrow':
    case 'ibeam':
    case 'pointingHand':
    case 'crosshair':
    case 'resizeHorizontal':
    case 'resizeVertical':
      return value;
    default:
      return 'arrow';
  }
}

// Shapes and hotspots match iOS RemoteDesktopPointer.swift in its 32-point square.
const ARROW_SPEC: DesktopPointerSpec = {
  shape: 'arrow',
  hotspot: pt(6, 5),
  solid: true,
  lines: [[
    pt(6, 5), pt(6, 24), pt(11.2, 19.4), pt(14.5, 26),
    pt(17.4, 24.6), pt(14.2, 18.2), pt(20.4, 18.2), pt(6, 5),
  ]],
  bars: [],
};

const POINTING_HAND_SPEC: DesktopPointerSpec = {
  shape: 'pointingHand',
  hotspot: pt(13, 4),
  solid: true,
  lines: [],
  bars: [
    { x: 10.8, y: 4, width: 4.4, height: 16, radius: 2.2 },
    { x: 14.8, y: 11, width: 4.4, height: 9, radius: 2.2 },
    { x: 18.8, y: 12, width: 4.2, height: 9, radius: 2.1 },
    { x: 22.6, y: 13.6, width: 3.8, height: 9, radius: 1.9 },
    { x: 10.8, y: 15.6, width: 15.6, height: 11.8, radius: 4.6 },
    { x: -2.2, y: -5.4, width: 4.4, height: 11, radius: 2.2, rotateX: 9.6, rotateY: 19.4, angle: -Math.PI / 4.4 },
  ],
};

const IBEAM_SPEC: DesktopPointerSpec = {
  shape: 'ibeam',
  hotspot: pt(16, 16),
  solid: false,
  lines: [
    [pt(12, 6), pt(14.6, 6), pt(16, 7.4), pt(17.4, 6), pt(20, 6)],
    [pt(16, 7.4), pt(16, 24.6)],
    [pt(12, 26), pt(14.6, 26), pt(16, 24.6), pt(17.4, 26), pt(20, 26)],
  ],
  bars: [],
};

const CROSSHAIR_SPEC: DesktopPointerSpec = {
  shape: 'crosshair',
  hotspot: pt(16, 16),
  solid: false,
  lines: [
    [pt(16, 6), pt(16, 26)],
    [pt(6, 16), pt(26, 16)],
  ],
  bars: [],
};

const RESIZE_HORIZONTAL_SPEC: DesktopPointerSpec = {
  shape: 'resizeHorizontal',
  hotspot: pt(16, 16),
  solid: false,
  lines: [
    [pt(6, 16), pt(26, 16)],
    [pt(10, 12), pt(6, 16), pt(10, 20)],
    [pt(22, 12), pt(26, 16), pt(22, 20)],
  ],
  bars: [],
};

const RESIZE_VERTICAL_SPEC: DesktopPointerSpec = {
  shape: 'resizeVertical',
  hotspot: pt(16, 16),
  solid: false,
  lines: [
    [pt(16, 6), pt(16, 26)],
    [pt(12, 10), pt(16, 6), pt(20, 10)],
    [pt(12, 22), pt(16, 26), pt(20, 22)],
  ],
  bars: [],
};

export function desktopPointerSpec(shape: unknown): DesktopPointerSpec {
  switch (desktopCursorShape(shape)) {
    case 'pointingHand':
      return POINTING_HAND_SPEC;
    case 'ibeam':
      return IBEAM_SPEC;
    case 'crosshair':
      return CROSSHAIR_SPEC;
    case 'resizeHorizontal':
      return RESIZE_HORIZONTAL_SPEC;
    case 'resizeVertical':
      return RESIZE_VERTICAL_SPEC;
    default:
      return ARROW_SPEC;
  }
}

export const DESKTOP_CURSOR_IMAGE_MAX_SIDE = 96;

export interface DesktopCursorImageMetrics {
  width: number;
  height: number;
  hotX: number;
  hotY: number;
}

export interface DesktopCursorImagePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Fits a remote pointer picture into 96 vp on its longest side and aligns its hotspot with (pointerX, pointerY).
export function desktopCursorImagePlacement(
  pointerX: number,
  pointerY: number,
  metrics: DesktopCursorImageMetrics,
): DesktopCursorImagePlacement {
  const longest = Math.max(metrics.width, metrics.height);
  const fit = longest > DESKTOP_CURSOR_IMAGE_MAX_SIDE ? DESKTOP_CURSOR_IMAGE_MAX_SIDE / longest : 1;
  const width = metrics.width * fit;
  const height = metrics.height * fit;
  const hotX = metrics.hotX * fit;
  const hotY = metrics.hotY * fit;
  return { x: pointerX - hotX, y: pointerY - hotY, width, height };
}
