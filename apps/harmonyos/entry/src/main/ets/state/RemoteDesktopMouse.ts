import type {
  RemoteDesktopInputEvent, RemoteDesktopModifier, TrackpadPoint, TrackpadViewport,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopRect } from './RemoteDesktopLayout';

const EDGE = 24;
const STEP = 12;

function slide(value: number, start: number, end: number): number {
  if (value < start || value > end) return 0;
  const near = value - start;
  const far = end - value;
  return (near < far ? 1 : -1) * STEP * Math.max(0, 1 - Math.min(near, far) / EDGE);
}

// A stationary physical cursor stays fixed in window space. Pan the desktop
// underneath it, allowing the last row to reach the top of the keyboard.
export function desktopMousePan(
  view: TrackpadViewport, point: TrackpadPoint, picture: DesktopRect, free: DesktopRect, lift: number,
  bottom: number, edge: number,
): TrackpadViewport {
  if (view.zoom <= 1) return view;
  const right = free.x + free.width;
  const dx = slide(point.x, free.x, right);
  let dy = slide(point.y, free.y, edge);
  if (dy < 0 && edge > bottom) {
    // Beside the toolbar, slow to a stop at the safe inset without pulling a higher last row back down.
    const last = picture.y + picture.height * view.desktopToViewportNormalized(0, 1).y - lift;
    dy = Math.max(dy, Math.min(0, edge - last));
  }
  if (!dx && !dy) return view;
  const frame = view.withFrame({
    left: (free.x - picture.x) / picture.width, right: (right - picture.x) / picture.width,
    top: dy ? (free.y + lift - picture.y) / picture.height : view.frame.top,
    bottom: dy ? (bottom + lift - picture.y) / picture.height : view.frame.bottom,
  });
  return frame.applyDirectPan(dx / picture.width, dy / picture.height);
}

const CODES = new Map<RemoteDesktopModifier, string>([
  ['ctrl', 'Control'], ['meta', 'Meta'], ['shift', 'Shift'], ['alt', 'Alt'],
]);

// MouseEvent exposes Ctrl/Alt/Shift. Command and left/right information
// come from the hardware keyboard that already sent its own downs.
export function desktopMouseModifiers(
  pressed: string[], flags: RemoteDesktopModifier[], mac: boolean,
): RemoteDesktopModifier[] {
  const all = flags.slice();
  CODES.forEach((code, key) => {
    if (!all.includes(key) && pressed.some(value => value.startsWith(code))) all.push(key);
  });
  if (all.includes('ctrl') && all.includes('meta')) return all;
  return all.map((key): RemoteDesktopModifier =>
    key === 'ctrl' || key === 'meta' ? (mac ? 'meta' : 'ctrl') : key);
}

// Wheel messages have no modifier field. Borrow only keys missing from
// the remote keyboard ledger and release just those keys in reverse order.
export function desktopMouseWheel(
  wheel: RemoteDesktopInputEvent, needed: RemoteDesktopModifier[], held: RemoteDesktopModifier[],
  send: (event: RemoteDesktopInputEvent) => void,
): void {
  const extra = needed.filter(key => !held.includes(key));
  for (const key of extra) {
    held.push(key);
    send({ kind: 'key', action: 'down', code: CODES.get(key) + 'Left', modifiers: held.slice() });
  }
  send(wheel);
  for (const key of extra.reverse()) {
    held.pop();
    send({ kind: 'key', action: 'up', code: CODES.get(key) + 'Left', modifiers: held.slice() });
  }
}
