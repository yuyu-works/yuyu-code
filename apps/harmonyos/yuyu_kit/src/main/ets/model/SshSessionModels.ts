
import type { FromDevice } from './ThreadRequestModels';

export type SshServerTier = 'standard' | 'production';

export type SshAccessLevel = 'read' | 'exec';

export type SshLeaseDurationMinutes = 15 | 30 | 0;

export type SshAccessDecision = 'allow' | 'allow_readonly' | 'deny';

export type SshExecDecision = 'run' | 'deny';

export type SshRolloutDecision = 'continue' | 'stop';

export interface SshEntryTarget {
  id: string;
  alias: string;
  endpoint: string;
  tier: SshServerTier;
  jumpAlias?: string;
}

export interface SshHighRiskMatch {
  id: string;
  label: string;
}

export interface SshAccessLease {
  id: string;
  sessionId: string;
  agentName: string;
  serverIds: string[];
  serverAliases: string[];
  groupLabel?: string;
  tier: SshServerTier;
  level: SshAccessLevel;
  createdAt: number;
  expiresAt: number | null;
  approvedByDevice: string;
}

export type SshAccessOutcomeKind = 'granted' | 'denied' | 'expired' | 'ended';

export interface SshAccessOutcome {
  kind: SshAccessOutcomeKind;
  leaseId?: string;
  level?: SshAccessLevel;
  durationMinutes?: SshLeaseDurationMinutes;
  revoked?: boolean;
  closedConnections?: number;
}

export interface SshAccessEntry {
  id: string;
  targets: SshEntryTarget[];
  groupLabel?: string;
  requestedLevel: SshAccessLevel;
  reason: string;
  defaultDurationMinutes: SshLeaseDurationMinutes;
  expiresAt: number;
  outcome: SshAccessOutcome | null;
  device?: FromDevice;
  after: string | null;
}

export type SshExecPhase =
  | 'pending_exec'
  | 'canary_running'
  | 'pending_rollout'
  | 'rolling'
  | 'settled';

export type SshExecNodeStatus = 'ok' | 'failed' | 'timeout' | 'skipped' | 'cancelled';

export interface SshExecNodeOutcome {
  serverId: string;
  alias: string;
  status: SshExecNodeStatus;
  exitCode: number | null;
  durationMs: number;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  error?: string;
}

export interface SshExecProgress {
  completed: number;
  total: number;
  currentAlias?: string;
}

export type SshExecOutcomeKind =
  | 'done'
  | 'stopped_on_error'
  | 'canary_stopped'
  | 'cancelled'
  | 'denied'
  | 'expired'
  | 'ended';

export interface SshExecOutcome {
  kind: SshExecOutcomeKind;
  nodes?: SshExecNodeOutcome[];
  stoppedAtAlias?: string;
  durationMs?: number;
}

export interface SshExecEntry {
  id: string;
  targets: SshEntryTarget[];
  command: string;
  cwd?: string;
  hasProduction: boolean;
  highRiskMatches: SshHighRiskMatch[];
  defaultCanary: boolean;
  canaryTargetAlias: string;
  fullAccessOverride: boolean;
  expiresAt: number | null;
  phase: SshExecPhase;
  canaryResult?: SshExecNodeOutcome;
  progress?: SshExecProgress;
  outcome: SshExecOutcome | null;
  device?: FromDevice;
  after: string | null;
}

export type SshAlertKind = 'host_key_mismatch' | 'unverified_host';

export interface SshAlertEntry {
  id: string;
  alertKind: SshAlertKind;
  serverId: string;
  alias: string;
  endpoint: string;
  expectedAlgorithm?: string;
  expectedFingerprint?: string;
  receivedAlgorithm?: string;
  receivedFingerprint?: string;
  after: string | null;
}

export interface SshExecNodeCounts {
  succeeded: number;
  failed: number;
  skipped: number;
}

export function sshAccessHasProduction(entry: SshAccessEntry): boolean {
  for (let i = 0; i < entry.targets.length; i++) {
    if (entry.targets[i].tier === 'production') return true;
  }
  return false;
}

export function sshExecIsRunningPhase(phase: SshExecPhase): boolean {
  return phase === 'canary_running' || phase === 'rolling';
}

export function sshExecCountNodes(nodes: SshExecNodeOutcome[] | undefined): SshExecNodeCounts {
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  if (nodes === undefined) {
    return { succeeded, failed, skipped };
  }
  for (let i = 0; i < nodes.length; i++) {
    const status = nodes[i].status;
    if (status === 'ok') succeeded += 1;
    else if (status === 'failed' || status === 'timeout') failed += 1;
    else skipped += 1;
  }
  return { succeeded, failed, skipped };
}

export function sshExecNodePreview(node: SshExecNodeOutcome): string {
  const parts: string[] = [];
  if (node.stdout !== undefined && node.stdout.trim().length > 0) parts.push(node.stdout.trim());
  if (node.stderr !== undefined && node.stderr.trim().length > 0) parts.push(node.stderr.trim());
  if (node.error !== undefined && node.error.trim().length > 0) parts.push(node.error.trim());
  return parts.join('\n').trim();
}

export function sshExecRemainingCount(entry: SshExecEntry): number {
  return Math.max(0, entry.targets.length - 1);
}

export function sshLeaseIsActive(leases: SshAccessLease[], leaseId: string | undefined): boolean {
  if (leaseId === undefined || leaseId.length === 0) return false;
  for (let i = 0; i < leases.length; i++) {
    if (leases[i].id === leaseId) return true;
  }
  return false;
}

// ============================================================================
// ============================================================================

export type SshBuiltInToolName =
  | 'ssh_list_servers'
  | 'ssh_request_access'
  | 'ssh_read_file'
  | 'ssh_exec';

export interface SshBuiltInToolLabel {
  tool: SshBuiltInToolName;
  summary: string;
}

const CLAUDE_MCP_PATTERN = /^mcp__(\S+?)__(\S+)$/;
const AGY_KETTU_PATTERN = /^mcp_kettu_([a-z0-9_]+)$/;
const COLON_KETTU_PATTERN = /^kettu\s*[:：]\s*([a-z0-9_]+)$/;
const OTHER_KETTU_PATTERN = /^kettu([_./])([a-z0-9_]+)$/;

function asSshBuiltInToolName(name: string): SshBuiltInToolName | null {
  if (
    name === 'ssh_list_servers' ||
    name === 'ssh_request_access' ||
    name === 'ssh_read_file' ||
    name === 'ssh_exec'
  ) {
    return name;
  }
  return null;
}

interface ParsedToolCall {
  server: string;
  tool: string;
  direct: boolean;
}

function parseKettuToolCall(title: string): ParsedToolCall | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) return null;
  const claude = CLAUDE_MCP_PATTERN.exec(trimmed);
  if (claude !== null) {
    return { server: claude[1], tool: claude[2], direct: true };
  }
  const agy = AGY_KETTU_PATTERN.exec(trimmed);
  if (agy !== null) {
    return { server: 'kettu', tool: agy[1], direct: true };
  }
  const colon = COLON_KETTU_PATTERN.exec(trimmed);
  if (colon !== null) {
    return { server: 'kettu', tool: colon[1], direct: true };
  }
  const other = OTHER_KETTU_PATTERN.exec(trimmed);
  if (other !== null) {
    return { server: 'kettu', tool: other[2], direct: other[1] !== '.' };
  }
  const bare = asSshBuiltInToolName(trimmed);
  if (bare !== null) {
    return { server: 'kettu', tool: bare, direct: true };
  }
  if (trimmed === 'call_kettu_tool') {
    return { server: 'kettu', tool: 'call_kettu_tool', direct: true };
  }
  return null;
}

function parseJsonObject(rawInput: string | undefined): Record<string, unknown> | null {
  if (rawInput === undefined) return null;
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
  }
  return null;
}

function readWord(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function readWordList(value: unknown, separator: string): string {
  if (!Array.isArray(value)) return '';
  const parts: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const w = readWord(value[i]);
    if (w.length > 0) parts.push(w);
  }
  return parts.join(separator);
}

export function parseSshBuiltInTool(title: string, rawInput?: string): SshBuiltInToolLabel | null {
  const call = parseKettuToolCall(title);
  if (call === null || call.server !== 'kettu') return null;

  let resolvedTool: string = call.tool;
  let args: Record<string, unknown> | null = call.direct ? parseJsonObject(rawInput) : null;

  if (resolvedTool === 'call_kettu_tool' && args !== null) {
    const innerTool = readWord(args['tool']);
    const innerArgs = args['arguments'];
    if (
      innerTool.length > 0 &&
      typeof innerArgs === 'object' &&
      innerArgs !== null &&
      !Array.isArray(innerArgs)
    ) {
      resolvedTool = innerTool;
      args = innerArgs as Record<string, unknown>;
    }
  }

  const sshTool = asSshBuiltInToolName(resolvedTool);
  if (sshTool === null) return null;

  let summary = '';
  if (args !== null) {
    if (sshTool === 'ssh_list_servers') {
      summary = readWord(args['group']) || readWord(args['query']);
    } else if (sshTool === 'ssh_request_access') {
      summary = readWordList(args['servers'], ', ');
    } else if (sshTool === 'ssh_read_file') {
      summary = readWord(args['path']) || readWord(args['server']);
    } else if (sshTool === 'ssh_exec') {
      summary = readWord(args['command']);
    }
  } else if (sshTool === 'ssh_exec' && call.direct && rawInput !== undefined) {
    const plain = rawInput.trim();
    if (plain.length > 0 && !plain.startsWith('{')) {
      summary = plain;
    }
  }

  return { tool: sshTool, summary };
}

export function sshBuiltInToolTitle(tool: SshBuiltInToolName, isZh: boolean): string {
  if (isZh) {
    switch (tool) {
      case 'ssh_list_servers': return '列出托管 SSH 服务器';
      case 'ssh_request_access': return '申请 SSH 访问授权';
      case 'ssh_read_file': return '读取远程 SSH 文件';
      case 'ssh_exec': return '执行 SSH 命令';
    }
  }
  switch (tool) {
    case 'ssh_list_servers': return 'List managed SSH servers';
    case 'ssh_request_access': return 'Request SSH access';
    case 'ssh_read_file': return 'Read remote SSH file';
    case 'ssh_exec': return 'Run SSH command';
  }
}

// ============================================================================
// Managed SSH Vault administration models (`SshVaultTypes.swift`, `sshVault.*`, `ssh.*`)
// ============================================================================

export type SshAuthType = 'password' | 'key' | 'agent';
export type SshAgentProvider = 'system' | '1password' | 'bitwarden' | 'custom';
export type SshProbeStatus = 'matched' | 'unverified' | 'mismatch' | 'auth_failed' | 'git_only' | 'unreachable' | 'error';

export interface SshHostKey {
  algorithm: string;
  fingerprint: string;
  verifiedAt: number;
}

export interface SshCredentialMeta {
  id: string;
  label: string;
  keyFilePath?: string;
  hasPassphrase?: boolean;
  // A host-local key file can be listed but is not a managed key the phone can edit.
  authType: SshAuthType | 'key_file';
  agentProvider?: SshAgentProvider;
  customAgentSocket?: string;
  agentPublicKey?: string;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface SshVaultServer {
  id: string;
  alias: string;
  name?: string;
  host: string;
  fromSshConfig: boolean;
  signsInBySshConfig: boolean;
  port: number;
  username: string;
  tier: SshServerTier;
  credentialId?: string;
  jumpServerId?: string;
  groups: string[];
  tags: string[];
  note?: string;
  hostKey?: SshHostKey;
  lastVerifiedAt?: number;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface SshVaultFullSnapshot {
  enabled: boolean;
  servers: SshVaultServer[];
  credentials: SshCredentialMeta[];
  activeLeasesCount?: number;
  mismatchServerIds: string[];
}

export interface SshServerUpsertInput {
  id?: string;
  alias?: string;
  name?: string;
  signsInBySshConfig?: boolean;
  host: string;
  port: number;
  username: string;
  tier: SshServerTier;
  credentialId?: string;
  jumpServerId?: string;
  groups?: string[];
  tags?: string[];
  note?: string;
}

export interface SshCredentialUpsertInput {
  id?: string;
  label: string;
  authType: SshAuthType;
  secret?: string;
  passphrase?: string;
  agentProvider?: SshAgentProvider;
  customAgentSocket?: string;
  agentPublicKey?: string;
}

export interface SshTrustHostKeyEntry {
  serverId: string;
  publicKeyBase64?: string;
  hostPattern?: string;
  algorithm: string;
  fingerprint: string;
  replaceExisting?: boolean;
}

export interface SshAuditRecord {
  id: string;
  timestamp: number;
  action: string;
  servers: string[];
  summary: string;
  ok?: boolean;
  serverId?: string;
  serverAlias?: string;
  sessionId?: string;
  agentName?: string;
  deviceName?: string;
  command?: string;
  path?: string;
  exitCode?: number | null;
  status?: string;
  detail?: string;
}

export interface SshAuditQuery {
  search?: string;
  query?: string;
  action?: string;
  serverId?: string;
  limit?: number;
  offset?: number;
}

export interface SshProbeResult {
  serverId: string;
  publicKeyBase64?: string;
  hostPattern?: string;
  alias: string;
  endpoint: string;
  status: SshProbeStatus;
  expectedAlgorithm?: string;
  expectedFingerprint?: string;
  receivedAlgorithm?: string;
  receivedFingerprint?: string;
  latencyMs?: number;
  error?: string;
}

export interface SshPortForward {
  id: string;
  serverId: string;
  serverAlias: string;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  openedAt: number;
  bytesIn?: number;
  bytesOut?: number;
  sessionId?: string;
}

export function sshVaultServerName(server: SshVaultServer): string {
  return server.name !== undefined ? server.name : server.alias;
}

/** The port as typed, 22 when left empty, or undefined when it is no port. */
export function sshPortFrom(typed: string): number | undefined {
  const digits = typed.trim();
  if (digits.length === 0) return 22;
  if (!/^\d{1,5}$/.test(digits)) return undefined;
  const port = Number(digits);
  return port >= 1 && port <= 65535 ? port : undefined;
}

export function sshServerEndpoint(server: SshVaultServer): string {
  const userPrefix = server.username.trim().length > 0 ? `${server.username.trim()}@` : '';
  const portSuffix = server.port > 0 && server.port !== 22 ? `:${server.port}` : '';
  return `${userPrefix}${server.host}${portSuffix}`;
}

export function activeSshVaultServers(servers: SshVaultServer[]): SshVaultServer[] {
  const out: SshVaultServer[] = [];
  for (let i = 0; i < servers.length; i++) {
    if (servers[i].deletedAt === undefined || servers[i].deletedAt === 0) {
      out.push(servers[i]);
    }
  }
  return out;
}

export function activeSshVaultCredentials(credentials: SshCredentialMeta[]): SshCredentialMeta[] {
  const out: SshCredentialMeta[] = [];
  for (let i = 0; i < credentials.length; i++) {
    if (credentials[i].deletedAt === undefined || credentials[i].deletedAt === 0) {
      out.push(credentials[i]);
    }
  }
  return out;
}

/**
 * Security guard for SSH host-key verification:
 * Returns true only when there is at least one trustable probe (`unverified` or `mismatch`)
 * AND every `mismatch` probe has been explicitly acknowledged in `confirmedMismatchIds`.
 */
export function canTrustSshProbes(
  probes: SshProbeResult[],
  confirmedMismatchIds: string[],
): boolean {
  let trustableCount = 0;
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];
    if (p.status === 'unverified') {
      if (p.receivedFingerprint !== undefined && p.receivedFingerprint.length > 0) {
        trustableCount++;
      }
    } else if (p.status === 'mismatch') {
      if (p.receivedFingerprint === undefined || p.receivedFingerprint.length === 0) {
        return false;
      }
      if (!confirmedMismatchIds.includes(p.serverId)) {
        return false;
      }
      trustableCount++;
    }
  }
  return trustableCount > 0;
}

/**
 * Collects host-key trust entries only for probes eligible to be trusted (`unverified` or
 * explicitly confirmed `mismatch`). Non-verifying statuses such as `git_only`, `unreachable`,
 * and `error` never produce trust entries.
 */
export function trustableSshHostKeyEntries(
  probes: SshProbeResult[],
  confirmedMismatchIds: string[],
): SshTrustHostKeyEntry[] {
  if (!canTrustSshProbes(probes, confirmedMismatchIds)) return [];
  const entries: SshTrustHostKeyEntry[] = [];
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];
    if ((p.status === 'unverified' || p.status === 'mismatch')
      && p.receivedFingerprint !== undefined && p.receivedFingerprint.length > 0) {
      const entry: SshTrustHostKeyEntry = {
        serverId: p.serverId,
        algorithm: p.receivedAlgorithm ?? 'ssh-ed25519',
        fingerprint: p.receivedFingerprint,
        replaceExisting: p.status === 'mismatch',
      };
      if (p.publicKeyBase64 !== undefined) entry.publicKeyBase64 = p.publicKeyBase64;
      if (p.hostPattern !== undefined) entry.hostPattern = p.hostPattern;
      entries.push(entry);
    }
  }
  return entries;
}
