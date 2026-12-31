import type { SessionBoardWork } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { sessionStrings } from '../theme/SessionStrings';
import { boardStatusLabel } from '../yuyu/BoardStrings';
import { YuyuIcon } from './YuyuIcon';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct BoardWorkButton {
  @Prop work: SessionBoardWork;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage;
  @Prop reduceMotion: boolean = false;
  @Prop compact: boolean = false;
  @Prop textSizeIndex: number = 2;
  @State private available: number = 360;
  onOpen: () => void = (): void => {};

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private scaledWidth(base: number): number {
    const ui = this.getUIContext();
    return ui.px2vp(ui.fp2px(scaledFont(base, this.textSizeIndex)));
  }

  private short(): boolean {
    const both = this.work.taskCount > 0 && this.work.agentCount > 0;
    const width = both ? (this.zh() ? 334 : 400) : 280;
    const digits = String(this.work.taskCount).length + String(this.work.agentCount).length;
    return this.compact || this.available < this.scaledWidth(width + 8 * (digits - 2));
  }

  private tiny(): boolean {
    return this.available < this.scaledWidth(194);
  }

  private label(task: boolean, full: boolean): string {
    const count = task ? this.work.taskCount : this.work.agentCount;
    if (count === 0) return '';
    if (this.zh()) {
      const name = task ? '后台任务' : '子智能体';
      return full ? `${count} 个${name}` : (task ? '后台 ' : '子智能体 ') + count;
    }
    const noun = task ? 'background task' : 'sub-agent';
    return full ? `${count} ${noun}${count === 1 ? '' : 's'}` : (task ? 'Tasks ' : 'Agents ') + count;
  }

  private last(): string {
    if (this.work.unnamed) return this.zh() ? '上次仍在运行' : 'Previously running';
    return this.zh() ? `上次有 ${this.work.lastCount} 项运行中` : `Last running: ${this.work.lastCount}`;
  }

  @Builder
  private Count(task: boolean) {
    Row({ space: 4 }) {
      if (!this.short() || this.tiny()) {
        YuyuIcon({ icon: task ? 'terminal' : 'subagent', iconSize: 16, tint: this.palette.ink3 });
      }
      Text(this.tiny() ? String(task ? this.work.taskCount : this.work.agentCount)
        : this.label(task, !this.short()))
        .fontSize(scaledFont(this.short() ? 13 : 14, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
    }
  }

  build() {
    if (this.work.hasWork) {
      Row() {
        Row({ space: this.tiny() ? 4 : (this.available < 364 ? 6 : 9) }) {
          if (!this.work.live) {
            if (!this.short()) {
              Text(boardStatusLabel(this.work.status, this.language)).fontColor(this.palette.ink3).fontSize(14);
            }
            Text(this.last()).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink);
          } else {
            if (!this.tiny()) {
              Row({ space: 2 }) {
                ForEach([7, 16, 11, 6], (size: number, index: number) => {
                  WaveBar({ barHeight: size, delayMs: index * 220, ink: this.palette.fox, reduceMotion: this.reduceMotion });
                });
              }
            }
            if (!this.short() || this.work.unnamed) {
              Text(this.zh() ? '运行中' : 'Running')
                .fontWeight(FontWeight.Medium).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.fox);
              if (!this.work.unnamed) {
                Divider().vertical(true).height(14).color(this.palette.line);
              }
            }
            if (this.work.taskCount > 0) {
              this.Count(true);
            }
            if (this.short() && this.work.taskCount > 0 && this.work.agentCount > 0) {
              Divider().vertical(true).height(12).color(this.palette.line);
            }
            if (this.work.agentCount > 0) {
              this.Count(false);
            }
          }
          if (!this.tiny()) {
            YuyuIcon({ icon: 'chevron-up', iconSize: 14, tint: this.palette.ink3 });
          }
        }
        .constraintSize({ minHeight: this.short() ? 32 : 44, maxWidth: '100%' })
        .padding({ left: this.short() ? 9 : 11, right: this.short() ? 9 : 11 })
        .backgroundColor(this.palette.card)
        .borderRadius(24)
        .border({ width: 0.6, color: this.palette.line })
        .shadow({ radius: 7, color: this.palette.line, offsetY: 2 })
        .responseRegion(minTouchRegion(this.short() ? 32 : 44))
        .accessibilityGroup(true)
        .accessibilityText(sessionStrings(this.language).panelBoard + ', ' +
          (this.work.live ? (this.zh() ? '运行中 ' : 'Running ') + this.label(true, true) + ' ' + this.label(false, true)
            : boardStatusLabel(this.work.status, this.language) + ' ' + this.last()))
        .onClick((): void => this.onOpen());
      }
      .constraintSize({ minHeight: 44 })
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .onAreaChange((_old: Area, area: Area): void => {
        this.available = Number(area.width);
      });
    }
  }
}

@Component
struct WaveBar {
  @Prop barHeight: number;
  @Prop delayMs: number;
  @Prop ink: ResourceColor;
  @Prop reduceMotion: boolean;
  @State private factor: number = 1;

  build() {
    Row()
      .width(2.5).height(this.barHeight).borderRadius(2).backgroundColor(this.ink)
      .scale({ y: this.reduceMotion ? 1 : this.factor })
      .onAppear((): void => {
        if (this.reduceMotion) return;
        this.getUIContext().animateTo({
          duration: 1250, delay: this.delayMs, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate,
        }, (): void => {
          this.factor = 0.52;
        });
      });
  }
}
