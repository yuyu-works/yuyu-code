import { isRunFailed } from './RoutineModels';

export interface RoutineListHost {
  id: string;
  online: boolean;
}

export type RoutineAsk = 'quick' | 'look';
export type RoutineLine = 'said' | 'doing' | 'starting' | 'queued' | 'waiting' | 'paused' | 'owed' | 'lastRan' | 'neverRan';
export type RoutineSide = 'time' | 'working' | 'resumes' | 'once' | 'switch' | 'done' | 'none';
export type RoutineAttention = 'answer' | 'open' | 'failed';

export interface RoutineListItem {
  id: string;
  host: string;
  name: string;
  state: string;
  active?: string;
  last?: string;
  next?: number;
  since?: number;
  resumes?: number;
  unseen: number;
  asks: RoutineAsk[];
}

export interface RoutineListRow {
  id: string;
  host: string;
  line?: RoutineLine;
  side?: RoutineSide;
  fresh?: number;
  card?: RoutineAttention;
}

export interface RoutineListSection {
  key: string;
  rows: RoutineListRow[];
}

export interface RoutineListPlan {
  on: number;
  next?: number;
  sections: RoutineListSection[];
}

function off(item: RoutineListItem): boolean {
  return item.state === 'off' || item.state === 'done';
}

function time(item: RoutineListItem): number | undefined {
  return item.state === 'paused' ? item.resumes : item.next;
}

function rank(item: RoutineListItem): number {
  return item.active ? 0 : item.state === 'owed' ? 1 : 2;
}

function attention(item: RoutineListItem): RoutineAttention | undefined {
  if (item.active === 'waiting') return item.asks.length === 1 && item.asks[0] === 'quick' ? 'answer' : 'open';
  if (!item.active && !off(item) && isRunFailed(item.last ?? '')) return 'failed';
  return undefined;
}

function lineFor(item: RoutineListItem): RoutineLine {
  switch (item.active) {
    case 'running': return 'doing';
    case 'starting': return 'starting';
    case 'queued': return 'queued';
    case 'waiting': return 'waiting';
  }
  if (item.state === 'paused') return 'paused';
  if (item.state === 'owed') return 'owed';
  if (!item.last) return 'neverRan';
  return item.state === 'off' ? 'lastRan' : 'said';
}

function sideFor(item: RoutineListItem): RoutineSide {
  if (item.active) return 'working';
  switch (item.state) {
    case 'off': return 'switch';
    case 'done': return 'done';
    case 'owed': return 'once';
    case 'paused': return item.resumes === undefined ? 'none' : 'resumes';
    default: return item.next === undefined ? 'none' : 'time';
  }
}

function rowFor(item: RoutineListItem, group: string): RoutineListRow {
  if (group === 'needs') return { host: item.host, id: item.id, card: attention(item) };
  const line = lineFor(item);
  return {
    host: item.host, id: item.id, line, side: group.startsWith('offline:') ? 'none' : sideFor(item),
    fresh: line === 'said' || line === 'lastRan' ? item.unseen : 0,
  };
}

export function routineDay(at: number, now: number): string {
  const day = new Date(now);
  const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  if (at < tomorrow.getTime()) return 'today';
  const after = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 2);
  return at < after.getTime() ? 'tomorrow' : 'later';
}

function sectionFor(item: RoutineListItem, online: boolean, now: number): string {
  if (!online) return 'offline:' + item.host;
  if (attention(item)) return 'needs';
  if (off(item)) return 'off';
  if (rank(item) < 2) return 'today';
  const at = time(item);
  if (at === undefined) return item.state === 'paused' ? 'today' : 'later';
  return routineDay(at, now);
}

function compare(a: RoutineListItem, b: RoutineListItem, key: string): number {
  const names = a.name.localeCompare(b.name) || a.host.localeCompare(b.host) || a.id.localeCompare(b.id);
  if (key === 'needs') {
    if (a.active !== b.active) return a.active === 'waiting' ? -1 : 1;
    return (b.since ?? 0) - (a.since ?? 0) || names;
  }
  if (key === 'off') return names;
  if (key.startsWith('offline:')) {
    if (off(a) !== off(b)) return off(a) ? 1 : -1;
  } else if (rank(a) !== rank(b)) return rank(a) - rank(b);
  return (time(a) ?? Number.MAX_VALUE) - (time(b) ?? Number.MAX_VALUE) || names;
}

// Times are instants in milliseconds. Calendar boundaries belong to the phone, not the scheduling host.
export function routineListPlan(hosts: RoutineListHost[], routines: RoutineListItem[], now: number): RoutineListPlan {
  const order = ['needs', 'today', 'tomorrow', 'later', 'off'];
  const online = new Set<string>();
  for (const host of hosts) {
    if (host.online) online.add(host.id);
    else order.push('offline:' + host.id);
  }
  const groups = new Map<string, RoutineListItem[]>();
  let on = 0;
  let next: number | undefined = undefined;
  for (const item of routines) {
    if (!off(item)) on++;
    const connected = online.has(item.host);
    if (connected && item.state === 'on' && item.next !== undefined && (next === undefined || item.next < next)) {
      next = item.next;
    }
    const key = sectionFor(item, connected, now);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(item);
  }
  const sections: RoutineListSection[] = [];
  for (const key of order) {
    const items = groups.get(key);
    if (!items) continue;
    items.sort((a: RoutineListItem, b: RoutineListItem): number => compare(a, b, key));
    sections.push({ key, rows: items.map((item: RoutineListItem): RoutineListRow => rowFor(item, key)) });
  }
  return { on, next, sections };
}
