// Floating centered Liquid Glass PlanStrip capsule with custom segmented PlanProgressRing
// and in-place anchored .bindPopup() popover (1:1 parity with Kettu for iOS PlanStrip.swift).

import { currentPlanStep } from '@yuyu/kit';
import type { PlanStep } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

export function planStripVisible(steps: PlanStep[], running: boolean): boolean {
  if (steps.length === 0) return false;
  if (running) return true;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].status !== 'done') return true;
  }
  return false;
}

function planGlassOptions(isDark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

@Component
export struct PlanProgressRing {
  @Prop @Watch('redraw') steps: PlanStep[] = [];
  @Prop @Watch('redraw') running: boolean = false;
  @Prop @Watch('redraw') palette: ThemePalette;
  @Prop ringSize: number = 15;
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private ready: boolean = false;

  private redraw(): void {
    if (!this.ready) return;
    const size = this.ringSize;
    const cx = size / 2;
    const cy = size / 2;
    const lineWidth = 2;
    const radius = Math.max(2, (size - lineWidth) / 2);
    this.ctx.clearRect(0, 0, size, size);
    const total = this.steps.length;
    if (total === 0) return;

    const doneCount = this.steps.filter((s: PlanStep): boolean => s.status === 'done').length;
    const activeCount = this.steps.filter((s: PlanStep): boolean => s.status === 'in_progress').length;
    const allDone = doneCount >= total;
    const ended = !this.running && !allDone;
    const startOffset = -Math.PI / 2;
    const twoPi = Math.PI * 2;
    this.ctx.lineWidth = lineWidth;
    this.ctx.lineCap = 'round';

    if (total === 1) {
      this.ctx.beginPath();
      this.ctx.arc(cx, cy, radius, 0, twoPi);
      this.ctx.strokeStyle = allDone
        ? this.palette.ok
        : activeCount > 0 && !ended
          ? this.palette.control
          : this.palette.ringTrack;
      this.ctx.stroke();
      return;
    }

    if (total <= 12) {
      const gap = 0.06 * twoPi;
      const segAngle = Math.max(0.05, (twoPi - gap * total) / total);
      for (let i = 0; i < total; i++) {
        const step = this.steps[i];
        const a0 = startOffset + i * (segAngle + gap);
        const a1 = a0 + segAngle;
        this.ctx.beginPath();
        this.ctx.arc(cx, cy, radius, a0, a1);
        if (step.status === 'done') {
          this.ctx.strokeStyle = ended ? this.palette.faint : this.palette.ok;
        } else if (step.status === 'in_progress' && !ended) {
          this.ctx.strokeStyle = this.palette.control;
        } else {
          this.ctx.strokeStyle = this.palette.ringTrack;
        }
        this.ctx.stroke();
      }
      return;
    }

    // Continuous ring for plans with >12 steps.
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, radius, 0, twoPi);
    this.ctx.strokeStyle = this.palette.ringTrack;
    this.ctx.stroke();

    const doneFrac = Math.min(1, doneCount / total);
    if (doneFrac > 0) {
      this.ctx.beginPath();
      this.ctx.arc(cx, cy, radius, startOffset, startOffset + doneFrac * twoPi);
      this.ctx.strokeStyle = ended ? this.palette.faint : this.palette.ok;
      this.ctx.stroke();
    }
    if (activeCount > 0 && !ended && doneFrac < 1) {
      const actStart = startOffset + doneFrac * twoPi;
      const actSpan = Math.max(0.15, (activeCount / total) * twoPi);
      this.ctx.beginPath();
      this.ctx.arc(cx, cy, radius, actStart, Math.min(startOffset + twoPi, actStart + actSpan));
      this.ctx.strokeStyle = this.palette.control;
      this.ctx.stroke();
    }
  }

  build() {
    Canvas(this.ctx)
      .width(this.ringSize)
      .height(this.ringSize)
      .onReady((): void => {
        this.ready = true;
        this.redraw();
      });
  }
}

@Component
struct PlanStepMark {
  @Prop status: 'pending' | 'in_progress' | 'done' = 'pending';
  @Prop palette: ThemePalette;

  build() {
    if (this.status === 'done') {
      Stack({ alignContent: Alignment.Center }) {
        Circle().width(16).height(16).fill(this.palette.ok);
        YuyuIcon({ icon: 'check', iconSize: 10, tint: '#FFFFFF' });
      }
      .width(16)
      .height(16);
    } else if (this.status === 'in_progress') {
      Stack({ alignContent: Alignment.Center }) {
        Circle()
          .width(15)
          .height(15)
          .fill(Color.Transparent)
          .stroke(this.palette.control)
          .strokeWidth(2);
        Circle()
          .width(5)
          .height(5)
          .fill(this.palette.control);
      }
      .width(16)
      .height(16);
    } else {
      Circle()
        .width(15)
        .height(15)
        .fill(Color.Transparent)
        .stroke(this.palette.lineStrong)
        .strokeWidth(1.5);
    }
  }
}

@Component
export struct PlanStrip {
  @Prop steps: PlanStep[] = [];
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop running: boolean = false;
  @Prop label: string = '';
  @Prop textSizeIndex: number = 2;
  @State expanded: boolean = false;

  private activeIndex(): number {
    return currentPlanStep(this.steps);
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  @Builder
  private PlanPopover() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column()
        .width('100%')
        .height('100%')
        .borderRadius(16)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, planGlassOptions(this.isDark, this.palette.card));
      if (this.isDark) {
        Column().width('100%').height('100%').borderRadius(16).backgroundColor('#14FFFFFF');
      }
      Scroll() {
        Column({ space: 2 }) {
          ForEach(this.steps, (step: PlanStep, index: number) => {
            Row({ space: 10 }) {
              PlanStepMark({ status: step.status, palette: this.palette })
                .margin({ top: 2 });
              Text(step.title)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .lineHeight(scaledFont(19, this.textSizeIndex))
                .fontWeight(index === this.activeIndex() ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(step.status === 'done' ? this.palette.ink3 : this.palette.ink)
                .maxLines(4)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(12)
            .backgroundColor(index === this.activeIndex() ? this.palette.hover : Color.Transparent);
          }, (step: PlanStep, index: number): string => `${index}:${step.status}:${step.title}`);
        }
        .width('100%')
        .padding(6);
      }
      .width('100%')
      .constraintSize({ maxHeight: 332 })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width(316)
    .constraintSize({ maxWidth: '88%', maxHeight: 332 })
    .borderRadius(16)
    .clip(true)
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow({ radius: 18, color: this.isDark ? '#66000000' : '#26000000', offsetY: 6 });
  }

  build() {
    if (planStripVisible(this.steps, this.running)) {
      Row() {
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width('100%')
            .height('100%')
            .borderRadius(17)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, planGlassOptions(this.isDark, this.palette.card));
          if (this.isDark) {
            Column().width('100%').height('100%').borderRadius(17).backgroundColor('#14FFFFFF');
          }
          Row({ space: 7 }) {
            PlanProgressRing({ steps: this.steps, running: this.running, palette: this.palette, ringSize: 15 });
            Text(`${this.activeIndex() + 1}/${this.steps.length}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
            Text('·')
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .opacity(0.6);
            Text(this.steps[this.activeIndex()]?.title ?? '')
              .fontWeight(FontWeight.Medium)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 13, tint: this.palette.ink3 })
              .rotate({ angle: this.expanded ? 180 : 0 })
              .animation({ duration: 180, curve: Curve.EaseOut });
          }
          .alignItems(VerticalAlign.Center)
          .padding({ left: 11, right: 11 })
          .height(34);
        }
        .height(34)
        .constraintSize({ maxWidth: '88%' })
        .borderRadius(17)
        .clip(true)
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow({ radius: 10, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 3 })
        .accessibilityDescription(this.label)
        .onClick((): void => {
          this.expanded = !this.expanded;
        })
        .bindPopup(this.expanded, {
          builder: this.PlanPopover,
          placement: Placement.Bottom,
          targetSpace: 6,
          enableArrow: false,
          mask: false,
          autoCancel: true,
          popupColor: Color.Transparent,
          backgroundBlurStyle: BlurStyle.NONE,
          onStateChange: (event): void => {
            if (!event.isVisible) {
              this.expanded = false;
            }
          },
        });
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .padding({ left: 16, right: 16, top: 6, bottom: 4 })
      .hitTestBehavior(HitTestMode.Transparent);
    }
  }
}
