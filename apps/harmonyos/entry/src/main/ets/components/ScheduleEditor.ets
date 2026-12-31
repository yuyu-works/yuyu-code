// Schedule editor for Kettu Routines, ported 1:1 from iOS ScheduleEditor.swift:
// - Segmented kinds in iOS order: Once, Daily, Weekly, Every…, Cron
// - Every… uses SCHEDULE_EVERY_CHOICES (5 min..12 hours) + Counted from time picker
// - Cron preserves in-progress input (including trailing spaces) with live validation
// - Gracefully renders unknown future schedule kinds.

import {
  previewSchedule,
  routineInstant,
  SCHEDULE_DAY_MS,
  SCHEDULE_EVERY_CHOICES,
} from '@yuyu/kit';
import type {
  RoutineSchedule,
  ZoneOffset,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatEveryChoiceMinutes,
  formatRoutineRelativeUntil,
  pad2,
  routineCopy,
  routineScheduleProblemText,
  weekdaySingleLabel,
} from '../theme/RoutineStrings';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { YuyuIcon } from './YuyuIcon';
import { minTouchRegion } from '../theme/TouchRegion';
import { zoneClock, zoneDay, zoneOffset } from '../yuyu/parity/YuyuRoutineTimeSheet';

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

const HOUR_MS = 3600000;

/** The next full hour on that clock, as the clock reads it. */
function nextTopOfHour(offset: ZoneOffset): number {
  const now = Date.now();
  return (Math.floor((now + offset(now)) / HOUR_MS) + 1) * HOUR_MS;
}

/** A run's day and time on the schedule's clock: today, tomorrow, else the date. */
function runWords(wall: number, today: number, lang: AppLanguage): string {
  const time = zoneClock(wall, lang, true);
  const days = Math.floor(wall / SCHEDULE_DAY_MS) - Math.floor(today / SCHEDULE_DAY_MS);
  if (days === 0 || days === 1) return `${zoneDay(wall, today, lang, true)} ${time}`;
  const d = new Date(wall);
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  if (d.getUTCFullYear() !== new Date(today).getUTCFullYear()) {
    return `${d.getUTCFullYear()}-${pad2(month)}-${pad2(day)} ${time}`;
  }
  return lang === 'zh-CN' ? `${month}月${day}日 ${time}` : `${month}/${day} ${time}`;
}

function everyChoicesIncluding(current: number): number[] {
  const rounded = Math.max(1, Math.round(current));
  if (SCHEDULE_EVERY_CHOICES.includes(rounded)) return SCHEDULE_EVERY_CHOICES;
  return SCHEDULE_EVERY_CHOICES.concat([rounded]).sort((a: number, b: number): number => a - b);
}

@Component
export struct ScheduleEditor {
  @Prop @Watch('syncFromProp') schedule: RoutineSchedule;
  /** The time zone it runs in, as the computer names it. This phone's when that is not known. */
  @Prop zone: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop disabled: boolean = false;
  onChange?: (next: RoutineSchedule) => void;

  @State mode: EditorMode = 'daily';
  @State isUnknownKind: boolean = false;
  /** The date and time as the schedule writes them, on its own clock. */
  @State onceAt: string = '';
  @State clockHour: number = 9;
  @State clockMinute: number = 0;
  @State weekDays: number[] = [1, 2, 3, 4, 5];
  @State everyMinutes: number = 60;
  @State everyFrom: number = 0;
  @State cronExpr: string = '0 9 * * 1-5';

  aboutToAppear(): void {
    this.syncFromProp();
  }

  private nextOnce(): string {
    return new Date(nextTopOfHour(zoneOffset(this.zone))).toISOString().slice(0, 16);
  }

  private nextFrom(): number {
    const offset = zoneOffset(this.zone);
    return routineInstant(nextTopOfHour(offset), offset);
  }

  /** When an interval is counted from, as its clock reads it. */
  private fromWall(): Date {
    return new Date(this.everyFrom + zoneOffset(this.zone)(this.everyFrom));
  }

  syncFromProp(): void {
    const s = this.schedule;
    this.isUnknownKind = s.kind === 'unknown';
    this.mode = editorModeFor(s);
    if (s.kind === 'once') {
      this.onceAt = Number.isFinite(Date.parse(s.at)) ? s.at.slice(0, 16) : this.nextOnce();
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
      this.everyFrom = s.from > 0 ? s.from : this.nextFrom();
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
      return { kind: 'once', at: this.onceAt };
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
    if (nextMode === 'once') {
      this.onceAt = this.nextOnce();
    } else if (nextMode === 'weekly') {
      if (this.weekDays.length === 0 || this.weekDays.length === 7) {
        this.weekDays = [1, 2, 3, 4, 5];
      }
    } else if (nextMode === 'every') {
      if (this.everyMinutes < 5) this.everyMinutes = 60;
      this.everyFrom = this.nextFrom();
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
    let hour = this.clockHour;
    let minute = this.clockMinute;
    if (this.mode === 'once') {
      hour = Number.parseInt(this.onceAt.slice(11, 13), 10);
      minute = Number.parseInt(this.onceAt.slice(14, 16), 10);
    } else if (this.mode === 'every') {
      hour = this.fromWall().getUTCHours();
      minute = this.fromWall().getUTCMinutes();
    }
    // Only the hour and minute count. This day has no clock change for them to fall into.
    const base = new Date(2026, 0, 1, hour, minute);
    TimePickerDialog.show({
      selected: base,
      useMilitaryTime: true,
      onAccept: (res: TimePickerResult): void => {
        if (this.disabled) return;
        const h = res.hour ?? base.getHours();
        const m = res.minute ?? base.getMinutes();
        if (this.mode === 'once') {
          this.onceAt = `${this.onceAt.slice(0, 10)}T${pad2(h)}:${pad2(m)}`;
        } else if (this.mode === 'every') {
          const wall = this.fromWall();
          wall.setUTCHours(h, m, 0, 0);
          this.everyFrom = routineInstant(wall.getTime(), zoneOffset(this.zone));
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
    CalendarPickerDialog.show({
      selected: new Date(`${this.onceAt.slice(0, 10)}T12:00`),
      onAccept: (picked: Date): void => {
        if (this.disabled) return;
        const day = `${picked.getFullYear()}-${pad2(picked.getMonth() + 1)}-${pad2(picked.getDate())}`;
        this.onceAt = `${day}T${this.onceAt.slice(11)}`;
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
    return zoneClock(this.fromWall().getTime(), this.lang, true);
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
    return this.onceAt.slice(0, 10);
  }

  private onceTimeText(): string {
    return this.onceAt.slice(11);
  }

  private problemText(): string | null {
    const result = previewSchedule(this.currentSchedule(), Date.now(), zoneOffset(this.zone));
    return routineScheduleProblemText(result.problem, this.lang);
  }

  private previewRuns(): string[] {
    const offset = zoneOffset(this.zone);
    const now = Date.now();
    return previewSchedule(this.currentSchedule(), now, offset).times.map((at: number): string =>
      `${runWords(at + offset(at), now + offset(now), this.lang)} · ${formatRoutineRelativeUntil(at, this.lang, now)}`);
  }
}
