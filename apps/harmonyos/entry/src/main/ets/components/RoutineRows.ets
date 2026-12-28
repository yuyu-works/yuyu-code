// Routine list row and empty-state templates, ported 1:1 from Kettu for iOS
// RoutineRows.swift and RoutinesEmpty.swift.

import {
  routineExamples,
  routineRowStatus,
} from '@yuyu/kit';
import type {
  Routine,
  RoutineExample,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatRoutineSchedule,
  routineCopy,
  routineRowStatusLabel,
} from '../theme/RoutineStrings';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct RoutineRow {
  @Prop routine: Routine;
  @Prop hostName: string = '';
  @Prop showHost: boolean = false;
  @Prop hostOnline: boolean = true;
  @Prop projectName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop reduceMotion: boolean = false;
  onOpen?: (routine: Routine) => void;
  onToggle?: (routine: Routine, enabled: boolean) => void;
  onRunNow?: (routine: Routine) => void;
  onOpenActiveRun?: (routine: Routine) => void;
  onDuplicate?: (routine: Routine) => void;
  onDelete?: (routine: Routine) => void;

  private statusColor(): string {
    const st = routineRowStatus(this.routine);
    if (st.kind === 'waiting' || st.kind === 'running' || st.kind === 'starting' || st.kind === 'queued') {
      return this.palette.fox;
    }
    if (st.kind === 'failed') return this.palette.danger;
    if (st.kind === 'paused') return this.palette.warning;
    return this.palette.ink3;
  }

  private isWorking(): boolean {
    const st = routineRowStatus(this.routine);
    return st.kind === 'running' || st.kind === 'starting' || st.kind === 'queued';
  }

  private isWaiting(): boolean {
    return routineRowStatus(this.routine).kind === 'waiting';
  }

  private hasUnseenDot(): boolean {
    return this.routine.unseen.failed > 0 || this.routine.unseen.ended > 0;
  }

  private subtitleMeta(): string {
    const parts: string[] = [formatRoutineSchedule(this.routine.trigger.schedule, this.lang)];
    if (this.projectName.length > 0) parts.push(this.projectName);
    if (this.showHost && this.hostName.length > 0) parts.push(this.hostName);
    return parts.join(' · ');
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        // Leading indicator: TurnDots when working, fox dot when waiting, routines icon otherwise
        Stack({ alignContent: Alignment.Center }) {
          if (this.isWorking()) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 16,
              reduceMotion: this.reduceMotion,
            });
          } else if (this.isWaiting()) {
            Column()
              .width(10)
              .height(10)
              .borderRadius(5)
              .backgroundColor(this.palette.fox);
          } else {
            YuyuIcon({
              icon: 'routines',
              iconSize: 18,
              tint: this.routine.enabled ? this.palette.ink2 : this.palette.faint,
            });
          }
        }
        .width(26)
        .height(26);

        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(this.routine.name.length > 0 ? this.routine.name : this.routine.id)
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.routine.enabled ? this.palette.ink : this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (this.hasUnseenDot()) {
              Column()
                .width(7)
                .height(7)
                .borderRadius(3.5)
                .backgroundColor(this.routine.unseen.failed > 0 ? this.palette.danger : this.palette.control);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Text(routineRowStatusLabel(this.routine, this.lang))
            .fontSize(12.5)
            .fontWeight(this.isWaiting() || this.isWorking() ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.statusColor())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          Text(this.subtitleMeta())
            .fontSize(12)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Toggle({ type: ToggleType.Switch, isOn: this.routine.enabled })
          .selectedColor(this.palette.switchOn)
          .enabled(this.hostOnline)
          .onChange((isOn: boolean): void => {
            if (isOn !== this.routine.enabled && this.onToggle !== undefined) {
              this.onToggle(this.routine, isOn);
            }
          });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.isWaiting() && this.routine.activeRun?.sessionId !== undefined && this.onOpenActiveRun !== undefined) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'arrow-right', iconSize: 13, tint: this.palette.onFill });
              Text(routineCopy(this.lang).openRun)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(32)
          .padding({ left: 12, right: 12 })
          .borderRadius(10)
          .backgroundColor(this.palette.control)
          .onClick((): void => {
            if (this.onOpenActiveRun !== undefined) this.onOpenActiveRun(this.routine);
          });
        }
        .width('100%')
        .padding({ left: 36 });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({
      width: this.isWaiting() ? 1 : 0.75,
      color: this.isWaiting() ? this.palette.attRing : this.palette.lineSubtle,
    })
    .onClick((): void => {
      if (this.onOpen !== undefined) this.onOpen(this.routine);
    })
    .bindContextMenu(this.RowMenu(), ResponseType.LongPress);
  }

  @Builder
  private RowMenu() {
    Menu() {
      if (this.hostOnline && this.onRunNow !== undefined) {
        MenuItem({ content: routineCopy(this.lang).runNow })
          .onClick((): void => {
            if (this.onRunNow !== undefined) this.onRunNow(this.routine);
          });
      }
      if (this.hostOnline && this.onToggle !== undefined) {
        MenuItem({ content: this.routine.enabled ? routineCopy(this.lang).turnOff : routineCopy(this.lang).turnOn })
          .onClick((): void => {
            if (this.onToggle !== undefined) this.onToggle(this.routine, !this.routine.enabled);
          });
      }
      if (this.hostOnline && this.onDuplicate !== undefined) {
        MenuItem({ content: routineCopy(this.lang).duplicate })
          .onClick((): void => {
            if (this.onDuplicate !== undefined) this.onDuplicate(this.routine);
          });
      }
      if (this.hostOnline && this.onDelete !== undefined) {
        MenuItem({ content: routineCopy(this.lang).deleteEllipsis })
          .contentFontColor(this.palette.danger)
          .onClick((): void => {
            if (this.onDelete !== undefined) this.onDelete(this.routine);
          });
      }
    }
  }
}

@Component
export struct RoutinesEmptyState {
  @Prop hasOnlineHost: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onCreateBlank?: () => void;
  onSelectTemplate?: (template: RoutineExample) => void;

  private examples(): RoutineExample[] {
    return routineExamples(this.lang === 'zh-CN');
  }

  build() {
    Column({ space: 18 }) {
      Column({ space: 8 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.hasOnlineHost ? 'routines' : 'computer',
            iconSize: 24,
            tint: this.palette.ink3,
          });
        }
        .width(52)
        .height(52)
        .borderRadius(26)
        .backgroundColor(this.palette.subtle);

        Text(this.hasOnlineHost ? routineCopy(this.lang).emptyHeadline : routineCopy(this.lang).noComputerTitle)
          .fontSize(17)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);

        Text(this.hasOnlineHost ? routineCopy(this.lang).emptyDetail : routineCopy(this.lang).noComputerDetail)
          .fontSize(13.5)
          .lineHeight(19)
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .padding({ left: 16, right: 16 });

        if (this.hasOnlineHost && this.onCreateBlank !== undefined) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.onFill });
              Text(routineCopy(this.lang).emptyAction)
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(40)
          .padding({ left: 18, right: 18 })
          .borderRadius(20)
          .backgroundColor(this.palette.control)
          .margin({ top: 6 })
          .onClick((): void => {
            if (this.onCreateBlank !== undefined) this.onCreateBlank();
          });
        }
      }
      .width('100%')
      .padding({ top: 24 })
      .alignItems(HorizontalAlign.Center);

      if (this.hasOnlineHost) {
        Column({ space: 8 }) {
          Text(routineCopy(this.lang).emptyTemplateHeading)
            .fontSize(12.5)
            .fontWeight(600)
            .fontColor(this.palette.ink3)
            .padding({ left: 4 });

          ForEach(
            this.examples(),
            (tpl: RoutineExample) => {
              Row({ space: 12 }) {
                Column({ space: 3 }) {
                  Text(tpl.name)
                    .fontSize(14.5)
                    .fontWeight(600)
                    .fontColor(this.palette.ink);
                  Text(tpl.prompt)
                    .fontSize(12.5)
                    .lineHeight(17)
                    .fontColor(this.palette.ink3)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(formatRoutineSchedule(tpl.schedule, this.lang))
                    .fontSize(11.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .margin({ top: 2 });
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
              }
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineSubtle })
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                if (this.onSelectTemplate !== undefined) this.onSelectTemplate(tpl);
              });
            },
            (tpl: RoutineExample): string => tpl.id,
          );
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
