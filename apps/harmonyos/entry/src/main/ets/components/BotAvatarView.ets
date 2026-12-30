// Squircle Bot avatar: a preset's character in its set as the desktop draws it, from the figures
// tools/yuyu/bot-figures.mjs exports into rawfile, with per-set ambient loops, state transitions,
// idle antics, touch reactions, and particle bursts; or a monogram tile, or a custom image.

import { curves, LengthMetricsUnit } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HOST_FOREGROUND_KEY, SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import {
  AVATAR_CONFETTI_CURVE,
  AVATAR_DOUBLE_BLINK_MS,
  AVATAR_GAZE_GLIDE_MS,
  AVATAR_MIN_PARTICLE_SIZE_VP,
  AVATAR_PARTICLE_LIFETIME_MS,
  AVATAR_SINGLE_BLINK_MS,
  AVATAR_TOUCH_SLOP_VP,
  AvatarMotionController,
  BOT_FIGURE_DONE_MS,
  BotFigureLibrary,
  GEO_EYE_SCALE,
  YUYU_MONSTER_EYE_WHITE,
  YUYU_MONSTER_INK,
  blobFaceForPreset,
  botAvatarDrawnOutfit,
  botAvatarDrawnSet,
  botAvatarShowsCornerMark,
  botAvatarSwatchColor,
  botAvatarSwatchTint,
  botAvatarTileBg,
  botAvatarTileFg,
  botPackPicture,
  botStatusToFigureState,
  buildAvatarMovePlan,
  buildAvatarParticles,
  buildAvatarPetPulsePlan,
  doubleBlinkEyeScaleY,
  easeOutCubic,
  figureStateForMood,
  geoDizzyMouthForPreset,
  geoEyesForPreset,
  geoPupilShift,
  isGeoOpenEyeLayer,
  isPictureAvatar,
  loopInitialDelayMs,
  resolveBotAvatarPreset,
  shouldIgnoreAvatarTouchDown,
  singleBlinkEyeScaleY,
} from '@yuyu/kit';
import type {
  AvatarCubicCurve,
  AvatarLoopKind,
  AvatarLoopRepeat,
  AvatarMotionCapabilities,
  AvatarMotionPolicyInput,
  AvatarMove,
  AvatarMoveKeyframe,
  AvatarParticleKind,
  AvatarParticleSpec,
  AvatarPressTimers,
  BlobFaceSpec,
  BotAvatar,
  BotAvatarPalette,
  BotFigure,
  BotFigureOp,
  BotStatus,
  FigureMood,
  FigureState,
  GeoDizzyMouthSpec,
  GeoEyeSpec,
  YuyuPathSegment,
} from '@yuyu/kit';
import { BOT_AVATAR_REV_KEY, botAvatarImageStore } from '../state/BotAvatarImageStore';
import type { BotAvatarDisplay } from '../state/BotAvatarImageStore';
import type { ThemePalette } from '../theme/Palette';
import { FeltImageCache, FeltImageErrorStage, FeltImagePair, shouldPaintFigureLayers } from './BotAvatarFeltCache';

export const BOT_AVATAR_ACTIVE_TAB_KEY = 'yuyu_bot_avatar_active_tab';

const MAX_ACTIVE_PARTICLES: number = 48;
/** The tile's corner radius over its side. */
const TILE_RADIUS_RATIO: number = 0.265;

export interface BotAvatarGradientColors {
  top: string;
  bottom: string;
  ink: string;
}

export function botAvatarGradient(pal: BotAvatarPalette, isDark: boolean): BotAvatarGradientColors {
  const bg = botAvatarTileBg(pal, isDark);
  const ink = botAvatarTileFg(pal, isDark);
  return { top: bg, bottom: bg, ink };
}

let figureLibrary: BotFigureLibrary | null = null;
let figureLibraryRead: boolean = false;

/** The figures, read once; null without a context yet, or when the file is not one this app reads. */
function botFigureLibrary(context: common.Context | undefined): BotFigureLibrary | null {
  if (figureLibraryRead || context === undefined) return figureLibrary;
  figureLibraryRead = true;
  try {
    const bytes = context.resourceManager.getRawFileContentSync('bot-figures.json');
    figureLibrary = BotFigureLibrary.parse(util.TextDecoder.create('utf-8').decodeToString(bytes));
  } catch (error) {
    figureLibrary = null;
  }
  return figureLibrary;
}

/** The plush set's felt: a mask the body color shows through, and the light and shade over it. */
type FeltImages = FeltImagePair<image.PixelMap>;

const feltCache: FeltImageCache<image.PixelMap> = new FeltImageCache<image.PixelMap>();

async function decodeRawImage(context: common.Context, path: string): Promise<image.PixelMap> {
  const bytes = await context.resourceManager.getRawFileContent(path);
  const source = image.createImageSource(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  try {
    return await source.createPixelMap();
  } finally {
    await source.release();
  }
}

function formatFeltError(error: Object): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads a preset's felt in the background; releases partial decode and retries on failure. */
function loadFelt(context: common.Context, animal: string): Promise<boolean> {
  return feltCache.load(
    animal,
    (path: string): Promise<image.PixelMap> => decodeRawImage(context, path),
    (stage: FeltImageErrorStage, preset: string, error: Object): void => {
      hilog.warn(
        0x0000,
        'YuyuCode',
        'felt image %{public}s failed for %{public}s: %{public}s',
        stage,
        preset,
        formatFeltError(error),
      );
    },
  );
}

function toArkCurve(c: AvatarCubicCurve): ICurve {
  return curves.cubicBezierCurve(c.x1, c.y1, c.x2, c.y2);
}

/** Colors and optional felt for a single redraw. */
class FigurePaint {
  library: BotFigureLibrary;
  palette: BotAvatarPalette;
  text: string;
  felt: FeltImages | undefined;

  constructor(library: BotFigureLibrary, palette: BotAvatarPalette, text: string, felt: FeltImages | undefined) {
    this.library = library;
    this.palette = palette;
    this.text = text;
    this.felt = felt;
  }
}

function traceFigurePath(ctx: CanvasRenderingContext2D, segments: YuyuPathSegment[]): void {
  ctx.beginPath();
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const n = seg.nums;
    if (seg.op === 'M') {
      ctx.moveTo(n[0], n[1]);
    } else if (seg.op === 'L') {
      ctx.lineTo(n[0], n[1]);
    } else if (seg.op === 'C') {
      ctx.bezierCurveTo(n[0], n[1], n[2], n[3], n[4], n[5]);
    } else {
      ctx.closePath();
    }
  }
}

/** The dye shows the body color through its mask; the shade lies over it as it is. */
function paintFelt(ctx: CanvasRenderingContext2D, paint: FigurePaint, op: BotFigureOp): void {
  const felt = paint.felt;
  if (felt === undefined || op.rect.length !== 4) return;
  const m = op.matrix;
  if (m.length === 6) ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  const r = op.rect;
  ctx.imageSmoothingQuality = 'high';
  if (op.felt === 'dye') {
    const fill = op.fill;
    // The dye mask is the first paint on the cleared body canvas. Tint it in place
    // before the shade, without allocating or reading back a bitmap for every color.
    ctx.drawImage(felt.dye, r[0], r[1], r[2], r[3]);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = fill === null ? '#808080' : paint.library.color(fill, paint.palette, paint.text);
    ctx.fillRect(r[0], r[1], r[2], r[3]);
  } else {
    ctx.drawImage(felt.shade, r[0], r[1], r[2], r[3]);
  }
}

function paintOpWithShift(
  ctx: CanvasRenderingContext2D,
  paint: FigurePaint,
  op: BotFigureOp,
  shiftX: number,
  shiftY: number,
): void {
  ctx.save();
  for (let i = 0; i < op.clips.length; i++) {
    const clip = op.clips[i];
    traceFigurePath(ctx, paint.library.path(clip.path));
    ctx.clip(clip.evenOdd ? 'evenodd' : 'nonzero');
  }
  if (shiftX !== 0 || shiftY !== 0) {
    ctx.translate(shiftX, shiftY);
  }
  ctx.globalAlpha = op.alpha;
  if (op.felt.length > 0) {
    paintFelt(ctx, paint, op);
  } else if (op.path >= 0) {
    traceFigurePath(ctx, paint.library.path(op.path));
    const stroke = op.stroke;
    const gradient = op.gradient;
    const fill = op.fill;
    if (stroke !== null) {
      ctx.strokeStyle = paint.library.color(stroke, paint.palette, paint.text);
      ctx.lineWidth = op.width;
      ctx.lineCap = op.roundCap ? 'round' : 'butt';
      ctx.lineJoin = op.roundJoin ? 'round' : 'miter';
      ctx.setLineDash(op.dash);
      ctx.stroke();
    } else if (gradient !== null) {
      const shade = ctx.createLinearGradient(gradient.x0, gradient.y0, gradient.x1, gradient.y1);
      for (let i = 0; i < gradient.stops.length; i++) {
        const stop = gradient.stops[i];
        shade.addColorStop(stop.offset, paint.library.color(stop.tone, paint.palette, paint.text, stop.opacity));
      }
      ctx.fillStyle = shade;
      ctx.fill(op.evenOdd ? 'evenodd' : 'nonzero');
    } else if (fill !== null) {
      ctx.fillStyle = paint.library.color(fill, paint.palette, paint.text);
      ctx.fill(op.evenOdd ? 'evenodd' : 'nonzero');
    }
  }
  ctx.restore();
}

function paintOp(ctx: CanvasRenderingContext2D, paint: FigurePaint, op: BotFigureOp): void {
  paintOpWithShift(ctx, paint, op, 0, 0);
}

/** Draws a geometric monster's spiral eye over its own eye-white path (matches desktop geo.tsx). */
function paintGeoDizzyEye(
  ctx: CanvasRenderingContext2D,
  paint: FigurePaint,
  whiteOp: BotFigureOp,
  eye: GeoEyeSpec,
): void {
  paintOp(ctx, paint, whiteOp);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(eye.x, eye.y);
  for (let i = 1; i <= 28; i++) {
    const a = i * 0.6;
    const rr = (eye.r * GEO_EYE_SCALE * 0.72 * i) / 28;
    ctx.lineTo(eye.x + Math.cos(a) * rr, eye.y + Math.sin(a) * rr);
  }
  ctx.strokeStyle = YUYU_MONSTER_INK;
  ctx.lineWidth = Math.max(9, eye.r * 0.13) * GEO_EYE_SCALE;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

/** The same small wave on every monster with a mouth (matches desktop geo.tsx Mouth dizzy path). */
function paintGeoDizzyMouth(ctx: CanvasRenderingContext2D, mouth: GeoDizzyMouthSpec): void {
  const x0 = mouth.x - 30;
  const y = mouth.y;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0, y);
  for (let i = 0; i < 4; i++) {
    const x = x0 + i * 15;
    ctx.quadraticCurveTo(x + 7.5, y + (i % 2 === 0 ? -10 : 10), x + 15, y);
  }
  ctx.strokeStyle = YUYU_MONSTER_INK;
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

/** Draws plush happy squinting arcs (matches desktop blob.tsx Arc). */
function paintBlobHappyEyes(ctx: CanvasRenderingContext2D, face: BlobFaceSpec): void {
  const w = face.gap * 0.46;
  const arcW = w * 1.9;
  const strokeW = w * 0.62;
  const xs: number[] = [face.cx - face.gap / 2, face.cx + face.gap / 2];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = face.cy;
    ctx.save();
    ctx.translate(0, 5);
    ctx.beginPath();
    ctx.moveTo(x - arcW / 2, y + arcW * 0.18);
    ctx.quadraticCurveTo(x, y - arcW * 0.62, x + arcW / 2, y + arcW * 0.18);
    ctx.strokeStyle = YUYU_MONSTER_INK;
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x - arcW / 2, y + arcW * 0.18);
    ctx.quadraticCurveTo(x, y - arcW * 0.62, x + arcW / 2, y + arcW * 0.18);
    ctx.strokeStyle = YUYU_MONSTER_EYE_WHITE;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }
}

/** Draws plush spiral eyes (matches desktop blob.tsx Spiral). */
function paintBlobDizzyEyes(ctx: CanvasRenderingContext2D, face: BlobFaceSpec): void {
  const w = face.gap * 0.46;
  const r = w * 1.1;
  const xs: number[] = [face.cx - face.gap / 2, face.cx + face.gap / 2];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = face.cy;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r * 1.08, 0, Math.PI * 2);
    ctx.fillStyle = YUYU_MONSTER_EYE_WHITE;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 1; s <= 26; s++) {
      const a = s * 0.62;
      const rr = (r * s) / 26;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.strokeStyle = YUYU_MONSTER_INK;
    ctx.lineWidth = r * 0.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * A light on the edge of a busy Bot's tile, in the Bot's own color with its tail behind it: the one
 * that runs round it on the desktop (.kbf-busy in monster.css). The tile clips its outer corners.
 */
function paintWorkLight(ctx: CanvasRenderingContext2D, side: number, width: number, palette: BotAvatarPalette): void {
  const near = width;
  const far = side - width;
  const r = Math.max(1, side * TILE_RADIUS_RATIO - width);
  const dim = botAvatarSwatchTint(palette, 0.2);
  const light = ctx.createConicGradient(-Math.PI / 2, side / 2, side / 2);
  light.addColorStop(0, dim);
  light.addColorStop(0.3, dim);
  light.addColorStop(0.97, botAvatarSwatchColor(palette));
  light.addColorStop(1, dim);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, side, side);
  ctx.moveTo(near + r, near);
  ctx.arcTo(far, near, far, far, r);
  ctx.arcTo(far, far, near, far, r);
  ctx.arcTo(near, far, near, near, r);
  ctx.arcTo(near, near, far, near, r);
  ctx.closePath();
  ctx.fillStyle = light;
  ctx.fill('evenodd');
  ctx.restore();
}

function drawVectorZ(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  alpha: number,
): void {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + size, y);
  ctx.lineTo(x, y + size);
  ctx.lineTo(x + size, y + size);
  ctx.stroke();
  ctx.restore();
}

/** Draws a single heart matching desktop's heart path inside the canvas pixel bounds. */
function paintHeartCanvas(ctx: CanvasRenderingContext2D, color: string): void {
  const w = ctx.width;
  const h = ctx.height;
  ctx.resetTransform();
  ctx.clearRect(0, 0, w, h);
  if (w <= 0 || h <= 0) return;
  ctx.save();
  // Desktop heart SVG viewBox is "-8.5 -1.5 17 16".
  ctx.scale(w / 17, h / 16);
  ctx.translate(8.5, 1.5);
  ctx.beginPath();
  ctx.moveTo(0, 3);
  ctx.bezierCurveTo(-3, -1, -8, 0, -8, 4);
  ctx.bezierCurveTo(-8, 8, -3, 11, 0, 14);
  ctx.bezierCurveTo(3, 11, 8, 8, 8, 4);
  ctx.bezierCurveTo(8, 0, 3, -1, 0, 3);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** Single confetti chip or floating heart, animated strictly via compositor transform and opacity. */
@Component
struct AvatarParticlePiece {
  @Prop spec: AvatarParticleSpec;
  @Prop avatarSize: number = 44;
  @State tx: number = 0;
  @State ty: number = 0;
  @State rot: number = 0;
  @State sc: number = 0.6;
  @State alpha: number = 1;

  private heartSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private heartCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.heartSettings, LengthMetricsUnit.PX);
  private launched: boolean = false;

  aboutToAppear(): void {
    this.sc = this.spec.fromScale;
    this.alpha = 1;
  }

  private launch(): void {
    if (this.launched) return;
    this.launched = true;
    const curve: Curve | ICurve = this.spec.kind === 'heart'
      ? Curve.EaseOut
      : toArkCurve(AVATAR_CONFETTI_CURVE);
    this.getUIContext().animateTo({
      duration: this.spec.durationMs,
      curve: curve,
    }, (): void => {
      this.tx = this.spec.dx;
      this.ty = this.spec.dy;
      this.rot = this.spec.spinDeg;
      this.sc = this.spec.toScale;
      this.alpha = 0;
    });
  }

  build() {
    Stack() {
      if (this.spec.kind === 'heart') {
        Canvas(this.heartCtx)
          .width(this.spec.width)
          .height(this.spec.height)
          .onReady((): void => {
            paintHeartCanvas(this.heartCtx, this.spec.color);
          });
      } else {
        Column()
          .width(this.spec.width)
          .height(this.spec.height)
          .borderRadius(this.spec.round ? this.spec.width / 2 : 1)
          .backgroundColor(this.spec.color);
      }
    }
    .width(this.spec.width)
    .height(this.spec.height)
    .position({
      x: this.spec.startXRatio * this.avatarSize - this.spec.width / 2,
      y: this.spec.startYRatio * this.avatarSize - this.spec.height / 2,
    })
    .translate({ x: this.tx, y: this.ty })
    .rotate({ z: 1, angle: this.rot, centerX: '50%', centerY: '50%' })
    .scale({ x: this.sc, y: this.sc, centerX: '50%', centerY: '50%' })
    .opacity(this.alpha)
    .hitTestBehavior(HitTestMode.None)
    .accessibilityLevel('no')
    .onAppear((): void => this.launch());
  }
}

/**
 * A preset's figure, filling its tile. The figure moves on a nested reaction/loop stack of its own;
 * what floats beside it rides along with the reaction on another canvas, where a corner mark holds still.
 */
@Component
export struct BotFigureCanvas {
  @Prop @Watch('onVisualChange') preset: string = 'fox';
  /** The set it is drawn in, as botAvatarDrawnSet names it. */
  @Prop @Watch('onSetChange') figureSet: string = 'geo';
  /** What a monster wears, as botAvatarDrawnOutfit names it. */
  @Prop @Watch('onVisualChange') outfit: string = 'none';
  @Prop @Watch('onPaletteChange') paletteKey: BotAvatarPalette = 'fox';
  /** Tile size in vp; pass 0 to auto-fit the Canvas container bounds (e.g. picker grid). */
  @Prop @Watch('onModeChange') avatarSize: number = 44;
  @Prop @Watch('onStatusChange') status: BotStatus | '' = '';
  @Prop isDark: boolean = false;
  @Prop @Watch('onVisualChange') ground: string = '#FFFFFF';
  @Prop @Watch('onVisualChange') attDotColor: string = '#FA5615';
  @Prop @Watch('onVisualChange') successColor: string = '#2E7550';
  @Prop @Watch('onVisualChange') mutedInkColor: string = '#98989B';
  @Prop @Watch('onModeChange') showMarks: boolean = true;
  @Prop @Watch('onModeChange') quiet: boolean = false;
  @Prop @Watch('onModeChange') listItem: boolean = false;
  @Prop @Watch('onModeChange') interactive: boolean = false;
  @Prop @Watch('onModeChange') reduceMotion: boolean = false;
  /** Main tab index owning this avatar (0 = Home, 1 = Bots), or -1 when not inside a tab. */
  @Prop @Watch('onVisibilityChange') ownerTab: number = -1;
  @StorageProp(BOT_AVATAR_ACTIVE_TAB_KEY) @Watch('onVisibilityChange') activeTab: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onVisibilityChange') hostForeground: boolean = true;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) @Watch('onModeChange') systemReduceMotion: boolean = false;
  onBurst: (kind: AvatarParticleKind) => void = () => {};
  onClearParticles: () => void = () => {};

  /** Ambient loop transforms (percentage of tile height + foot-anchored squash/stretch). */
  @State loopY: number = 0;
  @State loopScaleX: number = 1;
  @State loopScaleY: number = 1;
  /** One-shot transition and reaction transforms (interruptible, never queued). */
  @State rxY: number = 0;
  @State rxRotate: number = 0;
  @State rxScaleX: number = 1;
  @State rxScaleY: number = 1;
  @State fade: number = 1;

  private bodySettings: RenderingContextSettings = new RenderingContextSettings(true);
  private bodyCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.bodySettings, LengthMetricsUnit.PX);
  private besideSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private besideCtx: CanvasRenderingContext2D =
    new CanvasRenderingContext2D(this.besideSettings, LengthMetricsUnit.PX);
  private pendingFelt: string = '';
  private bodyReady: boolean = false;
  private besideReady: boolean = false;
  private alive: boolean = true;
  private areaVisible: boolean = false;
  private measured: number = 0;
  private lastStatus: BotStatus | '' = '';
  private currentState: FigureState = 'idle';
  private activeMood: FigureMood | null = null;
  private blinkScaleY: number = 1;
  private blinkAnimTimer: number = -1;
  private renderGazeX: number = 0;
  private renderGazeY: number = 0;
  /** 1 while the eyes look at something, 0 when the pupils are back where they rest. */
  private renderLook: number = 0;
  private gazeAnimTimer: number = -1;
  private doneTimer: number = -1;
  private askTimer: number = -1;
  private activeLoop: AvatarLoopKind = '';
  private activeLoopRepeat: AvatarLoopRepeat = 'none';
  private loopGen: number = 0;
  private rxGen: number = 0;
  private controller: AvatarMotionController | null = null;
  private touchActiveId: number = -1;
  private touchStartX: number = 0;
  private touchStartY: number = 0;
  private touchStartWindowX: number = 0;
  private touchStartWindowY: number = 0;
  private touchMovedPastSlop: boolean = false;
  private hasGlobalPos: boolean = false;
  private lastGlobalX: number = 0;
  private lastGlobalY: number = 0;
  private lastAreaShiftAt: number = 0;

  aboutToAppear(): void {
    this.lastStatus = this.status;
    this.currentState = botStatusToFigureState(this.status);
    const timers: AvatarPressTimers = {
      setTimeout: (run: () => void, ms: number): number => setTimeout(run, ms),
      clearTimeout: (id: number): void => clearTimeout(id),
      setInterval: (run: () => void, ms: number): number => setInterval(run, ms),
      clearInterval: (id: number): void => clearInterval(id),
    };
    this.controller = new AvatarMotionController(
      this.buildPolicy(),
      {
        onMove: (move: AvatarMove, token: number): void => this.playMove(move, token),
        onStopMove: (): void => this.stopRx(),
        onMood: (mood: FigureMood | null): void => {
          this.activeMood = mood;
          this.redraw();
        },
        onBurst: (kind: AvatarParticleKind): void => {
          if (this.alive) this.onBurst(kind);
        },
        onGaze: (gx: number, gy: number): void => {
          this.animateGazeTo(gx, gy);
        },
        onBlink: (active: boolean): void => {
          if (active) this.startBlinkGlide(false);
          else this.stopBlinkGlide();
        },
        onSingleBlink: (active: boolean): void => {
          if (active) this.startBlinkGlide(true);
          else this.stopBlinkGlide();
        },
      },
      timers,
    );
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.loopGen++;
    this.rxGen++;
    this.stopDoneTimer();
    this.stopAskTimer();
    this.stopGazeGlide(true);
    this.stopBlinkGlide(true);
    this.controller?.dispose();
    this.controller = null;
  }

  private stopGazeGlide(silent: boolean = false): void {
    if (this.gazeAnimTimer >= 0) {
      clearInterval(this.gazeAnimTimer);
      this.gazeAnimTimer = -1;
    }
    if (silent) {
      this.renderGazeX = 0;
      this.renderGazeY = 0;
      this.renderLook = 0;
    }
  }

  private animateGazeTo(targetX: number, targetY: number): void {
    this.stopGazeGlide();
    if (!this.alive || this.effectiveReduceMotion() || !this.isMotionAllowed()) {
      this.stopGazeGlide(true);
      this.redraw();
      return;
    }
    const startX = this.renderGazeX;
    const startY = this.renderGazeY;
    const startLook = this.renderLook;
    // The controller sends the eyes home as 0, 0.
    const targetLook = targetX === 0 && targetY === 0 ? 0 : 1;
    if (startLook === targetLook && Math.abs(targetX - startX) < 0.001 && Math.abs(targetY - startY) < 0.001) {
      this.renderGazeX = targetX;
      this.renderGazeY = targetY;
      this.redraw();
      return;
    }
    const startedAt = Date.now();
    this.gazeAnimTimer = setInterval((): void => {
      if (!this.alive || this.effectiveReduceMotion() || !this.isMotionAllowed()) {
        this.stopGazeGlide(true);
        this.redraw();
        return;
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed >= AVATAR_GAZE_GLIDE_MS) {
        this.stopGazeGlide();
        this.renderGazeX = targetX;
        this.renderGazeY = targetY;
        this.renderLook = targetLook;
        this.redraw();
        return;
      }
      const k = easeOutCubic(elapsed / AVATAR_GAZE_GLIDE_MS);
      this.renderGazeX = startX + (targetX - startX) * k;
      this.renderGazeY = startY + (targetY - startY) * k;
      this.renderLook = startLook + (targetLook - startLook) * k;
      this.redraw();
    }, 16);
  }

  private stopBlinkGlide(silent: boolean = false): void {
    if (this.blinkAnimTimer >= 0) {
      clearInterval(this.blinkAnimTimer);
      this.blinkAnimTimer = -1;
    }
    const changed = this.blinkScaleY !== 1;
    this.blinkScaleY = 1;
    if (!silent && changed) this.redraw();
  }

  private startBlinkGlide(single: boolean): void {
    this.stopBlinkGlide(true);
    if (!this.alive || this.effectiveReduceMotion() || !this.isMotionAllowed()) return;
    const durationMs = single ? AVATAR_SINGLE_BLINK_MS : AVATAR_DOUBLE_BLINK_MS;
    const startedAt = Date.now();
    this.blinkAnimTimer = setInterval((): void => {
      if (!this.alive || this.effectiveReduceMotion() || !this.isMotionAllowed()) {
        this.stopBlinkGlide();
        return;
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed >= durationMs) {
        this.stopBlinkGlide();
        return;
      }
      this.blinkScaleY = single ? singleBlinkEyeScaleY(elapsed) : doubleBlinkEyeScaleY(elapsed);
      this.redraw();
    }, 16);
  }

  private effectiveReduceMotion(): boolean {
    return this.reduceMotion || this.systemReduceMotion;
  }

  private isTabActive(): boolean {
    return this.ownerTab < 0 || this.activeTab === this.ownerTab;
  }

  private isMotionAllowed(): boolean {
    return this.hostForeground && this.isTabActive() && this.areaVisible;
  }

  private sizeVp(): number {
    return this.avatarSize > 0 ? this.avatarSize : this.measured;
  }

  private buildPolicy(): AvatarMotionPolicyInput {
    return {
      sizeVp: this.sizeVp(),
      state: this.currentState,
      set: this.figureSet,
      quiet: this.quiet,
      listItem: this.listItem,
      interactive: this.interactive,
      reduceMotion: this.effectiveReduceMotion(),
      visible: this.isMotionAllowed(),
    };
  }

  private setAreaVisible(visible: boolean): void {
    if (this.areaVisible === visible) return;
    this.areaVisible = visible;
    this.onVisibilityChange();
  }

  onVisibilityChange(): void {
    if (!this.isMotionAllowed()) {
      this.onClearParticles();
      if (this.currentState === 'done') {
        // Out of sight the flourish is over.
        this.stopDoneTimer();
        this.currentState = botStatusToFigureState(this.lastStatus);
        this.redraw();
      }
    }
    this.syncMotionPolicy();
  }

  private stopDoneTimer(): void {
    if (this.doneTimer >= 0) {
      clearTimeout(this.doneTimer);
      this.doneTimer = -1;
    }
  }

  private stopAskTimer(): void {
    if (this.askTimer >= 0) {
      clearTimeout(this.askTimer);
      this.askTimer = -1;
    }
  }

  onStatusChange(): void {
    if (this.status === this.lastStatus) return;
    const wasRunning = this.lastStatus === 'running';
    this.lastStatus = this.status;
    this.stopDoneTimer();
    // Only finishing work plays the flourish, and only where it is seen.
    if (wasRunning && (this.status === 'idle' || this.status === '') && this.isMotionAllowed()) {
      this.currentState = 'done';
      this.doneTimer = setTimeout((): void => {
        this.doneTimer = -1;
        this.currentState = botStatusToFigureState(this.lastStatus);
        this.redraw();
        this.syncMotionPolicy();
      }, BOT_FIGURE_DONE_MS);
    } else {
      this.currentState = botStatusToFigureState(this.status);
    }
    this.redraw();
    this.syncMotionPolicy();
  }

  onSetChange(): void {
    this.redraw();
    this.syncMotionPolicy();
  }

  onModeChange(): void {
    if (this.effectiveReduceMotion() || this.quiet) {
      this.onClearParticles();
    }
    this.redraw();
    this.syncMotionPolicy();
  }

  onPaletteChange(): void {
    this.redraw(true);
  }

  onVisualChange(): void {
    this.redraw();
  }

  private syncMotionPolicy(): void {
    if (!this.alive || this.controller === null) return;
    const caps: AvatarMotionCapabilities = this.controller.updatePolicy(this.buildPolicy());
    let needsEyeRedraw = false;
    if (!caps.allowsIdleBehaviors) {
      if (this.renderLook !== 0) needsEyeRedraw = true;
      this.stopGazeGlide(true);
    }
    if (!caps.allowsIdleBehaviors && !caps.allowsPeriodicBlink) {
      if (this.blinkScaleY !== 1) needsEyeRedraw = true;
      this.stopBlinkGlide(true);
    }
    if (needsEyeRedraw) this.redraw();
    this.updateLoop(caps.loop, caps.loopRepeat);
  }

  private loopActive(gen: number): boolean {
    return this.alive && gen === this.loopGen;
  }

  /**
   * An endless loop that finishes while still active was cut short by the system (e.g. Developer
   * Options disabled animations), which snaps it to its target value; settle back to rest instead
   * of restarting from onFinish.
   */
  private settleLoopWhenEnded(gen: number): () => void {
    return (): void => {
      if (!this.loopActive(gen)) return;
      this.getUIContext().animateTo({ duration: 0 }, (): void => {
        this.loopY = 0;
        this.loopScaleX = 1;
        this.loopScaleY = 1;
      });
    };
  }

  private settleRxWhenEnded(gen: number): () => void {
    return (): void => {
      if (!this.alive || gen !== this.rxGen) return;
      this.getUIContext().animateTo({ duration: 0 }, (): void => {
        this.rxY = 0;
        this.rxRotate = 0;
        this.rxScaleX = 1;
        this.rxScaleY = 1;
      });
    };
  }

  private updateLoop(next: AvatarLoopKind, repeat: AvatarLoopRepeat): void {
    if (!this.alive || (next === this.activeLoop && repeat === this.activeLoopRepeat)) return;
    this.activeLoop = next;
    this.activeLoopRepeat = repeat;
    this.loopGen++;
    this.stopAskTimer();
    this.getUIContext().animateTo({ duration: 0 }, (): void => {
      this.loopY = 0;
      this.loopScaleX = 1;
      this.loopScaleY = 1;
    });
    if (next.length === 0 || repeat === 'none') return;
    const gen = this.loopGen;
    const delayMs = loopInitialDelayMs(next, Math.random());
    const infinite = repeat === 'infinite';
    if (next === 'geo-breathe') {
      this.startLoopCycle(gen, 1900, delayMs, 0, 1.014, 0.986, infinite);
    } else if (next === 'geo-bob') {
      this.startLoopCycle(gen, 340, delayMs, -0.016, 1, 1, infinite);
    } else if (next === 'geo-ask') {
      this.startAskLoop(gen, false, delayMs, infinite);
    } else if (next === 'blob-breathe') {
      this.startLoopCycle(gen, 1700, delayMs, 0, 1.032, 0.968, infinite);
    } else if (next === 'blob-bob') {
      this.startLoopCycle(gen, 450, delayMs, -0.013, 1.018, 0.982, infinite);
    } else if (next === 'blob-ask') {
      this.startAskLoop(gen, true, delayMs, infinite);
    } else if (next === 'blob-sleep') {
      this.startLoopCycle(gen, 2400, delayMs, 0, 1.028, 0.972, infinite);
    } else if (next === 'blob-float') {
      this.startLoopCycle(gen, 1200, delayMs, -0.01, 1, 1, infinite);
    }
  }

  private startLoopCycle(
    gen: number,
    halfDurationMs: number,
    delayMs: number,
    targetY: number,
    targetScaleX: number,
    targetScaleY: number,
    infinite: boolean,
  ): void {
    if (!infinite) {
      // List / nav avatars play a single staggered cycle and settle cleanly at rest.
      const frames: KeyframeState[] = [
        {
          duration: halfDurationMs,
          curve: Curve.EaseInOut,
          event: (): void => {
            this.loopY = targetY;
            this.loopScaleX = targetScaleX;
            this.loopScaleY = targetScaleY;
          },
        },
        {
          duration: halfDurationMs,
          curve: Curve.EaseInOut,
          event: (): void => {
            this.loopY = 0;
            this.loopScaleX = 1;
            this.loopScaleY = 1;
          },
        },
      ];
      this.getUIContext().keyframeAnimateTo({ delay: delayMs, iterations: 1 }, frames);
      return;
    }
    this.getUIContext().animateTo({
      duration: halfDurationMs,
      delay: delayMs,
      curve: Curve.EaseInOut,
      iterations: -1,
      playMode: PlayMode.Alternate,
      onFinish: this.settleLoopWhenEnded(gen),
    }, (): void => {
      this.loopY = targetY;
      this.loopScaleX = targetScaleX;
      this.loopScaleY = targetScaleY;
    });
  }

  // Periodic needs hop uses setTimeout between bursts so onFinish never loops synchronously when
  // system transition animations are disabled. In lists (infinite = false) it plays one burst only.
  private startAskLoop(gen: number, soft: boolean, delayMs: number, infinite: boolean): void {
    if (!this.loopActive(gen)) return;
    const keyframes: KeyframeState[] = soft
      ? [
          {
            duration: 150,
            curve: Curve.FastOutSlowIn,
            event: (): void => {
              this.loopY = -0.036;
              this.loopScaleX = 0.96;
              this.loopScaleY = 1.05;
            },
          },
          {
            duration: 150,
            curve: Curve.FastOutSlowIn,
            event: (): void => {
              this.loopY = 0;
              this.loopScaleX = 1.07;
              this.loopScaleY = 0.93;
            },
          },
          {
            duration: 120,
            curve: Curve.EaseOut,
            event: (): void => {
              this.loopY = 0;
              this.loopScaleX = 0.98;
              this.loopScaleY = 1.02;
            },
          },
          {
            duration: 120,
            curve: Curve.EaseOut,
            event: (): void => {
              this.loopY = 0;
              this.loopScaleX = 1;
              this.loopScaleY = 1;
            },
          },
        ]
      : [
          {
            duration: 120,
            curve: Curve.FastOutSlowIn,
            event: (): void => {
              this.loopY = -0.04;
              this.loopScaleX = 0.98;
              this.loopScaleY = 1.03;
            },
          },
          {
            duration: 120,
            curve: Curve.FastOutSlowIn,
            event: (): void => {
              this.loopY = 0;
              this.loopScaleX = 1.03;
              this.loopScaleY = 0.97;
            },
          },
          {
            duration: 90,
            curve: Curve.EaseOut,
            event: (): void => {
              this.loopY = -0.02;
              this.loopScaleX = 1;
              this.loopScaleY = 1;
            },
          },
          {
            duration: 90,
            curve: Curve.EaseOut,
            event: (): void => {
              this.loopY = 0;
              this.loopScaleX = 1;
              this.loopScaleY = 1;
            },
          },
        ];
    const restMs = soft ? 2460 : 2580;
    this.getUIContext().keyframeAnimateTo({
      delay: delayMs,
      iterations: 1,
      onFinish: (): void => {
        if (!infinite || !this.loopActive(gen)) return;
        this.askTimer = setTimeout((): void => {
          this.askTimer = -1;
          if (this.loopActive(gen)) this.startAskLoop(gen, soft, 0, true);
        }, restMs);
      },
    }, keyframes);
  }

  private stopRx(): void {
    this.rxGen++;
    if (!this.alive) return;
    this.getUIContext().animateTo({ duration: 0 }, (): void => {
      this.rxY = 0;
      this.rxRotate = 0;
      this.rxScaleX = 1;
      this.rxScaleY = 1;
    });
  }

  private playMove(move: AvatarMove, token: number): void {
    if (!this.alive) return;
    this.rxGen++;
    const gen = this.rxGen;
    const ui = this.getUIContext();
    ui.animateTo({ duration: 0 }, (): void => {
      this.rxY = 0;
      this.rxRotate = 0;
      this.rxScaleX = 1;
      this.rxScaleY = 1;
    });
    if (move === 'pet') {
      const petPlan = buildAvatarPetPulsePlan(this.figureSet);
      ui.animateTo({
        duration: petPlan.halfDurationMs,
        curve: toArkCurve(petPlan.curve),
        iterations: -1,
        playMode: PlayMode.Alternate,
        onFinish: this.settleRxWhenEnded(gen),
      }, (): void => {
        this.rxScaleX = petPlan.scaleX;
        this.rxScaleY = petPlan.scaleY;
      });
      return;
    }
    const plan = buildAvatarMovePlan(move, this.figureSet);
    if (plan === null || plan.keyframes.length === 0) return;
    const curve = toArkCurve(plan.curve);
    const keyframes: KeyframeState[] = plan.keyframes.map((kf: AvatarMoveKeyframe): KeyframeState => ({
      duration: kf.durationMs,
      curve: curve,
      event: (): void => {
        this.rxY = kf.translateYRatio;
        this.rxRotate = kf.rotateDeg;
        this.rxScaleX = kf.scaleX;
        this.rxScaleY = kf.scaleY;
      },
    }));
    const resetRotation = plan.resetRotationOnFinish;
    ui.keyframeAnimateTo({
      iterations: 1,
      onFinish: (): void => {
        if (!this.alive || gen !== this.rxGen) return;
        if (resetRotation) {
          ui.animateTo({ duration: 0 }, (): void => {
            this.rxRotate = 0;
          });
        }
        this.controller?.finishMove(token);
      },
    }, keyframes);
  }

  private exceededTouchSlop(touch: TouchObject): boolean {
    const dx = touch.x - this.touchStartX;
    const dy = touch.y - this.touchStartY;
    const wdx = touch.windowX - this.touchStartWindowX;
    const wdy = touch.windowY - this.touchStartWindowY;
    const limitSq = AVATAR_TOUCH_SLOP_VP * AVATAR_TOUCH_SLOP_VP;
    return dx * dx + dy * dy > limitSq || wdx * wdx + wdy * wdy > limitSq;
  }

  /** Touch observer for hero avatars. Never stops propagation so parent scrolling/clicks remain intact. */
  private handleTouch(event: TouchEvent): void {
    const controller = this.controller;
    if (!this.interactive || controller === null) return;
    const changed = event.changedTouches.length > 0
      ? event.changedTouches[0]
      : (event.touches.length > 0 ? event.touches[0] : undefined);
    if (changed === undefined) return;
    if (event.type === TouchType.Down) {
      if (this.touchActiveId >= 0) return;
      this.touchActiveId = changed.id;
      this.touchStartX = changed.x;
      this.touchStartY = changed.y;
      this.touchStartWindowX = changed.windowX;
      this.touchStartWindowY = changed.windowY;
      // Ignore a touch-down that arrests an active scroll fling.
      if (shouldIgnoreAvatarTouchDown(Date.now(), this.lastAreaShiftAt)) {
        this.touchMovedPastSlop = true;
        return;
      }
      this.touchMovedPastSlop = false;
      controller.pressDown();
    } else if (event.type === TouchType.Move) {
      if (changed.id !== this.touchActiveId || this.touchMovedPastSlop) return;
      if (this.exceededTouchSlop(changed)) {
        this.touchMovedPastSlop = true;
        controller.pressCancel();
      }
    } else if (event.type === TouchType.Up) {
      if (changed.id !== this.touchActiveId) return;
      const moved = this.touchMovedPastSlop || this.exceededTouchSlop(changed);
      this.touchActiveId = -1;
      this.touchMovedPastSlop = false;
      controller.pressUp(Date.now(), moved);
    } else if (event.type === TouchType.Cancel) {
      if (changed.id !== this.touchActiveId && this.touchActiveId >= 0) return;
      this.touchActiveId = -1;
      this.touchMovedPastSlop = false;
      controller.pressCancel();
    }
  }

  /** Geometric monsters show the mark from 28 vp up; plush blobs only at 28..30 vp before their props take over. */
  private marksSize(): boolean {
    return this.showMarks && botAvatarShowsCornerMark(this.figureSet, this.sizeVp(), this.quiet);
  }

  private marksShown(): boolean {
    return this.marksSize() && this.currentState !== 'idle';
  }

  /** Whether the tile's edge says the Bot is at work, in either set, in place of a mark or the props. */
  private lightShown(): boolean {
    return this.status === 'running' && !this.quiet && this.sizeVp() >= 28;
  }

  /** A mark and the light hold still, while what floats beside a plush blob moves with it. */
  private besideStill(): boolean {
    return this.marksSize() || this.lightShown();
  }

  private paintMark(ctx: CanvasRenderingContext2D, sizePx: number): void {
    const left = sizePx * 0.075;
    const top = sizePx * 0.075;
    const w = sizePx * 0.19;
    const mx = left + w / 2;
    const my = top + w / 2;

    ctx.save();
    if (this.currentState === 'needs') {
      ctx.beginPath();
      ctx.arc(mx, my, w * 0.45, 0, Math.PI * 2);
      ctx.strokeStyle = this.ground;
      ctx.lineWidth = Math.max(1.2, w * 0.14);
      ctx.stroke();
      ctx.fillStyle = this.attDotColor;
      ctx.fill();

      ctx.strokeStyle = YUYU_MONSTER_EYE_WHITE;
      ctx.lineWidth = Math.max(1.2, w * 0.13);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(mx, my - w * 0.22);
      ctx.lineTo(mx, my + w * 0.055);
      ctx.stroke();

      ctx.fillStyle = YUYU_MONSTER_EYE_WHITE;
      ctx.beginPath();
      ctx.arc(mx, my + w * 0.22, Math.max(0.9, w * 0.068), 0, Math.PI * 2);
      ctx.fill();
    } else if (this.currentState === 'done') {
      ctx.beginPath();
      ctx.arc(mx, my, w * 0.45, 0, Math.PI * 2);
      ctx.strokeStyle = this.ground;
      ctx.lineWidth = Math.max(1.2, w * 0.14);
      ctx.stroke();
      ctx.fillStyle = this.successColor;
      ctx.fill();

      ctx.strokeStyle = YUYU_MONSTER_EYE_WHITE;
      ctx.lineWidth = Math.max(1.2, w * 0.13);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(mx - w * 0.2, my + w * 0.02);
      ctx.lineTo(mx - w * 0.06, my + w * 0.16);
      ctx.lineTo(mx + w * 0.21, my - w * 0.13);
      ctx.stroke();
    } else if (this.currentState === 'paused') {
      drawVectorZ(ctx, left, top + w * 0.4, w * 0.48, this.mutedInkColor, 0.85);
      drawVectorZ(ctx, left + w * 0.45, top, w * 0.36, this.mutedInkColor, 0.65);
    }
    ctx.restore();
  }

  private paintBodyLayers(
    ctx: CanvasRenderingContext2D,
    paint: FigurePaint,
    figure: BotFigure,
    animal: string,
  ): void {
    const layers = figure.body;
    const isBlob = this.figureSet === 'blob';
    const geoEyes = isBlob ? [] : geoEyesForPreset(animal);
    const dizzyMouth = (!isBlob && this.activeMood === 'dizzy') ? geoDizzyMouthForPreset(animal) : null;
    const blobFace = isBlob ? blobFaceForPreset(animal) : null;
    let bodyLayerIdx = -1;
    if (dizzyMouth !== null) {
      for (let k = 1; k < layers.length; k++) {
        if (isGeoOpenEyeLayer(layers[k])) {
          bodyLayerIdx = k - 1;
          break;
        }
      }
    }
    let openEyeIndex = 0;
    const isBlinking = this.activeMood === null && this.blinkScaleY < 0.999;
    const hasGaze = this.activeMood === null && this.renderLook > 0.001;
    const blobDynamicEyes = this.currentState === 'idle' || this.currentState === 'working';

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (dizzyMouth !== null && i === bodyLayerIdx) {
        const keep = Math.max(0, layer.length - dizzyMouth.dropIdleOps);
        for (let j = 0; j < keep; j++) paintOp(ctx, paint, layer[j]);
        paintGeoDizzyMouth(ctx, dizzyMouth);
        continue;
      }
      if (isBlob && blobFace !== null && i === 2) {
        if (this.activeMood === 'happy') {
          paintBlobHappyEyes(ctx, blobFace);
          continue;
        }
        if (this.activeMood === 'dizzy') {
          paintBlobDizzyEyes(ctx, blobFace);
          continue;
        }
        if (this.activeMood === null && blobDynamicEyes && (isBlinking || hasGaze)) {
          ctx.save();
          if (isBlinking) {
            ctx.translate(blobFace.cx, blobFace.cy);
            ctx.scale(1, this.blinkScaleY);
            ctx.translate(-blobFace.cx, -blobFace.cy);
          }
          if (hasGaze) {
            const pr = this.currentState === 'working' ? blobFace.gap * 0.08 : blobFace.gap * 0.13;
            ctx.translate(this.renderGazeX * pr, this.renderGazeY * pr);
          }
          for (let j = 0; j < layer.length; j++) paintOp(ctx, paint, layer[j]);
          ctx.restore();
          continue;
        }
      } else if (!isBlob && isGeoOpenEyeLayer(layer)) {
        const eye = openEyeIndex < geoEyes.length ? geoEyes[openEyeIndex] : undefined;
        openEyeIndex++;
        if (eye !== undefined) {
          if (this.activeMood === 'dizzy') {
            paintGeoDizzyEye(ctx, paint, layer[0], eye);
            continue;
          }
          if (isBlinking || hasGaze) {
            ctx.save();
            if (isBlinking) {
              ctx.translate(eye.x, eye.y);
              ctx.scale(1, this.blinkScaleY);
              ctx.translate(-eye.x, -eye.y);
            }
            paintOp(ctx, paint, layer[0]);
            const shift = hasGaze
              ? geoPupilShift(eye, this.currentState, this.renderGazeX, this.renderGazeY, this.renderLook)
              : [0, 0];
            // The pupil and its light move; the lid over a working eye stays.
            paintOpWithShift(ctx, paint, layer[1], shift[0], shift[1]);
            paintOpWithShift(ctx, paint, layer[2], shift[0], shift[1]);
            for (let j = 3; j < layer.length; j++) paintOp(ctx, paint, layer[j]);
            ctx.restore();
            continue;
          }
        }
      }
      for (let j = 0; j < layer.length; j++) {
        paintOp(ctx, paint, layer[j]);
      }
    }
  }

  private paintLayers(
    ctx: CanvasRenderingContext2D,
    paint: FigurePaint | null,
    figure: BotFigure | null,
    animal: string,
    body: boolean,
  ): void {
    const w = ctx.width;
    const h = ctx.height;
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    const side = Math.min(w, h);
    if (side <= 0) return;
    ctx.save();
    ctx.translate((w - side) / 2, (h - side) / 2);
    if (paint !== null && figure !== null) {
      // While a reaction face (surprised/dizzy/happy) overrides the figure, hide the substitute
      // state's beside props (e.g. '!' from needs or stars from unread).
      const layers = body ? figure.body : (this.activeMood === null && !this.lightShown() ? figure.beside : []);
      if (layers.length > 0) {
        const k = side / figure.side;
        ctx.save();
        ctx.scale(k, k);
        ctx.translate(-figure.x, -figure.y);
        if (body) {
          this.paintBodyLayers(ctx, paint, figure, animal);
        } else {
          for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            for (let j = 0; j < layer.length; j++) {
              paintOp(ctx, paint, layer[j]);
            }
          }
        }
        ctx.restore();
      }
    }
    if (!body && this.lightShown()) {
      paintWorkLight(ctx, side, side * Math.max(0.036, 1.5 / this.sizeVp()), this.paletteKey);
    } else if (!body && this.marksShown()) {
      this.paintMark(ctx, side);
    }
    ctx.restore();
  }

  redraw(paletteOnly: boolean = false): void {
    if (!this.alive || (!this.bodyReady && !this.besideReady)) return;
    const context = this.getUIContext().getHostContext() as common.Context | undefined;
    const library = botFigureLibrary(context);
    const animal = resolveBotAvatarPreset(this.preset);
    const size = this.sizeVp();
    const drawnState = figureStateForMood(this.currentState, this.activeMood);
    // Up to 30 vp the desktop draws only the face.
    const figure = library === null
      ? null
      : library.figure(this.figureSet, animal, drawnState, this.outfit, size > 0 && size <= 30);
    // A paused Bot stays faded while it reacts.
    const resting = library === null || this.activeMood === null
      ? figure
      : library.figure(this.figureSet, animal, this.currentState, this.outfit, size > 0 && size <= 30);
    const fade = resting === null ? 1 : resting.fade;
    if (this.fade !== fade) this.fade = fade;
    let felt: FeltImages | undefined = undefined;
    if (figure !== null && figure.felt) {
      felt = feltCache.get(animal);
      if (felt === undefined && context !== undefined && this.pendingFelt !== animal) {
        // A palette change during decoding only needs the latest color when the mask arrives.
        this.pendingFelt = animal;
        loadFelt(context, animal).then((ready: boolean): void => {
          if (this.pendingFelt !== animal) return;
          this.pendingFelt = '';
          if (ready && this.alive && this.figureSet === 'blob' && resolveBotAvatarPreset(this.preset) === animal) {
            this.redraw();
          }
        });
      }
    }
    const canPaintFigure = figure !== null && shouldPaintFigureLayers(figure.felt, felt !== undefined);
    const drawnFigure = canPaintFigure ? figure : null;
    const paint = library === null ? null : new FigurePaint(library, this.paletteKey, this.mutedInkColor, felt);
    if (this.bodyReady) this.paintLayers(this.bodyCtx, paint, drawnFigure, animal, true);
    // A palette change cannot add marks or layers to a character that has none.
    if (this.besideReady && (!paletteOnly || this.marksShown() || (drawnFigure !== null && drawnFigure.beside.length > 0))) {
      this.paintLayers(this.besideCtx, paint, drawnFigure, animal, false);
    }
  }

  build() {
    Stack() {
      Stack() {
        Canvas(this.bodyCtx)
          .width('100%')
          .height('100%')
          .translate({ y: this.loopY * this.sizeVp() })
          .scale({ x: this.loopScaleX, y: this.loopScaleY, centerX: '50%', centerY: '92%' })
          .opacity(this.fade)
          .onReady((): void => {
            this.bodyReady = true;
            this.redraw();
          });
      }
      .width('100%')
      .height('100%')
      .translate({ y: this.rxY * this.sizeVp() })
      .rotate({ z: 1, angle: this.rxRotate, centerX: '50%', centerY: '52%' })
      .scale({ x: this.rxScaleX, y: this.rxScaleY, centerX: '50%', centerY: '92%' });

      Canvas(this.besideCtx)
        .width('100%')
        .height('100%')
        .translate({ y: this.besideStill() ? 0 : this.rxY * this.sizeVp() })
        .rotate({ z: 1, angle: this.besideStill() ? 0 : this.rxRotate, centerX: '50%', centerY: '52%' })
        .scale({
          x: this.besideStill() ? 1 : this.rxScaleX,
          y: this.besideStill() ? 1 : this.rxScaleY,
          centerX: '50%',
          centerY: '92%',
        })
        .onReady((): void => {
          this.besideReady = true;
          this.redraw();
        });

      if (this.interactive) {
        Column()
          .width('100%')
          .height('100%')
          .hitTestBehavior(HitTestMode.Transparent)
          .onTouch((event: TouchEvent): void => this.handleTouch(event));
      }
    }
    .width(this.avatarSize > 0 ? this.avatarSize : '100%')
    .height(this.avatarSize > 0 ? this.avatarSize : '100%')
    .backgroundColor(botAvatarTileBg(this.paletteKey, this.isDark))
    .onAreaChange((_oldArea: Area, newArea: Area): void => {
      const gx = Number(newArea.globalPosition.x);
      const gy = Number(newArea.globalPosition.y);
      if (Number.isFinite(gx) && Number.isFinite(gy)) {
        if (this.hasGlobalPos && (Math.abs(gx - this.lastGlobalX) > 1 || Math.abs(gy - this.lastGlobalY) > 1)) {
          this.lastAreaShiftAt = Date.now();
        }
        this.lastGlobalX = gx;
        this.lastGlobalY = gy;
        this.hasGlobalPos = true;
      }
      const nextWidth = Number(newArea.width);
      if (nextWidth !== this.measured) {
        this.measured = nextWidth;
        this.redraw();
        this.syncMotionPolicy();
      }
    })
    .onVisibleAreaChange([0], (isExpanding: boolean, currentRatio: number): void => {
      this.setAreaVisible(currentRatio > 0 || isExpanding);
    })
    .accessibilityLevel('no');
  }
}

@Component
export struct BotAvatarView {
  @StorageProp(BOT_AVATAR_REV_KEY) private botAvatarRev: number = 0;
  @Prop avatar: BotAvatar;
  @Prop avatarSize: number = 44;
  @Prop status: BotStatus | '' = '';
  @Prop fallbackName: string = '';
  @Prop ground: string = '#FFFFFF';
  @Prop showReadyDot: boolean = false;
  @Prop botHostId: string = '';
  @Prop botId: string = '';
  @Prop botUpdatedAt: number = 0;
  @Prop customImageUrl: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop @Watch('onParticlePolicyChange') quiet: boolean = false;
  @Prop @Watch('onParticlePolicyChange') listItem: boolean = false;
  @Prop interactive: boolean = false;
  @Prop @Watch('onParticlePolicyChange') reduceMotion: boolean = false;
  @Prop ownerTab: number = -1;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) @Watch('onParticlePolicyChange') systemReduceMotion: boolean = false;
  @State particles: AvatarParticleSpec[] = [];

  private viewAlive: boolean = true;
  private nextParticleId: number = 1;
  private particleTimers: Set<number> = new Set<number>();

  aboutToDisappear(): void {
    this.viewAlive = false;
    this.clearParticles();
  }

  onParticlePolicyChange(): void {
    if (this.quiet || this.listItem || this.reduceMotion || this.systemReduceMotion) {
      this.clearParticles();
    }
  }

  private clearParticles(): void {
    this.particleTimers.forEach((id: number): void => clearTimeout(id));
    this.particleTimers.clear();
    if (this.particles.length > 0) this.particles = [];
  }

  private spawnBurst(kind: AvatarParticleKind): void {
    if (!this.viewAlive || this.quiet || this.listItem || this.reduceMotion || this.systemReduceMotion) return;
    if (this.avatarSize < AVATAR_MIN_PARTICLE_SIZE_VP) return;
    const batch = buildAvatarParticles(kind, this.avatarSize, this.nextParticleId);
    if (batch.length === 0) return;
    this.nextParticleId += batch.length;
    const combined = this.particles.concat(batch);
    this.particles = combined.length > MAX_ACTIVE_PARTICLES
      ? combined.slice(combined.length - MAX_ACTIVE_PARTICLES)
      : combined;
    const minId = batch[0].id;
    const maxId = batch[batch.length - 1].id;
    const timer = setTimeout((): void => {
      this.particleTimers.delete(timer);
      if (!this.viewAlive) return;
      this.particles = this.particles.filter((p: AvatarParticleSpec): boolean => p.id < minId || p.id > maxId);
    }, AVATAR_PARTICLE_LIFETIME_MS);
    this.particleTimers.add(timer);
  }

  private radius(): number {
    return Math.max(4, this.avatarSize * TILE_RADIUS_RATIO);
  }

  private paletteKey(): BotAvatarPalette {
    return this.avatar.palette ?? 'fox';
  }

  /** The color behind it. A picture that fills its tile gets the plain one. */
  private tilePalette(): BotAvatarPalette {
    const plain = this.avatar.kind === 'image' ||
      (this.avatar.kind === 'pack' && this.avatar.pack?.mode !== 'tinted');
    return plain ? 'slate' : this.paletteKey();
  }

  private initials(): string {
    const raw = (this.avatar.kind === 'monogram' ? (this.avatar.text ?? '') : '').trim();
    if (raw.length > 0) return raw.slice(0, 2).toUpperCase();
    const fallback = this.fallbackName.trim();
    return fallback.length > 0 ? fallback.slice(0, 1).toUpperCase() : 'B';
  }

  private isPreset(): boolean {
    return this.avatar.kind === 'preset';
  }

  private resolvedCustomDisplay(): BotAvatarDisplay<image.PixelMap> {
    if (this.botAvatarRev < 0) {
      const fb: BotAvatarDisplay<image.PixelMap> = { kind: 'fallback', image: undefined, stale: false };
      return fb;
    }
    if (this.botHostId.trim().length > 0 && this.botId.trim().length > 0) {
      if (this.avatar.kind === 'pack') {
        return botAvatarImageStore.resolvePack(this.botHostId, this.botId,
          botPackPicture(this.avatar, this.status), this.avatar.file ?? '', this.botUpdatedAt);
      }
      return botAvatarImageStore.resolve(this.botHostId, this.botId, this.avatar.file ?? '', this.botUpdatedAt);
    }
    if (this.customImageUrl.trim().length > 0) {
      return botAvatarImageStore.resolveInlineDataUrl(this.customImageUrl);
    }
    const fb: BotAvatarDisplay<image.PixelMap> = { kind: 'fallback', image: undefined, stale: false };
    return fb;
  }

  private readyCustomImage(): image.PixelMap | string | undefined {
    if (!isPictureAvatar(this.avatar)) return undefined;
    const display = this.resolvedCustomDisplay();
    if (display.kind === 'ready') return display.image;
    // The saved still is available before the native decoder finishes warming up.
    if (display.kind === 'loading' && this.botHostId.length > 0 && this.botId.length > 0 &&
      this.customImageUrl.startsWith('data:image/') && !this.customImageUrl.startsWith('data:image/svg')) {
      return this.customImageUrl;
    }
    return undefined;
  }

  private showCustomFallback(): boolean {
    if (!isPictureAvatar(this.avatar)) return false;
    return this.resolvedCustomDisplay().kind === 'fallback';
  }

  private usesCornerMark(): boolean {
    return this.isPreset() && !this.quiet && this.avatarSize >= 28;
  }

  private dotColor(): string {
    if (this.usesCornerMark()) {
      if (this.status === 'idle' && this.showReadyDot) return this.palette.online;
      return '';
    }
    if (this.status === 'needs_you') return this.palette.attDot;
    if (this.status === 'running') return this.palette.fox;
    if (this.status === 'paused') return this.palette.disabled;
    if (this.status === 'idle' && this.showReadyDot) return this.palette.online;
    return '';
  }

  private dotSize(): number {
    return Math.max(8, Math.min(11, this.avatarSize * 0.24));
  }

  private dotOffset(): number {
    return Math.max(1.5, this.avatarSize * 0.045);
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Stack({ alignContent: Alignment.Center }) {
        if (isPictureAvatar(this.avatar)) {
          if (this.readyCustomImage() !== undefined) {
            Image(this.readyCustomImage()!)
              .syncLoad(true)
              .width(this.avatarSize)
              .height(this.avatarSize)
              .objectFit(ImageFit.Cover)
              .scale({
                x: Math.max(1.0, Math.min(4.0, this.avatar.crop?.scale ?? 1.0)),
                y: Math.max(1.0, Math.min(4.0, this.avatar.crop?.scale ?? 1.0)),
              })
              .offset({
                x: (this.avatar.crop?.x ?? 0) * this.avatarSize,
                y: (this.avatar.crop?.y ?? 0) * this.avatarSize,
              });
          } else if (this.showCustomFallback()) {
            Text(this.initials())
              .fontSize(this.avatarSize * (this.initials().length > 1 ? 0.36 : 0.44))
              .fontWeight(FontWeight.Bold)
              .fontColor(botAvatarTileFg(this.tilePalette(), this.isDark))
              .maxLines(1);
          }
        } else if (this.avatar.kind === 'monogram') {
          Text(this.initials())
            .fontSize(this.avatarSize * (this.initials().length > 1 ? 0.36 : 0.44))
            .fontWeight(FontWeight.Bold)
            .fontColor(botAvatarTileFg(this.paletteKey(), this.isDark))
            .maxLines(1);
        } else {
          BotFigureCanvas({
            preset: this.avatar.preset ?? 'fox',
            figureSet: botAvatarDrawnSet(this.avatar),
            outfit: botAvatarDrawnOutfit(this.avatar),
            paletteKey: this.paletteKey(),
            avatarSize: this.avatarSize,
            status: this.status,
            isDark: this.isDark,
            ground: this.ground,
            attDotColor: this.palette.attDot,
            successColor: this.palette.success,
            mutedInkColor: this.palette.ink3,
            showMarks: botAvatarShowsCornerMark(botAvatarDrawnSet(this.avatar), this.avatarSize, this.quiet),
            quiet: this.quiet,
            listItem: this.listItem,
            interactive: this.interactive,
            reduceMotion: this.reduceMotion,
            ownerTab: this.ownerTab,
            onBurst: (kind: AvatarParticleKind): void => this.spawnBurst(kind),
            onClearParticles: (): void => this.clearParticles(),
          });
        }
      }
      .width(this.avatarSize)
      .height(this.avatarSize)
      .borderRadius(this.radius())
      .clip(true)
      .backgroundColor(botAvatarTileBg(this.tilePalette(), this.isDark))
      .border({ width: 0.5, color: this.palette.line })
      // A paused character fades and sleeps on its own.
      .opacity(this.status === 'paused' && !this.isPreset() ? 0.55 : 1)
      .grayscale(this.status === 'paused' && !this.isPreset() ? 1 : 0);

      if (this.dotColor().length > 0) {
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(this.dotSize())
            .height(this.dotSize())
            .borderRadius(this.dotSize() / 2)
            .backgroundColor(this.dotColor());
        }
        .padding(2)
        .borderRadius((this.dotSize() + 4) / 2)
        .backgroundColor(this.ground)
        .offset({ x: this.dotOffset(), y: this.dotOffset() });
      }

      if (this.particles.length > 0) {
        Stack() {
          ForEach(this.particles, (spec: AvatarParticleSpec) => {
            AvatarParticlePiece({
              spec: spec,
              avatarSize: this.avatarSize,
            });
          }, (spec: AvatarParticleSpec): string => String(spec.id));
        }
        .width(this.avatarSize)
        .height(this.avatarSize)
        .clip(false)
        .hitTestBehavior(HitTestMode.None)
        .accessibilityLevel('no');
      }
    }
    .width(this.avatarSize)
    .height(this.avatarSize)
    .clip(false);
  }
}
