import { isSessionRunning, sessionNeedsAnswer } from '../../../../../yuyu_kit/src/main/ets/model/SessionMenuModel';
import type { AccountViewState, BotView, ExternalDeepLink, HostSummary, Project, SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import { sessionCardText } from '../yuyu/YuyuSessionCardText';
import { targetComputerNotPairedText } from '../yuyu/YuyuWorkflowText';
import { CARD_ROWS, validCardId } from './SessionSnapshot';
import type { CardStatus, SessionRow, SessionSnapshot } from './SessionSnapshot';

import { cardHost, homeSnapshot } from './HomeSnapshot';
import { botItems, cardKey, projectItems, projectOrder, widgetRows } from './HomeItems';
import type { CardChoice, HomeView, RankedRow, RankedProject, HomeRow, HomeSnapshot } from './HomeSnapshot';
import type { PlanLimitDisplayMode } from '../state/UsageLimitsModel';
import { HomeUsage } from './HomeUsage';
import type { UsageCall } from './HomeUsage';

export interface SessionCardLink extends ExternalDeepLink {
  cardOwner?: number;
  openQuota?: boolean;
  retrySessions?: boolean;
  projectKey?: string;
  editFormId?: string;
}

export interface CardDestination {
  retryHostId?: string;
  sessionId?: string;
  notice?: string;
  usage?: boolean;
  openQuota?: boolean;
  overview?: boolean;
  hostId?: string;
  botId?: string;
  projectPath?: string;
  editFormId?: string;
}

const forms: string[] = ['Sessions', 'PlanLimits', 'Usage', 'Overview', 'Bot', 'Bots', 'Project', 'Projects'];

function listCard(name: string): boolean {
  return name === 'Bot' || name === 'Bots' || name === 'Project' || name === 'Projects';
}

function hasRows(data: HomeSnapshot): boolean {
  return data.bots.length > 0 || data.projects.length > 0 ||
    data.picks.some(pick => pick.bots.length > 0 || pick.projects.length > 0);
}

function hideDetails(view: HomeView): void {
  for (const row of view.bots) {
    row.title = '';
    row.activity = '';
  }
  for (const project of view.projects) {
    project.title = '';
    for (const row of project.rows) row.title = '';
  }
}

export interface SessionCardSink {
  restoreSessions?(): SessionSnapshot | null;
  restore?(name: string): HomeSnapshot | null;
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
  private failed: Set<string> = new Set();
  private paired?: Set<string>;
  private online: Set<string> = new Set();
  private botHosts: Set<string> = new Set();
  private candidates: Map<string, HomeSnapshot> = new Map();
  private choices: Map<string, CardChoice[]> = new Map();
  private chinese: boolean = false;
  private details: boolean = false;
  private projectHosts: Set<string> = new Set();
  private projectPaths: Map<string, string> = new Map();
  private ownerId: string = '';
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

  observe(scope: string, state: AccountViewState, details: boolean = true): void {
    const first = this.scope === undefined;
    if (first && state.status === 'loading') return;
    const account = state.status === 'signedIn' ? state.reading?.account.id : undefined;
    if (this.scope === scope && this.account === account) return;
    this.scope = scope;
    this.account = account;
    this.ownerId = cardKey(JSON.stringify([scope, account ?? '']));
    this.details = details;
    this.clear(first);
  }

  private clear(first: boolean): void {
    this.owner++;
    this.live.clear();
    this.failed.clear();
    this.online.clear();
    this.paired = undefined;
    this.botHosts.clear();
    this.botIds.clear();
    this.candidates.clear();
    this.choices.clear();
    this.projectHosts.clear();
    this.projectPaths.clear();
    this.keys.clear();
    this.usage = new HomeUsage();
    this.last = '';
    this.pending.clear();
    for (const name of forms) {
      // Same-owner rows are for display only. The picker and taps still require a live reply.
      if (first && name === 'Sessions') {
        const previous = this.sink.restoreSessions?.();
        if (previous && previous.ownerId === this.ownerId && previous.rows.length) {
          previous.status = 'reading';
          if (!this.details) {
            for (const row of previous.rows) row.title = '';
          }
          if (this.sink.save(previous, name)) this.pending.set(name, previous);
          continue;
        }
      }
      const saved = first && (listCard(name) || name === 'Overview') ? this.sink.restore?.(name) : null;
      if (saved && saved.ownerId === this.ownerId && saved.picks.length) {
        // The first live update can run before the launcher enumerates its forms.
        const choices: CardChoice[] = [];
        for (const pick of saved.picks) {
          for (const formId of pick.formIds ?? []) choices.push({ formId, id: pick.id, ownerId: saved.ownerId });
        }
        this.choices.set(name, choices);
        if (name === 'Overview') {
          this.saveChoices(name, homeSnapshot(), this.chinese);
          continue;
        }
      }
      if (listCard(name) && saved && saved.ownerId === this.ownerId &&
        ((saved.ready && hasRows(saved)) || saved.picks.length)) {
        if (!this.details) {
          hideDetails(saved);
          for (const pick of saved.picks) hideDetails(pick);
          if (!this.sink.save(saved, name)) continue;
        }
        this.pending.set(name, saved);
      } else {
        this.sink.save(null, name);
      }
    }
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
    const formId = fields['formId'] ?? fields['cardId'] ?? fields['ohos.extra.param.key.form_identity'];
    if (!action && !fields['sessionCardId'] && (typeof formId === 'string' || typeof formId === 'number') &&
      /^[0-9]{1,20}$/.test(String(formId))) return { kind: 'overview', cardOwner, editFormId: String(formId) };
    if (typeof action === 'string' && action.startsWith('project/') && validCardId(action.slice(8)) &&
      /^[^/]+\/[0-9a-f]{16}$/.test(action.slice(8))) {
      return { kind: 'overview', cardOwner, hostId: action.split('/')[1], projectKey: action.slice(8) };
    }
    if (action === 'retrySessions') return { kind: 'overview', cardOwner, retrySessions: true };
    if (action === 'overview') return { kind: 'overview', cardOwner };
    if (action === 'quota') return { kind: 'usage', cardOwner, openQuota: true };
    if (action === 'usage') return { kind: 'usage', cardOwner };
    if (typeof action === 'string' && action.startsWith('usage/') && cardHost(action.slice(6))) {
      return { kind: 'usage', cardOwner, hostId: action.slice(6) };
    }
    if (typeof action === 'string' && action.startsWith('bot/') && validCardId(action.slice(4))) {
      const slash = action.indexOf('/', 4);
      return { kind: 'bot', cardOwner, hostId: action.slice(4, slash), botId: action.slice(slash + 1) };
    }
    if (typeof action === 'string' && action.startsWith('session/') && validCardId(action.slice(8))) {
      return { kind: 'session', cardOwner, sessionId: action.slice(8), inbox: true };
    }
    const id = fields['sessionCardId'];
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
    if (link.retrySessions) {
      const failed = hosts.find(item => this.failed.has(item.id) && item.connection !== 'offline');
      return failed ? { retryHostId: failed.id } : { notice: words.unavailable };
    }
    if (link.editFormId) return { editFormId: link.editFormId };
    if (link.kind === 'overview' && !link.projectKey) return { overview: true };
    if (link.kind === 'usage' && !link.hostId) {
      return link.openQuota ? { usage: true, openQuota: true } : { usage: true };
    }
    if (host) {
      if (link.kind === 'usage') return { usage: true, hostId: host.id };
      if (host.signal === 'connecting') return null;
      if (host.connection === 'offline') {
        return { notice: words.reconnect };
      }
      if (link.projectKey) {
        if (!this.projectHosts.has(host.id)) return null;
        const path = this.projectPaths.get(link.projectKey);
        return path ? { hostId: host.id, projectPath: path } : { notice: words.unavailable };
      }
      if (link.kind === 'bot') {
        if (!this.botHosts.has(host.id)) return null;
        return this.botIds.has(host.id + '/' + link.botId) ?
          { hostId: host.id, botId: link.botId } : { notice: words.unavailable };
      }
      if (this.failed.has(host.id)) return { notice: words.readFailed, retryHostId: host.id };
      if (!this.live.has(host.id)) return null;
      if (sessions.some((row: SessionSummary): boolean => row.id === id && row.hostId === host.id &&
        row.archivedAt === undefined)) return { sessionId: id };
    } else {
      const slash = id.indexOf('/');
      const targetHostId = link.hostId || (slash > 0 ? id.substring(0, slash) : '');
      if (targetHostId.length > 0 && this.paired !== undefined && !this.paired.has(targetHostId)) {
        return { notice: targetComputerNotPairedText(language) };
      }
    }
    return { notice: link.kind === 'session' ? words.missing : words.unavailable };
  }

  waitForSessionList(id: string): void {
    this.live.delete(id);
  }

  receivedProjects(id: string): void {
    this.projectHosts.add(id);
  }

  get generation(): number { return this.owner; }

  belongsTo(owner: number): boolean {
    return this.owner === owner;
  }

  current(name: string): HomeSnapshot | null {
    if (name !== 'Bot' && name !== 'Project' && name !== 'Overview') return null;
    return this.candidates.get(name) ?? null;
  }

  setChoices(choices: Map<string, CardChoice[]>): void {
    this.choices = choices;
    this.candidates.forEach((source: HomeSnapshot, name: string): void => {
      this.saveHome(name, widgetRows(name, source, this.choices.get(name) ?? []), this.chinese);
    });
  }

  private saveChoices(name: string, source: HomeSnapshot, zh: boolean): void {
    source.ownerId = this.ownerId;
    this.candidates.set(name, source);
    this.saveHome(name, widgetRows(name, source, this.choices.get(name) ?? []), zh);
  }

  refreshSelection(): void {
    this.scheduleRefresh();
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

  private stillPaired(id: string): boolean {
    return this.paired === undefined || this.paired.has(id.split('/')[0]);
  }

  private saveHome(name: string, data: HomeSnapshot, zh: boolean): void {
    data.ownerId = this.ownerId;
    let lastUpdate = 0;
    // Knowing a computer was removed does not mean the remaining lists have loaded.
    if (data.picks.length) {
      data.hostsReady = this.paired !== undefined;
      data.picks = data.picks.filter(pick => this.stillPaired(pick.id));
    }
    if (listCard(name) && !data.ready) {
      const last = this.pending.get(name) as HomeSnapshot | undefined;
      if (last?.ready && hasRows(last)) {
        if (!this.paired) {
          if (this.details && !last.picks.length && !data.picks.length) return;
          for (const host of last.hosts) {
            if (!data.hosts.some(row => row.id === host.id)) data.hosts.push(host);
          }
        }
        data.projects = last.projects.filter(row => this.stillPaired(row.id));
        data.bots = last.bots.filter(row => this.stillPaired(row.id));
        for (const pick of data.picks) {
          const cached = last.picks.find(item => item.id === pick.id);
          if (!cached) continue;
          pick.bots = cached.bots;
          pick.projects = cached.projects;
        }
        data.ready = hasRows(data);
        if (!this.details) {
          hideDetails(data);
          for (const pick of data.picks) hideDetails(pick);
        }
        lastUpdate = last.updatedAt;
      }
    }
    const key = (zh ? 'zh' : 'en') + JSON.stringify(data);
    if (key === this.keys.get(name)) return;
    data.updatedAt = lastUpdate || Date.now();
    if (this.publish(name, data)) this.keys.set(name, key);
    else this.keys.delete(name);
  }

  private updateHome(hosts: HostSummary[], sessions: SessionSummary[], bots: BotView[], details: boolean, zh: boolean,
    folders?: (host: string) => Project[], displayMode: PlanLimitDisplayMode = 'used',
    botSessions?: SessionSummary[], botHomeHost?: (session: SessionSummary) => string): void {
    const overview = homeSnapshot();
    this.usage.fill(overview, this.live, details);
    const usage = homeSnapshot();
    usage.spend = overview.spend;
    usage.ready = usage.spend !== undefined;
    overview.spend = undefined;
    this.saveHome('Usage', usage, zh);
    const plans = homeSnapshot();
    plans.displayMode = displayMode;
    overview.displayMode = displayMode;
    plans.limits = overview.limits.slice(0, 3);
    plans.ready = overview.ready;
    overview.ready = this.live.size > 0 || this.botHosts.size > 0;
    const waiting: RankedRow[] = [];
    this.chinese = zh;
    this.details = details;
    this.saveHome('PlanLimits', plans, zh);
    const current = sessions.filter((session: SessionSummary): boolean =>
      this.live.has(session.hostId) && this.online.has(session.hostId) && session.archivedAt === undefined &&
      !session.prepared && validCardId(session.id) && session.id.startsWith(session.hostId + '/'));
    for (const session of current) {
      if (statusOf(session) !== 'waiting') continue;
      waiting.push({ id: session.id, title: details ? session.title.slice(0, 120) : '',
        state: 'waiting', updatedAt: session.updatedAt });
    }
    waiting.sort((a: RankedRow, b: RankedRow): number => b.updatedAt - a.updatedAt);
    overview.waiting = waiting;
    const people = homeSnapshot();
    const projects = homeSnapshot();
    people.ready = this.botHosts.size > 0;
    projects.ready = this.projectHosts.size > 0;
    let ranked: RankedProject[] = [];
    this.projectPaths.clear();
    for (const host of hosts) {
      const id = host.id;
      if (!cardHost(id)) continue;
      const connecting = host.signal === 'connecting';
      const offline = host.connection === 'offline' && !connecting;
      overview.hosts.push({ id, offline, loading: connecting || (!this.live.has(id) && !this.botHosts.has(id)) });
      people.hosts.push({ id, offline, loading: connecting || !this.botHosts.has(id) });
      projects.hosts.push({ id, offline, loading: connecting || !this.projectHosts.has(id) });
      if (folders && this.online.has(id) && this.projectHosts.has(id)) {
        ranked = ranked.concat(projectItems(id, folders(id), current, details, this.projectPaths, statusOf));
      }
    }
    const fresh = bots.filter((bot: BotView): boolean => this.botHosts.has(bot.hostId) && this.online.has(bot.hostId));
    const liveBotSessions: SessionSummary[] = [];
    const seenBotSessions: Set<string> = new Set();
    for (const session of current.concat(botSessions ?? [])) {
      if (!session.bot || seenBotSessions.has(session.id)) continue;
      if (!this.live.has(session.hostId) || !this.online.has(session.hostId) || session.archivedAt !== undefined ||
        session.prepared || !validCardId(session.id) || !session.id.startsWith(session.hostId + '/')) continue;
      seenBotSessions.add(session.id);
      liveBotSessions.push(session);
    }
    const items = botItems(fresh, liveBotSessions, details, statusOf, botHomeHost);
    this.botIds = new Set(items.map((row: HomeRow): string => row.id));
    people.bots = items;
    overview.bots = items;
    projects.projects = ranked.sort(projectOrder);
    this.saveChoices('Bot', people, zh);
    this.saveHome('Bots', widgetRows('Bots', people, []), zh);
    this.saveChoices('Project', projects, zh);
    this.saveHome('Projects', widgetRows('Projects', projects, []), zh);
    this.saveChoices('Overview', overview, zh);
  }

  update(hosts: HostSummary[], sessions: SessionSummary[], details: boolean, freshHost?: string, zh: boolean = false,
    bots?: BotView[], folders?: (id: string) => Project[], failedHosts: string[] = [],
    displayMode: PlanLimitDisplayMode = 'used', hostsReady: boolean = false,
    botSessions?: SessionSummary[], botHomeHost?: (session: SessionSummary) => string): void {
    if (this.scope === undefined) return;
    this.paired = hostsReady ? new Set(hosts.map(host => host.id)) : undefined;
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
    const connected = (id: string): boolean => online.has(id) &&
      hosts.some((host: HostSummary): boolean => host.id === id && host.signal !== 'connecting');
    this.failed = new Set(failedHosts.filter(connected));
    for (const id of this.botHosts) {
      if (!connected(id)) this.botHosts.delete(id);
    }
    for (const id of this.projectHosts) {
      if (!connected(id)) this.projectHosts.delete(id);
    }
    if (bots) this.updateHome(hosts, sessions, bots, details, zh, folders, displayMode, botSessions, botHomeHost);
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
    const last = this.pending.get('Sessions') as SessionSnapshot | undefined;
    const reading = hosts.some(host => host.signal === 'connecting' ||
      (online.has(host.id) && !this.live.has(host.id))) ||
      (!hostsReady && !hosts.length && last !== undefined && (last.status === 'reading' || last.rows.length > 0));
    const status = this.failed.size ? 'failed' : reading ? 'reading' : !hosts.length ? 'noHosts' :
      !online.size ? 'offline' : rows.length ? 'sessions' : 'empty';
    let previousTime = 0;
    if ((status === 'reading' || status === 'failed' || status === 'offline') && last && last.rows.length && !rows.length) {
      previousTime = last.updatedAt;
      for (const row of last.rows) {
        if (!this.stillPaired(row.id)) continue;
        rows.push({ id: row.id, status: row.status, title: details ? row.title : '', updatedAt: row.updatedAt });
      }
    }
    const snapshot: SessionSnapshot = { ownerId: this.ownerId, status, rows, updatedAt: 0 };
    // Row times only rank the rows. A retained reading keeps its own date until live rows replace it.
    const visible = rows.map((row: SessionRow): string[] => [row.id, row.title, row.status]);
    const key = (zh ? 'zh' : 'en') + JSON.stringify([snapshot.status, previousTime, visible]);
    if (key === this.last) return;
    snapshot.updatedAt = previousTime || Date.now();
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
