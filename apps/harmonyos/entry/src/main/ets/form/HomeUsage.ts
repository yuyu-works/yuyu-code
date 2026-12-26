import { UsageCalendar } from '../state/UsageCalendar';
import { reportedPlans } from '../state/UsageLimitsFeed';
import { usageLimitsTightest } from '../state/UsageLimitsModel';
import { parseUsageSummary } from '../state/UsageProtocol';
import { partsTotal } from '../state/UsageTypes';
import type { CardLimit, CardSpend, HomeSnapshot } from './HomeSnapshot';

export type UsageCall = (id: string, method: string, params: Object | null) => Promise<Object | null>;
interface SummaryParams { dayStarts: number[]; from: number; to: number; scope: string; }
interface Reading { at: number; spend?: CardSpend; limits?: CardLimit[]; }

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
  for (const card of reportedPlans(host, reply).cards) {
    const best = usageLimitsTightest(card.limits.filter(item => !item.resetsAt || item.resetsAt > now), now);
    if (!best) continue;
    limits.push({ host, title: (card.plan || card.name).slice(0, 120),
      percent: Math.max(0, Math.min(100, best.percent)), reset: best.limit.resetsAt ?? 0 });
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
      if (query.scope !== 'computer' || query.dayStarts.length < 15 ||
        query.dayStarts[1] - query.dayStarts[0] < 72000000) return undefined;
    } else if (method !== 'agents.list') return undefined;
    const key = id + '/' + method;
    const last = this.readings.get(key);
    if (quiet && last && now - last.at < 900000 && now >= last.at) return undefined;
    const reading: Reading = { at: now, spend: last?.spend, limits: last?.limits };
    this.readings.set(key, reading);
    return (reply: Object | null): void => {
      if (this.readings.get(key) !== reading) return;
      try {
        if (method === 'usage.summary') reading.spend = daily(params as SummaryParams, reply);
        else reading.limits = plans(id, reply, now);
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
    if (accept) accept(await call(id, method, params));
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
      for (const item of this.readings.get(id + '/agents.list')?.limits ?? []) {
        data.limits.push({ host: id, title: details ? item.title : '', percent: item.percent, reset: item.reset });
      }
    }
    data.limits.sort((a: CardLimit, b: CardLimit): number => b.percent - a.percent);
    data.limits = data.limits.slice(0, 128);
  }
}
