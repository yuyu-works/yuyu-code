import type { AgentProvidersConfig, HostModelProvider } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { emptyParts } from '../../state/UsageTypes';
import type { UsageHost, UsagePage } from '../../state/UsageTypes';
import { addUsageParts, usageDayTotals } from '../../components/UsageStats';
import { UsageFormat, usageText } from '../../components/UsageFormat';
import { balancePage, money } from './UsageBalances';
import type { BalancePage, Reading, UsageProvider } from './UsageBalances';
import { usageAmounts } from './UsageCharts';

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
function recent(page: UsagePage | null, days: number, codes: string[], average: boolean, language: string): string {
  if (!page || page.provisional || !page.starts.length) return '';
  const from = page.calendar.add(1 - days, page.today);
  if (page.starts[0] > from || page.starts[page.starts.length - 1] <= page.today) return '';
  const total = emptyParts();
  for (const day of usageDayTotals(page.summary.days, page.starts)) {
    if (day.day >= from && day.day <= page.today) addUsageParts(total, day.parts);
  }
  const amounts = usageAmounts(total).filter(c => !average || codes.includes(c.currency));
  return amounts.map(c => balanceAmount((c.cost ?? 0) / (average ? days : 1), c.currency, language)).join(' + ');
}

export class ProviderBoard {
  cards: ProviderRow[] = [];
  none: ProviderRow[] = [];
  page: BalancePage = balancePage([]);
  heading: string = '';
  note: string = '';
  month: string = '';
  loaded: boolean = false;

  constructor(hosts: UsageHost[] = [], providers: Record<string, HostModelProvider[]> = {},
    configs: Record<string, Record<string, AgentProvidersConfig>> = {}, stats: UsagePage | null = null,
    language: string = 'en') {
    const rows = new Map<string, ProviderRow>();
    const sources: UsageProvider[] = [];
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
        const source: UsageProvider = { id, reader: item.balanceReader, balance: item.balance };
        rows.set(id, { id, host: host.id, hostName: hosts.length > 1 ? host.name : '', key: item.id, name: item.name,
          online: host.online, preset: item.presetId ?? '', read: money(source), reader: item.balanceReader ?? '',
          agents: bindings.get(item.id) ?? [], toppedUp: item.balance?.toppedUp, granted: item.balance?.granted });
        sources.push(source);
      }
    }
    this.page = balancePage(sources);
    this.cards = this.page.order.cards.map(id => rows.get(id)!);
    this.none = this.page.order.none.map(id => rows.get(id)!);
    const title = this.page.title;
    const notes: string[] = [];
    switch (title.kind) {
      case 'need':
        this.heading = t(title.count + ' need attention', title.count + ' 家要你处理');
        if (title.out) notes.push(t(title.out + ' used up', title.out + ' 家用完了'));
        if (title.key) notes.push(t(title.key + ' invalid keys', title.key + ' 家密钥失效'));
        break;
      case 'keys':
      case 'sum':
        if (title.sums) {
          this.heading = title.sums.map(s => balanceAmount(s.amount, s.currency, language)).join(' + ');
          const n = this.cards.filter(row => title.kind === 'keys' ? (row.read.left ?? 0) > 0 :
            (row.read.amount ?? row.read.old ?? 0) > 0).length;
          notes.push(title.kind === 'keys' ? t('Remaining quota', '密钥剩余额度') : t(n + ' accounts', n + ' 个账户加起来'));
          const avg = recent(stats, 7, title.sums.map(c => c.currency), true, language);
          if (avg) notes.push(t('7-day daily average ' + avg, '最近 7 天平均每天花 ' + avg));
        }
        break;
      case 'unlimited': this.heading = t('Unlimited', '不限额'); break;
      case 'metered': this.heading = t('Pay as you go', '按用量付费'); break;
      case 'failed': this.heading = t('Could not read', '没读到'); break;
      case 'reading': this.heading = t('Reading…', '正在读'); break;
    }
    if (title.failed) notes.push(t(title.failed + ' failed to load', title.failed + ' 家没读到'));
    this.note = notes.join(' · ');
    if (title.kind === 'metered') this.month = recent(stats, 30, [], false, language);
  }
}
