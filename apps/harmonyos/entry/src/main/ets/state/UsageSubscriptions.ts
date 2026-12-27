import type { AgentSubscriptionInfo } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { UsageLimitsAgent, UsageLimitsCard, UsageLimitsPlace } from './UsageLimitsModel';

export const SUBSCRIPTION_DATES = false;

export interface SubscriptionChange {
  day?: string | null;
  renews?: boolean | null;
}

export type SaveSubscription = (key: string, change: SubscriptionChange,
  retry?: UsageLimitsPlace[]) => Promise<UsageLimitsPlace[]>;
export type SubscriptionWrite = (hostId: string, agentId: string, change: SubscriptionChange) => Promise<void>;
export type LimitsError = 'timeout' | 'offline' | 'denied' | 'other';
export type SubscriptionRisk = 'stopped' | 'login' | 'soon' | 'other';

export function limitsReason(error: string): LimitsError {
  if (/timeout|timed out/i.test(error)) return 'timeout';
  if (/offline|network/i.test(error)) return 'offline';
  if (/403|denied/i.test(error)) return 'denied';
  return 'other';
}

// Host days are calendar labels. Only differences between days use UTC.
export function validSubscriptionDay(day: string): boolean {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parts = day.split('-').map(Number);
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).toISOString().slice(0, 10) === day;
}

export function localSubscriptionDay(date: Date): string {
  return date.getFullYear().toString().padStart(4, '0') + '-' +
    (date.getMonth() + 1).toString().padStart(2, '0') + '-' + date.getDate().toString().padStart(2, '0');
}

export function subscriptionDays(day: string, now: number): number {
  const today = new Date(now);
  const parts = day.split('-').map(Number);
  return (Date.UTC(parts[0], parts[1] - 1, parts[2]) -
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000;
}

export function subscriptionRisk(card: UsageLimitsCard, now: number): SubscriptionRisk {
  const plan = card.subscription;
  if (plan?.stoppedAt !== undefined) return 'stopped';
  if (card.loginRequired) return 'login';
  if (plan?.date && !plan.renews) {
    const days = subscriptionDays(plan.date.day, now);
    if (days >= 0 && days <= 7) return 'soon';
  }
  return 'other';
}

export function needsPlanLogin(agent: UsageLimitsAgent): boolean {
  return agent.credentialExpired === true || agent.signIn === 'expired' ||
    (agent.signIn === 'required' && (agent.account?.kind === 'account' || agent.subscription !== undefined));
}

export function canSaveSubscription(agent: UsageLimitsAgent): boolean {
  return agent.subscription !== undefined && agent.registered !== false && !agent.disabled && !agent.officialDisabled &&
    agent.signIn === 'signed-in' && !needsPlanLogin(agent) && agent.account?.kind === 'account' &&
    !!(agent.account.email?.trim() || agent.account.id);
}

export interface SubscriptionMember {
  place: UsageLimitsPlace;
  agent: UsageLimitsAgent;
}

function rank(plan: AgentSubscriptionInfo): number {
  if (!plan.date) return 3;
  return plan.date.source === 'exact' ? 0 : plan.date.source === 'user' ? 1 : 2;
}

// Pick the date independently of both the latest quota reading and the user's explicit renewal choice.
function acrossComputers(plans: AgentSubscriptionInfo[]): AgentSubscriptionInfo | undefined {
  if (plans.length <= 1) return plans[0];
  const best = plans.slice().sort((a, b) => rank(a) - rank(b) ||
    (b.date?.checkedAt ?? 0) - (a.date?.checkedAt ?? 0))[0];
  const chosen = best.renewsSet ? best : plans.find(item => item.renewsSet);
  const result: AgentSubscriptionInfo = { date: best.date, renews: (chosen ?? best).renews, renewsSet: !!chosen };
  for (const item of plans) {
    if (item.stoppedAt !== undefined) result.stoppedAt = Math.min(result.stoppedAt ?? Infinity, item.stoppedAt);
    if (item.routines !== undefined) result.routines = (result.routines ?? 0) + item.routines;
    if (item.bots !== undefined) result.bots = (result.bots ?? 0) + item.bots;
  }
  return result;
}

export function applySubscription(card: UsageLimitsCard, members: SubscriptionMember[]): void {
  const plans: AgentSubscriptionInfo[] = [];
  const loginHosts: string[] = [];
  const targets: UsageLimitsPlace[] = [];
  for (const member of members) {
    const agent = member.agent;
    if (agent.subscription) plans.push(agent.subscription);
    if (needsPlanLogin(agent)) loginHosts.push(member.place.hostName);
    if (member.place.connected && canSaveSubscription(agent)) targets.push(member.place);
    if (agent.limitsError) card.limitsError = agent.limitsError;
  }
  card.subscription = acrossComputers(plans);
  card.targets = targets;
  card.stoppedPlaces = members.filter(item => item.agent.subscription?.stoppedAt !== undefined).map(item => item.place);
  card.loginHosts = loginHosts;
  card.loginRequired = loginHosts.length > 0;
  if (card.limitsError && card.state !== 'reading') card.state = 'failed';
}
