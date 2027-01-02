import type { DeviceCache, UsageFile } from './DeviceCache';
import { usageDayTotals } from '../components/UsageStats';
import { UsageCalendar } from './UsageCalendar';
import { parseUsageStatus, parseUsageSummary, parseUsageTotal } from './UsageProtocol';
import type { DayRange, DayUsage, ScanProgress, UsageHost, UsageHostState, UsagePage, UsageRange, UsageScope, UsageState,
  UsageStatus, UsageSummary, UsageTotal } from './UsageTypes';

export interface UsageCacheHost extends UsageHostState {
  cacheMiss?: UsageScope | DayRange;
  cachedRange?: DayRange;
}

interface UsageReading { page: UsagePage; host: UsageCacheHost; }
interface SavedUsage { page: UsagePage; readAt: number; file?: UsageFile; }
interface TodayUsage { day: number; offset: number; total: UsageTotal; file?: UsageFile; }
interface UsageReader { query: UsageQuery; done: Promise<void>; received?: boolean; waiting?: ReturnType<typeof setTimeout>; }
const CHANGE_INTERVAL = 15000;

interface UsageQuery {
  choice: UsageRange;
  calendar: UsageCalendar;
  today: number;
  range: DayRange;
  starts: number[];
  clock: DayRange;
  scope: UsageScope;
}

function sameNumbers(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value: number, index: number): boolean => value === b[index]);
}

function cacheableUsage(query: UsageQuery): boolean {
  return query.scope === 'computer' && query.choice.kind === 'days' && [1, 7, 30].includes(query.choice.days ?? 1);
}

// A numeric daily aggregate only. Never persist rows indexed by agent, model or project.
function encodeUsage(page: UsagePage, readAt: number): string {
  const rows = [[2, readAt, page.summary.first ?? -1, page.range.from, page.range.to], page.starts];
  usageDayTotals(page.summary.days, page.starts).forEach((day, index): void => {
    if (!day.agents.size) return;
    const p = day.parts;
    rows.push([index, p.input, p.output, p.reasoning, p.cacheRead, p.cacheWrite, p.requests, p.turns,
      p.unpricedTokens, p.currencies ? -1 : (p.cost ?? -1), p.currencies ? 0 : p.cacheSaved]);
  });
  return JSON.stringify(rows);
}

function decodeUsage(text: string, query: UsageQuery, file: UsageFile): SavedUsage | undefined {
  const rows = JSON.parse(text) as number[][];
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > query.starts.length + 1 ||
    !rows.every(row => Array.isArray(row) && row.every(Number.isFinite))) return;
  const meta = rows[0];
  if (meta.length !== 5 || meta[0] !== 2 || query.calendar.day(meta[1]) !== query.today ||
    meta[3] !== query.range.from || meta[4] !== query.range.to || !sameNumbers(rows[1], query.starts)) return;
  const summary = mergeUsageSummaries([]);
  summary.first = meta[2] === -1 ? null : meta[2];
  let previous = -1;
  for (const row of rows.slice(2)) {
    if (row.length !== 11 || row[0] <= previous || row[0] + 1 >= query.starts.length ||
      !row.slice(0, 9).every(n => Number.isSafeInteger(n) && n >= 0) ||
      (row[9] < 0 && row[9] !== -1) || row[10] < 0) return;
    previous = row[0];
    summary.days.push({ day: row[0], agentId: '', parts: { input: row[1], output: row[2], reasoning: row[3],
      cacheRead: row[4], cacheWrite: row[5], requests: row[6], turns: row[7], unpricedTokens: row[8],
      cost: row[9] === -1 ? null : row[9], cacheSaved: row[10] } });
  }
  return { readAt: meta[1], file, page: { calendar: query.calendar, today: query.today,
    starts: query.starts, range: query.range, clock: query.clock, scope: query.scope, summary, hours: null,
    cached: true, provisional: true, dailyOnly: true } };
}

function samePage(page: UsagePage, query: UsageQuery): boolean {
  return page.scope === query.scope && page.today === query.today && page.range.from === query.range.from &&
    page.range.to === query.range.to && page.calendar.firstWeekday === query.calendar.firstWeekday &&
    page.calendar.timeZone === query.calendar.timeZone &&
    sameNumbers(page.starts, query.starts);
}

function dayIndices(starts: number[]): Map<number, number> {
  const indices = new Map<number, number>();
  for (let i = 0; i + 1 < starts.length; i++) indices.set(starts[i], i);
  return indices;
}

// A day is an index into this computer's own heatmap. Both boundaries must match,
// including on short or long local days.
function alignedDays(page: UsagePage, starts: number[], indices: Map<number, number>): DayUsage[] {
  const days: DayUsage[] = [];
  for (const row of page.summary.days) {
    const day = indices.get(page.starts[row.day]);
    if (day !== undefined && page.starts[row.day + 1] === starts[day + 1]) {
      days.push({ day, agentId: row.agentId, parts: row.parts });
    }
  }
  return days;
}

function alignedSummary(page: UsagePage, starts: number[]): UsageSummary {
  const summary = page.summary;
  if (sameNumbers(page.starts, starts)) return summary;
  const days = alignedDays(page, starts, dayIndices(starts));
  return { days, clock: summary.clock, models: summary.models, projects: summary.projects,
    sources: summary.sources, first: summary.first, agents: summary.agents, pricesAsOf: summary.pricesAsOf };
}

export function effectiveUsageRange(choice: UsageRange, page: UsagePage | null): UsageRange {
  if (!page?.cached) return choice;
  const today = page.calendar.day(Date.now());
  const requested = page.calendar.range(choice, today, page.summary.first);
  if (requested.from === page.range.from && requested.to === page.range.to) return choice;
  if (page.range.to === page.calendar.add(1, today) && page.range.from === page.calendar.add(-6, today)) {
    return { kind: 'days', days: 7 };
  }
  // Custom filter bounds include the last day, while the page ends at the next midnight.
  return { kind: 'custom', from: page.range.from, to: page.calendar.add(-1, page.range.to) };
}

/** Only show the selected days covered by the cached heatmap. Its last midnight is exclusive. */
export function offlineCachedPage(cached: UsagePage, range: UsageRange, today: number = cached.today): UsagePage | null {
  if (cached.starts.length < 2) return null;
  let requested: DayRange;
  try {
    requested = cached.calendar.range(range, today, cached.summary.first);
  } catch {
    return null;
  }
  const to = Math.min(requested.to, cached.starts[cached.starts.length - 1]);
  if (to <= Math.max(requested.from, cached.starts[0])) return null;
  // The daily fallback is useful only if we actually read the requested day.
  const week = range.kind === 'days' && (range.days ?? 1) === 1 && cached.hours === null;
  const from = Math.max(week ? cached.calendar.add(-6, today) : requested.from, cached.starts[0]);
  const targetRange: DayRange = { from, to };
  return {
    hostNames: cached.hostNames, hostIds: cached.hostIds,
    cached: true,
    // Model, project and clock rows have no day index to re-slice.
    dailyOnly: cached.dailyOnly || targetRange.from !== cached.range.from || targetRange.to !== cached.range.to,
    calendar: cached.calendar,
    today: cached.today,
    starts: cached.starts,
    range: targetRange,
    summary: cached.summary,
    hours: targetRange.from === cached.range.from && targetRange.to === cached.range.to ? cached.hours : null,
    clock: cached.clock,
    scope: cached.scope,
  };
}

function minimum(values: Array<number | null>): number | null {
  const found = values.filter((value: number | null): boolean => value !== null) as number[];
  return found.length === 0 ? null : Math.min(...found);
}

function offlineMatch(candidates: SavedUsage[], query: UsageQuery): SavedUsage | undefined {
  let match: SavedUsage | undefined;
  const summaries: UsageSummary[] = [];
  let remaining: Map<number, number> | undefined;
  let from = Infinity;
  let to = -Infinity;
  // Reads are saved in completion order, even when two finish in the same millisecond.
  for (let i = candidates.length - 1; i >= 0; i--) {
    const item = candidates[i];
    if (item.page.calendar.timeZone !== query.calendar.timeZone) continue;
    if (match === undefined && samePage(item.page, query)) return item;
    const page = offlineCachedPage(item.page, query.choice, query.today);
    if (page === null) continue;
    if (match === undefined && page.range.from <= query.range.from && page.range.to >= query.range.to) {
      return { page, readAt: item.readAt };
    }

    // Keep the heatmap outside the selection too. Claim days after copying all
    // their agent rows, including days with no rows (a known zero).
    if (remaining === undefined) remaining = dayIndices(query.starts);
    const days = alignedDays(page, query.starts, remaining);
    let contributes = false;
    for (let d = 0; d + 1 < page.starts.length; d++) {
      const start = page.starts[d];
      const end = page.starts[d + 1];
      const day = remaining.get(start);
      if (day === undefined || query.starts[day + 1] !== end) continue;
      remaining.delete(start);
      if (start < page.range.from || end > page.range.to) continue;
      contributes = true;
      from = Math.min(from, start);
      to = Math.max(to, end);
    }
    if (!contributes) continue;
    if (match === undefined) match = { page, readAt: item.readAt };
    const summary = page.summary;
    summaries.push({ days, clock: [], models: [], projects: [], sources: summary.sources,
      first: summary.first, agents: summary.agents, pricesAsOf: summary.pricesAsOf });
    if (remaining.size === 0) break;
  }
  if (match === undefined || summaries.length === 1) return match;
  const combined: UsagePage = { calendar: query.calendar, today: match.page.today, starts: query.starts,
    range: { from, to }, summary: mergeUsageSummaries(summaries), hours: null, clock: match.page.clock,
    scope: query.scope, cached: true, dailyOnly: true };
  return { page: combined, readAt: match.readAt };
}

export function mergeUsageSummaries(list: UsageSummary[]): UsageSummary {
  const summary: UsageSummary = { days: [], clock: [], models: [], projects: [], sources: {}, first: null, agents: [], pricesAsOf: '' };
  for (const item of list) {
    summary.days = summary.days.concat(item.days);
    summary.clock = summary.clock.concat(item.clock);
    summary.models = summary.models.concat(item.models);
    summary.projects = summary.projects.concat(item.projects);
    for (const key of Object.keys(item.sources)) {
      if (!Object.prototype.hasOwnProperty.call(summary.sources, key)) summary.sources[key] = item.sources[key];
    }
    summary.first = minimum([summary.first, item.first]);
    for (const agent of item.agents) if (!summary.agents.includes(agent)) summary.agents.push(agent);
    if (item.pricesAsOf > summary.pricesAsOf) summary.pricesAsOf = item.pricesAsOf;
  }
  return summary;
}

/** A pending answer or a filter with no matches cannot establish that there is no history. */
export function usageNeverCounted(page: UsagePage | null, agentId: string): boolean {
  return page?.summary.first === null && page.scope === 'computer' && agentId.length === 0;
}

export function showUsageReading(state: UsageState, agentId: string): boolean {
  const bytes = state.status?.scanning?.bytes ?? 0;
  return bytes >= 50_000_000 || (bytes > 0 && usageNeverCounted(state.page, agentId));
}

export function usageLogMarks(status: UsageStatus | null): string[] {
  const marks = new Set<string>();
  for (const log of status?.logs ?? []) {
    if (log.first !== null) marks.add(log.agentId.split('~')[0]);
    if (marks.size === 5) break;
  }
  return Array.from(marks);
}

export function usageLogStart(status: UsageStatus | null): number | null {
  return minimum((status?.logs ?? []).map(log => log.first));
}

export function mergeUsageStatuses(list: UsageStatus[]): UsageStatus | null {
  if (list.length === 0) return null;
  let scanning: ScanProgress | null = null;
  for (const item of list) {
    if (item.scanning !== null && (scanning === null || item.scanning.bytes > scanning.bytes)) {
      scanning = item.scanning;
    }
  }
  return { fromComputer: list.some((item: UsageStatus): boolean => item.fromComputer),
    unavailable: list.every((item: UsageStatus): boolean => item.unavailable),
    scanning,
    recordSince: minimum(list.map((item: UsageStatus): number | null => item.recordSince)),
    logs: list.flatMap((item: UsageStatus) => item.logs) };
}

/** One reader per host. A change during a read schedules one further read with current filters. */
export class UsageFeed {
  private hosts: UsageHost[] = [];
  private availableHosts: UsageHost[] = [];
  private range: UsageRange = { kind: 'days', days: 1 };
  private scope: UsageScope = 'computer';
  private active: boolean = false;
  private saved: Map<string, SavedUsage[]> = new Map();
  private epochs: Map<string, number> = new Map();
  private statuses: Map<string, UsageStatus> = new Map();
  private statusVersions: Map<string, number> = new Map();
  private totals: Map<string, TodayUsage> = new Map();
  private totalReaders: Map<string, Promise<void>> = new Map();
  private first: Map<string, number> = new Map();
  private readers: Map<string, UsageReader> = new Map();
  private foreground: boolean = true;
  private lastRead: Map<string, number> = new Map();
  private pending: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private dirty: Set<string> = new Set();
  private syncs: Map<string, Promise<void>> = new Map();
  private failures: Map<string, string> = new Map();
  private late: Set<string> = new Set();
  private syncError: string | null = null;
  private clock: ReturnType<typeof setInterval> | undefined;
  private calendarStamp: string = '';
  private readonly call: (hostId: string, method: string, params: Object | null) => Promise<unknown>;
  private readonly publish: (state: UsageState) => void;
  private readonly calendar: () => UsageCalendar;
  private readonly now: () => number;
  private readonly cache?: DeviceCache;
  private readonly filtered: boolean;

  constructor(call: (hostId: string, method: string, params: Object | null) => Promise<unknown>,
    publish: (state: UsageState) => void, calendar: () => UsageCalendar = (): UsageCalendar => new UsageCalendar(),
    now: () => number = Date.now, cache?: DeviceCache, filtered: boolean = false) {
    this.cache = cache;
    this.filtered = filtered;
    this.call = call;
    this.publish = publish;
    this.calendar = calendar;
    this.now = now;
  }

  open(hosts: UsageHost[], availableHosts: UsageHost[] = hosts): void {
    this.active = true;
    this.hosts = hosts.slice();
    this.availableHosts = availableHosts.slice();
    this.calendarStamp = this.stamp();
    clearInterval(this.clock);
    this.clock = setInterval((): void => this.tick(), 30000);
    for (const host of hosts) void this.restore(host.id);
    this.show();
    if (this.foreground) for (const host of hosts) if (host.online) this.start(host.id);
  }

  private async restore(id: string): Promise<void> {
    if (this.filtered) return;
    const file = this.cache?.usageFile(id);
    if (!file?.valid() || this.saved.has(id)) return;
    const text = await file.read();
    if (!text || !file.valid() || !this.active || this.saved.has(id) || !this.hosts.some(host => host.id === id)) return;
    const query = this.query();
    if (!cacheableUsage(query)) return;
    try {
      const item = decodeUsage(text, query, file);
      if (item) { this.saved.set(id, [item]); this.show(); }
    } catch { /* Ignore unreadable local data. */ }
  }

  private start(id: string): void {
    void this.read(id);
    void this.readStatus(id).then((): Promise<void> => this.sync(id));
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!this.active) return;
    if (foreground) {
      this.calendarStamp = this.stamp();
      for (const host of this.hosts) if (host.online) this.start(host.id);
    } else {
      // The filter list can also have totals in flight for unselected computers.
      for (const host of this.availableHosts) this.stop(host.id);
    }
    this.show();
  }

  private stop(id: string): void {
    this.cancelChange(id);
    clearTimeout(this.readers.get(id)?.waiting);
    this.readers.delete(id);
    if (this.totalReaders.delete(id)) this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
    this.lastRead.delete(id);
    this.late.delete(id);
  }

  close(): void {
    this.active = false;
    clearInterval(this.clock);
    this.clock = undefined;
    for (const host of this.availableHosts) this.stop(host.id);
  }

  updateHosts(hosts: UsageHost[], availableHosts: UsageHost[] = hosts): void {
    const previous = this.hosts;
    this.hosts = hosts.slice();
    this.availableHosts = availableHosts.slice();
    for (const host of previous) if (!this.online(host.id)) this.stop(host.id);
    this.show();
    if (!this.active || !this.foreground) return;
    for (const host of hosts) {
      if (!previous.some(old => old.id === host.id)) void this.restore(host.id);
      if (host.online && !previous.some((old: UsageHost): boolean => old.id === host.id && old.online)) {
        this.start(host.id);
      }
    }
  }

  setRange(range: UsageRange): void {
    this.calendar().range(range, this.calendar().day(this.now()), null);
    this.range = { ...range };
    this.load();
  }

  setScope(scope: UsageScope): void {
    if (scope === this.scope) return;
    this.scope = scope;
    this.load();
  }

  tick(): void {
    const stamp = this.stamp();
    if (stamp !== this.calendarStamp) {
      this.calendarStamp = stamp;
      this.load();
    }
  }

  private stamp(): string {
    const at = this.now();
    const calendar = this.calendar();
    return `${calendar.day(at)}/${new Date(at).getTimezoneOffset()}/${calendar.firstWeekday}/${calendar.timeZone}`;
  }

  private load(): void {
    this.failures.clear();
    this.show();
    if (!this.active) return;
    for (const host of this.hosts) {
      void this.restore(host.id);
      if (host.online) void this.read(host.id);
    }
  }

  private cancelChange(id: string): void {
    clearTimeout(this.pending.get(id));
    this.pending.delete(id);
    this.dirty.delete(id);
  }

  changed(hostId: string): void {
    if (!this.active || !this.foreground || !this.online(hostId) || this.pending.has(hostId)) return;
    const last = this.lastRead.get(hostId);
    const delay = last === undefined ? 0 : CHANGE_INTERVAL - Math.max(0, this.now() - last);
    if (delay <= 0) {
      void this.read(hostId, true);
    } else {
      this.pending.set(hostId, setTimeout((): void => {
        this.pending.delete(hostId);
        void this.read(hostId, true);
      }, delay));
    }
  }

  receive(hostId: string, message: Record<string, Object>): boolean {
    const value = message['type'] === 'event' ? message['event'] : message;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const event = value as Record<string, Object>;
    if (event['type'] === 'usage.changed') { this.changed(hostId); return true; }
    if (event['type'] === 'usage.status') {
      try { this.statusChanged(hostId, parseUsageStatus(event['status'])); }
      catch { this.failures.set(hostId, 'Invalid usage status'); this.show(); }
      return true;
    }
    return false;
  }

  statusChanged(hostId: string, status: UsageStatus): void {
    this.statusVersions.set(hostId, (this.statusVersions.get(hostId) ?? 0) + 1);
    this.statuses.set(hostId, status);
    this.show();
  }

  forget(hostId: string): void {
    this.stop(hostId);
    this.saved.delete(hostId);
    this.statuses.delete(hostId);
    this.statusVersions.set(hostId, (this.statusVersions.get(hostId) ?? 0) + 1);
    this.totals.delete(hostId);
    this.first.delete(hostId + '/computer');
    this.first.delete(hostId + '/kettu');
    this.failures.delete(hostId);
    this.hosts = this.hosts.filter((host: UsageHost): boolean => host.id !== hostId);
    this.availableHosts = this.availableHosts.filter((host: UsageHost): boolean => host.id !== hostId);
    this.show();
  }

  async refresh(): Promise<void> {
    this.syncError = null;
    await Promise.all(this.hosts.filter((host: UsageHost): boolean => host.online).map(async (host: UsageHost): Promise<void> => {
      await Promise.all([this.read(host.id), this.readStatus(host.id).then((): Promise<void> => this.sync(host.id))]);
    }));
  }

  readTodayForFilters(): void {
    const calendar = this.calendar();
    const today = calendar.day(this.now());
    for (const host of this.availableHosts) {
      const total = this.totals.get(host.id);
      if (host.online && (total === undefined || total.file?.valid() === false || total.day !== today || total.offset !== new Date(today).getTimezoneOffset())) {
        void this.readToday(host.id);
      }
    }
  }

  private online(id: string): boolean { return this.hosts.some((host: UsageHost): boolean => host.id === id && host.online); }

  private query(): UsageQuery {
    const calendar = this.calendar();
    const today = calendar.day(this.now());
    const first = minimum(this.hosts.map((host: UsageHost): number | null => this.first.get(host.id + '/' + this.scope) ?? null));
    const range = calendar.range(this.range, today, first);
    const heat = calendar.heatmapRange(today);
    return { choice: { ...this.range }, calendar, today, range, scope: this.scope, clock: calendar.clockRange(range),
      starts: calendar.dayStarts({ from: Math.min(range.from, heat.from), to: Math.max(range.to, heat.to) }) };
  }

  private read(hostId: string, follow: boolean = false): Promise<void> {
    if (!this.active || !this.foreground || !this.online(hostId)) return Promise.resolve();
    const existing = this.readers.get(hostId);
    if (existing && this.matches(existing.query)) {
      if (follow) this.dirty.add(hostId);
      return existing.done;
    }
    this.cancelChange(hostId);
    clearTimeout(existing?.waiting);
    this.late.delete(hostId);
    const query = this.query();
    this.lastRead.set(hostId, this.now());
    const done = this.readOnce(hostId, query);
    this.readers.set(hostId, { query, done });
    this.show();
    return done;
  }

  private async readOnce(hostId: string, query: UsageQuery): Promise<void> {
    // Let read() register this reader before publishing or completing it.
    await Promise.resolve();
    const reader = this.readers.get(hostId);
    if (reader?.query !== query) return;
    const current = (): boolean => this.readers.get(hostId) === reader;
    reader.waiting = setTimeout((): void => {
      if (current()) { this.late.add(hostId); this.show(); }
    }, 5000);
    try {
      await Promise.all([this.readPage(hostId, query, current), this.readToday(hostId)]);
      if (current()) this.failures.delete(hostId);
    } catch (error) {
      if (current() && this.matches(query)) {
        this.failures.set(hostId, error instanceof Error ? error.message : 'Usage request failed');
      }
    } finally {
      clearTimeout(reader.waiting);
      if (current()) {
        this.readers.delete(hostId);
        this.late.delete(hostId);
        if (this.dirty.delete(hostId)) void this.read(hostId);
        this.show();
      }
    }
  }

  private matches(query: UsageQuery): boolean {
    const current = this.query();
    return query.scope === current.scope && query.range.from === current.range.from && query.range.to === current.range.to &&
      sameNumbers(query.starts, current.starts);
  }

  private async readPage(hostId: string, query: UsageQuery, current: () => boolean): Promise<void> {
    const entry = this.cache?.usageFile(hostId);
    const file = entry?.valid() ? entry : undefined;
    const clock = { from: query.clock.from, to: query.clock.to, zones: query.calendar.clockZones(query.clock.from, query.clock.to) };
    const summary = parseUsageSummary(await this.call(hostId, 'usage.summary', {
      dayStarts: query.starts, from: query.range.from, to: query.range.to, scope: query.scope, clock,
    }));
    if (summary.days.length === 0) {
      // An unavailable database also returns no rows. Calendar changes can
      // reuse yesterday's status, so confirm this host before caching zeros.
      if (!current()) return;
      const version = this.statusVersions.get(hostId);
      await this.readStatus(hostId);
      if (this.statusVersions.get(hostId) === version || this.statuses.get(hostId)?.unavailable !== false) {
        throw new Error('Could not confirm empty usage');
      }
    }
    if (!current() || (file && !file.valid())) return;
    const firstKey = hostId + '/' + query.scope;
    if (summary.first === null) this.first.delete(firstKey);
    else this.first.set(firstKey, summary.first);
    const page: UsagePage = { calendar: query.calendar, today: query.today, starts: query.starts, range: query.range,
      summary, hours: null, clock: query.clock, scope: query.scope };
    const saved = (this.saved.get(hostId) ?? []).filter(item => !samePage(item.page, query));
    const readAt = this.now();
    if (!this.filtered && file && cacheableUsage(query)) void file.write(encodeUsage(page, readAt));
    saved.push({ page, readAt, file });
    const reader = this.readers.get(hostId);
    if (reader) reader.received = true;
    this.saved.set(hostId, saved.slice(-16));
    if (!this.matches(query) && this.active) {
      for (const host of this.hosts) if (host.online) {
        const wanted = this.query();
        const has = (this.saved.get(host.id) ?? []).some((item: SavedUsage): boolean => samePage(item.page, wanted));
        if (!has) void this.read(host.id);
      }
    }
    this.failures.delete(hostId);
    this.show();
    if (current() && query.calendar.isOneDay(query.range)) {
      const starts = query.calendar.hourStarts(query.range);
      try {
        const byHour = parseUsageSummary(await this.call(hostId, 'usage.summary', {
          dayStarts: starts, from: query.range.from, to: query.range.to, scope: query.scope,
        }));
        if (!current()) return;
        page.hours = { starts, summary: byHour };
      } catch { /* The daily figures remain available when an older host cannot sum hours. */ }
    }
  }

  private readToday(hostId: string): Promise<void> {
    const existing = this.totalReaders.get(hostId);
    if (existing !== undefined) return existing;
    const pending = this.readTodayOnce(hostId);
    this.totalReaders.set(hostId, pending);
    return pending;
  }

  private async readTodayOnce(hostId: string): Promise<void> {
    const epoch = this.epochs.get(hostId);
    const entry = this.cache?.usageFile(hostId);
    const file = entry?.valid() ? entry : undefined;
    await Promise.resolve();
    const calendar = this.calendar();
    const day = calendar.day(this.now());
    const offset = new Date(day).getTimezoneOffset();
    try {
      if (this.epochs.get(hostId) !== epoch) return;
      if (!this.active || !this.foreground || !this.availableHosts.some(host => host.id === hostId && host.online)) {
        this.totalReaders.delete(hostId);
        return;
      }
      const total = parseUsageTotal(await this.call(hostId, 'usage.total', { from: day, to: calendar.add(1, day) }));
      if (total.total === 0 && this.epochs.get(hostId) === epoch) {
        const status = parseUsageStatus(await this.call(hostId, 'usage.status', null));
        if (status.unavailable !== false) throw new Error('Could not confirm empty usage');
      }
      if (this.epochs.get(hostId) === epoch && this.availableHosts.some((host: UsageHost): boolean => host.id === hostId)) {
        this.totals.set(hostId, { day, offset, total, file });
      }
    } catch { /* Keep the last successful reading for today. */ }
    if (this.epochs.get(hostId) === epoch) this.totalReaders.delete(hostId);
    this.show();
  }

  private async readStatus(hostId: string): Promise<void> {
    if (!this.active || !this.foreground || !this.online(hostId)) return;
    const version = this.statusVersions.get(hostId);
    try {
      const status = parseUsageStatus(await this.call(hostId, 'usage.status', null));
      if (this.hosts.some((host: UsageHost): boolean => host.id === hostId) && this.statusVersions.get(hostId) === version) {
        this.statusChanged(hostId, status);
      }
    } catch { /* Keep the last status and its version. */ }
  }

  private sync(hostId: string): Promise<void> {
    const existing = this.syncs.get(hostId);
    if (existing !== undefined) return existing;
    if (!this.active || !this.foreground || !this.online(hostId) || this.statuses.get(hostId)?.fromComputer !== true) return Promise.resolve();
    const pending = this.syncOnce(hostId);
    this.syncs.set(hostId, pending);
    this.show();
    return pending;
  }

  private async syncOnce(hostId: string): Promise<void> {
    await Promise.resolve();
    try {
      if (this.active && this.foreground && this.online(hostId)) await this.call(hostId, 'usage.sync', null);
    }
    catch (error) { this.syncError = error instanceof Error ? error.message : 'Usage sync failed'; }
    await this.readStatus(hostId);
    this.syncs.delete(hostId);
    // A sync with new rows emits usage.changed. Its completion alone is not a change.
    this.show();
  }

  async reimportAgent(hostId: string, agentId: string): Promise<void> {
    if (!this.online(hostId)) throw new Error('offline');
    await this.call(hostId, 'usage.reimport', { agentId });
    await this.readStatus(hostId);
    if (this.active && this.online(hostId)) {
      void this.read(hostId, true);
      void this.readToday(hostId);
    }
    this.show();
  }

  async clearRecord(hostId: string): Promise<void> {
    if (!this.online(hostId)) throw new Error('offline');
    const file = this.cache?.usageFile(hostId);
    await this.call(hostId, 'usage.clearRecord', null);
    this.stop(hostId);
    this.saved.delete(hostId);
    this.totals.delete(hostId);
    const cleared = file?.clear();
    this.show();
    await cleared;
    await this.readStatus(hostId);
    if (this.active && this.online(hostId)) {
      void this.read(hostId, true);
      void this.readToday(hostId);
    }
    this.show();
  }

  private show(): void {
    if (!this.active) return;
    const query = this.query();
    const found: UsageReading[] = [];
    let fresh: UsagePage | undefined;
    const statuses: UsageStatus[] = [];
    const hosts: UsageHostState[] = [];
    const today: Record<string, UsageTotal> = {};
    const used: Record<string, string[]> = {};
    for (const host of this.hosts) {
      const saved = (this.saved.get(host.id) ?? []).filter(item => (!item.file || item.file.valid()) &&
        (!item.page.provisional || (cacheableUsage(query) && samePage(item.page, query))));
      const candidates = saved.filter((item: SavedUsage): boolean => item.page.scope === query.scope);
      const match = host.online ? candidates.find((item: SavedUsage): boolean => samePage(item.page, query)) :
        offlineMatch(candidates, query);
      const last = candidates[candidates.length - 1];
      const status = this.statuses.get(host.id) ?? null;
      if (status !== null) statuses.push(status);
      const state: UsageCacheHost = { id: host.id, name: host.name, online: host.online, readAt: match?.readAt ?? null,
        error: this.failures.get(host.id) ?? null, status };
      if (host.online && match) {
        const reader = this.readers.get(host.id);
        if (match.page.provisional || (reader && !reader.received)) state.cached = true;
        if (!fresh && !match.page.provisional) fresh = match.page;
      }
      if (!host.online && match === undefined && (saved.length > 0 || status?.fromComputer || this.scope === 'kettu')) {
        state.cacheMiss = candidates.length === 0 ? this.scope : query.range;
      }
      hosts.push(state);
      if (match !== undefined) found.push({ page: match.page, host: state });
      used[host.id] = last?.page.summary.agents ?? [];
    }
    for (const host of this.availableHosts) {
      const total = this.totals.get(host.id);
      if (total && total.file?.valid() !== false && total.day === query.today &&
        total.offset === new Date(query.today).getTimezoneOffset()) today[host.id] = total.total;
    }
    let page: UsagePage | null = null;
    if (found.length > 0) {
      const first = fresh ?? found.reduce((a, b) => a.page.today >= b.page.today ? a : b).page;
      let range = first.range;
      let starts = first.starts;
      // Another computer can cover selected days before the newest heatmap starts.
      // Combine only the ranges already clipped to each computer's coverage.
      if (fresh === undefined && found.length > 1 &&
        (query.choice.kind === 'all' || query.choice.kind === 'custom')) {
        range = {
          from: Math.min(...found.map(item => item.page.range.from)),
          to: Math.max(...found.map(item => item.page.range.to)),
        };
        if (range.from < starts[0] || range.to > starts[starts.length - 1]) {
          starts = query.calendar.dayStarts({
            from: Math.min(range.from, starts[0]), to: Math.max(range.to, starts[starts.length - 1]),
          });
        }
      }
      const included = found.filter((item: UsageReading): boolean => {
        // Keep full in-memory results through retries. Disk totals only stand in for a
        // pending computer, or for the whole page when no computer answered.
        if (fresh && item.page.provisional && (!item.host.online || item.host.error !== null)) {
          item.host.readAt = null;
          return false;
        }
        const from = Math.max(range.from, item.page.range.from);
        const to = Math.min(range.to, item.page.range.to);
        if (from >= to || !item.page.starts.includes(from) || !item.page.starts.includes(to) ||
          !starts.includes(from) || !starts.includes(to)) {
          item.host.readAt = null;
          item.host.cacheMiss = range;
          return false;
        }
        if (from !== range.from || to !== range.to) item.host.cachedRange = { from, to };
        return true;
      });
      const summaries = included.map(item => alignedSummary(item.page, starts));
      page = { calendar: first.calendar, today: first.today, starts, range, clock: first.clock,
        scope: first.scope, summary: mergeUsageSummaries(summaries), hours: null };
      page.hostIds = included.map(item => item.host.id);
      page.hostNames = included.map(item => item.host.name);
      page.hostRanges = included.map(item => item.host.cachedRange);
      page.cached = included.some(item => item.host.cached || !item.host.online || item.host.error !== null);
      if (included.some(item => item.page.provisional)) page.provisional = true;
      page.dailyOnly = included.some(item => item.page.dailyOnly === true ||
        item.page.range.from !== range.from || item.page.range.to !== range.to);
      if (!page.dailyOnly && first.hours !== null && included.every(item =>
        item.page.hours !== null && sameNumbers(item.page.hours.starts, first.hours!.starts))) {
        page.hours = { starts: first.hours.starts, summary: mergeUsageSummaries(included.map(item => item.page.hours!.summary)) };
      }
    }
    const live = hosts.filter((host: UsageHostState): boolean => host.online);
    this.publish({ range: { ...this.range }, scope: this.scope, page, status: mergeUsageStatuses(statuses),
      loading: live.some((host: UsageHostState): boolean => this.readers.has(host.id)),
      syncing: live.some((host: UsageHostState): boolean => this.syncs.has(host.id)),
      error: live.length > 0 && live.every((host: UsageHostState): boolean => host.error !== null) ? live[0].error : null,
      syncError: this.syncError, late: Array.from(this.late).filter((id: string): boolean => this.online(id)), hosts, today, used });
  }
}
