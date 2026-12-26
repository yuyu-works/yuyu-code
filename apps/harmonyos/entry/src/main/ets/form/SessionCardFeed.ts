import { isSessionRunning, sessionNeedsAnswer } from '../../../../../yuyu_kit/src/main/ets/model/SessionMenuModel';
import type { AccountViewState, BotView, ExternalDeepLink, HostSummary, SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import { sessionCardText } from '../yuyu/YuyuSessionCardText';
import { CARD_ROWS, validCardId } from './SessionSnapshot';
import type { CardStatus, SessionRow, SessionSnapshot } from './SessionSnapshot';

import { cardHost, homeSnapshot, trimOverview } from './HomeSnapshot';
import type { RankedRow, HomeSnapshot } from './HomeSnapshot';
import { HomeUsage } from './HomeUsage';
import type { UsageCall } from './HomeUsage';

export interface SessionCardLink extends ExternalDeepLink {
  cardOwner?: number;
}

export interface CardDestination {
  sessionId?: string;
  notice?: string;
  usage?: boolean;
  overview?: boolean;
  hostId?: string;
  botId?: string;
}

const forms: string[] = ['Sessions', 'PlanLimits', 'Usage', 'Overview', 'Bot', 'Bots', 'Project', 'Projects'];

export interface SessionCardSink {
  save(snapshot: Object | null, name: string): boolean;
  refresh(latest: (name?: string) => Object | null): Promise<void>;
}

function statusOf(session: SessionSummary): CardStatus {
  if (sessionNeedsAnswer(session) || session.status === 'awaiting_permission' ||
    session.needsYouReason === 'awaiting_permission') return 'waiting';
  if (isSessionRunning(session) || session.phase === 'background') return 'running';
  return session.phase === 'error' ? 'error' : 'idle';
}

function priority(status: CardStatus): number {
  return status === 'waiting' ? 0 : status === 'running' ? 1 : 2;
}

function before(a: SessionRow, b: SessionRow): boolean {
  const rank = priority(a.status) - priority(b.status);
  return rank < 0 || (rank === 0 && a.updatedAt > b.updatedAt);
}

// A restored computer can still have the previous account's list. Only a list received
// for the current owner may supply titles, even if the same computer is paired again.
export class SessionCardFeed {
  private owner: number = 0;
  private scope?: string;
  private account?: string;
  private live: Set<string> = new Set();
  private online: Set<string> = new Set();
  private botHosts: Set<string> = new Set();
  private botIds: Set<string> = new Set();
  private keys: Map<string, string> = new Map();
  private usage: HomeUsage = new HomeUsage();
  private last: string = '';
  private sink: SessionCardSink;
  private pending: Map<string, Object> = new Map();
  private dirty: boolean = false;
  private refreshing: boolean = false;

  constructor(sink: SessionCardSink) {
    this.sink = sink;
  }

  observe(scope: string, state: AccountViewState): void {
    const account = state.status === 'signedIn' ? state.reading?.account.id : undefined;
    if (this.scope === scope && this.account === account) return;
    this.scope = scope;
    this.account = account;
    this.clear();
  }

  private clear(): void {
    this.owner++;
    this.live.clear();
    this.online.clear();
    this.botHosts.clear();
    this.botIds.clear();
    this.keys.clear();
    this.usage = new HomeUsage();
    this.last = '';
    this.pending.clear();
    for (const name of forms) this.sink.save(null, name);
    this.scheduleRefresh();
  }

  link(params: Record<string, string>): SessionCardLink | null {
    let fields = params;
    if (!params['sessionCardId'] && !params['homeCard'] && params['params']) {
      try {
        fields = JSON.parse(params['params']) as Record<string, string>;
        if (!fields || typeof fields !== 'object') return null;
      } catch {
        return null;
      }
    }
    const cardOwner = this.owner;
    const action = fields['homeCard'];
    if (action === 'overview') return { kind: 'overview', cardOwner };
    if (action === 'usage') return { kind: 'usage', cardOwner };
    if (typeof action === 'string' && action.startsWith('usage/') && cardHost(action.slice(6))) {
      return { kind: 'usage', cardOwner, hostId: action.slice(6) };
    }
    if (typeof action === 'string' && action.startsWith('bot/') && validCardId(action.slice(4))) {
      const slash = action.indexOf('/', 4);
      return { kind: 'bot', cardOwner, hostId: action.slice(4, slash), botId: action.slice(slash + 1) };
    }
    const id = typeof action === 'string' && action.startsWith('session/') ? action.slice(8) : fields['sessionCardId'];
    return validCardId(id) ? { kind: 'session', cardOwner, sessionId: id } : null;
  }

  // A cold start can finish restoring the computers before their first lists arrive.
  destination(link: SessionCardLink, hosts: HostSummary[], sessions: SessionSummary[],
    language: string): CardDestination | null {
    const id = link.sessionId ?? '';
    const host = hosts.find((item: HostSummary): boolean =>
      link.hostId ? link.hostId === item.id : id.startsWith(item.id + '/'));
    const words = sessionCardText(language === 'zh-CN');
    if (link.cardOwner !== this.owner) return { notice: words.unavailable };
    if (link.kind === 'overview') return { overview: true };
    if (link.kind === 'usage' && !link.hostId) return { usage: true };
    if (host) {
      if (link.kind === 'usage') return { usage: true, hostId: host.id };
      if (host.signal === 'connecting') return null;
      if (host.connection === 'offline') {
        return { notice: words.reconnect };
      }
      if (link.kind === 'bot') {
        if (!this.botHosts.has(host.id)) return null;
        return this.botIds.has(host.id + '/' + link.botId) ?
          { hostId: host.id, botId: link.botId } : { notice: words.unavailable };
      }
      if (!this.live.has(host.id)) return null;
      if (sessions.some((row: SessionSummary): boolean => row.id === id && row.hostId === host.id &&
        row.archivedAt === undefined)) return { sessionId: id };
    }
    return { notice: link.kind === 'session' ? words.missing : words.unavailable };
  }

  receivedBots(id: string): void {
    this.botHosts.add(id);
  }

  pageRead(id: string, method: string, params: Object | null, now: number = Date.now()): ((reply: Object | null) => void) | undefined {
    return this.live.has(id) ? this.usage.begin(id, method, params, now, false) : undefined;
  }

  async readUsage(names: string[], pageOpen: boolean, call: UsageCall, now: number = Date.now()): Promise<void> {
    if (pageOpen) return;
    const ids = Array.from(this.live).filter((id: string): boolean => this.online.has(id));
    await this.usage.read(ids, names, call, now);
  }

  private saveHome(name: string, data: HomeSnapshot, zh: boolean): void {
    const key = (zh ? 'zh' : 'en') + JSON.stringify(data);
    if (key === this.keys.get(name)) return;
    data.updatedAt = Date.now();
    if (this.publish(name, data)) this.keys.set(name, key);
    else this.keys.delete(name);
  }

  private updateHome(sessions: SessionSummary[], bots: BotView[], details: boolean, zh: boolean): void {
    const overview = homeSnapshot();
    this.usage.fill(overview, this.live, details);
    const usage = homeSnapshot();
    usage.spend = overview.spend;
    usage.ready = usage.spend !== undefined;
    overview.spend = undefined;
    this.saveHome('Usage', usage, zh);
    const plans = homeSnapshot();
    plans.limits = overview.limits.slice(0, 3);
    plans.ready = overview.ready;
    overview.ready = this.live.size > 0 || this.botHosts.size > 0;
    const waiting: RankedRow[] = [];
    const people: RankedRow[] = [];
    this.saveHome('PlanLimits', plans, zh);
    for (const session of sessions) {
      if (!this.live.has(session.hostId) || !this.online.has(session.hostId) || session.archivedAt !== undefined ||
        session.prepared || !validCardId(session.id) || !session.id.startsWith(session.hostId + '/') ||
        statusOf(session) !== 'waiting') continue;
      waiting.push({ id: session.id, title: details ? session.title.slice(0, 120) : '',
        state: 'waiting', updatedAt: session.updatedAt });
    }
    waiting.sort((a: RankedRow, b: RankedRow): number => b.updatedAt - a.updatedAt);
    overview.waiting = waiting;
    this.botIds.clear();
    for (const bot of bots) {
      const id = bot.hostId + '/' + bot.id;
      if (!this.botHosts.has(bot.hostId) || !this.online.has(bot.hostId) || !validCardId(id)) continue;
      this.botIds.add(id);
      const state = bot.needsYouCount > 0 || bot.status === 'needs_you' ? 'waiting' :
        bot.status === 'running' || bot.activeCount > 0 ? 'running' : bot.unread ? 'done' : bot.paused ? 'paused' : 'idle';
      people.push({ id, title: details ? bot.name.slice(0, 120) : '', state, updatedAt: bot.updatedAt });
    }
    const order = ['waiting', 'error', 'running', 'done', 'idle', 'paused'];
    people.sort((a: RankedRow, b: RankedRow): number =>
      order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
    overview.bots = people;
    trimOverview(overview);
    this.saveHome('Overview', overview, zh);
  }

  update(hosts: HostSummary[], sessions: SessionSummary[], details: boolean, freshHost?: string, zh: boolean = false,
    bots?: BotView[]): void {
    const online: Set<string> = new Set();
    for (const host of hosts) {
      if (host.connection !== 'offline') online.add(host.id);
    }
    for (const id of this.live) {
      if (!hosts.some((host: HostSummary): boolean => host.id === id)) {
        this.live.delete(id);
        this.usage.forget(id);
      }
    }
    if (freshHost && online.has(freshHost)) this.live.add(freshHost);
    this.online = online;
    for (const id of this.botHosts) {
      if (!hosts.some((host: HostSummary): boolean => host.id === id)) this.botHosts.delete(id);
    }
    if (bots) this.updateHome(sessions, bots, details, zh);
    const rows: SessionRow[] = [];
    for (const session of sessions) {
      if (!online.has(session.hostId) || !this.live.has(session.hostId) || session.archivedAt !== undefined || session.prepared ||
        !validCardId(session.id) || !session.id.startsWith(session.hostId + '/')) continue;
      const row: SessionRow = {
        id: session.id,
        title: details ? session.title.trim().slice(0, 120) : '',
        status: statusOf(session),
        updatedAt: session.updatedAt,
      };
      let index = 0;
      while (index < rows.length && !before(row, rows[index])) index++;
      if (index < CARD_ROWS) {
        rows.splice(index, 0, row);
        if (rows.length > CARD_ROWS) rows.pop();
      }
    }
    const snapshot: SessionSnapshot = {
      status: hosts.length === 0 ? 'noHosts' : online.size === 0 ? 'offline' : rows.length ? 'sessions' : 'empty',
      rows, updatedAt: 0,
    };
    const key = (zh ? 'zh' : 'en') + JSON.stringify(snapshot);
    if (key === this.last) return;
    snapshot.updatedAt = Date.now();
    this.last = this.publish('Sessions', snapshot) ? key : '';
  }

  publish(name: string, snapshot: Object): boolean {
    if (!forms.includes(name)) return false;
    const saved = this.sink.save(snapshot, name);
    if (saved) this.pending.set(name, snapshot);
    else this.pending.delete(name);
    this.scheduleRefresh();
    return saved;
  }

  private scheduleRefresh(): void {
    this.dirty = true;
    if (!this.refreshing) void this.flush();
  }

  // Serialize provider calls. A slow reply cannot leave an old title on the launcher after sign-out.
  private async flush(): Promise<void> {
    this.refreshing = true;
    while (this.dirty) {
      this.dirty = false;
      try {
        await this.sink.refresh((name: string = 'Sessions'): Object | null => this.pending.get(name) ?? null);
      } catch {
        this.keys.clear();
        this.last = '';
      }
    }
    this.refreshing = false;
  }
}
