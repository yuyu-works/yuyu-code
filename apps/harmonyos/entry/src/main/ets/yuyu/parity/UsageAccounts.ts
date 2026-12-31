import { usageLimitsShortName } from '../../state/UsageLimitsFormat';
import { usageLimitsMatchingScope } from '../../state/UsageLimitsModel';
import { subscriptionDays } from '../../state/UsageSubscriptions';
import { windowLength } from './QuotaRules';
import type { QuotaCardMetricWindow, SortableQuotaCard } from './QuotaRules';

export interface WindowFact {
  name: string;
  minutes: number | null;
  percent: number;
  reached: boolean;
  covered: boolean;
  money: boolean;
  resetsAt: number | null;
  runsOutAt: number | null;
  source?: QuotaCardMetricWindow;
}

export interface WindowGroup {
  kind: string;
  name: string | null;
  windows: WindowFact[];
}

export interface Account {
  id: string;
  agent: string;
  state: string;
  attention: string | null;
  days: number | null;
  groups: WindowGroup[];
}

export function accountFacts(card: SortableQuotaCard, agent: string, now: number, language: string): Account {
  const main = new Set(card.main ?? card.windows);
  const primary: WindowGroup = { kind: 'plan', name: null, windows: [] };
  const groups = [primary];
  for (const row of card.windows) {
    const extra = row.analysis.isOverage;
    const name = main.has(row) ? null : usageLimitsMatchingScope(row.limit);
    let group = primary;
    if (extra || !main.has(row)) {
      const kind = extra ? 'extra' : 'models';
      const existing = groups.find(item => item.kind === kind && item.name === name);
      if (existing) group = existing;
      else {
        group = { kind, name, windows: [] };
        groups.push(group);
      }
    }
    const length = windowLength(row.limit);
    group.windows.push({ name: usageLimitsShortName(row.limit, language), minutes: length ? length / 60000 : null,
      percent: row.percent, reached: row.analysis.reached, covered: row.analysis.covered,
      money: !!row.limit.amount || extra, resetsAt: row.resetsAt, runsOutAt: row.analysis.status.outAt ?? null, source: row });
  }
  return { id: card.key, agent, state: card.state, attention: card.attention === 'other' ? null : card.attention ?? null,
    days: card.expiresOn ? subscriptionDays(card.expiresOn, now) : null, groups };
}

function plain(g: WindowGroup): boolean { return g.kind !== 'extra' && g.windows.some(w => !w.money); }

export function lead(a: Account): WindowFact[] {
  return (a.groups.find(plain)?.windows ?? []).filter(w => !w.money);
}

function tightest(windows: WindowFact[]): WindowFact | null {
  let best: WindowFact | null = null;
  for (const w of windows) {
    if (!best || w.percent > best.percent ||
      (w.percent === best.percent && (w.resetsAt ?? Infinity) < (best.resetsAt ?? Infinity))) best = w;
  }
  return best;
}

export function fullest(a: Account): WindowFact | null { return tightest(lead(a)); }

function usedUp(w: WindowFact): boolean { return w.reached && !w.covered; }

export function backAt(a: Account): number {
  return lead(a).filter(usedUp).reduce((last, w) => Math.max(last, w.resetsAt ?? Infinity), -Infinity);
}

function outAt(a: Account): number {
  return lead(a).reduce((first, w) => Math.min(first, w.runsOutAt ?? Infinity), Infinity);
}

export function kindOf(a: Account): string {
  if (a.attention) return 'need';
  const rows = lead(a);
  if (rows.some(usedUp)) return 'used';
  if (rows.some(w => (w.reached && w.covered) || w.runsOutAt != null || w.percent >= 90)) return 'early';
  if ((a.state === 'reading' || a.state === 'failed') && a.groups.every(g => !g.windows.length)) return 'blank';
  return 'ok';
}

export interface Counts { need: number; used: number; early: number; ok: number; blank: number; }

export function count(list: Account[]): Counts {
  const counts: Counts = { need: 0, used: 0, early: 0, ok: 0, blank: 0 };
  for (const a of list) {
    switch (kindOf(a)) {
      case 'need': counts.need++; break;
      case 'used': counts.used++; break;
      case 'early': counts.early++; break;
      case 'blank': counts.blank++; break;
      default: counts.ok++;
    }
  }
  return counts;
}

export function step(p?: number | null): number {
  return p == null || p < 12 ? 0 : p < 30 ? 1 : p < 50 ? 2 : p < 70 ? 3 : 4;
}

export function cell(a: Account): number | string {
  const k = kindOf(a);
  return k === 'ok' ? step(fullest(a)?.percent) : k;
}

function rank(a: Account): number[] {
  const p = fullest(a)?.percent ?? -1;
  switch (kindOf(a)) {
    case 'need': return [0, a.attention === 'stopped' ? 0 : a.attention === 'login' ? 1 : 2,
      a.attention === 'soon' ? a.days ?? Infinity : 0];
    case 'used': return [1, backAt(a), 0];
    case 'early': return [2, lead(a).some(w => w.covered && w.reached) ? -Infinity : outAt(a), -p];
    case 'ok': return [3, -p, 0];
    default: return [4, a.state === 'failed' ? 0 : 1, 0];
  }
}

interface Ordered { a: Account; key: number[]; index: number; }

export function order(list: Account[]): Account[] {
  return list.map((a: Account, index: number): Ordered => ({ a, key: rank(a), index }))
    .sort((x, y) => {
      for (let i = 0; i < 3; i++) if (x.key[i] !== y.key[i]) return x.key[i] < y.key[i] ? -1 : 1;
      return x.index - y.index;
    }).map(row => row.a);
}

export interface AgentRow { agent: string | null; count: number; average: number | null; ids: string[]; kinds?: number; }

function agentRow(agent: string | null, list: Account[]): AgentRow {
  let n = 0;
  let sum = 0;
  for (const a of list) {
    const w = fullest(a);
    if (a.attention === 'stopped' || a.attention === 'login' || !w) continue;
    n++;
    sum += w.percent;
  }
  return { agent, count: list.length, average: n ? Math.round(sum / n) : null, ids: order(list).map(a => a.id) };
}

export function agents(list: Account[], max: number = 4): AgentRow[] {
  const groups = new Map<string, Account[]>();
  for (const a of list) {
    const rows: Account[] = groups.get(a.agent) ?? [];
    rows.push(a);
    groups.set(a.agent, rows);
  }
  const keys = Array.from(groups.keys()).sort((a, b) => groups.get(b)!.length - groups.get(a)!.length);
  const keep = keys.length > max ? keys.slice(0, max - 1) : keys;
  const rows = keep.map(key => agentRow(key, groups.get(key)!));
  if (keep.length < keys.length) {
    const other = agentRow(null, list.filter(a => !keep.includes(a.agent)));
    other.kinds = keys.length - keep.length;
    rows.push(other);
  }
  return rows;
}

export interface GridBounds { width: number; height: number; from: number; min?: number; between?: number; }
export interface CellSize { size: number; gap: number; columns: number; }

export function fit(counts: number[], box: GridBounds): CellSize | null {
  for (let size = box.from; size >= 5; size--) {
    const gap = size >= 14 ? 4 : size >= 10 ? 3 : 2;
    const columns = Math.max(1, Math.floor((box.width + gap) / (size + gap)));
    const height = counts.reduce((sum, n) => sum + Math.max(box.min ?? 0, Math.ceil(n / columns) *
      (size + gap) - gap), 0) + (box.between ?? 0) * (counts.length - 1);
    if (height <= box.height) return { size, gap, columns };
  }
  return null;
}

export interface Heading {
  kind: string;
  count?: number;
  stopped?: number;
  login?: number;
  soon?: number;
  failed?: number;
  reading?: number;
  percent?: number;
  at?: number | null;
}

export interface AccountTitle { big: Heading; small: Heading | null; }

export function title(list: Account[], left: boolean = false): AccountTitle {
  const c = count(list);
  const usable: Heading = { kind: 'usable', count: c.ok + c.early };
  const failed = list.filter(a => !a.attention && a.state === 'failed').length;
  const reading = list.filter(a => a.state === 'reading' && kindOf(a) === 'blank').length;
  const unread: Heading = { kind: 'unread', failed, reading };
  const n = (kind: string): number => list.filter(a => a.attention === kind).length;
  if (!list.length) return { big: { kind: 'none' }, small: null };
  if (c.blank === list.length) return { big: { kind: reading ? 'reading' : 'failed' },
    small: failed && reading ? unread : { kind: 'accounts', count: list.length } };
  if (c.need) return { big: { kind: 'need', count: c.need },
    small: { kind: 'need', stopped: n('stopped'), login: n('login'), soon: n('soon') } };
  if (c.used) {
    const next = list.filter(a => kindOf(a) === 'used').reduce((t, a) => Math.min(t, backAt(a)), Infinity);
    const at = Number.isFinite(next) ? next : null;
    if (c.used === list.length) return { big: { kind: 'allUsed' }, small: at ? { kind: 'back', at } : null };
    return { big: usable, small: { kind: 'used', count: c.used, at } };
  }
  const early = list.map(outAt).filter(value => Number.isFinite(value));
  if (early.length) return { big: usable, small: { kind: 'early', count: early.length,
    at: early.reduce((t, value) => Math.min(t, value), Infinity) } };
  if (failed || reading) return { big: usable, small: unread };
  const candidates: WindowFact[] = [];
  for (const a of list) {
    const window = fullest(a);
    if (!a.attention && window) candidates.push(window);
  }
  const w = tightest(candidates);
  return { big: c.early ? usable : { kind: 'fine' },
    small: w ? { kind: 'tightest', percent: left ? 100 - w.percent : w.percent, at: w.resetsAt ?? null } : null };
}

export interface Ring { window: string; label: string; percent: number; }
export interface Rings { show: Ring[]; more: number; }
export interface QuotaLine { kind: string; window: string | null; at: number | null; }

export function ringWindows(a: Account): WindowFact[] {
  const rows: WindowFact[] = [];
  for (const group of a.groups.filter(plain)) {
    rows.push(...group.windows.filter(w => !w.money).sort((x, y) => (y.minutes ?? 0) - (x.minutes ?? 0)));
  }
  return rows;
}

export function rings(a: Account, max: number = 3): Rings {
  const main = a.groups.find(plain);
  const seen = new Set<WindowGroup>();
  const all = ringWindows(a).map((w: WindowFact): Ring => {
    const g = a.groups.find(group => group.windows.includes(w))!;
    const label = g === main || !g.name ? w.name : seen.has(g) ? g.name + ' ' + w.name : g.name;
    seen.add(g);
    return { window: w.name, label, percent: w.percent };
  });
  return { show: all.slice(0, max), more: Math.max(0, all.length - max) };
}

export function statusWindow(a: Account): WindowFact | null {
  const ws = lead(a);
  const used = ws.filter(usedUp).sort((x, y) => (y.resetsAt ?? Infinity) - (x.resetsAt ?? Infinity))[0];
  const covered = ws.find(w => w.reached && w.covered);
  const early = ws.filter(w => w.runsOutAt != null).sort((x, y) => x.runsOutAt! - y.runsOutAt!)[0];
  return used ?? covered ?? early ?? fullest(a);
}

export function line(a: Account, w: WindowFact | null = statusWindow(a)): QuotaLine {
  if (!w) return { kind: 'none', window: null, at: null };
  if (usedUp(w)) return { kind: 'back', window: w.name, at: w.resetsAt };
  if (w.reached && w.covered) return { kind: 'covered', window: w.name, at: w.resetsAt };
  if (w.runsOutAt != null) return { kind: 'early', window: w.name, at: w.runsOutAt };
  return { kind: 'reset', window: w.name, at: w.resetsAt };
}

function localDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

export function resetSlot(at: number | null, now: number, day: (ms: number) => number = localDay): number {
  if (at == null || !Number.isFinite(at)) return 5;
  if (at - now <= 3600000) return 0;
  if (at - now <= 10800000) return 1;
  const d = day(at) - day(now);
  return d <= 0 ? 2 : d <= 2 ? d + 2 : 5;
}

export interface ResetRow { total: number; by: Map<string, number>; }

export function resetRows(list: Account[], now: number, day: (ms: number) => number = localDay): ResetRow[] {
  const rows: ResetRow[] = [];
  for (let i = 0; i < 6; i++) rows.push({ total: 0, by: new Map() });
  for (const a of list) {
    if (kindOf(a) !== 'used') continue;
    const row = rows[resetSlot(backAt(a), now, day)];
    row.total++;
    row.by.set(a.agent, (row.by.get(a.agent) ?? 0) + 1);
  }
  return rows;
}

export interface Due { attention: string | null; days: number | null; }

export function dueSlot(a: Due): number {
  return a.attention === 'stopped' || (a.days != null && a.days < 0) ? 0 :
    a.days == null ? 5 : a.days <= 3 ? 1 : a.days <= 7 ? 2 : a.days <= 30 ? 3 : 4;
}

export function dueRows(list: Account[]): number[] {
  const rows = [0, 0, 0, 0, 0, 0];
  for (const a of list) rows[dueSlot(a)]++;
  return rows;
}

export interface UsageSeries { key: string; color: number; agents: string[]; }

export function series(seen: string[]): UsageSeries[] {
  const free = seen.includes('gemini') || seen.includes('antigravity') ? [4] : [3, 4];
  const rows: UsageSeries[] = [];
  for (const id of seen) {
    const google = id === 'gemini' || id === 'antigravity';
    const color = id === 'codex' ? 1 : id === 'claude-code' ? 2 : google ? 3 : free.shift() ?? 0;
    const key = google ? 'google' : id === 'claude-code' ? 'claude' : color === 0 ? 'other' : id;
    const row = rows.find(r => r.key === key);
    if (row) row.agents.push(id);
    else rows.push({ key, color, agents: [id] });
  }
  return rows.sort((x, y) => Number(!x.color) - Number(!y.color));
}
