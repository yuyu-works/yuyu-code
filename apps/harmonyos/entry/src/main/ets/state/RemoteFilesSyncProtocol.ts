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
  HostSyncDomainInfo,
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
  const bytesBase64 = str(o.bytes);
  return {
    name: str(o.name) || 'file',
    size: Math.max(0, Math.round(num(o.size, 0))),
    mimeType: str(o.mimeType) || 'application/octet-stream',
    offset: Math.max(0, Math.round(num(o.offset, 0))),
    length: Math.max(0, Math.round(num(o.length, 0))),
    bytesBase64,
    mtimeMs: optNum(o.mtimeMs),
  };
}

export function parseFileArchiveResult(raw: unknown): FileArchiveResult | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const bytesBase64 = str(o.bytes);
  if (bytesBase64.length === 0) return undefined;
  return {
    filename: str(o.filename) || 'archive.zip',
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
        id: str(r.id) || path,
        label: str(r.label) || path,
        path,
        kind: str(r.kind) || 'folder',
      });
    }
  }
  return {
    roots,
    platform: str(o.platform),
    separator: str(o.separator) || '/',
  };
}

export function parseHostFsListDir(raw: unknown): HostFsListDirResult {
  const o = obj(raw) ?? {};
  const entries: HostFsEntry[] = [];
  if (Array.isArray(o.entries)) {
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
      });
    }
  }
  return {
    path: str(o.path),
    parent: optStr(o.parent),
    entries,
    truncated: bool(o.truncated, false),
  };
}

export function parseHostFsWrite(raw: unknown): HostFsWriteResult | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const path = str(o.path);
  if (path.length === 0) return undefined;
  return {
    path,
    size: Math.max(0, Math.round(num(o.size, 0))),
    version: optStr(o.version),
  };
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
    : (typeof o.allowed === 'boolean' ? o.allowed : bool(o.allowUserForwards, true));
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
  return {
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
}

export function parseInboxChangedEvent(raw: unknown): HostInboxStatus | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const statusObj = obj(o.status);
  if (statusObj === undefined) return undefined;
  return parseHostInboxStatus(statusObj);
}

function parseSyncDomainsList(raw: unknown, core: boolean): HostSyncDomainInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: HostSyncDomainInfo[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'string' && item.length > 0) {
      out.push({ key: item, enabled: true, core });
      continue;
    }
    const d = obj(item);
    if (d === undefined) continue;
    const key = str(d.key) || str(d.id) || str(d.domain);
    if (key.length === 0) continue;
    out.push({
      key,
      enabled: bool(d.enabled, true),
      core,
      count: optNum(d.count) ?? optNum(d.objectCount),
      bytes: optNum(d.bytes) ?? optNum(d.sizeBytes),
      lastSyncedAt: optNum(d.lastSyncedAt) ?? optNum(d.lastSyncAt),
    });
  }
  return out;
}

function parseSyncPendingApprovals(raw: unknown): HostSyncPendingApproval[] {
  if (!Array.isArray(raw)) return [];
  const out: HostSyncPendingApproval[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = obj(raw[i]);
    if (item === undefined) continue;
    const id = str(item.id) || str(item.itemId) || `gate-${i}`;
    const name = str(item.name) || str(item.label) || str(item.title) || id;
    out.push({
      id,
      domain: str(item.domain) || 'mcp',
      kind: str(item.kind) || 'command',
      name,
      summary: optStr(item.summary) ?? optStr(item.description),
      command: optStr(item.command) ?? optStr(item.binary),
      args: Array.isArray(item.args) ? strArray(item.args) : undefined,
      sourceDevice: optStr(item.sourceDevice) ?? optStr(item.deviceName),
      updatedAt: optNum(item.updatedAt) ?? optNum(item.createdAt),
    });
  }
  return out;
}

function parseSyncConflicts(raw: unknown): HostSyncConflict[] {
  if (!Array.isArray(raw)) return [];
  const out: HostSyncConflict[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = obj(raw[i]);
    if (item === undefined) continue;
    const id = str(item.id) || str(item.path) || `conflict-${i}`;
    out.push({
      id,
      domain: str(item.domain) || 'settings',
      path: str(item.path) || id,
      localUpdatedAt: optNum(item.localUpdatedAt),
      remoteUpdatedAt: optNum(item.remoteUpdatedAt),
      summary: optStr(item.summary),
    });
  }
  return out;
}

function parseSyncHandoff(raw: unknown): HostSyncKeyHandoffRequest | undefined {
  const h = obj(raw);
  if (h === undefined) return undefined;
  const sasCode = str(h.sasCode) || str(h.code) || str(h.sas);
  const id = str(h.id) || str(h.requestId);
  if (sasCode.length === 0 && id.length === 0) return undefined;
  return {
    id: id || sasCode,
    fromDeviceId: str(h.fromDeviceId) || str(h.deviceId),
    fromDeviceName: str(h.fromDeviceName) || str(h.deviceName) || 'Another device',
    fromPlatform: optStr(h.fromPlatform) ?? optStr(h.platform),
    sasCode,
    requestedAt: num(h.requestedAt, num(h.createdAt, 0)),
    expiresAt: optNum(h.expiresAt),
    status: optStr(h.status),
  };
}

export function parseHostConfigSyncState(raw: unknown): HostConfigSyncState {
  const o = obj(raw) ?? {};
  const backends: HostSyncBackendOption[] = [];
  const rawBackends = Array.isArray(o.backends)
    ? o.backends
    : Array.isArray(o.availableBackends)
      ? o.availableBackends
      : [];
  for (let i = 0; i < rawBackends.length; i++) {
    const b = obj(rawBackends[i]);
    if (b === undefined) continue;
    const id = str(b.id);
    if (id.length === 0) continue;
    backends.push({
      id,
      label: str(b.label) || id,
      kind: str(b.kind),
      available: bool(b.available, true),
      detail: optStr(b.detail),
    });
  }
  const onlinePeers: HostSyncOnlinePeer[] = [];
  if (Array.isArray(o.onlinePeers)) {
    for (let i = 0; i < o.onlinePeers.length; i++) {
      const p = obj(o.onlinePeers[i]);
      if (p === undefined) continue;
      const deviceId = str(p.deviceId);
      if (deviceId.length === 0) continue;
      onlinePeers.push({
        deviceId,
        name: str(p.name) || deviceId,
        platform: str(p.platform),
      });
    }
  }
  const coreDomains = parseSyncDomainsList(o.coreDomains, true);
  const optionalDomains = parseSyncDomainsList(o.optionalDomains, false);
  let domains = strArray(o.domains);
  if (domains.length === 0 && (coreDomains.length > 0 || optionalDomains.length > 0)) {
    const derived: string[] = [];
    for (let i = 0; i < coreDomains.length; i++) {
      if (coreDomains[i].enabled) derived.push(coreDomains[i].key);
    }
    for (let i = 0; i < optionalDomains.length; i++) {
      if (optionalDomains[i].enabled) derived.push(optionalDomains[i].key);
    }
    domains = derived;
  }
  const hasKey = typeof o.hasKey === 'boolean'
    ? o.hasKey
    : bool(o.keyInitialized, false);
  const backend = str(o.backend) || str(o.backendId) || 'cloud';
  const lastSyncedAt = optNum(o.lastSyncedAt) ?? optNum(o.lastSyncAt);
  const pendingApprovals = parseSyncPendingApprovals(
    o.pendingApprovals ?? o.pendingGateItems ?? o.gateItems,
  );
  const conflicts = parseSyncConflicts(o.conflicts);
  const handoff = parseSyncHandoff(o.handoff ?? o.pendingHandoff);
  const syncedDomainCount = optNum(o.syncedDomainCount) ?? (domains.length > 0 ? domains.length : undefined);

  return {
    status: str(o.status) || 'disabled',
    enabled: bool(o.enabled, false),
    hasKey,
    keyInitialized: hasKey,
    keyFingerprint: optStr(o.keyFingerprint) ?? optStr(o.fingerprint),
    backend,
    domains,
    lastSyncedAt,
    pendingChanges: Math.max(0, Math.round(num(o.pendingChanges, 0))),
    usedBytes: Math.max(0, Math.round(num(o.usedBytes, num(o.storageBytes, 0)))),
    quotaBytes: optNum(o.quotaBytes) ?? optNum(o.storageLimitBytes),
    autoTrustPairedKeyHandoff: bool(o.autoTrustPairedKeyHandoff, true),
    requireExecutableGate: bool(o.requireExecutableGate, false),
    error: optStr(o.error),
    backends,
    onlinePeers,
    vaultGeneration: optNum(o.vaultGeneration),
    objectCount: optNum(o.objectCount),
    syncedDomainCount,
    relayPushEnabled: typeof o.relayPushEnabled === 'boolean' ? o.relayPushEnabled : undefined,
    plan: optStr(o.plan),
    cloudOff: typeof o.cloudOff === 'boolean' ? o.cloudOff : undefined,
    coreDomains: coreDomains.length > 0 ? coreDomains : undefined,
    optionalDomains: optionalDomains.length > 0 ? optionalDomains : undefined,
    pendingApprovals: pendingApprovals.length > 0 ? pendingApprovals : undefined,
    conflicts: conflicts.length > 0 ? conflicts : undefined,
    handoff,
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
  const params: WireObject = { required };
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
  targetDeviceId?: string,
): Promise<HostSyncKeyHandoffRequest | undefined> {
  const params: WireObject = {};
  if (targetDeviceId !== undefined && targetDeviceId.length > 0) {
    params.targetDeviceId = targetDeviceId;
  }
  const res = await rpc('sync.handoff', params as Object);
  const o = obj(res);
  return parseSyncHandoff(o?.handoff ?? o);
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

export async function answerCloudSyncKeyHandoff(
  rpc: SyncRpcCaller,
  id: string,
  approve: boolean,
): Promise<HostConfigSyncState> {
  const params: WireObject = { id };
  const method = approve ? 'sync.approveKeyHandoff' : 'sync.rejectKeyHandoff';
  const res = await rpc(method, params as Object);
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
