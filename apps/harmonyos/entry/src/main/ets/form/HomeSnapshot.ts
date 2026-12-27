import type { PlanLimitDisplayMode } from '../state/UsageLimitsModel';
import { validCardId, validTime } from './SessionSnapshot';

export interface CardSpend {
  day: number;
  days: number[];
}

export interface CardLimit {
  key: string;
  host: string;
  title: string;
  windows: CardWindow[];
}

export interface CardWindow {
  reached: boolean;
  percent: number;
  reset: number;
}

export interface HomeRow {
  id: string;
  title: string;
  state: string;
  activity?: string;
}

export interface RankedRow extends HomeRow {
  updatedAt: number;
}

export interface CardChoice {
  formId?: string;
  ownerId: string;
  id: string;
}

export interface CardComputer {
  id: string;
  offline: boolean;
  loading: boolean;
}

export interface ProjectRow {
  id: string;
  title: string;
  needs: number;
  working: number;
  unread: number;
  rows: HomeRow[];
}

export interface RankedProject extends ProjectRow {
  updatedAt: number;
  rows: RankedRow[];
}

export interface HomeView {
  projects: ProjectRow[];
  limits: CardLimit[];
  waiting: HomeRow[];
  bots: HomeRow[];
}

export interface CardPick extends HomeView {
  formIds?: string[];
  id: string;
}

export interface HomeSnapshot extends HomeView {
  ready: boolean;
  hostsReady?: boolean;
  ownerId: string;
  hosts: CardComputer[];
  updatedAt: number;
  spend?: CardSpend;
  displayMode?: PlanLimitDisplayMode;
  picks: CardPick[];
}

export function homeSnapshot(): HomeSnapshot {
  return { ready: false, ownerId: '', hosts: [], projects: [], updatedAt: 0, limits: [], waiting: [], bots: [], picks: [] };
}

// Projects have paths instead of IDs. Use a stable local lookup key, keeping paths in memory only.
export function cardKey(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    first = Math.imul(first ^ value.charCodeAt(i), 0x01000193);
    second = Math.imul(second ^ value.charCodeAt(value.length - i - 1), 0x01000193);
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

export function cardHost(id: string): boolean {
  return typeof id === 'string' && /^[^/\s]{1,200}$/.test(id);
}

function title(value: string): boolean {
  return typeof value === 'string' && value.length <= 120;
}

export function visibleRow(row: HomeRow): HomeRow {
  return { id: row.id, title: row.title, state: row.state };
}

// Match the largest overview's round-robin layout before diffing or writing to disk.
export function trimOverview(data: HomeView): void {
  let remaining = 6;
  let waiting = 0;
  let bots = 0;
  let limits = 0;
  for (let i = 0; i < 6 && remaining > 0; i++) {
    if (i < data.waiting.length) { waiting++; remaining--; }
    if (remaining > 0 && i < data.bots.length) { bots++; remaining--; }
    if (remaining > 0 && i < data.limits.length) { limits++; remaining--; }
  }
  data.waiting = data.waiting.slice(0, waiting).map(visibleRow);
  data.bots = data.bots.slice(0, bots).map(visibleRow);
  data.limits = data.limits.slice(0, limits);
}

export function tightest(plan: CardLimit, now: number): CardWindow {
  let best: CardWindow = { percent: 0, reset: 0, reached: false };
  for (const item of plan.windows) {
    if (item.reset && item.reset <= now) continue;
    if (item.reached !== best.reached ? item.reached :
      item.percent > best.percent || (item.percent === best.percent && !best.reset)) best = item;
  }
  return best;
}

function rows(values: HomeRow[], states: string[]): HomeRow[] {
  if (!Array.isArray(values) || values.length > 6) throw new Error('Invalid widget rows');
  const result: HomeRow[] = [];
  for (const row of values) {
    if (!validCardId(row.id) || !title(row.title) || !states.includes(row.state)) {
      throw new Error('Invalid widget row');
    }
    if (row.activity !== undefined && !title(row.activity)) throw new Error('Invalid widget activity');
    result.push({ id: row.id, title: row.title, state: row.state, activity: row.activity });
  }
  return result;
}

function validKey(value: string): boolean {
  return typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function readChoice(raw: string): CardChoice | null {
  try {
    if (raw.length > 4096) return null;
    const choice = JSON.parse(raw) as CardChoice;
    if (!validKey(choice.ownerId) || (!cardHost(choice.id) && !validCardId(choice.id))) return null;
    return { id: choice.id, ownerId: choice.ownerId };
  } catch {
    return null;
  }
}

function readView(value: HomeView, data: HomeView, section: number): boolean {
  if (!Array.isArray(value.limits) || value.limits.length > 6 || !Array.isArray(value.projects) ||
    value.projects.length > 6) return false;
  for (const project of value.projects) {
    if (!validCardId(project.id) || !validKey(project.id.split('/')[1]) || project.id.split('/').length !== 2 ||
      !title(project.title) || !count(project.needs) || !count(project.working) || !count(project.unread) ||
      project.rows.length > 6) return false;
    data.projects.push({ id: project.id, title: project.title, needs: project.needs,
      working: project.working, unread: project.unread, rows: rows(project.rows, ['waiting', 'running', 'done']) });
  }
  data.waiting = rows(value.waiting, ['waiting']);
  data.bots = rows(value.bots, ['waiting', 'running', 'paused', 'idle', 'done', 'error']);
  if (value.projects.length + data.waiting.length + data.bots.length + value.limits.length > 6) return false;
  const keys: Set<string> = new Set();
  for (const row of value.limits) {
    if (!cardHost(row.host) || !title(row.title) || !Array.isArray(row.windows) ||
      row.windows.length === 0 || row.windows.length > 128) return false;
    // Older snapshots did not assign a key to each plan. Keep explicit keys subject to validation.
    const key = row.key === undefined ? cardKey(JSON.stringify([row.host, section, data.limits.length])) : row.key;
    if (!validKey(key) || keys.has(key)) return false;
    keys.add(key);
    const windows: CardWindow[] = [];
    for (const item of row.windows) {
      if (!validTime(item.reset) || typeof item.reached !== 'boolean' || !Number.isInteger(item.percent) ||
        item.percent < 0 || item.percent > 100) return false;
      windows.push({ percent: item.percent, reset: item.reset, reached: item.reached });
    }
    data.limits.push({ key, host: row.host, title: row.title, windows });
  }
  return true;
}

// Reconstruct only the fields used by the launcher, including on a cold start of the extension.
export function readHome(raw: string): HomeSnapshot | null {
  try {
    if (raw.length > 512000) return null;
    const value = JSON.parse(raw) as HomeSnapshot;
    if (!validTime(value.updatedAt)) return null;
    const data = homeSnapshot();
    if (typeof value.ready !== 'boolean') return null;
    data.ready = value.ready;
    if (value.hostsReady !== undefined && typeof value.hostsReady !== 'boolean') return null;
    data.hostsReady = value.hostsReady;
    if (value.displayMode !== undefined && value.displayMode !== 'used' && value.displayMode !== 'left') return null;
    data.displayMode = value.displayMode;
    data.updatedAt = value.updatedAt;
    if (!validKey(value.ownerId) || !Array.isArray(value.hosts) || value.hosts.length > 256) return null;
    data.ownerId = value.ownerId;
    for (const host of value.hosts) {
      if (!cardHost(host.id) || typeof host.offline !== 'boolean' || typeof host.loading !== 'boolean') return null;
      data.hosts.push({ id: host.id, offline: host.offline, loading: host.loading });
    }
    if (!readView(value, data, 0) || !Array.isArray(value.picks) || value.picks.length > 256) return null;
    const forms: Set<string> = new Set();
    for (const item of value.picks) {
      if (!cardHost(item.id) && !validCardId(item.id)) return null;
      const pick: CardPick = { id: item.id, projects: [], waiting: [], bots: [], limits: [] };
      if (item.formIds !== undefined) {
        if (!Array.isArray(item.formIds) || item.formIds.length > 256) return null;
        for (const formId of item.formIds) {
          if (typeof formId !== 'string' || !/^[0-9]{1,20}$/.test(formId) || forms.has(formId)) return null;
          forms.add(formId);
        }
        pick.formIds = item.formIds;
      }
      if (!readView(item, pick, data.picks.length + 1)) return null;
      data.picks.push(pick);
    }
    const spend = value.spend;
    if (spend !== undefined) {
      if (!validTime(spend.day) || !Array.isArray(spend.days) || spend.days.length !== 14 ||
        !spend.days.every((count: number): boolean => Number.isSafeInteger(count) && count >= 0)) return null;
      data.spend = { day: spend.day, days: spend.days };
    }
    return data;
  } catch {
    return null;
  }
}
