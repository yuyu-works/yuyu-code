import { isOwnRelayDiscoveredHost, isRelayHostId, syncPendingAttentionCount } from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  AccountComputer, DesktopEvent, EffectiveInstancePolicy, HostDetails, HostSettings, HostSummary,
  RichAgentStatus, SessionSummary, SavedInstanceRecord, TeamDeskState,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import { reportedPlans } from '../../state/UsageLimitsFeed';
import { usageLimitsDate, usageLimitsMoney } from '../../state/UsageLimitsFormat';
import { formattedPlanPercent, shownPlanShare, usageLimitsLeadWindows, usageLimitsPickTightest } from '../../state/UsageLimitsModel';
import type {
  PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsProviderUsage, UsageLimitsWindow,
} from '../../state/UsageLimitsModel';
import { parseArtifactConsents } from '../../state/ArtifactsProtocol';
import { parseMemoryOverview } from '../../state/MemoryProtocol';
import { parseMobileDeviceAllowed } from '../../state/MobileDeviceProtocol';
import { parseHostConfigSyncState } from '../../state/RemoteFilesSyncProtocol';
import { syncNotSyncedText, syncStanding, syncUnknownText, syncWaitingText } from '../YuyuCloudSyncText';
import type { SyncStanding } from '../YuyuCloudSyncText';
import { parseSshVaultSnapshot } from '../../state/SshVaultProtocol';
import { storageDestination } from '../../state/HostStorageProtocol';
import { desktopSetup } from '../../state/RemoteDesktopViewer';
import type { TeamPickerRow } from '../YuyuTeamViewText';
import { teamPickerRows } from '../YuyuTeamViewText';

export type ComputerState = 'reading' | 'failed' | 'offline' | 'unsupported' | 'empty' | 'ready';
export type ComputerDestination =
  | 'sessions' | 'saved' | 'network' | 'load' | 'terminal' | 'files' | 'devices' | 'remoteDesktop' | 'screenSetup'
  | 'agents' | 'providers' | 'roles' | 'harnesses' | 'general' | 'memory' | 'ssh' | 'commands' | 'workflows'
  | 'permissions' | 'developerTools' | 'remoteAccess' | 'storage' | 'importSessions' | 'sync' | 'updates'
  | 'diagnostics' | 'notifications' | 'artifactsPermissions' | 'mobileDevices' | 'archived' | 'sharing' | 'plugins'
  | 'computerUse' | 'details' | 'newSession';
export type ComputerAction = ComputerDestination | 'rename' | 'retry' | 'remove';
export type ComputersDestination = 'add' | 'back' | 'damaged' | 'updates' | 'usage' | 'network'
  | 'otherAccounts' | 'ownRelay' | 'download' | 'servers' | 'invite';
export type ComputersLink = ComputersDestination | 'refresh' | 'scan' | 'code';

interface QuotaReport {
  id: string;
  account?: AccountTag;
  balance?: UsageLimitsProviderUsage | null;
  limitsError?: string;
}

interface AccountTag {
  id?: string;
  email?: string;
  label?: string;
}

export interface ComputerQuota {
  hostId: string;
  agentId: string;
  account: string;
  limits: UsageLimitsWindow[];
  balance?: UsageLimitsBalance;
}

export interface ComputerRecording {
  host: string;
  attempt: number;
  locks: number;
  startedAt: number;
  sessionId?: string;
}

export function computerOfflineTime(since: number | undefined, language: string, now: number): string {
  if (!since || !Number.isFinite(since) || since <= 0 || since > now) return '';
  return usageLimitsDate(since, language);
}

export interface ComputerSummary {
  lastOnline?: number;
  diagnostics?: number;
  devices?: number;
  bytes?: number;
  sync?: SyncStanding;
  pending?: number;
  quotas?: ComputerQuota[];
  memoryOn?: boolean;
  memories?: number;
  vaultOn?: boolean;
  servers?: number;
  leases?: number;
  pages?: number;
  devicesAllowed?: number;
}

interface MemoryReport {
  enabled?: boolean;
  global?: Object[];
  projects?: ProjectCount[];
}

interface ProjectCount {
  count: number;
  countUnknown?: boolean;
}

interface VaultReport {
  enabled?: boolean;
  vault?: VaultReport;
}

interface DeviceItem {
  id: string;
}

interface RemoteReport {
  devices?: DeviceItem[];
}

interface CloudReport {
  status?: string;
  keyInitialized?: boolean;
}

export function computerSyncDetail(standing: SyncStanding, language: string): string {
  if (standing === 'notSynced') return syncNotSyncedText(language);
  if (standing === 'waiting') return syncWaitingText(language);
  return syncUnknownText(language);
}

interface DeviceAccess {
  deviceIds?: string[];
}

// The settings decoders accept partial replies. Never turn a missing list into a measured zero.
export function applyComputerReport(summary: ComputerSummary, method: string, raw: Object): void {
  if (method === 'remote.status') {
    const devices = (raw as RemoteReport).devices;
    if (Array.isArray(devices) && devices.every(item => typeof item.id === 'string' && item.id.length > 0)) {
      summary.devices = devices.length;
    }
  } else if (method === 'sync.status') {
    const fields = raw as CloudReport;
    if (typeof fields.status !== 'string' || !fields.status) return;
    if ((fields.status === 'locked' || fields.status === 'disabled') && typeof fields.keyInitialized !== 'boolean') return;
    const sync = parseHostConfigSyncState(raw);
    summary.sync = syncStanding(sync);
    summary.pending = syncPendingAttentionCount(sync);
  } else if (method === 'memory.overview') {
    const report = raw as MemoryReport;
    if (typeof report.enabled !== 'boolean') return;
    summary.memoryOn = report.enabled;
    if (!report.enabled || !Array.isArray(report.global) || !Array.isArray(report.projects)) return;
    const overview = parseMemoryOverview(raw);
    if (overview.global.length !== report.global.length || overview.projects.length !== report.projects.length ||
      !report.projects.every(project => !project.countUnknown && Number.isSafeInteger(project.count) && project.count >= 0)) return;
    let total = overview.global.length;
    for (const project of overview.projects) total += project.count;
    if (Number.isSafeInteger(total)) summary.memories = total;
  } else if (method === 'sshVault.get') {
    const report = raw as VaultReport;
    const vault = report.vault ?? report;
    if (typeof vault.enabled !== 'boolean') return;
    summary.vaultOn = vault.enabled;
    if (!vault.enabled) return;
    const snapshot = parseSshVaultSnapshot(raw);
    summary.servers = snapshot.servers.filter(server => server.deletedAt === undefined).length;
    const leases = snapshot.activeLeasesCount;
    if (leases !== undefined && Number.isSafeInteger(leases) && leases >= 0) summary.leases = leases;
  } else if (method === 'artifacts.consents' && Array.isArray(raw)) {
    const pages = parseArtifactConsents(raw);
    if (pages.length === raw.length) summary.pages = pages.length;
  } else if (method === 'devices.allowed') {
    const devices = (raw as DeviceAccess).deviceIds;
    if (Array.isArray(devices) && parseMobileDeviceAllowed(raw).length === devices.length &&
      devices.every(id => id.trim().length > 0)) {
      summary.devicesAllowed = devices.length;
    }
  }
}

export interface ComputerFigure {
  text: string;
  share?: number;
}

function quotaAccount(id?: string, email?: string, label?: string): string {
  const address = email?.trim().toLowerCase() ?? '';
  return JSON.stringify([id ?? '', address, id || address ? '' : label ?? '']);
}

// Keep the reading tied to the agent's account at the time of the list reply.
export function computerQuotas(hostId: string, reply: Object): ComputerQuota[] {
  const out: ComputerQuota[] = [];
  if (!Array.isArray(reply)) return out;
  for (const row of reply as QuotaReport[]) {
    try {
      if (row.limitsError?.trim()) continue;
      const card = reportedPlans(hostId, [row]).cards.find(item => !item.provider && item.state === 'ready');
      // The host can retain the previous balance in an unsuccessful vendor report.
      const report = row.balance;
      const vendor = report?.state === 'ready' && Array.isArray(report.balances) ? report.balances[0] : undefined;
      const balance = card?.balances[0] ?? vendor;
      const valid = balance && Number.isFinite(balance.amount) && typeof balance.currency === 'string' &&
        balance.currency.trim().length > 0 && (balance.expiresAt == null || Number.isFinite(balance.expiresAt));
      if (!card && !valid) continue;
      out.push({ hostId, agentId: row.id, account: quotaAccount(row.account?.id, row.account?.email, row.account?.label),
        limits: card?.limits ?? [], balance: valid ? balance : undefined });
    } catch {
      // A malformed account must not suppress other agents' readings.
    }
  }
  return out;
}

export function computerFigure(hostId: string, summary: ComputerSummary | undefined, agent: RichAgentStatus, mode: PlanLimitDisplayMode,
  language: string, now: number): ComputerFigure | undefined {
  if (agent.enabled === false || agent.signIn === 'required' || agent.signIn === 'expired' || agent.credentialExpired) return undefined;
  const account = quotaAccount(agent.account?.id, agent.account?.email, agent.account?.label);
  const quota = summary?.quotas?.find(item => item.hostId === hostId && item.agentId === agent.id && item.account === account);
  if (!quota) return undefined;
  // An elapsed window is not a report of a full allowance.
  const window = usageLimitsPickTightest(
    usageLimitsLeadWindows(quota.limits, now).filter(item => (item.limit.resetsAt ?? Infinity) > now),
  );
  if (window) {
    const remaining = formattedPlanPercent(window.percent, 'left', window.reached);
    const left = language === 'zh-CN' ? '剩余 ' + remaining : remaining + ' left';
    const value = formattedPlanPercent(window.percent, 'used', window.reached);
    const used = language === 'zh-CN' ? '已用 ' + value : value + ' used';
    const text = mode === 'used' ? used + ' · ' + left : left;
    return { text, share: shownPlanShare(window.percent, mode, window.reached) };
  }
  const balance = quota.balance;
  if (!balance || (balance.expiresAt != null && balance.expiresAt <= now)) return undefined;
  return { text: usageLimitsMoney(balance, language) };
}

/** Results of probes owned by the route. Never carry capabilities across a reconnect. */
export interface ComputerFacts {
  hostId: string;
  generation: number;
  mine: boolean;
  features: ComputerAction[];
  sessionsRead: boolean;
  recovered?: boolean;
  sessionsIssue?: 'failed' | 'unsupported';
  detailsFailed?: boolean;
  roleCount?: number;
  summary?: ComputerSummary;
  desktop?: DesktopEvent;
}

export interface ComputersSource {
  hosts: HostSummary[];
  sessions: SessionSummary[];
  hostsUnread: boolean;
  hostStorageError: boolean;
  unreadableHostIds: string[];
  failedListHosts: string[];
  hostUpdateSupportedByHost: Record<string, boolean>;
  hostRichAgents(id: string): RichAgentStatus[];
  hostConnectionGeneration(id: string): number;
  desktopReachable(id: string): boolean;
  isHostLoadSupported(id: string): boolean;
  hostDetails(id: string): HostDetails | undefined;
  hostSettings(id: string): HostSettings | undefined;
}

interface Counts {
  total: number;
  running: number;
  waiting: number;
}

export interface ComputerSection {
  group: 'sessions' | 'agents' | 'tools' | 'computer' | 'later';
  actions: ComputerAction[];
}

export interface ComputerRow {
  id: string;
  host: HostSummary;
  state: ComputerState;
  detailsFailed?: boolean;
  roleCount?: number;
  summary?: ComputerSummary;
  online: boolean;
  removed: boolean;
  generation: number;
  counts?: Counts;
  status: ComputerAction[];
  quick: ComputerAction[];
  sections: ComputerSection[];
  menu: ComputerAction[];
}

export interface ComputersView {
  state: ComputerState;
  rows: ComputerRow[];
  chosen?: ComputerRow;
  other: number;
  across: ComputersLink[];
}

function sessionCounts(sessions: SessionSummary[]): Map<string, Counts> {
  const byHost = new Map<string, Counts>();
  for (const session of sessions) {
    if (session.archivedAt !== undefined) continue;
    const count: Counts = byHost.get(session.hostId) ?? { total: 0, running: 0, waiting: 0 };
    count.total++;
    if (session.phase === 'running') count.running++;
    if (session.phase === 'needs_you') count.waiting++;
    byHost.set(session.hostId, count);
  }
  return byHost;
}

function computerRow(source: ComputersSource, host: HostSummary, counts: Counts | undefined,
  facts: ComputerFacts | undefined, policy: EffectiveInstancePolicy): ComputerRow {
  const id = host.id;
  const signal = host.signal ?? (host.connection === 'offline' ? 'offline' : 'connected');
  const removed = host.connectionReason === 'removed' || host.connectionReason === 'rejected';
  const online = !removed && signal === 'connected' && host.connection !== 'offline';
  const generation = source.hostConnectionGeneration(id);
  const current = facts?.generation === generation ? facts : undefined;
  const mine = current?.mine === true;
  const has = (action: ComputerAction): boolean => mine && current?.features.includes(action) === true;
  const failed = (source.failedListHosts.includes(id) && !current?.recovered) || current?.sessionsIssue === 'failed';
  const row: ComputerRow = {
    id, host, online, removed, generation, status: [], quick: [], sections: [], menu: ['remove'],
    detailsFailed: current?.detailsFailed, roleCount: current?.roleCount, summary: current?.summary,
    state: removed || signal === 'offline' || signal === 'unreachable' ? 'offline' :
      !online ? 'reading' : failed ? 'failed' : current?.sessionsIssue === 'unsupported' ? 'unsupported' :
        !current?.sessionsRead ? 'reading' : counts ? 'ready' : 'empty',
  };
  if (removed) return row;
  if (!failed && row.state !== 'unsupported' && (counts || current?.sessionsRead)) row.counts = counts ?? { total: 0, running: 0, waiting: 0 };
  if (!online) {
    if (row.state === 'offline') row.menu.unshift('retry');
    if (mine && row.state === 'offline') row.status.push('diagnostics');
    row.sections.push({ group: 'sessions', actions: ['saved'] });
    if (mine) row.sections.push({ group: 'computer', actions: ['details'] });
    const later: ComputerAction[] = ['agents', 'ssh', 'remoteAccess'];
    const disabled = later.filter(has);
    if (disabled.length > 0) row.sections.push({ group: 'later', actions: disabled });
    return row;
  }

  row.status.push('network');
  if (source.isHostLoadSupported(id)) row.status.push('load');
  if (row.state !== 'unsupported') {
    row.sections.push({ group: 'sessions', actions: has('archived') ? ['sessions', 'archived'] : ['sessions'] });
  }
  if (current?.features.includes('newSession')) row.menu.unshift('newSession');
  if (!mine) return row;
  if (host.terminalAllowed === true) row.quick.push('terminal');
  if (has('files')) row.quick.push('files');
  if (has('devices')) row.quick.push('devices');
  if (current?.desktop && source.desktopReachable(id)) {
    const issue = desktopSetup(current.desktop);
    if (issue === undefined) {
      row.quick.push('remoteDesktop');
      row.menu.splice(row.menu.length - 1, 0, 'remoteDesktop');
    } else if (issue === 'permission') {
      row.quick.push('screenSetup');
    }
  }
  if (has('rename') && source.hostSettings(id)) row.menu.splice(row.menu.length - 1, 0, 'rename');

  const agents: ComputerAction[] = ['agents', 'providers', 'roles', 'harnesses', 'general'];
  const tools: ComputerAction[] = ['memory', 'ssh', 'commands'];
  if (policy.allowPublicMarketplace) tools.push('workflows');
  tools.push('permissions', 'artifactsPermissions', 'mobileDevices', 'developerTools', 'plugins');
  const details = source.hostDetails(id);
  if (details?.computerUse) tools.push('computerUse');
  const system: ComputerAction[] = [];
  if (has('remoteAccess')) system.push('remoteAccess');
  if (has('notifications')) system.push('notifications');
  if (policy.allowPublicSharing && details?.sharing) system.push('sharing');
  const storage = storageDestination(details);
  if (storage) system.push(storage);
  if (policy.allowCloudSync && details?.configSync) system.push('sync');
  if (source.hostUpdateSupportedByHost[id] === true) system.push('updates');
  if (has('diagnostics')) system.push('diagnostics');
  system.push('details');
  const groups: ComputerSection[] = [
    { group: 'agents', actions: agents.filter(has) },
    { group: 'tools', actions: tools.filter((a: ComputerAction): boolean => a === 'computerUse' || has(a)) },
    { group: 'computer', actions: system },
  ];
  row.sections = row.sections.concat(groups.filter((section: ComputerSection): boolean => section.actions.length > 0));
  return row;
}

export function tabComputers(hosts: HostSummary[]): HostSummary[] {
  return hosts.filter(host => host.connectionReason !== 'other_account');
}

export function hasUpdatableAgents(agents: RichAgentStatus[]): boolean {
  return agents.some(agent => agent.installed && !agent.custom && !agent.uninstalled);
}

interface StoredChoice {
  scope: string;
  id: string;
  pairing?: string;
}

function readChoices(value: string): StoredChoice[] {
  try {
    const list = JSON.parse(value) as StoredChoice[];
    if (!Array.isArray(list)) return [];
    return list.filter(row => row && typeof row.scope === 'string' && typeof row.id === 'string');
  } catch {
    return [];
  }
}

export function rememberComputer(value: string, scope: string, host: HostSummary | undefined, pairing: string): string {
  const next: StoredChoice = { scope, id: host?.id ?? '', pairing };
  const rows = readChoices(value).filter(item => item.scope !== scope);
  return JSON.stringify([next].concat(rows.slice(0, 31)));
}

export function restoreComputer(value: string, scope: string, hosts: HostSummary[],
  pairingKey: (id: string) => string): string | undefined {
  const chosen = readChoices(value).find(item => item.scope === scope);
  if (chosen?.id === '') return '';
  return hosts.find(host => host.id === chosen?.id && pairingKey(host.id) === chosen?.pairing)?.id;
}

export function chosenComputer(hosts: HostSummary[], choice: string): string {
  return hosts.length === 1 ? hosts[0].id : hosts.some(host => host.id === choice) ? choice : '';
}

export function computersModel(source: ComputersSource, read: boolean, choice: string, facts: ComputerFacts[],
  policy: EffectiveInstancePolicy): ComputersView {
  const counts = sessionCounts(source.sessions);
  const capabilities = new Map<string, ComputerFacts>();
  for (const item of facts) capabilities.set(item.hostId, item);
  const rows: ComputerRow[] = [];
  const hosts = tabComputers(source.hosts);
  const other = source.hosts.length - hosts.length;
  const selected = chosenComputer(hosts, choice);
  for (const host of hosts) {
    rows.push(computerRow(source, host, counts.get(host.id), capabilities.get(host.id), policy));
  }
  const failed = source.hostsUnread || source.hostStorageError || source.unreadableHostIds.length > 0;
  const across: ComputersLink[] = [];
  if (rows.length > 0) {
    if (rows.some(row => row.sections.some(section => section.actions.includes('updates')) ||
      (row.online && hasUpdatableAgents(source.hostRichAgents(row.id))))) across.push('updates');
    across.push('usage', 'network');
  }
  return {
    rows, other, across, chosen: rows.find(row => row.id === selected),
    state: failed ? 'failed' : rows.length || other ? 'ready' : read ? 'empty' : 'reading',
  };
}

interface DiscoverySource {
  status: string;
  owner?: string;
  computers: AccountComputer[];
}

export interface ComputerDiscovery {
  state?: ComputerState;
  account: AccountComputer[];
  own: AccountComputer[];
  group: AccountComputer[];
}

export const MAX_COMPUTER_PICKS: number = 16;

export function pairingScope(owner: string, server: string, epoch: number, locks: number): string {
  return owner ? JSON.stringify([owner, server, epoch, locks]) : '';
}

export function computerPickKey(row: AccountComputer): string {
  if (row.state.kind !== 'connect') return '';
  return JSON.stringify([row.id, row.state.host.relayId, row.state.host.publicKey]);
}

// Resolve the exact choices against the refreshed account list, in selection order.
export function selectedComputers(keys: string[], discovery: ComputerDiscovery): AccountComputer[] {
  if (!keys.length || keys.length > MAX_COMPUTER_PICKS || new Set<string>(keys).size !== keys.length) return [];
  const current = new Map<string, AccountComputer>();
  for (const row of discovery.account) {
    const key = computerPickKey(row);
    if (key) current.set(key, row);
  }
  const picks: AccountComputer[] = [];
  for (const key of keys) {
    const row = current.get(key);
    if (!row) return [];
    picks.push(row);
  }
  return picks;
}

export function computerDiscovery(owner: string, devices: DiscoverySource, relay: DiscoverySource,
  policy: EffectiveInstancePolicy, adding: boolean): ComputerDiscovery {
  const result: ComputerDiscovery = { account: [], own: [], group: [] };
  const keys = new Set<string>();
  const ids = new Set<string>();
  if (owner && policy.allowOfficialRelay && policy.allowDeviceListManagement) {
    if (devices.status === 'unavailable') result.state = 'failed';
    else if (devices.status !== 'ready' || devices.owner !== owner) result.state = 'reading';
    else {
      for (const row of devices.computers) {
        if (row.state.kind === 'added' && !adding) continue;
        if (row.state.kind === 'connect') {
          const host = row.state.host;
          if (keys.has(host.publicKey) || ids.has(host.relayId) || isOwnRelayDiscoveredHost(host) ||
            !isRelayHostId(host.relayId) || !host.relays.length) continue;
          ids.add(host.relayId);
          keys.add(host.publicKey);
          result.group.push(row);
        }
        result.account.push(row);
      }
      result.state = result.account.length ? 'ready' : 'empty';
      if (result.group.length < 2 || result.group.length > MAX_COMPUTER_PICKS) result.group = [];
    }
  }
  if (relay.status === 'ready') {
    for (const row of relay.computers) {
      if (row.state.kind !== 'connect') continue;
      const host = row.state.host;
      if (!isOwnRelayDiscoveredHost(host) || ids.has(host.relayId) || keys.has(host.publicKey)) continue;
      ids.add(host.relayId);
      keys.add(host.publicKey);
      result.own.push(row);
    }
  }
  return result;
}

export function addComputerLinks(policy: EffectiveInstancePolicy, installed: boolean): ComputersLink[] {
  if (installed) return ['scan', 'code', 'ownRelay'];
  return policy.allowOfficialWebsiteLinks ? ['download'] : [];
}

export function computerTeams(enabled: boolean, state: TeamDeskState | null, servers: SavedInstanceRecord[],
  alertId: string, language: string): TeamPickerRow[] {
  const teams: TeamPickerRow[] = [];
  if (enabled) {
    for (const server of servers) {
      teams.push(...teamPickerRows(state, server.id, servers, server.id === alertId, language));
    }
  }
  return teams;
}
