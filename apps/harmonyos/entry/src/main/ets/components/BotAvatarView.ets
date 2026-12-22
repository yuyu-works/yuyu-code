// Squircle Bot avatar: a preset's character in its set as the desktop draws it, from the figures
// tools/yuyu/bot-figures.mjs exports into rawfile, moved the way its state says and with the state's
// corner mark at 28 and 30 vp; or a monogram tile, or a custom image.

import { LengthMetricsUnit } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import {
  BOT_FIGURE_DONE_MS,
  BotFigureLibrary,
  YUYU_MONSTER_EYE_WHITE,
  YUYU_MONSTER_INK,
  botAvatarDrawnOutfit,
  botAvatarDrawnSet,
  botAvatarTileBg,
  botAvatarTileFg,
  botPackPicture,
  botStatusToFigureState,
  botTurnDotChaseOpacity,
  isPictureAvatar,
  resolveBotAvatarPreset,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotAvatarPalette,
  BotFigure,
  BotFigureOp,
  BotStatus,
  FigureState,
  YuyuPathSegment,
} from '@yuyu/kit';
import { BOT_AVATAR_REV_KEY, botAvatarImageStore } from '../state/BotAvatarImageStore';
import type { BotAvatarDisplay } from '../state/BotAvatarImageStore';
import type { ThemePalette } from '../theme/Palette';
import { FeltImageCache, FeltImageErrorStage, FeltImagePair, shouldPaintFigureLayers } from './BotAvatarFeltCache';

export const BOT_AVATAR_ACTIVE_TAB_KEY = 'yuyu_bot_avatar_active_tab';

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

function paintOp(ctx: CanvasRenderingContext2D, paint: FigurePaint, op: BotFigureOp): void {
  ctx.save();
  for (let i = 0; i < op.clips.length; i++) {
    const clip = op.clips[i];
    traceFigurePath(ctx, paint.library.path(clip.path));
    ctx.clip(clip.evenOdd ? 'evenodd' : 'nonzero');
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

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const cr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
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

/** How the figure moves: it floats while idle, sways at work, hops when it needs you and bounces when work ends. */
type FigureMotion = '' | 'float' | 'sway' | 'hop' | 'bounce';

/**
 * A preset's figure, filling its tile. The figure moves on a canvas of its own; what floats beside
 * it, such as the question or the sleep marks, and the corner mark hold still on another.
 */
@Component
export struct BotFigureCanvas {
  @Prop @Watch('onVisualChange') preset: string = 'fox';
  /** The set it is drawn in, as botAvatarDrawnSet names it. */
  @Prop @Watch('onVisualChange') figureSet: string = 'geo';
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
  @Prop @Watch('onVisualChange') foxColor: string = '#FA5615';
  @Prop @Watch('onVisualChange') mutedInkColor: string = '#98989B';
  @Prop @Watch('onModeChange') showMarks: boolean = true;
  @Prop @Watch('onModeChange') quiet: boolean = false;
  @Prop @Watch('onModeChange') reduceMotion: boolean = false;
  /** Main tab index owning this avatar (0 = Home, 1 = Bots), or -1 when not inside a tab. */
  @Prop @Watch('onVisibilityChange') ownerTab: number = -1;
  @StorageProp(BOT_AVATAR_ACTIVE_TAB_KEY) @Watch('onVisibilityChange') activeTab: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onVisibilityChange') hostForeground: boolean = true;
  /** The figure's lift as a share of its size, its tilt in degrees, its scale and its opacity. */
  @State lift: number = 0;
  @State tilt: number = 0;
  @State pop: number = 1;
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
  private doneTimer: number = -1;
  private hopTimer: number = -1;
  private motion: FigureMotion = '';
  private motionGen: number = 0;

  aboutToAppear(): void {
    this.lastStatus = this.status;
    this.currentState = botStatusToFigureState(this.status);
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.motionGen++;
    this.stopDoneTimer();
    this.stopHopTimer();
  }

  private isTabActive(): boolean {
    return this.ownerTab < 0 || this.activeTab === this.ownerTab;
  }

  private isMotionAllowed(): boolean {
    return this.hostForeground && this.isTabActive() && this.areaVisible;
  }

  private setAreaVisible(visible: boolean): void {
    if (this.areaVisible === visible) return;
    this.areaVisible = visible;
    this.onVisibilityChange();
  }

  onVisibilityChange(): void {
    if (!this.isMotionAllowed() && this.currentState === 'done') {
      // Out of sight the flourish is over.
      this.stopDoneTimer();
      this.currentState = botStatusToFigureState(this.lastStatus);
      this.redraw();
    }
    this.updateMotion();
  }

  private stopDoneTimer(): void {
    if (this.doneTimer >= 0) {
      clearTimeout(this.doneTimer);
      this.doneTimer = -1;
    }
  }

  private stopHopTimer(): void {
    if (this.hopTimer >= 0) {
      clearTimeout(this.hopTimer);
      this.hopTimer = -1;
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
        this.updateMotion();
      }, BOT_FIGURE_DONE_MS);
    } else {
      this.currentState = botStatusToFigureState(this.status);
    }
    this.redraw();
    this.updateMotion();
  }

  onModeChange(): void {
    this.redraw();
    this.updateMotion();
  }

  onPaletteChange(): void {
    this.redraw(true);
  }

  onVisualChange(): void {
    this.redraw();
  }

  private sizeVp(): number {
    return this.avatarSize > 0 ? this.avatarSize : this.measured;
  }

  private wantedMotion(): FigureMotion {
    if (this.quiet || this.reduceMotion || this.sizeVp() < 20 || !this.isMotionAllowed()) return '';
    switch (this.currentState) {
      case 'idle': return 'float';
      case 'working': return 'sway';
      case 'needs': return 'hop';
      case 'done': return 'bounce';
      default: return '';
    }
  }

  private updateMotion(): void {
    if (!this.alive) return;
    const next = this.wantedMotion();
    if (next === this.motion) return;
    this.motion = next;
    this.motionGen++;
    this.stopHopTimer();
    // Settle what moved before, the endless loops included; a step already on its way back ends at
    // rest by itself.
    this.getUIContext().animateTo({ duration: 0 }, (): void => {
      this.lift = 0;
      this.tilt = 0;
      this.pop = 1;
    });
    const gen = this.motionGen;
    if (next === 'float') {
      // Avatars side by side would otherwise float in step.
      this.startFloat(gen, Math.floor(Math.random() * 1200));
    } else if (next === 'sway') {
      this.startSway(gen);
    } else if (next === 'hop') {
      this.startHop(gen);
    } else if (next === 'bounce') {
      this.startBounce(gen);
    }
  }

  private moving(gen: number): boolean {
    return this.alive && gen === this.motionGen;
  }

  /**
   * An endless loop that ends while it is still the motion was cut short by the system, as where
   * animations are turned off: that jumps it to its far end, so the figure settles upright instead
   * of resting tilted or lifted. A change of motion bumps the generation before it stops the loop.
   */
  private settleWhenEnded(gen: number): () => void {
    return (): void => {
      if (!this.moving(gen)) return;
      this.getUIContext().animateTo({ duration: 0 }, (): void => {
        this.lift = 0;
        this.tilt = 0;
      });
    };
  }

  // Float and sway loop in ArkUI itself. A loop that restarts from onFinish would spin with no
  // pause where animations are turned off, since each step then ends, and calls back, at once.
  private startFloat(gen: number, delay: number): void {
    this.getUIContext().animateTo({
      duration: 1800,
      delay: delay,
      curve: Curve.EaseInOut,
      iterations: -1,
      playMode: PlayMode.Alternate,
      onFinish: this.settleWhenEnded(gen),
    }, (): void => {
      this.lift = 0.014;
    });
  }

  private startSway(gen: number): void {
    const ui = this.getUIContext();
    ui.animateTo({
      duration: 275,
      curve: Curve.EaseInOut,
      onFinish: (): void => {
        if (!this.moving(gen)) return;
        ui.animateTo({
          duration: 550,
          curve: Curve.EaseInOut,
          iterations: -1,
          playMode: PlayMode.Alternate,
          onFinish: this.settleWhenEnded(gen),
        }, (): void => {
          this.tilt = -2.5;
        });
      },
    }, (): void => {
      this.tilt = 2.5;
    });
  }

  private startHop(gen: number): void {
    const ui = this.getUIContext();
    ui.animateTo({
      duration: 180,
      curve: Curve.LinearOutSlowIn,
      onFinish: (): void => {
        if (!this.moving(gen)) return;
        ui.animateTo({
          duration: 220,
          curve: Curve.FastOutLinearIn,
          onFinish: (): void => {
            if (!this.moving(gen)) return;
            this.hopTimer = setTimeout((): void => {
              this.hopTimer = -1;
              if (this.moving(gen)) this.startHop(gen);
            }, 2420);
          },
        }, (): void => {
          this.lift = 0;
        });
      },
    }, (): void => {
      this.lift = 0.05;
    });
  }

  private startBounce(gen: number): void {
    const ui = this.getUIContext();
    ui.animateTo({
      duration: 200,
      curve: Curve.FastOutSlowIn,
      onFinish: (): void => {
        if (!this.moving(gen)) return;
        ui.animateTo({ duration: 380, curve: Curve.EaseInOut }, (): void => {
          this.pop = 1;
        });
      },
    }, (): void => {
      this.pop = 1.1;
    });
  }

  /** From 32 vp the figure's props say what it is doing, so only 28 and 30 vp avatars need the mark. */
  private marksShown(): boolean {
    return this.showMarks && !this.quiet && this.avatarSize >= 28 && this.avatarSize <= 30 &&
      this.currentState !== 'idle';
  }

  private paintMark(ctx: CanvasRenderingContext2D, sizePx: number): void {
    const left = sizePx * 0.075;
    const top = sizePx * 0.075;
    const w = sizePx * 0.19;
    const mx = left + w / 2;
    const my = top + w / 2;

    ctx.save();
    if (this.currentState === 'working') {
      drawRoundedRectPath(ctx, left, top, w, w, w * 0.32);
      ctx.fillStyle = YUYU_MONSTER_INK;
      ctx.fill();
      ctx.strokeStyle = this.ground;
      ctx.lineWidth = Math.max(1, sizePx * 0.02);
      ctx.stroke();

      const pad = sizePx * 0.025;
      const inner = Math.max(2, w - pad * 2);
      const cell = inner / 3;
      const dotR = Math.max(0.8, cell * 0.31);
      ctx.fillStyle = this.foxColor;
      for (let idx = 0; idx < 9; idx++) {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        ctx.save();
        ctx.globalAlpha = botTurnDotChaseOpacity(idx, 0, true);
        ctx.beginPath();
        ctx.arc(left + pad + (col + 0.5) * cell, top + pad + (row + 0.5) * cell, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (this.currentState === 'needs') {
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

  private paintLayers(
    ctx: CanvasRenderingContext2D,
    paint: FigurePaint | null,
    figure: BotFigure | null,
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
      const layers = body ? figure.body : figure.beside;
      if (layers.length > 0) {
        const k = side / figure.side;
        ctx.save();
        ctx.scale(k, k);
        ctx.translate(-figure.x, -figure.y);
        for (let i = 0; i < layers.length; i++) {
          const layer = layers[i];
          for (let j = 0; j < layer.length; j++) {
            paintOp(ctx, paint, layer[j]);
          }
        }
        ctx.restore();
      }
    }
    if (!body && this.marksShown()) this.paintMark(ctx, side);
    ctx.restore();
  }

  redraw(paletteOnly: boolean = false): void {
    if (!this.alive || (!this.bodyReady && !this.besideReady)) return;
    const context = this.getUIContext().getHostContext() as common.Context | undefined;
    const library = botFigureLibrary(context);
    const animal = resolveBotAvatarPreset(this.preset);
    const size = this.sizeVp();
    // Up to 30 vp the desktop draws only the face.
    const figure = library === null
      ? null
      : library.figure(this.figureSet, animal, this.currentState, this.outfit, size > 0 && size <= 30);
    const fade = figure === null ? 1 : figure.fade;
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
    if (this.bodyReady) this.paintLayers(this.bodyCtx, paint, drawnFigure, true);
    // A palette change cannot add marks or layers to a character that has none.
    if (this.besideReady && (!paletteOnly || this.marksShown() || (drawnFigure !== null && drawnFigure.beside.length > 0))) {
      this.paintLayers(this.besideCtx, paint, drawnFigure, false);
    }
  }

  build() {
    Stack() {
      Canvas(this.bodyCtx)
        .width('100%')
        .height('100%')
        .translate({ y: -this.lift * this.sizeVp() })
        .rotate({ z: 1, angle: this.tilt, centerX: '50%', centerY: '100%' })
        .scale({ x: this.pop, y: this.pop, centerX: '50%', centerY: '100%' })
        .opacity(this.fade)
        .onReady((): void => {
          this.bodyReady = true;
          this.redraw();
        });
      Canvas(this.besideCtx)
        .width('100%')
        .height('100%')
        .onReady((): void => {
          this.besideReady = true;
          this.redraw();
        });
    }
    .width(this.avatarSize > 0 ? this.avatarSize : '100%')
    .height(this.avatarSize > 0 ? this.avatarSize : '100%')
    .backgroundColor(botAvatarTileBg(this.paletteKey, this.isDark))
    .onAreaChange((oldArea: Area, newArea: Area): void => {
      this.measured = Number(newArea.width);
      this.redraw();
      this.updateMotion();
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
  @Prop quiet: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop ownerTab: number = -1;

  private radius(): number {
    return Math.max(4, this.avatarSize * 0.265);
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

  private readyCustomImage(): image.PixelMap | undefined {
    if (!isPictureAvatar(this.avatar)) return undefined;
    const display = this.resolvedCustomDisplay();
    return display.kind === 'ready' ? display.image : undefined;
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
    if (this.status === 'running') return this.palette.online;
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
              .fontColor(botAvatarTileFg('slate', this.isDark))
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
            foxColor: this.palette.fox,
            mutedInkColor: this.palette.ink3,
            showMarks: !this.quiet && this.avatarSize >= 28 && this.avatarSize <= 30,
            quiet: this.quiet,
            reduceMotion: this.reduceMotion,
            ownerTab: this.ownerTab,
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
    }
    .width(this.avatarSize)
    .height(this.avatarSize);
  }
}
