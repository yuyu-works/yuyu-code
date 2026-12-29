import type { RichAgentStatus } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { usageLimitsCards } from './UsageLimitsModel';
import type { UsageLimitsAgent, UsageLimitsCard, UsageLimitsHost } from './UsageLimitsModel';
import { needsPlanLogin } from './UsageSubscriptions';
import { usageLimitsText } from './UsageLimitsFormat';

// The detail can open before Usage. Use its live status for this place, and let the existing
// account grouping pick dates and write destinations across the other connected computers.
export function agentSubscriptionCard(agent: RichAgentStatus, hostId: string, hostName: string,
  online: boolean, hosts: UsageLimitsHost[]): UsageLimitsCard {
  const current: UsageLimitsAgent = {
    id: agent.id, name: agent.name, harnessId: agent.harnessId, limits: [], subscription: agent.subscription,
    signIn: agent.signIn, credentialExpired: agent.credentialExpired, officialDisabled: agent.officialDisabled,
  };
  if (agent.account) {
    current.account = { kind: 'account', id: agent.account.id, email: agent.account.email,
      label: agent.account.label ?? '', tier: agent.account.plan };
  }
  const here: UsageLimitsHost = { id: hostId, name: hostName, connected: online, agents: [current] };
  const others = hosts.filter(host => host.id !== hostId);
  const siblings = hosts.find(host => host.id === hostId)?.agents.filter(item => item.id !== agent.id);
  if (siblings?.length) others.push({ id: hostId, name: hostName, connected: online, agents: siblings });
  const card = usageLimitsCards([here], [here].concat(others), new Map(), true).cards[0];
  // The detail's login action and impact counts refer to this agent alone.
  card.loginRequired = needsPlanLogin(current);
  if (card.subscription && agent.subscription && card.subscription !== agent.subscription) {
    card.subscription.bots = agent.subscription.bots;
    card.subscription.routines = agent.subscription.routines;
    card.subscription.stoppedAt = agent.subscription.stoppedAt;
  }
  return card;
}

export function agentLoginNote(language: string, deviceCode: boolean, hostName: string): string {
  return deviceCode ? usageLimitsText(language, 'Sign-in expired. Use a device code to sign in again on this phone.',
    '登录过期了。在这台设备上用设备码重新登录。') :
    usageLimitsText(language, `Sign-in expired. Sign in again on ${hostName}.`, `登录过期了。到 ${hostName} 上重新登录。`);
}
