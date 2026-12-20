// Usage choices last while the app runs, matching UsagePageModel on iOS.

import { UsageCalendar } from '../state/UsageCalendar';
import type { UsageScope, UsageMetric, UsageRange } from '../state/UsageTypes';

export type UsageFilterScope = UsageScope;
export type UsageFilterMetric = UsageMetric;
export type UsageRangeChoice = UsageRange;

export interface UsageFilterSelection {
  range: UsageRangeChoice;
  scope: UsageFilterScope;
  metric: UsageFilterMetric;
  agentId: string;
}

export interface UsageFilterOption {
  id: string;
  name: string;
  value: string;
  online?: boolean;
}

export interface UsageRangePreset {
  id: string;
  range: UsageRangeChoice;
}

export interface UsageDateBounds {
  from: number;
  to: number;
}

let kept: UsageFilterSelection = {
  range: { kind: 'days', days: 1 }, scope: 'computer', metric: 'tokens', agentId: '',
};

export function loadUsageFilterSelection(): UsageFilterSelection {
  return {
    range: { kind: kept.range.kind, days: kept.range.days, from: kept.range.from, to: kept.range.to },
    scope: kept.scope, metric: kept.metric, agentId: kept.agentId,
  };
}

export function keepUsageFilterSelection(selection: UsageFilterSelection): void {
  kept = {
    range: {
      kind: selection.range.kind, days: selection.range.days, from: selection.range.from, to: selection.range.to,
    },
    scope: selection.scope, metric: selection.metric, agentId: selection.agentId,
  };
}

export function usageDateBounds(start: number, end: number): UsageDateBounds {
  const calendar = new UsageCalendar();
  const first = calendar.day(start);
  const last = calendar.day(end);
  return { from: Math.min(first, last), to: Math.max(first, last) };
}

export function sameUsageRange(a: UsageRangeChoice, b: UsageRangeChoice): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'days') {
    return (a.days ?? 1) === (b.days ?? 1);
  }
  return a.kind === 'all' || (a.from === b.from && a.to === b.to);
}

export function usageRangePresets(calendar: UsageCalendar, today: number): UsageRangePreset[] {
  const presets: UsageRangePreset[] = [];
  for (const preset of calendar.presets(today)) {
    presets.push({ id: preset.period, range: { kind: 'custom', from: preset.from, to: preset.to } });
  }
  return presets;
}

export function usageCalendarDays(calendar: UsageCalendar, month: number): number[] {
  const leading = (new Date(month).getDay() - calendar.firstWeekday + 7) % 7;
  const next = calendar.monthStart(calendar.add(32, month));
  const count = calendar.days(month, next);
  const days: number[] = [];
  for (let index = 0; index < Math.ceil((leading + count) / 7) * 7; index++) {
    days.push(index < leading || index >= leading + count ? -1 : calendar.add(index - leading, month));
  }
  return days;
}

export function usageFilterCount(scope: UsageFilterScope, metric: UsageFilterMetric,
  agentId: string, fromComputer: boolean): number {
  return (agentId.length > 0 ? 1 : 0) + (fromComputer && scope === 'kettu' ? 1 : 0) +
    (metric === 'tokens' ? 0 : 1);
}
