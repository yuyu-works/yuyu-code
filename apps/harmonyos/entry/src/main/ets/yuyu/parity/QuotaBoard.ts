import { usageLimitsDuration, usageLimitsMoney, usageLimitsText } from '../../state/UsageLimitsFormat';
import type { UsageLimitsCard } from '../../state/UsageLimitsModel';
import { subscriptionCopy, limitsErrorText } from '../../state/UsageSubscriptionText';
import type { QuotaSort, SortableQuotaCard } from './QuotaRules';
import { quotaMetrics, sortQuotaCards } from './QuotaRules';
import { accountFacts, agents, backAt, cell, count, dueRows, dueSlot, fit, kindOf,
  line, order, resetRows, resetSlot, rings, ringWindows, title } from './UsageAccounts';
import type { Account, AgentRow, Heading } from './UsageAccounts';
import { accountFamily } from './UsageNames';

export interface RingArc {
  name: string;
  percent: number;
  level: number;
  elapsed: number;
  reset: string;
}

export interface QuotaItem {
  id: string;
  name: string;
  hosts: string;
  card: UsageLimitsCard;
  facts: Account;
  metric: SortableQuotaCard;
  state: string;
  note: string;
  date: string;
  balance: string;
  blocked: boolean;
  arcs: RingArc[];
  extra: number;
  focus: string;
  stamp: string;
}

function delay(at: number, now: number, lang: string): string {
  const raw = usageLimitsDuration(at - now, lang).replace(/ (?:0m|0h|0 分钟|0 小时)$/, '');
  return lang.startsWith('zh') ? raw.replace(/ /g, '') : raw;
}

function time(at: number | null | undefined, now: number, lang: string, kind: string): string {
  const d = at && at > now ? delay(at, now, lang) : '';
  if (kind === 'covered') return usageLimitsText(lang, 'Using credits', '正在用积分');
  if (kind === 'back') return d ? usageLimitsText(lang, 'Back in ' + d, d + '后恢复') : usageLimitsText(lang, 'Used up', '用完了');
  if (kind === 'early') return usageLimitsText(lang, 'Runs out in ' + d, '预计 ' + d + '后用完');
  return d ? usageLimitsText(lang, 'Resets in ' + d, d + '后重置') : '';
}

export function quotaHeading(h: Heading | null, now: number, lang: string, left: boolean): string {
  if (!h) return '';
  const t = (en: string, zh: string): string => usageLimitsText(lang, en, zh);
  const d = h.at ? delay(h.at, now, lang) : '';
  const n = h.count ?? 0;
  const rows: string[] = [];
  switch (h.kind) {
    case 'need':
      if (n) return t(n === 1 ? '1 needs attention' : n + ' need attention', n + ' 个要你处理');
      if (h.stopped) rows.push(t(h.stopped + ' stopped', h.stopped + ' 个停了'));
      if (h.login) rows.push(t(h.login === 1 ? '1 needs sign-in' : h.login + ' need sign-in', h.login + ' 个要重新登录'));
      if (h.soon) rows.push(t(h.soon + ' expiring soon', h.soon + ' 个快到期'));
      break;
    case 'unread':
      if (h.failed) rows.push(t(h.failed + ' failed', h.failed + ' 个没读到'));
      if (h.reading) rows.push(t(h.reading + ' loading', h.reading + ' 个正在读'));
      break;
    case 'accounts': return t(n === 1 ? '1 account' : n + ' accounts', n + ' 个账号');
    case 'failed': return t('Could not read', '没读到');
    case 'reading': return t('Reading…', '正在读');
    case 'allUsed': return t('All used up', '都用完了');
    case 'usable': return t(n + ' ready', n + ' 个能用');
    case 'used': rows.push(t(n + ' used up', n + ' 个用完了'));
      if (d) rows.push(t('one back in ' + d, d + '后恢复一个'));
      break;
    case 'back': return t('One back in ' + d, d + '后恢复一个');
    case 'early': return t(n + ' running out, first in ' + d, n + ' 个会提前用完，最早' + d + '后');
    case 'fine': return t('All on track', '都够用');
    case 'tightest':
      rows.push(t('Tightest at ' + h.percent + (left ? '% left' : '% used'), (left ? '最紧的剩余 ' : '最紧的用了 ') + h.percent + '%'));
      if (d) rows.push(time(h.at, now, lang, 'reset'));
      break;
  }
  return rows.join(t(', ', '，'));
}

function makeItem(card: UsageLimitsCard, name: string, hosts: string, now: number, lang: string,
  left: boolean, stamp: string): QuotaItem {
  const t = (en: string, zh: string): string => usageLimitsText(lang, en, zh);
  const metric = quotaMetrics(card, card.key, name, now);
  const a = accountFacts(metric, accountFamily(card), now, lang);
  const blocked = a.attention === 'stopped' || a.attention === 'login';
  const windows = ringWindows(a);
  const shown = rings(a);
  const arcs: RingArc[] = [];
  if (!blocked) {
    for (let i = 0; i < shown.show.length; i++) {
      const w = windows[i];
      const analysis = w.source!.analysis;
      arcs.push({ name: shown.show[i].label, percent: left ? 100 - w.percent : w.percent,
        elapsed: analysis.showTimeGone ? analysis.passed ?? 0 : 0,
        level: analysis.ringLevel === 'bad' ? 2 : analysis.ringLevel === 'warn' ? 1 : 0,
        reset: time(w.resetsAt, now, lang, 'reset') });
    }
  }
  const summary = line(a);
  let note = time(summary.at, now, lang, summary.kind);
  if (a.attention === 'stopped') note = t('Plan stopped', '订阅停了');
  else if (a.attention === 'login') note = t('Sign-in expired', '登录过期了');
  else if (card.state === 'failed' || card.limitsError) {
    note = limitsErrorText(card, lang);
    if (card.readAt) note += ' · ' + delay(card.readAt, now, lang) + t(' ago', '前的数');
  } else if (card.state === 'reading') note = t('Reading…', '正在读');
  else if (card.state === 'notYet') note = t('Available after first use', '用过一次以后才有额度');
  const focus = arcs.find(arc => arc.name === summary.window) ?? arcs[0];
  const date = !blocked && card.subscription ? subscriptionCopy(card, now, lang).title : '';
  const balance = card.balances.length ? t('Balance ', '余额 ') +
    card.balances.map(b => usageLimitsMoney(b, lang)).join(' + ') : '';
  return { id: card.key, name, hosts, card, metric, facts: a, state: kindOf(a), note, date, balance, blocked, arcs,
    extra: shown.more, focus: focus ? focus.name + ' ' + focus.percent + '%' : '', stamp };
}

export interface MapCell { id: string; x: number; y: number; color: number | string; state: string; }
export interface MapBand { row: AgentRow; top: number; }
export interface Rollup { version?: number; average?: number | null; agentId?: string; kind: string; id: string; count: number; bars: number[]; stamp: string; }

export class QuotaBoard {
  items: Map<string, QuotaItem> = new Map();
  ordered: Account[] = [];
  big: string = '';
  small: string = '';
  counts: number[] = [];
  bands: MapBand[] = [];
  cells: MapCell[] = [];
  height: number = 0;
  size: number = 0;
  resets: number[] = [];
  dates: number[] = [];
  now: number = 0;
  changed: boolean = false;

  constructor(cards: UsageLimitsCard[] = [], now: number = 0, lang: string = 'en', left: boolean = false,
    aliases?: Map<string, string>, previous?: QuotaBoard) {
    this.now = now;
    this.changed = !previous || previous.items.size !== cards.length;
    const priorKeys = previous ? Array.from(previous.items.keys()) : [];
    const names = new Map<string, number>();
    const list: Account[] = [];
    for (const c of cards) names.set(c.name, (names.get(c.name) ?? 0) + 1);
    for (const c of cards) {
      const twin = (names.get(c.name) ?? 0) > 1;
      const hosts = Array.from(new Set(c.places.map(place => place.hostName)));
      if (c.signInLabel && !aliases) hosts.unshift(c.signInLabel);
      const label = aliases ? aliases.get(c.key) ?? accountFamily(c) : c.provider ? c.plan ?? c.name : c.name;
      const name = !aliases && twin ? label + ' · ' + hosts.join(' · ') : label;
      const old = previous?.items.get(c.key);
      const stamp = JSON.stringify([c, name, !!aliases, left, lang, Math.floor(now / 30000)]);
      const item = old?.stamp === stamp ? old : makeItem(c, name, twin && !aliases ? '' : hosts.join(' · '), now, lang, left, stamp);
      if (item !== old || priorKeys[list.length] !== c.key) this.changed = true;
      this.items.set(c.key, item);
      list.push(item.facts);
    }
    if (!this.changed && previous) {
      this.big = previous.big;
      this.small = previous.small;
      this.counts = previous.counts;
      this.ordered = previous.ordered;
      this.resets = previous.resets;
      this.dates = previous.dates;
      return;
    }
    const header = title(list, left);
    this.big = quotaHeading(header.big, now, lang, left);
    this.small = quotaHeading(header.small, now, lang, left);
    const totals = count(list);
    this.counts = [list.length, totals.need, totals.used, totals.early, totals.ok];
    if (list.length < 17) return;
    this.ordered = order(list);
    this.resets = resetRows(list, now).map(row => row.total);
    this.dates = dueRows(list);
    this.big = quotaHeading({ kind: 'usable', count: totals.ok + totals.early }, now, lang, left);
    this.small = [totals.used ? quotaHeading({ kind: 'used', count: totals.used }, now, lang, left) : '',
      totals.need ? quotaHeading({ kind: 'need', count: totals.need }, now, lang, left) : ''].filter(s => s).join(usageLimitsText(lang, ', ', '，'));
  }

  list(sort: QuotaSort, ids: Map<string, string>, saved: string): Account[] {
    if (sort === 'risk') return this.ordered;
    const original = new Map<string, string>();
    if (sort === 'custom') ids.forEach((digest, key) => original.set(digest, key));
    const keys = saved.split('\n').map(digest => original.get(digest) ?? '');
    return sortQuotaCards(this.ordered.map(a => this.items.get(a.id)!.metric), sort, this.now, keys)
      .map(row => this.items.get(row.key)!.facts);
  }

  layout(width: number): void {
    const groups = agents(this.ordered);
    const size = fit(groups.map(g => g.count), { width, height: 212, from: 18 }) ?? { size: 5, gap: 2, columns: Math.max(1, Math.floor(width / 7)) };
    this.cells = [];
    this.bands = [];
    this.height = 0;
    this.size = size.size;
    const pitch = size.size + size.gap;
    for (const row of groups) {
      this.bands.push({ row, top: this.height });
      this.height += 32;
      for (let i = 0; i < row.count; i++) {
        const id = row.ids[i];
        const item = this.items.get(id)!;
        this.cells.push({ id, x: i % size.columns * pitch, y: this.height + Math.floor(i / size.columns) * pitch,
          color: cell(item.facts), state: item.state });
      }
      this.height += Math.ceil(row.count / size.columns) * pitch + 5;
    }
  }

  rows(filter: string, query: string, family: string, slot: number, sorted?: Account[]): Rollup[] {
    const list = sorted ?? this.ordered;
    const result: Rollup[] = [];
    const append = (a: Account): void => {
      result.push({ kind: 'account', id: a.id, stamp: this.items.get(a.id)!.stamp, count: 1, bars: [] });
    };
    const text = query.trim().toLowerCase();
    if (filter || text || family || slot >= 0) {
      for (const a of list) {
        const item = this.items.get(a.id)!;
        if (filter && filter !== 'date' && item.state !== filter) continue;
        if (family && a.agent !== family) continue;
        if (slot >= 0 && (filter === 'date' ? dueSlot(a) : resetSlot(backAt(a), this.now)) !== slot) continue;
        if (text && !(item.name + ' ' + item.hosts + ' ' + a.agent).toLowerCase().includes(text)) continue;
        append(a);
      }
      return result;
    }
    for (const kind of ['need', 'used', 'early', 'ok', 'blank']) {
      const group = list.filter(a => this.items.get(a.id)!.state === kind);
      if (!group.length) continue;
      result.push({ kind: 'heading', id: kind, count: group.length, bars: [], stamp: '' });
      if (kind === 'ok') {
        for (const row of agents(group, group.length)) {
          result.push({ kind: 'family', average: row.average, agentId: this.items.get(row.ids[0])?.card.agentId, id: row.agent!, count: row.count, bars: [], stamp: '' });
        }
        continue;
      }
      if (kind === 'used') result.push({ kind: 'bars', id: kind, count: group.length, bars: this.resets, stamp: '' });
      for (const a of group.slice(0, 3)) append(a);
      if (group.length > 3) result.push({ kind: 'more', id: kind, count: group.length, bars: [], stamp: '' });
    }
    if (this.dates[5] < this.ordered.length) result.push({ kind: 'bars', id: 'date', count: 0, bars: this.dates, stamp: '' });
    return result;
  }
}
