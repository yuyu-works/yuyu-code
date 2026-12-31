import { curves } from '@kit.ArkUI';
import { vibrator } from '@kit.SensorServiceKit';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { usageStyle } from './UsageStyle';

export function usageHaptic(): void {
  try {
    vibrator.startVibration({ type: 'preset', effectId: 'haptic.effect.soft', count: 1 },
      { id: 0, usage: 'touch' }).catch((): void => {});
  } catch {
    // Optional on devices without a motor.
  }
}

// Animate opposite corners independently so the leading edge arrives first.
@Component
export struct UsageHighlight {
  @Prop @Watch('place') index: number = 0;
  @Prop @Watch('place') columns: number = 1;
  @Prop @Watch('place') cellWidth: number = 0;
  @Prop @Watch('place') cellHeight: number = 0;
  @Prop gap: number = 0;
  @Prop radius: number = 9;
  @Prop fill: string = '';
  @Prop outlined: boolean = false;
  @Prop reduceMotion: boolean = false;
  @State private left: number = 0;
  @State private right: number = 0;
  @State private top: number = 0;
  @State private bottom: number = 0;
  private previous: number = -1;

  aboutToAppear(): void { this.place(); }

  private place(): void {
    const x = this.index % this.columns * (this.cellWidth + this.gap);
    const y = Math.floor(this.index / this.columns) * (this.cellHeight + this.gap);
    const immediate = this.reduceMotion || this.index < 0 || this.previous < 0 || this.previous === this.index;
    this.previous = this.index;
    if (immediate) {
      this.left = x;
      this.top = y;
      this.right = x + this.cellWidth;
      this.bottom = y + this.cellHeight;
      return;
    }
    const forward = x > this.left;
    const down = y > this.top;
    const curve = curves.cubicBezierCurve(0.25, 0.9, 0.3, 1);
    this.getUIContext().animateTo({ duration: 155, curve }, (): void => {
      if (forward) this.right = x + this.cellWidth;
      else this.left = x;
      if (down) this.bottom = y + this.cellHeight;
      else this.top = y;
    });
    this.getUIContext().animateTo({ duration: 225, curve }, (): void => {
      if (forward) this.left = x;
      else this.right = x + this.cellWidth;
      if (down) this.top = y;
      else this.bottom = y + this.cellHeight;
    });
  }

  build() {
    Row().width(this.cellWidth).height(this.cellHeight)
      .backgroundColor(this.outlined ? Color.Transparent : this.fill)
      .border({ width: this.outlined ? 2 : 0, color: this.fill }).borderRadius(this.radius)
      .shadow({ radius: this.outlined ? 0 : 3, color: usageStyle(false).line, offsetY: 1 })
      .scale({ x: (this.right - this.left) / Math.max(1, this.cellWidth),
        y: (this.bottom - this.top) / this.cellHeight, centerX: 0, centerY: 0 })
      .translate({ x: this.left, y: this.top }).opacity(this.index < 0 ? 0 : 1)
      .hitTestBehavior(HitTestMode.None);
  }
}

@Component
export struct UsagePicker {
  @Prop @Watch('fit') labels: string[] = [];
  @Prop @Watch('fit') counts: number[] = [];
  @Prop @Watch('reveal') index: number = 0;
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop @Watch('fit') step: number = 2;
  @Prop @Watch('fit') points: number = 14;
  @Prop heightVp: number = 38;
  @Prop tabs: boolean = false;
  @Prop stacked: boolean = false;
  @Prop badge: number = 0;
  @Prop tabHint: string = '';
  onPick: (index: number) => void = () => {};
  @State private span: number = 0;
  @State private track: number = 0;
  @State private compact: boolean = false;
  @State private pressed: boolean = false;
  private scroll: Scroller = new Scroller();
  private startX: number = 0;
  private startY: number = 0;
  private dragging: boolean = false;

  private measure(label: string, size: number): number {
    const ui = this.getUIContext();
    return ui.px2vp(Number(ui.getMeasureUtils().measureTextSize({
      textContent: label, fontSize: scaledFont(size, this.step) + 'fp', fontWeight: 500, maxLines: 1,
    }).width));
  }

  private fit(): void {
    if (!this.counts.length || this.span <= 0) return;
    let full = 0;
    let small = 0;
    for (let i = 0; i < this.labels.length; i++) {
      const count = String(this.counts[i] ?? 0);
      full = Math.max(full, this.measure(this.labels[i], this.points) + 4 + this.measure(count, 12.5));
      small = Math.max(small, this.measure(this.labels[i], this.points - 0.5) + 4 + this.measure(count, 12));
    }
    this.compact = (full + 8) * this.labels.length + 4 > this.span;
    this.track = Math.max(this.span, Math.ceil((small + 8) * this.labels.length + 4));
  }

  private reveal(): void {
    if (!this.counts.length || this.track <= this.span || this.index < 0) return;
    const start = (this.track - 4) * (this.index + 0.5) / this.labels.length + 2 - this.span / 2;
    this.scroll.scrollTo({ xOffset: Math.max(0, Math.min(this.track - this.span, start)),
      yOffset: 0, animation: !this.reduceMotion });
  }

  private pick(i: number): void {
    if (i === this.index || i < 0 || i >= this.labels.length) return;
    usageHaptic();
    this.onPick(i);
  }

  private touch(event: TouchEvent): void {
    if (this.counts.length && this.track > this.span) return;
    if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.pressed = false;
      return;
    }
    const point = event.touches[0];
    if (!point) return;
    if (event.type === TouchType.Down) {
      this.pressed = true;
      this.startX = point.x;
      this.startY = point.y;
      this.dragging = false;
    } else if (this.pressed && (this.dragging || Math.abs(this.stacked ? point.y - this.startY : point.x - this.startX) > 8)) {
      this.dragging = true;
      const ratio = this.stacked ? point.y / this.heightVp : point.x / this.span * this.labels.length;
      this.pick(Math.floor(ratio));
    }
  }

  @Builder
  private Track() {
    Stack({ alignContent: Alignment.TopStart }) {
      UsageHighlight({ index: this.index, columns: this.stacked ? 1 : this.labels.length,
        cellWidth: Math.max(0, (this.counts.length ? this.track : this.span) - 4) / (this.stacked ? 1 : this.labels.length),
        cellHeight: this.heightVp - 4, radius: this.tabs ? 11 : 9, reduceMotion: this.reduceMotion,
        fill: this.tabs ? usageStyle(this.dark).thumb : usageStyle(this.dark).smallThumb });
      Flex({ direction: this.stacked ? FlexDirection.Column : FlexDirection.Row }) {
        ForEach(this.labels, (label: string, i: number) => {
          Row({ space: this.counts.length ? 4 : 3 }) {
            Text(label).fontSize(scaledFont(this.points - (this.compact ? 0.5 : 0), this.step)).maxLines(1)
              .minFontSize(this.counts.length ? scaledFont(this.points - (this.compact ? 0.5 : 0), this.step) : 9)
              .maxFontSize(scaledFont(this.points - (this.compact ? 0.5 : 0), this.step)).flexShrink(1)
              .fontWeight(i === this.index || this.tabs ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(i === this.index ? this.palette.ink : this.palette.ink2);
            if (this.counts.length) {
              Text(String(this.counts[i] ?? 0)).fontSize(scaledFont(this.compact ? 12 : 12.5, this.step))
                .fontWeight(FontWeight.Medium).fontColor(this.palette.ink3).maxLines(1);
            }
            if (i === 1 && this.badge > 0) {
              Text(String(this.badge)).fontSize(11).fontColor(this.palette.dangerStrong)
                .padding({ left: 4, right: 4 }).borderRadius(7).backgroundColor(this.palette.dangerTint);
            }
          }.width(this.stacked ? '100%' : 100 / this.labels.length + '%')
          .height(this.heightVp - 4).justifyContent(FlexAlign.Center)
          .accessibilityGroup(true).accessibilitySelected(this.index === i)
          .accessibilityText(label + this.tabHint + (this.counts.length ? ' ' + this.counts[i] :
            i === 1 && this.badge ? ' ' + this.badge : ''))
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.pick(i));
        }, (label: string, i: number): string => i + label);
      }.width('100%').height((this.heightVp - 4) * (this.stacked ? this.labels.length : 1));
    }.width(this.counts.length && this.track > 0 ? this.track : '100%').padding(2).borderRadius(this.tabs ? 13 : 11)
      .backgroundColor(this.tabs ? usageStyle(this.dark).rail : usageStyle(this.dark).smallRail)
      .scale({ x: this.pressed && !this.reduceMotion ? 0.965 : 1, y: this.pressed && !this.reduceMotion ? 0.965 : 1 })
      .onSizeChange((_old, area): void => {
        if (this.counts.length) this.reveal();
        else this.span = Number(area.width);
      })
      .onTouch((event: TouchEvent): void => this.touch(event));
  }

  build() {
    if (this.counts.length) {
      Scroll(this.scroll) {
        this.Track();
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').height(this.heightVp)
        .borderRadius(11).onSizeChange((_old, area): void => { this.span = Number(area.width); this.fit(); });
    } else {
      this.Track();
    }
  }
}
