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

export interface HostSyncBackendOption {
  id: string;
  label: string;
  kind: string;
  available: boolean;
  detail?: string;
}

export interface HostSyncOnlinePeer {
  deviceId: string;
  name: string;
  platform: string;
}

export interface HostSyncDomainInfo {
  key: string;
  enabled: boolean;
  core: boolean;
  count?: number;
  bytes?: number;
  lastSyncedAt?: number;
}

export interface HostSyncPendingApproval {
  id: string;
  domain: string;
  kind: string;
  name: string;
  summary?: string;
  command?: string;
  args?: string[];
  sourceDevice?: string;
  updatedAt?: number;
}

export interface HostSyncConflict {
  id: string;
  domain: string;
  path: string;
  localUpdatedAt?: number;
  remoteUpdatedAt?: number;
  summary?: string;
}

export interface HostSyncKeyHandoffRequest {
  id: string;
  fromDeviceId: string;
  fromDeviceName: string;
  fromPlatform?: string;
  sasCode: string;
  requestedAt: number;
  expiresAt?: number;
  status?: string;
}

export interface HostConfigSyncState {
  status: string;
  enabled: boolean;
  hasKey: boolean;
  keyInitialized?: boolean;
  keyFingerprint?: string;
  backend: string;
  domains: string[];
  lastSyncedAt?: number;
  pendingChanges: number;
  usedBytes: number;
  quotaBytes?: number;
  autoTrustPairedKeyHandoff: boolean;
  requireExecutableGate: boolean;
  error?: string;
  backends: HostSyncBackendOption[];
  onlinePeers: HostSyncOnlinePeer[];
  vaultGeneration?: number;
  objectCount?: number;
  syncedDomainCount?: number;
  relayPushEnabled?: boolean;
  plan?: string;
  cloudOff?: boolean;
  coreDomains?: HostSyncDomainInfo[];
  optionalDomains?: HostSyncDomainInfo[];
  pendingApprovals?: HostSyncPendingApproval[];
  conflicts?: HostSyncConflict[];
  handoff?: HostSyncKeyHandoffRequest;
}

export const SYNC_CORE_DOMAIN_KEYS: string[] = [
  'settings',
  'agents',
  'providers',
  'mcp',
  'workflows',
  'skills',
  'roles',
  'themes',
  'bots',
  'memory',
];

export const SYNC_OPTIONAL_DOMAIN_KEYS: string[] = [
  'sshVault',
  'secrets',
  'sessions',
];

export function syncPendingApprovals(state: HostConfigSyncState): HostSyncPendingApproval[] {
  return state.pendingApprovals !== undefined ? state.pendingApprovals : [];
}

export function syncActiveHandoff(state: HostConfigSyncState): HostSyncKeyHandoffRequest | undefined {
  const h = state.handoff;
  if (h === undefined) return undefined;
  if (h.status === 'approved' || h.status === 'rejected' || h.status === 'expired') return undefined;
  return h;
}

export function syncPendingAttentionCount(state: HostConfigSyncState): number {
  const approvals = syncPendingApprovals(state).length;
  const conflicts = state.conflicts !== undefined ? state.conflicts.length : 0;
  const handoff = syncActiveHandoff(state) !== undefined ? 1 : 0;
  return approvals + conflicts + handoff;
}

export function syncFullCommandLine(item: HostSyncPendingApproval): string {
  const cmd = item.command !== undefined ? item.command.trim() : '';
  const args = item.args !== undefined ? item.args : [];
  if (cmd.length === 0) return item.summary ?? item.name;
  return args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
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
  id: string;
  label: string;
  path: string;
  kind: string;
}

export interface HostFsRootsResult {
  roots: HostFsRoot[];
  platform: string;
  separator: string;
}

export interface HostFsEntry {
  name: string;
  path: string;
  kind: string;
  size: number;
  mtimeMs: number;
  hidden: boolean;
}

export interface HostFsListDirResult {
  path: string;
  parent?: string;
  entries: HostFsEntry[];
  truncated: boolean;
}

export interface HostFsWriteResult {
  path: string;
  size: number;
  version?: string;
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
