// Domain models and pure ArkTS helpers for Kettu host memory (global, project, and Bot layers),
// including pluggable memoryBackend providers, per-layer routing, capabilities, and URL validation.
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no delete, no Node/DOM globals).

import type { MemoryLayer } from './ThreadRequestModels';

export type MemoryScopeLayer = MemoryLayer;

export interface MemoryScopeGlobal {
  layer: 'global';
}

export interface MemoryScopeProject {
  layer: 'project';
  project: string;
}

export interface MemoryScopeBot {
  layer: 'bot';
  botId: string;
}

export type MemoryScope = MemoryScopeGlobal | MemoryScopeProject | MemoryScopeBot;

export function globalMemoryScope(): MemoryScopeGlobal {
  return { layer: 'global' };
}

export function projectMemoryScope(path: string): MemoryScopeProject {
  return { layer: 'project', project: path };
}

export function botMemoryScope(botId: string): MemoryScopeBot {
  return { layer: 'bot', botId };
}

export function memoryScopeProject(scope: MemoryScope): string | undefined {
  return scope.layer === 'project' ? scope.project : undefined;
}

export function memoryScopeBotId(scope: MemoryScope): string | undefined {
  return scope.layer === 'bot' ? scope.botId : undefined;
}

export const BUILTIN_MEMORY_BACKEND_ID: string = 'builtin';
export const MEMORY_LAYERS: ReadonlyArray<MemoryLayer> = ['global', 'project', 'bot'];
export const MEMORY_EXTERNAL_URL_MAX_CHARS: number = 2_048;
export const MEMORY_QUERY_DEFAULT_LIMIT: number = 30;
export const MEMORY_QUERY_MAX_LIMIT: number = 100;
export const MEMORY_QUERY_MAX_CHARS: number = 200;

export interface PluginMemoryCapabilities {
  semanticSearch: boolean;
  write: boolean;
  update: boolean;
  delete: boolean;
  sessionContext: boolean;
}

export const BUILTIN_MEMORY_CAPABILITIES: PluginMemoryCapabilities = {
  semanticSearch: false,
  write: true,
  update: true,
  delete: true,
  sessionContext: true,
};

export function disabledMemoryCapabilities(): PluginMemoryCapabilities {
  return {
    semanticSearch: false,
    write: false,
    update: false,
    delete: false,
    sessionContext: false,
  };
}

export interface PluginMemoryBackendDecl {
  id: string;
  title: Record<string, string>;
  description?: Record<string, string>;
  layers: MemoryLayer[];
  capabilities: PluginMemoryCapabilities;
}

export type PluginMemoryBackendState = 'ready' | 'needs_setup' | 'disabled' | 'error';

export type MemoryLayerBackendState = PluginMemoryBackendState | 'missing';

export interface PluginMemoryBackendInfo {
  id: string;
  pluginId: string;
  backendId: string;
  name: string;
  description?: string;
  layers: MemoryLayer[];
  capabilities: PluginMemoryCapabilities;
  state: PluginMemoryBackendState;
  statusText?: string | null;
}

export interface MemoryLayerOverrides {
  global?: string | null;
  project?: string | null;
  bot?: string | null;
}

export interface MemoryProvidersConfig {
  defaultBackend: string;
  layerOverrides?: MemoryLayerOverrides;
}

export interface MemoryLayerBackendStatus {
  backendId: string;
  overridden: boolean;
  state: MemoryLayerBackendState;
  capabilities: PluginMemoryCapabilities | null;
  error?: string | null;
  statusText?: string | null;
}

export interface MemoryLayerStatuses {
  global?: MemoryLayerBackendStatus;
  project?: MemoryLayerBackendStatus;
  bot?: MemoryLayerBackendStatus;
}

export type MemoryQueryMode = 'keyword' | 'semantic';

export interface MemorySource {
  agentId?: string;
  sessionId?: string;
}

export interface MemoryEntry {
  id: string;
  title: string;
  description: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  source: MemorySource;
  readOnly?: boolean;
  externalUrl?: string;
}

export interface MemoryListResult {
  items: MemoryEntry[];
  hasMore: boolean;
  total?: number;
  mode?: MemoryQueryMode;
}

export interface MemoryBackendCounts {
  global?: number;
  project?: number;
  bot?: number;
}

export interface MemoryBackendQuota {
  used?: number;
  limit?: number;
}

export interface MemoryBackendStatusResponse {
  backendId: string;
  state: MemoryLayerBackendState;
  healthy: boolean;
  summary?: string;
  counts?: MemoryBackendCounts;
  quota?: MemoryBackendQuota;
  error?: string | null;
}

export interface ParsedPluginMemoryBackendId {
  pluginId: string;
  backendId: string;
}

export interface MemoryPartialRoutingNotice {
  backend: PluginMemoryBackendInfo;
  layers: MemoryLayer[];
}

export interface MemoryDefaultProviderUpdate {
  next: MemoryProvidersConfig;
  routedPartial: MemoryPartialRoutingNotice | null;
}

/** True when an entry was edited more than 60 seconds after its initial write. */
export function memoryEntryChangedSinceWritten(entry: MemoryEntry): boolean {
  return entry.updatedAt - entry.createdAt > 60_000;
}

export const MEMORY_DRAFT_TITLE_CHARS: number = 80;
export const MEMORY_DRAFT_DESCRIPTION_CHARS: number = 200;
export const MEMORY_DRAFT_BODY_CHARS: number = 8_000;

export interface MemoryProject {
  path: string;
  name: string;
  count: number;
  countUnknown?: boolean;
}

export interface MemoryOverview {
  enabled: boolean;
  botEnabled?: boolean;
  global: MemoryEntry[];
  projects: MemoryProject[];
  importable: number;
  providers?: MemoryProvidersConfig;
  availableBackends?: PluginMemoryBackendInfo[];
  layers?: MemoryLayerStatuses;
}

export interface MemoryImportEntry {
  key: string;
  title: string;
  description: string;
  aboutUser: boolean;
}

export interface MemoryImportSource {
  id: string;
  agentId: string;
  agentName: string;
  project: string;
  projectName: string;
  entries: MemoryImportEntry[];
}

export interface MemoryImportScan {
  sources: MemoryImportSource[];
}

export function memoryImportScanCount(scan: MemoryImportScan): number {
  let total = 0;
  for (let i = 0; i < scan.sources.length; i++) {
    total += scan.sources[i].entries.length;
  }
  return total;
}

export interface MemoryImportResult {
  imported: number;
  skipped: number;
  global: number;
}

export type MemoryRefusal =
  | 'memory_secret'
  | 'memory_full'
  | 'memory_changed'
  | 'memory_gone'
  | 'memory_off'
  | 'memory_not_found'
  | 'memory_conflict'
  | 'memory_invalid'
  | 'memory_read_only';

export function parseMemoryRefusal(reason: string | undefined): MemoryRefusal | undefined {
  if (reason === undefined) return undefined;
  switch (reason) {
    case 'memory_secret':
    case 'memory_full':
    case 'memory_changed':
    case 'memory_gone':
    case 'memory_off':
    case 'memory_not_found':
    case 'memory_conflict':
    case 'memory_invalid':
    case 'memory_read_only':
      return reason;
    default:
      return undefined;
  }
}

// ============================================================================
// Memory Backend ID, External URL Validation & Routing Helpers (ArkTS-strict)
// ============================================================================

const INSTALLED_PLUGIN_ID_RE: RegExp = /^p[0-9a-f]{12}$/;
const PLUGIN_MEMORY_BACKEND_ID_RE: RegExp = /^[a-z][a-z0-9-]{0,39}$/;
const MEMORY_BACKEND_PREFIX: string = 'plugin:';
const IPV6_INNER_RE: RegExp = /^[0-9a-fA-F:.]{2,64}$/;
const FORBIDDEN_HOST_CHAR_RE: RegExp = /[%\s<>\"'{}\|^`;,()\\]/;

export function isMemoryLayerValue(value: string): boolean {
  return value === 'global' || value === 'project' || value === 'bot';
}

export function parsePluginMemoryBackendId(fullId: string): ParsedPluginMemoryBackendId | null {
  if (!fullId.startsWith(MEMORY_BACKEND_PREFIX)) return null;
  const rest = fullId.slice(MEMORY_BACKEND_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0) return null;
  const pluginId = rest.slice(0, colon);
  const backendId = rest.slice(colon + 1);
  if (!INSTALLED_PLUGIN_ID_RE.test(pluginId) || !PLUGIN_MEMORY_BACKEND_ID_RE.test(backendId)) {
    return null;
  }
  return { pluginId, backendId };
}

export function isValidMemoryBackendId(value: string): boolean {
  if (value === BUILTIN_MEMORY_BACKEND_ID) return true;
  return parsePluginMemoryBackendId(value) !== null;
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return /\s/.test(value);
}

function isValidPortString(portText: string): boolean {
  if (!/^[0-9]{1,5}$/.test(portText)) return false;
  const port = Number(portText);
  return Number.isSafeInteger(port) && port >= 0 && port <= 65535;
}

/**
 * Validates an HTTPS-only, credential-free external URL for memory entries.
 * Pure ArkTS implementation without DOM/Node `URL` globals.
 */
export function isValidExternalMemoryUrl(value: string | undefined | null): boolean {
  if (value === undefined || value === null) return false;
  if (value.length === 0 || value.length > MEMORY_EXTERNAL_URL_MAX_CHARS) return false;
  if (hasControlOrWhitespace(value)) return false;
  if (!/^https:\/\//i.test(value)) return false;

  const afterScheme = value.slice(8);
  let authEnd = afterScheme.length;
  for (let i = 0; i < afterScheme.length; i++) {
    const ch = afterScheme.charAt(i);
    if (ch === '/' || ch === '?' || ch === '#') {
      authEnd = i;
      break;
    }
    if (ch === '\\') {
      return false;
    }
  }
  const authority = afterScheme.slice(0, authEnd);
  if (authority.length === 0) return false;
  // Reject any embedded credentials / userinfo (`user@host`, `:pass@host`).
  if (authority.indexOf('@') >= 0) return false;

  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 2) return false;
    const inner = authority.slice(1, close);
    if (!IPV6_INNER_RE.test(inner) || inner.indexOf(':') < 0) return false;
    const remainder = authority.slice(close + 1);
    if (remainder.length > 0) {
      if (!remainder.startsWith(':')) return false;
      if (!isValidPortString(remainder.slice(1))) return false;
    }
    return true;
  }

  const colonIdx = authority.indexOf(':');
  let host = authority;
  if (colonIdx >= 0) {
    // Reject multiple colons outside brackets.
    if (authority.indexOf(':', colonIdx + 1) >= 0) return false;
    host = authority.slice(0, colonIdx);
    const portText = authority.slice(colonIdx + 1);
    if (!isValidPortString(portText)) return false;
  }

  if (host.length === 0 || host.length > 253) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.indexOf('..') >= 0) return false;
  if (FORBIDDEN_HOST_CHAR_RE.test(host)) return false;
  return true;
}

export function defaultBuiltinLayerStatus(): MemoryLayerBackendStatus {
  return {
    backendId: BUILTIN_MEMORY_BACKEND_ID,
    overridden: false,
    state: 'ready',
    capabilities: {
      semanticSearch: BUILTIN_MEMORY_CAPABILITIES.semanticSearch,
      write: BUILTIN_MEMORY_CAPABILITIES.write,
      update: BUILTIN_MEMORY_CAPABILITIES.update,
      delete: BUILTIN_MEMORY_CAPABILITIES.delete,
      sessionContext: BUILTIN_MEMORY_CAPABILITIES.sessionContext,
    },
  };
}

export function getMemoryLayerStatus(
  layers: MemoryLayerStatuses | undefined,
  layer: MemoryLayer,
): MemoryLayerBackendStatus | undefined {
  if (layers === undefined) return undefined;
  if (layer === 'global') return layers.global;
  if (layer === 'project') return layers.project;
  return layers.bot;
}

export function resolveMemoryLayerStatus(
  overview: MemoryOverview | null | undefined,
  layer: MemoryLayer,
): MemoryLayerBackendStatus {
  const status = getMemoryLayerStatus(overview?.layers, layer);
  return status !== undefined ? status : defaultBuiltinLayerStatus();
}

export function resolveMemoryProvidersConfig(
  overview: MemoryOverview | null | undefined,
): MemoryProvidersConfig {
  if (overview !== null && overview !== undefined && overview.providers !== undefined) {
    return overview.providers;
  }
  return { defaultBackend: BUILTIN_MEMORY_BACKEND_ID };
}

export function getMemoryLayerOverride(
  overrides: MemoryLayerOverrides | undefined,
  layer: MemoryLayer,
): string | null | undefined {
  if (overrides === undefined) return undefined;
  if (layer === 'global') return overrides.global;
  if (layer === 'project') return overrides.project;
  return overrides.bot;
}

export function cleanMemoryLayerOverrides(raw: MemoryLayerOverrides | undefined): MemoryLayerOverrides {
  const out: MemoryLayerOverrides = {};
  if (raw === undefined) return out;
  if (raw.global !== undefined && raw.global !== null && raw.global.length > 0) {
    out.global = raw.global;
  }
  if (raw.project !== undefined && raw.project !== null && raw.project.length > 0) {
    out.project = raw.project;
  }
  if (raw.bot !== undefined && raw.bot !== null && raw.bot.length > 0) {
    out.bot = raw.bot;
  }
  return out;
}

export function hasAnyMemoryLayerOverrides(raw: MemoryLayerOverrides | undefined): boolean {
  if (raw === undefined) return false;
  return (raw.global !== undefined && raw.global !== null && raw.global.length > 0) ||
    (raw.project !== undefined && raw.project !== null && raw.project.length > 0) ||
    (raw.bot !== undefined && raw.bot !== null && raw.bot.length > 0);
}

export function countMemoryLayerOverrides(config: MemoryProvidersConfig): number {
  const raw = config.layerOverrides;
  if (raw === undefined) return 0;
  let count = 0;
  if (raw.global !== undefined && raw.global !== null && raw.global.length > 0) count++;
  if (raw.project !== undefined && raw.project !== null && raw.project.length > 0) count++;
  if (raw.bot !== undefined && raw.bot !== null && raw.bot.length > 0) count++;
  return count;
}

function setMemoryLayerOverride(
  src: MemoryLayerOverrides,
  layer: MemoryLayer,
  value: string | null,
): MemoryLayerOverrides {
  const next = cleanMemoryLayerOverrides(src);
  if (layer === 'global') {
    next.global = value !== null && value.length > 0 ? value : undefined;
  } else if (layer === 'project') {
    next.project = value !== null && value.length > 0 ? value : undefined;
  } else {
    next.bot = value !== null && value.length > 0 ? value : undefined;
  }
  return cleanMemoryLayerOverrides(next);
}

export function memoryBackendInfoById(
  backends: ReadonlyArray<PluginMemoryBackendInfo> | undefined,
  backendId: string,
): PluginMemoryBackendInfo | null {
  if (backendId === BUILTIN_MEMORY_BACKEND_ID || backends === undefined) return null;
  for (let i = 0; i < backends.length; i++) {
    if (backends[i].id === backendId) return backends[i];
  }
  return null;
}

export function memoryBackendDisplayName(
  backendId: string,
  backends: ReadonlyArray<PluginMemoryBackendInfo> | undefined,
  builtinLabel: string,
): string {
  if (backendId === BUILTIN_MEMORY_BACKEND_ID) return builtinLabel;
  const found = memoryBackendInfoById(backends, backendId);
  if (found !== null) return found.name;
  const parsed = parsePluginMemoryBackendId(backendId);
  return parsed !== null ? parsed.backendId : backendId;
}

export function memoryBackendPluginId(
  backendId: string,
  backends: ReadonlyArray<PluginMemoryBackendInfo> | undefined,
): string | null {
  if (backendId === BUILTIN_MEMORY_BACKEND_ID) return null;
  const found = memoryBackendInfoById(backends, backendId);
  if (found !== null && found.pluginId.length > 0) return found.pluginId;
  const parsed = parsePluginMemoryBackendId(backendId);
  return parsed !== null ? parsed.pluginId : null;
}

export function memoryBackendsForLayer(
  backends: ReadonlyArray<PluginMemoryBackendInfo> | undefined,
  layer: MemoryLayer,
): PluginMemoryBackendInfo[] {
  const out: PluginMemoryBackendInfo[] = [];
  if (backends === undefined) return out;
  for (let i = 0; i < backends.length; i++) {
    if (backends[i].layers.indexOf(layer) >= 0) {
      out.push(backends[i]);
    }
  }
  return out;
}

export function isMemoryLayerExternal(status: MemoryLayerBackendStatus): boolean {
  return status.backendId !== BUILTIN_MEMORY_BACKEND_ID;
}

export function isMemoryLayerDegraded(status: MemoryLayerBackendStatus): boolean {
  return status.backendId !== BUILTIN_MEMORY_BACKEND_ID && status.state !== 'ready';
}

export function memoryLayerCapabilities(status: MemoryLayerBackendStatus): PluginMemoryCapabilities {
  if (status.backendId === BUILTIN_MEMORY_BACKEND_ID) {
    return {
      semanticSearch: BUILTIN_MEMORY_CAPABILITIES.semanticSearch,
      write: BUILTIN_MEMORY_CAPABILITIES.write,
      update: BUILTIN_MEMORY_CAPABILITIES.update,
      delete: BUILTIN_MEMORY_CAPABILITIES.delete,
      sessionContext: BUILTIN_MEMORY_CAPABILITIES.sessionContext,
    };
  }
  if (status.state !== 'ready' || status.capabilities === null) {
    return disabledMemoryCapabilities();
  }
  return status.capabilities;
}

export function canWriteMemoryLayer(status: MemoryLayerBackendStatus): boolean {
  return status.state === 'ready' && memoryLayerCapabilities(status).write;
}

export function canUpdateMemoryEntry(status: MemoryLayerBackendStatus, entry: MemoryEntry): boolean {
  return status.state === 'ready' && memoryLayerCapabilities(status).update && entry.readOnly !== true;
}

export function canDeleteMemoryEntry(status: MemoryLayerBackendStatus, entry: MemoryEntry): boolean {
  return status.state === 'ready' && memoryLayerCapabilities(status).delete && entry.readOnly !== true;
}

export function canMoveMemoryEntryToGlobal(
  sourceStatus: MemoryLayerBackendStatus,
  globalStatus: MemoryLayerBackendStatus,
  entry: MemoryEntry,
): boolean {
  return canDeleteMemoryEntry(sourceStatus, entry) && canWriteMemoryLayer(globalStatus);
}

export function hasAnySemanticSearchLayer(
  overview: MemoryOverview | null | undefined,
  specificLayer?: MemoryLayer,
): boolean {
  if (overview === null || overview === undefined) return false;
  if (specificLayer !== undefined) {
    const st = resolveMemoryLayerStatus(overview, specificLayer);
    return st.state === 'ready' && memoryLayerCapabilities(st).semanticSearch;
  }
  for (let i = 0; i < MEMORY_LAYERS.length; i++) {
    const st = resolveMemoryLayerStatus(overview, MEMORY_LAYERS[i]);
    if (st.state === 'ready' && memoryLayerCapabilities(st).semanticSearch) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the next `MemoryProvidersConfig` when selecting a provider in the Default provider selector.
 * If the chosen plugin only supports a subset of layers, routes it into `layerOverrides` for its
 * supported layers and returns `routedPartial` so the UI can expand per-layer overrides and inform the user.
 */
export function buildDefaultMemoryProviderUpdate(
  current: MemoryProvidersConfig,
  selected: string,
  backends: ReadonlyArray<PluginMemoryBackendInfo>,
): MemoryDefaultProviderUpdate {
  const cleaned = cleanMemoryLayerOverrides(current.layerOverrides);
  if (selected === BUILTIN_MEMORY_BACKEND_ID) {
    const next: MemoryProvidersConfig = hasAnyMemoryLayerOverrides(cleaned)
      ? { defaultBackend: BUILTIN_MEMORY_BACKEND_ID, layerOverrides: cleaned }
      : { defaultBackend: BUILTIN_MEMORY_BACKEND_ID };
    return { next, routedPartial: null };
  }

  const backend = memoryBackendInfoById(backends, selected);
  let coversAllLayers = false;
  if (backend !== null) {
    coversAllLayers = true;
    for (let i = 0; i < MEMORY_LAYERS.length; i++) {
      if (backend.layers.indexOf(MEMORY_LAYERS[i]) < 0) {
        coversAllLayers = false;
        break;
      }
    }
  }

  if (backend !== null && !coversAllLayers) {
    let overrides = cleaned;
    for (let i = 0; i < backend.layers.length; i++) {
      overrides = setMemoryLayerOverride(overrides, backend.layers[i], backend.id);
    }
    const nextDefault = current.defaultBackend === backend.id
      ? BUILTIN_MEMORY_BACKEND_ID
      : current.defaultBackend;
    return {
      next: { defaultBackend: nextDefault, layerOverrides: overrides },
      routedPartial: { backend, layers: backend.layers.slice() },
    };
  }

  const next: MemoryProvidersConfig = hasAnyMemoryLayerOverrides(cleaned)
    ? { defaultBackend: selected, layerOverrides: cleaned }
    : { defaultBackend: selected };
  return { next, routedPartial: null };
}

/** Computes the next `MemoryProvidersConfig` when changing one layer's override (`null` = follow default). */
export function buildLayerMemoryOverrideUpdate(
  current: MemoryProvidersConfig,
  layer: MemoryLayer,
  nextValue: string | null,
): MemoryProvidersConfig {
  const overrides = setMemoryLayerOverride(
    cleanMemoryLayerOverrides(current.layerOverrides),
    layer,
    nextValue,
  );
  return hasAnyMemoryLayerOverrides(overrides)
    ? { defaultBackend: current.defaultBackend, layerOverrides: overrides }
    : { defaultBackend: current.defaultBackend };
}

/**
 * Resets a single layer back to Kettu built-in without disturbing other external layers.
 * Collapses redundant overrides if all three layers now resolve to built-in.
 */
export function buildResetMemoryLayerToBuiltinUpdate(
  current: MemoryProvidersConfig,
  layer: MemoryLayer,
  backends: ReadonlyArray<PluginMemoryBackendInfo> | undefined,
): MemoryProvidersConfig {
  let overrides = cleanMemoryLayerOverrides(current.layerOverrides);
  if (current.defaultBackend === BUILTIN_MEMORY_BACKEND_ID) {
    overrides = setMemoryLayerOverride(overrides, layer, null);
  } else {
    overrides = setMemoryLayerOverride(overrides, layer, BUILTIN_MEMORY_BACKEND_ID);
  }

  const defaultInfo = memoryBackendInfoById(backends, current.defaultBackend);
  let allBuiltin = true;
  for (let i = 0; i < MEMORY_LAYERS.length; i++) {
    const candidate = MEMORY_LAYERS[i];
    const overrideVal = getMemoryLayerOverride(overrides, candidate);
    const chosen = overrideVal !== undefined && overrideVal !== null && overrideVal.length > 0
      ? overrideVal
      : current.defaultBackend;
    if (chosen === BUILTIN_MEMORY_BACKEND_ID) continue;
    if (
      (overrideVal === undefined || overrideVal === null) &&
      defaultInfo !== null &&
      defaultInfo.layers.indexOf(candidate) < 0
    ) {
      continue;
    }
    allBuiltin = false;
    break;
  }

  if (allBuiltin) {
    return { defaultBackend: BUILTIN_MEMORY_BACKEND_ID };
  }
  return hasAnyMemoryLayerOverrides(overrides)
    ? { defaultBackend: current.defaultBackend, layerOverrides: overrides }
    : { defaultBackend: current.defaultBackend };
}

/** Picks the best localized text from a plugin manifest text map (`Record<string, string>`). */
export function pickMemoryBackendText(
  texts: Record<string, string> | undefined,
  fallback: string,
  locale: string,
): string {
  if (texts === undefined) return fallback;
  const trimmed = locale.trim();
  if (trimmed.length > 0) {
    const exact = texts[trimmed];
    if (exact !== undefined && exact.trim().length > 0) return exact.trim();
    const lower = trimmed.toLowerCase();
    const keys = Object.keys(texts);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) {
        const hit = texts[keys[i]];
        if (hit !== undefined && hit.trim().length > 0) return hit.trim();
      }
    }
    if (lower.startsWith('zh')) {
      const zhCandidates: ReadonlyArray<string> = ['zh-CN', 'zh-Hans', 'zh-hans', 'zh_CN', 'zh'];
      for (let i = 0; i < zhCandidates.length; i++) {
        const hit = texts[zhCandidates[i]];
        if (hit !== undefined && hit.trim().length > 0) return hit.trim();
      }
    }
    const dashIdx = lower.indexOf('-');
    const shortLang = dashIdx > 0 ? lower.slice(0, dashIdx) : lower;
    const shortHit = texts[shortLang];
    if (shortHit !== undefined && shortHit.trim().length > 0) return shortHit.trim();
  }
  const enHit = texts['en'];
  if (enHit !== undefined && enHit.trim().length > 0) return enHit.trim();
  const allKeys = Object.keys(texts);
  for (let i = 0; i < allKeys.length; i++) {
    const first = texts[allKeys[i]];
    if (first !== undefined && first.trim().length > 0) return first.trim();
  }
  return fallback;
}

/** Formats a list of memory layers cleanly for English or Simplified Chinese copy. */
export function formatMemoryLayerList(
  layers: ReadonlyArray<MemoryLayer>,
  globalLabel: string,
  projectLabel: string,
  botLabel: string,
  language: string,
): string {
  const labels: string[] = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (layer === 'global') labels.push(globalLabel);
    else if (layer === 'project') labels.push(projectLabel);
    else labels.push(botLabel);
  }
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0];
  if (language.toLowerCase().startsWith('zh')) {
    return labels.join('、');
  }
  if (labels.length === 2) {
    return `${labels[0]} and ${labels[1]}`;
  }
  return `${labels.slice(0, labels.length - 1).join(', ')}, and ${labels[labels.length - 1]}`;
}
