import { emptyParts, partsTotal } from '../../state/UsageTypes';
import type { TokenParts, UsageMetric, UsagePage, UsageSummary, UsageCurrency } from '../../state/UsageTypes';
import { UsageFormat, usageText } from '../../components/UsageFormat';
import { addUsageParts, usageActivity, usageCacheRate, usageCurrencies, usageDayTotals, usageHeatLevels,
  usagePageClock, usageValue, usageScaleTop } from '../../components/UsageStats';
import type { UsageDayTotal, UsageGrouping, UsageTrendUnit } from '../../components/UsageStats';
import { currencyRank } from './UsageBalances';
import { series } from './UsageAccounts';
import type { UsageSeries } from './UsageAccounts';

export interface UsageDimension { kind: 'model' | 'project'; value: string; name: string; }
export interface ChartRow { key: string; name: string; parts: TokenParts; value: number | null; color?: number; }
export interface ChartBar {
  at: number;
  parts: TokenParts;
  agents: Map<string, TokenParts>;
  values: number[];
  value: number | null;
}

export function usageAmounts(parts: TokenParts, savings: boolean = false): UsageCurrency[] {
  const amounts: UsageCurrency[] = [];
  for (const cost of usageCurrencies(parts)) {
    const value = savings ? cost.cacheSaved : cost.cost;
    if (value !== null && (!savings || value > 0)) amounts.push({ currency: cost.currency, cost: value, cacheSaved: cost.cacheSaved });
  }
  return amounts.sort((a, b) => currencyRank(a.currency) - currencyRank(b.currency));
}

export function usageMoney(parts: TokenParts, language: string, savings: boolean = false): string {
  const amounts = usageAmounts(parts, savings);
  return UsageFormat.costs(amounts, UsageFormat.qualifiedSymbols(amounts.map(c => c.currency)), language).split(' · ').join(' + ');
}

function collect(map: Map<string, TokenParts>, key: string, parts: TokenParts): void {
  const sum = map.get(key) ?? emptyParts();
  addUsageParts(sum, parts);
  map.set(key, sum);
}

export function chartFamily(id: string): string {
  const base = id.split('~')[0];
  return base === 'gemini-cli' ? 'gemini' : base;
}

function inSeries(id: string, key: string): boolean {
  const base = chartFamily(id);
  if (key === 'google') return base === 'gemini' || base === 'antigravity';
  return !key || base === (key === 'claude' ? 'claude-code' : key);
}

function seriesSummary(source: UsageSummary, key: string): UsageSummary {
  return { ...source, days: source.days.filter(d => inSeries(d.agentId, key)),
    models: source.models.filter(m => inSeries(m.agentId, key)),
    projects: source.projects.filter(p => inSeries(p.agentId, key)),
    clock: source.clock.filter(h => inSeries(h.agentId, key)),
    agents: source.agents.filter(id => inSeries(id, key)) };
}

export function seriesPage(page: UsagePage, key: string): UsagePage {
  if (!key) return page;
  return { ...page, summary: seriesSummary(page.summary, key),
    hours: page.hours ? { starts: page.hours.starts, summary: seriesSummary(page.hours.summary, key) } : null };
}

export function chartMetric(index: number): UsageMetric {
  return index === 2 ? 'cost' : index === 1 ? 'requests' : 'tokens';
}

export class UsageCharts {
  total: TokenParts = emptyParts();
  previous: TokenParts | null = null;
  currencies: string[] = [];
  currency: string = '';
  unit: UsageTrendUnit = 'day';
  bars: ChartBar[] = [];
  daily: TokenParts[] = [];
  endsToday: boolean = false;
  legends: UsageSeries[] = [];
  all: Map<string, TokenParts> = new Map();
  rows: ChartRow[] = [];
  hours: number[] = [];
  busiest: number = -1;
  activity: UsageDayTotal[] = [];
  levels: number[] = [];
  facts: string[] = [];
  average: number | null = null;
  floor: number = 0;
  ceiling: number = 1;
  index: number = 0;
  language: string = 'en';
  turns: boolean = false;

  value(p: TokenParts, index: number = this.index): number | null {
    if (index === 3) return usageCacheRate(p);
    if (index === 2) return usageCurrencies(p).find(c => c.currency === this.currency)?.cost ?? null;
    return usageValue(p, chartMetric(index), this.turns ? 'kettu' : 'computer') ?? null;
  }

  display(v: number | null, index: number = this.index, axis: boolean = false): string {
    if (v === null) return '—';
    if (index === 3) return Math.round(100 * v) + '%';
    if (index === 2) {
      const sign = UsageFormat.qualifiedSymbols(this.currencies).get(this.currency) ??
        (this.currency === 'CNY' ? '¥' : this.currency === 'USD' ? '$' : this.currency + ' ');
      if (axis) return UsageFormat.axisUsd(v, sign);
      return v >= 100 ? UsageFormat.usd(v, sign) : UsageFormat.money(v, sign, this.language);
    }
    if (index === 1 && v < 10000) return UsageFormat.whole(v, this.language);
    return UsageFormat.figure(Math.round(v), this.language);
  }

  figure(p: TokenParts, index: number): string {
    if (index === 2) return usageMoney(p, this.language) || usageText(this.language, 'Unpriced', '无价格');
    return this.display(this.value(p, index), index);
  }

  currencyLabels(): string[] {
    const symbols = UsageFormat.qualifiedSymbols(this.currencies);
    return this.currencies.map(code => symbols.get(code) ?? (code === 'CNY' ? '¥' : code === 'USD' ? '$' : code));
  }

  difference(index: number): string {
    if (!this.previous || (index === 2 && this.currencies.length > 1)) return '';
    const before = this.value(this.previous, index);
    const value = this.value(this.total, index);
    if (value === null || before === null || (!before && index !== 3)) return '';
    const delta = Math.round((value - before) * 100 / (index === 3 ? 1 : before));
    return (delta > 0 ? '+' : '') + delta + (index === 3 ? usageText(this.language, ' pt', ' 点') : '%');
  }

  private selection: string = '';

  private breakdown(page: UsagePage, group: UsageGrouping, agent: string, names: Map<string, string>): void {
    const rows = new Map<string, TokenParts>();
    const colors = new Map<string, number>();
    if (group === 'agent') {
      for (const series of this.legends) for (const id of series.agents) colors.set(id, series.color);
      this.all.forEach((p, id) => { if ((!agent || agent === id) && inSeries(id, this.selection)) rows.set(id, p); });
    } else if (group === 'model') {
      for (const m of page.summary.models) if (!agent || m.agentId === agent) collect(rows, m.model, m.parts);
    } else {
      for (const item of page.summary.projects) {
        if (!agent || item.agentId === agent) collect(rows, item.scratch ? '' : item.project ?? '', item.parts);
      }
    }
    rows.forEach((p, key) => {
      const name = group === 'agent' ? names.get(key) ?? key : group === 'project' ?
        key.split(/[\\/]/).pop() || usageText(this.language, 'No project', '无项目') : key;
      this.rows.push({ key, name, parts: p, value: this.value(p), color: colors.get(key) });
    });
    this.rows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  }

  groupParts(group: UsageSeries, agents: Map<string, TokenParts>): TokenParts {
    const total = emptyParts();
    for (const id of group.agents) {
      const item = agents.get(id);
      if (item) addUsageParts(total, item);
    }
    return total;
  }

  private timeline(page: UsagePage, days: UsageDayTotal[], agent: string): void {
    const hourly = page.hours && page.calendar.isOneDay(page.range);
    const rows = hourly && page.hours ? usageDayTotals(page.hours.summary.days, page.hours.starts) : days;
    this.unit = hourly ? 'hour' : this.daily.length >= 365 ? 'month' : this.daily.length >= 90 ? 'week' : 'day';
    for (const day of rows) {
      if (day.day < page.range.from || day.day >= page.range.to) continue;
      const at = Math.max(page.range.from, this.unit === 'month' ? page.calendar.monthStart(day.day) :
        this.unit === 'week' ? page.calendar.weekStart(day.day) : day.day);
      if (this.bars[this.bars.length - 1]?.at !== at) {
        this.bars.push({ at, parts: emptyParts(), agents: new Map(), values: [], value: null });
      }
      const bar = this.bars[this.bars.length - 1];
      day.agents.forEach((p, id) => {
        collect(bar.agents, id, p);
        if ((!agent || agent === id) && inSeries(id, this.selection)) addUsageParts(bar.parts, p);
      });
    }
    let peak = 0;
    let low = 0.8;
    for (const bar of this.bars) {
      bar.value = this.value(bar.parts);
      peak = Math.max(peak, bar.value ?? 0);
      low = Math.min(low, bar.value ?? 1);
      for (const group of this.legends) {
        const p = agent ? (group.agents.includes(agent) ? bar.parts : emptyParts()) : this.groupParts(group, bar.agents);
        bar.values.push(this.selection && this.selection !== group.key ? 0 : this.value(p) ?? 0);
      }
    }
    this.ceiling = this.index === 3 ? 1 : usageScaleTop(peak);
    this.floor = this.index === 3 ? Math.floor(low * 10) / 10 : 0;
    const total = this.value(this.total);
    this.average = total === null || this.index === 3 ? total : total / Math.max(1, this.bars.length);
  }

  private history(page: UsagePage, days: UsageDayTotal[], agent: string): void {
    const activity = usageActivity(days, page.today, 'tokens', page.scope, page.calendar);
    this.activity = activity.days;
    this.levels = usageHeatLevels(activity.days.map(d => this.value(d.parts) ?? 0));
    const weekday: TokenParts[] = [];
    for (let i = 0; i < 7; i++) weekday.push(emptyParts());
    const sum = emptyParts();
    let active = 0;
    for (const day of this.activity) {
      if (!partsTotal(day.parts)) continue;
      addUsageParts(sum, day.parts);
      addUsageParts(weekday[new Date(day.day).getDay()], day.parts);
      active++;
    }
    const values = weekday.map(p => this.value(p) ?? 0);
    const value = this.value(sum);
    this.facts = [this.display(value == null || this.index === 3 ? value : value / Math.max(active, 1)),
      String(activity.current), active ? UsageFormat.weekday(values.indexOf(Math.max(...values)), this.language) : '—',
      String(active), String(activity.longest?.days ?? 0)];
    const clock = usagePageClock(page);
    if (!clock?.length) return;
    const hours: TokenParts[] = [];
    for (let i = 0; i < 24; i++) hours.push(emptyParts());
    for (const row of clock) if ((!agent || agent === row.agentId) && hours[row.hour]) addUsageParts(hours[row.hour], row.parts);
    this.hours = hours.map(p => this.value(p) ?? 0);
    this.busiest = this.hours.indexOf(Math.max(...this.hours));
    if (this.hours[this.busiest] <= 0) this.hours = [];
  }

  constructor(page?: UsagePage, names: Map<string, string> = new Map(), agent: string = '', index: number = 0,
    group: UsageGrouping = 'model', currency: string = '', language: string = 'en', catalog: string[] = [], selection: string = '') {
    if (!page) return;
    this.language = language;
    this.selection = selection;
    this.index = index;
    this.turns = page.scope === 'kettu';
    const days = usageDayTotals(page.summary.days, page.starts);
    const filtered = seriesPage(page, selection);
    const selected = agent || selection ? usageDayTotals(filtered.summary.days, page.starts, agent || null) : days;
    const before = page.calendar.add(-page.calendar.days(page.range.from, page.range.to), page.range.from);
    const prior = emptyParts();
    for (let i = 0; i < days.length; i++) {
      const d = selected[i];
      if (d.day >= page.range.to) continue;
      if (d.day < page.range.from) {
        if (d.day >= before) addUsageParts(prior, d.parts);
        continue;
      }
      this.endsToday = page.calendar.day(d.day) === page.today;
      this.daily.push(d.parts);
      addUsageParts(this.total, d.parts);
      days[i].agents.forEach((p, id) => collect(this.all, id, p));
    }
    if (partsTotal(prior) && page.starts[0] <= before) this.previous = prior;
    this.currencies = usageAmounts(this.total).map(c => c.currency);
    this.currency = this.currencies.includes(currency) ? currency : this.currencies[0] ?? 'USD';
    const families = new Set<string>();
    for (const id of catalog.concat(Array.from(names.keys()), Array.from(this.all.keys()))) families.add(chartFamily(id));
    for (const s of series(Array.from(families))) {
      const ids = Array.from(this.all.keys()).filter(id => s.agents.includes(chartFamily(id)));
      if (ids.length) this.legends.push({ key: s.key, color: s.color, agents: ids });
    }
    this.timeline(page, days, agent);
    this.breakdown(filtered, group, agent, names);
    if (!page.provisional) this.history(filtered, selected, agent);
  }
}
