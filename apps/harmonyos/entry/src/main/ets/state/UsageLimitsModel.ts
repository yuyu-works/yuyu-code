// Plan-card arithmetic and reset confirmation state, ported from Kettu for iOS.

import { currentCryptoPrimitives, encodeHex, utf8Encode } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AgentSubscriptionInfo } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { applySubscription, needsPlanLogin, SUBSCRIPTION_DATES } from './UsageSubscriptions';
import type { LimitsError, SubscriptionMember } from './UsageSubscriptions';

export type PlanLimitDisplayMode = 'used' | 'left';

export function resolvePlanLimitDisplayMode(raw: string | undefined | null): PlanLimitDisplayMode {
  return raw === 'left' ? 'left' : 'used';
}

export function shownPlanPercent(usedPercent: number, mode: PlanLimitDisplayMode, reached: boolean = false): number {
  const used = reached ? 100 : Math.min(100, Math.max(0, Math.round(usedPercent)));
  return mode === 'left' ? Math.max(0, 100 - used) : used;
}

export function shownPlanShare(usedPercent: number, mode: PlanLimitDisplayMode, reached: boolean = false): number {
  return shownPlanPercent(usedPercent, mode, reached) / 100;
}

export function formattedPlanPercent(usedPercent: number, mode: PlanLimitDisplayMode, reached: boolean = false): string {
  return `${shownPlanPercent(usedPercent, mode, reached)}%`;
}

export interface UsageLimitsWindow {
  amount?: Object;
  window: string;
  label: string;
  usedPercent?: number | null;
  resetsAt?: number | null;
  state: string;
  observedAt: number;
  models?: string[];
  extraUsage?: boolean;
}

export interface UsageLimitsBalance {
  label: string;
  amount: number;
  currency: string;
  qualifiedSymbol?: string;
  expiresAt?: number | null;
}

export interface UsageLimitsCredit {
  id: string;
  until?: number | null;
}

export interface UsageLimitsResets {
  count: number;
  each?: UsageLimitsCredit[] | null;
  observedAt: number;
}

export interface UsageLimitsAccount {
  id?: string;
  kind: string;
  label: string;
  email?: string | null;
  tier?: string | null;
}

export interface UsageLimitsProviderUsage {
  state: string;
  limits: UsageLimitsWindow[];
  balances: UsageLimitsBalance[];
  observedAt: number;
  error?: string | null;
}

export interface UsageLimitsProvider {
  id: string;
  name: string;
  usage?: UsageLimitsProviderUsage | null;
}

export interface UsageLimitsCapabilities {
  reports?: boolean;
}

export type PlanAccess = 'signedIn' | 'signIn' | 'verify' | 'other';

// Only retain the action a quota error calls for. A certificate can expire too.
export function planFailure(error: string): PlanAccess {
  if (/verify|verification/i.test(error)) return 'verify';
  if (/econn|enotfound|etimedout|eai_again|network|proxy|socket|timed out|timeout|fetch failed|getaddrinfo|tls|certificate/i.test(error)) {
    return 'other';
  }
  return /401|403|unauthorized|unauthenticated|sign in|sign-in|signed out|log in|login|expired|invalid_grant|credential/i.test(error)
    ? 'signIn' : 'other';
}

export interface UsageLimitsAgent {
  id: string;
  name: string;
  harnessId?: string | null;
  harnessName?: string | null;
  registered?: boolean;
  disabled?: boolean;
  account?: UsageLimitsAccount | null;
  capabilities?: UsageLimitsCapabilities | null;
  limits: UsageLimitsWindow[];
  balances?: UsageLimitsBalance[] | null;
  providers?: UsageLimitsProvider[] | null;
  resets?: UsageLimitsResets | null;
  resetsError?: string | null;
  subscription?: AgentSubscriptionInfo;
  credentialExpired?: boolean;
  officialDisabled?: boolean;
  planAccess?: PlanAccess;
  signIn?: string;
  limitsError?: LimitsError;
}

export interface UsageLimitsHost {
  id: string;
  name: string;
  connected: boolean;
  agents: UsageLimitsAgent[];
  usedAgentIds?: string[];
}

export interface UsageLimitsPlace {
  hostId: string;
  hostName: string;
  agentId: string;
  agentName: string;
  harnessName: string;
  connected: boolean;
}

export interface UsageLimitsAccountResets extends UsageLimitsResets {
  hostId: string;
  agentId: string;
  connected: boolean;
  error?: string | null;
}

export type UsageLimitsReadState = 'ready' | 'reading' | 'notYet' | 'failed';

export interface UsageLimitsCard {
  id: string;
  key: string;
  hostId: string;
  agentId: string;
  name: string;
  plan: string | null;
  tier: string | null;
  signInLabel?: string;
  email: string | null;
  limits: UsageLimitsWindow[];
  balances: UsageLimitsBalance[];
  resets: UsageLimitsAccountResets | null;
  state: UsageLimitsReadState;
  readAt: number | null;
  readOn: string | null;
  places: UsageLimitsPlace[];
  provider: boolean;
  subscription?: AgentSubscriptionInfo;
  targets?: UsageLimitsPlace[];
  stoppedPlaces?: UsageLimitsPlace[];
  loginRequired?: boolean;
  loginHosts?: string[];
  limitsError?: LimitsError;
}

export type ExternalQuotaState = 'ready' | 'reading' | 'needs_setup' | 'disabled' | 'error' | 'stale';
export type ExternalQuotaFailure = 'denied' | 'timeout' | 'invalid' | 'unavailable';

export interface UsageExternalCard {
  key: string;
  hostId: string;
  hostName: string;
  title: string;
  sourceTitle: string;
  twin?: boolean;
  tier: string | null;
  pooled: number | null;
  state: ExternalQuotaState;
  failure?: ExternalQuotaFailure;
  observedAt: number | null;
  limits: UsageLimitsWindow[];
  balances: UsageLimitsBalance[];
}

export interface ExternalReading {
  card: UsageExternalCard;
  identity: string | null;
}

export interface UsageLimitsCards {
  external?: UsageExternalCard[];
  cards: UsageLimitsCard[];
  unreported: UsageLimitsAgent[];
}

export interface UsageLimitsCardWindow {
  limit: UsageLimitsWindow;
  percent: number;
  reached: boolean;
  level: 'ok' | 'warn' | 'bad';
}

export interface UsageLimitsGroup {
  scope: string | null;
  windows: UsageLimitsCardWindow[];
}

export interface UsageLimitsFullest {
  card: UsageLimitsCard;
  title: string;
  window: UsageLimitsCardWindow;
}

/** One limit pool of a plan, by the window of it that is used the most. */
export interface UsageLimitsPool {
  /** The models or the provider the pool is for, such as "Claude/GPT"; null for the plan's own limit. */
  name: string | null;
  window: UsageLimitsCardWindow;
}

/** What a plan's limits come to in one line: a ring for each pool, and whether nothing is left. */
export interface UsageLimitsSummary {
  /** The fullest first: one, or two when the plan has independent pools. */
  pools: UsageLimitsPool[];
  /** Whether the whole plan is known to be used up, and not only one of its pools. */
  usedUp: boolean;
}

export interface UsageLimitsClosest {
  card: UsageLimitsCard;
  title: string;
  summary: UsageLimitsSummary;
}

interface UsageLimitsPoolId {
  key: string;
  name: string | null;
}

interface UsageLimitsReading {
  limits: UsageLimitsWindow[];
  balances: UsageLimitsBalance[];
  readAt: number;
  hostId: string;
}

export type UsageLimitsRefresh = (hostId: string, agentId: string) => Promise<void>;
export type UsageLimitsSpend = (hostId: string, agentId: string, creditId: string, requestId: string) => Promise<string>;

export function usageLimitsAccountKey(agent: UsageLimitsAgent): string | null {
  const account = agent.account;
  const email = account?.email?.trim().toLowerCase();
  if (account?.kind !== 'account' || !email) return null;
  const parts = [agent.harnessId ?? agent.id.split('~')[0], email, account.label, account.tier ?? ''];
  if (account.id) parts.push(account.id);
  return parts.join('\n');
}

// An unnamed account stays local to its agent. If the host knows its owner, a sign-in change
// must invalidate the open sheet even when this agent has never reported an email.
export function localLimitsKey(hostId: string, agent: UsageLimitsAgent): string {
  const local = `${hostId}/${agent.id}`;
  return agent.account?.id ? local + '\n' + agent.account.id : local;
}

export function usageLimitsPlanTier(account: UsageLimitsAccount | null | undefined): string | null {
  if (account?.kind !== 'account') return null;
  const plan = account.label.trim().split(/\s+/).slice(1).join(' ');
  if (!plan) return null;
  const extra = account.tier?.trim() ?? '';
  const max = /^(.*\b)max(?:\s+(\d+x))?$/i.exec(plan);
  const multiplier = (max?.[2] ?? extra).toLowerCase();
  if (max && ['5x', '10x', '20x'].includes(multiplier)) {
    return max[1] + (multiplier === '5x' ? 'Max' : 'Ultra');
  }
  return !extra || plan.toLowerCase().includes(extra.toLowerCase()) || /\bultra$/i.test(plan) ? plan : `${plan} ${extra}`;
}

function planTier(account: UsageLimitsAccount | null | undefined): string | null {
  return usageLimitsPlanTier(account);
}

function lastRead(limits: UsageLimitsWindow[]): number | null {
  return limits.length === 0 ? null : Math.max(...limits.map(limit => limit.observedAt));
}

function accountResets(agent: UsageLimitsAgent, host: UsageLimitsHost): UsageLimitsAccountResets | null {
  if (!agent.resets && !agent.resetsError) return null;
  return {
    count: agent.resets?.count ?? 0,
    each: agent.resets?.each?.slice().sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity)),
    observedAt: agent.resets?.observedAt ?? 0,
    error: agent.resetsError,
    hostId: host.id, agentId: agent.id, connected: host.connected,
  };
}

function usagePlace(host: UsageLimitsHost, agent: UsageLimitsAgent): UsageLimitsPlace {
  return { hostId: host.id, hostName: host.name, connected: host.connected,
    agentId: agent.id, agentName: agent.name, harnessName: agent.harnessName ?? agent.name };
}

/** Pass all hosts separately when the page filters computers, so newer readings remain authoritative. */
export function usageLimitsCards(hosts: UsageLimitsHost[], allHosts: UsageLimitsHost[] = hosts,
  reads: Map<string, UsageLimitsReadState> = new Map(), subscriptions: boolean = SUBSCRIPTION_DATES): UsageLimitsCards {
  const members = new Map<string, SubscriptionMember[]>();
  const readings = new Map<string, UsageLimitsReading>();
  for (const host of allHosts) {
    for (const agent of host.agents) {
      const key = usageLimitsAccountKey(agent);
      if (subscriptions && key !== null && agent.registered !== false && !agent.disabled) {
        const group: SubscriptionMember[] = members.get(key) ?? [];
        group.push({ place: usagePlace(host, agent), agent });
        members.set(key, group);
      }
      const readAt = lastRead(agent.limits);
      if (key !== null && readAt !== null && (readings.get(key)?.readAt ?? -Infinity) < readAt) {
        readings.set(key, { limits: agent.limits, balances: agent.balances ?? [], readAt: readAt, hostId: host.id });
      }
    }
  }
  const cards: UsageLimitsCard[] = [];
  const unreported: UsageLimitsAgent[] = [];
  for (const host of hosts) {
    for (const agent of host.agents) {
      if (agent.registered === false || agent.disabled === true) continue;
      const place = usagePlace(host, agent);
      const used = host.usedAgentIds?.includes(agent.id) === true;
      if (agent.providers && (agent.harnessId ?? agent.id.split('~')[0]) === 'opencode') {
        const before = cards.length;
        for (const provider of agent.providers) {
          const usage = provider.usage;
          if (!usage || (usage.limits.length === 0 && usage.balances.length === 0 && usage.state !== 'error')) continue;
          const id = `${agent.id}:${provider.id}`;
          cards.push({
            id: id, key: `${host.id}/${id}`, hostId: host.id, agentId: agent.id,
            name: provider.name, plan: provider.name, tier: null, email: null,
            limits: usage.limits, balances: usage.balances, resets: null,
            state: usage.state === 'error' ? 'failed' : 'ready',
            readAt: lastRead(usage.limits) ?? usage.observedAt, readOn: host.id, places: [place], provider: true,
          });
        }
        if (cards.length === before && used) unreported.push(agent);
        continue;
      }
      const accountKey = usageLimitsAccountKey(agent);
      const reading = accountKey === null ? undefined : readings.get(accountKey);
      const limits = reading?.limits ?? agent.limits;
      const balances = reading?.balances ?? agent.balances ?? [];
      const group: SubscriptionMember[] = accountKey === null ? [{ place, agent }] : members.get(accountKey) ?? [];
      const hasStatus = subscriptions && group.some(item => item.agent.subscription !== undefined ||
        needsPlanLogin(item.agent) || item.agent.limitsError !== undefined || (item.agent.resets?.count ?? 0) > 0);
      if (!hasStatus && !agent.planAccess && limits.length === 0 && balances.length === 0) {
        if (!used) continue;
        if (agent.account?.kind === 'api_key' || agent.account?.kind === 'gateway' || agent.capabilities?.reports !== true) {
          unreported.push(agent);
          continue;
        }
      }
      const id = accountKey === null ? agent.id : `account:${accountKey}`;
      const existing = accountKey === null ? undefined : cards.find(card => card.id === id);
      const resets = accountResets(agent, host);
      if (existing) {
        existing.places.push(place);
        if (resets && (!existing.resets || resets.observedAt > existing.resets.observedAt)) existing.resets = resets;
        continue;
      }
      const key = accountKey === null ? localLimitsKey(host.id, agent) : id;
      const read = reads.get(key);
      const failed = agent.planAccess !== undefined && agent.planAccess !== 'signedIn' && read !== 'reading';
      const state: UsageLimitsReadState = read === 'failed' || failed ? 'failed' :
        limits.length > 0 || balances.length > 0 ? 'ready' : read === 'reading' ? 'reading' : 'notYet';
      const tier = planTier(agent.account);
      const card: UsageLimitsCard = {
        id: id, key: key, hostId: host.id, agentId: agent.id, name: agent.name,
        plan: tier === null ? null : `${agent.account?.label.trim().split(/\s+/)[0]} ${tier}`,
        tier: tier, email: agent.account?.email ?? null, limits: limits, balances: balances,
        resets: resets, state: state, readAt: lastRead(limits), readOn: reading?.hostId ?? host.id,
        places: [place], provider: false,
      };
      if ((agent.harnessId ?? agent.id.split('~')[0]) === 'deveco' && agent.account?.kind === 'external') {
        card.signInLabel = agent.account.label.trim();
      }
      if (subscriptions) applySubscription(card, group);
      cards.push(card);
    }
  }
  return { cards: cards, unreported: unreported };
}

// Keep hashes out of the published cards. Recompute from the current selection after each async digest.
export class ExternalQuotaAccounts {
  private identities: Map<string, string> = new Map();
  private revision: number = 0;
  private identifying: boolean = false;

  private async identify(inputs: string[], revision: number, changed: () => void): Promise<void> {
    await Promise.all(inputs.map(async (input: string): Promise<void> => {
      let hash = '';
      try {
        hash = encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(input)));
      } catch { /* An unavailable digest must not hide an unrelated source. */ }
      if (this.revision === revision) this.identities.set(input, hash);
    }));
    if (this.revision === revision) {
      this.identifying = false;
      changed();
    }
  }

  cards(native: UsageLimitsCard[], hosts: UsageLimitsHost[], readings: ExternalReading[], now: number,
    changed: () => void): UsageExternalCard[] {
    const inputs = new Set<string>();
    if (readings.some(item => item.identity !== null)) {
      for (const card of native) {
        const email = card.email?.trim().toLowerCase();
        if (card.provider || !email || !email.includes('@')) continue;
        const host = hosts.find(item => item.id === card.hostId);
        const agent = host?.agents.find(item => item.id === card.agentId);
        const harness = agent?.harnessId ?? card.agentId.split('~')[0];
        const brand = harness === 'claude-code' ? 'claude' : harness;
        inputs.add('kettu:quota-account:v1\0' + brand + '\0' + email);
      }
    }
    if (inputs.size !== this.identities.size || Array.from(inputs).some(input => !this.identities.has(input))) {
      this.revision++;
      this.identities.clear();
      for (const input of inputs) this.identities.set(input, '');
      this.identifying = inputs.size > 0;
      if (this.identifying) void this.identify(Array.from(inputs), this.revision, changed);
    }
    const known = new Set<string>(this.identities.values());
    const chosen = new Map<string, UsageExternalCard>();
    const counts = new Map<string, number>();
    for (const reading of readings) {
      const card = reading.card;
      const hash = reading.identity;
      if (hash && (this.identifying || known.has(hash))) continue;
      const key = hash ?? card.key;
      const old = chosen.get(key);
      if (old) {
        const delta = quotaRank(card, now) - quotaRank(old, now);
        if (delta < 0 || (delta === 0 && (old.observedAt ?? 0) >= (card.observedAt ?? 0))) continue;
      }
      chosen.set(key, card);
    }
    const cards = Array.from(chosen.values());
    for (const card of cards) counts.set(card.title, (counts.get(card.title) ?? 0) + 1);
    for (const card of cards) card.twin = (counts.get(card.title) ?? 0) > 1;
    return cards;
  }
}

function quotaRank(card: UsageExternalCard, now: number): number {
  const usable = card.limits.some(item => item.usedPercent != null && (item.resetsAt == null || item.resetsAt > now)) ||
    card.balances.some(item => item.expiresAt == null || item.expiresAt > now);
  if (usable && card.state === 'ready') return 4;
  if (usable && card.state === 'reading') return 3;
  if (usable) return 2;
  return card.limits.some(item => item.usedPercent != null) || card.balances.length > 0 ? 1 : 0;
}

export function usageLimitsTitle(card: UsageLimitsCard, cards: UsageLimitsCard[]): string {
  if (card.provider) return card.plan ?? card.name;
  if (card.plan && cards.filter(other => other.plan === card.plan).length === 1) return card.plan;
  if (new Set(card.places.map(place => place.agentName)).size > 1 && card.email) return card.email;
  return card.name;
}

export function usageLimitsHeading(card: UsageLimitsCard, cards: UsageLimitsCard[]): string {
  if (card.provider) return card.plan ?? card.name;
  return cards.filter(other => !other.provider && other.name === card.name).length > 1 && card.email ? card.email : card.name;
}

export function usageLimitsLength(window: string): number | null {
  if (window === 'five_hour' || window === 'rolling' || window.startsWith('five_hour_')) return 18000000;
  if (window === 'seven_day' || window === 'weekly' || window.startsWith('seven_day_')) return 604800000;
  if (window === 'daily') return 86400000;
  if (window === 'monthly') return 2592000000;
  if (window === 'annual') return 31536000000;
  const match = /^(\d+(?:\.\d+)?)_(minute|hour|day)$/.exec(window);
  if (!match) return null;
  const unit = match[2] === 'minute' ? 60000 : match[2] === 'hour' ? 3600000 : 86400000;
  return Number(match[1]) * unit;
}

export function usageLimitsScope(limit: UsageLimitsWindow): string | null {
  const match = /^(?:seven_day|five_hour)_(.+)$/.exec(limit.window);
  if (!match) return null;
  const parts = limit.label.split(' · ');
  const scope = (parts.length > 1 ? parts.slice(1).join(' · ') : match[1].replace(/_/g, ' '))
    .replace(/ models$/i, '').replace(/\s+\d+(?:\.\d+)*$/, '');
  return scope.charAt(0).toUpperCase() + scope.slice(1);
}

export function usageLimitsWindows(limits: UsageLimitsWindow[], now: number): UsageLimitsCardWindow[] {
  return limits.filter(limit => limit.usedPercent !== null && limit.usedPercent !== undefined)
    .slice().sort((a, b) => {
      const length = (usageLimitsLength(b.window) ?? -1) - (usageLimitsLength(a.window) ?? -1);
      return length || Number(usageLimitsScope(a) !== null) - Number(usageLimitsScope(b) !== null);
    }).map(limit => {
      const stale = limit.resetsAt !== null && limit.resetsAt !== undefined && limit.resetsAt <= now;
      const percent = stale ? 0 : Math.round(limit.usedPercent ?? 0);
      const reached = limit.extraUsage !== true && !stale &&
        (limit.state === 'reached' || percent >= 100);
      const level: 'ok' | 'warn' | 'bad' = stale ? 'ok' : limit.state === 'reached' || percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : 'ok';
      const result: UsageLimitsCardWindow = { limit: limit, percent: percent, reached: reached, level: level };
      return result;
    });
}

export function usageLimitsGroups(limits: UsageLimitsWindow[], now: number): UsageLimitsGroup[] {
  const windows = usageLimitsWindows(limits, now);
  const ordered = windows.filter(window => usageLimitsScope(window.limit) === null)
    .concat(windows.filter(window => usageLimitsScope(window.limit) !== null));
  const groups: UsageLimitsGroup[] = [];
  for (const window of ordered) {
    const scope = usageLimitsScope(window.limit);
    const found = groups.find(group => group.scope === scope);
    if (found) found.windows.push(window);
    else groups.push({ scope: scope, windows: [window] });
  }
  return groups;
}

export function usageLimitsWide(card: UsageLimitsCard, now: number): boolean {
  return usageLimitsGroups(card.limits, now).some(group => group.scope !== null && group.windows.length > 1);
}

export function usageLimitsIsExtraUsage(limit: UsageLimitsWindow): boolean {
  const colon = limit.window.indexOf(':');
  const own = colon >= 0 ? limit.window.slice(colon + 1) : limit.window;
  return own === 'overage';
}

export function usageLimitsLeadWindows(limits: UsageLimitsWindow[], now: number): UsageLimitsCardWindow[] {
  const groups = usageLimitsGroups(limits.filter(limit => !usageLimitsIsExtraUsage(limit)), now);
  if (groups.length > 0 && groups[0].windows.length > 0) {
    const primary = groups[0];
    if (primary.scope === null) {
      const wholePlan = primary.windows.filter(
        (window: UsageLimitsCardWindow): boolean => usageLimitsMatchingScope(window.limit) === null,
      );
      if (wholePlan.length > 0) return wholePlan;
    }
    return primary.windows;
  }
  return usageLimitsWindows(limits, now);
}

export function usageLimitsPickTightest(windows: UsageLimitsCardWindow[]): UsageLimitsCardWindow | null {
  if (windows.length === 0) return null;
  let best = windows[0];
  for (let i = 1; i < windows.length; i++) {
    const candidate = windows[i];
    if (candidate.reached !== best.reached ? candidate.reached : candidate.percent > best.percent) {
      best = candidate;
    }
  }
  return best;
}

/** The fullest window in the primary group, a reached window first; falls back to all windows. */
export function usageLimitsLeadTightest(limits: UsageLimitsWindow[], now: number): UsageLimitsCardWindow | null {
  return usageLimitsPickTightest(usageLimitsLeadWindows(limits, now));
}

export function usageLimitsFullest(cards: UsageLimitsCard[], now: number): UsageLimitsFullest | null {
  const candidates: UsageLimitsFullest[] = [];
  for (const card of cards) {
    const title = usageLimitsTitle(card, cards);
    for (const window of usageLimitsLeadWindows(card.limits, now)) {
      candidates.push({ card: card, title: title, window: window });
    }
  }
  const weekly = candidates.filter(item => usageLimitsLength(item.window.limit.window) === 604800000);
  const choices = weekly.length > 0 ? weekly : candidates;
  choices.sort((a, b) => Number(b.window.reached) - Number(a.window.reached) || b.window.percent - a.window.percent);
  return choices[0] ?? null;
}

const PLAN_POOL_KEY = '';
const MAX_POOLS = 2;

/** The pool a window counts for; the plan's own windows share the pool without a name. */
function usageLimitsPoolId(limit: UsageLimitsWindow): UsageLimitsPoolId {
  const scope = usageLimitsScope(limit);
  if (scope === null && (isWholePlanLength(limit.window) || usageLimitsLength(limit.window) !== null)) {
    return { key: PLAN_POOL_KEY, name: null };
  }
  const named = scope ?? usageLimitsMatchingScope(limit)?.replace(/\s+models?$/i, '') ?? null;
  // An agent with several providers sends each one's windows as `<provider>:<window>`.
  const colon = limit.window.indexOf(':');
  const provider = colon > 0 ? limit.window.substring(0, colon) : null;
  // Without a scope or a provider a window, such as extra usage, is counted on its own.
  const name = named ?? (provider !== null ? limit.label.split(' · ')[0] : limit.label);
  const key = `${provider ?? ''}:${named ?? (provider !== null ? '' : limit.window)}`;
  return { key: key.toLowerCase(), name: name.replace(/\s+and\s+/gi, '/') };
}

function fullerWindow(a: UsageLimitsCardWindow, b: UsageLimitsCardWindow): number {
  return Number(b.reached) - Number(a.reached) || b.percent - a.percent;
}

/**
 * Sums a plan up by its pools. When the plan has a limit of its own, that one decides whether it is
 * used up, and a model's narrower limit is only named. When it has none, its pools are independent:
 * it is used up once every one of them is known to be, so a pool without a reading keeps it open.
 * Null without any reading. The rule and its cases (`plan-pools.json`) are the Android app's.
 */
export function usageLimitsSummary(limits: UsageLimitsWindow[], now: number): UsageLimitsSummary | null {
  const all: UsageLimitsPoolId[] = [];
  for (const limit of limits) {
    const id = usageLimitsPoolId(limit);
    if (!all.some((other: UsageLimitsPoolId): boolean => other.key === id.key)) all.push(id);
  }
  const windows = usageLimitsWindows(limits, now);
  // Kept in upstream order, which decides between pools that are as full.
  const pools: UsageLimitsPool[] = [];
  for (const id of all) {
    const own = windows
      .filter((window: UsageLimitsCardWindow): boolean => usageLimitsPoolId(window.limit).key === id.key)
      .sort(fullerWindow);
    if (own.length > 0) pools.push({ name: id.name, window: own[0] });
  }
  pools.sort((a: UsageLimitsPool, b: UsageLimitsPool): number => fullerWindow(a.window, b.window));
  if (pools.length === 0) return null;
  if (all.some((id: UsageLimitsPoolId): boolean => id.key === PLAN_POOL_KEY)) {
    const plan = pools.find((pool: UsageLimitsPool): boolean => pool.name === null && pool.window.reached);
    return { pools: [plan ?? pools[0]], usedUp: plan !== undefined };
  }
  if (all.length === 1) {
    // A model's pool may be one of several, the others not reported; a lone window is the plan.
    const scoped = limits.some((limit: UsageLimitsWindow): boolean =>
      usageLimitsScope(limit) !== null || usageLimitsMatchingScope(limit) !== null);
    return {
      pools: [{ name: scoped ? pools[0].name : null, window: pools[0].window }],
      usedUp: !scoped && pools[0].window.reached,
    };
  }
  return {
    pools: pools.slice(0, MAX_POOLS),
    usedUp: pools.length === all.length && pools.every((pool: UsageLimitsPool): boolean => pool.window.reached),
  };
}

/** The plan closest to its limit: one that is used up, then the one with the fullest pool. */
export function usageLimitsClosest(cards: UsageLimitsCard[], now: number): UsageLimitsClosest | null {
  let best: UsageLimitsClosest | null = null;
  for (const card of cards) {
    const summary = usageLimitsSummary(card.limits, now);
    if (summary === null) continue;
    if (best === null || (Number(summary.usedUp) - Number(best.summary.usedUp) ||
      fullerWindow(best.summary.pools[0].window, summary.pools[0].window)) > 0) {
      best = { card: card, title: usageLimitsTitle(card, cards), summary: summary };
    }
  }
  return best;
}

export interface UsageLimitsModelOptionChoice {
  value: string;
  name: string;
  description?: string;
  modelId?: string;
}

export interface UsageLimitsModelOption {
  value: string | boolean;
  choices: UsageLimitsModelOptionChoice[];
}

export interface UsageLimitsAgentReading {
  agent: UsageLimitsAgent | null;
  limits: UsageLimitsWindow[];
}

type PlanModelFamily = 'gemini' | 'claude' | 'gpt';

interface AnalyzedPlanLimit {
  limit: UsageLimitsWindow;
  isGrouped: boolean;
  isScoped: boolean;
  exactModel: boolean;
  exactScope: boolean;
  familyPool: boolean;
  sameFamily: boolean;
  disjointFamily: boolean;
}

const WHOLE_PLAN_LENGTHS: Set<string> = new Set([
  'five_hour', 'rolling', 'seven_day', 'weekly', 'daily', '1_day', 'monthly', 'annual',
]);

const EFFORT_WORDS: Set<string> = new Set([
  'low', 'medium', 'high', 'xhigh', 'minimal', 'max', 'thinking',
]);

const ORCHESTRATOR_CODENAMES: string[] = ['neon', 'carbon', 'argon', 'hydrogen'];

function pureFamilyForBranch(word: string): PlanModelFamily | null {
  switch (word) {
    case 'gemini': return 'gemini';
    case 'claude': return 'claude';
    case 'gpt':
    case 'chatgpt':
    case 'openai': return 'gpt';
    default: return null;
  }
}

function isWholePlanLength(id: string): boolean {
  return WHOLE_PLAN_LENGTHS.has(id) || /^\d+_(?:minute|hour|day)$/.test(id);
}

/**
 * The model, model group, or pool scope parsed from `window` and `label` in 1:1 parity with
 * iOS `PlanLimit.matchingScope` and desktop `windowParts(limit).scope`; null for whole-plan windows.
 */
export function usageLimitsMatchingScope(limit: UsageLimitsWindow): string | null {
  const separator = ' · ';
  let id = limit.window;
  let currentLabel = limit.label;
  const colon = id.indexOf(':');
  if (colon >= 0) {
    id = id.substring(colon + 1);
    const split = currentLabel.indexOf(separator);
    if (split >= 0) {
      currentLabel = currentLabel.substring(split + separator.length);
    }
  }
  const dot = currentLabel.indexOf(separator);
  const named = dot >= 0 ? currentLabel.substring(dot + separator.length) : null;

  if (isWholePlanLength(id)) return null;

  const led = /^(?:five_hour|seven_day)_/.exec(id);
  if (led !== null) {
    if (named !== null) return named;
    const labelMatch = /^(?:Weekly|5-hour) (.+)$/.exec(currentLabel);
    if (labelMatch !== null) return labelMatch[1];
    const suffix = id.substring(led[0].length);
    return suffix
      .split('_')
      .filter((word: string): boolean => word.length > 0)
      .map((word: string): string => word.charAt(0).toUpperCase() + word.substring(1))
      .join(' ');
  }

  if (named !== null) {
    const ending = /_(five_hour|seven_day|monthly|annual|budget|usage|unlimited|\d+_(?:minute|hour|day))$/.exec(id);
    if (ending !== null) {
      const suffix: string = ending[1];
      if (isWholePlanLength(suffix) || suffix === 'budget' || suffix === 'usage' || suffix === 'unlimited') {
        return named;
      }
    }
  }
  return null;
}

export function usageLimitsModelKey(limit: UsageLimitsWindow): string | null {
  const match = /^(?:seven_day|five_hour)_(.+)$/.exec(limit.window);
  return match ? match[1] : null;
}

function normalizeVersion(text: string): string {
  return text.replace(/(\d+)\.0(?=$|[^0-9])/g, '$1');
}

function wordList(texts: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of texts) {
    if (raw === null || raw === undefined || raw.length === 0) continue;
    const parts = normalizeVersion(raw).toLowerCase().split(/[^a-z0-9]+/);
    for (const part of parts) {
      if (part.length > 0) out.push(part);
    }
  }
  return out;
}

function wordSet(texts: (string | null | undefined)[]): Set<string> {
  return new Set<string>(wordList(texts));
}

function stripEffortTokens(tokens: string[]): string[] {
  let end = tokens.length;
  while (end > 0 && EFFORT_WORDS.has(tokens[end - 1])) {
    end--;
  }
  if (end === 0 || end === tokens.length) return tokens;
  const core = tokens.slice(0, end);
  return core.some((word: string): boolean => !/^\d+$/.test(word)) ? core : tokens;
}

function stripEffortValue(value: string): string {
  return value
    .replace(/(?:\s*\(\s*(?:low|medium|high|xhigh|minimal|max|thinking)\s*\)|[-_\s]+(?:low|medium|high|xhigh|minimal|max|thinking))+$/i, '')
    .trim();
}

function matchesModelName(own: Set<string>, name: string): boolean {
  const tokens = wordList([name]);
  if (tokens.length === 0) return false;
  if (tokens.every((token: string): boolean => own.has(token))) return true;
  const core = stripEffortTokens(tokens);
  return core.length < tokens.length && core.every((token: string): boolean => own.has(token));
}

function modelFamilies(tokens: Set<string>): Set<PlanModelFamily> {
  const families = new Set<PlanModelFamily>();
  if (tokens.has('gemini') ||
    (tokens.has('orchestrator') && ORCHESTRATOR_CODENAMES.some((code: string): boolean => tokens.has(code)))) {
    families.add('gemini');
  }
  if (tokens.has('claude') || tokens.has('opus') || tokens.has('sonnet') ||
    tokens.has('haiku') || tokens.has('fable')) {
    families.add('claude');
  }
  let hasGpt = tokens.has('gpt') || tokens.has('chatgpt') || tokens.has('openai') ||
    tokens.has('codex') || tokens.has('o1') || tokens.has('o3') || tokens.has('o4');
  if (!hasGpt) {
    tokens.forEach((word: string): void => {
      if (/^gpt\d/.test(word)) hasGpt = true;
    });
  }
  if (hasGpt) {
    families.add('gpt');
  }
  return families;
}

function hasFamilyOverlap(a: Set<PlanModelFamily>, b: Set<PlanModelFamily>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let overlap = false;
  a.forEach((item: PlanModelFamily): void => {
    if (b.has(item)) overlap = true;
  });
  return overlap;
}

function scopeBranches(scope: string): string[][] {
  const stripped = scope.replace(/\s+models?$/i, '');
  const parts = stripped.split(/\s*(?:,|\/|&|\band\b|\bor\b)\s*/i);
  const branches: string[][] = [];
  for (const part of parts) {
    const cleaned = part.replace(/\s+models?$/i, '');
    const tokens = wordList([cleaned]);
    if (tokens.length > 0) branches.push(tokens);
  }
  return branches;
}

function familyPoolFamilies(branches: string[][]): Set<PlanModelFamily> {
  const families = new Set<PlanModelFamily>();
  for (const branch of branches) {
    if (branch.length !== 1) continue;
    const family = pureFamilyForBranch(branch[0]);
    if (family !== null) families.add(family);
  }
  return families;
}

function matchesScopeBranches(own: Set<string>, branches: string[][]): boolean {
  return branches.some((branch: string[]): boolean =>
    branch.length > 0 && branch.every((token: string): boolean => own.has(token)));
}

/**
 * Windows that hold back a session on the selected model option (1:1 port of iOS `[PlanLimit].holding`).
 * Model-pool windows match by explicit model list, scope branch, or model family, and never
 * fall back across disjoint model families.
 */
export function usageLimitsHolding(limits: UsageLimitsWindow[], option: UsageLimitsModelOption | undefined): UsageLimitsWindow[] {
  if (!option || typeof option.value !== 'string') return limits;
  const rawValue = option.value.trim();
  if (rawValue.length === 0) return limits;

  const choices = option.choices ?? [];
  const baseValue = stripEffortValue(rawValue).toLowerCase();
  const current = choices.find((choice: UsageLimitsModelOptionChoice): boolean => choice.value === rawValue)
    ?? choices.find((choice: UsageLimitsModelOptionChoice): boolean => choice.modelId === rawValue)
    ?? choices.find((choice: UsageLimitsModelOptionChoice): boolean =>
      choice.value.toLowerCase() === baseValue || choice.modelId?.toLowerCase() === baseValue);

  const knownTexts: (string | null | undefined)[] = [rawValue];
  for (const choice of choices) {
    knownTexts.push(choice.value, choice.name, choice.modelId);
  }
  const known = wordSet(knownTexts);

  const ownIdentity = current !== undefined
    ? wordSet([rawValue, current.value, current.name, current.modelId])
    : wordSet([rawValue]);
  const own = modelFamilies(ownIdentity).size === 0 && current?.description !== undefined && current.description.length > 0
    ? wordSet([rawValue, current.value, current.name, current.modelId, current.description])
    : ownIdentity;
  const ownFamilies = modelFamilies(own);

  const analyzed: AnalyzedPlanLimit[] = limits.map((limit: UsageLimitsWindow): AnalyzedPlanLimit => {
    const listed: string[] = (limit.models ?? [])
      .map((item: string): string => item.trim())
      .filter((item: string): boolean => item.length > 0);
    const scope = usageLimitsMatchingScope(limit);
    const branches = scope !== null ? scopeBranches(scope) : [];
    const familyTokens: (string | null | undefined)[] = [];
    for (const item of listed) familyTokens.push(item);
    familyTokens.push(scope);
    const families = modelFamilies(wordSet(familyTokens));
    const poolFamilies = familyPoolFamilies(branches);
    const scopeKnown = branches.length > 0 && branches.some((branch: string[]): boolean =>
      branch.every((token: string): boolean => known.has(token)));
    const isGrouped = listed.length > 0;
    const isScoped = isGrouped || (scope !== null && (families.size > 0 || scopeKnown));
    const exactModel = isGrouped && listed.some((name: string): boolean => matchesModelName(own, name));
    const exactScope = branches.length > 0 && matchesScopeBranches(own, branches);
    const familyPool = hasFamilyOverlap(ownFamilies, poolFamilies);
    const sameFamily = hasFamilyOverlap(ownFamilies, families);
    const disjointFamily = ownFamilies.size > 0 && families.size > 0 && !sameFamily;
    return {
      limit, isGrouped, isScoped, exactModel, exactScope, familyPool, sameFamily, disjointFamily,
    };
  });

  const hasExactGroupedModel = analyzed.some((entry: AnalyzedPlanLimit): boolean => entry.isGrouped && entry.exactModel);
  const hasExactGroupedScope = !hasExactGroupedModel &&
    analyzed.some((entry: AnalyzedPlanLimit): boolean => entry.isGrouped && entry.exactScope);
  const hasFamilyGrouped = !hasExactGroupedModel && !hasExactGroupedScope &&
    analyzed.some((entry: AnalyzedPlanLimit): boolean => entry.isGrouped && (entry.familyPool || entry.sameFamily));

  const out: UsageLimitsWindow[] = [];
  for (const entry of analyzed) {
    if (!entry.isScoped) {
      out.push(entry.limit);
      continue;
    }
    if (entry.isGrouped) {
      if (hasExactGroupedModel) {
        if (entry.exactModel) out.push(entry.limit);
      } else if (hasExactGroupedScope) {
        if (entry.exactScope) out.push(entry.limit);
      } else if (hasFamilyGrouped) {
        if (entry.familyPool || entry.sameFamily) out.push(entry.limit);
      } else if (!entry.disjointFamily && ownFamilies.size === 0) {
        out.push(entry.limit);
      }
      continue;
    }
    if (entry.exactScope || entry.familyPool) {
      out.push(entry.limit);
    }
  }
  return out;
}

/** The fullest window, a reached window first (1:1 port of iOS `[PlanLimit].tightest`). */
export function usageLimitsTightest(limits: UsageLimitsWindow[], now: number): UsageLimitsCardWindow | null {
  return usageLimitsPickTightest(usageLimitsWindows(limits, now));
}

/**
 * Resolves the agent and its newest account-scoped plan limits across all known hosts
 * (1:1 port of iOS `PlanReadings.limits(of:)`). Returns empty limits when the agent does not report limits.
 */
export function usageLimitsForAgent(hosts: UsageLimitsHost[], hostId: string, agentId: string): UsageLimitsAgentReading {
  const host = hosts.find(item => item.id === hostId);
  const agent = host?.agents.find(item => item.id === agentId) ?? null;
  if (!agent) return { agent: null, limits: [] };
  const key = usageLimitsAccountKey(agent);
  if (key === null) return { agent, limits: agent.limits };
  let bestLimits = agent.limits;
  let bestReadAt = lastRead(agent.limits) ?? -Infinity;
  for (const candidateHost of hosts) {
    for (const candidate of candidateHost.agents) {
      if (usageLimitsAccountKey(candidate) !== key) continue;
      const readAt = lastRead(candidate.limits);
      if (readAt !== null && readAt > bestReadAt) {
        bestReadAt = readAt;
        bestLimits = candidate.limits;
      }
    }
  }
  return { agent, limits: bestLimits };
}

export function usageLimitsBalanceOnly(card: UsageLimitsCard): boolean {
  return card.limits.length === 0 && card.balances.length > 0 && card.state !== 'failed';
}

export function usageLimitsSpendable(resets: UsageLimitsAccountResets | null, now: number = Date.now()): boolean {
  return resets !== null && resets.count > 0 && resets.each?.some(credit => (credit.until ?? Infinity) > now) === true;
}

export async function refreshUsageLimits(card: UsageLimitsCard, refresh: UsageLimitsRefresh): Promise<boolean> {
  if (card.stoppedPlaces?.length) {
    // Stops are recorded per agent. Another machine's successful read cannot clear them.
    let checked = true;
    for (const place of card.stoppedPlaces) {
      if (!place.connected) {
        checked = false;
        continue;
      }
      try { await refresh(place.hostId, place.agentId); }
      catch { checked = false; }
    }
    return checked;
  }
  const places = card.places.filter(place => place.connected).slice()
    .sort((a, b) => Number(b.hostId === card.hostId) - Number(a.hostId === card.hostId));
  for (const place of places) {
    try {
      await refresh(place.hostId, place.agentId);
      return true;
    } catch {
      // An account may still be readable on another connected computer.
    }
  }
  return false;
}

/** One confirmation owns one idempotency key per credit, including after a lost response. */
export class UsageLimitsResetRequest {
  creditId: string = '';
  requestId: string = '';
  spending: boolean = false;
  completed: boolean = false;
  private readonly requestIds: Map<string, string> = new Map();

  select(creditId: string, newId: () => string): void {
    if (this.spending || this.completed || this.creditId === creditId) return;
    const requestId = this.requestIds.get(creditId) ?? newId().toLowerCase();
    this.requestIds.set(creditId, requestId);
    this.creditId = creditId;
    this.requestId = requestId;
  }

  async spend(resets: UsageLimitsAccountResets, send: UsageLimitsSpend): Promise<string> {
    if (this.spending || this.completed) return 'pending';
    if (!resets.connected) throw new Error('offline');
    if (!this.requestId || resets.count <= 0 || !resets.each?.some(credit => credit.id === this.creditId)) return 'no_credit';
    // An expired credit may have been accepted before a reply was lost; the host resolves the retry.
    this.spending = true;
    try {
      const code = await send(resets.hostId, resets.agentId, this.creditId, this.requestId);
      this.completed = code === 'reset';
      return code;
    } finally {
      this.spending = false;
    }
  }
}
