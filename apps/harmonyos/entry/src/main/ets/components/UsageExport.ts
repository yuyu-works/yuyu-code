import { emptyParts, partsTotal } from '../state/UsageTypes';
import type { TokenParts, UsageMetric, UsagePage } from '../state/UsageTypes';
import { addUsageParts, usageCacheRate, usageCurrencies, usageDayTotals, usageFigures, usagePageClock, usageValue } from './UsageStats';

export interface UsageFile { name: string; text: string; }
export type UsageFileFormat = 'csv' | 'json';
interface Row { key: string; name: string; agents: string[]; parts: TokenParts; share: number; }
interface Fields {
  tokens: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRate: number | null;
  cacheRead: number;
  cacheWrite: number;
  requests: number;
  turns: number;
  estimatedCost: Record<string, number | null>;
  cacheSaved: Record<string, number | null>;
  unpricedTokens: number;
  key?: string;
  name?: string;
  agents?: string[];
  share?: number;
  days?: number;
  activeDays?: number;
  at?: string;
  timestamp?: number;
  hour?: number;
}
interface TokenType { type: string; tokens: number; share: number; }
interface ExportRange { from: string; to: string; }
interface Filters {
  host: string; scope: string; metric: string; agent: string | null; model: string | null; project: string | null;
  range: ExportRange; cached: boolean; dailyOnly: boolean;
}
interface Breakdowns { models: Fields[]; projects: Fields[]; agents: Fields[]; tokenTypes: TokenType[]; }
interface Series { unit: string; points: Fields[]; }
interface Payload {
  schemaVersion: number; exportedAt: string; currencies: string[]; timezone: string; pricesAsOf: string;
  filters: Filters; totals: Fields; breakdowns: Breakdowns; series: Series; timeOfDay: Fields[];
}

function two(n: number): string { return String(n).padStart(2, '0'); }

function dateLabel(timestamp: number, hourly: boolean = false): string {
  const d = new Date(timestamp);
  const date = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  if (!hourly) return date;
  const offset = -d.getTimezoneOffset();
  return date + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + (offset < 0 ? '-' : '+') +
    two(Math.floor(Math.abs(offset) / 60)) + ':' + two(Math.abs(offset) % 60);
}

// Labels and paths can carry identifiers even when no account fields are copied.
function clean(value: string): string {
  return value.replace(/[^\s/@]+@[^\s/@]+|[a-f0-9]{64}|(?:sk-|gh[pousr]_|github_pat_|bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s/]+/gi, '[redacted]');
}

function cell(value: string): string {
  const safe = /^(?:[\t\r\n]|\s*[=+\-@])/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function rounded(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function fields(parts: TokenParts, codes: string[]): Fields {
  const result: Fields = { tokens: partsTotal(parts), input: parts.input, output: parts.output,
    reasoning: parts.reasoning, cacheRate: usageCacheRate(parts), cacheRead: parts.cacheRead, cacheWrite: parts.cacheWrite, requests: parts.requests,
    turns: parts.turns, estimatedCost: {}, cacheSaved: {}, unpricedTokens: parts.unpricedTokens };
  for (const code of codes) {
    result.estimatedCost[code] = null;
    result.cacheSaved[code] = null;
  }
  for (const item of usageCurrencies(parts)) {
    result.estimatedCost[item.currency] = item.cost === null ? null : rounded(item.cost, 6);
    result.cacheSaved[item.currency] = rounded(item.cacheSaved, 6);
  }
  return result;
}

function add(rows: Map<string, Row>, key: string, name: string, id: string, parts: TokenParts): void {
  const row: Row = rows.get(key) ?? { key, name, agents: [], parts: emptyParts(), share: 0 };
  if (!row.agents.includes(id)) row.agents.push(id);
  addUsageParts(row.parts, parts);
  rows.set(key, row);
}

function entries(rows: Row[], codes: string[]): Fields[] {
  return rows.map((row: Row): Fields => {
    const item = fields(row.parts, codes);
    item.key = clean(row.key);
    item.name = clean(row.name);
    item.agents = row.agents.map(clean);
    item.share = rounded(row.share, 4);
    return item;
  });
}

function csvLine(section: string, row: Row, codes: string[], names: Map<string, string>): string {
  const agents = row.agents.map((id: string): string => names.get(id) ?? id).join('; ');
  const words = [section, row.name, row.key, agents].map(clean).map(cell);
  const f = fields(row.parts, codes);
  const counts = [f.tokens, f.input, f.output, f.reasoning, f.cacheRead, f.cacheWrite, f.requests, f.turns];
  const columns = words.concat(counts.map((n: number): string => String(n)));
  columns.push(f.cacheRate === null ? '' : String(rounded(f.cacheRate * 100, 2)));
  for (const code of codes) {
    columns.push(String(f.estimatedCost[code] ?? ''), String(f.cacheSaved[code] ?? ''));
  }
  columns.push(String(f.unpricedTokens), String(rounded(row.share * 100, 2)));
  return columns.join(',');
}

// Finish serializing the displayed page before opening a file or awaiting the share panel.
export function usageExport(page: UsagePage, metric: UsageMetric, agent: string | null, names: Map<string, string>,
  format: UsageFileFormat, now: number = Date.now(), hidden: boolean = false,
  model: string | null = null, project: string | null = null): UsageFile | null {
  const days = usageDayTotals(page.summary.days, page.starts, agent)
    .filter(day => day.day >= page.range.from && day.day < page.range.to);
  const facts = usageFigures(days, page.range, metric, page.scope);
  if (facts.tokens === 0) return null;
  const models = new Map<string, Row>();
  const projects = new Map<string, Row>();
  const agents = new Map<string, Row>();
  const clock: TokenParts[] = [];
  if (!page.dailyOnly) {
    for (const item of page.summary.models) {
      if (agent === null || agent === item.agentId) add(models, item.model, item.model, item.agentId, item.parts);
    }
    for (const item of page.summary.projects) {
      if (agent !== null && agent !== item.agentId) continue;
      const path = item.scratch ? '' : item.project ?? '';
      const segments = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
      add(projects, path, segments[segments.length - 1], item.agentId, item.parts);
    }
  }
  const byHour = usagePageClock(page);
  if (byHour) {
    for (let i = 0; i < 24; i++) clock.push(emptyParts());
    for (const item of byHour) {
      if (agent === null || agent === item.agentId) addUsageParts(clock[item.hour], item.parts);
    }
  }
  // A turn can use several models. Count it only once in the agent total.
  for (const day of days) {
    day.agents.forEach((parts: TokenParts, id: string): void => add(agents, id, names.get(id) ?? id, id, parts));
  }
  const value = (row: Row): number => usageValue(row.parts, metric, page.scope) ?? 0;
  const sorted = (group: Map<string, Row>): Row[] => {
    const rows = Array.from(group.values());
    const total = rows.reduce((sum: number, row: Row): number => sum + value(row), 0);
    for (const row of rows) row.share = total > 0 ? value(row) / total : 0;
    return rows.sort((a: Row, b: Row): number => b.share - a.share || a.key.localeCompare(b.key));
  };
  const modelRows = sorted(models);
  const projectRows = sorted(projects);
  const agentRows = sorted(agents);
  const hours = page.hours;
  const points = hours === null ? days : usageDayTotals(hours.summary.days, hours.starts, agent)
    .filter(day => day.day >= page.range.from && day.day < page.range.to);
  const series = points.map((point): Row => {
    const key = dateLabel(point.day, hours !== null);
    const amount = usageValue(point.parts, metric, page.scope) ?? 0;
    return { key, name: key, agents: Array.from(point.agents.keys()), parts: point.parts,
      share: facts.total > 0 ? amount / facts.total : 0 };
  });
  const alias = (id: string): string => names.get(id) ?? 'Agent';
  if (hidden) {
    for (const row of agentRows) {
      row.name = alias(row.key);
      row.key = row.name;
    }
    for (const row of modelRows.concat(projectRows, agentRows, series)) row.agents = row.agents.map(alias);
  }
  const codes: string[] = [];
  for (const parts of [facts.parts].concat(modelRows.concat(projectRows, agentRows, series).map(row => row.parts), clock)) {
    for (const item of usageCurrencies(parts)) {
      if (!codes.includes(item.currency)) codes.push(item.currency);
    }
  }
  if (codes.length === 0) codes.push('USD');
  const from = dateLabel(page.range.from);
  const to = dateLabel(page.range.to - 1);
  const host = (page.hostNames ?? []).map((name: string, index: number): string => {
    const range = page.hostRanges?.[index];
    return range ? name + ' (' + dateLabel(range.from) + '..' + dateLabel(range.to - 1) + ')' : name;
  }).join(', ');
  const name = 'yuyu-usage-' + from + (from === to ? '' : '-to-' + to) + '.' + format;
  if (format === 'csv') {
    const columns = ['section', 'name', 'key', 'agents', 'total_tokens', 'input_tokens', 'output_tokens',
      'reasoning_tokens', 'cache_read_tokens', 'cache_write_tokens', 'requests', 'turns', 'cache_rate_percent'];
    for (const code of codes) columns.push('estimated_cost_' + code.toLowerCase(), 'cache_saved_' + code.toLowerCase());
    columns.push('unpriced_tokens', 'share_percent');
    const summary: Row = { name: host + (page.cached ? ' (cached)' : '') + (page.dailyOnly ? ' (daily only)' : ''),
      key: from === to ? from : from + '..' + to, agents: hidden ? Array.from(agents.keys()).map(alias) : Array.from(agents.keys()), parts: facts.parts, share: 1 };
    const lines = [columns.join(','), csvLine('summary', summary, codes, names)];
    for (const row of modelRows) lines.push(csvLine('model', row, codes, names));
    for (const row of projectRows) lines.push(csvLine('project', row, codes, names));
    for (const row of agentRows) lines.push(csvLine('agent', row, codes, names));
    for (const row of series) lines.push(csvLine(hours ? 'hourly' : 'daily', row, codes, names));
    return { name, text: '\uFEFF' + lines.join('\r\n') + '\r\n' };
  }
  const totals = fields(facts.parts, codes);
  totals.days = facts.days;
  totals.activeDays = facts.activeDays;
  const kind = (type: string, tokens: number): TokenType => {
    return { type, tokens, share: rounded(tokens / facts.tokens, 4) };
  };
  const payload: Payload = {
    schemaVersion: 1, exportedAt: new Date(now).toISOString(), currencies: codes,
    timezone: clean(page.calendar.timeZone), pricesAsOf: clean(page.summary.pricesAsOf),
    filters: { host: clean(host), scope: page.scope, metric, agent: agent === null ? null : clean(hidden ? alias(agent) : agent),
      model, project, range: { from, to }, cached: page.cached === true, dailyOnly: page.dailyOnly === true },
    totals, breakdowns: { models: entries(modelRows, codes), projects: entries(projectRows, codes),
      agents: entries(agentRows, codes), tokenTypes: [kind('cacheRead', totals.cacheRead), kind('cacheWrite', totals.cacheWrite),
        kind('input', totals.input), kind('output', totals.output), kind('reasoning', totals.reasoning)] },
    series: { unit: hours ? 'hour' : 'day', points: series.map((row: Row, index: number): Fields => {
      const point = fields(row.parts, codes);
      point.at = row.key;
      point.timestamp = points[index].day;
      return point;
    }) },
    timeOfDay: clock.map((parts: TokenParts, hour: number): Fields => {
      const slot = fields(parts, codes);
      slot.hour = hour;
      return slot;
    }),
  };
  return { name, text: JSON.stringify(payload, null, 2) };
}
