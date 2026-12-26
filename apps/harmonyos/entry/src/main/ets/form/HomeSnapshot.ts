import { validCardId, validTime } from './SessionSnapshot';

export interface CardSpend {
  day: number;
  days: number[];
}

export interface CardLimit {
  host: string;
  title: string;
  percent: number;
  reset: number;
}

export interface HomeRow {
  id: string;
  title: string;
  state: string;
  activity?: string;
  updatedAt: number;
}

export interface CardChoice {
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
  updatedAt: number;
  rows: HomeRow[];
}

export interface HomeSnapshot {
  ownerId: string;
  hosts: CardComputer[];
  projects: ProjectRow[];
  updatedAt: number;
  spend?: CardSpend;
  limits: CardLimit[];
  waiting: HomeRow[];
  bots: HomeRow[];
}

export function homeSnapshot(): HomeSnapshot {
  return { ownerId: '', hosts: [], projects: [], updatedAt: 0, limits: [], waiting: [], bots: [] };
}

export function cardHost(id: string): boolean {
  return typeof id === 'string' && /^[^/\s]{1,200}$/.test(id);
}

function title(value: string): boolean {
  return typeof value === 'string' && value.length <= 120;
}

function rows(values: HomeRow[], states: string[]): HomeRow[] {
  if (!Array.isArray(values) || values.length > 256) throw new Error('Invalid widget rows');
  const result: HomeRow[] = [];
  for (const row of values) {
    if (!validCardId(row.id) || !title(row.title) || !states.includes(row.state) || !validTime(row.updatedAt)) {
      throw new Error('Invalid widget row');
    }
    if (row.activity !== undefined && !title(row.activity)) throw new Error('Invalid widget activity');
    result.push({ id: row.id, title: row.title, state: row.state, updatedAt: row.updatedAt, activity: row.activity });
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

// Reconstruct only the fields used by the launcher, including on a cold start of the extension.
export function readHome(raw: string): HomeSnapshot | null {
  try {
    if (raw.length > 512000) return null;
    const value = JSON.parse(raw) as HomeSnapshot;
    if (!validTime(value.updatedAt) || !Array.isArray(value.limits) || value.limits.length > 128) return null;
    const data = homeSnapshot();
    data.updatedAt = value.updatedAt;
    if (!validKey(value.ownerId) || !Array.isArray(value.hosts) || value.hosts.length > 256 ||
      !Array.isArray(value.projects) || value.projects.length > 256) return null;
    data.ownerId = value.ownerId;
    for (const host of value.hosts) {
      if (!cardHost(host.id) || typeof host.offline !== 'boolean' || typeof host.loading !== 'boolean') return null;
      data.hosts.push({ id: host.id, offline: host.offline, loading: host.loading });
    }
    for (const project of value.projects) {
      if (!validCardId(project.id) || !validKey(project.id.split('/')[1]) || project.id.split('/').length !== 2 ||
        !title(project.title) || !count(project.needs) || !count(project.working) || !count(project.unread) ||
        !validTime(project.updatedAt) || project.rows.length > 6) return null;
      data.projects.push({ id: project.id, title: project.title, updatedAt: project.updatedAt, needs: project.needs,
        working: project.working, unread: project.unread, rows: rows(project.rows, ['waiting', 'running', 'done']) });
    }
    data.waiting = rows(value.waiting, ['waiting']);
    data.bots = rows(value.bots, ['waiting', 'running', 'paused', 'idle', 'done', 'error']);
    for (const row of value.limits) {
      if (!cardHost(row.host) || !title(row.title) || !validTime(row.reset) ||
        !Number.isInteger(row.percent) || row.percent < 0 || row.percent > 100) return null;
      data.limits.push({ host: row.host, title: row.title, percent: row.percent, reset: row.reset });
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
