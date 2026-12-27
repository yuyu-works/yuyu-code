import type { ShareAccess } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { Head } from './SharePage';

export function accessIcon(level: ShareAccess): string {
  return level === 'private' ? 'lock' : level === 'code' ? 'key' : 'globe';
}

export function atLevel(x: number, width: number): ShareAccess {
  return x < width / 3 ? 'private' : x < width * 2 / 3 ? 'code' : 'public';
}

export function showPicture(width: number, screen: number, height: number, step: number, scale: number): boolean {
  return width <= 800 && screen <= height && height >= 560 && step < 5 && scale <= 1.25;
}

export interface Caption {
  left: number;
  top: number;
  titleWidth: number;
  subWidth: number;
  line: number;
  subLine: number;
  gap: number;
  size: number;
  small: number;
}

// Bound the whole block in the clear sky. The public fin sits left of the head;
// in the evening picture the sun rises into the third line on small screens.
export function caption(width: number, scale: number, zh: boolean, head: Head | undefined, rows: number): Caption {
  const narrow = width < 400;
  const left = narrow ? 20 : 24;
  const top = narrow ? 62 : 66;
  const sky = head === 'public';
  const code = head === 'code';
  const size = zh ? (narrow ? (sky ? 21 : 23) : 27) : (sky ? 23 : 26);
  let line = (zh ? (narrow ? 30 : 35) : 33) * scale;
  let subLine = (narrow ? 19 : 20) * scale;
  let gap = narrow ? 4 : 6;
  if (sky) {
    const room = width * 0.294 - top;
    line = Math.min(line, room * 0.60);
    gap = Math.max(1, Math.min(gap, room - line - subLine));
    subLine = Math.min(subLine, room - line - gap);
  } else if (code && rows > 0) {
    const room = width * 0.433 - top - gap;
    const factor = Math.min(1, room / (line * 2 + rows * subLine));
    line *= factor;
    subLine *= factor;
  }
  return {
    left, top, line, subLine, gap,
    titleWidth: width * (sky ? 0.61 : code ? 0.49 : 0.55) - left,
    subWidth: width * (sky ? 0.56 : code ? 0.38 : 0.53) - left,
    size: Math.min(size * scale, line * 0.8),
    small: Math.min((narrow ? 13.5 : 14.5) * scale, subLine * 0.8)
  };
}
