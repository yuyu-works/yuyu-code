// Pure motion, transition, idle-behavior, particle, and touch-interaction logic for HarmonyOS Bot
// avatars, ported from the desktop's features/bots/yuyu/ (motion.ts, press.ts, monster.css).
// Keeps every timing window, size threshold, interruption rule, per-set curve, and eye rig free
// of ArkUI imports so Node tests can drive them with a deterministic clock.

import { resolveBotAvatarPreset } from '../model/BotModels';
import type { BotFigureOp, FigureState } from './YuyuMonsters';

export const AVATAR_MIN_LOOP_SIZE_VP: number = 20;
/** Confetti and heart bursts start at 32 vp (matching desktop and iOS). */
export const AVATAR_MIN_PARTICLE_SIZE_VP: number = 32;
/** Idle antics (glance, look, double-blink, wiggle, stretch, hop) only run from 38 vp up. */
export const AVATAR_MIN_IDLE_BEHAVIOR_SIZE_VP: number = 38;
export const AVATAR_IDLE_MIN_MS: number = 2600;
export const AVATAR_IDLE_MAX_MS: number = 7200;
export const AVATAR_GAZE_GLIDE_MS: number = 160;
/** Periodic idle single-blink cycle (5.2 s) matching desktop ym-blink and iOS. */
export const AVATAR_IDLE_BLINK_PERIOD_MS: number = 5200;
/** Active single-blink window (93%..100% of 5.2 s = 364 ms; 156 ms close + 208 ms open). */
export const AVATAR_SINGLE_BLINK_MS: number = 364;
export const AVATAR_DOUBLE_BLINK_MS: number = 600;
export const AVATAR_TRIPLE_TAP_WINDOW_MS: number = 900;
export const AVATAR_TRIPLE_TAP_COUNT: number = 3;
export const AVATAR_HOLD_PET_MS: number = 480;
export const AVATAR_HEART_BEAT_MS: number = 1100;
export const AVATAR_SURPRISED_MOOD_MS: number = 520;
export const AVATAR_DIZZY_MOOD_MS: number = 1500;
export const AVATAR_CONFETTI_DELAY_MS: number = 160;
export const AVATAR_PARTICLE_LIFETIME_MS: number = 1800;
export const AVATAR_TOUCH_SLOP_VP: number = 12;
export const AVATAR_FLING_GUARD_MS: number = 120;

export type BotAvatarSetId = 'geo' | 'blob';

/** A temporary reaction face from a tap, triple tap, or long press. */
export type FigureMood = 'surprised' | 'dizzy' | 'happy';

export type AvatarMove =
  | 'poke'
  | 'hop'
  | 'wiggle'
  | 'stretch'
  | 'dizzy'
  | 'pet'
  | 'enter-idle'
  | 'enter-working'
  | 'enter-needs'
  | 'enter-paused'
  | 'enter-done';

export type AvatarIdleBehavior = 'glance' | 'look' | 'blink' | 'wiggle' | 'stretch' | 'hop';

export type AvatarLoopKind =
  | ''
  | 'geo-breathe'
  | 'geo-bob'
  | 'geo-ask'
  | 'blob-breathe'
  | 'blob-bob'
  | 'blob-ask'
  | 'blob-sleep'
  | 'blob-float';

export type AvatarLoopRepeat = 'none' | 'once' | 'infinite';

export type AvatarParticleKind = 'confetti' | 'heart';

export interface AvatarCubicCurve {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface AvatarPersonality {
  set: BotAvatarSetId;
  squash: number;
  liftScale: number;
  durationScale: number;
  curve: AvatarCubicCurve;
  flipsOnDone: boolean;
}

export interface AvatarMotionPolicyInput {
  sizeVp: number;
  state: FigureState;
  set: string;
  quiet: boolean;
  listItem: boolean;
  interactive: boolean;
  reduceMotion: boolean;
  visible: boolean;
}

export interface AvatarMotionCapabilities {
  live: boolean;
  loop: AvatarLoopKind;
  loopRepeat: AvatarLoopRepeat;
  allowsTransitions: boolean;
  allowsPeriodicBlink: boolean;
  allowsIdleBehaviors: boolean;
  allowsParticles: boolean;
  allowsInteraction: boolean;
}

export interface AvatarMoveKeyframe {
  durationMs: number;
  /** Vertical translation as a fraction of avatar size (negative moves up). */
  translateYRatio: number;
  rotateDeg: number;
  scaleX: number;
  scaleY: number;
}

export interface AvatarMovePlan {
  move: AvatarMove;
  curve: AvatarCubicCurve;
  totalDurationMs: number;
  /** True for full 360-degree spins/flips so the rotation resets cleanly to 0 after completion. */
  resetRotationOnFinish: boolean;
  keyframes: AvatarMoveKeyframe[];
}

export interface AvatarPetPulsePlan {
  halfDurationMs: number;
  curve: AvatarCubicCurve;
  scaleX: number;
  scaleY: number;
}

export interface AvatarParticleSpec {
  id: number;
  kind: AvatarParticleKind;
  startXRatio: number;
  startYRatio: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
  round: boolean;
  color: string;
  spinDeg: number;
  fromScale: number;
  toScale: number;
  durationMs: number;
}

/** How much of a monster's own eyes the desktop draws, matching `EYE` in geo.tsx. */
export const GEO_EYE_SCALE: number = 0.76;

export interface GeoEyeSpec {
  x: number;
  y: number;
  r: number;
  /** Where its pupil rests, which may be to one side. */
  px: number;
  py: number;
  /** The figure has no other eye. */
  lone?: boolean;
}

export interface GeoDizzyMouthSpec {
  x: number;
  y: number;
  /** Number of trailing idle mouth/tooth ops in the body layer to skip when drawing the dizzy wavy mouth. */
  dropIdleOps: number;
}

export interface BlobFaceSpec {
  cx: number;
  cy: number;
  gap: number;
}

export interface AvatarPressTimers {
  setTimeout: (run: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  setInterval: (run: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
}

export interface AvatarPressCallbacks {
  pet: () => void;
  beat: () => void;
  end: () => void;
}

export interface AvatarPressController {
  readonly petting: boolean;
  down(hearts: boolean): void;
  up(): boolean;
  cancel(): void;
}

export interface AvatarMotionCallbacks {
  onMove: (move: AvatarMove, token: number) => void;
  onStopMove: () => void;
  onMood: (mood: FigureMood | null) => void;
  onBurst: (kind: AvatarParticleKind) => void;
  onGaze: (gx: number, gy: number) => void;
  onBlink: (closed: boolean) => void;
  onSingleBlink?: (active: boolean) => void;
}

const GEO_PERSONALITY: AvatarPersonality = {
  set: 'geo',
  squash: 0.1,
  liftScale: 1.0,
  durationScale: 1.0,
  curve: { x1: 0.3, y1: 0.7, x2: 0.4, y2: 1.0 },
  flipsOnDone: false,
};

const BLOB_PERSONALITY: AvatarPersonality = {
  set: 'blob',
  squash: 0.17,
  liftScale: 0.85,
  durationScale: 1.35,
  curve: { x1: 0.25, y1: 0.8, x2: 0.35, y2: 1.0 },
  flipsOnDone: true,
};

export const AVATAR_DIZZY_CURVE: AvatarCubicCurve = { x1: 0.5, y1: 0.0, x2: 0.3, y2: 1.0 };
export const AVATAR_CONFETTI_CURVE: AvatarCubicCurve = { x1: 0.15, y1: 0.7, x2: 0.4, y2: 1.0 };

const CONFETTI_COLORS: string[] = [
  '#FA5615',
  '#F2A516',
  '#169CB8',
  '#E8457A',
  '#4F5BE6',
  '#2E9E64',
];

export const AVATAR_HEART_COLOR: string = '#FF8FA3';

const IDLE_BEHAVIORS_IDLE: AvatarIdleBehavior[] = [
  'glance',
  'glance',
  'look',
  'blink',
  'wiggle',
  'stretch',
  'hop',
];
const IDLE_BEHAVIORS_WORKING: AvatarIdleBehavior[] = ['glance', 'stretch'];
const IDLE_BEHAVIORS_DONE: AvatarIdleBehavior[] = ['hop', 'glance'];

const GEO_EYES: Map<string, GeoEyeSpec[]> = new Map<string, GeoEyeSpec[]>([
  ['fox', [
    { x: 295.5, y: 205, r: 123, px: 344, py: 153.5, lone: true },
  ]],
  ['penguin', [
    { x: 197, y: 201.5, r: 50.5, px: 163, py: 208.5 },
    { x: 302.5, y: 201.5, r: 50.5, px: 269, py: 209.5 },
  ]],
  ['turtle', [
    { x: 200.5, y: 268, r: 52.5, px: 218, py: 264.5 },
    { x: 316.5, y: 268, r: 53, px: 296.5, py: 264.5 },
  ]],
  ['bear', [
    { x: 190.5, y: 217, r: 60, px: 198, py: 182.5 },
    { x: 320.5, y: 217, r: 60, px: 315.5, py: 182.5 },
  ]],
  ['bat', [
    { x: 179, y: 266, r: 68, px: 212, py: 273 },
    { x: 335, y: 266, r: 68, px: 366.5, py: 250 },
  ]],
  ['lamb', [
    { x: 178.5, y: 321, r: 73, px: 183, py: 321 },
    { x: 336, y: 321, r: 73, px: 332.5, py: 321 },
  ]],
  ['owl', [
    { x: 256, y: 254, r: 96, px: 256, py: 322, lone: true },
  ]],
  ['snail', [
    { x: 180.5, y: 95, r: 53.5, px: 204.5, py: 96 },
    { x: 346, y: 113.5, r: 49.5, px: 322.5, py: 112 },
  ]],
  ['elephant', [
    { x: 120, y: 255, r: 64.5, px: 144.5, py: 254.5 },
    { x: 257.5, y: 255, r: 64, px: 282, py: 254 },
    { x: 393.5, y: 255, r: 64, px: 416, py: 254 },
  ]],
  ['rabbit', [
    { x: 182, y: 278, r: 69.5, px: 229, py: 267 },
    { x: 335, y: 276.5, r: 69, px: 382, py: 264.5 },
  ]],
  ['lion', [
    { x: 192.5, y: 230.5, r: 56, px: 217.55, py: 204.55 },
    { x: 328, y: 230.5, r: 55, px: 303.5, py: 203.5 },
  ]],
  ['whale', [
    { x: 185, y: 235.5, r: 67, px: 154.5, py: 221 },
    { x: 331, y: 254, r: 67.5, px: 300.5, py: 239.5 },
  ]],
]);

const GEO_DIZZY_MOUTHS: Map<string, GeoDizzyMouthSpec> = new Map<string, GeoDizzyMouthSpec>([
  ['fox', { x: 208.05, y: 353.5, dropIdleOps: 1 }],
  ['penguin', { x: 245.15, y: 337.25, dropIdleOps: 1 }],
  ['turtle', { x: 257.15, y: 355.65, dropIdleOps: 1 }],
  ['bear', { x: 254.75, y: 345.8, dropIdleOps: 1 }],
  ['bat', { x: 256.5, y: 386.75, dropIdleOps: 2 }],
  ['snail', { x: 249.65, y: 293.65, dropIdleOps: 1 }],
  ['rabbit', { x: 260, y: 376.65, dropIdleOps: 1 }],
  ['lion', { x: 260.05, y: 326.9, dropIdleOps: 1 }],
  ['whale', { x: 241.35, y: 370.6, dropIdleOps: 1 }],
]);

const BLOB_FACES: Map<string, BlobFaceSpec> = new Map<string, BlobFaceSpec>([
  ['bat', { cx: 256, cy: 240, gap: 70 }],
  ['lamb', { cx: 256, cy: 258, gap: 74 }],
  ['owl', { cx: 256, cy: 326, gap: 60 }],
  ['lion', { cx: 256, cy: 262, gap: 70 }],
  ['penguin', { cx: 256, cy: 266, gap: 70 }],
  ['bear', { cx: 266, cy: 290, gap: 68 }],
  ['turtle', { cx: 256, cy: 246, gap: 68 }],
  ['snail', { cx: 256, cy: 334, gap: 64 }],
  ['rabbit', { cx: 256, cy: 254, gap: 72 }],
  ['fox', { cx: 268, cy: 266, gap: 72 }],
  ['elephant', { cx: 256, cy: 266, gap: 62 }],
  ['whale', { cx: 256, cy: 266, gap: 72 }],
]);

export function resolveAvatarSetId(set: string): BotAvatarSetId {
  return set === 'blob' ? 'blob' : 'geo';
}

/**
 * Whether a preset Bot avatar shows the top-left corner state mark at `sizeVp`, matching
 * desktop `bot-avatar.tsx`: from 28 vp on geometric monsters (which carry no props), and only
 * 28..30 vp on plush blobs (whose own props show the state from 32 vp up).
 */
export function botAvatarShowsCornerMark(set: string, sizeVp: number, quiet: boolean): boolean {
  if (quiet || sizeVp < 28) return false;
  return resolveAvatarSetId(set) === 'geo' || sizeVp <= 30;
}

export function avatarPersonality(set: string): AvatarPersonality {
  return resolveAvatarSetId(set) === 'blob' ? BLOB_PERSONALITY : GEO_PERSONALITY;
}

export function geoEyesForPreset(preset: string): GeoEyeSpec[] {
  const key = resolveBotAvatarPreset(preset);
  return GEO_EYES.get(key) ?? GEO_EYES.get('fox') ?? [];
}

/** Mouth spot for the geometric set's dizzy wavy line, or null for the three without a mouth. */
export function geoDizzyMouthForPreset(preset: string): GeoDizzyMouthSpec | null {
  const key = resolveBotAvatarPreset(preset);
  return GEO_DIZZY_MOUTHS.get(key) ?? null;
}

/**
 * How far a geometric pupil moves from where it rests, in the figure's grid. `look` is 1 while the
 * eyes look at something, which they do from the middle of the eye, and 0 at rest.
 */
export function geoPupilShift(eye: GeoEyeSpec, state: FigureState, gx: number, gy: number, look: number): number[] {
  let restX = eye.px;
  let restY = eye.py;
  if (state === 'working') {
    // At work the pupil rests lower and to the left; a lone eye's by the middle of the eye.
    restX = eye.lone === true ? eye.x - 0.2 * eye.r : eye.px - 0.22 * eye.r;
    restY = eye.lone === true ? eye.y + 0.32 * eye.r : eye.py + 0.3 * eye.r;
  }
  return [
    (look * (eye.x - restX) + gx * 0.28 * eye.r) * GEO_EYE_SCALE,
    (look * (eye.y - restY) + gy * 0.28 * eye.r) * GEO_EYE_SCALE,
  ];
}

export function blobFaceForPreset(preset: string): BlobFaceSpec {
  const key = resolveBotAvatarPreset(preset);
  return BLOB_FACES.get(key) ?? { cx: 268, cy: 266, gap: 72 };
}

/** Whether a geometric-monster body layer in bot-figures.json is an open-eye layer (white + pupil + catchlight). */
export function isGeoOpenEyeLayer(ops: BotFigureOp[]): boolean {
  if (ops.length < 3) return false;
  const white = ops[0];
  const pupil = ops[1];
  const catchlight = ops[2];
  return white.clips.length === 1 &&
    white.fill !== null && white.fill.fixed === '#fffcf4' &&
    pupil.clips.length === 1 &&
    pupil.fill !== null && pupil.fill.fixed === '#18161d' &&
    catchlight.clips.length === 1 &&
    catchlight.fill !== null && catchlight.fill.fixed === '#fffcf4';
}

/** Which figure state in bot-figures.json stands in for a temporary reaction mood (matches desktop MOOD_POSE). */
export function figureStateForMood(state: FigureState, mood: FigureMood | null): FigureState {
  if (mood === 'surprised') return 'needs';
  if (mood === 'happy') return 'done';
  if (mood === 'dizzy') return 'idle';
  return state;
}

export function resolveAvatarLoopKind(set: string, state: FigureState): AvatarLoopKind {
  const id = resolveAvatarSetId(set);
  if (id === 'blob') {
    switch (state) {
      case 'idle':
      case 'unread':
        return 'blob-breathe';
      case 'working':
        return 'blob-bob';
      case 'needs':
        return 'blob-ask';
      case 'paused':
        return 'blob-sleep';
      case 'done':
        return 'blob-float';
      default:
        return '';
    }
  }
  switch (state) {
    case 'idle':
    case 'unread':
      return 'geo-breathe';
    case 'working':
      return 'geo-bob';
    case 'needs':
      return 'geo-ask';
    default:
      return '';
  }
}

export function idleBehaviorsForState(state: FigureState): AvatarIdleBehavior[] {
  switch (state) {
    case 'idle':
      return IDLE_BEHAVIORS_IDLE;
    case 'working':
      return IDLE_BEHAVIORS_WORKING;
    case 'done':
    case 'unread':
      return IDLE_BEHAVIORS_DONE;
    case 'needs':
    case 'paused':
    default:
      return [];
  }
}

export function transitionMoveForState(from: FigureState, to: FigureState): AvatarMove | null {
  if (from === to) return null;
  switch (to) {
    case 'idle':
      return 'enter-idle';
    case 'working':
      return 'enter-working';
    case 'needs':
      return 'enter-needs';
    case 'paused':
      return 'enter-paused';
    case 'done':
      return 'enter-done';
    default:
      return null;
  }
}

/**
 * Resolves what motion layers an avatar may run.
 * - Reduced motion, off-screen/hidden state, or sizes under 20 vp keep the figure completely still.
 * - Quiet surfaces (picker grids, small badges) never animate.
 * - List rows/strips play one staggered loop cycle when working/needing attention, play one-shot
 *   state entrances (including done and idle without confetti), and stay still otherwise.
 * - Idle antics require >= 38 vp and exclude needs/paused states.
 * - Confetti and heart bursts require >= 32 vp.
 */
export function resolveAvatarMotionCapabilities(input: AvatarMotionPolicyInput): AvatarMotionCapabilities {
  const live = !input.reduceMotion && input.visible && input.sizeVp >= AVATAR_MIN_LOOP_SIZE_VP;
  if (!live || input.quiet) {
    return {
      live: false,
      loop: '',
      loopRepeat: 'none',
      allowsTransitions: false,
      allowsPeriodicBlink: false,
      allowsIdleBehaviors: false,
      allowsParticles: false,
      allowsInteraction: false,
    };
  }
  if (input.listItem) {
    const activeListState = input.state === 'working' || input.state === 'needs';
    const loop: AvatarLoopKind = activeListState ? resolveAvatarLoopKind(input.set, input.state) : '';
    return {
      live: true,
      loop,
      loopRepeat: loop.length > 0 ? 'once' : 'none',
      allowsTransitions: true,
      allowsPeriodicBlink: false,
      allowsIdleBehaviors: false,
      allowsParticles: false,
      allowsInteraction: false,
    };
  }
  const loop = resolveAvatarLoopKind(input.set, input.state);
  return {
    live: true,
    loop,
    loopRepeat: loop.length > 0 ? 'infinite' : 'none',
    allowsTransitions: true,
    allowsPeriodicBlink: input.state === 'idle',
    allowsIdleBehaviors: input.sizeVp >= AVATAR_MIN_IDLE_BEHAVIOR_SIZE_VP &&
      idleBehaviorsForState(input.state).length > 0,
    allowsParticles: input.sizeVp >= AVATAR_MIN_PARTICLE_SIZE_VP,
    allowsInteraction: input.interactive,
  };
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Staggered initial phase delay so avatars mounted together do not move in lockstep. */
export function loopInitialDelayMs(loop: AvatarLoopKind, rand: number): number {
  const u = clampUnit(rand);
  switch (loop) {
    case 'geo-bob':
      return Math.floor(u * 680);
    case 'blob-bob':
      return Math.floor(u * 900);
    case 'geo-ask':
    case 'blob-ask':
      return Math.floor(u * 1500);
    case 'geo-breathe':
    case 'blob-breathe':
    case 'blob-sleep':
    case 'blob-float':
      return Math.floor(u * 1200);
    default:
      return 0;
  }
}

/** Ease-out cubic curve matching CSS ease-out for the 160 ms gaze glide. */
export function easeOutCubic(t: number): number {
  const u = clampUnit(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

/** Smooth vertical eye scale across the 364 ms periodic single-blink (mirrors desktop ym-blink 93%..100%). */
export function singleBlinkEyeScaleY(elapsedMs: number): number {
  const p = clampUnit(elapsedMs / AVATAR_SINGLE_BLINK_MS);
  if (p <= 0 || p >= 1) return 1;
  // 93%..96% closes (3/7 of the window); 96%..100% opens (4/7 of the window).
  const split = 3 / 7;
  if (p < split) {
    const local = p / split;
    const smooth = local * local * (3 - 2 * local);
    return 1 - 0.92 * smooth;
  }
  const local = (p - split) / (1 - split);
  const smooth = local * local * (3 - 2 * local);
  return 0.08 + 0.92 * smooth;
}

/** Smooth vertical eye scale across the 600 ms double-blink (mirrors desktop ym-blink2). */
export function doubleBlinkEyeScaleY(elapsedMs: number): number {
  const p = clampUnit(elapsedMs / AVATAR_DOUBLE_BLINK_MS);
  if (p <= 0 || p >= 0.8) return 1;
  // Four 20% segments: close (0..0.2), open (0.2..0.4), close (0.4..0.6), open (0.6..0.8).
  const seg = Math.floor(p / 0.2);
  const local = (p - seg * 0.2) / 0.2;
  // Smoothstep easing on each close/open leg.
  const smooth = local * local * (3 - 2 * local);
  const closing = seg === 0 || seg === 2;
  return closing ? 1 - 0.92 * smooth : 0.08 + 0.92 * smooth;
}

/** Returns true when the avatar shifted on screen right before touch-down (scroll fling arrest). */
export function shouldIgnoreAvatarTouchDown(nowMs: number, lastAreaShiftAtMs: number): boolean {
  if (lastAreaShiftAtMs <= 0) return false;
  const delta = nowMs - lastAreaShiftAtMs;
  return delta >= 0 && delta < AVATAR_FLING_GUARD_MS;
}

export function nextIdleBehaviorDelayMs(rand: number): number {
  return AVATAR_IDLE_MIN_MS + Math.floor(clampUnit(rand) * (AVATAR_IDLE_MAX_MS - AVATAR_IDLE_MIN_MS));
}

export function pickIdleBehavior(state: FigureState, rand: number): AvatarIdleBehavior | null {
  const pool = idleBehaviorsForState(state);
  if (pool.length === 0) return null;
  const idx = Math.min(pool.length - 1, Math.floor(clampUnit(rand) * pool.length));
  return pool[idx];
}

function stepDuration(totalMs: number, share: number): number {
  return Math.max(16, Math.round(totalMs * share));
}

function buildJumpPlan(
  move: AvatarMove,
  baseMs: number,
  heightPct: number,
  r1: number,
  r2: number,
  r3: number,
  p: AvatarPersonality,
  resetRotationOnFinish: boolean,
): AvatarMovePlan {
  const total = Math.round(baseMs * p.durationScale);
  const sq = p.squash;
  const lift = (heightPct * p.liftScale) / 100;
  const keyframes: AvatarMoveKeyframe[] = [
    { durationMs: stepDuration(total, 0.14), translateYRatio: 0, rotateDeg: 0, scaleX: 1 + sq, scaleY: 1 - sq },
    { durationMs: stepDuration(total, 0.28), translateYRatio: -lift, rotateDeg: r1, scaleX: 1 - 0.45 * sq, scaleY: 1 + 0.55 * sq },
    { durationMs: stepDuration(total, 0.20), translateYRatio: -lift * 0.3, rotateDeg: r2, scaleX: 1 - 0.2 * sq, scaleY: 1 + 0.2 * sq },
    { durationMs: stepDuration(total, 0.12), translateYRatio: 0, rotateDeg: r3, scaleX: 1 + 0.7 * sq, scaleY: 1 - 0.7 * sq },
    { durationMs: stepDuration(total, 0.14), translateYRatio: 0, rotateDeg: r3, scaleX: 1 - 0.15 * sq, scaleY: 1 + 0.15 * sq },
    { durationMs: stepDuration(total, 0.12), translateYRatio: 0, rotateDeg: r3, scaleX: 1, scaleY: 1 },
  ];
  return {
    move,
    curve: p.curve,
    totalDurationMs: total,
    resetRotationOnFinish,
    keyframes,
  };
}

function buildWigglePlan(move: AvatarMove, baseMs: number, angles: number[], p: AvatarPersonality): AvatarMovePlan {
  const total = Math.round(baseMs * p.durationScale);
  const perStep = Math.max(16, Math.round(total / angles.length));
  const keyframes: AvatarMoveKeyframe[] = angles.map((angle: number): AvatarMoveKeyframe => ({
    durationMs: perStep,
    translateYRatio: 0,
    rotateDeg: angle,
    scaleX: 1,
    scaleY: 1,
  }));
  return {
    move,
    curve: p.curve,
    totalDurationMs: perStep * angles.length,
    resetRotationOnFinish: false,
    keyframes,
  };
}

/** Builds the keyframe sequence for any one-shot transition or reaction move, tuned to `set`. */
export function buildAvatarMovePlan(move: AvatarMove, set: string): AvatarMovePlan | null {
  const p = avatarPersonality(set);
  const sq = p.squash;
  switch (move) {
    case 'poke':
      return buildJumpPlan('poke', 560, 6, 0, 0, 0, p, false);
    case 'hop':
      return buildJumpPlan('hop', 520, 3.5, 0, 0, 0, p, false);
    case 'enter-working':
      return buildJumpPlan('enter-working', 620, 3, -4, 2, 0, p, false);
    case 'enter-needs':
      return buildJumpPlan('enter-needs', 700, 9, 0, 0, 0, p, false);
    case 'enter-done':
      if (p.flipsOnDone) {
        return buildJumpPlan('enter-done', 980, 13, -180, -360, -360, p, true);
      }
      return buildJumpPlan('enter-done', 980, 13, -8, 4, 0, p, false);
    case 'wiggle':
      return buildWigglePlan('wiggle', 620, [5, -4, 3, -2, 0], p);
    case 'enter-idle':
      return buildWigglePlan('enter-idle', 640, [5, -4.3, 3.6, -2.9, 2.1, -1.4, 0], p);
    case 'stretch': {
      const total = Math.round(1100 * p.durationScale);
      const tallX = 0.95 - 0.3 * sq;
      const tallY = 1.08 + 0.5 * sq;
      return {
        move: 'stretch',
        curve: p.curve,
        totalDurationMs: total,
        resetRotationOnFinish: false,
        keyframes: [
          { durationMs: stepDuration(total, 0.35), translateYRatio: 0, rotateDeg: 0, scaleX: tallX, scaleY: tallY },
          { durationMs: stepDuration(total, 0.27), translateYRatio: 0, rotateDeg: 0, scaleX: tallX, scaleY: tallY },
          { durationMs: stepDuration(total, 0.20), translateYRatio: 0, rotateDeg: 0, scaleX: 1 + 0.5 * sq, scaleY: 1 - 0.5 * sq },
          { durationMs: stepDuration(total, 0.18), translateYRatio: 0, rotateDeg: 0, scaleX: 1, scaleY: 1 },
        ],
      };
    }
    case 'dizzy': {
      const total = Math.round(720 * p.durationScale);
      return {
        move: 'dizzy',
        curve: AVATAR_DIZZY_CURVE,
        totalDurationMs: total,
        resetRotationOnFinish: true,
        keyframes: [
          { durationMs: total, translateYRatio: 0, rotateDeg: 360, scaleX: 1, scaleY: 1 },
        ],
      };
    }
    case 'enter-paused': {
      const total = Math.round(820 * p.durationScale);
      return {
        move: 'enter-paused',
        curve: p.curve,
        totalDurationMs: total,
        resetRotationOnFinish: false,
        keyframes: [
          {
            durationMs: stepDuration(total, 0.45),
            translateYRatio: 0.03,
            rotateDeg: 0,
            scaleX: 1.05 + 0.6 * sq,
            scaleY: 0.92 - 0.6 * sq,
          },
          { durationMs: stepDuration(total, 0.55), translateYRatio: 0, rotateDeg: 0, scaleX: 1, scaleY: 1 },
        ],
      };
    }
    case 'pet':
    default:
      return null;
  }
}

/** Parameters for the looping squash-throb while petting an avatar. */
export function buildAvatarPetPulsePlan(set: string): AvatarPetPulsePlan {
  const p = avatarPersonality(set);
  return {
    halfDurationMs: Math.round(360 * p.durationScale),
    curve: p.curve,
    scaleX: 1.04 + 0.3 * p.squash,
    scaleY: 0.96 - 0.3 * p.squash,
  };
}

/** Generates confetti or heart particle specs scaled to `sizeVp`, or empty below 32 vp. */
export function buildAvatarParticles(
  kind: AvatarParticleKind,
  sizeVp: number,
  startId: number,
  rng: () => number = Math.random,
): AvatarParticleSpec[] {
  if (sizeVp < AVATAR_MIN_PARTICLE_SIZE_VP) return [];
  const u = sizeVp / 100;
  const out: AvatarParticleSpec[] = [];
  if (kind === 'heart') {
    for (let i = 0; i < 3; i++) {
      out.push({
        id: startId + i,
        kind: 'heart',
        startXRatio: 0.5 + (i - 1) * 0.16 + (rng() - 0.5) * 0.06,
        startYRatio: 0.32,
        dx: (rng() - 0.5) * 18 * u,
        dy: -54 * u,
        width: Math.max(6, 16 * u),
        height: Math.max(5.6, 15 * u),
        round: false,
        color: AVATAR_HEART_COLOR,
        spinDeg: 0,
        fromScale: 0.4,
        toScale: 1.1,
        durationMs: 1300 + i * 150,
      });
    }
    return out;
  }
  for (let i = 0; i < 16; i++) {
    const angle = -Math.PI / 2 + (rng() - 0.5) * 2.6;
    const dist = 34 + rng() * 30;
    const round = i % 3 === 0;
    out.push({
      id: startId + i,
      kind: 'confetti',
      startXRatio: 0.5,
      startYRatio: 0.42,
      dx: Math.cos(angle) * dist * u,
      dy: (Math.sin(angle) * dist + 26) * u,
      width: Math.max(2, (round ? 5.2 : 4) * u),
      height: Math.max(2, (round ? 5.2 : 8) * u),
      round,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      spinDeg: Math.round((rng() - 0.5) * 720),
      fromScale: 0.6,
      toScale: 1.0,
      durationMs: Math.round(1100 + rng() * 400),
    });
  }
  return out;
}

class AvatarPressImpl implements AvatarPressController {
  private readonly callbacks: AvatarPressCallbacks;
  private readonly timers: AvatarPressTimers;
  private readonly isQuiet: () => boolean;
  private pressing: boolean = false;
  private held: boolean = false;
  private isPetting: boolean = false;
  private holdTimer: number = -1;
  private beatTimer: number = -1;

  constructor(callbacks: AvatarPressCallbacks, timers: AvatarPressTimers, isQuiet: () => boolean) {
    this.callbacks = callbacks;
    this.timers = timers;
    this.isQuiet = isQuiet;
  }

  get petting(): boolean {
    return this.isPetting;
  }

  private finish(): void {
    if (this.holdTimer >= 0) {
      this.timers.clearTimeout(this.holdTimer);
      this.holdTimer = -1;
    }
    this.pressing = false;
    if (!this.isPetting) return;
    this.isPetting = false;
    if (this.beatTimer >= 0) {
      this.timers.clearInterval(this.beatTimer);
      this.beatTimer = -1;
    }
    this.callbacks.end();
  }

  down(hearts: boolean): void {
    if (this.pressing) return;
    this.pressing = true;
    this.held = false;
    this.holdTimer = this.timers.setTimeout((): void => {
      this.holdTimer = -1;
      this.held = true;
      if (this.isQuiet()) {
        this.finish();
        return;
      }
      this.isPetting = true;
      this.callbacks.pet();
      if (!hearts) return;
      this.callbacks.beat();
      this.beatTimer = this.timers.setInterval((): void => {
        if (this.isQuiet()) this.finish();
        else this.callbacks.beat();
      }, AVATAR_HEART_BEAT_MS);
    }, AVATAR_HOLD_PET_MS);
  }

  up(): boolean {
    this.finish();
    const wasLong = this.held;
    this.held = false;
    return wasLong;
  }

  cancel(): void {
    this.finish();
  }
}

/**
 * Long-press pet state machine matching desktop `press.ts`:
 * one active press at a time, holds for 480 ms to enter pet mode, pulses hearts every 1100 ms
 * while held, and stops immediately on release, cancel, or when the surface goes quiet.
 */
export function createAvatarPress(
  callbacks: AvatarPressCallbacks,
  timers: AvatarPressTimers,
  isQuiet: () => boolean,
): AvatarPressController {
  return new AvatarPressImpl(callbacks, timers, isQuiet);
}

/**
 * Coordinates state transitions, idle antics, and tap/triple-tap/long-press interactions for one
 * Bot avatar. Guarantees that every new one-shot move interrupts the prior one without queueing,
 * and stops all timers immediately when hidden, scrolled off screen, or under reduced motion.
 */
export class AvatarMotionController {
  private readonly callbacks: AvatarMotionCallbacks;
  private readonly timers: AvatarPressTimers;
  private readonly rng: () => number;
  private readonly press: AvatarPressController;
  private policy: AvatarMotionPolicyInput;
  private caps: AvatarMotionCapabilities;
  private activeMove: AvatarMove | null = null;
  private activeMood: FigureMood | null = null;
  private blinking: boolean = false;
  private singleBlinking: boolean = false;
  private gazeX: number = 0;
  private gazeY: number = 0;
  private moveToken: number = 0;
  private tapTimestamps: number[] = [];
  private idleTimer: number = -1;
  private periodicBlinkTimer: number = -1;
  private moodTimer: number = -1;
  private confettiTimer: number = -1;
  private moveFinishTimer: number = -1;
  private auxTimers: Set<number> = new Set<number>();
  private disposed: boolean = false;

  constructor(
    initialPolicy: AvatarMotionPolicyInput,
    callbacks: AvatarMotionCallbacks,
    timers: AvatarPressTimers,
    rng: () => number = Math.random,
  ) {
    this.policy = initialPolicy;
    this.callbacks = callbacks;
    this.timers = timers;
    this.rng = rng;
    this.caps = resolveAvatarMotionCapabilities(initialPolicy);
    this.press = createAvatarPress(
      {
        pet: (): void => {
          this.tapTimestamps = [];
          this.clearOneShotAux();
          this.moveToken++;
          this.activeMove = 'pet';
          this.setMood('happy', 0);
          this.callbacks.onMove('pet', this.moveToken);
        },
        beat: (): void => {
          if (this.caps.allowsParticles) this.callbacks.onBurst('heart');
        },
        end: (): void => {
          if (this.activeMove === 'pet') {
            this.activeMove = null;
            this.moveToken++;
            this.callbacks.onStopMove();
          }
          if (this.activeMood === 'happy') {
            this.setMood(null, 0);
          }
        },
      },
      timers,
      (): boolean => this.disposed || !this.caps.allowsInteraction,
    );
    this.syncIdleTimer();
    this.syncPeriodicBlinkTimer();
  }

  get capabilities(): AvatarMotionCapabilities {
    return this.caps;
  }

  get mood(): FigureMood | null {
    return this.activeMood;
  }

  get currentMove(): AvatarMove | null {
    return this.activeMove;
  }

  get isPetting(): boolean {
    return this.press.petting;
  }

  updatePolicy(next: AvatarMotionPolicyInput): AvatarMotionCapabilities {
    const prevState = this.policy.state;
    const prevCaps = this.caps;
    this.policy = next;
    this.caps = resolveAvatarMotionCapabilities(next);

    if (!this.caps.live || !this.caps.allowsTransitions) {
      this.stopAllTransient();
      this.stopIdleTimer();
      this.stopPeriodicBlink();
      return this.caps;
    }

    if (!this.caps.allowsInteraction) {
      this.press.cancel();
      this.tapTimestamps = [];
    }

    if (prevState !== next.state) {
      this.tapTimestamps = [];
      // A state change ends any prior tap/pet mood face.
      if (this.press.petting) this.press.cancel();
      else this.setMood(null, 0);
      this.clearConfettiTimer();
      const move = transitionMoveForState(prevState, next.state);
      if (move !== null) this.startOneShotMove(move);
      if (next.state === 'done' && this.caps.allowsParticles) {
        this.confettiTimer = this.timers.setTimeout((): void => {
          this.confettiTimer = -1;
          if (!this.disposed && this.caps.allowsParticles && this.policy.state === 'done') {
            this.callbacks.onBurst('confetti');
          }
        }, AVATAR_CONFETTI_DELAY_MS);
      }
    } else if (prevCaps.allowsIdleBehaviors && !this.caps.allowsIdleBehaviors) {
      this.stopIdleTimer();
      this.clearIdleEyeAux();
    }

    this.syncIdleTimer();
    this.syncPeriodicBlinkTimer();
    return this.caps;
  }

  pressDown(): void {
    if (this.disposed || !this.caps.allowsInteraction) return;
    this.press.down(this.caps.allowsParticles);
  }

  pressUp(nowMs: number, movedPastSlop: boolean): boolean {
    const wasLong = this.press.up();
    if (wasLong) return true;
    if (!movedPastSlop) this.tap(nowMs);
    return false;
  }

  pressCancel(): void {
    this.press.cancel();
  }

  tap(nowMs: number): void {
    if (this.disposed || !this.caps.allowsInteraction) return;
    const kept: number[] = [];
    for (let i = 0; i < this.tapTimestamps.length; i++) {
      if (nowMs - this.tapTimestamps[i] <= AVATAR_TRIPLE_TAP_WINDOW_MS) {
        kept.push(this.tapTimestamps[i]);
      }
    }
    kept.push(nowMs);
    if (kept.length >= AVATAR_TRIPLE_TAP_COUNT) {
      this.tapTimestamps = [];
      this.setMood('dizzy', AVATAR_DIZZY_MOOD_MS);
      this.startOneShotMove('dizzy');
      return;
    }
    this.tapTimestamps = kept;
    this.setMood('surprised', AVATAR_SURPRISED_MOOD_MS);
    this.startOneShotMove('poke');
  }

  finishMove(token: number): void {
    if (this.disposed || token !== this.moveToken || this.activeMove === 'pet') return;
    this.clearMoveFinishTimer();
    this.activeMove = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopIdleTimer();
    this.stopPeriodicBlink();
    this.stopAllTransient();
  }

  private scheduleAux(ms: number, run: () => void): void {
    const id = this.timers.setTimeout((): void => {
      this.auxTimers.delete(id);
      if (!this.disposed) run();
    }, ms);
    this.auxTimers.add(id);
  }

  private clearAuxTimers(): void {
    this.auxTimers.forEach((id: number): void => {
      this.timers.clearTimeout(id);
    });
    this.auxTimers.clear();
  }

  private clearConfettiTimer(): void {
    if (this.confettiTimer >= 0) {
      this.timers.clearTimeout(this.confettiTimer);
      this.confettiTimer = -1;
    }
  }

  private clearMoveFinishTimer(): void {
    if (this.moveFinishTimer >= 0) {
      this.timers.clearTimeout(this.moveFinishTimer);
      this.moveFinishTimer = -1;
    }
  }

  private clearMoodTimer(): void {
    if (this.moodTimer >= 0) {
      this.timers.clearTimeout(this.moodTimer);
      this.moodTimer = -1;
    }
  }

  private stopIdleTimer(): void {
    if (this.idleTimer >= 0) {
      this.timers.clearTimeout(this.idleTimer);
      this.idleTimer = -1;
    }
  }

  private stopPeriodicBlinkTimer(): void {
    if (this.periodicBlinkTimer >= 0) {
      this.timers.clearTimeout(this.periodicBlinkTimer);
      this.periodicBlinkTimer = -1;
    }
  }

  private stopPeriodicBlink(): void {
    this.stopPeriodicBlinkTimer();
    if (this.singleBlinking) {
      this.singleBlinking = false;
      this.callbacks.onSingleBlink?.(false);
    }
  }

  private clearIdleEyeAux(): void {
    this.clearAuxTimers();
    if (this.blinking) {
      this.blinking = false;
      this.callbacks.onBlink(false);
    }
    if (this.singleBlinking) {
      this.singleBlinking = false;
      this.callbacks.onSingleBlink?.(false);
    }
    if (this.gazeX !== 0 || this.gazeY !== 0) {
      this.gazeX = 0;
      this.gazeY = 0;
      this.callbacks.onGaze(0, 0);
    }
  }

  private clearOneShotAux(): void {
    this.clearIdleEyeAux();
    this.clearMoveFinishTimer();
  }

  private stopAllTransient(): void {
    this.press.cancel();
    this.tapTimestamps = [];
    this.clearConfettiTimer();
    this.clearOneShotAux();
    this.setMood(null, 0);
    if (this.activeMove !== null) {
      this.activeMove = null;
      this.moveToken++;
      this.callbacks.onStopMove();
    }
  }

  private setMood(next: FigureMood | null, durationMs: number): void {
    this.clearMoodTimer();
    if (next !== null && this.singleBlinking) {
      this.singleBlinking = false;
      this.callbacks.onSingleBlink?.(false);
    }
    if (this.activeMood !== next) {
      this.activeMood = next;
      this.callbacks.onMood(next);
    }
    if (next !== null && durationMs > 0) {
      this.moodTimer = this.timers.setTimeout((): void => {
        this.moodTimer = -1;
        if (!this.disposed && this.activeMood === next) {
          this.activeMood = null;
          this.callbacks.onMood(null);
        }
      }, durationMs);
    }
  }

  private setGaze(gx: number, gy: number): void {
    if (this.gazeX === gx && this.gazeY === gy) return;
    this.gazeX = gx;
    this.gazeY = gy;
    this.callbacks.onGaze(gx, gy);
  }

  private startOneShotMove(move: AvatarMove): void {
    this.clearOneShotAux();
    this.moveToken++;
    const token = this.moveToken;
    this.activeMove = move;
    this.callbacks.onMove(move, token);
    const plan = buildAvatarMovePlan(move, this.policy.set);
    const fallbackMs = plan !== null ? plan.totalDurationMs + 40 : 800;
    this.moveFinishTimer = this.timers.setTimeout((): void => {
      this.moveFinishTimer = -1;
      if (!this.disposed && token === this.moveToken && this.activeMove === move) {
        this.activeMove = null;
      }
    }, fallbackMs);
  }

  private syncIdleTimer(): void {
    if (this.disposed || !this.caps.allowsIdleBehaviors) {
      this.stopIdleTimer();
      return;
    }
    if (this.idleTimer >= 0) return;
    this.scheduleNextIdleTick();
  }

  private syncPeriodicBlinkTimer(): void {
    if (this.disposed || !this.caps.allowsPeriodicBlink) {
      this.stopPeriodicBlink();
      return;
    }
    if (this.periodicBlinkTimer >= 0 || this.singleBlinking) return;
    const waitMs = AVATAR_IDLE_BLINK_PERIOD_MS - AVATAR_SINGLE_BLINK_MS;
    this.periodicBlinkTimer = this.timers.setTimeout((): void => {
      this.periodicBlinkTimer = -1;
      if (this.disposed || !this.caps.allowsPeriodicBlink) return;
      const busy = this.press.petting ||
        this.activeMood !== null ||
        this.blinking ||
        this.singleBlinking;
      if (!busy) {
        this.singleBlinking = true;
        this.callbacks.onSingleBlink?.(true);
        this.scheduleAux(AVATAR_SINGLE_BLINK_MS, (): void => {
          if (this.singleBlinking) {
            this.singleBlinking = false;
            this.callbacks.onSingleBlink?.(false);
          }
          this.syncPeriodicBlinkTimer();
        });
        return;
      }
      this.syncPeriodicBlinkTimer();
    }, waitMs);
  }

  private scheduleNextIdleTick(): void {
    if (this.disposed || !this.caps.allowsIdleBehaviors) return;
    const delay = nextIdleBehaviorDelayMs(this.rng());
    this.idleTimer = this.timers.setTimeout((): void => {
      this.idleTimer = -1;
      if (this.disposed || !this.caps.allowsIdleBehaviors) return;
      const busy = this.press.petting ||
        this.activeMove !== null ||
        this.activeMood !== null ||
        this.blinking ||
        this.singleBlinking;
      if (!busy) {
        const behavior = pickIdleBehavior(this.policy.state, this.rng());
        if (behavior !== null) this.runIdleBehavior(behavior);
      }
      this.scheduleNextIdleTick();
    }, delay);
  }

  private runIdleBehavior(behavior: AvatarIdleBehavior): void {
    if (behavior === 'glance') {
      const angle = this.rng() * Math.PI * 2;
      this.setGaze(Math.cos(angle) * 0.9, Math.sin(angle) * 0.6);
      this.scheduleAux(900 + Math.floor(clampUnit(this.rng()) * 700), (): void => {
        this.setGaze(0, 0);
      });
    } else if (behavior === 'look') {
      this.setGaze(-0.9, 0.1);
      this.scheduleAux(520, (): void => {
        this.setGaze(0.9, 0.1);
      });
      this.scheduleAux(1200, (): void => {
        this.setGaze(0, 0);
      });
    } else if (behavior === 'blink') {
      this.blinking = true;
      this.callbacks.onBlink(true);
      this.scheduleAux(AVATAR_DOUBLE_BLINK_MS, (): void => {
        this.blinking = false;
        this.callbacks.onBlink(false);
      });
    } else {
      this.startOneShotMove(behavior);
    }
  }
}
