// Pure choreography, physics curves, and procedural Canvas geometry for LaunchSplash.
// Kept strictly typed (no `any` or untyped object literals) so it compiles cleanly
// under ArkTS strict mode and can also be verified directly in Node.

export const SPLASH_DURATION_MS: number = 2120;
export const SPLASH_REDUCE_MOTION_MS: number = 680;

// Exact onboarding snow-stage fox target in WelcomeView (196 vp square centered at y = 228 vp).
export const SNOW_FOX_SIZE: number = 196;
export const SNOW_HEAD_CENTER_Y: number = 228;

// Measured HarmonyOS start window handoff geometry from emulator (1280x2832):
// start_window_icon renders dead-centered (y = 50%, dy = 0) at ~79% of phone width.
const START_WINDOW_WIDTH_RATIO: number = 0.79;
const START_WINDOW_MAX_WIDTH: number = 320;

export interface SplashPalette {
  ground: string;
  brandStops: string[];
  cradleStops: string[];
  coolSkyStops: string[];
  ribbonPrimaryStops: string[];
  ribbonPrimaryRim: string;
  ribbonPrimaryRimFade: string;
  ribbonSecondaryStops: string[];
  ribbonSecondaryRim: string;
  ribbonSecondaryRimFade: string;
  ribbonWhisperStops: string[];
  ribbonFrontStops: string[];
  ribbonFrontRim: string;
  ribbonFrontRimFade: string;
  ensoHeadColor: string;
  ensoMidColor: string;
  ensoTailColor: string;
  ensoHeadCore: string;
  ensoHeadGlow: string;
  moteBrandCore: string;
  moteBrandHalo: string;
  moteBrandZero: string;
  moteCoolCore: string;
  moteCoolHalo: string;
  moteCoolZero: string;
  starFillBrand: string;
  starFillCool: string;
  starCenter: string;
  wordInk: string;
  ruleTint: string;
  ruleEdge: string;
  taglineInk: string;
}

export const LIGHT_SPLASH_PALETTE: SplashPalette = {
  ground: '#FFFFFF',
  // 10-stop constant-RGB Gaussian falloff prevents concentric 8-bit banding.
  brandStops: [
    'rgba(86, 161, 254, 0.20)',
    'rgba(86, 161, 254, 0.17)',
    'rgba(86, 161, 254, 0.13)',
    'rgba(86, 161, 254, 0.092)',
    'rgba(86, 161, 254, 0.060)',
    'rgba(86, 161, 254, 0.036)',
    'rgba(86, 161, 254, 0.019)',
    'rgba(86, 161, 254, 0.008)',
    'rgba(86, 161, 254, 0.002)',
    'rgba(86, 161, 254, 0.0)',
  ],
  // Tight blue cradle behind the fish so its pale belly stands off #FFFFFF.
  cradleStops: [
    'rgba(71, 149, 252, 0.22)',
    'rgba(71, 149, 252, 0.16)',
    'rgba(71, 149, 252, 0.095)',
    'rgba(71, 149, 252, 0.042)',
    'rgba(71, 149, 252, 0.012)',
    'rgba(71, 149, 252, 0.0)',
  ],
  coolSkyStops: [
    'rgba(124, 178, 246, 0.13)',
    'rgba(124, 178, 246, 0.112)',
    'rgba(124, 178, 246, 0.090)',
    'rgba(124, 178, 246, 0.068)',
    'rgba(124, 178, 246, 0.048)',
    'rgba(124, 178, 246, 0.030)',
    'rgba(124, 178, 246, 0.017)',
    'rgba(124, 178, 246, 0.008)',
    'rgba(124, 178, 246, 0.002)',
    'rgba(124, 178, 246, 0.0)',
  ],
  ribbonPrimaryStops: [
    'rgba(59, 120, 254, 0.0)',
    'rgba(59, 120, 254, 0.38)',
    'rgba(76, 161, 254, 0.44)',
    'rgba(133, 203, 254, 0.30)',
    'rgba(178, 224, 255, 0.0)',
  ],
  ribbonPrimaryRim: 'rgba(219, 242, 255, 0.85)',
  ribbonPrimaryRimFade: 'rgba(219, 242, 255, 0.0)',
  ribbonSecondaryStops: [
    'rgba(81, 141, 255, 0.0)',
    'rgba(88, 151, 255, 0.24)',
    'rgba(137, 194, 254, 0.28)',
    'rgba(193, 227, 255, 0.0)',
  ],
  ribbonSecondaryRim: 'rgba(229, 245, 255, 0.62)',
  ribbonSecondaryRimFade: 'rgba(229, 245, 255, 0.0)',
  ribbonWhisperStops: [
    'rgba(106, 168, 246, 0.0)',
    'rgba(120, 180, 248, 0.22)',
    'rgba(174, 208, 252, 0.19)',
    'rgba(210, 230, 255, 0.0)',
  ],
  ribbonFrontStops: [
    'rgba(69, 147, 255, 0.0)',
    'rgba(78, 162, 255, 0.24)',
    'rgba(140, 205, 254, 0.30)',
    'rgba(182, 225, 255, 0.0)',
  ],
  ribbonFrontRim: 'rgba(196, 232, 255, 0.72)',
  ribbonFrontRimFade: 'rgba(196, 232, 255, 0.0)',
  ensoHeadColor: 'rgba(46, 119, 239, 0.62)',
  ensoMidColor: 'rgba(58, 141, 250, 0.44)',
  ensoTailColor: 'rgba(58, 141, 250, 0.0)',
  ensoHeadCore: 'rgba(229, 245, 255, 0.98)',
  ensoHeadGlow: 'rgba(62, 134, 254, 0.68)',
  moteBrandCore: 'rgba(49, 130, 254, 0.95)',
  moteBrandHalo: 'rgba(79, 165, 254, 0.42)',
  moteBrandZero: 'rgba(79, 165, 254, 0.0)',
  moteCoolCore: 'rgba(92, 154, 242, 0.92)',
  moteCoolHalo: 'rgba(136, 188, 250, 0.38)',
  moteCoolZero: 'rgba(136, 188, 250, 0.0)',
  starFillBrand: '#348AF4',
  starFillCool: '#6BA6F2',
  starCenter: '#F0F9FE',
  wordInk: '#1F1F1F',
  ruleTint: '#3374FE',
  ruleEdge: '#003374FE',
  taglineInk: '#5C5C5C',
};

export const DARK_SPLASH_PALETTE: SplashPalette = {
  ground: '#141416',
  // 10-stop constant-RGB Gaussian falloff eliminates concentric rings on deep #141416.
  brandStops: [
    'rgba(31, 110, 241, 0.24)',
    'rgba(31, 110, 241, 0.20)',
    'rgba(31, 110, 241, 0.155)',
    'rgba(31, 110, 241, 0.112)',
    'rgba(31, 110, 241, 0.075)',
    'rgba(31, 110, 241, 0.046)',
    'rgba(31, 110, 241, 0.025)',
    'rgba(31, 110, 241, 0.011)',
    'rgba(31, 110, 241, 0.003)',
    'rgba(31, 110, 241, 0.0)',
  ],
  cradleStops: [
    'rgba(32, 130, 242, 0.22)',
    'rgba(32, 130, 242, 0.15)',
    'rgba(32, 130, 242, 0.088)',
    'rgba(32, 130, 242, 0.040)',
    'rgba(32, 130, 242, 0.012)',
    'rgba(32, 130, 242, 0.0)',
  ],
  coolSkyStops: [
    'rgba(86, 132, 242, 0.13)',
    'rgba(86, 132, 242, 0.095)',
    'rgba(86, 132, 242, 0.062)',
    'rgba(86, 132, 242, 0.036)',
    'rgba(86, 132, 242, 0.017)',
    'rgba(86, 132, 242, 0.005)',
    'rgba(86, 132, 242, 0.0)',
  ],
  ribbonPrimaryStops: [
    'rgba(30, 58, 212, 0.0)',
    'rgba(28, 95, 241, 0.52)',
    'rgba(14, 148, 244, 0.60)',
    'rgba(125, 207, 254, 0.42)',
    'rgba(189, 231, 255, 0.0)',
  ],
  ribbonPrimaryRim: 'rgba(204, 237, 255, 0.86)',
  ribbonPrimaryRimFade: 'rgba(204, 237, 255, 0.0)',
  ribbonSecondaryStops: [
    'rgba(34, 81, 216, 0.0)',
    'rgba(48, 115, 233, 0.34)',
    'rgba(104, 174, 245, 0.34)',
    'rgba(176, 215, 251, 0.0)',
  ],
  ribbonSecondaryRim: 'rgba(205, 234, 254, 0.62)',
  ribbonSecondaryRimFade: 'rgba(205, 234, 254, 0.0)',
  ribbonWhisperStops: [
    'rgba(78, 128, 248, 0.0)',
    'rgba(98, 146, 252, 0.28)',
    'rgba(154, 130, 242, 0.24)',
    'rgba(170, 150, 248, 0.0)',
  ],
  ribbonFrontStops: [
    'rgba(67, 167, 246, 0.0)',
    'rgba(29, 136, 242, 0.32)',
    'rgba(140, 213, 254, 0.40)',
    'rgba(222, 243, 254, 0.0)',
  ],
  ribbonFrontRim: 'rgba(220, 243, 255, 0.78)',
  ribbonFrontRimFade: 'rgba(220, 243, 255, 0.0)',
  ensoHeadColor: 'rgba(118, 194, 251, 0.72)',
  ensoMidColor: 'rgba(87, 167, 244, 0.48)',
  ensoTailColor: 'rgba(87, 167, 244, 0.0)',
  ensoHeadCore: 'rgba(231, 247, 255, 1.0)',
  ensoHeadGlow: 'rgba(35, 133, 242, 0.80)',
  moteBrandCore: 'rgba(173, 224, 254, 0.98)',
  moteBrandHalo: 'rgba(40, 146, 242, 0.48)',
  moteBrandZero: 'rgba(40, 146, 242, 0.0)',
  moteCoolCore: 'rgba(220, 236, 255, 0.96)',
  moteCoolHalo: 'rgba(128, 176, 255, 0.42)',
  moteCoolZero: 'rgba(128, 176, 255, 0.0)',
  starFillBrand: '#8CCFFE',
  starFillCool: '#C2DCFF',
  starCenter: '#FFFFFF',
  wordInk: '#E9E9EA',
  ruleTint: '#4791EF',
  ruleEdge: '#004791EF',
  taglineInk: '#ABABAD',
};

export function resolveSplashPalette(dark: boolean): SplashPalette {
  return dark ? DARK_SPLASH_PALETTE : LIGHT_SPLASH_PALETTE;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface GlyphFrame {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
}

export interface RibbonSpec {
  p0: Point2D;
  p1: Point2D;
  p2: Point2D;
  p3: Point2D;
  maxWidth: number;
  startU: number;
  endU: number;
  opacity: number;
  waveAmp: number;
  waveFreq: number;
  wavePhase: number;
  timeSec: number;
}

export interface MoteFrame {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  brand: boolean;
  starFlare: number;
}

export interface SplashFrameState {
  progress: number;
  timeSec: number;
  foxSize: number;
  perchY: number;
  backdropOpacity: number;
  artOpacity: number;
  auraAlpha: number;
  auraScale: number;
  foxX: number;
  foxY: number;
  foxScaleX: number;
  foxScaleY: number;
  foxAngle: number;
  foxOpacity: number;
  ensoStartAngle: number;
  ensoSweepAngle: number;
  ensoOpacity: number;
  ensoHeadAlpha: number;
  wordBaseY: number;
  glyph0: GlyphFrame;
  glyph1: GlyphFrame;
  glyph2: GlyphFrame;
  glyph3: GlyphFrame;
  glyph4: GlyphFrame;
  ruleWidth: number;
  ruleOpacity: number;
  taglineOpacity: number;
  taglineY: number;
  passthrough: boolean;
  ribbonPrimary: RibbonSpec;
  ribbonSecondary: RibbonSpec;
  ribbonWhisper: RibbonSpec;
  ribbonFront: RibbonSpec;
  backMotes: MoteFrame[];
  frontMotes: MoteFrame[];
}

interface MoteSeed {
  originX: number;
  originY: number;
  driftX: number;
  driftY: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  radius: number;
  delaySec: number;
  durationSec: number;
  brand: boolean;
  foreground: boolean;
}

// Deterministic, balanced particle constellation (10 back pearls + 6 foreground diamond stars).
const MOTE_SEEDS: MoteSeed[] = [
  // Background luminous pearls (10)
  { originX: -0.34, originY: 0.16, driftX: 0.08, driftY: -0.20, swayAmp: 9, swayFreq: 2.3, phase: 0.2, radius: 2.3, delaySec: 0.10, durationSec: 1.66, brand: true, foreground: false },
  { originX: -0.24, originY: -0.08, driftX: 0.05, driftY: -0.17, swayAmp: 7, swayFreq: 2.8, phase: 1.4, radius: 1.8, delaySec: 0.16, durationSec: 1.60, brand: false, foreground: false },
  { originX: -0.16, originY: 0.22, driftX: 0.10, driftY: -0.24, swayAmp: 10, swayFreq: 2.1, phase: 2.2, radius: 2.6, delaySec: 0.14, durationSec: 1.64, brand: true, foreground: false },
  { originX: 0.24, originY: -0.12, driftX: 0.09, driftY: -0.18, swayAmp: 8, swayFreq: 2.6, phase: 0.9, radius: 2.2, delaySec: 0.20, durationSec: 1.58, brand: true, foreground: false },
  { originX: 0.35, originY: 0.10, driftX: 0.06, driftY: -0.22, swayAmp: 10, swayFreq: 2.0, phase: 3.1, radius: 2.5, delaySec: 0.18, durationSec: 1.60, brand: true, foreground: false },
  { originX: -0.38, originY: -0.16, driftX: 0.07, driftY: -0.16, swayAmp: 6, swayFreq: 2.9, phase: 5.1, radius: 1.9, delaySec: 0.22, durationSec: 1.54, brand: false, foreground: false },
  { originX: 0.32, originY: -0.22, driftX: 0.06, driftY: -0.15, swayAmp: 8, swayFreq: 2.4, phase: 1.9, radius: 2.0, delaySec: 0.24, durationSec: 1.52, brand: false, foreground: false },
  { originX: -0.06, originY: -0.22, driftX: 0.04, driftY: -0.14, swayAmp: 6, swayFreq: 3.1, phase: 2.7, radius: 1.7, delaySec: 0.26, durationSec: 1.50, brand: true, foreground: false },
  { originX: -0.28, originY: 0.04, driftX: 0.09, driftY: -0.20, swayAmp: 8, swayFreq: 2.2, phase: 3.6, radius: 2.2, delaySec: 0.18, durationSec: 1.56, brand: true, foreground: false },
  { originX: 0.40, originY: -0.04, driftX: 0.05, driftY: -0.17, swayAmp: 7, swayFreq: 2.5, phase: 4.7, radius: 1.9, delaySec: 0.22, durationSec: 1.54, brand: true, foreground: false },
  // Foreground jewel diamond-star motes (6) — positioned around the perimeter so none cross the fox face.
  { originX: -0.28, originY: 0.15, driftX: 0.08, driftY: -0.19, swayAmp: 10, swayFreq: 2.4, phase: 0.4, radius: 2.4, delaySec: 0.18, durationSec: 1.54, brand: true, foreground: true },
  { originX: 0.25, originY: 0.09, driftX: 0.10, driftY: -0.20, swayAmp: 9, swayFreq: 2.6, phase: 1.5, radius: 2.2, delaySec: 0.22, durationSec: 1.50, brand: true, foreground: true },
  { originX: -0.35, originY: 0.20, driftX: 0.06, driftY: -0.18, swayAmp: 8, swayFreq: 2.8, phase: 2.8, radius: 2.0, delaySec: 0.24, durationSec: 1.48, brand: false, foreground: true },
  { originX: 0.31, originY: -0.09, driftX: 0.09, driftY: -0.17, swayAmp: 10, swayFreq: 2.2, phase: 0.9, radius: 2.5, delaySec: 0.24, durationSec: 1.48, brand: true, foreground: true },
  { originX: -0.31, originY: -0.11, driftX: 0.07, driftY: -0.16, swayAmp: 8, swayFreq: 2.5, phase: 3.9, radius: 2.0, delaySec: 0.26, durationSec: 1.44, brand: false, foreground: true },
  { originX: 0.09, originY: -0.20, driftX: 0.08, driftY: -0.14, swayAmp: 7, swayFreq: 2.9, phase: 5.0, radius: 1.9, delaySec: 0.28, durationSec: 1.42, brand: true, foreground: true },
];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function windowUnit(sec: number, startSec: number, endSec: number): number {
  if (endSec <= startSec) {
    return sec >= endSec ? 1 : 0;
  }
  return clamp((sec - startSec) / (endSec - startSec), 0, 1);
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

export function easeOutQuart(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u * u;
}

export function easeOutQuint(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u * u * u;
}

export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeInOutQuart(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;
}

// Smooth underdamped spring (0 -> 1 with gentle ~4% natural overshoot and exact endpoints).
export function springSettle(t: number): number {
  const x = clamp(t, 0, 1);
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }
  const omega = 5.4;
  const decay = 4.6;
  const raw = 1 - Math.exp(-decay * x) * (Math.cos(omega * x) + (decay / omega) * Math.sin(omega * x));
  const rawEnd = 1 - Math.exp(-decay) * (Math.cos(omega) + (decay / omega) * Math.sin(omega));
  return raw / rawEnd;
}

export function computeFoxSize(stageW: number, stageH: number): number {
  const minDim = Math.min(Math.max(280, stageW), Math.max(480, stageH));
  return Math.round(clamp(minDim * 0.47, 176, 214));
}

export function computePerchY(stageH: number): number {
  return -Math.min(52, Math.max(30, stageH * 0.052));
}

function emptyGlyph(): GlyphFrame {
  return { opacity: 0, translateX: 0, translateY: 18, scale: 0.86 };
}

// The first animation step reveals the localized name. The next four reveal Code.
export function splashWordmarkPart(name: string, step: number): string {
  const start = name.lastIndexOf(' ') + 1;
  if (step === 0) return name.slice(0, start);
  return name.charAt(start + step - 1);
}

function evaluateGlyph(sec: number, index: number, reduceMotion: boolean): GlyphFrame {
  if (reduceMotion) {
    const fadeIn = easeOutCubic(windowUnit(sec, 0.04, 0.20));
    const fadeOut = 1 - easeInOutCubic(windowUnit(sec, 0.40, 0.52));
    return {
      opacity: clamp(fadeIn * fadeOut, 0, 1),
      translateX: 0,
      translateY: 0,
      scale: 1,
    };
  }
  // Swift, poetic staggered arrival finishing by 0.74s so the complete lockup holds for ~620ms.
  const enterStart = 0.28 + index * 0.038;
  const enterEnd = enterStart + 0.30;
  // Clean exhale finishing by 1.56s — strictly before backdropOpacity fades at 1.58s.
  const exitStart = 1.32 + (4 - index) * 0.018;
  const exitEnd = exitStart + 0.17;

  const uIn = easeOutQuint(windowUnit(sec, enterStart, enterEnd));
  const uOut = easeInOutCubic(windowUnit(sec, exitStart, exitEnd));

  const centerOffset = (index - 2) * 5.6;
  const translateX = centerOffset * (1 - uIn);
  const translateY = lerp(16, 0, uIn) + lerp(0, -10, uOut);
  const scale = lerp(0.86, 1.0, uIn) * lerp(1.0, 0.97, uOut);
  const opacity = clamp(easeOutCubic(windowUnit(sec, enterStart, enterStart + 0.20)) * (1 - uOut), 0, 1);

  return { opacity, translateX, translateY, scale };
}

function emptyRibbon(): RibbonSpec {
  return {
    p0: { x: 0, y: 0 },
    p1: { x: 0, y: 0 },
    p2: { x: 0, y: 0 },
    p3: { x: 0, y: 0 },
    maxWidth: 0,
    startU: 0,
    endU: 0,
    opacity: 0,
    waveAmp: 0,
    waveFreq: 1,
    wavePhase: 0,
    timeSec: 0,
  };
}

function buildRibbon(
  cx: number,
  cy: number,
  spanW: number,
  spanH: number,
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  p3x: number,
  p3y: number,
  maxWidth: number,
  sec: number,
  enterStart: number,
  enterEnd: number,
  exitStart: number,
  exitEnd: number,
  waveAmp: number,
  waveFreq: number,
  wavePhase: number
): RibbonSpec {
  const endU = easeOutQuart(windowUnit(sec, enterStart, enterEnd));
  const startU = easeInOutCubic(windowUnit(sec, exitStart, exitEnd));
  const fadeIn = easeOutCubic(windowUnit(sec, enterStart, enterStart + 0.22));
  const fadeOut = 1 - easeInOutCubic(windowUnit(sec, exitEnd - 0.22, exitEnd));
  const opacity = endU <= startU + 0.01 ? 0 : clamp(fadeIn * fadeOut, 0, 1);
  return {
    p0: { x: cx + p0x * spanW, y: cy + p0y * spanH },
    p1: { x: cx + p1x * spanW, y: cy + p1y * spanH },
    p2: { x: cx + p2x * spanW, y: cy + p2y * spanH },
    p3: { x: cx + p3x * spanW, y: cy + p3y * spanH },
    maxWidth,
    startU,
    endU,
    opacity,
    waveAmp,
    waveFreq,
    wavePhase,
    timeSec: sec,
  };
}

function evaluateMotes(
  sec: number,
  cx: number,
  cy: number,
  spanW: number,
  spanH: number,
  artOpacity: number,
  foreground: boolean
): MoteFrame[] {
  const result: MoteFrame[] = [];
  for (let i = 0; i < MOTE_SEEDS.length; i++) {
    const seed = MOTE_SEEDS[i];
    if (seed.foreground !== foreground) {
      continue;
    }
    const localU = clamp((sec - seed.delaySec) / seed.durationSec, 0, 1);
    if (localU <= 0 || localU >= 1) {
      continue;
    }
    const rise = easeOutCubic(localU);
    const sway = Math.sin(sec * seed.swayFreq + seed.phase) * seed.swayAmp;
    const x = cx + (seed.originX + seed.driftX * rise) * spanW + sway;
    const y = cy + (seed.originY + seed.driftY * rise) * spanH;
    const envelope = Math.sin(localU * Math.PI);
    const twinkle = 0.60 + 0.40 * Math.sin(sec * 4.8 + seed.phase * 1.9);
    const opacity = clamp(envelope * twinkle * artOpacity, 0, 1);
    if (opacity <= 0.01) {
      continue;
    }
    // Foreground jewel motes bloom gracefully into crisp 4-point diamond stars near peak twinkle.
    const starFlare = foreground ? clamp((twinkle - 0.46) / 0.54, 0, 1) * envelope : 0;
    result.push({
      x,
      y,
      radius: seed.radius * (0.88 + 0.22 * envelope),
      opacity,
      brand: seed.brand,
      starFlare,
    });
  }
  return result;
}

export function evaluateSplashFrame(
  progress: number,
  landsInSnow: boolean,
  reduceMotion: boolean,
  stageW: number,
  stageH: number
): SplashFrameState {
  const p = clamp(progress, 0, 1);
  const safeW = stageW > 100 ? stageW : 390;
  const safeH = stageH > 100 ? stageH : 844;
  const foxSize = computeFoxSize(safeW, safeH);
  const perchY = computePerchY(safeH);
  // Generous editorial clearance below both the fox chin and the expanded 0.67x enso arc.
  const wordBaseY = perchY + foxSize * 0.5 + 64;

  if (reduceMotion) {
    const sec = p * (SPLASH_REDUCE_MOTION_MS / 1000);
    const textIn = easeOutCubic(windowUnit(sec, 0.04, 0.20));
    const textOut = easeInOutCubic(windowUnit(sec, 0.40, 0.52));
    const textAlpha = clamp(textIn * (1 - textOut), 0, 1);
    const backdropOut = easeInOutCubic(windowUnit(sec, 0.50, 0.66));
    const snowTargetY = SNOW_HEAD_CENTER_Y - safeH / 2;
    const snowTargetScale = SNOW_FOX_SIZE / foxSize;
    const snowBlend = landsInSnow ? easeInOutCubic(windowUnit(sec, 0.34, 0.52)) : 0;
    const foxY = lerp(perchY, snowTargetY, snowBlend);
    const foxScale = lerp(1.0, snowTargetScale, snowBlend);
    const foxOpacity = landsInSnow ? 1 : 1 - textOut;
    return {
      progress: p,
      timeSec: sec,
      foxSize,
      perchY,
      backdropOpacity: 1 - backdropOut,
      artOpacity: 0,
      auraAlpha: (1 - textOut) * 0.72,
      auraScale: 1,
      foxX: 0,
      foxY,
      foxScaleX: foxScale,
      foxScaleY: foxScale,
      foxAngle: 0,
      foxOpacity,
      ensoStartAngle: 0,
      ensoSweepAngle: 0,
      ensoOpacity: 0,
      ensoHeadAlpha: 0,
      wordBaseY,
      glyph0: evaluateGlyph(sec, 0, true),
      glyph1: evaluateGlyph(sec, 1, true),
      glyph2: evaluateGlyph(sec, 2, true),
      glyph3: evaluateGlyph(sec, 3, true),
      glyph4: evaluateGlyph(sec, 4, true),
      ruleWidth: 60 * textAlpha,
      ruleOpacity: textAlpha * 0.85,
      taglineOpacity: textAlpha,
      taglineY: 0,
      passthrough: sec >= 0.50,
      ribbonPrimary: emptyRibbon(),
      ribbonSecondary: emptyRibbon(),
      ribbonWhisper: emptyRibbon(),
      ribbonFront: emptyRibbon(),
      backMotes: [],
      frontMotes: [],
    };
  }

  const sec = p * (SPLASH_DURATION_MS / 1000);

  // --- Act I: Nimble spring perch from the measured system start window geometry ---
  const startWidth = Math.min(safeW * START_WINDOW_WIDTH_RATIO, START_WINDOW_MAX_WIDTH);
  const startScale = startWidth / foxSize;
  const startY = 0;

  const settleU = windowUnit(sec, 0.01, 0.60);
  const settleSpring = springSettle(settleU);

  const agilityWave = Math.sin(settleU * Math.PI * 1.45) * Math.exp(-settleU * 3.1);
  const squashWave = Math.sin(settleU * Math.PI * 1.55) * Math.exp(-settleU * 3.7);

  let foxX = -Math.sin(settleU * Math.PI) * 6.0 * (1 - settleU);
  let foxY = lerp(startY, perchY, settleSpring);
  const settledScale = lerp(startScale, 1.0, settleSpring);
  let foxScaleX = settledScale * (1 - squashWave * 0.024);
  let foxScaleY = settledScale * (1 + squashWave * 0.034);
  let foxAngle = -agilityWave * 6.0;
  let foxOpacity = 1;

  // --- Act II: Serene living poise (0.60s -> 1.40s) ---
  const poiseBlend = easeInOutCubic(windowUnit(sec, 0.50, 0.72)) * (1 - easeInOutCubic(windowUnit(sec, 1.32, 1.46)));
  const floatOffset = Math.sin((sec - 0.50) * 4.0) * 2.4 * poiseBlend;
  const breathScale = 1 + Math.sin((sec - 0.50) * 3.2) * 0.007 * poiseBlend;
  foxY += floatOffset;
  foxScaleX *= breathScale;
  foxScaleY *= breathScale;

  // --- Act III: Seamless curved flight into snow stage OR synchronized luminous dissolve ---
  const snowTargetY = SNOW_HEAD_CENTER_Y - safeH / 2;
  const snowTargetScale = SNOW_FOX_SIZE / foxSize;

  // Backdrop dissolves cleanly starting at 1.58s (right after typography clears at 1.56s)
  // AND synchronized with the fox/ribbon exit so there is never a dead empty dark frame.
  let backdropOpacity = 1;
  if (landsInSnow) {
    const flightU = easeInOutQuart(windowUnit(sec, 1.40, 1.88));
    if (flightU > 0) {
      const inv = 1 - flightU;
      const ctrlX = Math.min(20, safeW * 0.045);
      const ctrlY = lerp(foxY, snowTargetY, 0.54);
      foxX = inv * inv * foxX + 2 * inv * flightU * ctrlX;
      foxY = inv * inv * foxY + 2 * inv * flightU * ctrlY + flightU * flightU * snowTargetY;
      const scaleBlend = lerp(1.0, snowTargetScale, flightU);
      foxScaleX = lerp(foxScaleX, snowTargetScale, flightU);
      foxScaleY = lerp(foxScaleY, snowTargetScale, flightU);
      foxAngle = lerp(foxAngle, 0, clamp(flightU * 2.5, 0, 1)) - Math.sin(flightU * Math.PI) * 4.2;
      if (flightU >= 0.999) {
        foxX = 0;
        foxY = snowTargetY;
        foxScaleX = scaleBlend;
        foxScaleY = scaleBlend;
        foxAngle = 0;
      }
    }
    backdropOpacity = 1 - easeInOutCubic(windowUnit(sec, 1.62, 2.06));
  } else {
    const departU = easeInOutCubic(windowUnit(sec, 1.44, 1.94));
    if (departU > 0) {
      foxY -= departU * 44;
      foxX += Math.sin(departU * Math.PI) * 3.5;
      const airScale = 1 + departU * 0.05;
      foxScaleX *= airScale;
      foxScaleY *= airScale;
      foxAngle += departU * 2.4;
      foxOpacity = 1 - easeInOutCubic(windowUnit(sec, 1.50, 1.92));
    }
    backdropOpacity = 1 - easeInOutCubic(windowUnit(sec, 1.58, 2.04));
  }

  // --- Atmospheric luminescence & artistic layer envelope ---
  const artFadeOut = 1 - easeInOutCubic(windowUnit(sec, 1.50, 1.94));
  const auraEnter = lerp(0.24, 1.0, easeOutCubic(windowUnit(sec, 0.0, 0.56)));
  const auraPulse = 1 + Math.sin(sec * 2.6) * 0.035;
  const auraAlpha = clamp(auraEnter * artFadeOut, 0, 1);
  const auraScale = lerp(0.76, 1.0, easeOutQuart(windowUnit(sec, 0.0, 0.64))) * auraPulse;

  // --- Calligraphic Ensō orbital arc around the perched fox ---
  const ensoDraw = easeOutQuart(windowUnit(sec, 0.18, 0.84));
  const ensoErase = easeInOutCubic(windowUnit(sec, 1.38, 1.84));
  // Starts at upper-left (~10:30) and sweeps ~285° clockwise, decelerating softly near ~8:00
  // away from the right-side ribbon sweep.
  const ensoRotation = -Math.PI * 0.74 + sec * 0.20;
  const maxSweep = Math.PI * 1.58;
  const ensoStartAngle = ensoRotation + maxSweep * ensoErase;
  const ensoSweepAngle = Math.max(0, maxSweep * (ensoDraw - ensoErase));
  const ensoOpacity = clamp(
    easeOutCubic(windowUnit(sec, 0.18, 0.42)) * (1 - easeInOutCubic(windowUnit(sec, 1.52, 1.86))),
    0,
    1
  );
  // Comet bead sparkles while drawing and dissolves smoothly as the stroke finishes at 0.84s.
  const ensoHeadAlpha = clamp(
    easeOutCubic(windowUnit(sec, 0.18, 0.34)) * (1 - easeInOutCubic(windowUnit(sec, 0.74, 1.00))),
    0,
    1
  );

  // --- Organza silk ribbons anchored with generous spacing around the fox's optical perch ---
  const cx = safeW * 0.5;
  const cy = safeH * 0.5 + perchY;
  const spanW = Math.min(safeW, safeH * 0.68);
  const spanH = Math.min(safeH, safeW * 1.65);
  const ribbonScale = clamp(Math.min(safeW, safeH) / 390, 0.85, 1.35);

  // Ribbon 0: Hero sweeping fox-tail S-curve (lower-left -> beneath fox -> soaring upper-right)
  const ribbonPrimary = buildRibbon(
    cx, cy, spanW, spanH,
    -0.72, 0.25,
    -0.18, 0.28,
    0.20, -0.24,
    0.74, -0.24,
    62 * ribbonScale,
    sec,
    0.03, 0.68,
    1.38, 1.92,
    13 * ribbonScale, 2.0, 0.3
  );

  // Ribbon 1: Wide counter-harmonic sky-blue veil sweeping cleanly below-right (zero cheek jam)
  const ribbonSecondary = buildRibbon(
    cx, cy, spanW, spanH,
    -0.72, -0.18,
    -0.22, -0.24,
    0.24, 0.24,
    0.72, 0.22,
    52 * ribbonScale,
    sec,
    0.07, 0.74,
    1.40, 1.94,
    10 * ribbonScale, 1.8, 1.9
  );

  // Ribbon 2: Cool Nordic sky / nocturnal aurora organza high behind the crown
  const ribbonWhisper = buildRibbon(
    cx, cy, spanW, spanH,
    -0.66, -0.32,
    -0.14, -0.08,
    0.22, -0.34,
    0.68, -0.14,
    46 * ribbonScale,
    sec,
    0.10, 0.78,
    1.36, 1.88,
    9 * ribbonScale, 1.6, 3.4
  );

  // Ribbon 3: Soft foreground ice-blue silk scarf wrapping gently below the chin/collar
  // (never bisecting the nose bridge!) for organic 3D spatial depth.
  const ribbonFront = buildRibbon(
    cx, cy, spanW, spanH,
    -0.64, 0.21,
    -0.18, 0.10,
    0.18, 0.22,
    0.64, 0.06,
    24 * ribbonScale,
    sec,
    0.10, 0.74,
    1.36, 1.86,
    7 * ribbonScale, 2.3, 2.4
  );

  // --- Editorial hairline rule & tagline (arrive by 0.80s, clear by 1.54s before backdrop fades) ---
  const ruleIn = easeOutQuart(windowUnit(sec, 0.44, 0.76));
  const ruleOut = easeInOutCubic(windowUnit(sec, 1.32, 1.54));
  const ruleWidth = 66 * ruleIn * (1 - ruleOut * 0.45);
  const ruleOpacity = clamp(ruleIn * (1 - ruleOut), 0, 1);

  const tagIn = easeOutCubic(windowUnit(sec, 0.48, 0.80));
  const tagOut = easeInOutCubic(windowUnit(sec, 1.30, 1.52));
  const taglineOpacity = clamp(tagIn * (1 - tagOut), 0, 1);
  const taglineY = lerp(10, 0, easeOutQuart(windowUnit(sec, 0.48, 0.82))) + lerp(0, -8, tagOut);

  return {
    progress: p,
    timeSec: sec,
    foxSize,
    perchY,
    backdropOpacity,
    artOpacity: artFadeOut,
    auraAlpha,
    auraScale,
    foxX,
    foxY,
    foxScaleX,
    foxScaleY,
    foxAngle,
    foxOpacity,
    ensoStartAngle,
    ensoSweepAngle,
    ensoOpacity,
    ensoHeadAlpha,
    wordBaseY,
    glyph0: evaluateGlyph(sec, 0, false),
    glyph1: evaluateGlyph(sec, 1, false),
    glyph2: evaluateGlyph(sec, 2, false),
    glyph3: evaluateGlyph(sec, 3, false),
    glyph4: evaluateGlyph(sec, 4, false),
    ruleWidth,
    ruleOpacity,
    taglineOpacity,
    taglineY,
    passthrough: sec >= 1.58,
    ribbonPrimary,
    ribbonSecondary,
    ribbonWhisper,
    ribbonFront,
    backMotes: evaluateMotes(sec, cx, cy, spanW, spanH, artFadeOut, false),
    frontMotes: evaluateMotes(sec, cx, cy, spanW, spanH, artFadeOut, true),
  };
}

// Evaluates a point on a gently waving cubic Bezier ribbon at normalized parameter u in [0, 1].
export function sampleRibbonPoint(ribbon: RibbonSpec, u: number): Point2D {
  const t = clamp(u, 0, 1);
  const inv = 1 - t;
  const inv2 = inv * inv;
  const t2 = t * t;
  const bx = inv2 * inv * ribbon.p0.x + 3 * inv2 * t * ribbon.p1.x + 3 * inv * t2 * ribbon.p2.x + t2 * t * ribbon.p3.x;
  const by = inv2 * inv * ribbon.p0.y + 3 * inv2 * t * ribbon.p1.y + 3 * inv * t2 * ribbon.p2.y + t2 * t * ribbon.p3.y;
  const waveEnv = Math.sin(t * Math.PI);
  const ripple = Math.sin(t * 5.0 - ribbon.timeSec * ribbon.waveFreq + ribbon.wavePhase) * ribbon.waveAmp * waveEnv;
  return { x: bx, y: by + ripple };
}

export function createInitialSplashFrame(
  landsInSnow: boolean,
  reduceMotion: boolean,
  stageW: number,
  stageH: number
): SplashFrameState {
  return evaluateSplashFrame(0, landsInSnow, reduceMotion, stageW, stageH);
}

export { emptyGlyph };
