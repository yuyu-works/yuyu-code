// Squircle Bot avatar rendering Yuyu Code's twelve geometric monsters (with state poses,
// corner marks, blink/hop pulses, and done smile), monogram tiles, or custom images.

import { LengthMetricsUnit } from '@kit.ArkUI';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import {
  BOT_FIGURE_DONE_MS,
  YUYU_MONSTER_EYE_WHITE,
  YUYU_MONSTER_INK,
  botAvatarSwatchColor,
  botAvatarTileBg,
  botAvatarTileFg,
  botStatusToFigureState,
  botTurnDotChaseOpacity,
  parseYuyuMonsterPath,
  yuyuMonsterFor,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotAvatarPalette,
  BotStatus,
  FigureState,
  YuyuMonsterData,
  YuyuMonsterEyeData,
  YuyuPathSegment,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';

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

function traceMonsterSegments(ctx: CanvasRenderingContext2D, segments: YuyuPathSegment[]): void {
  ctx.beginPath();
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.op === 'M') {
      ctx.moveTo(seg.nums[0], seg.nums[1]);
    } else if (seg.op === 'L') {
      ctx.lineTo(seg.nums[0], seg.nums[1]);
    } else if (seg.op === 'C') {
      ctx.bezierCurveTo(
        seg.nums[0],
        seg.nums[1],
        seg.nums[2],
        seg.nums[3],
        seg.nums[4],
        seg.nums[5],
      );
    }
  }
  ctx.closePath();
}

function fillMonsterPath(ctx: CanvasRenderingContext2D, d: string, color: string): void {
  traceMonsterSegments(ctx, parseYuyuMonsterPath(d));
  ctx.fillStyle = color;
  ctx.fill();
}

function drawMonsterEye(
  ctx: CanvasRenderingContext2D,
  eye: YuyuMonsterEyeData,
  state: FigureState,
  progress: number,
  look: number,
): void {
  const smile = eye.smile;
  if (state === 'done' && smile !== undefined) {
    // Cut the cheek circle out of the eye with even-odd clipping so no pale fringe remains.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, 512, 512);
    ctx.arc(smile.cheekX, smile.cheekY, smile.cheekRadius, 0, Math.PI * 2);
    ctx.clip('evenodd');
    const whiteSegs = parseYuyuMonsterPath(eye.white);
    traceMonsterSegments(ctx, whiteSegs);
    ctx.fillStyle = YUYU_MONSTER_EYE_WHITE;
    ctx.fill();
    ctx.save();
    traceMonsterSegments(ctx, whiteSegs);
    ctx.clip();
    ctx.translate(0, smile.pupilY);
    fillMonsterPath(ctx, eye.pupil, YUYU_MONSTER_INK);
    ctx.restore();
    ctx.restore();
    return;
  }

  if (state === 'done' || state === 'paused') {
    ctx.save();
    ctx.translate(eye.x, eye.y);
    ctx.scale(1, state === 'done' ? -1 : 1);
    ctx.translate(-eye.x, -eye.y);
    ctx.strokeStyle = YUYU_MONSTER_INK;
    ctx.lineWidth = Math.max(12, eye.radius * 0.18);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(eye.x - 0.66 * eye.radius, eye.y - 0.15 * eye.radius);
    ctx.quadraticCurveTo(eye.x, eye.y + 0.6 * eye.radius, eye.x + 0.66 * eye.radius, eye.y - 0.15 * eye.radius);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const scaleX = state === 'needs' ? 1.06 : 1;
  const scaleY = state === 'needs' ? 1.12 : (state === 'idle' ? 1 - 0.96 * progress : 1);
  ctx.save();
  ctx.translate(eye.x, eye.y);
  ctx.scale(scaleX, scaleY);
  ctx.translate(-eye.x, -eye.y);
  const whiteSegs = parseYuyuMonsterPath(eye.white);
  traceMonsterSegments(ctx, whiteSegs);
  ctx.fillStyle = YUYU_MONSTER_EYE_WHITE;
  ctx.fill();
  ctx.save();
  traceMonsterSegments(ctx, whiteSegs);
  ctx.clip();
  ctx.translate(look, 0);
  fillMonsterPath(ctx, eye.pupil, YUYU_MONSTER_INK);
  ctx.restore();
  ctx.restore();
}

function pulseDurationMs(state: FigureState): number {
  return state === 'idle' ? 180 : 360;
}

function pulseBeatDelayMs(state: FigureState): number | null {
  if (state === 'idle') return 4220;
  if (state === 'needs') return 2240;
  return null;
}

function triangleProgress(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0 || elapsedMs <= 0 || elapsedMs >= durationMs) return 0;
  const half = durationMs / 2;
  return elapsedMs <= half ? elapsedMs / half : (durationMs - elapsedMs) / half;
}

@Component
export struct BotFigureCanvas {
  @Prop @Watch('onVisualChange') preset: string = 'fox';
  @Prop @Watch('onVisualChange') paletteKey: BotAvatarPalette = 'fox';
  /** Tile size in vp; pass 0 to auto-fit the Canvas container bounds (e.g. picker grid). */
  @Prop @Watch('onModeChange') avatarSize: number = 44;
  @Prop @Watch('onStatusChange') status: BotStatus | '' = '';
  @Prop @Watch('onVisualChange') isDark: boolean = false;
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

  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;
  private areaVisible: boolean = false;
  private motionActive: boolean = false;
  private lastStatus: BotStatus | '' = '';
  private currentState: FigureState = 'idle';
  private motionStartMs: number = 0;
  private motionMode: 'still' | 'once' | 'infinite' = 'still';
  private stopMotionAtMs: number = 0;
  private frameTimer: number = -1;
  private beatTimer: number = -1;
  private doneTimer: number = -1;

  aboutToAppear(): void {
    this.lastStatus = this.status;
    this.currentState = botStatusToFigureState(this.status);
    this.motionActive = this.isMotionAllowed();
    this.configureMotion(false);
  }

  aboutToDisappear(): void {
    this.motionActive = false;
    this.stopAllTimers();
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

  private suspendMotion(): void {
    this.stopAllTimers();
    if (this.currentState === 'done') {
      this.currentState = botStatusToFigureState(this.lastStatus);
    }
    this.motionMode = 'still';
    this.stopMotionAtMs = 0;
  }

  onVisibilityChange(): void {
    const allowed = this.isMotionAllowed();
    if (allowed === this.motionActive) return;
    this.motionActive = allowed;
    if (!allowed) {
      this.suspendMotion();
    } else {
      this.configureMotion(false);
      this.redraw();
    }
  }

  private stopAllTimers(): void {
    this.stopFrameTimer();
    this.stopBeatTimer();
    this.stopDoneTimer();
  }

  private stopFrameTimer(): void {
    if (this.frameTimer >= 0) {
      clearInterval(this.frameTimer);
      this.frameTimer = -1;
    }
  }

  private stopBeatTimer(): void {
    if (this.beatTimer >= 0) {
      clearTimeout(this.beatTimer);
      this.beatTimer = -1;
    }
  }

  private stopDoneTimer(): void {
    if (this.doneTimer >= 0) {
      clearTimeout(this.doneTimer);
      this.doneTimer = -1;
    }
  }

  private isStillMode(): boolean {
    return this.quiet || (this.avatarSize > 0 && this.avatarSize < 40);
  }

  onStatusChange(): void {
    if (this.status === this.lastStatus) return;
    const wasRunning = this.lastStatus === 'running';
    const nextStatus = this.status;
    this.lastStatus = nextStatus;
    this.stopDoneTimer();

    if (wasRunning && (nextStatus === 'idle' || nextStatus === '') && this.isMotionAllowed()) {
      this.currentState = 'done';
      this.configureMotion(true);
      this.redraw();
      this.doneTimer = setTimeout((): void => {
        this.doneTimer = -1;
        this.currentState = botStatusToFigureState(this.lastStatus);
        this.configureMotion(false);
        this.redraw();
      }, BOT_FIGURE_DONE_MS);
      return;
    }

    this.currentState = botStatusToFigureState(nextStatus);
    this.configureMotion(true);
    this.redraw();
  }

  onModeChange(): void {
    this.configureMotion(false);
    this.redraw();
  }

  onVisualChange(): void {
    this.redraw();
  }

  private startFrameLoop(): void {
    if (this.frameTimer >= 0 || !this.isMotionAllowed()) return;
    this.frameTimer = setInterval((): void => {
      if (!this.isMotionAllowed()) {
        this.suspendMotion();
        return;
      }
      const now = Date.now();
      if (this.stopMotionAtMs > 0 && now >= this.stopMotionAtMs) {
        this.stopFrameTimer();
        if (this.motionMode === 'once') {
          this.motionMode = 'still';
        }
        this.redraw();
        this.scheduleNextBeatIfNeeded();
        return;
      }
      this.redraw();
    }, 33);
  }

  private scheduleNextBeatIfNeeded(): void {
    this.stopBeatTimer();
    if (this.reduceMotion || this.isStillMode() || !this.isMotionAllowed()) return;
    const delay = pulseBeatDelayMs(this.currentState);
    if (delay === null) return;
    this.beatTimer = setTimeout((): void => {
      this.beatTimer = -1;
      if (this.reduceMotion || this.isStillMode() || !this.isMotionAllowed()) return;
      const now = Date.now();
      this.motionMode = 'once';
      this.motionStartMs = now;
      this.stopMotionAtMs = now + pulseDurationMs(this.currentState);
      this.redraw();
      this.startFrameLoop();
    }, delay);
  }

  private configureMotion(stateJustChanged: boolean): void {
    this.stopFrameTimer();
    this.stopBeatTimer();

    if (this.reduceMotion || !this.isMotionAllowed()) {
      this.motionMode = 'still';
      this.stopMotionAtMs = 0;
      return;
    }

    const now = Date.now();
    const still = this.isStillMode();

    if (this.currentState === 'done') {
      if (!still) {
        this.motionMode = 'once';
        this.motionStartMs = now;
        this.stopMotionAtMs = now + pulseDurationMs('done');
        this.startFrameLoop();
      } else {
        this.motionMode = 'still';
        this.stopMotionAtMs = 0;
      }
      return;
    }

    if (this.currentState === 'working' && !still) {
      this.motionMode = 'infinite';
      this.motionStartMs = now;
      this.stopMotionAtMs = 0;
      this.startFrameLoop();
      return;
    }

    if (this.currentState === 'paused' || still) {
      this.motionMode = 'still';
      this.stopMotionAtMs = 0;
      return;
    }

    if (stateJustChanged && this.currentState === 'needs') {
      this.motionMode = 'once';
      this.motionStartMs = now;
      this.stopMotionAtMs = now + pulseDurationMs('needs');
      this.startFrameLoop();
    } else {
      this.motionMode = 'still';
      this.stopMotionAtMs = 0;
      this.scheduleNextBeatIfNeeded();
    }
  }

  private drawCornerMark(
    ctx: CanvasRenderingContext2D,
    sizePx: number,
    motionElapsedMs: number,
    pulseProgress: number,
  ): void {
    if (!this.showMarks || this.quiet || this.avatarSize < 28 || this.currentState === 'idle') {
      return;
    }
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
      const stillDots = this.reduceMotion || this.motionMode === 'still';
      ctx.fillStyle = this.foxColor;
      for (let idx = 0; idx < 9; idx++) {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const cx = left + pad + (col + 0.5) * cell;
        const cy = top + pad + (row + 0.5) * cell;
        ctx.save();
        ctx.globalAlpha *= botTurnDotChaseOpacity(idx, motionElapsedMs, stillDots);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (this.currentState === 'needs') {
      const ping = 1 + 0.12 * pulseProgress;
      ctx.translate(mx, my);
      ctx.scale(ping, ping);
      ctx.translate(-mx, -my);
      const r = w * 0.45;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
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
      const r = w * 0.45;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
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

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const wPx = ctx.width > 0 ? ctx.width : this.getUIContext().vp2px(this.avatarSize > 0 ? this.avatarSize : 44);
    const hPx = ctx.height > 0 ? ctx.height : wPx;
    const sizePx = Math.min(wPx, hPx);
    if (sizePx <= 0) return;

    const now = Date.now();
    const motionElapsedMs = Math.max(0, now - this.motionStartMs);
    const monster: YuyuMonsterData = yuyuMonsterFor(this.preset);
    const tileBg = botAvatarTileBg(this.paletteKey, this.isDark);
    const bodyColor = botAvatarSwatchColor(this.paletteKey);

    const progress = this.motionMode === 'once'
      ? triangleProgress(motionElapsedMs, pulseDurationMs(this.currentState))
      : 0;
    const phase = ((motionElapsedMs % 2400) * (2 * Math.PI)) / 2400;
    const animateWorking = this.currentState === 'working' && this.motionMode === 'infinite';
    const lift = animateWorking
      ? 4.5 * (1 - Math.cos(phase))
      : ((this.currentState === 'needs' || this.currentState === 'done') ? 18 * progress : 0);
    const look = animateWorking ? 14 * Math.sin(phase) : 0;

    ctx.resetTransform();
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, wPx, hPx);

    const offX = (wPx - sizePx) / 2;
    const offY = (hPx - sizePx) / 2;
    ctx.save();
    ctx.translate(offX, offY);

    ctx.fillStyle = tileBg;
    ctx.fillRect(0, 0, sizePx, sizePx);

    const fit = sizePx / 512;
    ctx.save();
    ctx.translate(0, -lift * fit);
    ctx.scale(fit, fit);
    fillMonsterPath(ctx, monster.body, bodyColor);
    if (monster.mouth !== null) {
      fillMonsterPath(ctx, monster.mouth, YUYU_MONSTER_INK);
    }
    if (monster.tooth !== null) {
      fillMonsterPath(ctx, monster.tooth, YUYU_MONSTER_EYE_WHITE);
    }
    for (let i = 0; i < monster.eyes.length; i++) {
      drawMonsterEye(ctx, monster.eyes[i], this.currentState, progress, look);
    }
    ctx.restore();

    this.drawCornerMark(ctx, sizePx, motionElapsedMs, progress);

    ctx.restore();
  }

  build() {
    Canvas(this.ctx)
      .width(this.avatarSize > 0 ? this.avatarSize : '100%')
      .height(this.avatarSize > 0 ? this.avatarSize : '100%')
      .onReady((): void => {
        this.ready = true;
        this.redraw();
      })
      .onAreaChange((): void => {
        this.redraw();
      })
      .onVisibleAreaChange([0], (isExpanding: boolean, currentRatio: number): void => {
        this.setAreaVisible(currentRatio > 0 || isExpanding);
      })
      .accessibilityLevel('no');
  }
}

@Component
export struct BotAvatarView {
  @Prop avatar: BotAvatar;
  @Prop avatarSize: number = 44;
  @Prop status: BotStatus | '' = '';
  @Prop fallbackName: string = '';
  @Prop ground: string = '#FFFFFF';
  @Prop showReadyDot: boolean = false;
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

  private initials(): string {
    const raw = (this.avatar.kind === 'monogram' ? (this.avatar.text ?? '') : '').trim();
    if (raw.length > 0) return raw.slice(0, 2).toUpperCase();
    const fallback = this.fallbackName.trim();
    return fallback.length > 0 ? fallback.slice(0, 1).toUpperCase() : 'B';
  }

  private isPreset(): boolean {
    return this.avatar.kind === 'preset';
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
        if (this.avatar.kind === 'image' && this.customImageUrl.length > 0) {
          Image(this.customImageUrl)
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
        } else if (this.avatar.kind === 'monogram' || this.avatar.kind === 'image') {
          Text(this.initials())
            .fontSize(this.avatarSize * (this.initials().length > 1 ? 0.36 : 0.44))
            .fontWeight(FontWeight.Bold)
            .fontColor(botAvatarTileFg(this.avatar.kind === 'image' ? 'slate' : this.paletteKey(), this.isDark))
            .maxLines(1);
        } else {
          BotFigureCanvas({
            preset: this.avatar.preset ?? 'fox',
            paletteKey: this.paletteKey(),
            avatarSize: this.avatarSize,
            status: this.status,
            isDark: this.isDark,
            ground: this.ground,
            attDotColor: this.palette.attDot,
            successColor: this.palette.success,
            foxColor: this.palette.fox,
            mutedInkColor: this.palette.ink3,
            showMarks: !this.quiet && this.avatarSize >= 28,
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
      .backgroundColor(botAvatarTileBg(this.avatar.kind === 'image' ? 'slate' : this.paletteKey(), this.isDark))
      .border({ width: 0.5, color: this.palette.line })
      .opacity(this.status === 'paused' ? 0.55 : 1)
      .grayscale(this.status === 'paused' ? 1 : 0);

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
