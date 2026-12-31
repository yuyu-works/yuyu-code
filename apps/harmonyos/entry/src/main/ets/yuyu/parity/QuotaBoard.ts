import { usageLimitsDuration, usageLimitsMoney, usageLimitsText } from '../../state/UsageLimitsFormat';
import type { UsageLimitsCard } from '../../state/UsageLimitsModel';
import { subscriptionCopy } from '../../state/UsageSubscriptionText';
import type { QuotaSort, SortableQuotaCard } from './QuotaRules';
import { quotaMetrics, sortQuotaCards } from './QuotaRules';
import { accountFacts, agents, backAt, cell, count, dueRows, dueSlot, fit, kindOf,
  line, order, resetRows, resetSlot, rings, ringWindows, statusWindow } from './UsageAccounts';
import type { Account, AgentRow, WindowFact } from './UsageAccounts';
import { accountFamily } from './UsageNames';

export interface RingArc {
  name: string;
  percent: number;
  level: number;
  elapsed: number;
  reset: string;
  at?: number | null;
  usedUp?: boolean;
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
  primary?: RingArc;
  age: string;
  remaining: string;
  tier: string;
  subtitle: string;
  stamp: string;
}

function delay(at: number, now: number, lang: string): string {
  const raw = usageLimitsDuration(Math.abs(at - now), lang).replace(/ (?:0m|0h|0 分钟|0 小时)$/, '');
  return lang.startsWith('zh') ? raw.replace(/ /g, '') : raw;
}

function time(at: number | null | undefined, now: number, lang: string, kind: string): string {
  const d = at && at > now ? delay(at, now, lang) : '';
  if (kind === 'covered') return usageLimitsText(lang, 'Using credits', '正在用积分');
  if (kind === 'back') return d ? usageLimitsText(lang, 'Back in ' + d, d + '后恢复') : usageLimitsText(lang, 'Used up', '用完了');
  if (kind === 'early') return usageLimitsText(lang, 'Runs out in ' + d, '预计' + d + '后用完');
  return d ? usageLimitsText(lang, 'Resets in ' + d, d + '后重置') : '';
}

export function quotaArc(w: WindowFact, name: string, left: boolean, now: number, lang: string): RingArc {
  const analysis = w.source!.analysis;
  return { name: name.replace(/(\d)(天|小时|分钟|年)/, '$1 $2'), percent: left ? 100 - w.percent : w.percent,
    elapsed: analysis.showTimeGone ? analysis.passed ?? 0 : 0,
    level: analysis.ringLevel === 'bad' ? 2 : analysis.ringLevel === 'warn' ? 1 : 0,
    reset: time(w.resetsAt, now, lang, 'reset'), at: w.resetsAt, usedUp: w.reached && !w.covered };
}

function makeItem(card: UsageLimitsCard, name: string, hosts: string, now: number, lang: string,
  left: boolean, stamp: string, hidden: boolean): QuotaItem {
  const t = (en: string, zh: string): string => usageLimitsText(lang, en, zh);
  const metric = quotaMetrics(card, card.key, name, now);
  const a = accountFacts(metric, accountFamily(card), now, lang);
  const blocked = a.attention === 'stopped' || a.attention === 'login';
  const windows = ringWindows(a);
  const shown = rings(a);
  const arcs: RingArc[] = [];
  const hasReading = !blocked && card.state !== 'notYet' && card.state !== 'reading';
  const target = hasReading ? statusWindow(a) : null;
  const summary = line(a, target);
  const primary = target ? quotaArc(target, target.name, left, now, lang) : undefined;
  if (hasReading) {
    for (let i = 0; i < shown.show.length; i++) {
      arcs.push(quotaArc(windows[i], shown.show[i].label, left, now, lang));
    }
  }
  let note = time(summary.at, now, lang, summary.kind);
  if (a.attention === 'stopped') note = t('Plan stopped', '订阅停了');
  else if (a.attention === 'login') note = t('Sign-in expired', '登录过期了');
  else if (card.state === 'failed' || card.limitsError) {
    note = t('Couldn’t read', '没读到');
  } else if (card.state === 'reading') note = t('Reading…', '正在读');
  else if (card.state === 'notYet') note = t('Available after first use', '用过一次以后才有额度');
  const age = card.readAt ? delay(card.readAt, now, lang) + t(' ago', '前的数') : '';
  const focus = primary ? primary.name + ' ' + (primary.usedUp ? t('Used up', '已用完') : primary.percent + '%') : '';
  const copy = subscriptionCopy(card, now, lang);
  const date = !blocked && card.subscription ? copy.title : '';
  const days = a.days;
  const remaining = days != null && days >= 0 && !blocked ?
    t(days === 1 ? '1 day left' : days + ' days left', '还有 ' + days + ' 天') : '';
  const tier = card.tier ?? (hidden ? '' : card.signInLabel ?? (card.provider ? '' : card.plan ?? ''));
  const subtitle = [tier, date].filter(text => !!text).join(' · ');
  const balance = card.balances.map(b => usageLimitsMoney(b, lang)).join(' + ');
  return { id: card.key, name, hosts, card, metric, facts: a, state: kindOf(a), note, date, balance, blocked, arcs,
    extra: shown.more, primary, focus, age, remaining, tier, subtitle, stamp };
}

export interface MapCell { id: string; x: number; y: number; color: number | string; state: string; }
export interface MapBand { row: AgentRow; top: number; }
export interface Rollup { slot?: number; first?: boolean; last?: boolean; version?: number; average?: number | null; agentId?: string; kind: string; id: string; count: number; bars: number[]; stamp: string; }

export class QuotaBoard {
  items: Map<string, QuotaItem> = new Map();
  ordered: Account[] = [];
  counts: number[] = [];
  reasons: string[] = [];
  bands: MapBand[] = [];
  cells: MapCell[] = [];
  height: number = 0;
  bandHeight: number = 32;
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
    let stopped = 0;
    let login = 0;
    let soon = 0;
    for (const c of cards) names.set(c.name, (names.get(c.name) ?? 0) + 1);
    for (const c of cards) {
      const twin = (names.get(c.name) ?? 0) > 1;
      const hosts = Array.from(new Set(c.places.map(place => place.hostName)));
      if (c.signInLabel && !aliases) hosts.unshift(c.signInLabel);
      const label = aliases ? aliases.get(c.key) ?? accountFamily(c) : c.provider ? c.plan ?? c.name : c.name;
      const name = !aliases && twin ? label + ' · ' + hosts.join(' · ') : label;
      const old = previous?.items.get(c.key);
      const stamp = JSON.stringify([c, name, !!aliases, left, lang, Math.floor(now / 30000)]);
      const item = old?.stamp === stamp ? old : makeItem(c, name, twin && !aliases ? '' : hosts.join(' · '), now, lang, left, stamp, !!aliases);
      if (item !== old || priorKeys[list.length] !== c.key) this.changed = true;
      this.items.set(c.key, item);
      list.push(item.facts);
      switch (item.facts.attention) {
        case 'stopped': stopped++; break;
        case 'login': login++; break;
        case 'soon': soon++; break;
      }
    }
    if (!this.changed && previous) {
      this.counts = previous.counts;
      this.reasons = previous.reasons;
      this.ordered = previous.ordered;
      this.resets = previous.resets;
      this.dates = previous.dates;
      return;
    }
    const zh = lang.startsWith('zh');
    if (stopped) this.reasons.push(zh ? '已停 ' + stopped : stopped + ' stopped');
    if (login) this.reasons.push(zh ? '要登录 ' + login : login + (login === 1 ? ' needs sign-in' : ' need sign-in'));
    if (soon) this.reasons.push(zh ? '快到期 ' + soon : soon + ' expiring soon');
    const totals = count(list);
    this.counts = [list.length, totals.need, totals.used, totals.early, totals.ok];
    this.ordered = list.length < 17 ? list : order(list);
    if (list.length < 17) return;
    this.resets = resetRows(list, now).map(row => row.total);
    this.dates = dueRows(list);
  }

  list(sort: QuotaSort, ids: Map<string, string>, saved: string): Account[] {
    if (sort === 'risk' && this.ordered.length >= 17) return this.ordered;
    const original = new Map<string, string>();
    if (sort === 'custom') ids.forEach((digest, key) => original.set(digest, key));
    const keys = saved.split('\n').map(digest => original.get(digest) ?? '');
    return sortQuotaCards(this.ordered.map(a => this.items.get(a.id)!.metric), sort, this.now, keys)
      .map(row => this.items.get(row.key)!.facts);
  }

  layout(width: number, bandHeight: number = 32): void {
    this.bandHeight = bandHeight;
    const groups = agents(this.ordered);
    const size = fit(groups.map(g => g.count), { width, height: 212, from: 18 }) ?? { size: 5, gap: 2, columns: Math.max(1, Math.floor(width / 7)) };
    this.cells = [];
    this.bands = [];
    this.height = 0;
    this.size = size.size;
    const pitch = size.size + size.gap;
    const horizontal = size.columns > 1 ? (width - size.size) / (size.columns - 1) : pitch;
    for (const row of groups) {
      this.bands.push({ row, top: this.height });
      this.height += bandHeight;
      for (let i = 0; i < row.count; i++) {
        const id = row.ids[i];
        const item = this.items.get(id)!;
        this.cells.push({ id, x: i % size.columns * horizontal, y: this.height + Math.floor(i / size.columns) * pitch,
          color: cell(item.facts), state: item.state });
      }
      this.height += Math.ceil(row.count / size.columns) * pitch + 5;
    }
  }

  rows(filter: string, query: string, family: string, slot: number, sorted?: Account[], sort: QuotaSort = 'risk'): Rollup[] {
    const list = sorted ?? this.ordered;
    const result: Rollup[] = [];
    const append = (a: Account): void => {
      result.push({ kind: 'account', id: a.id, stamp: this.items.get(a.id)!.stamp, count: 1, bars: [] });
    };
    const text = query.trim().toLowerCase();
    if (filter === 'used' && slot < 0 && !text && !family && (sort === 'risk' || sort === 'reset')) {
      const slots: Account[][] = [[], [], [], [], [], []];
      for (const a of list) {
        if (this.items.get(a.id)!.state === 'used') slots[resetSlot(backAt(a), this.now)].push(a);
      }
      slots.forEach((group, index) => {
        if (!group.length) return;
        result.push({ kind: 'recovery', id: 'used', slot: index, count: group.length, bars: [], stamp: '' });
        group.forEach(append);
      });
      return result;
    }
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
