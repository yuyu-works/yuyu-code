// Calendar arithmetic and aggregation shared by the native usage cards and their tests.

import { emptyParts, partsTotal } from '../state/UsageTypes';
import type { DayRange, DayUsage, HourUsage, TokenParts, UsageCurrency, UsageMetric, UsageScope, UsagePage } from '../state/UsageTypes';
import type { UsageCalendar } from '../state/UsageCalendar';

export type UsageKind = UsageMetric | 'turns';
export type UsageGrouping = 'agent' | 'model' | 'project';
export type UsageTrendUnit = 'hour' | 'day' | 'week' | 'month';

export interface UsageDayTotal {
  day: number;
  to: number;
  parts: TokenParts;
  agents: Map<string, TokenParts>;
}
export interface UsagePeak { day: number; total: number; }
export interface UsageFigures {
  total: number;
  tokens: number;
  parts: TokenParts;
  days: number;
  activeDays: number;
  average?: number;
  peak?: UsagePeak;
  priced: boolean;
}
export interface UsageTrendBar {
  from: number;
  to: number;
  total: number;
  parts: TokenParts;
  byAgent: Map<string, number>;
}
export interface UsageTrend { unit: UsageTrendUnit; bars: UsageTrendBar[]; }
export interface UsageBreakdownRow {
  key: string;
  name: string;
  path?: string;
  total: number;
  value?: number;
  count: number;
}
export interface UsageStreak { days: number; from: number; to: number; }
export interface UsageActivity {
  days: UsageDayTotal[];
  levels: number[];
  current: number;
  longest?: UsageStreak;
  weekday?: number;
  weekdayShare: number;
}
export interface UsageBusyHours { from: number; share: number; }

function safeIntAdd(a: number, b: number): number {
  const left = Number.isFinite(a) && a > 0 ? a : 0;
  const right = Number.isFinite(b) && b > 0 ? b : 0;
  const next = left + right;
  if (!Number.isFinite(next)) return Number.MAX_SAFE_INTEGER;
  return Math.min(Number.MAX_SAFE_INTEGER, next);
}

function safeFloatAdd(a: number, b: number): number {
  const left = Number.isFinite(a) ? a : 0;
  const right = Number.isFinite(b) ? b : 0;
  const next = left + right;
  return Number.isFinite(next) ? next : left;
}

export function usageCacheRate(parts: TokenParts): number | null {
  const input = parts.input + parts.cacheRead + parts.cacheWrite;
  return input > 0 ? parts.cacheRead / input : null;
}

export function usageCurrencies(parts: TokenParts): UsageCurrency[] {
  if (parts.currencies !== undefined) return parts.currencies;
  if (!partsTotal(parts) && parts.cost === null && !parts.cacheSaved) return [];
  return [{ currency: 'USD', cost: parts.cost, cacheSaved: parts.cacheSaved }];
}

export function addUsageParts(sum: TokenParts, parts: TokenParts): void {
  if (sum.currencies !== undefined || parts.currencies !== undefined) {
    const buckets = usageCurrencies(sum);
    for (const item of usageCurrencies(parts)) {
      const bucket = buckets.find((b: UsageCurrency): boolean => b.currency === item.currency);
      if (bucket === undefined) {
        buckets.push({ currency: item.currency, cost: item.cost, cacheSaved: item.cacheSaved });
      } else {
        if (item.cost !== null) bucket.cost = safeFloatAdd(bucket.cost ?? 0, item.cost);
        bucket.cacheSaved = safeFloatAdd(bucket.cacheSaved, item.cacheSaved);
      }
    }
    sum.currencies = buckets;
  }
  sum.input = safeIntAdd(sum.input, parts.input);
  sum.output = safeIntAdd(sum.output, parts.output);
  sum.reasoning = safeIntAdd(sum.reasoning, parts.reasoning);
  sum.cacheRead = safeIntAdd(sum.cacheRead, parts.cacheRead);
  sum.cacheWrite = safeIntAdd(sum.cacheWrite, parts.cacheWrite);
  sum.requests = safeIntAdd(sum.requests, parts.requests);
  sum.turns = safeIntAdd(sum.turns, parts.turns);
  sum.unpricedTokens = safeIntAdd(sum.unpricedTokens, parts.unpricedTokens);
  sum.cacheSaved = safeFloatAdd(sum.cacheSaved, parts.cacheSaved);
  if (parts.cost !== null && Number.isFinite(parts.cost)) {
    sum.cost = safeFloatAdd(sum.cost ?? 0, parts.cost);
  }
}

export function usageKind(metric: UsageMetric, scope: UsageScope): UsageKind {
  return metric === 'requests' && scope === 'kettu' ? 'turns' : metric;
}

export function usageValue(parts: TokenParts, metric: UsageMetric, scope: UsageScope): number | undefined {
  switch (usageKind(metric, scope)) {
    case 'tokens': return partsTotal(parts);
    case 'requests': return parts.requests;
    case 'turns': return parts.turns;
    case 'cost': return parts.cost ?? undefined;
  }
}

export function usageDayTotals(rows: DayUsage[], starts: number[], agentId: string | null = null): UsageDayTotal[] {
  const days: UsageDayTotal[] = starts.slice(0, -1).map((day: number, index: number): UsageDayTotal => {
    return { day: day, to: starts[index + 1], parts: emptyParts(), agents: new Map<string, TokenParts>() };
  });
  for (const row of rows) {
    if ((agentId !== null && row.agentId !== agentId) || !Number.isInteger(row.day) || row.day < 0 || row.day >= days.length) {
      continue;
    }
    const day = days[row.day];
    addUsageParts(day.parts, row.parts);
    const parts = day.agents.get(row.agentId) ?? emptyParts();
    addUsageParts(parts, row.parts);
    day.agents.set(row.agentId, parts);
  }
  return days;
}

export function usageFigures(days: UsageDayTotal[], range: DayRange,
  metric: UsageMetric = 'tokens', scope: UsageScope = 'computer'): UsageFigures {
  const facts: UsageFigures = { total: 0, tokens: 0, parts: emptyParts(), days: 0, activeDays: 0, priced: false };
  for (const day of days) {
    if (day.day < range.from || day.day >= range.to) { continue; }
    facts.days++;
    const tokens = partsTotal(day.parts);
    if (tokens <= 0) { continue; }
    facts.activeDays++;
    facts.tokens += tokens;
    addUsageParts(facts.parts, day.parts);
    facts.priced = facts.priced || day.parts.cost !== null;
    const value = usageValue(day.parts, metric, scope) ?? 0;
    facts.total += value;
    if (value > (facts.peak?.total ?? 0)) { facts.peak = { day: day.day, total: value }; }
  }
  if (facts.activeDays > 0) { facts.average = facts.total / facts.activeDays; }
  return facts;
}

export function usageTrend(days: UsageDayTotal[], range: DayRange, metric: UsageMetric,
  scope: UsageScope, calendar: UsageCalendar, hourly: boolean = false): UsageTrend {
  const filtered = days.filter((day: UsageDayTotal): boolean => day.day >= range.from && day.day < range.to);
  const unit: UsageTrendUnit = hourly ? 'hour' : filtered.length > 731 ? 'month' : filtered.length > 92 ? 'week' : 'day';
  const bars: UsageTrendBar[] = [];
  for (const day of filtered) {
    let start = day.day;
    if (unit === 'week') { start = Math.max(range.from, calendar.weekStart(start)); }
    if (unit === 'month') { start = Math.max(range.from, calendar.monthStart(start)); }
    if (bars.length === 0 || bars[bars.length - 1].from !== start) {
      bars.push({ from: start, to: start, total: 0, parts: emptyParts(), byAgent: new Map<string, number>() });
    }
    const bar = bars[bars.length - 1];
    bar.to = Math.min(day.to, range.to);
    bar.total += usageValue(day.parts, metric, scope) ?? 0;
    addUsageParts(bar.parts, day.parts);
    day.agents.forEach((parts: TokenParts, id: string): void => {
      bar.byAgent.set(id, (bar.byAgent.get(id) ?? 0) + (usageValue(parts, metric, scope) ?? 0));
    });
  }
  return { unit: unit, bars: bars };
}

export function usageSeries(bars: UsageTrendBar[], order: string[]): string[] {
  const used = new Set<string>();
  for (const bar of bars) {
    bar.byAgent.forEach((value: number, id: string): void => { if (value > 0) { used.add(id); } });
  }
  const known = order.filter((id: string): boolean => used.has(id));
  const unknown: string[] = [];
  used.forEach((id: string): void => { if (!order.includes(id)) { unknown.push(id); } });
  return known.concat(unknown.sort());
}

export function usageBreakdown(page: UsagePage, grouping: UsageGrouping, metric: UsageMetric,
  agentId: string | null = null): UsageBreakdownRow[] {
  const summary = page.summary;
  const scope = page.scope;
  const sums = new Map<string, UsageBreakdownRow>();
  if (page.dailyOnly) {
    if (grouping !== 'agent') return [];
    for (const row of summary.days) {
      const at = page.starts[row.day];
      if (at === undefined || at < page.range.from || at >= page.range.to) continue;
      if (agentId !== null && row.agentId !== agentId) continue;
      addBreakdown(sums, row.agentId, row.agentId, undefined, row.parts, metric, scope);
    }
  } else if (grouping === 'project') {
    for (const row of summary.projects) {
      if (agentId !== null && row.agentId !== agentId) { continue; }
      const path = row.scratch ? '' : row.project ?? '';
      const segments = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
      addBreakdown(sums, path, segments[segments.length - 1], path || undefined, row.parts, metric, scope);
    }
  } else {
    for (const row of summary.models) {
      if (agentId !== null && row.agentId !== agentId) { continue; }
      const key = grouping === 'agent' ? row.agentId : row.model;
      addBreakdown(sums, key, key, undefined, row.parts, metric, scope);
    }
  }
  const rows: UsageBreakdownRow[] = [];
  sums.forEach((row: UsageBreakdownRow): void => { if (row.total > 0) { rows.push(row); } });
  rows.sort((a: UsageBreakdownRow, b: UsageBreakdownRow): number => {
    return (b.value ?? -1) - (a.value ?? -1) || b.total - a.total || a.key.localeCompare(b.key);
  });
  if (rows.length <= 6) { return rows; }
  const rest: UsageBreakdownRow = { key: '\n', name: '', total: 0, count: rows.length - 5 };
  for (const row of rows.slice(5)) {
    rest.total += row.total;
    if (row.value !== undefined) { rest.value = (rest.value ?? 0) + row.value; }
  }
  return rows.slice(0, 5).concat([rest]);
}

function addBreakdown(sums: Map<string, UsageBreakdownRow>, key: string, name: string, path: string | undefined,
  parts: TokenParts, metric: UsageMetric, scope: UsageScope): void {
  const sum: UsageBreakdownRow = sums.get(key) ?? { key: key, name: name, path: path, total: 0, count: 1 };
  sum.total += partsTotal(parts);
  const value = usageValue(parts, metric, scope);
  if (value !== undefined) { sum.value = (sum.value ?? 0) + value; }
  sums.set(key, sum);
}

// For a single day the summary clock covers a month. Only the hourly reply
// describes the selected date, both on screen and in exported figures.
export function usagePageClock(page: UsagePage): HourUsage[] | undefined {
  if (page.dailyOnly) return undefined;
  if (!page.calendar.isOneDay(page.range)) return page.summary.clock;
  const hours = page.hours;
  if (!hours) return undefined;
  const result: HourUsage[] = [];
  for (const row of hours.summary.days) {
    if (row.day < 0 || row.day >= hours.starts.length - 1) continue;
    result.push({ hour: new Date(hours.starts[row.day]).getHours(), agentId: row.agentId, parts: row.parts });
  }
  return result;
}

export function usageHourValues(rows: HourUsage[], metric: UsageMetric, scope: UsageScope,
  agentId: string | null = null): number[] {
  const values: number[] = new Array<number>(24).fill(0);
  for (const row of rows) {
    if ((agentId === null || row.agentId === agentId) && Number.isInteger(row.hour) && row.hour >= 0 && row.hour < 24) {
      values[row.hour] += usageValue(row.parts, metric, scope) ?? 0;
    }
  }
  return values;
}

export function usageBusiestHours(values: number[]): UsageBusyHours | undefined {
  const total = values.reduce((sum: number, value: number): number => sum + value, 0);
  if (values.length !== 24 || total <= 0) { return undefined; }
  let best = -1;
  let start = 0;
  for (let from = 0; from < 24; from++) {
    let sum = 0;
    for (let hour = 0; hour < 9; hour++) { sum += values[(from + hour) % 24]; }
    if (sum > best) { best = sum; start = from; }
  }
  return { from: start, share: best / total };
}

export function usageHeatLevels(values: number[]): number[] {
  const used = values.filter((value: number): boolean => value > 0).sort((a: number, b: number): number => a - b);
  if (used.length === 0) { return values.map((): number => 0); }
  const q1 = used[Math.floor(used.length * 0.25)];
  const q2 = used[Math.floor(used.length * 0.5)];
  const q3 = used[Math.floor(used.length * 0.75)];
  return values.map((value: number): number => value <= 0 ? 0 : value <= q1 ? 1 : value <= q2 ? 2 : value <= q3 ? 3 : 4);
}

export function usageActivity(days: UsageDayTotal[], today: number, metric: UsageMetric,
  scope: UsageScope, calendar: UsageCalendar): UsageActivity {
  const from = calendar.heatmapRange(today).from;
  const indexed = new Map<number, UsageDayTotal>();
  for (const day of days) { indexed.set(day.day, day); }
  const result: UsageActivity = { days: [], levels: [], current: 0, weekdayShare: 0 };
  const values: number[] = [];
  const weekdays: number[] = new Array<number>(7).fill(0);
  let run = 0;
  let runFrom = from;
  for (let at = from; at <= today; at = calendar.add(1, at)) {
    const day: UsageDayTotal = indexed.get(at) ?? {
      day: at, to: calendar.add(1, at), parts: emptyParts(), agents: new Map<string, TokenParts>()
    };
    result.days.push(day);
    const value = usageValue(day.parts, metric, scope) ?? 0;
    values.push(value);
    weekdays[new Date(at).getDay()] += value;
    if (partsTotal(day.parts) > 0) {
      if (run === 0) { runFrom = at; }
      run++;
      if (run > (result.longest?.days ?? 0)) { result.longest = { days: run, from: runFrom, to: at }; }
    } else if (at !== today) { run = 0; }
  }
  result.current = run;
  result.levels = usageHeatLevels(values);
  let best = calendar.firstWeekday;
  for (let i = 1; i < 7; i++) {
    const weekday = (calendar.firstWeekday + i) % 7;
    if (weekdays[weekday] > weekdays[best]) { best = weekday; }
  }
  const total = weekdays.reduce((sum: number, value: number): number => sum + value, 0);
  if (total > 0) { result.weekday = best; result.weekdayShare = weekdays[best] / total; }
  return result;
}

export function usageScaleTop(most: number): number {
  if (most <= 0) { return 1; }
  const magnitude = Math.pow(10, Math.floor(Math.log10(most)));
  const step = most / magnitude < 2 ? magnitude / 2 : magnitude;
  return Math.max(Math.ceil(most / step) * step, step);
}
