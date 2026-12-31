// Wire protocol parsers & parameter builders for remote file downloads (`file.read`, `file.archive`),
// host-wide filesystem (`fs.*`), port tunnels (`forwards.*`), file inbox (`inbox.status`),
// and remote E2EE Cloud Sync management (`sync.*`).

import type {
  ActiveUserForwardTunnel,
  DiscoveredLoopbackPort,
  FileArchiveResult,
  ForwardTunnelVia,
  HostConfigSyncState,
  HostFsEntry,
  HostFsListDirResult,
  HostFsRoot,
  HostFsRootsResult,
  HostFsWriteResult,
  HostInboxStatus,
  HostSyncBackendOption,
  HostSyncConflict,
  HostSyncIssue,
  HostSyncKeyHandoffRequest,
  HostSyncOnlinePeer,
  HostSyncPendingApproval,
  InboxRecentItem,
  RawFileRead,
  UserForwardsStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type SyncRpcCaller = (method: string, params: Object | null) => Promise<Object | null>;

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function bool(v: unknown, fallback: boolean = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

export function parseRawFileRead(raw: unknown): RawFileRead | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  if (typeof o.kind === 'string' && o.kind !== 'granted') return undefined;
  if (typeof o.bytes !== 'string') return undefined;
  return {
    name: str(o.name) || 'file',
    size: Math.max(0, Math.round(num(o.size, 0))),
    mimeType: str(o.mimeType) || 'application/octet-stream',
    offset: Math.max(0, Math.round(num(o.offset, 0))),
    length: Math.max(0, Math.round(num(o.length, 0))),
    bytesBase64: o.bytes,
    mtimeMs: optNum(o.mtimeMs),
  };
}

export function parseFileArchiveResult(raw: unknown): FileArchiveResult | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  if (typeof o.kind === 'string' && o.kind !== 'granted') return undefined;
  const bytesBase64 = str(o.bytes);
  if (bytesBase64.length === 0) return undefined;
  return {
    filename: str(o.archiveName) || str(o.filename) || 'archive.zip',
    bytesBase64,
  };
}

export function parseHostFsRoots(raw: unknown): HostFsRootsResult {
  const o = obj(raw) ?? {};
  const roots: HostFsRoot[] = [];
  if (Array.isArray(o.roots)) {
    for (let i = 0; i < o.roots.length; i++) {
      const r = obj(o.roots[i]);
      if (r === undefined) continue;
      const path = str(r.path);
      if (path.length === 0) continue;
      roots.push({
        label: str(r.label) || path,
        path,
        kind: str(r.kind) || 'folder',
      });
    }
  }
  return {
    roots,
    home: str(o.home),
    sep: str(o.sep) || str(o.separator) || '/',
  };
}

export function parseHostFsListDir(raw: unknown): HostFsListDirResult {
  const o = obj(raw) ?? {};
  if (!Array.isArray(o.entries) || !optStr(o.path)) throw new Error('Invalid directory listing');
  const entries: HostFsEntry[] = [];
  for (let i = 0; i < o.entries.length; i++) {
    const e = obj(o.entries[i]);
    if (e === undefined) continue;
    const path = str(e.path);
    if (path.length === 0) continue;
    entries.push({
      name: str(e.name) || path,
      path,
      kind: str(e.kind) || 'file',
      size: Math.max(0, Math.round(num(e.size, 0))),
      mtimeMs: num(e.mtimeMs, 0),
      hidden: bool(e.hidden, false),
      targetKind: optStr(e.targetKind),
      readable: bool(e.readable),
      writable: bool(e.writable),
    });
  }
  const listing: HostFsListDirResult = {
    path: str(o.path),
    parent: optStr(o.parent) ?? null,
    entries,
    truncated: bool(o.truncated, false),
  };
  const total = optNum(o.total);
  if (listing.truncated && total !== undefined && Number.isInteger(total) && total > entries.length) {
    listing.total = total;
  }
  return listing;
}

export function parseHostFsWrite(raw: unknown): HostFsWriteResult | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const version = optStr(o.version);
  const size = optNum(o.size);
  if (version === undefined || size === undefined || !Number.isSafeInteger(size) || size < 0) return undefined;
  return { version, size };
}

export function parseUserForwardsStatus(raw: unknown): UserForwardsStatus {
  const o = obj(raw) ?? {};
  const activeTunnels: ActiveUserForwardTunnel[] = [];
  const rawTunnels = Array.isArray(o.activeTunnels)
    ? o.activeTunnels
    : (Array.isArray(o.active) ? o.active : []);
  for (let i = 0; i < rawTunnels.length; i++) {
    const t = obj(rawTunnels[i]);
    if (t === undefined) continue;
    const tunnelId = str(t.id) || str(t.tunnelId);
    if (tunnelId.length === 0) continue;
    const deviceId = str(t.deviceId) || str(t.peerId);
    const targetHost = str(t.host) || str(t.targetHost) || '127.0.0.1';
    const rawPort = optNum(t.port) ?? optNum(t.targetPort);
    const targetPort = rawPort !== undefined ? Math.max(0, Math.round(rawPort)) : 0;
    const rawVia = str(t.via);
    const via: ForwardTunnelVia | undefined = rawVia === 'direct' || rawVia === 'relay' ? rawVia : undefined;
    activeTunnels.push({
      id: tunnelId,
      tunnelId,
      deviceId,
      peerId: deviceId,
      deviceName: str(t.deviceName),
      host: targetHost,
      port: targetPort,
      targetHost,
      targetPort,
      via,
      relayLabel: optStr(t.relayLabel),
      openedAt: num(t.openedAt, 0),
      bytesIn: Math.max(0, Math.round(num(t.bytesIn, 0))),
      bytesOut: Math.max(0, Math.round(num(t.bytesOut, 0))),
    });
  }
  const enabled = typeof o.enabled === 'boolean'
    ? o.enabled
    : (typeof o.allowed === 'boolean' ? o.allowed : bool(o.allowUserForwards, false));
  const allowLanForwards = typeof o.allowLan === 'boolean'
    ? o.allowLan
    : (typeof o.allowLanForwards === 'boolean' ? o.allowLanForwards : undefined);
  return {
    enabled,
    allowUserForwards: enabled,
    allowLanForwards,
    activeTunnels,
    active: activeTunnels,
  };
}

export function parseForwardsChangedEvent(raw: unknown): UserForwardsStatus | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const statusObj = obj(o.status);
  if (statusObj === undefined) return undefined;
  return parseUserForwardsStatus(statusObj);
}

export function parseDiscoveredPorts(raw: unknown): DiscoveredLoopbackPort[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.ports;
  if (!Array.isArray(arr)) return [];
  const out: DiscoveredLoopbackPort[] = [];
  for (let i = 0; i < arr.length; i++) {
    const p = obj(arr[i]);
    if (p === undefined) continue;
    const port = Math.round(num(p.port, 0));
    if (port <= 0) continue;
    out.push({
      port,
      host: str(p.host) || str(p.address) || '127.0.0.1',
      process: optStr(p.process),
      label: optStr(p.label),
    });
  }
  return out;
}

export function parseHostInboxStatus(raw: unknown): HostInboxStatus {
  const o = obj(raw) ?? {};
  const recent: InboxRecentItem[] = [];
  if (Array.isArray(o.recent)) {
    for (let i = 0; i < o.recent.length; i++) {
      const r = obj(o.recent[i]);
      if (r === undefined) continue;
      const filename = str(r.filename) || str(r.fileName) || str(r.name);
      const savedPath = str(r.savedPath) || str(r.path);
      const rawSize = optNum(r.sizeBytes) ?? optNum(r.size);
      const sizeBytes = rawSize !== undefined ? Math.max(0, Math.round(rawSize)) : 0;
      const deviceId = str(r.deviceId) || str(r.fromDeviceId);
      const deviceName = str(r.deviceName) || str(r.fromDeviceName) || str(r.fromDevice);
      const receivedAt = num(r.receivedAt, num(r.completedAt, 0));
      recent.push({
        transferId: str(r.transferId),
        filename,
        name: filename,
        savedPath,
        path: savedPath,
        sizeBytes,
        size: sizeBytes,
        deviceId,
        deviceName,
        fromDevice: deviceName,
        receivedAt,
        sha256Verified: typeof r.sha256Verified === 'boolean' ? r.sha256Verified : undefined,
      });
    }
  }
  const resolvedDir = str(o.resolvedDir) || str(o.dir);
  const isCustomDir = typeof o.isCustomDir === 'boolean'
    ? o.isCustomDir
    : (typeof o.isDefaultDir === 'boolean' ? !o.isDefaultDir : false);
  const rawFree = optNum(o.freeBytes) ?? optNum(o.availableBytes);
  const freeBytes: number | null = rawFree !== undefined && rawFree >= 0 ? Math.round(rawFree) : null;
  const status: HostInboxStatus = {
    resolvedDir,
    defaultDir: optStr(o.defaultDir),
    dir: resolvedDir,
    isCustomDir,
    isDefaultDir: !isCustomDir,
    freeBytes,
    availableBytes: freeBytes !== null ? freeBytes : undefined,
    requireConfirm: bool(o.requireConfirm, false),
    minFreeBytes: Math.max(0, Math.round(num(o.minFreeBytes, 0))),
    activeTransfers: Math.max(0, Math.round(num(o.activeTransfers, 0))),
    recent,
  };
  if (typeof o.canAsk === 'boolean') status.canAsk = o.canAsk;
  return status;
}

export function parseInboxChangedEvent(raw: unknown): HostInboxStatus | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const statusObj = obj(o.status);
  if (statusObj === undefined) return undefined;
  return parseHostInboxStatus(statusObj);
}

// Cloud sync, by the names in the host's `ConfigSyncState`. What the host left out stays empty here: an id in its
// place would reach the screen as if it were a name.

function parseSyncSwitches(raw: unknown): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const switches = obj(raw) ?? {};
  for (const key of Object.keys(switches)) {
    const on = switches[key];
    if (typeof on === 'boolean') out.set(key, on);
  }
  return out;
}

function syncItems(raw: unknown): WireObject[] {
  const out: WireObject[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const o = obj(item);
    if (o !== undefined) out.push(o);
  }
  return out;
}

function parseSyncBackend(o: WireObject): HostSyncBackendOption {
  const backend: HostSyncBackendOption = { id: str(o.id), name: str(o.name), kind: str(o.kind) };
  if (typeof o.disabled === 'boolean') backend.disabled = o.disabled;
  if (typeof o.description === 'string') backend.description = o.description;
  return backend;
}

function parseSyncPeer(o: WireObject): HostSyncOnlinePeer {
  return { hostId: str(o.hostId), name: str(o.name), platform: str(o.platform) };
}

function parseSyncApproval(o: WireObject): HostSyncPendingApproval {
  return {
    id: str(o.id),
    domain: str(o.domain),
    kind: str(o.kind),
    summary: str(o.summary),
    command: optStr(o.command),
    args: Array.isArray(o.args) ? strArray(o.args) : undefined,
    sourceDevice: optStr(o.sourceDevice),
    status: str(o.status),
    updatedAt: optNum(o.updatedAt),
  };
}

function parseSyncConflict(o: WireObject): HostSyncConflict {
  return {
    id: str(o.id),
    domain: str(o.domain),
    itemId: str(o.itemId),
    title: str(o.title),
    localUpdatedAt: optNum(o.localUpdatedAt),
    remoteUpdatedAt: optNum(o.remoteUpdatedAt),
  };
}

function parseSyncIssue(o: WireObject): HostSyncIssue {
  return { domain: str(o.domain), itemId: str(o.itemId), title: str(o.title), reason: str(o.reason) };
}

function parseSyncHandoff(raw: unknown): HostSyncKeyHandoffRequest | undefined {
  const o = obj(raw);
  if (o === undefined || !optStr(o.requestId)) return undefined;
  return {
    requestId: str(o.requestId),
    incoming: str(o.direction) === 'incoming',
    error: optStr(o.error),
    direction: str(o.direction),
    peerDeviceId: str(o.peerDeviceId),
    peerDeviceName: str(o.peerDeviceName),
    sasCode: str(o.sasCode),
    createdAt: num(o.createdAt),
    expiresAt: optNum(o.expiresAt),
    status: str(o.status),
  };
}

export function parseHostConfigSyncState(raw: unknown): HostConfigSyncState {
  const o = obj(raw) ?? {};
  return {
    status: str(o.status),
    enabled: bool(o.enabled),
    keyInitialized: bool(o.keyInitialized),
    keyFingerprint: optStr(o.keyFingerprint),
    lastSyncAt: optNum(o.lastSyncAt),
    backendId: str(o.backendId),
    availableBackends: syncItems(o.availableBackends).map(parseSyncBackend),
    usedBytes: Math.max(0, Math.round(num(o.usedBytes))),
    quotaBytes: optNum(o.quotaBytes),
    autoTrustPairedKeyHandoff: bool(o.autoTrustPairedKeyHandoff, false),
    requireExecutableGate: bool(o.requireExecutableGate, true),
    error: optStr(o.error),
    onlinePeers: Array.isArray(o.onlinePeers) ? syncItems(o.onlinePeers).map(parseSyncPeer) : undefined,
    vaultGeneration: optNum(o.vaultGeneration),
    objectCount: optNum(o.objectCount),
    syncedDomainCount: optNum(o.syncedDomainCount),
    relayPushEnabled: typeof o.relayPushEnabled === 'boolean' ? o.relayPushEnabled : undefined,
    plan: optStr(o.plan),
    cloudOff: typeof o.cloudOff === 'boolean' ? o.cloudOff : undefined,
    coreDomains: parseSyncSwitches(o.coreDomains),
    optionalDomains: parseSyncSwitches(o.optionalDomains),
    pendingApprovals: syncItems(o.pendingApprovals).map(parseSyncApproval),
    conflicts: syncItems(o.conflicts).map(parseSyncConflict),
    issues: syncItems(o.issues).map(parseSyncIssue),
    handoff: parseSyncHandoff(o.handoff),
  };
}

export async function fetchCloudSyncStatus(rpc: SyncRpcCaller): Promise<HostConfigSyncState> {
  const res = await rpc('sync.status', null);
  return parseHostConfigSyncState(res);
}

export async function triggerCloudSyncNow(rpc: SyncRpcCaller): Promise<HostConfigSyncState> {
  const res = await rpc('sync.now', null);
  return parseHostConfigSyncState(res);
}

export async function setCloudSyncEnabled(rpc: SyncRpcCaller, enabled: boolean): Promise<HostConfigSyncState> {
  const params: WireObject = { enabled };
  const res = await rpc('sync.setEnabled', params as Object);
  return parseHostConfigSyncState(res);
}

export async function setCloudSyncDomain(
  rpc: SyncRpcCaller,
  domain: string,
  enabled: boolean,
): Promise<HostConfigSyncState> {
  const params: WireObject = { domain, enabled };
  const res = await rpc('sync.setDomain', params as Object);
  return parseHostConfigSyncState(res);
}

export async function setCloudSyncAutoTrust(rpc: SyncRpcCaller, enabled: boolean): Promise<HostConfigSyncState> {
  const params: WireObject = { enabled };
  const res = await rpc('sync.setAutoTrustHandoff', params as Object);
  return parseHostConfigSyncState(res);
}

export async function setCloudSyncExecutableGate(rpc: SyncRpcCaller, required: boolean): Promise<HostConfigSyncState> {
  const params: WireObject = { enabled: required };
  const res = await rpc('sync.setRequireExecutableGate', params as Object);
  return parseHostConfigSyncState(res);
}

export async function setCloudSyncBackend(rpc: SyncRpcCaller, backendId: string): Promise<HostConfigSyncState> {
  const params: WireObject = { backendId };
  const res = await rpc('sync.setBackend', params as Object);
  return parseHostConfigSyncState(res);
}

export async function requestCloudSyncHandoff(
  rpc: SyncRpcCaller,
  targetHostId?: string,
): Promise<HostConfigSyncState> {
  const params: WireObject = {};
  if (targetHostId !== undefined && targetHostId.length > 0) {
    params.targetHostId = targetHostId;
  }
  const res = await rpc('sync.handoff', params as Object);
  return parseHostConfigSyncState(res);
}

export async function resolveCloudSyncGateItems(
  rpc: SyncRpcCaller,
  approveIds: string[],
  rejectIds: string[],
): Promise<HostConfigSyncState> {
  const params: WireObject = { approveIds, rejectIds };
  const res = await rpc('sync.resolveGateItems', params as Object);
  return parseHostConfigSyncState(res);
}

export function isSyncRpcRestrictedError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('unknown method')
    || lower.includes('not supported')
    || lower.includes('local only')
    || lower.includes('forbidden')
    || lower.includes('method_not_found');
}
