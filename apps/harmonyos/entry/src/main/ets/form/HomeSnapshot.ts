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
  updatedAt: number;
}

export interface HomeSnapshot {
  updatedAt: number;
  spend?: CardSpend;
  limits: CardLimit[];
  waiting: HomeRow[];
  bots: HomeRow[];
}

export function homeSnapshot(): HomeSnapshot {
  return { updatedAt: 0, limits: [], waiting: [], bots: [] };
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
    result.push({ id: row.id, title: row.title, state: row.state, updatedAt: row.updatedAt });
  }
  return result;
}

// Reconstruct only the fields used by the launcher, including on a cold start of the extension.
export function readHome(raw: string): HomeSnapshot | null {
  try {
    if (raw.length > 512000) return null;
    const value = JSON.parse(raw) as HomeSnapshot;
    if (!validTime(value.updatedAt) || !Array.isArray(value.limits) || value.limits.length > 128) return null;
    const data = homeSnapshot();
    data.updatedAt = value.updatedAt;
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
