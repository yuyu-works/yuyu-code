import { ExternalQuotaAccounts, usageLimitsAccountKey, usageLimitsCards } from './UsageLimitsModel';
import type { ExternalQuotaState, ExternalQuotaFailure, ExternalReading, UsageExternalCard } from './UsageLimitsModel';
import type { UsageLimitsAgent, UsageLimitsBalance, UsageLimitsCards, UsageLimitsCredit, UsageLimitsHost,
  UsageLimitsProvider, UsageLimitsReadState, UsageLimitsWindow } from './UsageLimitsModel';
import type { UsageHost } from './UsageTypes';

export type UsageLimitsSpendCode = 'reset' | 'nothing_to_reset' | 'no_credit' | 'already_redeemed' | 'other';

export interface UsageLimitsFeedState {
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
      extraUsage: optionalBoolean(row.extraUsage) };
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
function agentStatus(value: Object | null | undefined): LimitsAgent {
  const row = object(value);
  const agent: LimitsAgent = { id: text(row.id), name: text(row.name), state: text(row.state),
    limits: windows(row.limits ?? []), balances: balances(row.balances ?? []),
    harnessId: optionalText(row.harnessId), harnessName: optionalText(row.harnessName),
    registered: optionalBoolean(row.registered), disabled: optionalBoolean(row.disabled),
    resetsError: optionalText(row.resetsError) };
  if (row.account != null) {
    const account = object(row.account);
    agent.account = { kind: text(account.kind), label: text(account.label),
      email: optionalText(account.email), tier: optionalText(account.tier) };
  }
  if (row.capabilities != null) agent.capabilities = { reports: optionalBoolean(object(row.capabilities).reports) };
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

/** Snapshots survive page/filter changes, while unpair invalidates pending responses. */
export class UsageLimitsFeed {
  private accounts: ExternalQuotaAccounts = new ExternalQuotaAccounts();
  private snapshots: Map<string, LimitsSnapshot> = new Map();
  private selected: string[] = [];
  private used: Record<string, string[]> = {};
  private reads: Map<string, UsageLimitsReadState> = new Map();
  private refreshing: Promise<void> | null = null;
  private active: boolean = false;
  private generation: number = 0;
  private readonly call: (hostId: string, method: string, params: Object | null) => Promise<Object | null>;
  private readonly publish: (state: UsageLimitsFeedState) => void;
  private readonly now: () => number;

  constructor(call: (hostId: string, method: string, params: Object | null) => Promise<Object | null>,
    publish: (state: UsageLimitsFeedState) => void, now: () => number = Date.now) {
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
    this.generation++;
    for (const saved of this.snapshots.values()) this.dropExternal(saved);
    this.show();
  }

  updateHosts(hosts: UsageHost[], selected: string[] = hosts.map(host => host.id)): void {
    this.selected = selected.slice();
    for (const host of hosts) {
      const saved = this.snapshots.get(host.id);
      if (saved) {
        if (!host.online || !selected.includes(host.id)) this.dropExternal(saved);
        if (!host.online) saved.unsupported = false;
        saved.host = host;
      } else this.snapshots.set(host.id, { host, agents: [], events: new Map(), listing: null, requests: new Map(), askedAt: null });
    }
    for (const id of this.snapshots.keys()) if (!hosts.some(host => host.id === id)) this.forget(id);
    if (this.active) {
      for (const saved of this.snapshots.values()) {
        if (!saved.external) this.readExternal(saved, false, false);
      }
    }
    this.show();
    if (this.active) void this.refresh(true);
  }

  setUsed(used: Record<string, string[]>): void { this.used = used; this.show(); }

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
      const agent = agentStatus(event['status']);
      saved.agents = saved.agents.filter(item => item.id !== agent.id).concat([agent]);
      if (saved.listing) saved.events.set(agent.id, agent);
      this.reads.delete(this.key(hostId, agent));
      this.show();
    } catch { /* Keep the last valid snapshot when a status fails wire validation. */ }
    return true;
  }

  forget(hostId: string): void {
    const saved = this.snapshots.get(hostId);
    if (saved) this.dropExternal(saved);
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
    await Promise.resolve();
    try {
      await Promise.all(hosts.map(saved => this.listAgents(saved)));
      if (generation !== this.generation || (opening && !this.active)) return;
      const groups: Map<string, LimitsWay[]> = new Map();
      for (const saved of hosts) {
        if (!this.current(saved) || !saved.host.online || !this.selected.includes(saved.host.id)) continue;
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
      await Promise.all(Array.from(groups.values()).map(async (ways: LimitsWay[]): Promise<void> => {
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
      this.refreshing = null;
      this.show();
      if (this.active) void this.refresh(true);
    }
  }

  private async listAgents(saved: LimitsSnapshot): Promise<void> {
    if (saved.listing) return saved.listing;
    const pending = this.listOnce(saved);
    saved.listing = pending;
    return pending;
  }

  private async listOnce(saved: LimitsSnapshot): Promise<void> {
    await Promise.resolve();
    saved.events.clear();
    try {
      const agents = list(await this.call(saved.host.id, 'agents.list', null)).map(agentStatus);
      if (this.current(saved)) {
        saved.agents = agents.filter(agent => !saved.events.has(agent.id)).concat(Array.from(saved.events.values()));
      }
    } catch {
      if (this.current(saved)) for (const agent of saved.agents) this.reads.set(this.key(saved.host.id, agent), 'failed');
    } finally {
      saved.listing = null;
      saved.events.clear();
      this.show();
    }
  }

  refreshAgent(hostId: string, agentId: string): Promise<void> {
    const saved = this.snapshots.get(hostId);
    if (!saved?.host.online) return Promise.reject(new Error('offline'));
    const agent = saved.agents.find(agent => agent.id === agentId);
    if (!agent) return Promise.reject(new Error('Unknown agent'));
    const key = this.key(hostId, agent);
    const pending = saved.requests.get(agentId);
    if (pending) return pending;
    const request = this.refreshOne(saved, agent, key);
    saved.requests.set(agentId, request);
    this.reads.set(key, 'reading');
    this.show();
    return request;
  }

  private async refreshOne(saved: LimitsSnapshot, agent: LimitsAgent, key: string): Promise<void> {
    await Promise.resolve();
    try {
      if (!this.current(saved) || !saved.host.online) throw new Error('offline');
      const params: Record<string, Object> = { agentId: agent.id };
      await this.call(saved.host.id, 'agents.refreshLimits', params);
      if (this.current(saved)) this.reads.delete(key);
    } catch (error) {
      if (this.current(saved)) this.reads.set(key, 'failed');
      throw error;
    } finally {
      saved.requests.delete(agent.id);
      this.show();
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

  private current(saved: LimitsSnapshot): boolean { return this.snapshots.get(saved.host.id) === saved; }

  private key(hostId: string, agent: LimitsAgent): string {
    const account = agent.providers == null ? usageLimitsAccountKey(agent) : null;
    return account === null ? `${hostId}/${agent.id}` : `account:${account}`;
  }

  private show(): void {
    const hosts: UsageLimitsHost[] = Array.from(this.snapshots.values()).map((saved: LimitsSnapshot): UsageLimitsHost => ({
      id: saved.host.id, name: saved.host.name, connected: saved.host.online,
      agents: saved.agents.slice(), usedAgentIds: this.used[saved.host.id] ?? [],
    }));
    const limits = usageLimitsCards(hosts.filter(host => this.selected.includes(host.id)), hosts, this.reads);
    limits.external = this.accounts.cards(limits.cards, hosts, this.externalReadings(), this.now(), () => this.show());
    this.publish({ hosts, limits,
      busy: this.active && (this.refreshing !== null || Array.from(this.snapshots.values()).some(saved => saved.requests.size > 0)) });
  }
}
