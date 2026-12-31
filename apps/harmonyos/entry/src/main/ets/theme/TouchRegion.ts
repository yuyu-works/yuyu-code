// Two-rectangle touch target union for variable-height controls:
// keeps the entire grown control tappable at large text sizes while
// extending normal-text controls vertically to at least `floor` vp.

export const TOUCH_TARGET_FLOOR_VP: number = 48;

export function minTouchRegion(
  minHeight: number,
  floor: number = TOUCH_TARGET_FLOOR_VP,
): Array<Rectangle> {
  const pad = Math.max(0, (floor - minHeight) / 2);
  return [
    { x: 0, y: 0, width: '100%', height: '100%' },
    { x: 0, y: pad > 0 ? -pad : 0, width: '100%', height: floor },
  ];
}
