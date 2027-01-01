import { UsageCalendar } from '../state/UsageCalendar';
import { reportedPlans } from '../state/UsageLimitsFeed';
import { usageLimitsLeadWindows } from '../state/UsageLimitsModel';
import { parseUsageStatus, parseUsageSummary } from '../state/UsageProtocol';
import { partsTotal } from '../state/UsageTypes';
import { cardKey } from './HomeItems';
import { tightest } from './HomeSnapshot';
import type { CardLimit, CardSpend, CardWindow, HomeSnapshot } from './HomeSnapshot';

export type UsageCall = (id: string, method: string, params: Object | null) => Promise<Object | null>;
interface SummaryParams { dayStarts: number[]; from: number; to: number; scope: string; }
interface SummaryReply { days?: Object[]; }
interface Reading { at?: number; pending: boolean; spend?: CardSpend; limits?: CardLimit[]; }

function emptySummary(method: string, reply: Object | null): boolean {
  const days = (reply as SummaryReply | null)?.days;
  return method === 'usage.summary' && Array.isArray(days) && days.length === 0;
}

function daily(params: SummaryParams, reply: Object | null): CardSpend {
  const starts = params.dayStarts;
  const days: number[] = new Array<number>(14).fill(0);
  const first = starts.length - 15;
  for (const row of parseUsageSummary(reply).days) {
    const index = row.day - first;
    if (index >= 0 && index < 14) days[index] += partsTotal(row.parts);
  }
  return { day: starts[starts.length - 2], days };
}

function plans(host: string, reply: Object | null, now: number): CardLimit[] {
  const limits: CardLimit[] = [];
  const occurrences: Map<string, number> = new Map();
  for (const card of reportedPlans(host, reply).cards) {
    const windows: CardWindow[] = [];
    for (const item of usageLimitsLeadWindows(card.limits, now).slice(0, 128)) {
      windows.push({ percent: Math.max(0, Math.min(100, item.percent)), reset: item.limit.resetsAt ?? 0,
        reached: item.reached });
    }
    if (!windows.length) continue;
    // Account keys can contain an email address. Only provider cards have a provider-scoped ID.
    const source = card.provider ? card.id : card.agentId;
    const occurrence = occurrences.get(source) ?? 0;
    occurrences.set(source, occurrence + 1);
    const key = cardKey(JSON.stringify([host, source, occurrence]));
    limits.push({ key, host, title: (card.plan || card.name).slice(0, 120), windows });
  }
  return limits;
}

// One instance per owner. Keep the read ticket, not the page's cached state, across an await.
export class HomeUsage {
  private readings: Map<string, Reading> = new Map();

  forget(id: string): void {
    this.readings.delete(id + '/usage.summary');
    this.readings.delete(id + '/agents.list');
  }

  begin(id: string, method: string, params: Object | null, now: number, quiet: boolean):
    ((reply: Object | null) => void) | undefined {
    if (method === 'usage.summary') {
      const query = params as SummaryParams;
      if (!query || !Array.isArray(query.dayStarts) || query.scope !== 'computer' || query.dayStarts.length < 15 ||
        query.dayStarts[1] - query.dayStarts[0] < 72000000) return undefined;
      const starts = query.dayStarts;
      if (!(starts[starts.length - 2] <= now && now < starts[starts.length - 1])) return undefined;
    } else if (method !== 'agents.list') return undefined;
    const key = id + '/' + method;
    const last = this.readings.get(key);
    if (quiet && last && (last.pending || (last.at !== undefined && now - last.at < 900000 && now >= last.at))) return undefined;
    const reading: Reading = { pending: quiet, spend: last?.spend, limits: last?.limits };
    this.readings.set(key, reading);
    return (reply: Object | null): void => {
      if (this.readings.get(key) !== reading) return;
      reading.pending = false;
      // Page reads do not carry the availability check. Let the widget verify an empty day.
      if (!quiet && emptySummary(method, reply)) return;
      try {
        if (method === 'usage.summary') reading.spend = daily(params as SummaryParams, reply);
        else reading.limits = plans(id, reply, now);
        reading.at = now;
      } catch { /* A malformed or unsupported reply cannot replace a good reading. */ }
    };
  }

  async read(ids: string[], names: string[], call: UsageCall, now: number): Promise<void> {
    const calendar = new UsageCalendar();
    const range = calendar.range({ kind: 'days', days: 14 }, calendar.day(now), null);
    const params: SummaryParams = {
      dayStarts: calendar.dayStarts(range), from: range.from, to: range.to, scope: 'computer',
    };
    const pending: Promise<void>[] = [];
    for (const id of ids) {
      if (names.includes('Usage')) pending.push(this.request(id, 'usage.summary', params, call, now));
      if (names.includes('PlanLimits') || names.includes('Overview')) {
        pending.push(this.request(id, 'agents.list', null, call, now));
      }
    }
    await Promise.allSettled(pending);
  }

  private async request(id: string, method: string, params: Object | null, call: UsageCall, now: number): Promise<void> {
    const accept = this.begin(id, method, params, now, true);
    if (!accept) return;
    try {
      const reply = await call(id, method, params);
      if (emptySummary(method, reply) && parseUsageStatus(await call(id, 'usage.status', null)).unavailable !== false) {
        accept(null);
        return;
      }
      accept(reply);
    } catch {
      accept(null);
    }
  }

  fill(data: HomeSnapshot, ids: Set<string>, details: boolean): void {
    for (const id of ids) {
      const spend = this.readings.get(id + '/usage.summary')?.spend;
      if (spend) {
        if (!data.spend || spend.day > data.spend.day) data.spend = { day: spend.day, days: spend.days.slice() };
        else if (spend.day === data.spend.day) {
          for (let i = 0; i < 14; i++) data.spend.days[i] += spend.days[i];
        }
      }
      const limits = this.readings.get(id + '/agents.list')?.limits;
      if (limits !== undefined) data.ready = true;
      for (const item of limits ?? []) {
        data.limits.push({ key: item.key, host: id, title: details ? item.title : '', windows: item.windows });
      }
    }
    const now = Date.now();
    data.limits.sort((a: CardLimit, b: CardLimit): number => {
      const first = tightest(a, now);
      const second = tightest(b, now);
      return Number(second.reached) - Number(first.reached) || second.percent - first.percent;
    });
  }
}
