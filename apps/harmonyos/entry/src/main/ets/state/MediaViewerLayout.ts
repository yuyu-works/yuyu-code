// Shares of the viewer's height, in percent.
export const MEDIA_CONTROLS_TOP = 84;
const VIDEO_TOP = 12.5;
const VIDEO_BOTTOM = 87.5;

export interface MediaVideoBox {
  top: number;
  height: number;
}

// The player draws its own bar at the bottom of its box, so with a pager on the screen the box ends above it.
export function mediaVideoBox(pager: boolean): MediaVideoBox {
  const bottom = pager ? MEDIA_CONTROLS_TOP - 1 : VIDEO_BOTTOM;
  return { top: VIDEO_TOP, height: bottom - VIDEO_TOP };
}
