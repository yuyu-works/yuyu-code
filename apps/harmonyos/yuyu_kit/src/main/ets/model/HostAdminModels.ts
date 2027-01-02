// Host administration domain models, diagnostics, own-relay validation, sharing,
// plugins, agents/harnesses/providers, and per-host notification choices.
// Ported 1:1 from Kettu for iOS (`HostAdminTypes.swift`, `HarnessTypes.swift`,
// `Sharing.swift`, `PluginTypes.swift`, `HostNotifications.swift`).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import { isHostVersionKnownOlderThan, parseStableVersionParts } from '../yuyu/StableVersion';
import type { RelayGroup, RelayRoutingMode } from '../protocol/ProtocolTypes';
import { parseHttpOrigin, RELAY_URL, trustedRelay } from '../protocol/Relay';
import { isValidPin, pinnedTarget } from '../protocol/RelayPin';
import type { PluginSetting } from './BotModelsV2';
import type { ComputerUseAllowedApp } from './ComputerUseState';
import type { PluginMemoryBackendDecl } from './MemoryModels';
import type { RemoteInboxSettings } from './RemoteFilesSyncModels';
import type { MemoryLayer } from './ThreadRequestModels';
import { wordedText } from '../yuyu/HostMessage';
import type { HostMessage } from '../yuyu/HostMessage';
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
  storage?: boolean;
  sessionImportV2?: boolean;
  account?: HostAccountInfo;
  sharing?: boolean;
  remoteDataControl?: boolean;
  configSync?: boolean;
  ownRelay?: boolean;
  dualRelay?: boolean;
  multiRelay?: boolean;
  relayMeasure?: boolean;
  remoteDownloadOnly?: boolean;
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
  canClearVerbose?: boolean;
  recording?: ReportRecording;
  verboseUntil?: number;
  logsPath?: string;
  debugMode?: HostDebugStatus;
}

export interface DiagnosticsStopRecordingResult {
  span?: RecordedSpan;
  status: HostDiagnosticsStatus;
}

export function isHostVerboseActive(status: HostDiagnosticsStatus | number | undefined, nowMs: number): boolean {
  const until = typeof status === 'number' ? status : status?.verboseUntil;
  return until !== undefined && until > nowMs;
}

export function hostVerboseHoursLeft(status: HostDiagnosticsStatus | number | undefined, nowMs: number): number {
  const until = typeof status === 'number' ? status : status?.verboseUntil;
  if (until === undefined || until <= nowMs) return 0;
  return Math.max(1, Math.ceil((until - nowMs) / 3600000));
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
  mode: 'small' | 'session' | 'pinned';
  agentId?: string;
  model?: string;
}

export interface HostSettingsGeneral {
  defaultAgentUnset?: string;
  /** Most recently used agent id on this computer; omitted when unknown or on older hosts. */
  lastUsedAgent?: string;
  strictPermissions?: boolean;
  agentPasswords?: boolean;
  locale: string;
  theme: string;
  themeId: string;
  /** Empty for an explicit null. Older computers omit the setting. */
  defaultAgent?: string;
  sessionSort: string;
  showAgentInList: boolean;
  lightModel?: HostLightModelConfig;
  promptSuggestions?: boolean;
  sessionTitles?: boolean;
  /** The use of a plan limit, in percent, that pauses routines; older hosts send none. */
  routinePausePercent?: number;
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
  noProxy: string;
  applyToBrowser: boolean;
  mode: string;
  url: string;
}

export interface HostSettingsTerminal {
  shell: string;
  shellPath: string;
  fontSize: number;
}

export function validAutoFixLimit(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 20;
}

export interface HostSettingsGit {
  backgroundFetch?: boolean;
  autoFixMaxFailures?: number;
  commitStyle: string;
  prStyle: string;
  worktreeRoot: string;
  /** Where new sessions work: `local`, `worktree` or `remember`. */
  newSessionWorkspace?: string;
}

export interface HostSettingsMcp {
  enabled: boolean;
  disabledTools: string[];
}

export interface HostSettingsUpdates {
  automatic: string;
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
  directPort: number;
  lan: boolean;
  /** Whether this host allows paired devices to open remote interactive terminals. */
  terminal?: boolean;
  /** When the host stays awake while remote access is on: `off`, `ac` (on power) or `always`. */
  preventSleep?: string;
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

export const IDLE_COMPACT_MIN_PERCENTS: number[] = [30, 40, 50, 60, 70, 80, 90];
export const DEFAULT_IDLE_COMPACT_MIN_PERCENT: number = 50;
export const IDLE_COMPACT_LEAD_MINUTES: number[] = [2, 5, 10, 15];
export const DEFAULT_IDLE_COMPACT_LEAD_MINUTES: number = 5;

export const AGY_AUTO_COMPACT_SINCE: string = '0.1.109';
export const AGY_AUTO_COMPACT_DEFAULT_PERCENT: number = 85;
export const AGY_AUTO_COMPACT_MIN_PERCENT: number = 10;
export const AGY_AUTO_COMPACT_MAX_PERCENT: number = 100;

export type AutoCompactThresholdValue = number | false;
export type AutoCompactThresholdPatch = number | false | null;

export interface HostSettingsAgent {
  /** Antigravity post-turn context threshold (%) or `false` to disable; undefined when unset. */
  autoCompactThreshold?: AutoCompactThresholdValue;
  /** Whether Kettu-managed permission modes are enabled for this harness (Pi only). */
  permissionModes?: boolean;
}

export interface HostSettingsIdleSessions {
  release: string;
  enabled?: boolean;
  minutes?: number;
  maxLive?: number;
  /** Whether idle sessions compact context once before prompt cache expires; undefined on older hosts. */
  compact?: boolean;
  /** Independent for Bot main chats. Defaults to true. Absent on hosts without this feature. */
  compactBotMain?: boolean;
  /** Minimum context-window share (%) before idle compaction runs; undefined on older hosts. */
  compactMinPercent?: number;
  /** Minutes before prompt cache expiry when idle compaction triggers; undefined on older hosts. */
  compactLeadMinutes?: number;
  /** Whether idle compaction also applies to 5-minute short prompt caches; undefined on older hosts. */
  compactShortCache?: boolean;
}

export interface HostSettingsWorkflow {
  enabled: boolean;
  maxWorkingSteps?: number;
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
  startModes: Record<string, string>;
  general: HostSettingsGeneral;
  harness: HostSettingsHarness;
  agents?: Record<string, HostSettingsAgent>;
  addedAgents: HostAddedAgent[];
  /** Agents turned off; undefined when the host did not say. */
  disabledAgents?: string[];
  agentOrder?: string[];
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
  defaultAgentUnset?: string;
  strictPermissions?: boolean;
  agentPasswords?: boolean;
  locale?: string;
  theme?: string;
  themeId?: string;
  defaultAgent?: string | null;
  sessionSort?: string;
  showAgentInList?: boolean;
  lightModel?: HostLightModelConfig;
  promptSuggestions?: boolean;
  sessionTitles?: boolean;
}

export interface HostSettingsProxyPatch {
  noProxy?: string;
  applyToBrowser?: boolean;
  mode?: string;
  url?: string;
}

export interface HostSettingsGitPatch {
  backgroundFetch?: boolean;
  autoFixMaxFailures?: number;
  commitStyle?: string;
  prStyle?: string;
  worktreeRoot?: string | null;
}

export interface HostSettingsMcpPatch {
  enabled?: boolean;
  disabledTools?: string[];
}

export interface HostSettingsUpdatesPatch {
  automatic?: string;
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
  discoverable?: boolean;
  ownRelayEnabled?: boolean;
  relayMode?: RelayRoutingMode;
  officialRelay?: boolean;
  communityRelay?: boolean;
  relayOrder?: string[];
  webhookRelayId?: string | null;
  directPort?: number;
  name?: string;
  allowUserForwards?: boolean;
  allowLanForwards?: boolean;
  inboxRequireConfirm?: boolean;
}

export interface HostSettingsIdleSessionsPatch {
  release?: string;
  enabled?: boolean;
  minutes?: number;
  maxLive?: number | null;
  compact?: boolean;
  compactBotMain?: boolean;
  compactMinPercent?: number;
  compactLeadMinutes?: number;
  compactShortCache?: boolean;
}

export interface HostSettingsWorkflowPatch {
  enabled?: boolean;
  maxWorkingSteps?: number;
}

export interface HostSettingsCloudPatch {
  enabled?: boolean;
}

export interface HostSettingsDiagnosticsPatch {
  verboseUntil?: number | null;
  verbose?: boolean;
}

export interface HostSettingsAgentPatch {
  autoCompactThreshold?: AutoCompactThresholdPatch;
  enabled?: boolean;
  uninstalled?: boolean;
}

export function agyAutoCompactPatch(autoCompactThreshold: AutoCompactThresholdPatch): HostSettingsPatch {
  const agent: HostSettingsAgentPatch = { autoCompactThreshold };
  return { agents: { antigravity: agent } };
}

export interface HostSettingsTerminalPatch {
  shellPath: string | null;
}

export interface HostAgentToggle {
  agentId: string;
  list: string[];
}

export interface HostSettingsPatch {
  startModes?: Record<string, string | null>;
  terminal?: HostSettingsTerminalPatch;
  general?: HostSettingsGeneralPatch;
  agents?: Record<string, HostSettingsAgentPatch>;
  /** A plain array replaces the whole list. */
  disabledAgents?: string[] | HostAgentToggle;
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
// Device activity & relay samples (`RemotePages.swift`)
// ---------------------------------------------------------------------------

/** One thing a paired device did on the host (`src/shared/remote/activity.ts`), never content or commands. */
export interface DeviceActivityEntry {
  deviceId?: string;
  deviceName?: string;
  from?: string;
  at: number;
  kind: string;
  /** The name a rename gave. */
  to?: string;
  /** The session's title then; absent while it had none. */
  title?: string;
  /** Where a terminal ran. */
  projectPath?: string;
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

export interface IdleReleasePolicy {
  outOfView: number;
  inView: number;
  limit: number | null;
}

export interface IdleReleaseRule {
  id: string;
  label: string;
  active: boolean;
}

export interface IdleReleaseState {
  rule?: IdleReleasePolicy;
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

/** The user's own program. */
export interface AgentCliInfo {
  found: boolean;
  path?: string;
  version?: string;
  /** The version its update on offer brings. */
  latest?: string;
  updateCommand?: string;
}

export interface AgentPackageInfo {
  installed: boolean;
  version?: string;
}

export interface AgentApiKeyInfo {
  set: boolean;
  env?: string;
  hint?: string;
  source?: string;
}

export interface AgentAccountInfo {
  id?: string;
  signedIn: boolean;
  email?: string;
  plan?: string;
  label?: string;
}

export interface AgentInstallMethod {
  id: string;
  label: string;
  command?: string;
  /** False when its program is missing. A computer that does not say may still refuse it. */
  available: boolean;
  recommended?: boolean;
}

export interface AgentTaskInfo {
  id: string;
  kind: string;
  status: string;
  message?: string;
  startedAt?: number;
  /** The way an install or an update of the user's own program runs. Kettu's own package has none. */
  method?: string;
  /** The latest lines it printed. The computer drops the ones before. */
  lines: string[];
}

export interface AgentProviderMethod {
  type: string;
  label: string;
}

export interface AgentProviderAccount {
  id: string;
  label: string;
  email?: string;
  active: boolean;
  needsAuth?: boolean;
}

export interface AgentProviderInfo {
  takesKey: boolean;
  id: string;
  name: string;
  connected: boolean;
  enabled: boolean;
  apiKey?: AgentApiKeyInfo;
  account?: AgentAccountInfo;
  accounts: AgentProviderAccount[];
  /** Absent when an older host did not report sign-in methods. */
  methods?: AgentProviderMethod[];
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

/** The day a subscription renews or ends. */
export interface AgentSubscriptionDate {
  /** `YYYY-MM-DD` where the agent runs. */
  day: string;
  /** `exact` from the vendor's sign-in, `estimated` from when it began, `user` as the user set it. */
  source: string;
  /** When the vendor last checked an exact day, or when the user set theirs, in ms. */
  checkedAt?: number;
  /** The day the vendor last checked, set once that is too long ago to show the day without it. */
  asOf?: string;
}

export interface AgentSubscriptionInfo {
  /** Absent while nothing tells the day and the user set none. */
  date?: AgentSubscriptionDate;
  /** Whether it renews by itself on that day. */
  renews: boolean;
  /** `renews` is what the user chose. */
  renewsSet: boolean;
  /** Since when the vendor refuses requests, as the plan ended or a payment is due, in ms. */
  stoppedAt?: number;
  /** The agent's routines that are on and its Bots, which stop with it. Absent until counted. */
  routines?: number;
  bots?: number;
}

export interface ManualAgentSetup {
  detail: string;
  message?: HostMessage;
}

export function manualSetupHint(agent: RichAgentStatus, language: string): string {
  const setup = agent.manualSetup;
  return setup === undefined ? '' : wordedText(setup.message, setup.detail, language);
}

export function agentProblemDetail(agent: RichAgentStatus, language: string): string {
  const raw = agent.detail ?? '';
  return agent.detailMessage !== undefined || raw.length > 0
    ? wordedText(agent.detailMessage, raw, language)
    : '';
}

export interface RichAgentStatus {
  added: boolean;
  program?: string;
  takesProgram: boolean;
  updateOnOwnPage: boolean;
  updateRoute?: 'cli' | 'package';
  /** Installed version of the program or package named by latestVersion. */
  updateFromVersion?: string;
  /** A package can carry a program whose version differs from the package. */
  programVersion?: string;
  id: string;
  state?: string;
  configDir?: string;
  name: string;
  harnessId?: string;
  harnessName?: string;
  kind: string;
  /** The user added it as an agent, and what it runs on is installed. */
  available: boolean;
  /** False when the harness is known to the computer but its default agent was not added. */
  registered?: boolean;
  /** True when the harness was removed from Kettu. */
  uninstalled?: boolean;
  /** True when the agent is hidden from the New session menu. */
  hidden?: boolean;
  /** What it runs on is on the computer, a program too old to run included. */
  installed: boolean;
  /** Its program is too old to run until the update on offer, `cli.latest`, is installed. */
  outdated: boolean;
  enabled: boolean;
  custom: boolean;
  color?: string;
  /** The program chosen for its harness, if one was. */
  binary?: string;
  /** False for a harness that runs no program of its own. */
  takesBinary: boolean;
  cli?: AgentCliInfo;
  pkg?: AgentPackageInfo;
  /** Version of the host's own release archive or uvx install, when one runs. */
  releaseVersion?: string;
  apiKey?: AgentApiKeyInfo;
  account?: AgentAccountInfo;
  /** The host explicitly reports no account, key or sign-in mechanism. */
  accountFree?: boolean;
  signIn?: 'unknown' | 'signed-in' | 'required' | 'expired';
  credentialExpired?: boolean;
  /**
   * Absent for an agent on an account without a subscription, and on older hosts. A host that sends
   * it takes `agents.setSubscription`.
   */
  subscription?: AgentSubscriptionInfo;
  officialDisabled?: boolean;
  /** At least one bound model provider can be used. Absent when none can, and on older hosts. */
  hasUsableProvider?: boolean;
  authMethods?: AgentAuthMethod[];
  providers: AgentProviderInfo[];
  installMethods: AgentInstallMethod[];
  /** A program on PATH failed detection (for example wrong program or broken binary). */
  broken?: boolean;
  wrongProgram?: boolean;
  detail?: string;
  detailMessage?: HostMessage;
  /** A program the user supplies, with no automatic install on the computer. */
  manualSetup?: ManualAgentSetup;
  task?: AgentTaskInfo;
  /** Kettu's own install has an update on offer, which brings `latestVersion`. */
  updateAvailable: boolean;
  latestVersion?: string;
  /** Every update on offer was skipped. Each can still be installed. */
  updateSkipped: boolean;
  supportsUninstall: boolean;
  supportsApiKey: boolean;
  supportsLogout: boolean;
  supportsClaudeSettings: boolean;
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
  agentId: string;
  name: string;
}

/** Claude Code's own settings that its agent page changes; auto-compact has its own request. */
export interface ClaudeSettings {
  /** '5m' or '1h'; undefined when Claude Code picks. */
  promptCacheTtl?: string;
}

export interface AgentDotColor {
  id: string;
  hex: string;
}

/** The host's own color names (`AGENT_COLORS`): it refuses any other. */
export const AGENT_DOT_COLORS: AgentDotColor[] = [
  { id: 'teal', hex: '#2F8F83' },
  { id: 'violet', hex: '#7A5CC0' },
  { id: 'amber', hex: '#B07A12' },
  { id: 'rose', hex: '#C0466C' },
  { id: 'green', hex: '#4B8A39' },
  { id: 'slate', hex: '#66707E' },
];

/**
 * Context-window share (%) at which Kettu automatically sends `/compact` after a completed
 * Antigravity turn. Returns `null` when explicitly disabled (`false`), or `85` when omitted.
 */
export function antigravityAutoCompactThreshold(settings?: HostSettings): number | null {
  const agents = settings?.agents;
  const raw = agents !== undefined ? agents.antigravity?.autoCompactThreshold : undefined;
  if (raw === false) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) &&
    raw >= AGY_AUTO_COMPACT_MIN_PERCENT && raw <= AGY_AUTO_COMPACT_MAX_PERCENT) {
    return raw;
  }
  return AGY_AUTO_COMPACT_DEFAULT_PERCENT;
}

/** An explicit value advertises support. The app passes its own first compatible release. */
export function hostSupportsAgyAutoCompact(
  hostVersion: string | undefined,
  settings?: HostSettings,
  since: string = AGY_AUTO_COMPACT_SINCE,
): boolean {
  if (settings?.agents?.antigravity?.autoCompactThreshold !== undefined) return true;
  const trimmed = (hostVersion ?? '').trim().replace(/^[vV]/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(trimmed);
  if (match === null || trimmed === '0.0.0' || trimmed.startsWith('0.0.0-')) {
    return since === AGY_AUTO_COMPACT_SINCE;
  }
  const minimum = since.split('.');
  for (let i = 0; i < minimum.length; i++) {
    const part = Number(match[i + 1]);
    if (part !== Number(minimum[i])) return part > Number(minimum[i]);
  }
  return (match[4] ?? '').length === 0;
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
  takenDown?: boolean;
  unconfirmed?: ShareAccess;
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
  offered?: boolean;
  unreached?: boolean;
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

export interface UnansweredArtifact {
  id: string;
  access?: ShareAccess;
  otherAccount?: boolean;
  unmatched?: boolean;
}

export interface SharingStatus {
  unanswered?: UnansweredArtifact[];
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

export const PLUGIN_NOTICE_KINDS: string[] = ['permission', 'turnEnded', 'error', 'routines', 'planLimits'];

export interface PluginChannelDecl {
  id: string;
  title: Record<string, string>;
  description: Record<string, string>;
}

export interface PluginContents {
  channels: PluginChannelDecl[];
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

export interface PluginAllowanceItem {
  item: 'skill' | 'command';
  name: string;
  kind: 'tool' | 'field' | 'runs' | 'unknown';
  what: string;
  high: boolean;
}

export interface PluginAllowanceRow {
  kind: 'tool' | 'field' | 'runs' | 'unknown';
  what: string;
  high: boolean;
  items: string[];
}

export function groupPluginAllowances(
  allowances: ReadonlyArray<PluginAllowanceItem> | undefined,
): PluginAllowanceRow[] {
  if (allowances === undefined || allowances.length === 0) return [];
  const rows: PluginAllowanceRow[] = [];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < allowances.length; i++) {
    const a = allowances[i];
    const key = `${a.kind}:${a.what}`;
    const shown = a.item === 'command' ? `/${a.name}` : a.name;
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      const row = rows[existingIdx];
      if (a.high) row.high = true;
      if (shown.length > 0 && row.items.indexOf(shown) < 0) {
        row.items.push(shown);
      }
    } else {
      indexByKey.set(key, rows.length);
      rows.push({
        kind: a.kind,
        what: a.what,
        high: a.high,
        items: shown.length > 0 ? [shown] : [],
      });
    }
  }
  rows.sort((a: PluginAllowanceRow, b: PluginAllowanceRow): number =>
    (b.high ? 1 : 0) - (a.high ? 1 : 0));
  return rows;
}

export interface PluginAvailableUpdate {
  revision: string;
  version?: string;
}

export interface PluginHeldUpdate {
  updateToken?: string;
  hasContents?: boolean;
  hasServerChanges?: boolean;
  version?: string;
  revision: string;
  script: boolean;
  permissions: string[];
  declared?: string[];
  allows?: PluginAllowanceItem[];
  native?: boolean;
  foundAt: number;
}

export interface InstalledYuyuPlugin {
  channelKinds: Record<string, string[]>;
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
  availableUpdate?: PluginAvailableUpdate;
  updateError?: string;
  values: Record<string, PluginSettingValue>;
  secretsSet: string[];
  scriptState?: string;
  activeMemoryLayers?: MemoryLayer[];
}

/** Updates that need the full desktop review cannot be applied by id alone. */
export function pluginUpdateNeedsComputer(plugin: InstalledYuyuPlugin): boolean {
  const held = plugin.held;
  if (held === undefined) return false;
  if (plugin.source.kind === 'github' || held.hasContents === true || held.script === true ||
    held.native === true || held.hasServerChanges === true || (held.allows?.length ?? 0) > 0) return true;
  const permissions = plugin.contents.permissions.concat(held.permissions, held.declared ?? []);
  // The display tier does not authorize platform updates from a phone.
  return permissions.some((name: string): boolean => name.startsWith('yuyu.') || parsePluginPermission(name).risk === 'high');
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

const PLUGIN_NETWORK_DOMAIN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function pluginFixedPermissionRisk(raw: string): PluginRisk {
  switch (raw) {
    case 'sessions.summary':
    case 'system.notify':
    case 'system.open':
    case 'providers.read':
    case 'tools':
    case 'workspace.read':
    case 'usage.read':
    case 'remote.hosts':
    case 'yuyu.pages':
      return 'normal';
    case 'prompt.attach':
    case 'requests.check':
    case 'git.read':
    case 'system.clipboard':
    case 'system.shortcuts':
    case 'background':
    case 'models.ask':
    case 'plugins.call':
    case 'projects.paths':
    case 'projects.add':
    case 'artifacts':
    case 'yuyu.files.pick':
    case 'yuyu.library':
    case 'yuyu.media.export':
      return 'caution';
    case 'yuyu.profiles.use':
    case 'yuyu.jobs.submit':
    case 'yuyu.sessions.attach':
    case 'sessions.content':
    case 'sessions.start':
    case 'sessions.control':
    case 'prompt.rewrite':
    case 'requests.answer':
    case 'requests.decide':
    case 'files.read':
    case 'files.write':
    case 'files.anywhere':
    case 'process.run':
    case 'native':
    case 'terminal':
    case 'git.write':
    case 'network:*':
    case 'network.custom':
    case 'network.listen':
    case 'providers.register':
    case 'agents.register':
    case 'extensions.register':
    case 'memory':
    case 'automation':
    case 'bots.bridge':
    case 'bots.manage':
    case 'settings.write':
    case 'browser.control':
    case 'devices.control':
    case 'computer.control':
    case 'ssh':
    case 'remote.stream':
    case 'remote.forward':
    case 'kettu.connector':
    case 'desktop.control':
    default:
      return 'high';
  }
}

export function parsePluginPermission(raw: string): PluginPermission {
  if (raw.startsWith('network:')) {
    const tail = raw.slice('network:'.length);
    if (PLUGIN_NETWORK_DOMAIN.test(tail)) {
      const subdomains = tail.startsWith('*.');
      const domain = subdomains ? tail.slice(2) : tail;
      return { raw, kind: 'network', domain, subdomains, risk: 'normal' };
    }
  }
  return { raw, kind: raw, subdomains: false, risk: pluginFixedPermissionRisk(raw) };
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
  permission?: boolean;
  turnEnded?: boolean;
  errors?: boolean;
  routines?: boolean;
  onlyAway: boolean;
  details: boolean;
  muted: string[];
  updates?: boolean;
  planLimits?: boolean;
  subscriptionExpiry?: boolean;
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
  subscriptionExpiry?: boolean;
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
  | 'subscriptionExpiry'
  | 'updates'
  | 'device';

// Only the settings page supplies a version. Bulk changes and delivery use the reported choices.
function canOfferPlanLimits(version?: string): boolean {
  if (!version) return false;
  const parts = parseStableVersionParts(version);
  return parts !== null && parts.some(part => part > 0) && !isHostVersionKnownOlderThan(version, '0.2.14');
}

export function offeredNotificationKinds(
  choices: HostNotificationChoices, includeExpiry: boolean = true, settingsHostVersion?: string,
): NotificationKindKey[] {
  const list: NotificationKindKey[] = [];
  if (choices.permission !== undefined) list.push('permission');
  if (choices.turnEnded !== undefined) list.push('turnEnded');
  if (choices.errors !== undefined) list.push('errors');
  if (choices.routines !== undefined) list.push('routines');
  if (choices.tasks !== undefined) list.push('tasks');
  if (choices.planLimits !== undefined || canOfferPlanLimits(settingsHostVersion)) list.push('planLimits');
  if (includeExpiry && choices.subscriptionExpiry !== undefined) list.push('subscriptionExpiry');
  if (choices.updates !== undefined) list.push('updates');
  if (choices.device !== undefined) list.push('device');
  return list;
}

export function isNotificationKindEnabled(choices: HostNotificationChoices, kind: NotificationKindKey): boolean {
  switch (kind) {
    case 'permission': return choices.permission === true;
    case 'turnEnded': return choices.turnEnded === true;
    case 'errors': return choices.errors === true;
    case 'routines': return choices.routines === true;
    case 'tasks': return choices.tasks === true;
    case 'planLimits': return choices.planLimits === true;
    case 'subscriptionExpiry': return choices.subscriptionExpiry === true;
    case 'updates': return choices.updates === true;
    case 'device': return choices.device === true;
    default: return false;
  }
}

export function enabledNotificationKinds(
  choices: HostNotificationChoices, includeExpiry: boolean = true,
): NotificationKindKey[] {
  return offeredNotificationKinds(choices, includeExpiry).filter((kind: NotificationKindKey): boolean =>
    isNotificationKindEnabled(choices, kind));
}

export function setNotificationKind(patch: HostNotificationsPatch, kind: NotificationKindKey, on: boolean): void {
  switch (kind) {
    case 'permission': patch.permission = on; break;
    case 'turnEnded': patch.turnEnded = on; break;
    case 'errors': patch.errors = on; break;
    case 'routines': patch.routines = on; break;
    case 'tasks': patch.tasks = on; break;
    case 'planLimits': patch.planLimits = on; break;
    case 'subscriptionExpiry': patch.subscriptionExpiry = on; break;
    case 'updates': patch.updates = on; break;
    case 'device': patch.device = on; break;
  }
}

export function notificationKindsPatch(
  choices: HostNotificationChoices, restore: string[], peers: HostNotificationChoices[], on: boolean,
  includeExpiry: boolean = true,
): HostNotificationsPatch {
  const offered = offeredNotificationKinds(choices, includeExpiry);
  let active = offered.filter((kind: NotificationKindKey): boolean => restore.includes(kind));
  if (active.length === 0) {
    active = offered.filter((kind: NotificationKindKey): boolean =>
      kind !== 'planLimits' && peers.some((other: HostNotificationChoices): boolean => isNotificationKindEnabled(other, kind)));
  }
  if (active.length === 0) {
    active = offered.filter((kind: NotificationKindKey): boolean =>
      kind === 'permission' || kind === 'turnEnded' || kind === 'errors');
  }
  const patch: HostNotificationsPatch = {};
  for (const kind of offered) setNotificationKind(patch, kind, on && active.includes(kind));
  return patch;
}

export function notificationPatchMatches(choices: HostNotificationChoices, patch: HostNotificationsPatch): boolean {
  return (patch.permission === undefined || patch.permission === choices.permission) &&
    (patch.turnEnded === undefined || patch.turnEnded === choices.turnEnded) &&
    (patch.errors === undefined || patch.errors === choices.errors) &&
    (patch.routines === undefined || patch.routines === choices.routines) &&
    (patch.tasks === undefined || patch.tasks === choices.tasks) &&
    (patch.updates === undefined || patch.updates === choices.updates) &&
    (patch.planLimits === undefined || patch.planLimits === choices.planLimits) &&
    (patch.subscriptionExpiry === undefined || patch.subscriptionExpiry === choices.subscriptionExpiry) &&
    (patch.device === undefined || patch.device === choices.device) &&
    (patch.onlyAway === undefined || patch.onlyAway === choices.onlyAway) &&
    (patch.details === undefined || patch.details === choices.details) &&
    (patch.muted === undefined || JSON.stringify(patch.muted) === JSON.stringify(choices.muted));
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
    subscriptionExpiry: src.subscriptionExpiry,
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

export interface ProviderModel {
  id: string;
  name?: string;
  enabled: boolean;
  contextWindow?: number;
  /** Codex runs the model with a context length of its own instead. */
  codexKeepsWindow?: boolean;
  maxOutput?: number;
  pricing?: ProviderPricing;
  custom?: boolean;
  protocols?: ProviderProtocol[];
  reasoning?: boolean;
  reasoningLevels?: string[];
  missingUpstream?: boolean;
  /** Where the model comes from: `preset`, `synced` or `custom`. */
  source?: string;
  /**
   * The model as the computer sent it. A change sends the whole list back, so what this app does not
   * show, such as the source or a cache price, has to go back with it.
   */
  wire?: Object;
}

export interface ProviderBalance {
  scope?: 'account' | 'key';
  fetchedAt?: number;
  limit?: number;
  unlimited?: boolean;
  toppedUp?: number;
  granted?: number;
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
  zhName?: string;
  icon?: string;
  consoleName?: string;
  zhConsoleName?: string;
  category: ProviderCategory;
  website?: string;
  apiKeyUrl?: string;
  description?: string;
  zhDescription?: string;
  modelKeywords?: string[];
  endpoints: ProviderEndpoints;
  defaultModels: ProviderModel[];
  supportsBalance?: boolean;
  supportsModelSync?: boolean;
  envVars: string[];
  /** The preset as the computer sent it, for what a provider made from it takes over. */
  wire?: Object;
}

/** Only catalog entries are localized. A saved provider's name belongs to its owner. */
export function presetDisplayName(preset: ProviderPreset, language: string): string {
  return language === 'zh-CN' && preset.zhName ? preset.zhName : preset.name;
}

export function presetDescription(preset: ProviderPreset, language: string): string | undefined {
  return language === 'zh-CN' && preset.zhDescription ? preset.zhDescription : preset.description;
}

export function presetConsoleName(preset: ProviderPreset, language: string): string {
  if (language === 'zh-CN') return preset.zhConsoleName || preset.zhName || preset.name;
  return preset.consoleName || preset.name;
}

export function consoleInText(name: string, language: string): string {
  if (language !== 'zh-CN') return name;
  const left = /^[A-Za-z0-9]/.test(name) ? ' ' : '';
  const right = /[A-Za-z0-9]$/.test(name) ? ' ' : '';
  return left + name + right;
}

export interface HostModelProvider {
  /** Only for matching synchronized copies in memory. */
  last4?: string;
  currency?: string;
  balanceReader?: string;
  isLocal?: boolean;
  id: string;
  icon?: string;
  name: string;
  presetId?: string;
  category: ProviderCategory;
  enabled: boolean;
  hasKey: boolean;
  keyHint?: string;
  /** The addresses changed since the key was saved, so the computer does not use it for now. */
  keyUnconfirmed?: boolean;
  /** Held by the computer for another address: only that computer can confirm it; enter the key again here. */
  keyHeld?: boolean;
  endpoints: ProviderEndpoints;
  models: ProviderModel[];
  modelsPicked?: boolean;
  followPresetUpdates?: boolean;
  balance?: ProviderBalance;
  status?: ProviderStatusInfo;
  createdAt?: number;
  updatedAt?: number;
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
  /** Models of the provider that its address no longer lists. */
  removed: string[];
  /** Wire alias of `removed` matching the host payload field. */
  missing?: string[];
  updated?: ProviderModel[];
  unchangedCount: number;
  error?: string;
}

export interface DiscoveredConfigProvider {
  /** Unique within its agent only. */
  id: string;
  agentId: string;
  name: string;
  source: string;
  endpoint?: string;
  hasKey: boolean;
  keyHint?: string;
  presetId?: string;
  models?: string[];
  alreadyImported: boolean;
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

// Theme package models and token resolvers live in ./ThemePackage.ts.
