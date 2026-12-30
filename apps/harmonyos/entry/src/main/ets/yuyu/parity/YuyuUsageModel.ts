import { moveHomeBotOrder } from '../../../../../../yuyu_kit/src/main/ets/model/ProjectSessionOrder';
import type { UsageFilterOption } from '../../components/UsageFilterState';
import { UsageFormat } from '../../components/UsageFormat';
import { usageDayTotals, usageFigures, usageKind, usageValue } from '../../components/UsageStats';
import { showUsageReading, usageNeverCounted } from '../../state/UsageFeed';
import type { UsageLimitsPhase } from '../../state/UsageLimitsFeed';
import { planFailure, usageLimitsBalanceOnly, usageLimitsFullest, usageLimitsHeading, usageLimitsLeadWindows,
  usageLimitsLength, usageLimitsPickTightest, usageLimitsWindows } from '../../state/UsageLimitsModel';
import type { UsageExternalCard, UsageLimitsAgent, UsageLimitsCard, UsageLimitsCardWindow, UsageLimitsCards,
  UsageLimitsFullest, UsageLimitsHost, UsageLimitsPlace, UsageLimitsWindow } from '../../state/UsageLimitsModel';
import { UsageCalendar } from '../../state/UsageCalendar';
import type { DayRange, UsageHost, UsageMetric, UsagePage, UsageRange, UsageState } from '../../state/UsageTypes';

export type UsagePhase = 'reading' | 'failed' | 'offline' | 'unsupported' | 'empty' | 'ready';
export type QuotaSort = 'risk' | 'reset' | 'name' | 'custom';

export interface UsageRecordActions {
  hostId: string;
  logs: boolean;
  clear: boolean;
}

export interface UsageFocus {
  account: string;
  places: UsageLimitsPlace[];
  window: UsageLimitsWindow | null;
}

export interface UsageInput {
  hosts: UsageHost[];
  usage: UsageState | null;
  limits: UsageLimitsCards;
  phase: UsageLimitsPhase;
  busy: boolean;
  failedHosts: string[];
  limitHosts: UsageLimitsHost[];
  actions: UsageRecordActions[];
  unsupported?: string[];
  missingLimits?: string[];
}

export interface UsageAgentLink {
  key: string;
  hostId: string;
  hostName: string;
  agentId?: string;
  kind: 'agents' | 'signIn' | 'verify';
}

export function usageAgentLinks(input: UsageInput | null, hostId: string, key: string): UsageAgentLink[] {
  if (!input) return [];
  const live = input.hosts.filter(h => h.online && (!hostId || h.id === hostId));
  if (!key) {
    if (input.phase !== 'empty' || input.busy || input.failedHosts.length || input.missingLimits?.length ||
      input.limits.cards.length || input.limits.external?.length || input.limits.unreported.length) return [];
    const host = live.find(h => input.limitHosts.some(l => l.id === h.id && l.connected));
    return host ? [{ key, hostId: host.id, hostName: host.name, kind: 'agents' }] : [];
  }
  const card = input.limits.cards.find(c => c.key === key);
  if (!card) return [];
  // A shared plan can have a valid reading on one computer and need sign-in on another.
  const links: UsageAgentLink[] = [];
  for (const place of card.places) {
    if (!place.connected || !live.some(h => h.id === place.hostId)) continue;
    const host = input.limitHosts.find(h => h.id === place.hostId && h.connected);
    const agent = host?.agents.find(a => a.id === place.agentId);
    if (!agent) continue;
    const provider = card.provider ? agent.providers?.find(p => agent.id + ':' + p.id === card.id) : undefined;
    if (card.provider && provider?.usage?.state !== 'error') continue;
    const kind = card.provider ? planFailure(provider?.usage?.error ?? '') : agent.planAccess;
    if (kind === 'signIn' || kind === 'verify') {
      links.push({ key, hostId: place.hostId, hostName: place.hostName, agentId: place.agentId, kind });
    }
  }
  return links;
}

export interface UsageIssue {
  name: string;
  phase: UsagePhase;
  readAt: number | null;
}

export interface UsageRecordRow extends UsageRecordActions {
  name: string;
}

export interface UsageBoard {
  stats: UsagePhase;
  quota: UsagePhase;
  accounts: UsageLimitsCard[];
  balances: UsageLimitsCard[];
  external: UsageExternalCard[];
  unreported: UsageLimitsAgent[];
  fullest: UsageLimitsFullest | null;
  issues: UsageIssue[];
  records: UsageRecordRow[];
  page: UsagePage | null;
  hosts: UsageFilterOption[];
  agents: UsageFilterOption[];
  allHostsValue: string;
  allAgentsValue: string;
  names: Map<string, string>;
  today: number;
  month: number;
  windowTotal: number | null;
  usedDays: number[];
  never: boolean;
  online: boolean;
}

export function emptyUsageBoard(): UsageBoard {
  return { stats: 'reading', quota: 'reading', accounts: [], balances: [], external: [], unreported: [],
    fullest: null, issues: [], records: [], page: null, hosts: [], agents: [], allHostsValue: '—', allAgentsValue: '—', names: new Map<string, string>(),
    today: 0, month: 0, windowTotal: null, usedDays: [], never: false, online: false };
}

// Account identity, the chosen reading and its places all come from the limits feed.
export function usageBoard(input: UsageInput, hostId: string, agent: string, now: number,
  metric: UsageMetric = 'tokens', language: string = 'en'): UsageBoard {
  const board = emptyUsageBoard();
  let total = 0;
  let reported = false;
  board.hosts = input.hosts.map((host: UsageHost): UsageFilterOption => {
    const value = host.online ? input.usage?.today[host.id] : undefined;
    if (value !== undefined) {
      total += value.total;
      reported = true;
    }
    return { id: host.id, name: host.name, online: host.online,
      value: value === undefined ? '—' : UsageFormat.count(value.total, language) };
  });
  if (reported) board.allHostsValue = UsageFormat.count(total, language);
  const hosts = input.hosts.filter(host => !hostId || host.id === hostId);
  const ids = hosts.map(host => host.id);
  board.online = hosts.some(host => host.online);
  if (!board.online) {
    board.quota = 'offline';
    board.stats = 'offline';
  }
  const state = input.usage;
  // A host pick can arrive a frame before the feed publishes the new selection.
  if (state === null || state.hosts.length !== ids.length || state.hosts.some(host => !ids.includes(host.id))) {
    return board;
  }
  // A DevEco credit balance belongs to a signed-in agent and still opens its account.
  board.accounts = input.limits.cards.filter(card => !!card.signInLabel || !usageLimitsBalanceOnly(card));
  board.balances = input.limits.cards.filter(card => !card.signInLabel && usageLimitsBalanceOnly(card));
  board.external = input.limits.external ?? [];
  board.unreported = input.limits.unreported;
  board.fullest = usageLimitsFullest(board.accounts, now);
  const cards = input.limits.cards;
  if (cards.some(card => card.state === 'ready') || board.external.some(card => card.state === 'ready')) {
    board.quota = 'ready';
  } else if (board.online) {
    if (input.phase === 'failed' || cards.some(card => card.state === 'failed') ||
      board.external.some(card => card.state === 'error' || card.state === 'stale')) {
      board.quota = 'failed';
    } else if (input.busy || cards.some(card => card.state === 'reading') ||
      board.external.some(card => card.state === 'reading')) {
      board.quota = 'reading';
    } else if (cards.length || board.external.length || board.unreported.length) {
      board.quota = 'ready';
    } else if (input.phase === 'empty' || input.phase === 'unreported') {
      board.quota = 'empty';
    }
  }
  for (const host of state.hosts) {
    const failed = host.error !== null || host.status?.unavailable === true;
    const unsupported = input.unsupported?.includes(host.id);
    if (!host.online || unsupported || failed || host.cached || state.late.includes(host.id) || host.readAt === null) {
      board.issues.push({ name: host.name, phase: !host.online ? 'offline' : unsupported ? 'unsupported' : failed ? 'failed' : 'reading',
        readAt: host.readAt });
    }
    const actions = input.actions.find(item => item.hostId === host.id);
    if (!host.online || unsupported || !actions || !host.status || host.status.unavailable) continue;
    const clear = actions.clear && host.status.recordSince !== null;
    if (actions.logs || clear) board.records.push({ hostId: host.id, name: host.name, logs: actions.logs, clear });
  }
  const page = state.page;
  if (state.error !== null || board.issues.some(item => item.phase === 'failed')) board.stats = 'failed';
  if (board.online && hosts.every(host => !host.online || input.unsupported?.includes(host.id))) board.stats = 'unsupported';
  if (board.quota === 'empty' && input.missingLimits?.length) board.quota = 'unsupported';
  if (!page || (agent && page.provisional) || page.hostIds?.some(id => !ids.includes(id))) return board;
  board.page = page;
  for (const host of input.limitHosts) {
    if (!(page.hostIds ?? ids).includes(host.id)) continue;
    for (const item of host.agents) if (!board.names.has(item.id)) board.names.set(item.id, item.name);
  }
  const totals = new Map<string, number>();
  let sum = 0;
  for (const row of page.summary.days) {
    const at = page.starts[row.day];
    if (at >= page.range.from && at < page.range.to) {
      const value = usageValue(row.parts, metric, page.scope) ?? 0;
      totals.set(row.agentId, (totals.get(row.agentId) ?? 0) + value);
      sum += value;
    }
  }
  const format = (value: number): string =>
    value > 0 ? UsageFormat.value(value, usageKind(metric, page.scope), language) : '—';
  board.allAgentsValue = format(sum);
  board.agents = page.summary.agents.map((id: string): UsageFilterOption =>
    ({ id, name: board.names.get(id) ?? id, value: format(totals.get(id) ?? 0) }));
  const days = usageDayTotals(page.summary.days, page.starts);
  // PlanCalendar.range always returns the exact quota window. Its buckets still split at local midnight.
  const tomorrow = page.calendar.add(1, page.today);
  if (page.calendar instanceof PlanCalendar) {
    board.windowTotal = usageFigures(days, page.range).tokens;
    board.today = usageFigures(days, { from: Math.max(page.today, page.range.from),
      to: Math.min(tomorrow, page.range.to) }).tokens;
  } else {
    board.today = usageFigures(days, { from: page.today, to: tomorrow }).tokens;
    board.month = usageFigures(days, { from: page.calendar.add(-29, page.today), to: tomorrow }).tokens;
  }
  board.usedDays = days.filter(day => day.agents.size > 0).map(day => day.day);
  board.never = usageNeverCounted(page, agent);
  const selected = agent ? usageDayTotals(page.summary.days, page.starts, agent) : days;
  if (usageFigures(selected, page.range).tokens > 0) board.stats = 'ready';
  else if (board.stats !== 'failed' && board.online && !state.loading && !showUsageReading(state, agent) &&
    !board.issues.some(item => item.phase === 'reading')) board.stats = 'empty';
  return board;
}

// Pass the actual limit to the owner. Rounding its bounds to local days changes the answer.
export function planWindows(card: UsageLimitsCard, now: number): UsageLimitsWindow[] {
  return usageLimitsWindows(card.limits, now).map(item => item.limit).filter(limit =>
    (limit.resetsAt ?? 0) > now && usageLimitsLength(limit.window) !== null);
}

export function focusFor(card: UsageLimitsCard, window: UsageLimitsWindow | null): UsageFocus {
  return { account: card.key, places: card.places.slice(), window };
}

interface RankedAccount {
  card: UsageLimitsCard;
  name: string;
  reached: boolean;
  percent: number;
  reset: number;
  position: number;
}

export function orderedQuota(cards: UsageLimitsCard[], sort: QuotaSort, ids: Map<string, string>,
  saved: string, now: number): UsageLimitsCard[] {
  const order = saved.split('\n');
  const entries = cards.map((card: UsageLimitsCard): RankedAccount => {
    const lead = usageLimitsLeadWindows(card.limits, now);
    const tight = usageLimitsPickTightest(lead);
    const position = order.indexOf(ids.get(card.key) ?? '-');
    let reset = Infinity;
    const resetLimits = lead.length > 0 ? lead.map((item: UsageLimitsCardWindow): UsageLimitsWindow => item.limit) : card.limits;
    for (const limit of resetLimits) {
      if (limit.resetsAt && limit.resetsAt > now) reset = Math.min(limit.resetsAt, reset);
    }
    return { card, name: usageLimitsHeading(card, cards), reached: tight?.reached ?? false,
      percent: tight?.percent ?? (card.state === 'failed' ? -1 : -2), reset,
      position: position < 0 ? Infinity : position };
  });
  entries.sort((a, b) => {
    if (sort === 'custom' && a.position !== b.position) return a.position - b.position;
    if (sort === 'reset' && a.reset !== b.reset) return a.reset - b.reset;
    if (sort === 'name') return a.name.localeCompare(b.name) || (a.card.tier ?? '').localeCompare(b.card.tier ?? '');
    return Number(b.reached) - Number(a.reached) || b.percent - a.percent ||
      (a.reset === b.reset ? 0 : a.reset - b.reset) || a.name.localeCompare(b.name);
  });
  return entries.map(entry => entry.card);
}

export function moveQuota(cards: UsageLimitsCard[], ids: Map<string, string>, saved: string,
  from: number, to: number): string {
  const visible = cards.map(card => ids.get(card.key) ?? '');
  if (!visible[from] || !visible[to] || visible.includes('')) return saved;
  return moveHomeBotOrder(visible[from], visible[to], visible, saved) ?? saved;
}


// Keep the actual quota boundaries even for a window that starts in the middle of a local day.
export class PlanCalendar extends UsageCalendar {
  private readonly span: DayRange;

  constructor(calendar: UsageCalendar, span: DayRange) {
    super(calendar.firstWeekday, calendar.timeZone);
    this.span = span;
  }

  range(_choice: UsageRange, _today: number, _first: number | null): DayRange { return this.span; }
  clockRange(_range: DayRange): DayRange { return this.span; }

  dayStarts(_range: DayRange): number[] {
    const starts = [this.span.from];
    for (let day = this.add(1, this.day(this.span.from)); day < this.span.to; day = this.add(1, day)) starts.push(day);
    starts.push(this.span.to);
    return starts;
  }
}

export function usageCalendar(calendar: UsageCalendar, focus: UsageFocus | null): UsageCalendar {
  const end = focus?.window?.resetsAt;
  const length = focus?.window ? usageLimitsLength(focus.window.window) : null;
  return end && length ? new PlanCalendar(calendar, { from: end - length, to: end }) : calendar;
}

interface UsageRow { agentId: string; }
interface Report {
  days: UsageRow[];
  models: UsageRow[];
  projects: UsageRow[];
  clock?: UsageRow[];
  agents: string[];
}

// Filter before the feed merges machines. An agent id alone doesn't identify a plan.
export function planSummary(reply: Object | null, hostId: string, focus: UsageFocus | null): Object | null {
  if (!focus || !reply) return reply;
  const ids = focus.places.filter(p => p.hostId === hostId).map(p => p.agentId);
  const keep = (row: UsageRow): boolean => ids.includes(row.agentId);
  const raw = reply as Report;
  return { ...raw, days: raw.days.filter(keep), models: raw.models.filter(keep), projects: raw.projects.filter(keep),
    clock: raw.clock?.filter(keep), agents: raw.agents.filter(id => ids.includes(id)) };
}
