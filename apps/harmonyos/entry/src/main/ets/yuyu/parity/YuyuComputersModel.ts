import { isOwnRelayDiscoveredHost, isRelayHostId } from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  AccountComputer, DesktopEvent, EffectiveInstancePolicy, HostDetails, HostSettings, HostSummary,
  SessionSummary, SavedInstanceRecord, TeamDeskState,
} from '../../../../../../yuyu_kit/src/main/ets/index';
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
  | 'otherAccounts' | 'ownRelay' | 'overSsh' | 'download' | 'servers' | 'invite';
export type ComputersLink = ComputersDestination | 'refresh' | 'scan' | 'code';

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
    detailsFailed: current?.detailsFailed,
    state: removed || signal === 'offline' || signal === 'unreachable' ? 'offline' :
      !online ? 'reading' : failed ? 'failed' : current?.sessionsIssue === 'unsupported' ? 'unsupported' :
        !current?.sessionsRead ? 'reading' : counts ? 'ready' : 'empty',
  };
  if (removed) return row;
  if (!failed && row.state !== 'unsupported' && (counts || current?.sessionsRead)) row.counts = counts ?? { total: 0, running: 0, waiting: 0 };
  if (!online) {
    if (row.state === 'offline') row.menu.unshift('retry');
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
    if (rows.some(row => row.sections.some(section => section.actions.includes('updates')))) across.push('updates');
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
      if (result.group.length < 2 || result.group.length > 16) result.group = [];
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
  return policy.allowOfficialWebsiteLinks ? ['overSsh', 'download'] : ['overSsh'];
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
