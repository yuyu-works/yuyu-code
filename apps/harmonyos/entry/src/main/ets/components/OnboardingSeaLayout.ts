// Framing and sky-tile geometry for the onboarding sea scenes (3:2 illustrations).

export type SeaScene = 'arrive' | 'light' | 'calm' | 'harbor';

export interface SeaImageFrame {
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface ChooseTileMetrics {
  size: number;
  iconSize: number;
  radius: number;
  sidePad: number;
  topPad: number;
  rightOffset: number;
}

export interface HarborTileMetrics {
  size: number;
  iconSize: number;
  radius: number;
  rightPad: number;
  topPad: number;
}

export const SEA_ASPECT: number = 1.5;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

export function seaSceneForStep(step: string): SeaScene {
  switch (step) {
    case 'welcome':
      return 'arrive';
    case 'choose':
      return 'light';
    case 'computers':
      return 'harbor';
    default:
      return 'calm';
  }
}

export function computeSeaFrame(scene: SeaScene, stageW: number, stageH: number): SeaImageFrame {
  const w = stageW > 0 ? stageW : 372;
  const h = stageH > 0 ? stageH : 340;
  const minCoverW = Math.max(w, h * SEA_ASPECT);

  if (scene === 'arrive') {
    // Leave enough sea to the right of the boat to center it even in a wide, short card.
    const width = Math.max(minCoverW, w * 0.5 / (1 - 0.663));
    const height = width / SEA_ASPECT;
    // Orange-sail paper boat sits at x = 0.663, sail tip y = 0.512, waterline y = 0.61.
    const x = clamp(w * 0.5 - width * 0.663, w - width, 0);
    const y = clamp(h * 0.56 - height * 0.56, h - height, 0);
    return { width, height, x, y };
  }

  if (scene === 'light') {
    // Lighthouse at x = 0.159, white sailboat at x = 0.38, y = 0.55..0.59.
    // Width ~1.72x places the lighthouse near the left third and the white boat around 59%.
    const width = Math.max(Math.min(w * 1.72, h * 6), minCoverW);
    const height = width / SEA_ASPECT;
    const x = clamp(w * 0.59 - width * 0.38, w - width, 0);
    const y = clamp(h * 0.635 - height * 0.57, h - height, 0);
    return { width, height, x, y };
  }

  if (scene === 'harbor') {
    // Five-boat harbor fleet spans x = 0.155..0.46 with the orange sail at x = 0.305, y = 0.53..0.573.
    const width = Math.max(Math.min(w * 1.67, h * 5), minCoverW);
    const height = width / SEA_ASPECT;
    const x = clamp(w * 0.49 - width * 0.305, w - width, 0);
    const targetY = h < 200 ? h * 0.62 : h * 0.51;
    const y = clamp(targetY - height * 0.55, h - height, 0);
    return { width, height, x, y };
  }

  // calm: left-aligned cover so the distant lighthouse sits clear of centered cards.
  const width = minCoverW;
  const height = width / SEA_ASPECT;
  const x = 0;
  const y = clamp(h * 0.55 - height * 0.55, h - height, 0);
  return { width, height, x, y };
}

export function arriveBoatCenterX(stageW: number, stageH: number): number {
  const frame = computeSeaFrame('arrive', stageW, stageH);
  return frame.x + frame.width * 0.663;
}

export function chooseTileMetrics(stageH: number): ChooseTileMetrics {
  const h = stageH > 0 ? stageH : 165;
  const size = Math.round(clamp(h * 0.24, 34, 48));
  return {
    size,
    iconSize: Math.round(size * 0.5),
    radius: Math.round(size * 0.28),
    sidePad: Math.round(clamp(h * 0.13, 18, 28)),
    topPad: Math.round(clamp(h * 0.12, 10, 26)),
    rightOffset: Math.min(4, Math.round(h * 0.02)),
  };
}

export function harborTileMetrics(stageH: number): HarborTileMetrics {
  const h = stageH > 0 ? stageH : 150;
  const size = Math.round(clamp(h * 0.22, 36, 72));
  return {
    size,
    iconSize: Math.round(size * 0.5),
    radius: Math.round(size * 0.28),
    rightPad: Math.round(clamp(h * 0.11, 18, 34)),
    topPad: Math.round(clamp(h * 0.18, 10, 62)),
  };
}

export const WELCOME_SIDE_BY_SIDE_MIN_WIDTH: number = 520;
export const WELCOME_SIDE_BY_SIDE_MAX_HEIGHT: number = 680;

export function seaBackdropColor(dark: boolean): string {
  return dark ? '#0E233A' : '#EAF3FA';
}

export function isWelcomeSideBySide(widthVp: number, heightVp: number): boolean {
  return widthVp >= WELCOME_SIDE_BY_SIDE_MIN_WIDTH &&
    widthVp > heightVp &&
    heightVp > 0 &&
    heightVp < WELCOME_SIDE_BY_SIDE_MAX_HEIGHT;
}

export function welcomeSidePictureHeight(bodyHeightVp: number, viewportHeightVp: number): number {
  const available = bodyHeightVp > 0 ? bodyHeightVp : Math.max(120, viewportHeightVp - 72);
  return Math.max(120, Math.min(340, Math.floor(available)));
}
