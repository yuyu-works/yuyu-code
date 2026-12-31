// Wire protocol parsers, encoders & RPC wrappers for Managed SSH Vault
// (`sshVault.*` & `ssh.*`), aligned 1:1 with desktop host-admin & iOS PR #222.

import type {
  SshAccessLease,
  SshAccessLevel,
  SshAgentProvider,
  SshAuditQuery,
  SshAuditRecord,
  SshAuthType,
  SshCredentialMeta,
  SshCredentialUpsertInput,
  SshHostKey,
  SshPortForward,
  SshProbeResult,
  SshProbeStatus,
  SshServerTier,
  SshServerUpsertInput,
  SshTrustHostKeyEntry,
  SshVaultFullSnapshot,
  SshVaultServer,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type SshVaultRpcCaller = (method: string, params: Object | null) => Promise<Object | null>;

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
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
    if (typeof v[i] === 'string' && (v[i] as string).length > 0) {
      out.push(v[i] as string);
    }
  }
  return out;
}

function parseTier(v: unknown): SshServerTier {
  return str(v).toLowerCase() === 'production' ? 'production' : 'standard';
}

function parseAuthType(v: unknown): SshAuthType | 'key_file' | undefined {
  const s = str(v).toLowerCase();
  if (s === 'password' || s === 'managed_password') return 'password';
  if (s === 'agent' || s === 'ssh_agent') return 'agent';
  if (s === 'key' || s === 'managed_key') return 'key';
  if (s === 'key_file') return 'key_file';
  return undefined;
}

function parseAgentProvider(v: unknown): SshAgentProvider | undefined {
  const s = str(v).toLowerCase();
  if (s === 'system' || s === '1password' || s === 'bitwarden' || s === 'custom') {
    return s;
  }
  return undefined;
}

function parseHostKey(raw: unknown): SshHostKey | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const fingerprint = str(o.fingerprint) || str(o.sha256);
  if (fingerprint.length === 0) return undefined;
  return {
    algorithm: str(o.algorithm) || str(o.keyType) || 'ssh-ed25519',
    fingerprint,
    verifiedAt: num(o.verifiedAt, num(o.trustedAt, 0)),
  };
}

export function parseSshVaultServer(raw: unknown): SshVaultServer | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  const host = optStr(o.host) ?? optStr(o.hostname);
  if (!id || !host) return undefined;
  const alias = str(o.alias) || host || id;
  return {
    id,
    alias,
    name: optStr(o.name),
    fromSshConfig: str(o.signIn) === 'ssh_config' || str(o.source) === 'ssh_config',
    signsInBySshConfig: str(o.signIn) === 'ssh_config',
    host,
    port: Math.max(1, Math.round(num(o.port, 22))),
    username: str(o.username) || str(o.user),
    tier: parseTier(o.tier),
    credentialId: optStr(o.credentialId),
    jumpServerId: optStr(o.jumpServerId) ?? optStr(o.bastionId),
    groups: strArray(o.groups ?? [o.group]),
    tags: strArray(o.tags),
    note: optStr(o.note),
    hostKey: parseHostKey(o.hostKey ?? o.pinnedHostKey),
    lastVerifiedAt: optNum(o.lastVerifiedAt),
    createdAt: num(o.createdAt, 0),
    updatedAt: num(o.updatedAt, 0),
    deletedAt: optNum(o.deletedAt),
  };
}

export function parseSshCredentialMeta(raw: unknown): SshCredentialMeta | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = optStr(o.id);
  const label = optStr(o.name) ?? optStr(o.label);
  const authType = parseAuthType(o.authType ?? o.kind);
  const agentProvider = parseAgentProvider(o.agentProvider);
  if (!id || !label || !authType) return undefined;
  if (authType === 'agent' && o.agentProvider !== undefined && !agentProvider) return undefined;
  return {
    id,
    label,
    keyFilePath: optStr(o.keyFilePath),
    hasPassphrase: typeof o.hasPassphrase === 'boolean' ? o.hasPassphrase : undefined,
    authType,
    agentProvider,
    customAgentSocket: optStr(o.agentSocketPath) ?? optStr(o.customAgentSocket),
    agentPublicKey: optStr(o.agentPublicKey),
    hasSecret: bool(o.hasSecret, bool(o.secretSet, true)),
    createdAt: num(o.createdAt, 0),
    updatedAt: num(o.updatedAt, 0),
    deletedAt: optNum(o.deletedAt),
  };
}

export function parseSshVaultSnapshot(raw: unknown): SshVaultFullSnapshot {
  const o = obj(raw);
  const inner = obj(o?.vault) ?? o;
  if (!inner || !Array.isArray(inner.servers) || !Array.isArray(inner.credentials)) {
    throw new Error('Invalid SSH vault');
  }
  const servers: SshVaultServer[] = [];
  const mismatchServerIds = strArray(inner.mismatchServerIds);
  for (const row of inner.servers) {
    const server = parseSshVaultServer(row);
    if (!server) throw new Error('Invalid SSH server');
    const check = obj(obj(row)?.lastCheck);
    if (server.deletedAt === undefined && check?.status === 'host_key_changed' &&
      !mismatchServerIds.includes(server.id)) mismatchServerIds.push(server.id);
    servers.push(server);
  }
  const credentials: SshCredentialMeta[] = [];
  for (const row of inner.credentials) {
    const credential = parseSshCredentialMeta(row);
    if (!credential) throw new Error('Invalid SSH credential');
    credentials.push(credential);
  }
  return {
    enabled: bool(inner.enabled, false),
    servers,
    credentials,
    activeLeasesCount: optNum(inner.activeLeasesCount),
    mismatchServerIds,
  };
}

function parseProbeStatus(v: unknown): SshProbeStatus {
  const s = str(v).toLowerCase();
  if (s === 'matched' || s === 'ok' || s === 'verified') return 'matched';
  if (s === 'unverified' || s === 'new' || s === 'unknown') return 'unverified';
  if (s === 'mismatch' || s === 'changed') return 'mismatch';
  if (s === 'new_fingerprint') return 'unverified';
  if (s === 'auth_failed') return 'auth_failed';
  if (s === 'git_only') return 'git_only';
  if (s === 'unreachable' || s === 'timeout') return 'unreachable';
  return 'error';
}

function probeEndpoint(o: WireObject): string {
  const explicit = str(o.endpoint);
  if (explicit.length > 0) return explicit;
  const host = str(o.host).trim();
  if (host.length === 0) return '';
  const user = str(o.username).trim();
  const port = optNum(o.port);
  const userPrefix = user.length > 0 ? `${user}@` : '';
  const portSuffix = port !== undefined && port > 0 && Math.round(port) !== 22
    ? `:${Math.round(port)}`
    : '';
  return `${userPrefix}${host}${portSuffix}`;
}

export function parseSshProbeResults(raw: unknown): SshProbeResult[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.results ?? obj(raw)?.probes;
  if (!Array.isArray(arr)) return [];
  const out: SshProbeResult[] = [];
  for (let i = 0; i < arr.length; i++) {
    const o = obj(arr[i]);
    if (o === undefined) continue;
    const serverId = str(o.serverId) || str(o.id);
    if (serverId.length === 0) continue;
    out.push({
      serverId,
      alias: str(o.alias) || serverId,
      endpoint: probeEndpoint(o),
      publicKeyBase64: optStr(o.publicKeyBase64),
      hostPattern: optStr(o.hostPattern),
      status: parseProbeStatus(o.status),
      expectedAlgorithm: optStr(o.expectedAlgorithm),
      expectedFingerprint: optStr(o.expectedFingerprint),
      receivedAlgorithm: optStr(o.receivedAlgorithm) ?? optStr(o.algorithm),
      receivedFingerprint: optStr(o.receivedFingerprint) ?? optStr(o.fingerprint),
      latencyMs: optNum(o.latencyMs),
      error: optStr(o.error),
    });
  }
  return out;
}

export function parseSshAuditRecords(raw: unknown): SshAuditRecord[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.records ?? obj(raw)?.entries ?? obj(raw)?.items;
  if (!Array.isArray(arr)) return [];
  const out: SshAuditRecord[] = [];
  for (let i = 0; i < arr.length; i++) {
    const o = obj(arr[i]);
    if (o === undefined) continue;
    out.push({
      id: str(o.id) || `audit-${i}`,
      timestamp: num(o.timestamp, num(o.at, num(o.createdAt, 0))),
      action: str(o.action) || str(o.kind) || 'other',
      servers: strArray(o.servers),
      summary: str(o.summary),
      ok: typeof o.ok === 'boolean' ? o.ok : undefined,
      serverId: optStr(o.serverId),
      serverAlias: optStr(o.serverAlias) ?? optStr(o.alias),
      sessionId: optStr(o.sessionId),
      agentName: optStr(o.agentName),
      deviceName: optStr(o.deviceName),
      command: optStr(o.command),
      path: optStr(o.path),
      exitCode: o.exitCode === null ? null : optNum(o.exitCode),
      status: optStr(o.status),
      detail: optStr(o.detail) ?? optStr(o.message),
    });
  }
  return out;
}

export function parseSshPortForwards(raw: unknown): SshPortForward[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.forwards;
  if (!Array.isArray(arr)) return [];
  const out: SshPortForward[] = [];
  for (let i = 0; i < arr.length; i++) {
    const o = obj(arr[i]);
    if (o === undefined) continue;
    const id = str(o.id);
    if (id.length === 0) continue;
    out.push({
      id,
      serverId: str(o.serverId),
      serverAlias: str(o.serverAlias) || str(o.alias) || str(o.serverId),
      localHost: str(o.localHost) || '127.0.0.1',
      localPort: Math.max(0, Math.round(num(o.localPort, 0))),
      remoteHost: str(o.remoteHost) || '127.0.0.1',
      remotePort: Math.max(0, Math.round(num(o.remotePort, 0))),
      openedAt: num(o.openedAt, num(o.createdAt, 0)),
      bytesIn: optNum(o.bytesIn),
      bytesOut: optNum(o.bytesOut),
      sessionId: optStr(o.sessionId),
    });
  }
  return out;
}

export function parseSshLeases(raw: unknown): SshAccessLease[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.leases;
  if (!Array.isArray(arr)) return [];
  const out: SshAccessLease[] = [];
  for (let i = 0; i < arr.length; i++) {
    const o = obj(arr[i]);
    if (o === undefined) continue;
    const id = str(o.id);
    if (id.length === 0) continue;
    const level: SshAccessLevel = str(o.level) === 'exec' ? 'exec' : 'read';
    out.push({
      id,
      sessionId: str(o.sessionId),
      agentName: str(o.agentName),
      serverIds: strArray(o.serverIds),
      serverAliases: strArray(o.serverAliases),
      groupLabel: optStr(o.groupLabel),
      tier: parseTier(o.tier),
      level,
      createdAt: num(o.createdAt, 0),
      expiresAt: o.expiresAt === null ? null : optNum(o.expiresAt) ?? null,
      approvedByDevice: str(o.approvedByDevice),
    });
  }
  return out;
}

export function encodeSshServerUpsertInput(input: SshServerUpsertInput): WireObject {
  const out: WireObject = {
    host: input.host.trim(),
    port: input.port,
    username: input.username,
    tier: input.tier,
  };
  if (input.id !== undefined) out.id = input.id;
  if (input.alias !== undefined) out.alias = input.alias;
  if (input.name !== undefined) out.name = input.name.trim() || null;
  if (input.signsInBySshConfig !== undefined) {
    out.signIn = input.signsInBySshConfig ? 'ssh_config' : 'credential';
    out.credentialId = input.signsInBySshConfig ? null : input.credentialId || null;
  } else if (input.credentialId !== undefined) out.credentialId = input.credentialId;
  if (input.jumpServerId !== undefined) out.jumpServerId = input.jumpServerId;
  if (input.groups !== undefined) out.groups = input.groups;
  if (input.tags !== undefined) out.tags = input.tags;
  if (input.note !== undefined) out.note = input.note;
  return out;
}

export function encodeSshCredentialUpsertInput(input: SshCredentialUpsertInput): WireObject {
  const out: WireObject = { name: input.label };
  if (input.id !== undefined) out.id = input.id;
  if (input.authType === 'key') {
    out.authType = 'managed_key';
    if (input.secret) {
      out.privateKey = input.secret;
      if (input.passphrase) out.passphrase = input.passphrase;
    }
  } else if (input.authType === 'password') {
    out.authType = 'managed_password';
    if (input.secret) out.password = input.secret;
  } else if (input.authType === 'agent') {
    const provider = input.agentProvider ?? 'system';
    if (provider !== 'system' && provider !== '1password' && provider !== 'custom') {
      throw new Error('Unsupported SSH agent');
    }
    out.authType = 'ssh_agent';
    out.agentProvider = provider;
    if (provider !== 'system' && input.customAgentSocket) out.agentSocketPath = input.customAgentSocket;
    if (input.agentPublicKey) out.agentPublicKey = input.agentPublicKey;
  } else {
    throw new Error('Unsupported SSH credential');
  }
  return out;
}

export async function fetchSshVault(rpc: SshVaultRpcCaller): Promise<SshVaultFullSnapshot> {
  return parseSshVaultSnapshot(await rpc('sshVault.get', null));
}

// Keep the original discovery objects. The host rechecks configFile and resolves jumpAlias.
export interface SshImportCandidate {
  alias: string;
  host: string;
  port: number;
  username: string;
  jumpAlias?: string;
  gitOnly?: boolean;
  alreadyAdded?: boolean;
}

export type SshConfigDiscovery =
  | { state: 'ok'; candidates: SshImportCandidate[]; nonAsciiHosts: string[] }
  | { state: 'failed'; reason: string };

export interface SshImportResult {
  imported: Object[];
  skipped: string[];
}

export async function discoverSshConfig(rpc: SshVaultRpcCaller): Promise<SshConfigDiscovery> {
  const result = obj(await rpc('sshVault.discoverConfig', null));
  if (result?.state === 'failed') return { state: 'failed', reason: str(result.reason) };
  if (result?.state !== 'ok' || !Array.isArray(result.candidates)) throw new Error('Invalid SSH discovery');
  const candidates = result.candidates as SshImportCandidate[];
  for (const item of candidates) {
    if (!item || typeof item.alias !== 'string' || typeof item.host !== 'string' ||
      typeof item.username !== 'string' || !Number.isFinite(item.port)) throw new Error('Invalid SSH candidate');
  }
  return { state: 'ok', candidates, nonAsciiHosts: strArray(result.nonAsciiHosts) };
}

export function importedSshAliases(imported: Object[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < imported.length; i++) {
    out.push(str(obj(imported[i])?.alias));
  }
  return out;
}

export async function importSshServers(
  rpc: SshVaultRpcCaller,
  candidates: SshImportCandidate[],
): Promise<SshImportResult> {
  const params: WireObject = { candidates };
  const result = obj(await rpc('sshVault.importServers', params));
  if (!result || !Array.isArray(result.imported) || !Array.isArray(result.skipped) ||
    result.imported.length + result.skipped.length !== candidates.length ||
    result.skipped.some((alias: string) => typeof alias !== 'string')) {
    throw new Error('Invalid SSH import result');
  }
  return { imported: result.imported, skipped: result.skipped };
}

export async function setSshVaultEnabled(rpc: SshVaultRpcCaller, enabled: boolean): Promise<SshVaultFullSnapshot> {
  const params: WireObject = { enabled };
  return parseSshVaultSnapshot(await rpc('sshVault.setEnabled', params as Object));
}

export async function upsertSshServer(
  rpc: SshVaultRpcCaller,
  input: SshServerUpsertInput,
): Promise<SshVaultServer> {
  const params: WireObject = { input: encodeSshServerUpsertInput(input) };
  const raw = obj(await rpc('sshVault.upsertServer', params as Object));
  const port = optNum(raw?.port);
  if (!raw || !optStr(raw.alias) || !optStr(raw.host) || !optStr(raw.username) ||
    !port || !Number.isInteger(port) || port < 1 || port > 65535 ||
    !Array.isArray(raw.groups) || typeof raw.note !== 'string' ||
    (raw.tier !== 'standard' && raw.tier !== 'production')) {
    throw new Error('Invalid SSH server reply');
  }
  const server = parseSshVaultServer(raw);
  if (!server || server.deletedAt || (input.id !== undefined && input.id !== server.id)) {
    throw new Error('Unexpected SSH server');
  }
  return server;
}

export async function deleteSshServers(
  rpc: SshVaultRpcCaller,
  ids: string[],
): Promise<SshVaultFullSnapshot> {
  const params: WireObject = { ids };
  return parseSshVaultSnapshot(await rpc('sshVault.deleteServers', params as Object));
}

export async function trustSshHostKeys(
  rpc: SshVaultRpcCaller,
  entries: SshTrustHostKeyEntry[],
): Promise<SshVaultFullSnapshot> {
  const encoded: WireObject[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const item: WireObject = {
      serverId: e.serverId,
      algorithm: e.algorithm,
      fingerprint: e.fingerprint,
    };
    item.replace = e.replaceExisting === true;
    if (e.publicKeyBase64 !== undefined) item.publicKeyBase64 = e.publicKeyBase64;
    if (e.hostPattern !== undefined) item.hostPattern = e.hostPattern;
    encoded.push(item);
  }
  const params: WireObject = { entries: encoded };
  return parseSshVaultSnapshot(await rpc('sshVault.trustHostKeys', params as Object));
}

export async function upsertSshCredential(
  rpc: SshVaultRpcCaller,
  input: SshCredentialUpsertInput,
): Promise<SshCredentialMeta> {
  const encoded = encodeSshCredentialUpsertInput(input);
  const params: WireObject = { input: encoded };
  const raw = obj(await rpc('sshVault.upsertCredential', params as Object));
  if (!raw || !optStr(raw.name) || raw.authType !== encoded.authType || optNum(raw.updatedAt) === undefined) {
    throw new Error('Invalid SSH credential reply');
  }
  const credential = parseSshCredentialMeta(raw);
  if (!credential || credential.deletedAt || (input.id !== undefined && input.id !== credential.id) ||
    (input.authType === 'agent' && (credential.agentProvider ?? 'system') !== encoded.agentProvider)) {
    throw new Error('Unexpected SSH credential');
  }
  return credential;
}

export async function deleteSshCredential(
  rpc: SshVaultRpcCaller,
  id: string,
): Promise<SshVaultFullSnapshot> {
  const params: WireObject = { id };
  return parseSshVaultSnapshot(await rpc('sshVault.deleteCredential', params as Object));
}

export async function querySshAudit(
  rpc: SshVaultRpcCaller,
  query: SshAuditQuery,
): Promise<SshAuditRecord[]> {
  const q: WireObject = {};
  const search = query.query ?? query.search;
  if (search !== undefined && search.trim().length > 0) q.query = search.trim();
  if (query.action !== undefined && query.action.length > 0) q.action = query.action;
  if (query.serverId !== undefined && query.serverId.length > 0) q.serverId = query.serverId;
  if (query.limit !== undefined) q.limit = query.limit;
  if (query.offset !== undefined) q.offset = query.offset;
  const params: WireObject = { query: q };
  return parseSshAuditRecords(await rpc('sshVault.queryAudit', params as Object));
}

export async function exportSshAuditJsonl(rpc: SshVaultRpcCaller): Promise<string> {
  const res = await rpc('sshVault.exportAudit', null);
  if (typeof res === 'string') return res;
  const o = obj(res);
  const text = o?.jsonl ?? o?.text ?? o?.data;
  if (typeof text !== 'string') throw new Error('Invalid SSH audit export response');
  return text;
}

export async function probeSshServers(
  rpc: SshVaultRpcCaller,
  serverIds: string[],
): Promise<SshProbeResult[]> {
  const params: WireObject = { serverIds };
  return parseSshProbeResults(await rpc('ssh.probeServers', params as Object));
}

export async function listSshForwards(rpc: SshVaultRpcCaller): Promise<SshPortForward[]> {
  return parseSshPortForwards(await rpc('ssh.listForwards', {}));
}

export async function stopSshForward(rpc: SshVaultRpcCaller, id: string): Promise<void> {
  const params: WireObject = { id };
  await rpc('ssh.stopForward', params as Object);
}

export async function listSshLeases(rpc: SshVaultRpcCaller): Promise<SshAccessLease[]> {
  return parseSshLeases(await rpc('ssh.listLeases', {}));
}

export async function revokeAllSshLeases(rpc: SshVaultRpcCaller): Promise<void> {
  const params: WireObject = { all: true };
  await rpc('ssh.revokeLease', params as Object);
}

export async function revokeSshLease(rpc: SshVaultRpcCaller, leaseId: string): Promise<void> {
  const params: WireObject = { leaseId };
  await rpc('ssh.revokeLease', params as Object);
}
