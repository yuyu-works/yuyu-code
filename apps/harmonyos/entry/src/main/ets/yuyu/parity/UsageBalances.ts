import type { ProviderBalance } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';

export type BalanceScope = 'account' | 'key';

export interface UsageProvider {
  id: string;
  local?: boolean;
  failed?: boolean;
  reader?: string | null;
  balance?: ProviderBalance | null;
  /** The scope its synced copies settled on; without it, what its own reading says. */
  scope?: BalanceScope;
}

export interface Reading {
  separate?: boolean;
  kind: string;
  currency?: string;
  amount?: number;
  old?: number | null;
  at?: number;
  left?: number;
  limit?: number;
  percent?: number;
  tone?: string;
}

export interface BalanceSum { currency: string; amount: number; }
export interface BalanceTitle {
  kind: string;
  count?: number;
  out?: number;
  key?: number;
  failed: number;
  sums?: BalanceSum[];
}
export interface BalanceOrder { cards: string[]; none: string[]; }
export interface BalancePage { title: BalanceTitle; needs: number; order: BalanceOrder; }

/** What a reading says of its own scope. Older computers report a cap without naming one. */
export function knownScope(b?: ProviderBalance | null): BalanceScope | undefined {
  return b?.scope ?? ((b?.limit ?? 0) > 0 || b?.unlimited === true ? 'key' : undefined);
}

export function balanceScope(p: UsageProvider): BalanceScope {
  return p.scope ?? knownScope(p.balance) ?? (p.reader === 'new-api' || p.reader === 'sub2api' ? 'key' : 'account');
}

export function money(provider: UsageProvider): Reading {
  if (provider.local) return { kind: 'local' };
  const reader = provider.reader;
  if (!reader) return { kind: 'unsupported' };
  const b = provider.balance;
  if (!b) return { kind: provider.failed ? 'failed' : 'unread' };
  const total = b.total ?? b.remaining;
  const amount = total != null && Number.isFinite(total) ? total : null;
  const currency = b.currency;
  if (b.error || provider.failed) {
    if (reader === 'auto' && b.error === 'No supported balance endpoint was detected.') return { kind: 'unsupported' };
    if (reader !== 'auto' && reader !== 'custom' && b.error?.includes('(HTTP 401)')) return { kind: 'key' };
    return { kind: 'failed', old: amount, currency, at: b.fetchedAt ?? b.updatedAt };
  }
  if (b.unlimited) return { kind: 'unlimited' };
  if (amount === null) return { kind: 'unknown' };
  const limit = b.limit;
  if (balanceScope(provider) === 'key') {
    if (limit == null || limit <= 0) {
      return { kind: 'keyQuota', left: amount, tone: amount <= 0 ? 'bad' : 'ok', currency };
    }
    const percent = Math.round(Math.min(Math.max(limit - amount, 0), limit) / limit * 100);
    return { kind: 'quota', left: amount, limit, percent, tone: amount <= 0 ? 'bad' : percent >= 80 ? 'warn' : 'ok', currency };
  }
  return { kind: amount <= 0 ? 'out' : 'amount', amount, currency };
}

function rank(r: Reading): number {
  if (r.kind === 'out' || r.tone === 'bad') return 0;
  if (r.kind === 'key') return 1;
  if (r.kind === 'failed') return 2;
  return r.kind === 'quota' && r.tone === 'warn' ? 3 : 4;
}

export function currencyRank(code: string): number { return code === 'CNY' ? 0 : code === 'USD' ? 1 : 2; }

export function balanceSums(readings: Reading[], keys: boolean): BalanceSum[] {
  const totals = new Map<string, number>();
  for (const r of readings) {
    if (r.separate) continue;
    const value = keys ? r.left : r.amount;
    if (value != null && value >= 0 && r.currency) totals.set(r.currency, (totals.get(r.currency) ?? 0) + value);
  }
  return Array.from(totals.keys()).sort((a, b) => currencyRank(a) - currencyRank(b))
    .map((currency: string): BalanceSum => ({ currency, amount: Math.round(totals.get(currency)! * 100) / 100 }));
}

/** The cards decide the kind and its counts; `totals` holds each account once, for the sums. */
export function balancePage(list: UsageProvider[], totals?: Reading[]): BalancePage {
  const readings: Reading[] = [];
  const shown = list.filter(p => !p.local);
  const wallet = shown.some(p => balanceScope(p) === 'account');
  const order: BalanceOrder = { cards: [], none: [] };
  const ranks = new Map<string, number>();
  for (const provider of shown) {
    const r = money(provider);
    readings.push(r);
    if (r.kind === 'unsupported' || r.kind === 'unknown') order.none.push(provider.id);
    else order.cards.push(provider.id);
    ranks.set(provider.id, rank(r));
  }
  order.cards.sort((a, b) => ranks.get(a)! - ranks.get(b)!);
  const out = readings.filter(r => rank(r) === 0).length;
  const key = readings.filter(r => r.kind === 'key').length;
  const failed = readings.filter(r => r.kind === 'failed').length;
  const needs = out + key;
  const amounts = balanceSums(totals ?? readings, false);
  const sums = amounts.length || wallet ? amounts : balanceSums(totals ?? readings, true);
  if (needs) return { title: { kind: 'need', count: needs, out, key, sums, failed }, needs, order };
  if (sums.length) return { title: { kind: amounts.length ? 'sum' : 'keys', sums, failed }, needs, order };
  if (totals?.some(r => r.separate)) return { title: { kind: 'separate', failed }, needs, order };
  const kinds = readings.filter((_r, i) => !wallet || balanceScope(shown[i]) === 'account').map(r => r.kind);
  const kind = kinds.includes('unlimited') ? 'unlimited' : failed ? 'failed' :
    kinds.includes('unread') ? 'reading' : readings.length ? 'metered' : 'none';
  return { title: { kind, failed }, needs, order };
}

export function secondTab(plans: number | null, providers: number, last: string): string {
  return plans === null ? last : plans > 0 || !providers ? 'quota' : 'balance';
}
