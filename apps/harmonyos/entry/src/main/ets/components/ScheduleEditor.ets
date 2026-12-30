// Schedule editor for Kettu Routines, ported 1:1 from iOS ScheduleEditor.swift:
// - Segmented kinds in iOS order: Once, Daily, Weekly, Every…, Cron
// - Every… uses SCHEDULE_EVERY_CHOICES (5 min..12 hours) + Counted from time picker
// - Cron preserves in-progress input (including trailing spaces) with live validation
// - Gracefully renders unknown future schedule kinds.

import {
  SCHEDULE_EVERY_CHOICES,
  scheduleProblem,
} from '@yuyu/kit';
import type {
  RoutineSchedule,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatEveryChoiceMinutes,
  formatRoutineDateTime,
  pad2,
  routineCopy,
  routineScheduleProblemText,
  scheduleNextPreviewLabels,
  weekdaySingleLabel,
} from '../theme/RoutineStrings';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { YuyuIcon } from './YuyuIcon';
import { minTouchRegion } from '../theme/TouchRegion';

type EditorMode = 'once' | 'daily' | 'weekly' | 'every' | 'cron';

interface ModeTabItem {
  mode: EditorMode;
  label: string;
}

function editorModeFor(schedule: RoutineSchedule): EditorMode {
  if (schedule.kind === 'once') return 'once';
  if (schedule.kind === 'every') return 'every';
  if (schedule.kind === 'cron' || schedule.kind === 'unknown') return 'cron';
  if (schedule.kind === 'weekly') {
    const uniq = Array.from(new Set(schedule.days));
    if (uniq.length === 7) return 'daily';
    return 'weekly';
  }
  return 'daily';
}

function formatCivilOnce(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function nextTopOfHourMs(): number {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d.getTime();
}

function everyChoicesIncluding(current: number): number[] {
  const rounded = Math.max(1, Math.round(current));
  if (SCHEDULE_EVERY_CHOICES.includes(rounded)) return SCHEDULE_EVERY_CHOICES;
  return SCHEDULE_EVERY_CHOICES.concat([rounded]).sort((a: number, b: number): number => a - b);
}

@Component
export struct ScheduleEditor {
  @Prop @Watch('syncFromProp') schedule: RoutineSchedule;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop disabled: boolean = false;
  onChange?: (next: RoutineSchedule) => void;

  @State mode: EditorMode = 'daily';
  @State isUnknownKind: boolean = false;
  @State onceAtMs: number = nextTopOfHourMs();
  @State clockHour: number = 9;
  @State clockMinute: number = 0;
  @State weekDays: number[] = [1, 2, 3, 4, 5];
  @State everyMinutes: number = 60;
  @State everyFrom: number = nextTopOfHourMs();
  @State cronExpr: string = '0 9 * * 1-5';

  aboutToAppear(): void {
    this.syncFromProp();
  }

  syncFromProp(): void {
    const s = this.schedule;
    this.isUnknownKind = s.kind === 'unknown';
    this.mode = editorModeFor(s);
    if (s.kind === 'once') {
      const parsed = Date.parse(s.at);
      this.onceAtMs = Number.isFinite(parsed) ? parsed : nextTopOfHourMs();
    } else if (s.kind === 'weekly') {
      const parts = s.time.split(':');
      const h = parts.length === 2 ? Number.parseInt(parts[0], 10) : 9;
      const m = parts.length === 2 ? Number.parseInt(parts[1], 10) : 0;
      this.clockHour = Number.isFinite(h) ? Math.max(0, Math.min(23, h)) : 9;
      this.clockMinute = Number.isFinite(m) ? Math.max(0, Math.min(59, m)) : 0;
      if (s.days.length < 7 && s.days.length > 0) {
        this.weekDays = s.days.slice();
      }
    } else if (s.kind === 'every') {
      this.everyMinutes = Math.max(1, Math.round(s.minutes));
      this.everyFrom = s.from > 0 ? s.from : nextTopOfHourMs();
    } else if (s.kind === 'cron') {
      if (this.cronExpr !== s.expression) {
        this.cronExpr = s.expression;
      }
    }
  }

  private currentSchedule(): RoutineSchedule {
    if (this.isUnknownKind) {
      return this.schedule;
    }
    const hhmm = `${pad2(this.clockHour)}:${pad2(this.clockMinute)}`;
    if (this.mode === 'once') {
      return { kind: 'once', at: formatCivilOnce(this.onceAtMs) };
    }
    if (this.mode === 'daily') {
      return { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: hhmm };
    }
    if (this.mode === 'weekly') {
      return { kind: 'weekly', days: this.weekDays.slice().sort((a: number, b: number): number => a - b), time: hhmm };
    }
    if (this.mode === 'every') {
      return { kind: 'every', minutes: this.everyMinutes, from: Math.round(this.everyFrom) };
    }
    return { kind: 'cron', expression: this.cronExpr };
  }

  private emit(): void {
    if (this.onChange !== undefined) {
      this.onChange(this.currentSchedule());
    }
  }

  private switchMode(nextMode: EditorMode): void {
    if (this.disabled) return;
    this.isUnknownKind = false;
    this.mode = nextMode;
    const nextHour = nextTopOfHourMs();
    if (nextMode === 'once') {
      this.onceAtMs = nextHour;
    } else if (nextMode === 'weekly') {
      if (this.weekDays.length === 0 || this.weekDays.length === 7) {
        this.weekDays = [1, 2, 3, 4, 5];
      }
    } else if (nextMode === 'every') {
      if (this.everyMinutes < 5) this.everyMinutes = 60;
      this.everyFrom = nextHour;
    } else if (nextMode === 'cron') {
      const sortedDays = (this.weekDays.length > 0 ? this.weekDays : [1, 2, 3, 4, 5])
        .slice()
        .sort((a: number, b: number): number => a - b)
        .join(',');
      this.cronExpr = `${this.clockMinute} ${this.clockHour} * * ${sortedDays}`;
    }
    this.emit();
  }

  private toggleWeekday(day: number): void {
    if (this.disabled) return;
    if (this.weekDays.includes(day)) {
      this.weekDays = this.weekDays.filter((d: number): boolean => d !== day);
    } else {
      this.weekDays = this.weekDays.concat([day]).sort((a: number, b: number): number => a - b);
    }
    this.emit();
  }

  private openTimePicker(): void {
    if (this.disabled) return;
    const base = this.mode === 'once'
      ? new Date(this.onceAtMs)
      : (this.mode === 'every' ? new Date(this.everyFrom) : new Date(2026, 0, 1, this.clockHour, this.clockMinute));
    TimePickerDialog.show({
      selected: base,
      useMilitaryTime: true,
      onAccept: (res: TimePickerResult): void => {
        if (this.disabled) return;
        const h = res.hour ?? base.getHours();
        const m = res.minute ?? base.getMinutes();
        if (this.mode === 'once') {
          const dt = new Date(this.onceAtMs);
          dt.setHours(h, m, 0, 0);
          this.onceAtMs = dt.getTime();
        } else if (this.mode === 'every') {
          const dt = new Date(this.everyFrom);
          dt.setHours(h, m, 0, 0);
          this.everyFrom = dt.getTime();
        } else {
          this.clockHour = h;
          this.clockMinute = m;
        }
        this.emit();
      },
    });
  }

  private openDatePicker(): void {
    if (this.disabled) return;
    const base = new Date(this.onceAtMs);
    CalendarPickerDialog.show({
      selected: base,
      onAccept: (picked: Date): void => {
        if (this.disabled) return;
        const dt = new Date(this.onceAtMs);
        dt.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
        this.onceAtMs = dt.getTime();
        this.emit();
      },
    });
  }

  private modeTabs(): ModeTabItem[] {
    const c = routineCopy(this.lang);
    return [
      { mode: 'once', label: c.schedOnce },
      { mode: 'daily', label: c.schedDaily },
      { mode: 'weekly', label: c.schedWeekly },
      { mode: 'every', label: c.schedEveryEllipsis },
      { mode: 'cron', label: c.schedCron },
    ];
  }

  private everyMenuItems(): ChoiceMenuItem[] {
    const choices = everyChoicesIncluding(this.everyMinutes);
    return choices.map((mins: number): ChoiceMenuItem => ({
      key: `every-${mins}`,
      label: formatEveryChoiceMinutes(mins, this.lang),
      selected: mins === this.everyMinutes,
      action: (): void => {
        if (this.disabled) return;
        this.everyMinutes = mins;
        this.emit();
      },
    }));
  }

  @Builder
  private EveryMenu() {
    ChoiceMenu({ items: this.everyMenuItems(), lang: this.lang });
  }

  private countedFromText(): string {
    const dt = new Date(this.everyFrom);
    return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  }

  build() {
    Column({ space: 12 }) {
      // Segmented mode selector (iOS order: Once · Daily · Weekly · Every… · Cron)
      Row({ space: 3 }) {
        ForEach(
          this.modeTabs(),
          (tab: ModeTabItem) => {
            Text(tab.label)
              .fontSize(12)
              .minFontSize(9.5)
              .maxLines(1)
              .fontWeight(this.mode === tab.mode ? 600 : 500)
              .fontColor(this.mode === tab.mode ? this.palette.ink : this.palette.ink3)
              .textAlign(TextAlign.Center)
              .padding({ top: 7, bottom: 7, left: 3, right: 3 })
              .borderRadius(9)
              .backgroundColor(this.mode === tab.mode ? this.palette.card : Color.Transparent)
              .layoutWeight(1)
              .responseRegion(minTouchRegion(28))
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => this.switchMode(tab.mode));
          },
          (tab: ModeTabItem): string => tab.mode,
        );
      }
      .width('100%')
      .padding(3)
      .borderRadius(12)
      .backgroundColor(this.palette.subtle);

      // Mode-specific controls
      if (this.isUnknownKind) {
        Text(routineCopy(this.lang).schedUnknownKind)
          .fontSize(14)
          .fontColor(this.palette.ink3)
          .padding({ top: 10, bottom: 10, left: 4, right: 4 })
          .width('100%');
      } else if (this.mode === 'once') {
        Column({ space: 1 }) {
          Row() {
            Text(routineCopy(this.lang).schedDate)
              .fontSize(14)
              .fontColor(this.palette.ink);
            Column().layoutWeight(1);
            Text(this.onceDateText())
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .onClick((): void => this.openDatePicker());

          Divider().color(this.palette.lineSubtle).margin({ left: 14 });

          Row() {
            Text(routineCopy(this.lang).schedTime)
              .fontSize(14)
              .fontColor(this.palette.ink);
            Column().layoutWeight(1);
            Text(this.onceTimeText())
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .onClick((): void => this.openTimePicker());
        }
        .width('100%')
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      } else if (this.mode === 'daily' || this.mode === 'weekly') {
        Column({ space: 10 }) {
          if (this.mode === 'weekly') {
            Column({ space: 8 }) {
              Text(routineCopy(this.lang).schedDays)
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Row({ space: 6 }) {
                ForEach(
                  [0, 1, 2, 3, 4, 5, 6],
                  (day: number) => {
                    Stack({ alignContent: Alignment.Center }) {
                      Text(weekdaySingleLabel(day, this.lang))
                        .fontSize(13)
                        .fontWeight(600)
                        .fontColor(this.weekDays.includes(day) ? this.palette.control : this.palette.ink3);
                    }
                    .height(38)
                    .layoutWeight(1)
                    .borderRadius(12)
                    .backgroundColor(this.weekDays.includes(day) ? this.palette.controlTint : this.palette.subtle)
                    .border({
                      width: this.weekDays.includes(day) ? 1.5 : 0,
                      color: this.palette.control,
                    })
                    .responseRegion({ x: 0, y: -5, width: '100%', height: 48 })
                    .accessibilityRole(AccessibilityRoleType.BUTTON)
                    .onClick((): void => this.toggleWeekday(day));
                  },
                  (day: number): string => String(day),
                );
              }
              .width('100%');
            }
            .width('100%')
            .padding(14)
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .alignItems(HorizontalAlign.Start);
          }

          Row({ space: 10 }) {
            YuyuIcon({ icon: 'clock', iconSize: 16, tint: this.palette.ink3 });
            Text(routineCopy(this.lang).schedTime)
              .fontSize(14)
              .fontColor(this.palette.ink);
            Column().layoutWeight(1);
            Text(`${pad2(this.clockHour)}:${pad2(this.clockMinute)}`)
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.palette.control);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .onClick((): void => this.openTimePicker());
        }
        .width('100%');
      } else if (this.mode === 'every') {
        Column({ space: 0 }) {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'routines', iconSize: 16, tint: this.palette.ink3 });
            Text(routineCopy(this.lang).schedEvery)
              .fontSize(14)
              .fontColor(this.palette.ink);
            Column().layoutWeight(1);
            Row({ space: 4 }) {
              Text(formatEveryChoiceMinutes(this.everyMinutes, this.lang))
                .fontSize(14.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
              YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.control });
            }
            .padding({ left: 8, right: 6, top: 4, bottom: 4 })
            .borderRadius(8)
            .backgroundColor(this.palette.controlTint)
            .enabled(!this.disabled)
            .bindMenu(this.EveryMenu);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .alignItems(VerticalAlign.Center);

          Divider().color(this.palette.lineSubtle).margin({ left: 14 });

          Row({ space: 10 }) {
            YuyuIcon({ icon: 'clock', iconSize: 16, tint: this.palette.ink3 });
            Text(routineCopy(this.lang).schedCountedFrom)
              .fontSize(14)
              .fontColor(this.palette.ink);
            Column().layoutWeight(1);
            Text(this.countedFromText())
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.palette.control);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .onClick((): void => this.openTimePicker());
        }
        .width('100%')
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      } else {
        Column({ space: 8 }) {
          TextInput({ text: this.cronExpr, placeholder: routineCopy(this.lang).schedCronPlaceholder })
            .fontSize(14.5)
            .fontFamily('monospace')
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.card)
            .borderRadius(10)
            .border({ width: 0.75, color: this.palette.line })
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .enabled(!this.disabled)
            .onChange((val: string): void => {
              if (val === this.cronExpr) return;
              this.cronExpr = val;
              this.emit();
            });

          Text(routineCopy(this.lang).schedCronHelp)
            .fontSize(12)
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      // Validation error or Next runs preview
      if (!this.isUnknownKind) {
        if (this.problemText() !== null) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.danger });
            Text(this.problemText() ?? '')
              .fontSize(12.5)
              .fontColor(this.palette.danger)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .borderRadius(10)
          .backgroundColor(this.palette.dangerTint);
        } else {
          Column({ space: 6 }) {
            Text(this.mode === 'once' ? routineCopy(this.lang).schedRunsOnce : routineCopy(this.lang).schedNextThreeRuns)
              .fontSize(11.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            ForEach(
              this.previewRuns(),
              (line: string) => {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'clock', iconSize: 12, tint: this.palette.ink3 });
                  Text(line)
                    .fontSize(12.5)
                    .fontColor(this.palette.ink2);
                }
                .alignItems(VerticalAlign.Center);
              },
              (line: string): string => line,
            );
          }
          .width('100%')
          .padding(12)
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .alignItems(HorizontalAlign.Start);
        }
      }

      Text(routineCopy(this.lang).schedHostNote)
        .fontSize(11.5)
        .fontColor(this.palette.ink3);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  private onceDateText(): string {
    const dt = new Date(this.onceAtMs);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  private onceTimeText(): string {
    const dt = new Date(this.onceAtMs);
    return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  }

  private problemText(): string | null {
    const cur = this.currentSchedule();
    return routineScheduleProblemText(scheduleProblem(cur, Date.now()), this.lang);
  }

  private previewRuns(): string[] {
    const cur = this.currentSchedule();
    const list = scheduleNextPreviewLabels(cur, this.lang);
    if (list.length === 0 && this.mode === 'once') return [formatRoutineDateTime(this.onceAtMs, this.lang)];
    return list;
  }
}
