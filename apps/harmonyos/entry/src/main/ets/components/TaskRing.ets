// Segmented workflow task progress ring and leading disc mark, ported 1:1 from Kettu for iOS
// TaskRing.swift & TaskMark.swift.

import { LengthMetricsUnit } from '@kit.ArkUI';

@Component
export struct TaskRing {
  /** Comma-joined StepState values so ArkUI V1 @Watch reliably observes step state changes. */
  @Prop @Watch('onStateChange') statesKey: string = '';
  @Prop @Watch('redraw') ended: boolean = false;
  @Prop @Watch('redraw') ringSize: number = 21;
  @Prop @Watch('redraw') strokeWidth: number = 2.8;
  @Prop @Watch('redraw') okColor: string = '#3FBF86';
  @Prop @Watch('redraw') foxColor: string = '#F2581B';
  @Prop @Watch('redraw') amberColor: string = '#D4A017';
  @Prop @Watch('redraw') dangerColor: string = '#E5605A';
  @Prop @Watch('redraw') trackColor: string = '#1FFFFFFF';
  @Prop @Watch('redraw') offColor: string = '#14FFFFFF';
  @Prop @Watch('onStateChange') reduceMotion: boolean = false;

  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;
  private breathTimer: number = -1;
  private breathOpacity: number = 1;

  aboutToAppear(): void {
    this.syncBreathTimer();
  }

  aboutToDisappear(): void {
    this.stopBreathTimer();
  }

  onStateChange(): void {
    this.syncBreathTimer();
    this.redraw();
  }

  private hasRunning(): boolean {
    if (this.statesKey.length === 0) return false;
    const parts = this.statesKey.split(',');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === 'running') return true;
    }
    return false;
  }

  private syncBreathTimer(): void {
    const shouldBreathe = !this.reduceMotion && this.hasRunning();
    if (shouldBreathe && this.breathTimer < 0) {
      this.breathTimer = setInterval((): void => {
        const phase = ((Date.now() / 1000) % 1.6) / 1.6;
        this.breathOpacity = 0.62 + 0.38 * Math.cos(phase * 2 * Math.PI);
        this.redraw();
      }, 66);
    } else if (!shouldBreathe && this.breathTimer >= 0) {
      this.stopBreathTimer();
      this.breathOpacity = 1;
    }
  }

  private stopBreathTimer(): void {
    if (this.breathTimer >= 0) {
      clearInterval(this.breathTimer);
      this.breathTimer = -1;
    }
  }

  private colorForState(state: string): string {
    if (this.ended && state !== 'done' && state !== 'error') {
      return this.offColor;
    }
    switch (state) {
      case 'done':
        return this.okColor;
      case 'running':
        return this.foxColor;
      case 'needs_you':
        return this.amberColor;
      case 'error':
        return this.dangerColor;
      default:
        return this.trackColor;
    }
  }

  redraw(): void {
    if (!this.ready) return;
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.ringSize);
    const linePx = this.getUIContext().vp2px(this.strokeWidth);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);

    const states: string[] = this.statesKey.length > 0 ? this.statesKey.split(',') : [];
    const count = Math.max(states.length, 1);
    const center = sizePx / 2;
    const radius = Math.max(1, center - linePx / 2);

    ctx.lineWidth = linePx;
    ctx.lineCap = 'round';

    if (states.length === 0) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = this.ended ? this.offColor : this.trackColor;
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2, false);
      ctx.stroke();
      return;
    }

    const stepFrac = 1 / count;
    // Past twelve steps segments join continuously, matching iOS TaskRing.
    const gapFrac = count > 12 || count === 1
      ? 0
      : (2.2 + this.strokeWidth) / (Math.PI * Math.max(4, this.ringSize - this.strokeWidth));
    const fullTurn = Math.PI * 2;
    const topOffset = -Math.PI / 2;

    for (let i = 0; i < count; i++) {
      const state = states[i];
      const startAngle = (i * stepFrac + gapFrac / 2) * fullTurn + topOffset;
      const endAngle = ((i + 1) * stepFrac - gapFrac / 2) * fullTurn + topOffset;
      if (endAngle <= startAngle) continue;
      ctx.globalAlpha = state === 'running' ? this.breathOpacity : 1;
      ctx.strokeStyle = this.colorForState(state);
      ctx.beginPath();
      ctx.arc(center, center, radius, startAngle, endAngle, false);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  build() {
    Canvas(this.ctx)
      .width(this.ringSize)
      .height(this.ringSize)
      .onReady(() => {
        this.ready = true;
        this.redraw();
      });
  }
}

@Component
export struct TaskMark {
  @Prop statesKey: string = '';
  @Prop ended: boolean = false;
  @Prop bubbleSize: number = 34;
  @Prop bubbleColor: string = '#2A2A2D';
  @Prop okColor: string = '#3FBF86';
  @Prop foxColor: string = '#F2581B';
  @Prop amberColor: string = '#D4A017';
  @Prop dangerColor: string = '#E5605A';
  @Prop trackColor: string = '#1FFFFFFF';
  @Prop offColor: string = '#14FFFFFF';
  @Prop reduceMotion: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      TaskRing({
        statesKey: this.statesKey,
        ended: this.ended,
        ringSize: Math.round(this.bubbleSize * 0.62 * 10) / 10,
        strokeWidth: this.bubbleSize >= 30 ? 2.8 : 2.2,
        okColor: this.okColor,
        foxColor: this.foxColor,
        amberColor: this.amberColor,
        dangerColor: this.dangerColor,
        trackColor: this.trackColor,
        offColor: this.offColor,
        reduceMotion: this.reduceMotion,
      });
    }
    .width(this.bubbleSize)
    .height(this.bubbleSize)
    .borderRadius(this.bubbleSize / 2)
    .backgroundColor(this.bubbleColor);
  }
}
