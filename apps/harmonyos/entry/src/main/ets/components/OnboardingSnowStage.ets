// Paper snow stage behind the onboarding illustrations, ported from Kettu for Android
// OnboardingSnowStage: sky gradient, three static snow-dot grids and soft far / near hills.

@Component
export struct OnboardingSnowStage {
  @Prop @Watch('redraw') dark: boolean = false;
  @Prop @Watch('redraw') pageColor: string = '#FFFFFF';
  @Prop @Watch('redraw') showNearHill: boolean = true;
  @Prop @Watch('redraw') stageHeight: number = 340;
  @BuilderParam content: () => void = this.emptyContent;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private ready: boolean = false;

  @Builder
  emptyContent() {
  }

  redraw(): void {
    if (!this.ready) {
      return;
    }
    const ctx = this.ctx;
    const w = ctx.width;
    const h = ctx.height;
    if (w <= 0 || h <= 0) {
      return;
    }
    ctx.clearRect(0, 0, w, h);

    const sky = this.dark ? '#1F2A3D' : '#E8F0FC';
    const midSky = this.dark ? '#1A2230' : '#F0F5FD';
    const farHillA = this.dark ? '#1B2332' : '#F2F6FD';
    const farHillB = this.dark ? '#171D28' : '#F6F9FE';

    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, sky);
    gradient.addColorStop(0.7, midSky);
    gradient.addColorStop(1, this.pageColor);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);

    // Snow grids: [stepX, stepY, originX, originY, radius, alpha]
    const grids: number[][] = [
      [61, 67, 7, 12, 1.6, 0.85],
      [37, 41, 23, 5, 1.2, 0.65],
      [113, 97, 50, 40, 2.2, 0.78],
    ];
    for (let g = 0; g < grids.length; g++) {
      const grid = grids[g];
      ctx.fillStyle = `rgba(255,255,255,${grid[5]})`;
      for (let y = grid[3] + grid[1] / 2; y < h; y += grid[1]) {
        for (let x = grid[2] + grid[0] / 2; x < w; x += grid[0]) {
          ctx.beginPath();
          ctx.arc(x, y, grid[4], 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    this.oval(farHillA, -w * 0.45, h - 84, w * 1.15, 160);
    this.oval(farHillB, w * 0.25, h - 98, w * 1.15, 180);
    if (this.showNearHill) {
      this.oval(this.pageColor, -w * 0.22, h - 68, w * 1.44, 170);
    } else {
      const fade = ctx.createLinearGradient(0, h - 42, 0, h);
      fade.addColorStop(0, this.withAlpha(this.pageColor, 0));
      fade.addColorStop(1, this.pageColor);
      ctx.fillStyle = fade;
      ctx.fillRect(0, h - 42, w, 42);
    }
  }

  private oval(color: string, left: number, top: number, width: number, height: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(left + width / 2, top + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private withAlpha(hex: string, alpha: number): string {
    const raw = hex.replace('#', '');
    const rgb = raw.length === 8 ? raw.substring(2) : raw;
    const r = parseInt(rgb.substring(0, 2), 16);
    const g = parseInt(rgb.substring(2, 4), 16);
    const b = parseInt(rgb.substring(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  build() {
    Stack() {
      Canvas(this.ctx)
        .width('100%')
        .height('100%')
        .onReady(() => {
          this.ready = true;
          this.redraw();
        })
        .onAreaChange(() => {
          this.redraw();
        });
      this.content();
    }
    .width('100%')
    .height(this.stageHeight)
    .clip(true);
  }
}
