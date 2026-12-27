import { i18n } from '@kit.LocalizationKit';
import type { RoutineSchedule } from '@yuyu/kit';
import { previewSchedule, routineInstant, routineZone, stepRoutineInterval } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineZone';
import type { ZoneOffset } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineZone';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { ThemePalette } from '../../theme/Palette';
import { formatEveryChoiceMinutes, formatRoutineSchedule, pad2, routineCopy, routineScheduleProblemText,
  weekdayShortLabel, weekdaySingleLabel } from '../../theme/RoutineStrings';
import type { AppLanguage } from '../../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../../theme/Typography';
import { RoutineCardSize, routineCardWords } from './YuyuRoutineCards';
import { routineLargeText } from './YuyuRoutineCardParts';
import { routineDate, routineWallClock } from './YuyuRoutineCardsModel';

export function zoneOffset(zone: string): ZoneOffset {
  if (!zone) return (at: number): number => -new Date(at).getTimezoneOffset() * 60000;
  const tz = i18n.getTimeZone(zone);
  return (at: number): number => tz.getOffset(at);
}

function clockText(time: string, lang: AppLanguage, hour24: boolean): string {
  return routineWallClock(Number(time.slice(0, 2)), Number(time.slice(3)), lang, hour24);
}

export function zoneClock(wall: number, lang: AppLanguage, hour24: boolean): string {
  const date = new Date(wall);
  return routineWallClock(date.getUTCHours(), date.getUTCMinutes(), lang, hour24);
}

export function zoneDay(wall: number, today: number, lang: AppLanguage, showToday: boolean): string {
  const days = Math.floor(wall / 86400000) - Math.floor(today / 86400000);
  if (!days) return showToday ? routineCardWords(lang).today : '';
  if (days === 1) return routineCardWords(lang).tomorrow;
  const date = new Date(wall);
  if (days > 1 && days < 7) return weekdayShortLabel(date.getUTCDay(), lang);
  return routineDate(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12).getTime(), lang);
}

function onceDate(day: string, lang: AppLanguage, zone: string): string {
  const date = new Date(day + 'T12:00');
  if (!Number.isFinite(date.getTime())) return day;
  const now = Date.now();
  const year = date.getFullYear();
  const showYear = year !== new Date(now + zoneOffset(zone)(now)).getUTCFullYear();
  const weekday = weekdayShortLabel(date.getDay(), lang);
  const label = routineDate(date.getTime(), lang);
  if (lang === 'zh-CN') return (showYear ? String(year) + '年' : '') + label + ' ' + weekday;
  return weekday + ', ' + label + (showYear ? ', ' + year : '');
}

export function scheduleLine(s: RoutineSchedule, lang: AppLanguage, hour24: boolean, hostZone?: string): string {
  if (s.kind === 'unknown') return routineCopy(lang).schedUnknownKind;
  if (s.kind === 'once') {
    return onceDate(s.at.slice(0, 10), lang, routineZone(s, hostZone)) + ' ' + clockText(s.at.slice(11), lang, hour24);
  }
  const text = formatRoutineSchedule(s, lang);
  if (s.kind !== 'weekly') return text;
  let prefix = '';
  if (lang === 'zh-CN' && !text.startsWith('每')) {
    prefix = text.startsWith('工作日') || text.startsWith('周末') ? '每个' : '每';
  }
  return prefix + text.replace(s.time, clockText(s.time, lang, hour24));
}

@Component
export struct RoutineSheetHeader {
  @Prop title: string = '';
  @Prop lang: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @Prop sizeIndex: number = 2;
  @Prop usable: boolean = true;
  @Prop showSave: boolean = true;
  onCancel: () => void = () => {};
  onSave: () => void = () => {};

  build() {
    Row() {
      Button({ type: ButtonType.Circle }) {
        YuyuIcon({ icon: 'close', iconSize: 20, tint: this.palette.ink });
      }.width(44).height(44).backgroundColor(this.palette.card).accessibilityText(routineCopy(this.lang).cancel)
      .onClick((): void => this.onCancel());
      Text(this.title).fontSize(scaledFont(17, this.sizeIndex)).fontWeight(600).fontColor(this.palette.ink)
        .layoutWeight(1).textAlign(TextAlign.Center);
      if (this.showSave) {
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'check', iconSize: 20, tint: this.palette.onFill });
        }.width(44).height(44).backgroundColor(this.palette.control).accessibilityText(routineCopy(this.lang).save)
        .enabled(this.usable).onClick((): void => { if (this.usable) this.onSave(); });
      } else {
        Row().width(44).height(44).accessibilityLevel('no');
      }
    }.width('100%').padding({ left: 2, right: 2, bottom: 12 });
  }
}

@Component
export struct YuyuRoutineTimeSheet {
  @Prop initial: RoutineSchedule;
  @Prop @Watch('zoneChanged') hostZone: string = '';
  @Prop hostName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop sizeIndex: number = 2;
  @Prop hour24: boolean = true;
  @Prop isDark: boolean = false;
  @Prop usable: boolean = true;
  @Prop error: string = '';
  onSave: (value: RoutineSchedule) => void = () => {};
  onCancel: () => void = () => {};
  @State private mode: string = 'weekly';
  @State private date: string = '';
  @State private time: string = '09:00';
  @State private minutes: number = 30;
  @State private from: number = 0;
  @State private days: number[] = [1, 2, 3, 4, 5];
  @State private cron: string = '0 9 * * 1-5';
  @State private problem: string = '';
  @State private preview: string[] = [];
  @State private previewWidth: number = 0;
  @State private dayWarning: string = '';
  private explicit: string = '';
  private pickedStart: number | undefined = undefined;
  private timer: number = -1;

  aboutToAppear(): void {
    const s = this.initial;
    const now = Date.now();
    this.explicit = routineZone(s);
    this.date = new Date(now + zoneOffset(this.explicit || this.hostZone)(now) + 86400000).toISOString().slice(0, 10);
    this.from = Math.ceil(now / 3600000) * 3600000;
    this.mode = s.kind;
    if (s.kind === 'weekly') {
      this.time = s.time;
      if (s.days.length === 7) this.mode = 'daily';
      else this.days = s.days.slice();
    } else if (s.kind === 'once') {
      this.date = s.at.slice(0, 10);
      this.time = s.at.slice(11);
    } else if (s.kind === 'every') {
      this.minutes = s.minutes;
      this.from = s.from;
    } else if (s.kind === 'cron') this.cron = s.expression;
    this.update();
    this.timer = setInterval((): void => this.update(), 30000);
  }

  aboutToDisappear(): void {
    clearInterval(this.timer);
  }

  private draft(): RoutineSchedule {
    if (this.mode === 'every') return { kind: 'every', minutes: this.minutes, from: this.from };
    if (this.mode === 'unknown') return this.initial;
    const timeZone = this.explicit || undefined;
    if (this.mode === 'once') return { kind: 'once', at: this.date + 'T' + this.time, timeZone };
    if (this.mode === 'cron') return { kind: 'cron', expression: this.cron.trim(), timeZone };
    return { kind: 'weekly', days: this.mode === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : this.days.slice(), time: this.time, timeZone };
  }

  private zoneChanged(): void {
    // An existing interval has an absolute start. Only reinterpret a time picked in this sheet.
    if (this.pickedStart !== undefined) this.from = routineInstant(this.pickedStart, zoneOffset(this.hostZone));
    this.update();
  }

  private update(): void {
    const draft = this.draft();
    const offset = zoneOffset(routineZone(draft, this.hostZone));
    const now = Date.now();
    const result = previewSchedule(draft, now, offset);
    this.problem = this.mode === 'unknown' ? routineCopy(this.lang).schedUnknownKind :
      routineScheduleProblemText(result.problem, this.lang) ?? '';
    this.preview = result.times.map((at: number): string => {
      const wall = at + offset(at);
      return zoneDay(wall, now + offset(now), this.lang, true) + ' ' + zoneClock(wall, this.lang, this.hour24);
    });
  }

  private save(): void {
    this.update();
    if (this.usable && !this.problem) this.onSave(this.draft());
  }

  private zoneNote(): string {
    const name = routineZone(this.draft()) || (this.hostZone ? this.hostName : '');
    if (!name) return this.lang === 'zh-CN' ? '按手机的时区。' : 'In your phone’s time zone.';
    return this.lang === 'zh-CN' ? '按 ' + name + ' 的时区。' : 'In the time zone of ' + name + '.';
  }

  private font(n: number): number {
    return scaledFont(n, this.sizeIndex);
  }

  private modeLabel(mode: string): string {
    const c = routineCopy(this.lang);
    if (mode === 'once') return this.lang === 'zh-CN' ? '一次' : c.schedOnce;
    if (mode === 'daily') return c.schedDaily;
    if (mode === 'weekly') return c.schedWeekly;
    if (mode === 'every') return this.lang === 'zh-CN' ? '每隔…' : 'Every…';
    return c.schedCron;
  }

  private toggleDay(day: number): void {
    if (this.days.includes(day) && this.days.length === 1) {
      this.dayWarning = routineScheduleProblemText({ kind: 'empty', field: 'days' }, this.lang) ?? '';
      return;
    }
    this.dayWarning = '';
    this.days = this.days.includes(day) ? this.days.filter(n => n !== day) : this.days.concat(day).sort((a, b) => a - b);
    this.update();
  }

  private chooseDate(): void {
    CalendarPickerDialog.show({
      selected: new Date(this.date + 'T12:00'),
      onAccept: (d: Date): void => {
        this.date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
        this.update();
      },
    });
  }

  private startWall(): number {
    return this.from + zoneOffset(this.hostZone)(this.from);
  }

  private chooseStart(): void {
    const wall = new Date(this.startWall());
    TimePickerDialog.show({
      selected: new Date(2026, 0, 1, wall.getUTCHours(), wall.getUTCMinutes()), useMilitaryTime: this.hour24,
      onAccept: (value: TimePickerResult): void => {
        wall.setUTCHours(value.hour ?? 0, value.minute ?? 0, 0, 0);
        this.pickedStart = wall.getTime();
        this.from = routineInstant(this.pickedStart, zoneOffset(this.hostZone));
        this.update();
      },
    });
  }

  @Builder
  private Modes() {
    Row() {
      ForEach(['once', 'daily', 'weekly', 'every', 'cron'], (key: string) => {
        Text(this.modeLabel(key)).fontSize(this.font(14)).textAlign(TextAlign.Center)
          .fontColor(key === this.mode ? this.palette.ink : this.palette.ink2).layoutWeight(1)
          .fontWeight(key === this.mode ? 600 : 400).constraintSize({ minHeight: 34 })
          .padding({ top: 6, bottom: 6 })
          .backgroundColor(key === this.mode ? (this.isDark ? this.palette.selected : this.palette.card) : Color.Transparent)
          .borderRadius(20).accessibilitySelected(key === this.mode)
          .responseRegion({ x: 0, y: -5, width: '100%', height: '130%' })
          .onClick((): void => { this.mode = key; this.dayWarning = ''; this.update(); });
      });
    }.width('100%').padding(3).backgroundColor(this.palette.selected).borderRadius(20);
  }

  @Builder
  private PickerRow() {
    Row({ space: 8 }) {
      Text(this.mode === 'once' ? routineCopy(this.lang).schedDate : (this.lang === 'zh-CN' ? '起算时间' : 'Count from'))
        .fontSize(this.font(16)).fontColor(this.palette.ink).layoutWeight(1);
      Text(this.mode === 'once' ? onceDate(this.date, this.lang, this.explicit || this.hostZone) :
        zoneClock(this.startWall(), this.lang, this.hour24))
        .fontSize(this.font(16)).fontColor(this.palette.ink2);
      YuyuIcon({ icon: 'chevron-right', tint: this.palette.ink3, iconSize: 14 });
    }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 16, right: 16 })
    .backgroundColor(this.palette.card).borderRadius(22)
    .onClick((): void => { if (this.mode === 'once') this.chooseDate(); else this.chooseStart(); });
  }

  @Builder
  private WallTime() {
    if (this.mode === 'once') {
      this.PickerRow();
    }
    TimePicker({ selected: new Date('2026-01-01T' + this.time) })
      .useMilitaryTime(this.hour24).width('100%').height(196).backgroundColor(this.palette.card).borderRadius(22)
      .textStyle({ color: this.palette.ink2, font: { size: this.font(20) } })
      .selectedTextStyle({ color: this.palette.ink, font: { size: this.font(26), weight: 600 } })
      .onChange((v: TimePickerResult): void => {
        this.time = pad2(v.hour ?? 0) + ':' + pad2(v.minute ?? 0);
        this.update();
      });
    if (this.mode === 'weekly') {
      Row({ space: 4 }) {
        ForEach([1, 2, 3, 4, 5, 6, 0], (day: number) => {
          Text(weekdaySingleLabel(day, this.lang)).fontSize(this.font(16)).textAlign(TextAlign.Center)
            .layoutWeight(1).constraintSize({ minHeight: 46 }).borderRadius(24)
            .backgroundColor(this.days.includes(day) ? this.palette.control : this.palette.card)
            .fontColor(this.days.includes(day) ? this.palette.onFill : this.palette.ink)
            .accessibilityText(weekdayShortLabel(day, this.lang)).accessibilitySelected(this.days.includes(day))
            .onClick((): void => this.toggleDay(day));
        });
      }.width('100%');
      if (this.dayWarning) {
        Text(this.dayWarning).fontColor(this.palette.warning).fontSize(this.font(14));
      }
    }
  }

  private stackPreview(): boolean {
    if (routineLargeText(this.sizeIndex)) return true;
    if (this.preview.length < 2 || this.previewWidth <= 0) return false;
    const cell = (this.previewWidth - 6 * (this.preview.length - 1)) / this.preview.length;
    if (cell < 100) return true;
    const ui = this.getUIContext();
    for (const value of this.preview) {
      const size = ui.getMeasureUtils().measureTextSize({
        textContent: value, fontSize: String(this.font(14)) + 'fp', maxLines: 1,
      });
      if (Math.ceil(ui.px2vp(Number(size.width))) + 16 > cell) return true;
    }
    return false;
  }

  @Builder
  private PreviewTime(value: string) {
    Text(value).fontSize(this.font(14)).fontColor(this.palette.ink).textAlign(TextAlign.Center)
      .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 8, right: 8, top: 6, bottom: 6 })
      .backgroundColor(this.palette.card).borderRadius(14);
  }

  @Builder
  private Every() {
    Row({ space: 8 }) {
      ForEach([-1, 0, 1], (change: number) => {
        if (change) {
          Button({ type: ButtonType.Circle }) {
            Text(change < 0 ? '−' : '+').fontSize(this.font(24)).fontColor(this.palette.ink);
          }.width(48).height(48).backgroundColor(this.palette.subtle)
          .enabled(stepRoutineInterval(this.minutes, change) !== this.minutes)
          .onClick((): void => { this.minutes = stepRoutineInterval(this.minutes, change); this.update(); });
        } else {
          Text(formatEveryChoiceMinutes(this.minutes, this.lang))
            .fontSize(this.font(25)).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1).textAlign(TextAlign.Center);
        }
      });
    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(22);
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      ForEach([15, 30, 60, 120, 360], (n: number) => {
        Button(formatEveryChoiceMinutes(n, this.lang)).fontSize(this.font(14))
          .fontColor(n === this.minutes ? this.palette.onFill : this.palette.ink)
          .backgroundColor(n === this.minutes ? this.palette.control : this.palette.card)
          .constraintSize({ minHeight: 38 }).padding({ left: 10, right: 10 })
          .responseRegion({ x: 0, y: -3, width: '100%', height: '116%' })
          .onClick((): void => { this.minutes = n; this.update(); });
      });
    }.width('100%');
    this.PickerRow();
  }

  build() {
    Column() {
      RoutineSheetHeader({ title: routineCopy(this.lang).schedTime, palette: this.palette, lang: this.lang,
        sizeIndex: this.sizeIndex, usable: this.usable && !this.problem,
        onSave: (): void => this.save(), onCancel: this.onCancel });
      Scroll() {
        Column({ space: 12 }) {
          this.Modes();
          if (this.mode === 'every') {
            this.Every();
          } else if (this.mode === 'cron') {
            TextInput({ text: this.cron, placeholder: routineCopy(this.lang).schedCronPlaceholder })
              .placeholderColor(this.palette.faint).fontFamily(MONO_FONT_FAMILY).fontSize(this.font(22)).height(72).textAlign(TextAlign.Center)
              .backgroundColor(this.palette.card).fontColor(this.palette.ink).borderRadius(22)
              .onChange((value: string): void => { this.cron = value; this.update(); });
            Text(routineCopy(this.lang).schedCronHelp).fontSize(this.font(14)).fontColor(this.palette.ink2);
          } else if (this.mode !== 'unknown') {
            this.WallTime();
          }
          if (this.problem || this.error) {
            Text(this.problem || this.error).fontColor(this.palette.danger).fontSize(this.font(15));
          }
          if (this.preview.length) {
            Text(this.mode === 'once' ? routineCopy(this.lang).schedRunsOnce : routineCopy(this.lang).schedNextThreeRuns)
              .fontSize(this.font(15)).fontColor(this.palette.ink2).fontWeight(600).width('100%').padding({ left: 8, top: 8 });
            Column({ space: 6 }) {
              if (this.stackPreview()) {
                ForEach(this.preview, (value: string) => {
                  this.PreviewTime(value);
                }, (value: string, index: number): string => String(index) + ':' + value);
              } else {
                Row({ space: 6 }) {
                  ForEach(this.preview, (value: string) => {
                    Column() {
                      this.PreviewTime(value);
                    }.layoutWeight(1);
                  }, (value: string, index: number): string => String(index) + ':' + value);
                }.width('100%');
              }
            }.width('100%').onSizeChange((_, size): void => { this.previewWidth = Number(size.width) || 0; });
          }
          Text(this.zoneNote()).fontColor(this.palette.ink3).fontSize(this.font(13)).padding({ top: 8, bottom: 32 });
        }.width('100%');
      }.width('100%').align(Alignment.Top).flexShrink(1);
    }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width }).padding({ left: 12, right: 12, top: 6 });
  }
}
