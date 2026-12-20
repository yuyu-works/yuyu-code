import type { ClockZone, DayRange, UsageRange } from './UsageTypes';

export interface UsagePreset { period: string; from: number; to: number; }

/** Device-local calendar arithmetic. Date setters preserve local midnight across DST. */
export class UsageCalendar {
  static readonly heatmapWeeks: number = 53;
  static readonly clockDays: number = 30;
  readonly firstWeekday: number;
  readonly timeZone: string;

  constructor(firstWeekday: number = 0, timeZone: string = '') {
    this.firstWeekday = firstWeekday;
    this.timeZone = timeZone;
  }

  day(at: number): number {
    const date = new Date(at);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  add(days: number, at: number): number {
    const date = new Date(at);
    date.setDate(date.getDate() + days);
    return date.getTime();
  }

  weekStart(at: number): number {
    return this.add(-((new Date(at).getDay() - this.firstWeekday + 7) % 7), this.day(at));
  }

  monthStart(at: number): number {
    const date = new Date(this.day(at));
    date.setDate(1);
    return date.getTime();
  }

  yearStart(at: number): number {
    const date = new Date(this.monthStart(at));
    date.setMonth(0);
    return date.getTime();
  }

  days(from: number, to: number): number { return Math.round((to - from) / 86400000); }

  range(choice: UsageRange, today: number, first: number | null): DayRange {
    if (choice.kind === 'custom') {
      if (choice.from === undefined || choice.to === undefined || !Number.isFinite(choice.from) ||
        !Number.isFinite(choice.to) || choice.from > choice.to) throw new Error('Invalid usage range');
      return { from: this.day(choice.from), to: this.add(1, this.day(choice.to)) };
    }
    if (choice.kind === 'all') return { from: first === null ? today : Math.min(this.day(first), today), to: this.add(1, today) };
    const days = choice.days ?? 1;
    if (!Number.isInteger(days) || days < 1) throw new Error('Invalid usage range');
    return { from: this.add(1 - days, today), to: this.add(1, today) };
  }

  heatmapRange(today: number): DayRange {
    return { from: this.add(-364, this.weekStart(today)), to: this.add(1, today) };
  }

  dayStarts(range: DayRange): number[] {
    const starts: number[] = [];
    for (let day = range.from; day < range.to; day = this.add(1, day)) starts.push(day);
    starts.push(range.to);
    return starts;
  }

  isOneDay(range: DayRange): boolean { return this.add(1, range.from) === range.to; }

  hourStarts(range: DayRange): number[] {
    const starts: number[] = [range.from];
    const day = new Date(range.from);
    let last = range.from;
    let hour = 1;
    while (last < range.to) {
      const wall = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour++);
      const next = Math.min(wall.getTime(), range.to);
      while (next - last > 3600000) { last += 3600000; starts.push(last); }
      if (next > last) { starts.push(next); last = next; }
    }
    return starts;
  }

  clockRange(range: DayRange): DayRange {
    return this.isOneDay(range) ? { from: this.add(-30, range.to), to: range.to } : range;
  }

  clockZones(from: number, to: number): ClockZone[] {
    const quarter = 900000;
    const start = Math.floor(from / quarter) * quarter;
    const zones: ClockZone[] = [{ from: start, offset: -new Date(start).getTimezoneOffset() }];
    let at = from;
    while (at < to) {
      const next = Math.min(at + 86400000, to);
      const current = zones[zones.length - 1].offset;
      if (-new Date(next).getTimezoneOffset() !== current) {
        let low = Math.floor(at / quarter);
        let high = Math.ceil(next / quarter);
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (-new Date(middle * quarter).getTimezoneOffset() === current) low = middle;
          else high = middle;
        }
        zones.push({ from: high * quarter, offset: -new Date(high * quarter).getTimezoneOffset() });
      }
      at = next;
    }
    return zones;
  }

  hoursSoFar(starts: number[], now: number): DayRange {
    return { from: starts[0], to: starts.slice(1).find((at: number): boolean => at > now) ?? starts[starts.length - 1] };
  }

  presets(today: number): UsagePreset[] {
    const week = this.weekStart(today);
    const month = this.monthStart(today);
    const yesterday = this.add(-1, today);
    return [
      { period: 'yesterday', from: yesterday, to: yesterday },
      { period: 'thisWeek', from: week, to: today },
      { period: 'lastWeek', from: this.add(-7, week), to: this.add(-1, week) },
      { period: 'thisMonth', from: month, to: today },
      { period: 'lastMonth', from: this.monthStart(this.add(-1, month)), to: this.add(-1, month) },
      { period: 'thisYear', from: this.yearStart(today), to: today },
    ];
  }
}
