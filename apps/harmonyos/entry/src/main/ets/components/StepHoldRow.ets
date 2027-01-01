// Tucked row above a workflow step session's composer when the user holds the step
// (stopped it or spoke into it) or when the workflow has been stopped.
// Shares visual styling with ComposerQueue cards, adapts via text measurement between
// single-line, two-line equal-width buttons, and stacked buttons without language checks,
// and guarantees >= 44vp tappable button height and screen-reader accessibility.

import type { StepHoldBarKind } from '@yuyu/kit';
import { SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

const TUCK_VP: number = 14;
const ROW_FONT_FP: number = 14;
const MIN_TOUCH_HEIGHT_VP: number = 44;

interface StepHoldActionItem {
  id: 'go' | 'stop' | 'origin';
  label: string;
  primary: boolean;
  enabled: boolean;
}

@Component
export struct StepHoldRow {
  @Prop kind: StepHoldBarKind = 'stopped';
  @Prop stepName: string = '';
  @Prop canReturnToOrigin: boolean = false;
  @Prop busy: boolean = false;
  @Prop online: boolean = true;
  @Prop canKeepGoing: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) systemFontScale: number = 1;
  @State private cardWidth: number = 0;

  onKeepGoing: () => void = () => {};
  onStopWorkflow: () => void = () => {};
  onReturnToOrigin: () => void = () => {};

  private iconName(): string {
    return this.kind === 'workflow_stopped' ? 'stop-circle' : 'pause-circle';
  }

  private promptText(): string {
    const c = workflowCopy(this.lang);
    if (this.kind === 'workflow_stopped') return c.holdWorkflowStoppedPrompt;
    if (this.kind === 'talking') return c.holdTalkingPrompt.replace('{step}', this.stepName);
    return c.holdStoppedPrompt;
  }

  private actions(): StepHoldActionItem[] {
    const c = workflowCopy(this.lang);
    const stopEnabled = this.online && !this.busy;
    const goEnabled = stopEnabled && this.canKeepGoing;
    if (this.kind === 'stopped') {
      return [
        { id: 'go', label: c.holdKeepGoing, primary: false, enabled: goEnabled },
        { id: 'stop', label: c.cancelTask, primary: true, enabled: stopEnabled },
      ];
    }
    if (this.kind === 'talking') {
      return [
        { id: 'stop', label: c.cancelTask, primary: false, enabled: stopEnabled },
        { id: 'go', label: c.holdKeepGoing, primary: true, enabled: goEnabled },
      ];
    }
    if (!this.canReturnToOrigin) return [];
    return [
      { id: 'origin', label: c.holdBackToOrigin, primary: false, enabled: true },
    ];
  }

  private runAction(id: 'go' | 'stop' | 'origin'): void {
    if (id === 'go') {
      if (this.online && this.canKeepGoing && !this.busy) this.onKeepGoing();
    } else if (id === 'stop') {
      if (this.online && !this.busy) this.onStopWorkflow();
    } else {
      this.onReturnToOrigin();
    }
  }

  private measureTextVp(content: string, weight: FontWeight): number {
    const ui = this.getUIContext();
    const size = ui.getMeasureUtils().measureTextSize({
      textContent: content,
      fontSize: scaledFont(ROW_FONT_FP, this.textSizeIndex),
      fontWeight: weight,
      maxLines: 1,
    });
    return Math.ceil(ui.px2vp(Number(size.width)));
  }

  private fitsSingleLine(): boolean {
    if (this.cardWidth <= 0 || this.systemFontScale <= 0) return false;
    const items = this.actions();
    const promptVp = this.measureTextVp(this.promptText(), FontWeight.Normal);
    let needed = 12 + 16 + 8 + promptVp;
    if (items.length > 0) {
      needed += 8 + 6;
      for (let i = 0; i < items.length; i++) {
        const pad = items[i].primary ? 20 : 18;
        needed += this.measureTextVp(items[i].label, FontWeight.Medium) + pad + 2;
      }
      needed += 2 * Math.max(0, items.length - 1);
    } else {
      needed += 12;
    }
    return needed <= this.cardWidth;
  }

  private fitsSideBySideButtons(): boolean {
    const items = this.actions();
    if (items.length <= 1) return true;
    if (this.cardWidth <= 0 || this.systemFontScale <= 0) return true;
    const avail = this.cardWidth - 24;
    const half = (avail - 8 * (items.length - 1)) / items.length;
    for (let i = 0; i < items.length; i++) {
      const needed = this.measureTextVp(items[i].label, FontWeight.Medium) + 20 + 2;
      if (needed > half) return false;
    }
    return true;
  }

  private actionKey(item: StepHoldActionItem): string {
    return `${item.id}:${item.label}:${item.primary ? 1 : 0}:${item.enabled ? 1 : 0}`;
  }

  @Builder
  private InlineActionButton(item: StepHoldActionItem) {
    Button({ type: ButtonType.Normal }) {
      Row() {
        Text(item.label)
          .fontSize(scaledFont(ROW_FONT_FP, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(item.primary ? this.palette.primaryInk : this.palette.ink2)
          .maxLines(1);
      }
      .constraintSize({ minHeight: 30 })
      .padding({ left: item.primary ? 10 : 9, right: item.primary ? 10 : 9, top: 5, bottom: 5 })
      .borderRadius(9)
      .backgroundColor(item.primary ? this.palette.primaryBg : Color.Transparent)
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center);
    }
    .constraintSize({ minHeight: MIN_TOUCH_HEIGHT_VP })
    .padding(0)
    .backgroundColor(Color.Transparent)
    .borderRadius(9)
    .enabled(item.enabled)
    .opacity(item.enabled ? 1 : 0.45)
    .accessibilityText(item.label)
    .onClick((): void => this.runAction(item.id));
  }

  @Builder
  private BlockActionButton(item: StepHoldActionItem, singleLine: boolean) {
    Button({ type: ButtonType.Normal }) {
      Row() {
        Text(item.label)
          .fontSize(scaledFont(ROW_FONT_FP, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(item.primary ? this.palette.primaryInk : this.palette.ink)
          .textAlign(TextAlign.Center)
          .maxLines(singleLine ? 1 : 3);
      }
      .width('100%')
      .constraintSize({ minHeight: 34 })
      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .borderRadius(9)
      .backgroundColor(item.primary ? this.palette.primaryBg : this.palette.card)
      .border(item.primary ? { width: 0 } : { width: 0.5, color: this.palette.line })
      .justifyContent(FlexAlign.Center)
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .constraintSize({ minHeight: MIN_TOUCH_HEIGHT_VP })
    .padding(0)
    .backgroundColor(Color.Transparent)
    .borderRadius(9)
    .enabled(item.enabled)
    .opacity(item.enabled ? 1 : 0.45)
    .accessibilityText(item.label)
    .onClick((): void => this.runAction(item.id));
  }

  @Builder
  private SingleLineBody() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: this.iconName(), iconSize: 16, tint: this.palette.ink2 })
        .accessibilityLevel('no');
      Text(this.promptText())
        .fontSize(scaledFont(ROW_FONT_FP, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .layoutWeight(1);
      if (this.actions().length > 0) {
        Row({ space: 2 }) {
          ForEach(
            this.actions(),
            (item: StepHoldActionItem) => {
              this.InlineActionButton(item);
            },
            (item: StepHoldActionItem): string => this.actionKey(item),
          );
        }
        .alignItems(VerticalAlign.Center);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({
      left: 12,
      right: this.actions().length > 0 ? 6 : 12,
      top: 2,
      bottom: 2,
    })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private TwoLineBody() {
    Column({ space: this.actions().length > 0 ? 4 : 0 }) {
      Row({ space: 8 }) {
        Column() {
          YuyuIcon({ icon: this.iconName(), iconSize: 16, tint: this.palette.ink2 });
        }
        .padding({ top: 2 })
        .accessibilityLevel('no');
        Text(this.promptText())
          .fontSize(scaledFont(ROW_FONT_FP, this.textSizeIndex))
          .lineHeight(scaledFont(20, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      if (this.actions().length > 0) {
        if (this.fitsSideBySideButtons()) {
          Row({ space: 8 }) {
            ForEach(
              this.actions(),
              (item: StepHoldActionItem) => {
                Column() {
                  this.BlockActionButton(item, true);
                }
                .layoutWeight(1);
              },
              (item: StepHoldActionItem): string => this.actionKey(item),
            );
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        } else {
          Column({ space: 4 }) {
            ForEach(
              this.actions(),
              (item: StepHoldActionItem) => {
                this.BlockActionButton(item, false);
              },
              (item: StepHoldActionItem): string => this.actionKey(item),
            );
          }
          .width('100%');
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({
      left: 12,
      right: 12,
      top: 11,
      bottom: this.actions().length > 0 ? 4 : 11,
    });
  }

  build() {
    Column() {
      Column() {
        if (this.fitsSingleLine()) {
          this.SingleLineBody();
        } else {
          this.TwoLineBody();
        }
      }
      .width('100%')
      .padding({ bottom: TUCK_VP })
      .borderRadius({ topLeft: 16, topRight: 16, bottomLeft: 0, bottomRight: 0 })
      .backgroundColor(this.palette.subtle)
      .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: this.palette.line })
      .onAreaChange((_old: Area, next: Area): void => {
        const w = Number(next.width);
        if (w > 0 && Math.abs(w - this.cardWidth) >= 1) {
          this.cardWidth = w;
        }
      });
    }
    .width('100%')
    .padding({ left: 14, right: 14 })
    .margin({ bottom: -TUCK_VP });
  }
}
