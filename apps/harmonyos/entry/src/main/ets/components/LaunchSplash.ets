// Redesigned animated launch splash ("Foxlight Ribbon & Ink"):
// A VSync-locked 120Hz choreographed bridge between the static HarmonyOS start window
// and the live app beneath.
//
// Architecture:
//   Layer 0 — Solid theme-matched backdrop (identical to start_window_background)
//   Layer 1 — Back procedural Canvas: banding-free elliptical atmospheric glow tracking the
//             fox, 3 multi-pass organza silk ribbons with gradient-feathered rim filaments,
//             asymmetric sumi-e calligraphic enso arc with comet bead, and pearl bokeh motes
//   Layer 2 — Living Hero Fox (.syncLoad(true) for zero-flash handoff): nimble spring perch
//             with playful head-tilt & micro-squash, serene poise levitation, and curved
//             Bezier touchdown into WelcomeView's snow stage or luminous upward ascent
//   Layer 3 — Front procedural Canvas: soft foreground champagne silk scarf wrapping across
//             the lower collar and cut-jewel 4-point diamond star motes
//   Layer 4 — Editorial typography: staggered localized wordmark,
//             center-expanding amber hairline rule, and localized tagline

import { AnimatorOptions, AnimatorResult, display } from '@kit.ArkUI';
import { SERIF_FONT_FAMILY } from '../theme/Typography';
import {
  MoteFrame,
  Point2D,
  RibbonSpec,
  SPLASH_DURATION_MS,
  SPLASH_REDUCE_MOTION_MS,
  SplashFrameState,
  SplashPalette,
  clamp,
  createInitialSplashFrame,
  evaluateSplashFrame,
  resolveSplashPalette,
  sampleRibbonPoint,
  splashWordmarkPart,
} from './LaunchSplashScene';

const RIBBON_SEGMENTS: number = 36;
const ENSO_SEGMENTS: number = 52;

@Component
export struct LaunchSplash {
  @Prop wordmark: string = '';
  @Prop tagline: string = '';
  @Prop dark: boolean = false;
  // Reactive @Prop so async restoreHosts() flipping showsOnboarding updates Act III cleanly.
  @Prop landsInSnow: boolean = false;
  // Respects Appearance -> Reduce Motion with a calm, brief crossfade.
  @Prop reduceMotion: boolean = false;
  onDone: () => void = () => {};

  @State stageW: number = 390;
  @State stageH: number = 844;
  @State frame: SplashFrameState = createInitialSplashFrame(false, false, 390, 844);

  private backSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private backCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.backSettings);
  private frontSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private frontCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.frontSettings);
  private backReady: boolean = false;
  private frontReady: boolean = false;

  private animator: AnimatorResult | null = null;
  private startDelayTimer: number = -1;
  private safetyTimer: number = -1;
  private timelineStarted: boolean = false;
  private lastFrameMs: number = 0;
  private elapsedMs: number = 0;
  private finished: boolean = false;

  aboutToAppear(): void {
    try {
      const d = display.getDefaultDisplaySync();
      const density = Math.max(1, d.densityPixels);
      this.stageW = d.width / density;
      this.stageH = d.height / density;
    } catch {
      // Retain phone-sized defaults until onAreaChange reports exact dimensions.
    }
    this.frame = evaluateSplashFrame(0, this.landsInSnow, this.reduceMotion, this.stageW, this.stageH);
    this.startDelayTimer = setTimeout(() => {
      this.beginTimelineIfReady(true);
    }, 360);
  }

  aboutToDisappear(): void {
    this.teardownTimeline();
  }

  private teardownTimeline(): void {
    if (this.startDelayTimer >= 0) {
      clearTimeout(this.startDelayTimer);
      this.startDelayTimer = -1;
    }
    if (this.safetyTimer >= 0) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = -1;
    }
    if (this.animator !== null) {
      try {
        this.animator.cancel();
      } catch {
        // Ignore already-stopped animator during unmount.
      }
      this.animator = null;
    }
  }

  private completeOnce(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.teardownTimeline();
    this.onDone();
  }

  // Wait until both Canvases have presented frame 0 (plus a short settle tick) before
  // starting the clock so heavy initial layout never burns the splash off-screen.
  private beginTimelineIfReady(force: boolean): void {
    if (this.timelineStarted || this.finished) {
      return;
    }
    if (!force && (!this.backReady || !this.frontReady)) {
      return;
    }
    this.timelineStarted = true;
    if (this.startDelayTimer >= 0) {
      clearTimeout(this.startDelayTimer);
      this.startDelayTimer = -1;
    }
    this.startDelayTimer = setTimeout(() => {
      this.startDelayTimer = -1;
      if (!this.finished) {
        this.startTimeline();
      }
    }, 32);
  }

  private startTimeline(): void {
    const duration = this.reduceMotion ? SPLASH_REDUCE_MOTION_MS : SPLASH_DURATION_MS;
    this.lastFrameMs = 0;
    this.elapsedMs = 0;

    this.safetyTimer = setTimeout(() => {
      this.applyProgress(1);
      this.completeOnce();
    }, duration + 3500);

    try {
      const options: AnimatorOptions = {
        duration: 1000,
        easing: 'linear',
        delay: 0,
        fill: 'none',
        direction: 'normal',
        iterations: -1,
        begin: 0,
        end: 1,
      };
      const anim = this.getUIContext().createAnimator(options);
      try {
        anim.setExpectedFrameRateRange({ expected: 120, min: 60, max: 120 });
      } catch {
        // Older/virtual displays may not honor custom LTPO hints.
      }
      anim.onFrame = (_raw: number): void => {
        if (this.finished) {
          return;
        }
        const now = Date.now();
        const dt = this.lastFrameMs === 0 ? 16 : clamp(now - this.lastFrameMs, 1, 40);
        this.lastFrameMs = now;
        this.elapsedMs += dt;
        const progress = clamp(this.elapsedMs / duration, 0, 1);
        this.applyProgress(progress);
        if (progress >= 1) {
          this.completeOnce();
        }
      };
      this.animator = anim;
      anim.play();
    } catch {
      setTimeout(() => {
        this.applyProgress(1);
        this.completeOnce();
      }, duration);
    }
  }

  private applyProgress(progress: number): void {
    if (this.finished) {
      return;
    }
    const next = evaluateSplashFrame(progress, this.landsInSnow, this.reduceMotion, this.stageW, this.stageH);
    this.frame = next;
    this.renderCanvases(next);
  }

  private renderCanvases(state: SplashFrameState): void {
    const pal = resolveSplashPalette(this.dark);
    if (this.backReady) {
      this.drawBackLayer(this.backCtx, state, pal);
    }
    if (this.frontReady) {
      this.drawFrontLayer(this.frontCtx, state, pal);
    }
  }

  private addMultiStops(grad: CanvasGradient, stops: string[]): void {
    const count = stops.length;
    for (let i = 0; i < count; i++) {
      grad.addColorStop(count > 1 ? i / (count - 1) : 0, stops[i]);
    }
  }

  private drawEllipticalGlow(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    scaleX: number,
    scaleY: number,
    stops: string[]
  ): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scaleX, scaleY);
    const r = Math.max(10, radius);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    this.addMultiStops(grad, stops);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawBackLayer(ctx: CanvasRenderingContext2D, state: SplashFrameState, pal: SplashPalette): void {
    const w = ctx.width;
    const h = ctx.height;
    if (w <= 0 || h <= 0) {
      return;
    }
    ctx.clearRect(0, 0, w, h);
    if (state.auraAlpha <= 0.005 && state.artOpacity <= 0.005) {
      return;
    }

    const cx = w * 0.5;
    const cy = h * 0.5 + state.perchY;
    const foxCx = cx + state.foxX;
    const foxCy = h * 0.5 + state.foxY;
    const minDim = Math.min(w, h);

    // 1. Banding-free elliptical atmospheric washes + soft silhouette cradle behind the fox.
    if (state.auraAlpha > 0.005) {
      ctx.save();
      ctx.globalAlpha = state.auraAlpha;

      this.drawEllipticalGlow(ctx, cx, h * 0.11, Math.max(w, h) * 0.44, 1.32, 0.84, pal.coolSkyStops);
      const warmR = Math.max(minDim * 0.56, state.foxSize * 1.48) * state.auraScale;
      this.drawEllipticalGlow(ctx, foxCx, foxCy + 4, warmR, 1.18, 0.92, pal.warmStops);
      // Tighter warm cradle immediately behind the fox cheeks/ears for silhouette depth.
      this.drawEllipticalGlow(ctx, foxCx, foxCy + 2, state.foxSize * 0.78 * state.auraScale, 1.08, 0.98, pal.cradleStops);

      ctx.restore();
    }

    if (state.artOpacity <= 0.005) {
      return;
    }

    // 2. Three layered organza silk ribbons behind the fox.
    this.drawSilkRibbon(ctx, state.ribbonWhisper, pal.ribbonWhisperStops, '', '', state.artOpacity);
    this.drawSilkRibbon(
      ctx,
      state.ribbonSecondary,
      pal.ribbonSecondaryStops,
      pal.ribbonSecondaryRim,
      pal.ribbonSecondaryRimFade,
      state.artOpacity
    );
    this.drawSilkRibbon(
      ctx,
      state.ribbonPrimary,
      pal.ribbonPrimaryStops,
      pal.ribbonPrimaryRim,
      pal.ribbonPrimaryRimFade,
      state.artOpacity
    );

    // 3. Asymmetric calligraphic sumi-e enso arc + glowing comet lead bead.
    if (state.ensoOpacity > 0.01 && state.ensoSweepAngle > 0.02) {
      this.drawEnsoArc(ctx, cx, cy, state.foxSize * 0.67, state, pal);
    }

    // 4. Luminous background pearl bokeh motes.
    this.drawMotes(ctx, state.backMotes, pal, false);
  }

  private drawFrontLayer(ctx: CanvasRenderingContext2D, state: SplashFrameState, pal: SplashPalette): void {
    const w = ctx.width;
    const h = ctx.height;
    if (w <= 0 || h <= 0) {
      return;
    }
    ctx.clearRect(0, 0, w, h);
    if (state.artOpacity <= 0.005) {
      return;
    }

    // 1. Soft foreground champagne silk scarf wrapping across the lower collar (pure organza, no hard wire rim).
    this.drawSilkRibbon(
      ctx,
      state.ribbonFront,
      pal.ribbonFrontStops,
      '',
      '',
      state.artOpacity
    );

    // 2. Cut-jewel foreground 4-point diamond star motes.
    this.drawMotes(ctx, state.frontMotes, pal, true);
  }

  private traceRibbonBody(
    ctx: CanvasRenderingContext2D,
    centers: Point2D[],
    normals: Point2D[],
    halfWidths: number[],
    widthScale: number
  ): void {
    const n = centers.length - 1;
    ctx.beginPath();
    ctx.moveTo(centers[0].x + normals[0].x * halfWidths[0] * widthScale, centers[0].y + normals[0].y * halfWidths[0] * widthScale);
    for (let i = 1; i <= n; i++) {
      const hw = halfWidths[i] * widthScale;
      ctx.lineTo(centers[i].x + normals[i].x * hw, centers[i].y + normals[i].y * hw);
    }
    for (let i = n; i >= 0; i--) {
      const hw = halfWidths[i] * widthScale;
      ctx.lineTo(centers[i].x - normals[i].x * hw, centers[i].y - normals[i].y * hw);
    }
    ctx.closePath();
  }

  private drawSilkRibbon(
    ctx: CanvasRenderingContext2D,
    ribbon: RibbonSpec,
    stops: string[],
    rimColor: string,
    rimFadeColor: string,
    layerAlpha: number
  ): void {
    const alpha = ribbon.opacity * layerAlpha;
    if (alpha <= 0.01 || ribbon.maxWidth <= 0.5 || ribbon.endU <= ribbon.startU + 0.015) {
      return;
    }

    const centers: Point2D[] = [];
    const normals: Point2D[] = [];
    const halfWidths: number[] = [];
    const crest: Point2D[] = [];
    const spanU = ribbon.endU - ribbon.startU;
    const eps = 0.008;

    for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
      const s = i / RIBBON_SEGMENTS;
      const u = ribbon.startU + spanU * s;
      const pt = sampleRibbonPoint(ribbon, u);
      const prev = sampleRibbonPoint(ribbon, clamp(u - eps, 0, 1));
      const next = sampleRibbonPoint(ribbon, clamp(u + eps, 0, 1));
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy);
      const nx = len > 0.0001 ? -dy / len : 0;
      const ny = len > 0.0001 ? dx / len : -1;

      // Rounder organic organza taper (0.72 exponent avoids sharp spear-tip wedges).
      const tipTaper = Math.pow(Math.sin(s * Math.PI), 0.72);
      const belly = 0.80 + 0.20 * Math.sin(u * Math.PI);
      const halfW = Math.max(0.25, ribbon.maxWidth * 0.5 * tipTaper * belly);

      centers.push(pt);
      normals.push({ x: nx, y: ny });
      halfWidths.push(halfW);
      crest.push({ x: pt.x + nx * halfW * 0.56, y: pt.y + ny * halfW * 0.56 });
    }

    const pStart = centers[0];
    const pEnd = centers[RIBBON_SEGMENTS];
    if (Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 1) {
      return;
    }

    const bodyGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
    this.addMultiStops(bodyGrad, stops);

    ctx.save();

    // Pass A: Wider translucent organza under-veil softens polygon borders like woven silk.
    ctx.globalAlpha = alpha * 0.28;
    this.traceRibbonBody(ctx, centers, normals, halfWidths, 1.44);
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Pass B: Luminous silk core body.
    ctx.globalAlpha = alpha;
    this.traceRibbonBody(ctx, centers, normals, halfWidths, 1.0);
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Pass C: Gradient-feathered specular crest filament — fades cleanly to 0 at both tips.
    if (rimColor.length > 0 && rimFadeColor.length > 0) {
      const rimGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
      rimGrad.addColorStop(0.0, rimFadeColor);
      rimGrad.addColorStop(0.18, rimColor);
      rimGrad.addColorStop(0.78, rimColor);
      rimGrad.addColorStop(1.0, rimFadeColor);

      ctx.globalAlpha = alpha * 0.44;
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 0.88;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(crest[1].x, crest[1].y);
      for (let i = 2; i < RIBBON_SEGMENTS; i++) {
        ctx.lineTo(crest[i].x, crest[i].y);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawEnsoArc(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    baseRadius: number,
    state: SplashFrameState,
    pal: SplashPalette
  ): void {
    const outer: Point2D[] = [];
    const inner: Point2D[] = [];
    for (let i = 0; i <= ENSO_SEGMENTS; i++) {
      const s = i / ENSO_SEGMENTS;
      const a = state.ensoStartAngle + state.ensoSweepAngle * s;
      // Organic calligraphic radial breath breaks mechanical compass-circle symmetry.
      const r = baseRadius + Math.sin(a * 2.0 + 0.6) * 2.8 + Math.cos(a * 3.0 - 0.5) * 1.4;
      // Asymmetric sumi-e brush profile: bold expressive shoulder near s=0.26, tapering
      // gracefully down to a dry-brush hair at the tail (s -> 0) and refined tip (s -> 1).
      const shoulder = Math.sin(Math.pow(s, 0.72) * Math.PI);
      const asym = 1.0 - 0.58 * s;
      const halfStroke = 0.16 + shoulder * (0.65 + 1.75 * asym);
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      outer.push({ x: cx + cosA * (r + halfStroke), y: cy + sinA * (r + halfStroke) });
      inner.push({ x: cx + cosA * (r - halfStroke), y: cy + sinA * (r - halfStroke) });
    }

    const tailPt = outer[0];
    const headPt = outer[ENSO_SEGMENTS];
    const strokeGrad = ctx.createLinearGradient(tailPt.x, tailPt.y, headPt.x, headPt.y);
    strokeGrad.addColorStop(0.0, pal.ensoTailColor);
    strokeGrad.addColorStop(0.28, pal.ensoMidColor);
    strokeGrad.addColorStop(0.82, pal.ensoHeadColor);
    strokeGrad.addColorStop(1.0, pal.ensoMidColor);

    ctx.save();
    ctx.globalAlpha = state.ensoOpacity * state.artOpacity;
    ctx.beginPath();
    ctx.moveTo(outer[0].x, outer[0].y);
    for (let i = 1; i <= ENSO_SEGMENTS; i++) {
      ctx.lineTo(outer[i].x, outer[i].y);
    }
    for (let i = ENSO_SEGMENTS; i >= 0; i--) {
      ctx.lineTo(inner[i].x, inner[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = strokeGrad;
    ctx.fill();

    // Glowing comet bead at the calligraphic drawing tip.
    if (state.ensoHeadAlpha > 0.01) {
      const tipAngle = state.ensoStartAngle + state.ensoSweepAngle;
      const tipR = baseRadius + Math.sin(tipAngle * 2.0 + 0.6) * 2.8 + Math.cos(tipAngle * 3.0 - 0.5) * 1.4;
      const tx = cx + Math.cos(tipAngle) * tipR;
      const ty = cy + Math.sin(tipAngle) * tipR;
      ctx.globalAlpha = state.ensoHeadAlpha * state.artOpacity;
      const glow = ctx.createRadialGradient(tx, ty, 0, tx, ty, 13);
      glow.addColorStop(0, pal.ensoHeadCore);
      glow.addColorStop(0.35, pal.ensoHeadGlow);
      glow.addColorStop(1, 'rgba(255, 160, 80, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(tx, ty, 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.ensoHeadCore;
      ctx.beginPath();
      ctx.arc(tx, ty, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawDiamondStar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    arm: number,
    fillColor: string,
    centerColor: string
  ): void {
    const waist = arm * 0.16;
    ctx.beginPath();
    ctx.moveTo(x, y - arm);
    ctx.quadraticCurveTo(x + waist, y - waist, x + arm, y);
    ctx.quadraticCurveTo(x + waist, y + waist, x, y + arm);
    ctx.quadraticCurveTo(x - waist, y + waist, x - arm, y);
    ctx.quadraticCurveTo(x - waist, y - waist, x, y - arm);
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();

    // Crisp luminous center jewel.
    ctx.fillStyle = centerColor;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.8, arm * 0.15), 0, Math.PI * 2);
    ctx.fill();
  }

  private drawMotes(
    ctx: CanvasRenderingContext2D,
    motes: MoteFrame[],
    pal: SplashPalette,
    foreground: boolean
  ): void {
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const coreColor = m.warm ? pal.moteWarmCore : pal.moteCoolCore;
      const haloColor = m.warm ? pal.moteWarmHalo : pal.moteCoolHalo;
      const zeroColor = m.warm ? pal.moteWarmZero : pal.moteCoolZero;
      const haloR = m.radius * (foreground ? 3.4 : 3.6);

      ctx.save();
      ctx.globalAlpha = m.opacity * (foreground ? 0.92 : 0.72);

      // Soft luminous pearl halo.
      const glow = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, haloR);
      glow.addColorStop(0.0, coreColor);
      glow.addColorStop(0.32, haloColor);
      glow.addColorStop(1.0, zeroColor);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(m.x, m.y, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Tiny crisp pearl heart keeps motes sparkling instead of looking like faint smudges.
      ctx.fillStyle = pal.starCenter;
      ctx.globalAlpha = m.opacity * (foreground ? 0.90 : 0.65);
      ctx.beginPath();
      ctx.arc(m.x, m.y, Math.max(0.75, m.radius * 0.36), 0, Math.PI * 2);
      ctx.fill();

      // Cut-jewel 4-point tapered diamond star on foreground motes (visible in BOTH Light & Dark!).
      if (foreground && m.starFlare > 0.08) {
        const arm = m.radius * (2.5 + m.starFlare * 2.8);
        ctx.globalAlpha = m.opacity * (0.45 + m.starFlare * 0.52);
        this.drawDiamondStar(
          ctx,
          m.x,
          m.y,
          arm,
          m.warm ? pal.starFillWarm : pal.starFillCool,
          pal.starCenter
        );
      }
      ctx.restore();
    }
  }

  private glyphColor(): string {
    return resolveSplashPalette(this.dark).wordInk;
  }

  private taglineColor(): string {
    return resolveSplashPalette(this.dark).taglineInk;
  }

  private ruleGradient(): LinearGradientOptions {
    const pal = resolveSplashPalette(this.dark);
    return {
      angle: 90,
      colors: [[pal.ruleEdge, 0], [pal.ruleTint, 0.5], [pal.ruleEdge, 1]],
    };
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // Layer 0: Theme-matched backdrop — dissolves strictly after splash typography clears.
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.dark ? '#161210' : '#FFFFFF')
        .opacity(this.frame.backdropOpacity);

      // Layer 1: Back artistic Canvas (elliptical glow, 3 organza ribbons, sumi-e enso, pearls).
      Canvas(this.backCtx)
        .width('100%')
        .height('100%')
        .onReady(() => {
          this.backReady = true;
          this.renderCanvases(this.frame);
          this.beginTimelineIfReady(false);
        })
        .onAreaChange((_oldArea, newArea) => {
          const w = Number(newArea.width);
          const h = Number(newArea.height);
          if (w > 0 && h > 0 && (Math.abs(w - this.stageW) > 1 || Math.abs(h - this.stageH) > 1)) {
            this.stageW = w;
            this.stageH = h;
            this.frame = evaluateSplashFrame(
              this.frame.progress,
              this.landsInSnow,
              this.reduceMotion,
              this.stageW,
              this.stageH
            );
            this.renderCanvases(this.frame);
          }
        });

      // Layer 2: Living Hero Fox — syncLoad(true) guarantees zero blank-frame decode flicker.
      Image($r('app.media.onboarding_fox'))
        .width(this.frame.foxSize)
        .height(this.frame.foxSize)
        .objectFit(ImageFit.Contain)
        .syncLoad(true)
        .opacity(this.frame.foxOpacity)
        .translate({ x: this.frame.foxX, y: this.frame.foxY })
        .scale({ x: this.frame.foxScaleX, y: this.frame.foxScaleY })
        .rotate({ angle: this.frame.foxAngle });

      // Layer 3: Front artistic Canvas (lower-collar champagne silk scarf & 4-point diamond stars).
      Canvas(this.frontCtx)
        .width('100%')
        .height('100%')
        .onReady(() => {
          this.frontReady = true;
          this.renderCanvases(this.frame);
          this.beginTimelineIfReady(false);
        });

      // Layer 4: Localized wordmark, golden hairline rule, and tagline.
      Column() {
        Row({ space: 2.4 }) {
          Text(splashWordmarkPart(this.wordmark, 0))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(36)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.glyphColor())
            .opacity(this.frame.glyph0.opacity)
            .translate({ x: this.frame.glyph0.translateX, y: this.frame.glyph0.translateY })
            .scale({ x: this.frame.glyph0.scale, y: this.frame.glyph0.scale });
          Text(splashWordmarkPart(this.wordmark, 1))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(36)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.glyphColor())
            .opacity(this.frame.glyph1.opacity)
            .translate({ x: this.frame.glyph1.translateX, y: this.frame.glyph1.translateY })
            .scale({ x: this.frame.glyph1.scale, y: this.frame.glyph1.scale });
          Text(splashWordmarkPart(this.wordmark, 2))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(36)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.glyphColor())
            .opacity(this.frame.glyph2.opacity)
            .translate({ x: this.frame.glyph2.translateX, y: this.frame.glyph2.translateY })
            .scale({ x: this.frame.glyph2.scale, y: this.frame.glyph2.scale });
          Text(splashWordmarkPart(this.wordmark, 3))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(36)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.glyphColor())
            .opacity(this.frame.glyph3.opacity)
            .translate({ x: this.frame.glyph3.translateX, y: this.frame.glyph3.translateY })
            .scale({ x: this.frame.glyph3.scale, y: this.frame.glyph3.scale });
          Text(splashWordmarkPart(this.wordmark, 4))
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(36)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.glyphColor())
            .opacity(this.frame.glyph4.opacity)
            .translate({ x: this.frame.glyph4.translateX, y: this.frame.glyph4.translateY })
            .scale({ x: this.frame.glyph4.scale, y: this.frame.glyph4.scale });
        }
        .justifyContent(FlexAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText(this.wordmark);

        // Center-expanding warm amber hairline rule.
        Row()
          .width(this.frame.ruleWidth)
          .height(1.0)
          .margin({ top: 11 })
          .borderRadius(1)
          .linearGradient(this.ruleGradient())
          .opacity(this.frame.ruleOpacity);

        if (this.tagline.length > 0) {
          Text(this.tagline)
            .fontSize(13)
            .letterSpacing(1.0)
            .fontColor(this.taglineColor())
            .margin({ top: 13 })
            .opacity(this.frame.taglineOpacity)
            .translate({ y: this.frame.taglineY });
        }
      }
      .alignItems(HorizontalAlign.Center)
      .translate({ y: this.frame.wordBaseY });
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(this.frame.passthrough ? HitTestMode.None : HitTestMode.Block);
  }
}
