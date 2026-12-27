import {
  accountDisplayName, accountHasDistinctName, computeAccountLimits,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  AccountViewState, EffectiveInstancePolicy, GitHubStarState, HostSummary,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../YuyuInstanceText';
import { youWords } from './YuyuYouText';

export type YouDeviceDestination = 'notifications' | 'appearance' | 'input' | 'voice' | 'language' | 'security' |
  'storage' | 'server' | 'connection';
export type YouDeviceRow = YouDeviceDestination | 'name';
export type YouHelpRow = 'help' | 'report' | 'whatsNew' | 'about';
export type YouDestination = YouDeviceDestination | YouHelpRow | 'account' | 'appIcon';
export type YouTarget = YouDestination | 'name';
export type YouState = 'reading' | 'failed' | 'offline' | 'empty' | 'ready';

export interface YouProfile {
  state: YouState;
  id: string;
  name: string;
  note: string;
  avatar: string;
  value: string;
  canSignIn: boolean;
}

export function accountMatchesInstance(account: AccountViewState, instanceId: string, company: boolean): boolean {
  return !(account.instanceId && account.instanceId !== instanceId) &&
    !(account.reading?.instanceId && account.reading.instanceId !== instanceId) &&
    !(account.mode && (account.mode === 'self-hosted') !== company) &&
    !(account.reading?.mode && (account.reading.mode === 'self-hosted') !== company);
}

export function canManageDevices(account: AccountViewState, instanceId: string, policy: EffectiveInstancePolicy): boolean {
  return !policy.isPrivateInstance && accountMatchesInstance(account, instanceId, false) &&
    (account.error === 'device_limit' || account.error === 'revocation');
}

export function youProfile(account: AccountViewState, instanceId: string, server: string,
  policy: EffectiveInstancePolicy, language: string): YouProfile {
  const words = youWords(language);
  const company = policy.isPrivateInstance;
  const view: YouProfile = {
    state: 'reading', id: '', name: '', note: '', avatar: '', value: '', canSignIn: false,
  };
  // Account and server snapshots can arrive in either order during a switch.
  if (!accountMatchesInstance(account, instanceId, company) ||
    account.status === 'loading' || account.status === 'signingIn') return view;

  const signedIn = account.status === 'signedIn';
  const profile = signedIn ? account.reading?.account : undefined;
  if (account.error === 'network') view.state = 'offline';
  else if (account.error || account.accessTrouble || (signedIn && !profile)) view.state = 'failed';
  else view.state = signedIn ? 'ready' : 'empty';
  if (!profile) {
    if (company) view.name = server;
    else if (view.state === 'empty') {
      view.name = words.local;
      view.note = words.paired;
    }
    view.canSignIn = !signedIn && !account.busy && (company || policy.allowOfficialAccount) &&
      !policy.policyBlocked && !policy.clientUpgradeRequired;
    return view;
  }

  view.id = profile.id;
  if (company) {
    const copy = yuyuInstanceCopy(language);
    view.name = profile.name?.trim() || copy.accountCompanyFallbackName;
    view.note = formatInstanceTemplate(copy.accountCompanyHeaderSubtitle, 'server', server);
    if (profile.instanceAdmin) view.value = copy.accountCompanyAdminBadge;
  } else {
    view.name = accountDisplayName(profile);
    if (accountHasDistinctName(profile)) view.note = profile.email;
    if (policy.allowExternalAvatars) view.avatar = profile.avatarUrl ?? '';
    const plan = account.reading?.plan;
    const limits = computeAccountLimits(plan, account.reading?.usage, language === 'zh-CN');
    view.value = plan?.name ?? '';
    if (limits) view.value += (view.value ? ' · ' : '') + words.deviceCount.replace('%s', limits.devicesCount);
  }
  return view;
}

export interface YouBenefit {
  icon: string;
  title: string;
}

export function youBenefits(policy: EffectiveInstancePolicy, language: string): YouBenefit[] {
  const words = youWords(language);
  const rows: YouBenefit[] = [];
  if (policy.allowDeviceListManagement) rows.push({ icon: 'link', title: words.discover });
  if (policy.allowOfficialRelay) rows.push({ icon: 'cloud', title: words.reach });
  if (policy.allowVendorPush) rows.push({ icon: 'bell', title: words.background });
  return rows;
}

export function youDeviceRows(servers: boolean): YouDeviceRow[] {
  const rows: YouDeviceRow[] = ['notifications', 'appearance', 'input', 'voice', 'language', 'security', 'storage'];
  if (servers) rows.push('server');
  rows.push('connection', 'name');
  return rows;
}

export function youHelpRows(): YouHelpRow[] {
  return ['help', 'report', 'whatsNew', 'about'];
}

export function youStarAllowed(policy: EffectiveInstancePolicy, eligible: boolean): boolean {
  return eligible && !policy.isPrivateInstance && policy.allowOfficialWebsiteLinks && !policy.policyBlocked;
}

export interface YouConnections {
  hosts: HostSummary[];
  via: string;
  account: string;
}

/** The relay summary also needs unreachable computers. Only a live, capable one can offer GitHub. */
export function youConnections(hosts: HostSummary[], stars: Record<string, GitHubStarState>,
  preferred: string | null): YouConnections {
  const result: YouConnections = { hosts: [], via: '', account: '' };
  for (const host of hosts) {
    if (host.connectionReason === 'other_account' || host.connectionReason === 'removed' ||
      host.connectionReason === 'rejected') continue;
    result.hosts.push(host);
    if (host.connection === 'offline' || (host.signal && host.signal !== 'connected')) continue;
    const star = stars[host.id];
    if (star?.gh === false || !star?.ghInstalled || !star.ghAccount) continue;
    if (!result.via || host.id === preferred) {
      result.via = host.id;
      result.account = star.ghAccount;
    }
  }
  return result;
}
