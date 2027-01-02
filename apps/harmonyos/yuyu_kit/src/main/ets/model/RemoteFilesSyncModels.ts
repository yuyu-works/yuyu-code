// Pure ArkTS-strict models for remote file transfer (`file.read`, `file.archive`),
// host-wide file browsing (`fs.*`), port tunnels (`forwards.*`), file inbox (`inbox.status`),
// and remote E2EE Cloud Sync management (`sync.*`).

export interface RemoteInboxSettings {
  dir?: string;
  requireConfirm: boolean;
}

export type ForwardTunnelVia = 'direct' | 'relay';

export interface ActiveUserForwardTunnel {
  id: string;
  tunnelId: string;
  deviceId: string;
  peerId: string;
  deviceName: string;
  host: string;
  port: number;
  targetHost: string;
  targetPort: number;
  via?: ForwardTunnelVia;
  relayLabel?: string;
  openedAt: number;
  bytesIn: number;
  bytesOut: number;
}

export interface DiscoveredLoopbackPort {
  port: number;
  host: string;
  process?: string;
  label?: string;
}

export interface UserForwardsStatus {
  enabled: boolean;
  allowUserForwards: boolean;
  allowLanForwards?: boolean;
  activeTunnels: ActiveUserForwardTunnel[];
  active: ActiveUserForwardTunnel[];
}

export interface InboxRecentItem {
  transferId: string;
  filename: string;
  name: string;
  savedPath: string;
  path: string;
  sizeBytes: number;
  size: number;
  deviceId: string;
  deviceName: string;
  fromDevice: string;
  receivedAt: number;
  sha256Verified?: boolean;
}

export interface HostInboxStatus {
  canAsk?: boolean;
  resolvedDir: string;
  defaultDir?: string;
  dir: string;
  isCustomDir: boolean;
  isDefaultDir: boolean;
  freeBytes: number | null;
  availableBytes?: number;
  requireConfirm: boolean;
  minFreeBytes: number;
  activeTransfers: number;
  recent: InboxRecentItem[];
}

// The cloud sync state a computer sends: `ConfigSyncState` in the host's src/shared/config-sync.ts, by its names.

export interface HostSyncBackendOption {
  disabled?: boolean;
  description?: string;
  id: string;
  name: string;
  kind: string;
}

export interface HostSyncOnlinePeer {
  hostId: string;
  name: string;
  platform: string;
}

export interface HostSyncPendingApproval {
  id: string;
  domain: string;
  kind: string;
  /** Names the item and where it is from, in the host's words. */
  summary: string;
  command?: string;
  args?: string[];
  sourceDevice?: string;
  status: string;
  updatedAt?: number;
}

export interface HostSyncConflict {
  id: string;
  domain: string;
  itemId: string;
  title: string;
  localUpdatedAt?: number;
  remoteUpdatedAt?: number;
}

/** One item that did not sync while the rest did. */
export interface HostSyncIssue {
  domain: string;
  /** Empty when it is all of a domain. */
  itemId: string;
  title: string;
  reason: string;
}

export interface HostSyncKeyHandoffRequest {
  incoming: boolean;
  error?: string;
  requestId: string;
  /** `outgoing` when that computer asked for the key. The other one then confirms it. */
  direction: string;
  peerDeviceId: string;
  peerDeviceName: string;
  sasCode: string;
  createdAt: number;
  expiresAt?: number;
  status: string;
}

export interface HostConfigSyncState {
  status: string;
  enabled: boolean;
  keyInitialized: boolean;
  keyFingerprint?: string;
  lastSyncAt?: number;
  backendId: string;
  availableBackends: HostSyncBackendOption[];
  usedBytes: number;
  quotaBytes?: number;
  autoTrustPairedKeyHandoff: boolean;
  requireExecutableGate: boolean;
  error?: string;
  /** Undefined when the host sent no list. */
  onlinePeers?: HostSyncOnlinePeer[];
  vaultGeneration?: number;
  objectCount?: number;
  syncedDomainCount?: number;
  relayPushEnabled?: boolean;
  plan?: string;
  cloudOff?: boolean;
  /** On or off by key. The host did not say for a key that is missing. */
  coreDomains: Map<string, boolean>;
  optionalDomains: Map<string, boolean>;
  pendingApprovals: HostSyncPendingApproval[];
  conflicts: HostSyncConflict[];
  /** Empty too for a host from before this list. */
  issues: HostSyncIssue[];
  handoff?: HostSyncKeyHandoffRequest;
}

export const SYNC_CORE_DOMAIN_KEYS: string[] = [
  'settings',
  'themes',
  'skills',
  'mcp',
  'workflows',
  'commands-roles',
  'plugins',
  'memory',
  'secrets',
  'hosts-network',
  'tasks-board',
  'client-prefs',
];

export const SYNC_OPTIONAL_DOMAIN_KEYS: string[] = [
  'botPersonas',
  'routines',
  'sshBookmarks',
  'modelProviders',
];

export function syncPendingApprovals(state: HostConfigSyncState): HostSyncPendingApproval[] {
  return state.pendingApprovals.filter((item: HostSyncPendingApproval): boolean => item.status === 'pending');
}

export function syncActiveHandoff(state: HostConfigSyncState): HostSyncKeyHandoffRequest | undefined {
  return state.handoff?.status === 'pending' ? state.handoff : undefined;
}

export function syncPendingAttentionCount(state: HostConfigSyncState): number {
  const handoff = syncActiveHandoff(state) !== undefined ? 1 : 0;
  return syncPendingApprovals(state).length + state.conflicts.length + handoff;
}

/** Empty for an item that runs no command of its own. */
export function syncFullCommandLine(item: HostSyncPendingApproval): string {
  const cmd = item.command !== undefined ? item.command.trim() : '';
  const args = item.args !== undefined ? item.args : [];
  return cmd.length > 0 && args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
}

export interface RawFileRead {
  name: string;
  size: number;
  mimeType: string;
  offset: number;
  length: number;
  bytesBase64: string;
  mtimeMs?: number;
}

export interface FileArchiveResult {
  filename: string;
  bytesBase64: string;
}

export interface HostFsRoot {
  label: string;
  path: string;
  kind: string;
}

export interface HostFsRootsResult {
  roots: HostFsRoot[];
  home: string;
  sep: string;
}

export interface HostFsEntry {
  name: string;
  path: string;
  kind: string;
  size: number;
  mtimeMs: number;
  hidden: boolean;
  targetKind?: string;
  readable: boolean;
  writable: boolean;
}

export interface HostFsListDirResult {
  path: string;
  parent: string | null;
  entries: HostFsEntry[];
  truncated: boolean;
  total?: number;
}

export interface HostFsWriteResult {
  size: number;
  version: string;
}

const DOCUMENT_EXTENSIONS: string[] = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'pages', 'numbers', 'key', 'epub',
];

export function isDocumentFilePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const name = slash >= 0 ? normalized.substring(slash + 1) : normalized;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  const ext = name.substring(dot + 1).toLowerCase();
  return DOCUMENT_EXTENSIONS.includes(ext);
}
