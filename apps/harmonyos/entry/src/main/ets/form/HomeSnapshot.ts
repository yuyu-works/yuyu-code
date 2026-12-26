import { validCardId, validTime } from './SessionSnapshot';

export interface CardSpend {
  day: number;
  days: number[];
}

export interface CardLimit {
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
}

export interface RankedRow extends HomeRow {
  updatedAt: number;
}

export interface HomeSnapshot {
  ready: boolean;
  updatedAt: number;
  spend?: CardSpend;
  limits: CardLimit[];
  waiting: HomeRow[];
  bots: HomeRow[];
}

export function homeSnapshot(): HomeSnapshot {
  return { ready: false, updatedAt: 0, limits: [], waiting: [], bots: [] };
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
export function trimOverview(data: HomeSnapshot): void {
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
    result.push({ id: row.id, title: row.title, state: row.state });
  }
  return result;
}

// Reconstruct only the fields used by the launcher, including on a cold start of the extension.
export function readHome(raw: string): HomeSnapshot | null {
  try {
    if (raw.length > 512000) return null;
    const value = JSON.parse(raw) as HomeSnapshot;
    if (!validTime(value.updatedAt) || !Array.isArray(value.limits) || value.limits.length > 6) return null;
    const data = homeSnapshot();
    if (typeof value.ready !== 'boolean') return null;
    data.ready = value.ready;
    data.updatedAt = value.updatedAt;
    data.waiting = rows(value.waiting, ['waiting']);
    data.bots = rows(value.bots, ['waiting', 'running', 'paused', 'idle', 'done', 'error']);
    if (data.waiting.length + data.bots.length + value.limits.length > 6) return null;
    for (const row of value.limits) {
      if (!cardHost(row.host) || !title(row.title) || !Array.isArray(row.windows) ||
        row.windows.length === 0 || row.windows.length > 128) return null;
      const windows: CardWindow[] = [];
      for (const item of row.windows) {
        if (!validTime(item.reset) || typeof item.reached !== 'boolean' || !Number.isInteger(item.percent) ||
          item.percent < 0 || item.percent > 100) return null;
        windows.push({ percent: item.percent, reset: item.reset, reached: item.reached });
      }
      data.limits.push({ host: row.host, title: row.title, windows });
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
