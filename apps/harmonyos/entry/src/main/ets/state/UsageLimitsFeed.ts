import { UsageFormat } from '../components/UsageFormat';
import { ExternalQuotaAccounts, localLimitsKey, planFailure, usageLimitsAccountKey, usageLimitsCards } from './UsageLimitsModel';
import type { ExternalQuotaState, ExternalQuotaFailure, ExternalReading, UsageExternalCard } from './UsageLimitsModel';
import type { UsageLimitsAgent, UsageLimitsBalance, UsageLimitsCard, UsageLimitsCards, UsageLimitsCredit, UsageLimitsHost,
  UsageLimitsProvider, UsageLimitsReadState, UsageLimitsWindow } from './UsageLimitsModel';
import { parseSubscription } from './HostAgentsProtocol';
import { canSaveSubscription, limitsReason, SUBSCRIPTION_DATES, validSubscriptionDay } from './UsageSubscriptions';
import type { SubscriptionChange, SubscriptionWrite } from './UsageSubscriptions';
import type { UsageLimitsPlace } from './UsageLimitsModel';
import type { UsageHost } from './UsageTypes';

export type UsageLimitsSpendCode = 'reset' | 'nothing_to_reset' | 'no_credit' | 'already_redeemed' | 'other';

export type UsageLimitsPhase = 'reading' | 'empty' | 'unreported' | 'failed' | 'offline' | 'ready';

export interface UsageLimitsFeedState {
  phase: UsageLimitsPhase;
  failedHosts: string[];
  limits: UsageLimitsCards;
  hosts: UsageLimitsHost[];
  busy: boolean;
}

interface LimitsAgent extends UsageLimitsAgent { state: string; }
interface LimitsSnapshot {
  host: UsageHost;
  external?: ExternalLoad;
  unsupported?: boolean;
  agents: LimitsAgent[];
  events: Map<string, LimitsAgent>;
  listing: Promise<void> | null;
  listFailed?: boolean;
  cancelList?: () => void;
  requests: Map<string, Promise<void>>;
  askedAt: number | null;
}
interface LimitsWay { snapshot: LimitsSnapshot; agent: LimitsAgent; }
type WireObject = Record<string, Object | null | undefined>;

function object(value: Object | null | undefined): WireObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plan limits object');
  return value as WireObject;
}
function text(value: Object | null | undefined): string {
  if (typeof value !== 'string') throw new Error('Invalid plan limits text');
  return value;
}
function numeric(value: Object | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid plan limits number');
  return value;
}
function optionalNumber(value: Object | null | undefined): number | null { return value == null ? null : numeric(value); }
function optionalText(value: Object | null | undefined): string | null { return value == null ? null : text(value); }
function optionalBoolean(value: Object | null | undefined): boolean | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'boolean') throw new Error('Invalid plan limits boolean');
  return value;
}
function list(value: Object | null | undefined): Array<Object | null | undefined> {
  if (!Array.isArray(value)) throw new Error('Invalid plan limits list');
  return value;
}
function windows(value: Object | null | undefined): UsageLimitsWindow[] {
  return list(value).map((value: Object | null | undefined): UsageLimitsWindow => {
    const row = object(value);
    const models: string[] | undefined = Array.isArray(row.models)
      ? (row.models as Array<Object | null | undefined>)
        .filter((item: Object | null | undefined): boolean => typeof item === 'string' && (item as string).length > 0)
        .map((item: Object | null | undefined): string => item as string)
      : undefined;
    return { window: text(row.window), label: text(row.label), usedPercent: optionalNumber(row.usedPercent),
      resetsAt: optionalNumber(row.resetsAt), state: text(row.state), observedAt: numeric(row.observedAt), models,
      extraUsage: optionalBoolean(row.extraUsage), amount: row.amount ?? undefined };
  });
}
function balances(value: Object | null | undefined): UsageLimitsBalance[] {
  return list(value).map((value: Object | null | undefined): UsageLimitsBalance => {
    const row = object(value);
    return {
      label: text(row.label),
      amount: numeric(row.amount),
      currency: text(row.currency),
      expiresAt: optionalNumber(row.expiresAt),
    };
  });
}
function readSubscriptionFields(row: WireObject, agent: LimitsAgent): void {
  agent.signIn = optionalText(row.signIn) ?? undefined;
  agent.credentialExpired = optionalBoolean(row.credentialExpired);
  agent.officialDisabled = optionalBoolean(row.officialDisabled);
  const error = optionalText(row.limitsError);
  if (error) agent.limitsError = limitsReason(error);
  if (row.subscription === undefined) return;
  const raw = object(row.subscription);
  const plan = parseSubscription(raw);
  if (!plan || typeof raw.renews !== 'boolean') throw new Error('Invalid subscription');
  optionalBoolean(raw.renewsSet);
  if (raw.date !== undefined) {
    const date = object(raw.date);
    if (!plan.date || !validSubscriptionDay(plan.date.day) || !['exact', 'user', 'estimated'].includes(plan.date.source) ||
      (date.asOf !== undefined && !validSubscriptionDay(text(date.asOf)))) throw new Error('Invalid subscription date');
    optionalNumber(date.checkedAt);
  }
  if (raw.stopped !== undefined) numeric(object(raw.stopped).at);
  for (const count of [raw.routines, raw.bots]) {
    if (count !== undefined && (!Number.isInteger(numeric(count)) || numeric(count) < 0)) throw new Error('Invalid count');
  }
  agent.subscription = plan;
}

function agentStatus(value: Object | null | undefined, subscriptions: boolean, planActions: boolean = false): LimitsAgent {
  const row = object(value);
  const agent: LimitsAgent = { id: text(row.id), name: text(row.name), state: text(row.state),
    limits: windows(row.limits ?? []), balances: balances(row.balances ?? []),
    harnessId: optionalText(row.harnessId), harnessName: optionalText(row.harnessName),
    registered: optionalBoolean(row.registered), disabled: optionalBoolean(row.disabled),
    resetsError: optionalText(row.resetsError) };
  if (subscriptions) readSubscriptionFields(row, agent);
  if (row.account != null) {
    const account = object(row.account);
    agent.account = { kind: text(account.kind), label: text(account.label),
      email: optionalText(account.email), tier: optionalText(account.tier) };
    // A reset needs the account identity even if subscription dates are hidden.
    agent.account.id = optionalText(account.id) ?? undefined;
  }
  if (row.capabilities != null) agent.capabilities = { reports: optionalBoolean(object(row.capabilities).reports) };
  if (planActions && agent.account?.kind !== 'api_key' && agent.account?.kind !== 'gateway') {
    if (row.credentialExpired === true || row.signIn === 'expired' || row.signIn === 'required') {
      agent.planAccess = 'signIn';
    } else if (typeof row.limitsError === 'string' && row.limitsError.trim()) {
      agent.planAccess = planFailure(row.limitsError);
    } else if (agent.capabilities?.reports && usageLimitsAccountKey(agent) !== null) {
      agent.planAccess = 'signedIn';
    }
  }
  if (row.providers != null) {
    agent.providers = list(row.providers).map((value: Object | null | undefined): UsageLimitsProvider => {
      const raw = object(value);
      const provider: UsageLimitsProvider = { id: text(raw.id), name: text(raw.name) };
      if (raw.usage != null) {
        const usage = object(raw.usage);
        provider.usage = { state: text(usage.state), limits: windows(usage.limits), balances: balances(usage.balances),
          observedAt: numeric(usage.observedAt), error: optionalText(usage.error) };
      }
      return provider;
    });
  }
  if (row.resets != null) {
    const resets = object(row.resets);
    const count = numeric(resets.count);
    if (count < 0 || !Number.isInteger(count)) throw new Error('Invalid reset credit count');
    agent.resets = { count, observedAt: numeric(resets.observedAt), each: resets.each == null ? null :
      list(resets.each).map((value: Object | null | undefined): UsageLimitsCredit => {
        const credit = object(value);
        return { id: text(credit.id), until: optionalNumber(credit.until) };
      }) };
  }
  return agent;
}

interface ExternalSnapshot { readings: ExternalReading[]; updatedAt: number; }
interface ExternalLoad {
  snapshot?: ExternalSnapshot;
  timer?: ReturnType<typeof setTimeout>;
  failure?: ExternalQuotaFailure;
  pending: boolean;
  forcing: boolean;
  dirty: boolean;
  forceNext: boolean;
}
interface QuotaSource {
  key: string;
  title: string;
  state: ExternalQuotaState;
  readAt: number | null;
}
interface QuotaError { code?: string; }

function quotaState(value: string, source: boolean): ExternalQuotaState {
  if (value === 'ready' || value === 'error') return value;
  if (source && (value === 'reading' || value === 'needs_setup' || value === 'disabled')) return value;
  if (!source && value === 'stale') return value;
  throw new Error('Invalid quota state');
}

function quotaCard(host: UsageHost, source: QuotaSource, key: string): UsageExternalCard {
  return { hostId: host.id, hostName: host.name, key: host.id + '/' + key, title: source.title,
    sourceTitle: source.title, tier: null, pooled: null, state: source.state, observedAt: source.readAt,
    balances: [], limits: [] };
}

function externalSnapshot(value: Object | null, host: UsageHost): ExternalSnapshot {
  const raw = object(value);
  const sources = new Map<string, QuotaSource>();
  const seen = new Set<string>();
  const keys = new Set<string>();
  const readings: ExternalReading[] = [];
  for (const item of list(raw.sources)) {
    const row = object(item);
    const key = text(row.sourceKey);
    if (!key || sources.has(key)) throw new Error('Invalid quota source');
    const state = quotaState(text(row.state), true);
    sources.set(key, { key, title: text(row.title), readAt: optionalNumber(row.readAt),
      state: state === 'ready' && optionalText(row.error) ? 'error' : state });
  }
  for (const item of list(raw.cards)) {
    const row = object(item);
    const source = sources.get(text(row.sourceKey));
    const key = text(row.key);
    if (!source || !key || keys.has(key)) throw new Error('Invalid quota card');
    keys.add(key);
    seen.add(source.key);
    const card = quotaCard(host, source, key);
    card.title = text(row.title);
    card.tier = optionalText(row.tier);
    card.observedAt = numeric(row.observedAt);
    card.limits = windows(row.limits);
    card.balances = balances(row.balances);
    const state = quotaState(text(row.state), false);
    if (source.state === 'ready') card.state = optionalText(row.error) ? 'error' : state;
    if (row.pooled != null) {
      card.pooled = numeric(object(row.pooled).count);
      if (!Number.isInteger(card.pooled) || card.pooled < 1) throw new Error('Invalid quota pool');
    }
    const hash = optionalText(row.accountIdentityHash);
    const identity = !card.pooled && hash && /^[a-f0-9]{64}$/i.test(hash) ? hash.toLowerCase() : null;
    readings.push({ card, identity });
  }
  sources.forEach((source: QuotaSource): void => {
    if (!seen.has(source.key) && source.state !== 'ready') {
      readings.push({ card: quotaCard(host, source, 'source:' + source.key), identity: null });
    }
  });
  return { readings, updatedAt: numeric(raw.updatedAt) };
}

// Read the same host report as Usage without starting a page refresh or spending a reset.
export function reportedPlans(id: string, reply: Object | null): UsageLimitsCards {
  const host: UsageLimitsHost = { id, name: '', connected: true,
    agents: list(reply).map(value => agentStatus(value, SUBSCRIPTION_DATES)) };
  return usageLimitsCards([host]);
}

/** Snapshots survive page/filter changes, while unpair invalidates pending responses. */
export class UsageLimitsFeed {
  private accounts: ExternalQuotaAccounts = new ExternalQuotaAccounts();
  private snapshots: Map<string, LimitsSnapshot> = new Map();
  private selected: string[] = [];
  private visible: Set<string> = new Set();

  // Visibility only changes dispatch order on the next scheduled read.
  setVisible(key: string, visible: boolean): void {
    if (visible) this.visible.add(key);
    else this.visible.delete(key);
  }

  private used: Record<string, string[]> = {};
  private reads: Map<string, UsageLimitsReadState> = new Map();
  private refreshing: Promise<void> | null = null;
  private active: boolean = false;
  private generation: number = 0;
  private readonly call: (hostId: string, method: string, params: Object | null) => Promise<Object | null>;
  private readonly publish: (state: UsageLimitsFeedState) => void;
  private readonly now: () => number;
  private readonly subscriptions: boolean;
  private readonly planActions: boolean;
  private saving: Set<string> = new Set();

  constructor(call: (hostId: string, method: string, params: Object | null) => Promise<Object | null>,
    publish: (state: UsageLimitsFeedState) => void, now: () => number = Date.now,
    subscriptions: boolean = SUBSCRIPTION_DATES, planActions: boolean = false) {
    this.subscriptions = subscriptions;
    this.planActions = planActions;
    this.call = call;
    this.publish = publish;
    this.now = now;
  }

  open(hosts: UsageHost[], selected: string[] = hosts.map(host => host.id)): void {
    this.active = true;
    this.updateHosts(hosts, selected);
  }

  close(): void {
    this.active = false;
    if (this.subscriptions) this.invalidateReads();
    else this.generation++;
    for (const saved of this.snapshots.values()) this.dropExternal(saved);
    this.show();
  }

  updateHosts(hosts: UsageHost[], selected: string[] = hosts.map(host => host.id)): void {
    if (this.subscriptions && (selected.length !== this.selected.length ||
      selected.some(id => !this.selected.includes(id)) || hosts.some(host => {
        const saved = this.snapshots.get(host.id);
        return saved !== undefined && saved.host.online !== host.online;
      }))) this.invalidateReads();
    this.selected = selected.slice();
    for (const host of hosts) {
      const saved = this.snapshots.get(host.id);
      if (saved) {
        if (!host.online || !selected.includes(host.id)) this.dropExternal(saved);
        if (!host.online) {
          saved.unsupported = false;
          if (this.subscriptions) saved.askedAt = null;
        }
        saved.host = host;
      } else this.snapshots.set(host.id, { host, agents: [], events: new Map(), listing: null, requests: new Map(), askedAt: null });
    }
    for (const id of this.snapshots.keys()) if (!hosts.some(host => host.id === id)) this.forget(id);
    if (this.active) {
      for (const saved of this.snapshots.values()) {
        if (!saved.external) this.readExternal(saved, false, false);
        // Include other computers when checking the same account, without refreshing their quotas.
        if (this.subscriptions && saved.host.online && !selected.includes(saved.host.id) &&
          saved.listFailed === undefined && !saved.listing) this.ensureHostAgents(saved.host.id);
      }
    }
    if (this.active && this.subscriptions) void this.refresh(true);
    this.show();
    if (this.active && !this.subscriptions) void this.refresh(true);
  }

  private invalidateReads(): void {
    this.generation++;
    this.refreshing = null;
    for (const saved of this.snapshots.values()) {
      saved.cancelList?.();
      saved.cancelList = undefined;
      saved.listing = null;
      saved.events.clear();
      saved.requests.clear();
    }
    for (const key of this.reads.keys()) if (this.reads.get(key) === 'reading') this.reads.delete(key);
  }

  setUsed(used: Record<string, string[]>): void {
    this.used = used;
    // openUsage supplies usage records before it opens the feed. Publish only after we know the hosts.
    if (!this.subscriptions || this.active) this.show();
  }

  receive(hostId: string, message: Record<string, Object>): boolean {
    const raw = message['type'] === 'event' ? message['event'] : message;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const event = raw as Record<string, Object>;
    if (event['type'] === 'usage.externalQuotasChanged') {
      const target = this.snapshots.get(hostId);
      if (target) this.readExternal(target, false, true);
      return true;
    }
    if (event['type'] !== 'agent.status') return false;
    const saved = this.snapshots.get(hostId);
    if (!saved) return true;
    try {
      if (this.subscriptions && !saved.host.online) return true;
      const agent = agentStatus(event['status'], this.subscriptions, this.planActions);
      saved.agents = saved.agents.filter(item => item.id !== agent.id).concat([agent]);
      if (saved.listing) saved.events.set(agent.id, agent);
      this.reads.delete(this.key(hostId, agent));
      this.show();
    } catch { /* Keep the last valid snapshot when a status fails wire validation. */ }
    return true;
  }

  forget(hostId: string): void {
    const saved = this.snapshots.get(hostId);
    if (saved) {
      saved.cancelList?.();
      this.dropExternal(saved);
    }
    this.snapshots.delete(hostId);
    this.selected = this.selected.filter(id => id !== hostId);
    if (saved) for (const agent of saved.agents) this.reads.delete(this.key(hostId, agent));
    this.show();
  }

  /** Fetches `agents.list` for a connected host so composer plan-limit gauges work before Usage opens. */
  ensureHostAgents(hostId: string): void {
    const saved = this.snapshots.get(hostId);
    if (!saved || !saved.host.online || saved.listing !== null) return;
    void this.listAgents(saved);
  }

  refresh(opening: boolean = false): Promise<void> {
    if (!opening && this.active) {
      for (const saved of this.snapshots.values()) this.readExternal(saved, true, false);
      this.show();
    }
    if (this.refreshing) return this.refreshing;
    const hosts = Array.from(this.snapshots.values()).filter(saved => saved.host.online &&
      this.selected.includes(saved.host.id) && (!opening || saved.askedAt === null || this.now() - saved.askedAt >= 60000));
    if (hosts.length === 0) return Promise.resolve();
    const pending = this.readLimits(hosts, this.generation, opening);
    this.refreshing = pending;
    this.show();
    return pending;
  }

  private dropExternal(saved: LimitsSnapshot): void {
    clearTimeout(saved.external?.timer);
    saved.external = undefined;
  }

  private readExternal(saved: LimitsSnapshot, force: boolean, changed: boolean): void {
    const host = saved.host;
    if (!this.active || !host.online || !this.selected.includes(host.id) || saved.unsupported) return;
    let load = saved.external;
    if (load === undefined) {
      load = { pending: false, forcing: false, dirty: false, forceNext: false };
      saved.external = load;
    }
    if (load.pending) {
      if (changed) load.dirty = true;
      if (force && !load.forcing) load.forceNext = true;
      return;
    }
    load.pending = true;
    load.forcing = force;
    load.failure = undefined;
    void this.fetchExternal(saved, load);
    if (changed) this.show();
  }

  private async fetchExternal(saved: LimitsSnapshot, load: ExternalLoad): Promise<void> {
    const host = saved.host;
    // The generic host call has no deadline. Detach the old load before allowing a retry.
    load.timer = setTimeout((): void => {
      if (saved.external !== load) return;
      saved.external = { snapshot: load.snapshot, failure: 'timeout', pending: false,
        forcing: false, dirty: false, forceNext: false };
      if (load.dirty || load.forceNext) this.readExternal(saved, load.forceNext, false);
      this.show();
    }, 30000);
    try {
      const reply = load.forcing ? await this.call(host.id, 'usage.refreshExternalQuotas', { force: true }) :
        await this.call(host.id, 'usage.externalQuotas', null);
      if (saved.external !== load) return;
      try {
        load.snapshot = externalSnapshot(reply, host);
      } catch {
        load.failure = 'invalid';
      }
    } catch (error) {
      if (saved.external !== load) return;
      const code = (error as QuotaError | null)?.code;
      if (code === 'unknown_method' || code === 'method_not_found') {
        saved.unsupported = true;
        this.dropExternal(saved);
      } else {
        load.failure = code === 'permission_denied' || code === 'forbidden' ? 'denied' :
          code === 'timeout' ? 'timeout' : 'unavailable';
      }
    } finally {
      clearTimeout(load.timer);
      if (this.current(saved) && saved.external === load) {
        load.pending = false;
        if (load.dirty || load.forceNext) {
          const force = load.forceNext;
          load.dirty = false;
          load.forceNext = false;
          this.readExternal(saved, force, false);
        }
        this.show();
      } else if (this.current(saved) && saved.unsupported) {
        this.show();
      }
    }
  }

  private externalReadings(): ExternalReading[] {
    const readings: ExternalReading[] = [];
    for (const saved of this.snapshots.values()) {
      const load = saved.external;
      const host = saved.host;
      if (!load || !this.selected.includes(host.id)) continue;
      const rows = load.snapshot?.readings ?? [];
      if (!rows.length && (load.failure || (load.pending && !load.snapshot))) {
        const source: QuotaSource = { key: '', title: host.name, state: load.failure ? 'error' : 'reading', readAt: null };
        const card = quotaCard(host, source, 'status');
        card.failure = load.failure;
        readings.push({ card, identity: null });
      }
      for (const reading of rows) {
        const item = reading.card;
        const card: UsageExternalCard = { key: item.key, hostId: host.id, hostName: host.name,
          title: item.title, sourceTitle: item.sourceTitle, tier: item.tier, pooled: item.pooled,
          state: load.failure ? 'error' : load.pending ? 'reading' : item.state,
          observedAt: item.observedAt, limits: item.limits, balances: item.balances, failure: load.failure };
        readings.push({ card, identity: reading.identity });
      }
    }
    return readings;
  }

  private async readLimits(hosts: LimitsSnapshot[], generation: number, opening: boolean): Promise<void> {
    // Register each pending list synchronously so even an immediate status wins over its reply.
    if (!this.subscriptions) await Promise.resolve();
    try {
      await Promise.all(hosts.map(saved => this.listAgents(saved)));
      if (generation !== this.generation || (opening && !this.active)) return;
      const groups: Map<string, LimitsWay[]> = new Map();
      for (const saved of hosts) {
        if (!this.current(saved) || !saved.host.online || !this.selected.includes(saved.host.id)) continue;
        if (saved.listFailed) continue;
        for (const agent of saved.agents) {
          if (agent.registered === false || agent.disabled === true) continue;
          const account = usageLimitsAccountKey(agent);
          const shared = account !== null && ['ready', 'available'].includes(agent.state) &&
            (agent.limits.length > 0 || agent.capabilities?.reports === true);
          if (agent.providers == null && !shared && !(agent.state === 'ready' && agent.limits.length > 0)) continue;
          const key = this.key(saved.host.id, agent);
          const ways = groups.get(key) ?? [];
          ways.push({ snapshot: saved, agent });
          groups.set(key, ways);
        }
      }
      const keys = Array.from(groups.keys());
      if (this.visible.size) keys.sort((a, b) => Number(this.visible.has(b)) - Number(this.visible.has(a)));
      await Promise.all(keys.map(async (key: string): Promise<void> => {
        const ways = groups.get(key)!;
        ways.sort((a, b) => Number(b.agent.state === 'ready') - Number(a.agent.state === 'ready'));
        for (const way of ways) {
          if (generation !== this.generation) return;
          try { await this.refreshAgent(way.snapshot.host.id, way.agent.id); return; }
          catch { /* The same account may be readable on its next connected computer. */ }
        }
      }));
    } finally {
      if (generation === this.generation) for (const saved of hosts) {
        if (this.current(saved) && saved.host.online && this.selected.includes(saved.host.id)) saved.askedAt = this.now();
      }
      if (!this.subscriptions || generation === this.generation) {
        this.refreshing = null;
        this.show();
        if (this.active) void this.refresh(true);
      }
    }
  }

  /** An agent link must not resolve against the previous sign-in while a new list is on its way. */
  async waitForAgents(hostId: string): Promise<void> {
    const saved = this.snapshots.get(hostId);
    if (!this.active || !saved?.host.online || !this.selected.includes(hostId)) throw new Error('offline');
    const generation = this.generation;
    await this.listAgents(saved);
    if (!this.validRead(saved, generation) || saved.listFailed) throw new Error('List unavailable');
  }

  private async listAgents(saved: LimitsSnapshot): Promise<void> {
    if (saved.listing) return saved.listing;
    saved.events.clear();
    const pending = this.listOnce(saved, this.generation);
    saved.listing = pending;
    return pending;
  }

  private validRead(saved: LimitsSnapshot, generation: number): boolean {
    return this.current(saved) && (!this.subscriptions || (generation === this.generation && saved.host.online));
  }

  private async listOnce(saved: LimitsSnapshot, generation: number): Promise<void> {
    await Promise.resolve();
    if (!this.validRead(saved, generation)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = this.call(saved.host.id, 'agents.list', null);
      const reply = !this.subscriptions ? await request : await Promise.race([request,
        new Promise<Object | null>((_resolve, reject) => {
          saved.cancelList = (): void => reject(new Error('List unavailable'));
          timer = setTimeout(saved.cancelList, 30000);
        })]);
      if (!this.validRead(saved, generation)) return;
      const agents = list(reply).map(value => agentStatus(value, this.subscriptions, this.planActions));
      if (this.subscriptions) {
        saved.listFailed = false;
        for (const agent of agents) {
          const key = this.key(saved.host.id, agent);
          if (this.reads.get(key) === 'failed') this.reads.delete(key);
        }
      }
      saved.agents = agents.filter(agent => !saved.events.has(agent.id)).concat(Array.from(saved.events.values()));
    } catch {
      if (this.validRead(saved, generation)) {
        if (this.subscriptions) saved.listFailed = true;
        for (const agent of saved.agents) this.reads.set(this.key(saved.host.id, agent), 'failed');
      }
    } finally {
      clearTimeout(timer);
      if (this.validRead(saved, generation)) {
        saved.listing = null;
        saved.cancelList = undefined;
        saved.events.clear();
        this.show();
      }
    }
  }

  refreshAgent(hostId: string, agentId: string): Promise<void> {
    const saved = this.snapshots.get(hostId);
    if (!saved?.host.online) return Promise.reject(new Error('offline'));
    const agent = saved.agents.find(agent => agent.id === agentId);
    if (!agent && this.subscriptions) {
      const generation = this.generation;
      return this.listAgents(saved).then((): Promise<void> => {
        if (!this.validRead(saved, generation) || !saved.agents.some(item => item.id === agentId)) {
          throw new Error('Unknown agent');
        }
        return this.refreshAgent(hostId, agentId);
      });
    }
    if (!agent) return Promise.reject(new Error('Unknown agent'));
    const key = this.key(hostId, agent);
    const pending = saved.requests.get(agentId);
    if (pending) return pending;
    const request = this.refreshOne(saved, agent, key, this.generation);
    saved.requests.set(agentId, request);
    this.reads.set(key, 'reading');
    this.show();
    return request;
  }

  private async refreshOne(saved: LimitsSnapshot, agent: LimitsAgent, key: string, generation: number): Promise<void> {
    await Promise.resolve();
    try {
      if (!this.validRead(saved, generation) || !saved.host.online) throw new Error('offline');
      const params: Record<string, Object> = { agentId: agent.id };
      await this.call(saved.host.id, 'agents.refreshLimits', params);
      if (this.validRead(saved, generation)) this.reads.delete(key);
    } catch (error) {
      if (this.validRead(saved, generation)) this.reads.set(key, 'failed');
      throw error;
    } finally {
      if (this.validRead(saved, generation)) {
        saved.requests.delete(agent.id);
        this.show();
      }
    }
  }

  async spendReset(hostId: string, agentId: string, creditId: string, requestId: string): Promise<UsageLimitsSpendCode> {
    if (!this.snapshots.get(hostId)?.host.online) throw new Error('offline');
    const params: Record<string, Object> = { agentId, creditId, requestId: requestId.toLowerCase() };
    const result = object(await this.call(hostId, 'agents.spendReset', params));
    const code = text(result.code);
    if (code === 'reset' || code === 'nothing_to_reset' || code === 'no_credit' || code === 'already_redeemed') return code;
    return 'other';
  }

  /** Recheck the current sign-in on each destination just before sending its local agent id. */
  async saveSubscription(key: string, change: SubscriptionChange, write: SubscriptionWrite,
    retry?: UsageLimitsPlace[]): Promise<UsageLimitsPlace[]> {
    if (!this.subscriptions || this.saving.has(key)) throw new Error('Subscription unavailable');
    const generation = this.generation;
    const targets: UsageLimitsPlace[] = [];
    for (const saved of this.snapshots.values()) {
      const host = saved.host;
      if (!host.online) continue;
      for (const agent of saved.agents) {
        if (!canSaveSubscription(agent) || this.key(host.id, agent) !== key) continue;
        if (retry && !retry.some(place => place.hostId === host.id && place.agentId === agent.id)) continue;
        targets.push({ hostId: host.id, hostName: host.name, connected: true, agentId: agent.id,
          agentName: agent.name, harnessName: agent.harnessName ?? agent.name });
      }
    }
    // A retry still owes the edit to any paired computers that are offline.
    // Recheck their sign-in like any other destination once they reconnect.
    const failed: UsageLimitsPlace[] = (retry ?? []).filter(place =>
      this.snapshots.get(place.hostId)?.host.online === false);
    if (!targets.length && !failed.length) throw new Error('Subscription unavailable');
    this.saving.add(key);
    try {
      await Promise.all(targets.map(async (place: UsageLimitsPlace): Promise<void> => {
        const saved = this.snapshots.get(place.hostId);
        if (!saved) return;
        await this.listAgents(saved);
        const agent = saved.agents.find(item => item.id === place.agentId);
        if (!this.validRead(saved, generation) || saved.listFailed || !agent || !canSaveSubscription(agent) ||
          this.key(place.hostId, agent) !== key) {
          failed.push(place);
          return;
        }
        try {
          await write(place.hostId, place.agentId, change);
          // A void acknowledgement is not the new plan. Read again if the event hasn't arrived yet.
          if (this.validRead(saved, generation)) await this.listAgents(saved);
        } catch {
          failed.push(place);
        }
      }));
      return failed;
    } finally {
      this.saving.delete(key);
    }
  }

  private current(saved: LimitsSnapshot): boolean { return this.snapshots.get(saved.host.id) === saved; }

  private key(hostId: string, agent: LimitsAgent): string {
    const provider = agent.providers != null &&
      (!this.subscriptions || (agent.harnessId ?? agent.id.split('~')[0]) === 'opencode');
    const account = provider ? null : usageLimitsAccountKey(agent);
    return account === null ? localLimitsKey(hostId, agent) : `account:${account}`;
  }

  private show(): void {
    const hosts: UsageLimitsHost[] = Array.from(this.snapshots.values()).map((saved: LimitsSnapshot): UsageLimitsHost => ({
      id: saved.host.id, name: saved.host.name, connected: saved.host.online,
      agents: saved.agents.slice(), usedAgentIds: this.used[saved.host.id] ?? [],
    }));
    const limits = usageLimitsCards(hosts.filter(host => this.selected.includes(host.id)), hosts, this.reads, this.subscriptions);
    limits.external = this.accounts.cards(limits.cards, hosts, this.externalReadings(), this.now(), () => this.show());
    // Qualify balances before the page separates subscriptions and external sources.
    // The snapshots keep their original units when the visible computers change.
    const cards: (UsageLimitsCard | UsageExternalCard)[] = [...limits.cards, ...limits.external];
    const codes: string[] = [];
    for (const card of cards) {
      for (const balance of card.balances) codes.push(balance.currency);
    }
    const symbols = UsageFormat.qualifiedSymbols(codes);
    if (symbols.size > 0) {
      for (const card of cards) {
        card.balances = card.balances.map((b: UsageLimitsBalance): UsageLimitsBalance => ({
          label: b.label, amount: b.amount, currency: b.currency, expiresAt: b.expiresAt,
          qualifiedSymbol: symbols.get(b.currency.trim().toUpperCase()),
        }));
      }
    }
    const online = Array.from(this.snapshots.values()).filter(saved =>
      saved.host.online && this.selected.includes(saved.host.id));
    const busy = this.active && (this.subscriptions ? online.length > 0 &&
      (this.refreshing !== null || online.some(saved => saved.requests.size > 0 || saved.listing !== null)) :
      this.refreshing !== null || Array.from(this.snapshots.values()).some(saved => saved.requests.size > 0));
    const failedHosts = online.filter(saved => saved.listFailed).map(saved => saved.host.name);
    const phase: UsageLimitsPhase = online.length === 0 ? 'offline' : busy && !limits.cards.length ? 'reading' :
      failedHosts.length ? 'failed' : limits.cards.length ? 'ready' : limits.unreported.length ? 'unreported' : 'empty';
    this.publish({ hosts, limits, phase, failedHosts, busy });
  }
}
