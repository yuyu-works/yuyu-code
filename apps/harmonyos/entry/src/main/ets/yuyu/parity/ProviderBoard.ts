import type { AgentProvidersConfig, HostModelProvider } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { usageLastRead } from './YuyuUsageText';
import { emptyParts } from '../../state/UsageTypes';
import type { UsageHost, UsagePage } from '../../state/UsageTypes';
import { addUsageParts, usageCurrencies, usageDayTotals } from '../../components/UsageStats';
import { UsageFormat, usageText } from '../../components/UsageFormat';
import { balancePage, balanceScope, balanceSums, currencyRank, knownScope, money } from './UsageBalances';
import type { BalancePage, BalanceScope, Reading, UsageProvider } from './UsageBalances';

export interface ProviderRow {
  id: string;
  host: string;
  hostName: string;
  key: string;
  name: string;
  preset: string;
  online: boolean;
  agents: string[];
  read: Reading;
  toppedUp?: number;
  granted?: number;
  reader: string;
}

export function balanceAmount(value: number, code: string | undefined, language: string): string {
  const sign = code === 'CNY' ? '¥' : code === 'USD' ? '$' : code ? code + ' ' : '';
  return UsageFormat.money(value, sign, language);
}

// Do not attribute daily totals to individual providers. The log records no such association.
interface RecentCosts { total: string; daily: number[]; }

function recent(page: UsagePage | null, days: number, codes: string[], language: string): RecentCosts {
  const result: RecentCosts = { total: '', daily: [] };
  if (!page || page.provisional || !page.starts.length) return result;
  const from = page.calendar.add(1 - days, page.today);
  if (page.starts[0] > from || page.starts[page.starts.length - 1] <= page.today) return result;
  const period = usageDayTotals(page.summary.days, page.starts).filter(day => day.day >= from && day.day <= page.today);
  if (period.length !== days) return result;
  const total = emptyParts();
  for (const day of period) addUsageParts(total, day.parts);
  const average = codes.length > 0;
  const amounts = usageCurrencies(total).filter(c => c.cost !== null && (!average || codes.includes(c.currency)))
    .sort((a, b) => currencyRank(a.currency) - currencyRank(b.currency));
  result.total = amounts.map(c => balanceAmount((c.cost ?? 0) / (average ? days : 1), c.currency, language)).join(' + ');
  if (!average && amounts.length === 1) {
    result.daily = period.map(day => usageCurrencies(day.parts).find(c => c.currency === amounts[0].currency)?.cost ?? 0);
  }
  return result;
}

interface Copy {
  id: string;
  host: UsageHost;
  provider: HostModelProvider;
  agents: string[];
  service: string;
  origins: string[];
  currency: string;
  refreshFailed: boolean;
  scope?: BalanceScope;
}

function serviceOrigins(provider: HostModelProvider): string[] {
  const origins: string[] = [];
  const preset = provider.presetId?.trim();
  if (preset) origins.push(JSON.stringify(['preset', preset]));
  const urls = provider.endpoints;
  if (urls) {
    for (const url of [urls.anthropic, urls.openaiChat, urls.openaiResponses, urls.gemini]) {
      const match = /^https?:\/\/(\[[\da-f:.]+\]|[^\s:/?#@\\]+)(?::\d+)?(?:[/?#]|$)/i.exec(url?.trim() ?? '');
      const host = match?.[1].toLowerCase().replace(/\.$/, '');
      if (host) origins.push(JSON.stringify(['host', host]));
    }
  }
  return origins;
}

function failed(copy: Copy): boolean {
  return copy.refreshFailed || !!copy.provider.balance?.error;
}

// A failed refresh keeps the last amount and its time; without one nothing was ever read.
function everRead(copy: Copy): boolean {
  const b = copy.provider.balance;
  return !!b && (!failed(copy) || (b.total ?? b.remaining) != null || b.unlimited === true);
}

function newer(a: Copy, b: Copy): Copy {
  const read = everRead(a);
  if (read !== everRead(b)) return read ? a : b;
  const left = a.provider.balance;
  const right = b.provider.balance;
  const at = left?.fetchedAt ?? left?.updatedAt ?? 0;
  const bt = right?.fetchedAt ?? right?.updatedAt ?? 0;
  if (at !== bt) return at > bt ? a : b;
  // With nothing ever read, a failure says more than a copy still waiting.
  return failed(a) === failed(b) || failed(a) !== read ? a : b;
}

function reading(copy: Copy, id: string): UsageProvider {
  const b = copy.provider.balance;
  const balance = b ? { ...b, currency: copy.currency || b.currency } : b;
  return { id, reader: copy.provider.balanceReader, balance, failed: copy.refreshFailed, scope: copy.scope };
}

export class ProviderBoard {
  cards: ProviderRow[] = [];
  none: ProviderRow[] = [];
  page: BalancePage = balancePage([]);
  total: string = '';
  summary: string = '';
  heading: string = '';
  amounts: string[] = [];
  note: string = '';
  month: string = '';
  monthCosts: number[] = [];
  loaded: boolean = false;
  /** Every provider shown reads the quota of a key, so none of it is a balance. */
  keysOnly: boolean = false;

  constructor(hosts: UsageHost[] = [], providers: Record<string, HostModelProvider[]> = {},
    configs: Record<string, Record<string, AgentProvidersConfig>> = {}, stats: UsagePage | null = null,
    language: string = 'en', failedReads: string[] = [], hour24: boolean = true) {
    const rows = new Map<string, ProviderRow>();
    const sources: UsageProvider[] = [];
    const copies: Copy[] = [];
    const currencies = new Map<string, string>();
    const t = (en: string, zh: string): string => usageText(language, en, zh);
    this.loaded = hosts.length > 0 && hosts.every(h => providers[h.id] !== undefined);
    for (const host of hosts) {
      const config = configs[host.id] ?? {};
      const bindings = new Map<string, string[]>();
      for (const agent of Object.keys(config)) {
        for (const binding of config[agent].bindings) {
          const ids: string[] = bindings.get(binding.providerId) ?? [];
          if (!ids.includes(agent)) ids.push(agent);
          bindings.set(binding.providerId, ids);
        }
      }
      for (const item of providers[host.id] ?? []) {
        if (item.isLocal || item.category === 'local' || !item.enabled) continue;
        const id = JSON.stringify([host.id, item.id]);
        const origins = serviceOrigins(item);
        const suffix = item.last4?.trim();
        const service = suffix && origins.length ? JSON.stringify([origins[0], suffix]) : id;
        const currency = (item.balance?.currency || item.currency || '').trim().toUpperCase();
        if (currency) {
          const known = currencies.get(service);
          // A loading copy can inherit one known currency, never guess between two.
          currencies.set(service, known === undefined || known === currency ? currency : '');
        }
        const refreshFailed = failedReads.includes(JSON.stringify([host.id, item.id, item.balance?.fetchedAt]));
        copies.push({ id, host, provider: item, agents: bindings.get(item.id) ?? [], service, origins, currency, refreshFailed });
      }
    }

    // Older computers may omit the scope. Resolve it across synchronized copies before selecting a reading.
    const scopes = new Map<string, BalanceScope | 'mixed'>();
    for (const copy of copies) {
      if (!copy.currency) copy.currency = currencies.get(copy.service) ?? '';
      const scope = knownScope(copy.provider.balance);
      if (!scope) continue;
      const group = JSON.stringify([copy.service, copy.currency]);
      const previous = scopes.get(group);
      scopes.set(group, previous === undefined || previous === scope ? scope : 'mixed');
    }

    // Billing identity and card labels are independent. Only opaque source IDs reach the UI.
    const accounts = new Map<string, Copy>();
    const originsByAccount = new Map<string, Set<string>>();
    const groups = new Map<string, Copy[]>();
    const names = new Map<string, number>();
    for (const copy of copies) {
      const scope = scopes.get(JSON.stringify([copy.service, copy.currency]));
      const shared = scope === 'mixed' ? undefined : scope;
      copy.scope = balanceScope({ id: copy.id, reader: copy.provider.balanceReader, balance: copy.provider.balance,
        scope: knownScope(copy.provider.balance) ?? shared });
      const account = JSON.stringify([copy.service, copy.currency, copy.scope]);
      const origins = originsByAccount.get(account) ?? new Set<string>();
      for (const origin of copy.origins) origins.add(origin);
      originsByAccount.set(account, origins);
      const previous = accounts.get(account);
      accounts.set(account, previous ? newer(previous, copy) : copy);
      const name = copy.provider.name;
      const label = JSON.stringify([account, name]);
      const group = groups.get(label);
      if (group) group.push(copy);
      else {
        groups.set(label, [copy]);
        names.set(name, (names.get(name) ?? 0) + 1);
      }
    }
    for (const group of Array.from(groups.values())) {
      const id = group[0].id;
      const source = group.reduce(newer);
      const online = group.filter(c => c.host.online);
      const target = source.host.online || !online.length ? source : online.reduce(newer);
      const item = target.provider;
      const agents = new Set<string>();
      for (const copy of group) for (const agent of copy.agents) agents.add(agent);
      const value = reading(source, id);
      sources.push(value);
      rows.set(id, { id, host: target.host.id, hostName: names.get(item.name)! > 1 ? target.host.name : '',
        key: item.id, name: item.name, online: target.host.online, preset: item.presetId ?? '',
        read: money(value), reader: item.balanceReader ?? '', agents: Array.from(agents),
        toppedUp: value.balance?.toppedUp, granted: value.balance?.granted });
    }
    // Different keys can draw from one wallet. Neither a key nor its amount identifies that wallet.
    const wallets = new Map<string, Reading[]>();
    const totals: Reading[] = [];
    for (const account of Array.from(accounts.keys())) {
      const copy = accounts.get(account)!;
      const value = money(reading(copy, copy.id));
      totals.push(value);
      if (value.amount == null) continue;
      for (const origin of Array.from(originsByAccount.get(account)!)) {
        const group = JSON.stringify([origin, copy.currency]);
        const members: Reading[] = wallets.get(group) ?? [];
        members.push(value);
        wallets.set(group, members);
      }
    }
    let separate = false;
    for (const members of Array.from(wallets.values())) {
      if (members.length < 2) continue;
      separate = true;
      for (const member of members) member.separate = true;
    }
    this.page = balancePage(sources, totals);
    this.keysOnly = sources.length > 0 && sources.every(s => balanceScope(s) === 'key');
    this.cards = this.page.order.cards.map(id => rows.get(id)!);
    this.none = this.page.order.none.map(id => rows.get(id)!);
    const values = balanceSums(totals, false);
    this.total = values.map(row => balanceAmount(row.amount, row.currency, language)).join(' + ');
    const count = this.cards.length + this.none.length;
    this.summary = t(count === 1 ? '1 model provider' : count + ' model providers', count + ' 家模型服务商');
    const caution = t('Balances that may share a wallet are not added together', '可能共用钱包的余额已分开列出');
    if (separate) this.summary += ' · ' + caution;
    const failures = this.cards.filter(row => row.read.kind === 'failed');
    if (failures.length) {
      this.summary += ' · ' + t(failures.length + ' failed to refresh', failures.length + ' 家没刷到');
      const old = failures.filter(row => row.read.old != null);
      const dates = old.map(row => row.read.at ?? 0);
      if (dates.length) {
        const at = Math.min(...dates);
        this.summary += ' · ' + (at ? usageLastRead(at, Date.now(), language, hour24, false) :
          t('Previous reading', '上次的读数'));
      }
    }
    const needs = this.page.needs;
    if (needs) this.summary += ' · ' + t(needs === 1 ? '1 needs attention' : needs + ' need attention', needs + ' 家要处理');
    const title = this.page.title;
    const notes: string[] = [];
    if (separate) notes.push(caution);
    switch (title.kind) {
      case 'separate': this.heading = t('See individual balances', '分别查看余额'); break;
      case 'need':
        this.heading = t(title.count === 1 ? '1 needs attention' : title.count + ' need attention', title.count + ' 家要你处理');
        if (title.out) notes.push(t(title.out + ' used up', title.out + ' 家用完了'));
        if (title.key) notes.push(t(title.key === 1 ? '1 invalid key' : title.key + ' invalid keys', title.key + ' 家密钥失效'));
        break;
      case 'keys':
      case 'sum':
        if (title.sums) {
          this.amounts = title.sums.map(s => balanceAmount(s.amount, s.currency, language));
          this.heading = this.amounts.join(' + ');
          const n = totals.filter(r => !r.separate).filter(r => title.kind === 'keys' ? (r.left ?? 0) > 0 :
            (r.amount ?? 0) > 0).length;
          notes.push(title.kind === 'keys' ? t('Remaining quota', '密钥剩余额度') : t(n === 1 ? '1 account' : n + ' accounts', n + ' 个账户加起来'));
          const avg = recent(stats, 7, title.sums.map(c => c.currency), language).total;
          if (avg) notes.push(t('7-day daily average ' + avg, '最近 7 天平均每天花 ' + avg));
        }
        break;
      case 'unlimited': this.heading = t('Unlimited', '不限额'); break;
      case 'metered': {
        this.heading = t('Pay as you go', '按用量付费');
        notes.push(t('No plan limit', '用多少扣多少，没有套餐额度'));
        const costs = recent(stats, 30, [], language);
        this.month = costs.total;
        this.monthCosts = costs.daily;
        break;
      }
      case 'failed': this.heading = t('Could not read', '没读到'); break;
      case 'reading': this.heading = t('Reading…', '正在读'); break;
    }
    if (title.failed) notes.push(t(title.failed + ' failed to load', title.failed + ' 家没读到'));
    this.note = notes.join(title.kind === 'need' ? t(', ', '，') : ' · ');
  }
}
