// Host administration domain models, diagnostics, own-relay validation, sharing,
// plugins, agents/harnesses/providers, and per-host notification choices.
// Ported 1:1 from Kettu for iOS (`HostAdminTypes.swift`, `HarnessTypes.swift`,
// `Sharing.swift`, `PluginTypes.swift`, `HostNotifications.swift`).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import type { RelayGroup, RelayRoutingMode } from '../protocol/ProtocolTypes';
import { parseHttpOrigin, RELAY_URL, trustedRelay } from '../protocol/Relay';
import { isValidPin, pinnedTarget } from '../protocol/RelayPin';
import type { PluginSetting } from './BotModelsV2';
import type { ComputerUseAllowedApp } from './ComputerUseState';
import type { PluginMemoryBackendDecl } from './MemoryModels';
import type { RemoteInboxSettings } from './RemoteFilesSyncModels';
import type { MemoryLayer } from './ThreadRequestModels';
import { isForbiddenOwnRelayHost } from '../yuyu/YuyuBrand';

export type HostKind = 'desktop' | 'daemon' | 'other';

export interface HostAccountInfo {
  email: string;
}

export interface HostDetails {
  name: string;
  system: string;
  arch: string;
  version: string;
  kind: HostKind;
  deviceId: string;
  cloudEnabled?: boolean;
  computerUse?: boolean;
  account?: HostAccountInfo;
  sharing?: boolean;
  remoteDataControl?: boolean;
  configSync?: boolean;
  ownRelay?: boolean;
  dualRelay?: boolean;
  multiRelay?: boolean;
  relayMeasure?: boolean;
}

// ---------------------------------------------------------------------------
// Host Diagnostics & Debug Mode (iOS PR #90)
// ---------------------------------------------------------------------------

export interface ReportRecording {
  startedAt: number;
  sessionId?: string;
}

export interface RecordedSpan {
  from: number;
  to: number;
}

export interface HostDebugStatus {
  cdpKind?: string;
  cdpPort?: number;
  inspectors: number[];
  file?: string;
}

export interface HostDiagnosticsStatus {
  recording?: ReportRecording;
  verboseUntil?: number;
  logsPath?: string;
  debugMode?: HostDebugStatus;
}

export interface DiagnosticsStopRecordingResult {
  span?: RecordedSpan;
  status: HostDiagnosticsStatus;
}

export function isHostVerboseActive(status: HostDiagnosticsStatus, nowMs: number): boolean {
  return status.verboseUntil !== undefined && status.verboseUntil > nowMs;
}

export function hostVerboseHoursLeft(status: HostDiagnosticsStatus, nowMs: number): number {
  if (status.verboseUntil === undefined || status.verboseUntil <= nowMs) return 0;
  return Math.max(1, Math.ceil((status.verboseUntil - nowMs) / 3600000));
}

export function formatRecordingElapsed(startedAtMs: number, nowMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = minutes < 10 ? `0${minutes}` : `${minutes}`;
  const ss = seconds < 10 ? `0${seconds}` : `${seconds}`;
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function hostDebugSummaryPorts(debugMode: HostDebugStatus): number[] {
  const out: number[] = [];
  if (debugMode.cdpPort !== undefined) {
    out.push(debugMode.cdpPort);
  }
  for (let i = 0; i < debugMode.inspectors.length; i++) {
    const port = debugMode.inspectors[i];
    if (!out.includes(port)) out.push(port);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Host Problem Reports (`host.report` + `host.submitReport`)
// ---------------------------------------------------------------------------

export type ReportRangeKind = 'hour' | 'today' | 'twoDays' | 'span';

export interface ReportRange {
  kind: ReportRangeKind;
  from?: number;
  to?: number;
}

export type ReportExtraKind = 'titles' | 'messages' | 'verbose' | 'dumps';

export interface ReportExtra {
  titles: boolean;
  messages: boolean;
  verbose: boolean;
  dumps: boolean;
}

export function encodeReportExtrasList(extra: ReportExtra): ReportExtraKind[] {
  const out: ReportExtraKind[] = [];
  if (extra.titles) out.push('titles');
  if (extra.messages) out.push('messages');
  if (extra.verbose) out.push('verbose');
  if (extra.dumps) out.push('dumps');
  return out;
}

export interface DeviceReportFile {
  name: string;
  size: number;
}

export interface DeviceReport {
  files: DeviceReportFile[];
  size: number;
  ref?: string;
  zipBase64?: string;
}

export interface SubmittedReport {
  id: string;
  submittedAt?: string;
}

export interface ReportDraft {
  description: string;
  range: ReportRange;
  extra: ReportExtra;
  sessionId?: string;
  sessionTitle?: string;
}

// ---------------------------------------------------------------------------
// Host Settings (`settings.get` / `settings.update`)
// ---------------------------------------------------------------------------

export interface HostLightModelConfig {
  agent?: string;
  model?: string;
}

export interface HostSettingsGeneral {
  locale: string;
  theme: string;
  themeId: string;
  shellPath: string;
  defaultAgent: string;
  sessionSort: string;
  showAgentInList: boolean;
  lightModel?: HostLightModelConfig;
  promptSuggestions?: boolean;
  sessionTitles?: boolean;
}

export interface HostSettingsHarness {
  disabled: string[];
  disabledProviders: string[];
  binaries: Record<string, string>;
  colors: Record<string, string>;
  names: Record<string, string>;
  args: Record<string, string>;
  env: Record<string, Record<string, string>>;
  modes: Record<string, string>;
  models: Record<string, string>;
  effort: Record<string, string>;
}

export interface HostAddedAgent {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  color?: string;
}

export interface HostSettingsProxy {
  mode: string;
  url: string;
}

export interface HostSettingsTerminal {
  shell: string;
  fontSize: number;
}

export interface HostSettingsGit {
  commitStyle: string;
  prStyle: string;
  worktreeDirectory: string;
  defaultBranch: string;
}

export interface HostSettingsMcp {
  enabled: boolean;
  disabledTools: string[];
}

export interface HostSettingsUpdates {
  autoDownload: boolean;
  channel: string;
}

export interface HostSettingsUsage {
  enabled: boolean;
  alert: boolean;
}

export interface OwnRelayConfig {
  id: string;
  name: string | null;
  url: string;
  pin: string | null;
  enabled: boolean;
}

export const DEFAULT_RELAY_ORDER: ReadonlyArray<string> = ['official', 'community'];

/** Normalizes a host's `relayOrder` to include `'official'`, `'community'`, and every saved `own:<id>` once. */
export function normalizeRelayOrder(
  order: ReadonlyArray<string>,
  ownRelays: ReadonlyArray<OwnRelayConfig>,
): string[] {
  const validOwnIds = new Set<string>();
  for (let i = 0; i < ownRelays.length; i++) {
    validOwnIds.add(ownRelays[i].id);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    if (seen.has(slot)) {
      continue;
    }
    if (slot === 'official' || slot === 'community') {
      seen.add(slot);
      out.push(slot);
      continue;
    }
    if (slot.startsWith('own:')) {
      const id = slot.slice('own:'.length);
      if (validOwnIds.has(id)) {
        seen.add(slot);
        out.push(slot);
      }
    }
  }
  if (!seen.has('official')) {
    out.push('official');
  }
  if (!seen.has('community')) {
    out.push('community');
  }
  for (let i = 0; i < ownRelays.length; i++) {
    const slot = `own:${ownRelays[i].id}`;
    if (!seen.has(slot)) {
      seen.add(slot);
      out.push(slot);
    }
  }
  return out;
}

export interface HostSettingsRemote {
  enabled: boolean;
  relay: boolean;
  direct: boolean;
  directAddresses: string[];
  directPort: number;
  lan: boolean;
  /** Whether this host allows paired devices to open remote interactive terminals. */
  terminal?: boolean;
  /** Whether the host prevents idle sleep while remote access is active. */
  preventSleep?: boolean;
  /** Computer display name advertised to paired devices. */
  name?: string;
  discoverable?: boolean;
  ownRelayEnabled?: boolean;
  ownRelay?: string;
  ownRelayPin?: string;
  ownRelayAccessKeySet?: boolean;
  ownRelayInsecure?: boolean;
  /** Multi-relay routing policy (`'priority'` or `'auto'`). */
  relayMode?: RelayRoutingMode;
  /** Paid Official Relay tier enabled. */
  officialRelay?: boolean;
  /** Free Community Sponsored Relay tier enabled. */
  communityRelay?: boolean;
  /** Saved self-hosted relay configurations (0..8). */
  ownRelays?: OwnRelayConfig[];
  /** Unified relay priority order (`'official'`, `'community'`, `'own:<id>'`). */
  relayOrder?: string[];
  /** Selected relay ID for webhook delivery, or null for automatic. */
  webhookRelayId?: string | null;
  allowUserForwards?: boolean;
  allowLanForwards?: boolean;
  inbox?: RemoteInboxSettings;
}

export interface HostSettingsIdleSessions {
  enabled: boolean;
  minutes: number;
  maxLive?: number;
}

export interface HostSettingsWorkflow {
  enabled: boolean;
}

export interface HostSettingsCloud {
  enabled: boolean;
}

export interface HostSettingsComputerUse {
  enabled: boolean;
  pauseOnUse: boolean;
  stopShortcut: string;
  allowedApps: ComputerUseAllowedApp[];
}

export interface HostSettingsDiagnostics {
  verboseUntil?: number;
}

export interface HostSettings {
  general: HostSettingsGeneral;
  harness: HostSettingsHarness;
  addedAgents: HostAddedAgent[];
  proxy: HostSettingsProxy;
  terminal: HostSettingsTerminal;
  git: HostSettingsGit;
  mcp: HostSettingsMcp;
  updates: HostSettingsUpdates;
  usage: HostSettingsUsage;
  remote: HostSettingsRemote;
  idleSessions?: HostSettingsIdleSessions;
  workflow?: HostSettingsWorkflow;
  cloud?: HostSettingsCloud;
  computerUse?: HostSettingsComputerUse;
  diagnostics?: HostSettingsDiagnostics;
}

export interface HostSettingsGeneralPatch {
  locale?: string;
  theme?: string;
  themeId?: string;
  shellPath?: string;
  defaultAgent?: string;
  sessionSort?: string;
  showAgentInList?: boolean;
  lightModel?: HostLightModelConfig | null;
  promptSuggestions?: boolean;
  sessionTitles?: boolean;
}

export interface HostSettingsProxyPatch {
  mode?: string;
  url?: string;
}

export interface HostSettingsGitPatch {
  commitStyle?: string;
  prStyle?: string;
  worktreeDirectory?: string;
  defaultBranch?: string;
}

export interface HostSettingsMcpPatch {
  enabled?: boolean;
  disabledTools?: string[];
}

export interface HostSettingsUpdatesPatch {
  autoDownload?: boolean;
  channel?: string;
}

export interface HostSettingsUsagePatch {
  enabled?: boolean;
  alert?: boolean;
}

export interface HostSettingsRemotePatch {
  enabled?: boolean;
  relay?: boolean;
  direct?: boolean;
  lan?: boolean;
  terminal?: boolean;
  preventSleep?: boolean;
  discoverable?: boolean;
  ownRelayEnabled?: boolean;
  relayMode?: RelayRoutingMode;
  officialRelay?: boolean;
  communityRelay?: boolean;
  relayOrder?: string[];
  webhookRelayId?: string | null;
  directPort?: number;
  directAddresses?: string[];
  name?: string;
  allowUserForwards?: boolean;
  allowLanForwards?: boolean;
  inboxRequireConfirm?: boolean;
}

export interface HostSettingsIdleSessionsPatch {
  enabled?: boolean;
  minutes?: number;
  maxLive?: number | null;
}

export interface HostSettingsWorkflowPatch {
  enabled?: boolean;
}

export interface HostSettingsCloudPatch {
  enabled?: boolean;
}

export interface HostSettingsDiagnosticsPatch {
  verbose?: boolean;
}

export interface HostSettingsPatch {
  general?: HostSettingsGeneralPatch;
  proxy?: HostSettingsProxyPatch;
  git?: HostSettingsGitPatch;
  mcp?: HostSettingsMcpPatch;
  updates?: HostSettingsUpdatesPatch;
  usage?: HostSettingsUsagePatch;
  remote?: HostSettingsRemotePatch;
  idleSessions?: HostSettingsIdleSessionsPatch;
  workflow?: HostSettingsWorkflowPatch;
  cloud?: HostSettingsCloudPatch;
  diagnostics?: HostSettingsDiagnosticsPatch;
}

// ---------------------------------------------------------------------------
// Own Relay Validation & Link Parsing (`OwnRelayPages.swift`)
// ---------------------------------------------------------------------------

export type OwnRelayProblem =
  | 'address'
  | 'kettu'
  | 'http'
  | 'key'
  | 'unreachable'
  | 'certificate'
  | 'not_kettu'
  | 'protocol'
  | 'no_access_key'
  | 'key_refused'
  | 'duplicate'
  | 'limit_reached'
  | 'not_found'
  | 'invalid_name';

export interface AddOwnRelayInput {
  url: string;
  key: string | null;
  pin: string | null;
  name?: string | null;
}

export interface UpdateOwnRelayInput {
  id: string;
  name?: string | null;
  url?: string;
  key?: string | null;
  pin?: string | null;
  enabled?: boolean;
}

export interface OwnRelayCheck {
  ok: boolean;
  id?: string;
  url?: string;
  version?: string;
  pin?: string;
  tls?: boolean;
  features?: string[];
  problem?: string;
  error?: string;
  code?: string;
}

export interface OwnRelayParsedLink {
  url: string;
  pin?: string;
  accessKey?: string;
}

export interface OwnRelayDiscoveryLink {
  url: string;
  accessKey: string;
  pin?: string;
}

export type OwnRelayUrlProblem = 'empty' | 'scheme' | 'host' | 'path' | 'credentials';

const LOOPBACK_IPV4_RE = /^127\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/;

export function isOwnRelayLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '[::1]' || lower === '::1' || LOOPBACK_IPV4_RE.test(lower);
}

export function isOwnRelayOfficialHost(rawUrl: string): boolean {
  const parsed = parseHttpOrigin(rawUrl);
  if (parsed === null) return false;
  if (trustedRelay(parsed.origin, RELAY_URL)) return true;
  return isForbiddenOwnRelayHost(parsed.hostname);
}

export function ownRelayUrlProblem(raw: string): OwnRelayUrlProblem | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return 'empty';
  const match = trimmed.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (match === null) return 'scheme';
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const pathPart = match[3];
  if (scheme !== 'https' && scheme !== 'http') return 'scheme';
  if (authority.includes('@')) return 'credentials';
  if (authority.length === 0) return 'host';
  const hostOnly = authority.startsWith('[')
    ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.split(':')[0];
  if (hostOnly.length === 0) return 'host';
  if (pathPart.length > 0 && pathPart !== '/') return 'path';
  return undefined;
}

export function normalizeOwnRelayUrl(raw: string): string {
  const trimmed = raw.trim();
  const parsed = parseHttpOrigin(trimmed);
  if (parsed !== null) return parsed.origin;
  return trimmed.endsWith('/') ? trimmed.slice(0, trimmed.length - 1) : trimmed;
}

export function isOwnRelayAccessKey(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 16 || trimmed.length > 512) return false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  if (trimmed.startsWith('krk_')) {
    const body = trimmed.slice(4);
    const decoded = decodeBase64Url(body);
    return decoded !== null && decoded.length === 32 && encodeBase64Url(decoded) === body;
  }
  return true;
}

export function ownRelayKeyTail(accessKey: string): string {
  const trimmed = accessKey.trim();
  return trimmed.length >= 4 ? trimmed.slice(trimmed.length - 4) : '';
}

function safeDecodeUriPart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function parseOwnRelayLink(raw: string): OwnRelayParsedLink | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;

  const lowerTrimmed = trimmed.toLowerCase();
  if (lowerTrimmed.startsWith('yuyu://relay') || lowerTrimmed.startsWith('kettu://relay')) {
    const qIndex = trimmed.indexOf('?');
    if (qIndex < 0) return undefined;
    const query = trimmed.slice(qIndex + 1);
    const parts = query.split('&');
    let url = '';
    let pin: string | undefined = undefined;
    let accessKey: string | undefined = undefined;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = safeDecodeUriPart(part.slice(0, eq));
      const val = safeDecodeUriPart(part.slice(eq + 1));
      if (key === null || val === null) return undefined;
      if (key === 'url') url = val;
      else if (key === 'pin' && val.length > 0) pin = val;
      else if ((key === 'key' || key === 'accessKey') && val.length > 0) accessKey = val;
    }
    if (ownRelayUrlProblem(url) !== undefined || isOwnRelayOfficialHost(url)) return undefined;
    return { url: normalizeOwnRelayUrl(url), pin, accessKey };
  }

  const fragMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?#(.+)$/.exec(trimmed);
  if (fragMatch === null) return undefined;
  const scheme = fragMatch[1].toLowerCase();
  const authority = fragMatch[2];
  const pathPart = fragMatch[3];
  const queryPart = fragMatch[4];
  const fragment = fragMatch[5];

  if (scheme !== 'https' && scheme !== 'http') return undefined;
  if (authority.includes('@')) return undefined;
  if (pathPart.length > 0 && pathPart !== '/') return undefined;
  if (queryPart !== undefined && queryPart.length > 0) return undefined;

  const parsedOrigin = parseHttpOrigin(`${scheme}://${authority}`);
  if (parsedOrigin === null) return undefined;
  if (isOwnRelayOfficialHost(parsedOrigin.origin)) return undefined;
  if (parsedOrigin.protocol === 'http:' && !isOwnRelayLoopbackHost(parsedOrigin.hostname)) return undefined;

  const fragParts = fragment.split('&');
  let accessKey: string | undefined = undefined;
  let pin: string | undefined = undefined;
  for (let i = 0; i < fragParts.length; i++) {
    const item = fragParts[i];
    if (item.length === 0) continue;
    const eq = item.indexOf('=');
    if (eq <= 0) return undefined;
    const key = safeDecodeUriPart(item.slice(0, eq));
    const val = safeDecodeUriPart(item.slice(eq + 1));
    if (key === null || val === null || val.length === 0) return undefined;
    if (key === 'key' || key === 'accessKey') {
      if (accessKey !== undefined) return undefined;
      accessKey = val;
    } else if (key === 'pin') {
      if (pin !== undefined) return undefined;
      pin = val;
    }
  }

  if (accessKey === undefined || accessKey.trim() !== accessKey || !isOwnRelayAccessKey(accessKey)) {
    return undefined;
  }
  if (pin !== undefined) {
    if (parsedOrigin.protocol !== 'https:' || !isValidPin(pin) || pinnedTarget(parsedOrigin.origin) === null) {
      return undefined;
    }
  }
  return pin !== undefined
    ? { url: parsedOrigin.origin, accessKey, pin }
    : { url: parsedOrigin.origin, accessKey };
}

export function parseOwnRelayDiscoveryLink(raw: string): OwnRelayDiscoveryLink | undefined {
  const parsed = parseOwnRelayLink(raw);
  if (parsed === undefined || parsed.accessKey === undefined) return undefined;
  const key = parsed.accessKey.trim();
  if (key !== parsed.accessKey || !isOwnRelayAccessKey(key)) return undefined;
  const origin = parseHttpOrigin(parsed.url);
  if (origin === null || isOwnRelayOfficialHost(origin.origin)) return undefined;
  if (origin.protocol === 'http:' && !isOwnRelayLoopbackHost(origin.hostname)) return undefined;
  if (parsed.pin !== undefined) {
    if (origin.protocol !== 'https:' || !isValidPin(parsed.pin) || pinnedTarget(origin.origin) === null) {
      return undefined;
    }
    return { url: origin.origin, accessKey: key, pin: parsed.pin };
  }
  return { url: origin.origin, accessKey: key };
}

export function ownRelayDisplayName(url: string): string {
  const match = url.trim().match(/^https?:\/\/([^/?#]+)/i);
  return match !== null && match[1].length > 0 ? match[1] : url;
}

// ---------------------------------------------------------------------------
// Remote Activity, Pairing & Devices (`RemotePages.swift`)
// ---------------------------------------------------------------------------

export interface PairedDeviceInfo {
  id: string;
  name: string;
  model: string;
  appVersion: string;
  osVersion: string;
  pairedAt: number;
  lastSeenAt: number;
  online: boolean;
  thisDevice: boolean;
  via?: string;
}

export interface DeviceActivityEntry {
  id: string;
  time: number;
  kind: string;
  deviceId?: string;
  deviceName?: string;
  detail?: string;
}

export interface HostPairingLinkState {
  url: string;
  expiresAt: number;
  code?: string;
}

export interface PendingPairingRequest {
  id: string;
  deviceName: string;
  deviceModel: string;
  osVersion: string;
  appVersion: string;
  requestedAt: number;
  code?: string;
}

export interface HostRemoteOverview {
  enabled: boolean;
  relay: boolean;
  direct: boolean;
  lan: boolean;
  relayState?: string;
  relayUrl?: string;
  relayError?: string;
  ownRelay?: string;
  ownRelayPin?: string;
  ownRelayAccessKeySet?: boolean;
  ownRelayInsecure?: boolean;
  directAddresses: string[];
  directPort: number;
  devices: PairedDeviceInfo[];
  pairing?: HostPairingLinkState;
  pendingRequests: PendingPairingRequest[];
}

export interface RelayRegionSample {
  id: string;
  label?: string;
  url: string;
  rttMs?: number;
  reachable: boolean;
  selected?: boolean;
  group?: RelayGroup | 'main';
}

// ---------------------------------------------------------------------------
// Idle Release (`sessions.idleRelease`)
// ---------------------------------------------------------------------------

export interface IdleReleaseRule {
  id: string;
  label: string;
  active: boolean;
}

export interface IdleReleaseState {
  enabled: boolean;
  minutes: number;
  maxLive?: number;
  liveCount: number;
  releasedCount: number;
  rules: IdleReleaseRule[];
}

// ---------------------------------------------------------------------------
// Agents, Harnesses & Providers (`HarnessTypes.swift`, `AgentsPages.swift`)
// ---------------------------------------------------------------------------

export interface AgentCliInfo {
  found: boolean;
  path?: string;
  version?: string;
  source?: string;
}

export interface AgentPackageInfo {
  installed: boolean;
  version?: string;
  latest?: string;
  updateAvailable?: boolean;
  skippedVersion?: string;
}

export interface AgentApiKeyInfo {
  set: boolean;
  env?: string;
  hint?: string;
  source?: string;
}

export interface AgentAccountInfo {
  signedIn: boolean;
  email?: string;
  plan?: string;
  label?: string;
  needsLogin?: boolean;
}

export interface AgentInstallMethod {
  id: string;
  label: string;
  command?: string;
  recommended?: boolean;
}

export interface AgentTaskInfo {
  id: string;
  kind: string;
  status: string;
  message?: string;
  startedAt?: number;
  lines: string[];
}

export interface AgentProviderMethod {
  id: string;
  label: string;
  kind: string;
  url?: string;
  hint?: string;
}

export interface AgentProviderAccount {
  id: string;
  label: string;
  email?: string;
  active: boolean;
}

export interface AgentProviderInfo {
  id: string;
  name: string;
  connected: boolean;
  enabled: boolean;
  apiKey?: AgentApiKeyInfo;
  account?: AgentAccountInfo;
  accounts: AgentProviderAccount[];
  methods: AgentProviderMethod[];
  modelsCount?: number;
  note?: string;
}

export interface AgentAuthMethod {
  id: string;
  type: string;
  delegated: boolean;
  name?: string;
  description?: string;
  command?: string;
}

export interface RichAgentStatus {
  id: string;
  name: string;
  harnessId?: string;
  harnessName?: string;
  kind: string;
  available: boolean;
  enabled: boolean;
  custom: boolean;
  color?: string;
  command?: string;
  binary?: string;
  defaultMode?: string;
  defaultModel?: string;
  defaultEffort?: string;
  cli?: AgentCliInfo;
  pkg?: AgentPackageInfo;
  apiKey?: AgentApiKeyInfo;
  account?: AgentAccountInfo;
  signIn?: 'unknown' | 'signed-in' | 'required' | 'expired';
  credentialExpired?: boolean;
  officialDisabled?: boolean;
  authMethods?: AgentAuthMethod[];
  providers: AgentProviderInfo[];
  installMethods: AgentInstallMethod[];
  task?: AgentTaskInfo;
  updateAvailable: boolean;
  latestVersion?: string;
  skippedVersion?: string;
  supportsUninstall: boolean;
  supportsApiKey: boolean;
  supportsLogout: boolean;
  supportsClaudeSettings?: boolean;
  supportsAutoCompact?: boolean;
  error?: string;
}

export interface HostEnvironmentInfo {
  shellPath: string;
  detectedShell?: string;
  nodeVersion?: string;
  npmVersion?: string;
  gitVersion?: string;
  pathEntries: string[];
  updatedAt?: number;
}

export interface HarnessUninstallPlan {
  id: string;
  name: string;
  canUninstall: boolean;
  files: string[];
  warning?: string;
}

export interface LightAgentChoice {
  id: string;
  name: string;
  available: boolean;
  models: string[];
}

export interface ClaudeCompactRow {
  model: string;
  tokens?: number;
  percent?: number;
}

export interface ClaudeSettings {
  alwaysThinkingEnabled?: boolean;
  autoCompactPercent?: number;
  modelOverrides: ClaudeCompactRow[];
  rawKnown: boolean;
}

export interface AutoCompactRow {
  agentId: string;
  agentName: string;
  enabled: boolean;
  thresholdPercent?: number;
  thresholdTokens?: number;
}

export interface AutoCompactSettings {
  enabled: boolean;
  rows: AutoCompactRow[];
}

export interface AgentDotColor {
  id: string;
  hex: string;
}

export const AGENT_DOT_COLORS: AgentDotColor[] = [
  { id: 'slate', hex: '#64748B' },
  { id: 'ember', hex: '#D95D39' },
  { id: 'amber', hex: '#D97706' },
  { id: 'emerald', hex: '#10B981' },
  { id: 'teal', hex: '#0D9488' },
  { id: 'sky', hex: '#0284C7' },
  { id: 'indigo', hex: '#4F46E5' },
  { id: 'violet', hex: '#7C3AED' },
  { id: 'rose', hex: '#E11D48' },
];

export const COMPACT_PRESETS: number[] = [50, 65, 75, 80, 85, 90];

export function parseCompactInput(text: string): number | undefined {
  const cleaned = text.trim().replace('%', '');
  if (cleaned.length === 0) return undefined;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return undefined;
  const rounded = Math.round(parsed);
  if (rounded < 10 || rounded > 99) return undefined;
  return rounded;
}

// ---------------------------------------------------------------------------
// Sharing (`Sharing.swift`)
// ---------------------------------------------------------------------------

export type ShareAccess = 'private' | 'code' | 'public';
export type SharingTarget = 'kettu' | 'cloudflare' | 'other';

export interface PublishedArtifact {
  id: string;
  url: string;
  version: number;
  publishedAt: number;
  target: SharingTarget;
  otherAccount: boolean;
  accountEmail?: string;
  access: ShareAccess;
  code?: string;
  codeLocked: boolean;
}

export function publishedArtifactShortUrl(url: string): string {
  let out = url;
  if (out.startsWith('https://')) out = out.slice(8);
  else if (out.startsWith('http://')) out = out.slice(7);
  if (out.endsWith('/')) out = out.slice(0, out.length - 1);
  return out;
}

export interface SharingKettuStorage {
  used: number;
  limit: number;
}

export interface SharingKettuInfo {
  accountEmail?: string;
  storage?: SharingKettuStorage;
}

export interface SharingCloudflareInfo {
  accountId: string;
  subdomain: string;
  plainText: boolean;
}

export interface SharingAutoBlocked {
  id: string;
  reason: string;
}

export interface SharingAutoInfo {
  enabled: boolean;
  blocked: SharingAutoBlocked[];
}

export interface SharingStatus {
  kettu: SharingKettuInfo;
  cloudflare?: SharingCloudflareInfo;
  published: PublishedArtifact[];
  auto?: SharingAutoInfo;
}

export interface CloudflareAccountChoice {
  id: string;
  name: string;
  subdomain?: string;
}

export interface CloudflareConnectionResult {
  connected?: SharingStatus;
  choices?: CloudflareAccountChoice[];
  failedReason?: string;
  failedMessage?: string;
}

export function isCloudflareToken(token: string): boolean {
  if (token.length < 1 || token.length > 256) return false;
  for (let i = 0; i < token.length; i++) {
    const code = token.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Installed Plugins (`PluginTypes.swift`)
// ---------------------------------------------------------------------------

export type PluginSourceKind = 'local' | 'github' | 'kettu';

export interface PluginSource {
  kind: PluginSourceKind;
  path?: string;
  url?: string;
  id?: string;
}

export interface PluginItem {
  name: string;
  title?: string;
  description: string;
  path: string;
}

export interface PluginServer {
  name: string;
  type: string;
  runs: string;
}

export type PluginSettingValueKind = 'bool' | 'text';

export interface PluginSettingValue {
  kind: PluginSettingValueKind;
  boolValue?: boolean;
  textValue?: string;
}

export interface PluginScriptDecl {
  entry: string;
  api: number;
}

export interface PluginContents {
  name: string;
  title: string;
  description: string;
  version?: string;
  author?: string;
  homepage?: string;
  repository?: string;
  license?: string;
  titles: Record<string, string>;
  descriptions: Record<string, string>;
  kettu?: string;
  icon?: string;
  skills: PluginItem[];
  servers: PluginServer[];
  commands: PluginItem[];
  roles: PluginItem[];
  workflows: PluginItem[];
  themes: PluginItem[];
  templates: PluginItem[];
  script?: PluginScriptDecl;
  memoryBackend?: PluginMemoryBackendDecl | null;
  permissions: string[];
  settings: PluginSetting[];
  warnings: string[];
}

export interface PluginHeldUpdate {
  version?: string;
  revision: string;
  script: boolean;
  permissions: string[];
  declared?: string[];
  foundAt: number;
}

export interface InstalledYuyuPlugin {
  id: string;
  source: PluginSource;
  development: boolean;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  revision?: string;
  origin?: string;
  contents: PluginContents;
  previousVersion?: string;
  previousRevision?: string;
  held?: PluginHeldUpdate;
  updateError?: string;
  values: Record<string, PluginSettingValue>;
  secretsSet: string[];
  scriptState?: string;
  activeMemoryLayers?: MemoryLayer[];
}

export type PluginRisk = 'normal' | 'caution' | 'high';

export interface PluginPermission {
  raw: string;
  kind: string;
  domain?: string;
  subdomains: boolean;
  risk: PluginRisk;
}

export function pickPluginText(texts: Record<string, string> | undefined, own: string, locale: string): string {
  if (texts !== undefined) {
    const exact = texts[locale];
    if (exact !== undefined && exact.length > 0) return exact;
    const dashIdx = locale.indexOf('-');
    const shortTag = dashIdx > 0 ? locale.slice(0, dashIdx) : locale;
    const shortHit = texts[shortTag];
    if (shortHit !== undefined && shortHit.length > 0) return shortHit;
    const enHit = texts['en'];
    if (enHit !== undefined && enHit.length > 0) return enHit;
  }
  return own;
}

export function parsePluginPermission(raw: string): PluginPermission {
  if (raw.startsWith('network:')) {
    let domain = raw.slice('network:'.length);
    const subdomains = domain.startsWith('*.');
    if (subdomains) domain = domain.slice(2);
    return { raw, kind: 'network', domain, subdomains, risk: 'normal' };
  }
  let risk: PluginRisk = 'normal';
  if (raw === 'prompt.attach' || raw === 'requests.check') {
    risk = 'caution';
  } else if (raw === 'sessions.content' || raw === 'requests.answer' || raw === 'sessions.start') {
    risk = 'high';
  }
  return { raw, kind: raw, subdomains: false, risk };
}

function pluginRiskRank(risk: PluginRisk): number {
  if (risk === 'high') return 2;
  if (risk === 'caution') return 1;
  return 0;
}

export function listPluginPermissions(raws: string[]): PluginPermission[] {
  const parsed: PluginPermission[] = [];
  for (let i = 0; i < raws.length; i++) {
    parsed.push(parsePluginPermission(raws[i]));
  }
  parsed.sort((a: PluginPermission, b: PluginPermission) => pluginRiskRank(a.risk) - pluginRiskRank(b.risk));
  return parsed;
}

// ---------------------------------------------------------------------------
// Per-Host Notification Choices (`HostNotifications.swift`)
// ---------------------------------------------------------------------------

export interface HostNotificationChoices {
  permission: boolean;
  turnEnded: boolean;
  errors: boolean;
  routines: boolean;
  onlyAway: boolean;
  details: boolean;
  muted: string[];
  updates?: boolean;
  planLimits?: boolean;
  liveActivityProgress?: boolean;
  tasks?: boolean;
  device?: boolean;
}

export interface HostNotificationsState {
  choices: HostNotificationChoices;
  hasTarget: boolean;
  signedIn: boolean;
  hostId?: string;
}

export interface HostNotificationsPatch {
  permission?: boolean;
  turnEnded?: boolean;
  errors?: boolean;
  routines?: boolean;
  onlyAway?: boolean;
  details?: boolean;
  muted?: string[];
  updates?: boolean;
  planLimits?: boolean;
  liveActivityProgress?: boolean;
  tasks?: boolean;
  device?: boolean;
}

export type NotificationKindKey =
  | 'permission'
  | 'turnEnded'
  | 'errors'
  | 'routines'
  | 'tasks'
  | 'planLimits'
  | 'updates'
  | 'device';

export function offeredNotificationKinds(choices: HostNotificationChoices): NotificationKindKey[] {
  const list: NotificationKindKey[] = ['permission', 'turnEnded', 'errors', 'routines'];
  if (choices.tasks !== undefined) list.push('tasks');
  if (choices.planLimits !== undefined) list.push('planLimits');
  if (choices.updates !== undefined) list.push('updates');
  if (choices.device !== undefined) list.push('device');
  return list;
}

export function isNotificationKindEnabled(choices: HostNotificationChoices, kind: NotificationKindKey): boolean {
  switch (kind) {
    case 'permission': return choices.permission;
    case 'turnEnded': return choices.turnEnded;
    case 'errors': return choices.errors;
    case 'routines': return choices.routines;
    case 'tasks': return choices.tasks === true;
    case 'planLimits': return choices.planLimits === true;
    case 'updates': return choices.updates === true;
    case 'device': return choices.device === true;
    default: return false;
  }
}

export function cloneNotificationChoices(src: HostNotificationChoices): HostNotificationChoices {
  return {
    permission: src.permission,
    turnEnded: src.turnEnded,
    errors: src.errors,
    routines: src.routines,
    onlyAway: src.onlyAway,
    details: src.details,
    muted: src.muted.slice(),
    updates: src.updates,
    planLimits: src.planLimits,
    liveActivityProgress: src.liveActivityProgress,
    tasks: src.tasks,
    device: src.device,
  };
}

// ---------------------------------------------------------------------------
// Owner-Editable Remote Access Disconnect Safety Guard (D2)
// ---------------------------------------------------------------------------

export type RemoteDisconnectAction =
  | 'disable_remote'
  | 'disable_official_relay'
  | 'disable_own_relay'
  | 'disable_direct'
  | 'change_direct_port'
  | 'reset_remote'
  | 'remove_this_device';

export type RemoteDisconnectReasonKey =
  | 'none'
  | 'disable_remote'
  | 'disable_active_relay'
  | 'disable_active_own_relay'
  | 'disable_active_direct'
  | 'change_active_port'
  | 'reset_remote'
  | 'remove_this_device';

export interface RemoteDisconnectContext {
  /** Active transport currently used by this phone: 'direct' | 'relay' | 'own-relay' | 'unknown'. */
  activeRoute: string;
  relayEnabled: boolean;
  ownRelayEnabled: boolean;
  directEnabled: boolean;
}

export interface RemoteDisconnectGuard {
  requiresConfirm: boolean;
  willDisconnectNow: boolean;
  severe: boolean;
  reasonKey: RemoteDisconnectReasonKey;
}

/**
 * Evaluates whether changing a host's remote access configuration from this phone
 * could drop the active connection or lock out this phone until changed at the computer.
 */
export function evaluateRemoteDisconnectGuard(
  action: RemoteDisconnectAction,
  ctx: RemoteDisconnectContext,
): RemoteDisconnectGuard {
  if (action === 'disable_remote') {
    return { requiresConfirm: true, willDisconnectNow: true, severe: true, reasonKey: 'disable_remote' };
  }
  if (action === 'reset_remote') {
    return { requiresConfirm: true, willDisconnectNow: true, severe: true, reasonKey: 'reset_remote' };
  }
  if (action === 'remove_this_device') {
    return { requiresConfirm: true, willDisconnectNow: true, severe: true, reasonKey: 'remove_this_device' };
  }
  if (action === 'disable_official_relay') {
    const active = ctx.activeRoute === 'relay';
    const noFallback = !ctx.directEnabled && !ctx.ownRelayEnabled;
    if (active || noFallback) {
      return {
        requiresConfirm: true,
        willDisconnectNow: active,
        severe: noFallback,
        reasonKey: 'disable_active_relay',
      };
    }
    return { requiresConfirm: false, willDisconnectNow: false, severe: false, reasonKey: 'none' };
  }
  if (action === 'disable_own_relay') {
    const active = ctx.activeRoute === 'own-relay';
    const noFallback = !ctx.directEnabled && !ctx.relayEnabled;
    if (active || noFallback) {
      return {
        requiresConfirm: true,
        willDisconnectNow: active,
        severe: noFallback,
        reasonKey: 'disable_active_own_relay',
      };
    }
    return { requiresConfirm: false, willDisconnectNow: false, severe: false, reasonKey: 'none' };
  }
  if (action === 'disable_direct') {
    const active = ctx.activeRoute === 'direct';
    const noFallback = !ctx.relayEnabled && !ctx.ownRelayEnabled;
    if (active || noFallback) {
      return {
        requiresConfirm: true,
        willDisconnectNow: active,
        severe: noFallback,
        reasonKey: 'disable_active_direct',
      };
    }
    return { requiresConfirm: false, willDisconnectNow: false, severe: false, reasonKey: 'none' };
  }
  if (action === 'change_direct_port') {
    if (ctx.activeRoute === 'direct') {
      return {
        requiresConfirm: true,
        willDisconnectNow: true,
        severe: !ctx.relayEnabled && !ctx.ownRelayEnabled,
        reasonKey: 'change_active_port',
      };
    }
    return { requiresConfirm: false, willDisconnectNow: false, severe: false, reasonKey: 'none' };
  }
  return { requiresConfirm: false, willDisconnectNow: false, severe: false, reasonKey: 'none' };
}

// ---------------------------------------------------------------------------
// Model Providers (`ProviderTypes.swift`, `providers.*`, `agentProviders.listAll`)
// One-way principle: providers manage endpoints/keys/models only; agents pick providers.
// ---------------------------------------------------------------------------

export type ProviderCategory = 'builtin' | 'aggregator' | 'local' | 'custom';

export type ProviderProtocol = 'anthropic' | 'chat' | 'responses' | 'gemini';

export const PROVIDER_PROTOCOLS: ProviderProtocol[] = ['anthropic', 'chat', 'responses', 'gemini'];

export interface ProviderProtocolProbeStatus {
  status: string;
  latencyMs?: number;
  error?: string;
}

export interface ProviderStatusInfo {
  state?: string;
  protocols?: Record<string, ProviderProtocolProbeStatus>;
}

export interface ProviderEndpoints {
  anthropic?: string;
  openaiChat?: string;
  openaiResponses?: string;
  gemini?: string;
}

export interface ProviderPricing {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  currency?: string;
}

export interface ProviderCapabilities {
  vision?: boolean;
  reasoning?: boolean;
  tools?: boolean;
  caching?: boolean;
}

export interface ProviderModel {
  id: string;
  name?: string;
  enabled: boolean;
  contextWindow?: number;
  maxOutput?: number;
  pricing?: ProviderPricing;
  capabilities?: ProviderCapabilities;
  custom?: boolean;
  protocols?: ProviderProtocol[];
  reasoning?: boolean;
  reasoningLevels?: string[];
  missingUpstream?: boolean;
}

export interface ProviderBalance {
  amount?: number;
  currency?: string;
  total?: number;
  used?: number;
  remaining?: number;
  updatedAt?: number;
  error?: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  category: ProviderCategory;
  website?: string;
  apiKeyUrl?: string;
  description?: string;
  endpoints: ProviderEndpoints;
  defaultModels: ProviderModel[];
  supportsBalance?: boolean;
  supportsModelSync?: boolean;
  envVars: string[];
}

export interface HostModelProvider {
  id: string;
  name: string;
  presetId?: string;
  category: ProviderCategory;
  enabled: boolean;
  hasKey: boolean;
  keyHint?: string;
  endpoints: ProviderEndpoints;
  models: ProviderModel[];
  followPresetUpdates?: boolean;
  balance?: ProviderBalance;
  status?: ProviderStatusInfo;
  createdAt?: number;
  updatedAt?: number;
  note?: string;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
  model?: string;
  endpoint?: string;
  statusCode?: number;
}

export interface ProviderSyncModelsResult {
  added: ProviderModel[];
  removed: string[];
  updated: ProviderModel[];
  unchangedCount: number;
  error?: string;
}

export interface DiscoveredConfigProvider {
  id: string;
  name: string;
  source: string;
  endpoint?: string;
  hasKey: boolean;
  keyHint?: string;
  presetId?: string;
  models: string[];
  alreadyImported?: boolean;
}

export interface AgentProviderBinding {
  agentId: string;
  agentName: string;
  providerIds: string[];
  defaultProviderId?: string;
}

export interface SessionProviderView {
  providerId: string;
  model: string;
  protocol?: ProviderProtocol;
}

export interface PendingSessionProvider {
  provider: SessionProviderView | null;
  sameProtocol: boolean;
}

export interface AgentProviderTerminalConfig {
  enabled: boolean;
  backedUp?: boolean;
}

export interface AgentProviderBindingConfig {
  providerId: string;
  mainModel?: string;
  fastModel?: string | null;
  subagentModel?: string | null;
  contextWindow?: number | null;
  terminal?: AgentProviderTerminalConfig;
  convert?: boolean;
}

export type AgentDefaultProviderChoiceKind = 'official' | 'provider';

export interface AgentDefaultProviderChoice {
  kind: AgentDefaultProviderChoiceKind;
  providerId?: string;
  model?: string | null;
}

export interface AgentProvidersConfig {
  bindings: AgentProviderBindingConfig[];
  defaultSelection?: AgentDefaultProviderChoice | null;
  /** When true, official/native login and models are hidden and sessions never fall back to them. */
  officialDisabled?: boolean;
}

export const PROVIDER_CONTEXT_PRESETS: number[] = [32000, 64000, 128000, 200000, 1000000];

export function formatProviderContextTokens(tokens?: number): string {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1000000) {
    const m = tokens / 1000000;
    return Math.round(m) === m ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    const k = Math.round(tokens / 1000);
    return `${k}K`;
  }
  return `${Math.round(tokens)}`;
}

export function formatProviderMoney(amount: number, currency?: string): string {
  if (!Number.isFinite(amount)) return '';
  const code = (currency ?? 'USD').toUpperCase();
  const sym = code === 'CNY' || code === 'RMB' ? '¥' : code === 'EUR' ? '€' : '$';
  const abs = Math.abs(amount);
  const formatted = abs >= 100 ? abs.toFixed(0) : abs >= 10 ? abs.toFixed(2) : abs.toFixed(2);
  return amount < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`;
}

export function formatProviderCompactPrice(pricing?: ProviderPricing): string {
  if (pricing === undefined) return '';
  if (pricing.input === undefined && pricing.output === undefined) return '';
  const cur = pricing.currency;
  const iStr = pricing.input !== undefined ? formatProviderMoney(pricing.input, cur) : '–';
  const oStr = pricing.output !== undefined ? formatProviderMoney(pricing.output, cur) : '–';
  return `${iStr} / ${oStr}`;
}

export function formatProviderBalance(balance?: ProviderBalance): string {
  if (balance === undefined) return '';
  const value = balance.remaining !== undefined ? balance.remaining : balance.amount;
  if (value === undefined || !Number.isFinite(value)) return '';
  return formatProviderMoney(value, balance.currency);
}

export function providerEnabledModelCount(provider: HostModelProvider): number {
  let count = 0;
  for (let i = 0; i < provider.models.length; i++) {
    if (provider.models[i].enabled) count++;
  }
  return count;
}

export function providerEndpointsSummary(endpoints: ProviderEndpoints): string[] {
  const out: string[] = [];
  if (endpoints.anthropic !== undefined && endpoints.anthropic.trim().length > 0) {
    out.push(`Anthropic: ${endpoints.anthropic.trim()}`);
  }
  if (endpoints.openaiChat !== undefined && endpoints.openaiChat.trim().length > 0) {
    out.push(`Chat: ${endpoints.openaiChat.trim()}`);
  }
  if (endpoints.openaiResponses !== undefined && endpoints.openaiResponses.trim().length > 0) {
    out.push(`Responses: ${endpoints.openaiResponses.trim()}`);
  }
  return out;
}

/**
 * One-way read-only reverse lookup: returns agents that selected this model provider.
 * Model providers never assign agents; agents choose their own model providers.
 */
export function agentsUsingProvider(
  providerId: string,
  bindings: AgentProviderBinding[],
): AgentProviderBinding[] {
  const out: AgentProviderBinding[] = [];
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    if (b.providerIds.includes(providerId) || b.defaultProviderId === providerId) {
      out.push(b);
    }
  }
  return out;
}

// Theme package models and token resolvers live in ./ThemePackage.ts.
