// Wire encoders and decoders for Kettu host memory RPCs (`memory.*`),
// including pluggable memoryBackend providers, per-layer routing, paged queries, and backend health.

import {
  BUILTIN_MEMORY_BACKEND_ID,
  isMemoryLayerValue,
  isValidExternalMemoryUrl,
  isValidMemoryBackendId,
  MEMORY_QUERY_MAX_CHARS,
  MEMORY_QUERY_MAX_LIMIT,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  MemoryBackendCounts,
  MemoryBackendQuota,
  MemoryBackendStatusResponse,
  MemoryDraft,
  MemoryEntry,
  MemoryImportEntry,
  MemoryImportResult,
  MemoryImportScan,
  MemoryImportSource,
  MemoryLayer,
  MemoryLayerBackendState,
  MemoryLayerBackendStatus,
  MemoryLayerOverrides,
  MemoryLayerStatuses,
  MemoryListResult,
  MemoryOverview,
  MemoryProject,
  MemoryProvidersConfig,
  MemoryQueryMode,
  MemoryScope,
  MemorySource,
  PluginMemoryBackendDecl,
  PluginMemoryBackendInfo,
  PluginMemoryBackendState,
  PluginMemoryCapabilities,
} from '../../../../../yuyu_kit/src/main/ets/index';

type WireObj = Record<string, unknown>;

function asObj(value: unknown): WireObj | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireObj : undefined;
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback: string = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optNullableStr(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

function num(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optNonNegInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function bool(value: unknown, fallback: boolean = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseStringMap(value: unknown): Record<string, string> {
  const raw = asObj(value);
  const out: Record<string, string> = {};
  if (raw === undefined) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = optStr(raw[k]);
    if (v !== undefined && v.trim().length > 0) {
      out[k] = v;
    }
  }
  return out;
}

function lastPathComponent(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (trimmed.length === 0) return path;
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 0 ? last : path;
}

export function parseMemoryLayer(value: unknown): MemoryLayer | undefined {
  if (typeof value !== 'string') return undefined;
  return isMemoryLayerValue(value) ? (value as MemoryLayer) : undefined;
}

export function parseMemoryLayers(value: unknown): MemoryLayer[] {
  const out: MemoryLayer[] = [];
  const raw = asArr(value);
  for (let i = 0; i < raw.length; i++) {
    const layer = parseMemoryLayer(raw[i]);
    if (layer !== undefined && out.indexOf(layer) < 0) {
      out.push(layer);
    }
  }
  return out;
}

function parsePluginBackendState(value: unknown): PluginMemoryBackendState | undefined {
  if (value === 'ready' || value === 'needs_setup' || value === 'disabled' || value === 'error') {
    return value;
  }
  return undefined;
}

function parseLayerBackendState(value: unknown): MemoryLayerBackendState | undefined {
  if (value === 'missing') return 'missing';
  return parsePluginBackendState(value);
}

export function parsePluginMemoryCapabilities(value: unknown): PluginMemoryCapabilities | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  return {
    semanticSearch: bool(raw['semanticSearch'], false),
    write: bool(raw['write'], false),
    update: bool(raw['update'], false),
    delete: bool(raw['delete'], false),
    sessionContext: bool(raw['sessionContext'], false),
  };
}

export function parsePluginMemoryBackendDecl(value: unknown): PluginMemoryBackendDecl | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw['id']).trim();
  if (id.length === 0) return undefined;
  const layers = parseMemoryLayers(raw['layers']);
  if (layers.length === 0) return undefined;
  const capabilities = parsePluginMemoryCapabilities(raw['capabilities']) ?? {
    semanticSearch: false,
    write: false,
    update: false,
    delete: false,
    sessionContext: false,
  };
  const title = parseStringMap(raw['title']);
  const description = parseStringMap(raw['description']);
  const decl: PluginMemoryBackendDecl = {
    id,
    title,
    layers,
    capabilities,
  };
  if (Object.keys(description).length > 0) {
    decl.description = description;
  }
  return decl;
}

export function parsePluginMemoryBackendInfo(value: unknown): PluginMemoryBackendInfo | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw['id']).trim();
  const pluginId = str(raw['pluginId']).trim();
  const backendId = str(raw['backendId']).trim();
  const name = str(raw['name']).trim() || backendId;
  if (id.length === 0 || pluginId.length === 0 || backendId.length === 0) return undefined;
  const layers = parseMemoryLayers(raw['layers']);
  if (layers.length === 0) return undefined;
  const capabilities = parsePluginMemoryCapabilities(raw['capabilities']) ?? {
    semanticSearch: false,
    write: false,
    update: false,
    delete: false,
    sessionContext: false,
  };
  const state = parsePluginBackendState(raw['state']) ?? 'error';
  const info: PluginMemoryBackendInfo = {
    id,
    pluginId,
    backendId,
    name,
    layers,
    capabilities,
    state,
  };
  const description = optStr(raw['description']);
  if (description !== undefined && description.length > 0) {
    info.description = description;
  }
  const statusText = optNullableStr(raw['statusText']);
  if (statusText !== undefined) {
    info.statusText = statusText;
  }
  return info;
}

export function parseMemoryLayerOverrides(value: unknown): MemoryLayerOverrides | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const out: MemoryLayerOverrides = {};
  let hasAny = false;

  const g = raw['global'];
  if (g === null) {
    out.global = null;
    hasAny = true;
  } else if (typeof g === 'string' && isValidMemoryBackendId(g)) {
    out.global = g;
    hasAny = true;
  }

  const p = raw['project'];
  if (p === null) {
    out.project = null;
    hasAny = true;
  } else if (typeof p === 'string' && isValidMemoryBackendId(p)) {
    out.project = p;
    hasAny = true;
  }

  const b = raw['bot'];
  if (b === null) {
    out.bot = null;
    hasAny = true;
  } else if (typeof b === 'string' && isValidMemoryBackendId(b)) {
    out.bot = b;
    hasAny = true;
  }

  return hasAny ? out : undefined;
}

export function parseMemoryProvidersConfig(value: unknown): MemoryProvidersConfig {
  const raw = asObj(value);
  if (raw === undefined) {
    return { defaultBackend: BUILTIN_MEMORY_BACKEND_ID };
  }
  const rawDefault = optStr(raw['defaultBackend']);
  const defaultBackend = rawDefault !== undefined && isValidMemoryBackendId(rawDefault)
    ? rawDefault
    : BUILTIN_MEMORY_BACKEND_ID;
  const overrides = parseMemoryLayerOverrides(raw['layerOverrides']);
  if (overrides !== undefined) {
    return { defaultBackend, layerOverrides: overrides };
  }
  return { defaultBackend };
}

export function parseMemoryLayerBackendStatus(value: unknown): MemoryLayerBackendStatus | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const backendId = str(raw['backendId']).trim();
  if (backendId.length === 0) return undefined;
  const state = parseLayerBackendState(raw['state']) ?? 'error';
  const capabilities = raw['capabilities'] === null
    ? null
    : (parsePluginMemoryCapabilities(raw['capabilities']) ?? null);
  const status: MemoryLayerBackendStatus = {
    backendId,
    overridden: bool(raw['overridden'], false),
    state,
    capabilities,
  };
  const err = optNullableStr(raw['error']);
  if (err !== undefined) {
    status.error = err;
  }
  const statusText = optNullableStr(raw['statusText']);
  if (statusText !== undefined) {
    status.statusText = statusText;
  }
  return status;
}

export function parseMemoryLayerStatuses(value: unknown): MemoryLayerStatuses | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const globalStatus = parseMemoryLayerBackendStatus(raw['global']);
  const projectStatus = parseMemoryLayerBackendStatus(raw['project']);
  const botStatus = parseMemoryLayerBackendStatus(raw['bot']);
  if (globalStatus === undefined && projectStatus === undefined && botStatus === undefined) {
    return undefined;
  }
  const out: MemoryLayerStatuses = {};
  if (globalStatus !== undefined) out.global = globalStatus;
  if (projectStatus !== undefined) out.project = projectStatus;
  if (botStatus !== undefined) out.bot = botStatus;
  return out;
}

export function encodeMemoryScope(scope: MemoryScope): WireObj {
  if (scope.layer === 'project') {
    return { layer: 'project', project: scope.project };
  }
  if (scope.layer === 'bot') {
    return { layer: 'bot', botId: scope.botId };
  }
  return { layer: 'global' };
}

export function encodeMemoryDraft(draft: MemoryDraft): WireObj {
  return {
    title: draft.title,
    description: draft.description,
    body: draft.body,
  };
}

export function encodeMemoryQueryParams(
  scope: MemoryScope,
  query?: string,
  offset?: number,
  limit?: number,
): WireObj {
  const params: WireObj = {
    scope: encodeMemoryScope(scope),
  };
  if (query !== undefined && query.length > 0) {
    params['query'] = query.slice(0, MEMORY_QUERY_MAX_CHARS);
  }
  if (offset !== undefined && Number.isFinite(offset) && offset >= 0) {
    params['offset'] = Math.floor(offset);
  }
  if (limit !== undefined && Number.isFinite(limit) && limit >= 1) {
    params['limit'] = Math.min(MEMORY_QUERY_MAX_LIMIT, Math.floor(limit));
  }
  return params;
}

export function encodeMemoryProvidersConfig(config: MemoryProvidersConfig): WireObj {
  const out: WireObj = {
    defaultBackend: config.defaultBackend,
  };
  if (config.layerOverrides !== undefined) {
    const overridesObj: WireObj = {};
    let hasKeys = false;
    if (config.layerOverrides.global !== undefined) {
      overridesObj['global'] = config.layerOverrides.global;
      hasKeys = true;
    }
    if (config.layerOverrides.project !== undefined) {
      overridesObj['project'] = config.layerOverrides.project;
      hasKeys = true;
    }
    if (config.layerOverrides.bot !== undefined) {
      overridesObj['bot'] = config.layerOverrides.bot;
      hasKeys = true;
    }
    if (hasKeys) {
      out['layerOverrides'] = overridesObj;
    }
  }
  return out;
}

export function encodeMemoryImportSources(sources: MemoryImportSource[]): WireObj[] {
  const out: WireObj[] = [];
  for (let i = 0; i < sources.length; i++) {
    out.push({
      agentId: sources[i].agentId,
      project: sources[i].project,
    });
  }
  return out;
}

function parseMemorySource(value: unknown): MemorySource {
  const raw = asObj(value);
  if (raw === undefined) return {};
  return {
    agentId: optStr(raw['agentId']),
    sessionId: optStr(raw['sessionId']),
  };
}

export function parseMemoryEntry(value: unknown): MemoryEntry | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw['id']);
  const title = str(raw['title']);
  if (id.length === 0 || title.length === 0) return undefined;
  const updatedAt = num(raw['updatedAt'], 0);
  const createdAt = typeof raw['createdAt'] === 'number' && Number.isFinite(raw['createdAt'] as number)
    ? (raw['createdAt'] as number) : updatedAt;
  const entry: MemoryEntry = {
    id,
    title,
    description: str(raw['description']),
    body: str(raw['body']),
    createdAt,
    updatedAt,
    source: parseMemorySource(raw['source']),
  };
  if (typeof raw['readOnly'] === 'boolean') {
    entry.readOnly = raw['readOnly'] as boolean;
  }
  const externalUrl = optStr(raw['externalUrl']);
  if (externalUrl !== undefined && isValidExternalMemoryUrl(externalUrl)) {
    entry.externalUrl = externalUrl;
  }
  return entry;
}

export function parseMemoryEntries(value: unknown): MemoryEntry[] {
  const out: MemoryEntry[] = [];
  for (const item of asArr(value)) {
    const parsed = parseMemoryEntry(item);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

export function parseMemoryListResult(value: unknown): MemoryListResult {
  if (Array.isArray(value)) {
    const items = parseMemoryEntries(value);
    return { items, hasMore: false, total: items.length };
  }
  const raw = asObj(value);
  if (raw === undefined) {
    return { items: [], hasMore: false };
  }
  const items = parseMemoryEntries(raw['items']);
  const result: MemoryListResult = {
    items,
    hasMore: bool(raw['hasMore'], false),
  };
  const total = optNonNegInt(raw['total']);
  if (total !== undefined) {
    result.total = total;
  }
  const modeVal = raw['mode'];
  if (modeVal === 'keyword' || modeVal === 'semantic') {
    result.mode = modeVal as MemoryQueryMode;
  }
  return result;
}

export function parseMemoryBackendStatusResponse(value: unknown): MemoryBackendStatusResponse | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const backendId = str(raw['backendId']).trim();
  if (backendId.length === 0) return undefined;
  const state = parseLayerBackendState(raw['state']) ?? 'error';
  const out: MemoryBackendStatusResponse = {
    backendId,
    state,
    healthy: bool(raw['healthy'], false),
  };
  const summary = optStr(raw['summary']);
  if (summary !== undefined && summary.length > 0) {
    out.summary = summary;
  }
  const rawCounts = asObj(raw['counts']);
  if (rawCounts !== undefined) {
    const counts: MemoryBackendCounts = {};
    const g = optNonNegInt(rawCounts['global']);
    const p = optNonNegInt(rawCounts['project']);
    const b = optNonNegInt(rawCounts['bot']);
    if (g !== undefined) counts.global = g;
    if (p !== undefined) counts.project = p;
    if (b !== undefined) counts.bot = b;
    if (g !== undefined || p !== undefined || b !== undefined) {
      out.counts = counts;
    }
  }
  const rawQuota = asObj(raw['quota']);
  if (rawQuota !== undefined) {
    const quota: MemoryBackendQuota = {};
    const used = optNonNegInt(rawQuota['used']);
    const limit = optNonNegInt(rawQuota['limit']);
    if (used !== undefined) quota.used = used;
    if (limit !== undefined) quota.limit = limit;
    if (used !== undefined || limit !== undefined) {
      out.quota = quota;
    }
  }
  const err = optNullableStr(raw['error']);
  if (err !== undefined) {
    out.error = err;
  }
  return out;
}

function parseMemoryProject(value: unknown): MemoryProject | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const path = str(raw['path']);
  if (path.length === 0) return undefined;
  const name = str(raw['name']) || lastPathComponent(path);
  const project: MemoryProject = {
    path,
    name,
    count: Math.max(0, Math.round(num(raw['count'], 0))),
  };
  if (typeof raw['countUnknown'] === 'boolean') {
    project.countUnknown = raw['countUnknown'] as boolean;
  }
  return project;
}

export function parseMemoryOverview(value: unknown): MemoryOverview {
  const raw = asObj(value);
  if (raw === undefined) {
    return { enabled: false, global: [], projects: [], importable: 0 };
  }
  const projects: MemoryProject[] = [];
  for (const item of asArr(raw['projects'])) {
    const parsed = parseMemoryProject(item);
    if (parsed !== undefined) projects.push(parsed);
  }
  const overview: MemoryOverview = {
    enabled: bool(raw['enabled'], false),
    botEnabled: typeof raw.botEnabled === 'boolean' ? raw.botEnabled : undefined,
    global: parseMemoryEntries(raw['global']),
    projects,
    importable: Math.max(0, Math.round(num(raw['importable'], 0))),
  };
  if (raw['providers'] !== undefined) {
    overview.providers = parseMemoryProvidersConfig(raw['providers']);
  }
  if (Array.isArray(raw['availableBackends'])) {
    const backends: PluginMemoryBackendInfo[] = [];
    const list = raw['availableBackends'] as unknown[];
    for (let i = 0; i < list.length; i++) {
      const parsed = parsePluginMemoryBackendInfo(list[i]);
      if (parsed !== undefined) backends.push(parsed);
    }
    overview.availableBackends = backends;
  }
  const layers = parseMemoryLayerStatuses(raw['layers']);
  if (layers !== undefined) {
    overview.layers = layers;
  }
  return overview;
}

function parseMemoryImportEntry(value: unknown): MemoryImportEntry | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const key = str(raw['key']);
  const title = str(raw['title']);
  if (key.length === 0 || title.length === 0) return undefined;
  return {
    key,
    title,
    description: str(raw['description']),
    aboutUser: bool(raw['aboutUser'], false),
  };
}

function parseMemoryImportSource(value: unknown): MemoryImportSource | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const agentId = str(raw['agentId']);
  const project = str(raw['project']);
  if (agentId.length === 0 || project.length === 0) return undefined;
  const entries: MemoryImportEntry[] = [];
  for (const item of asArr(raw['entries'])) {
    const parsed = parseMemoryImportEntry(item);
    if (parsed !== undefined) entries.push(parsed);
  }
  return {
    id: `${agentId}\n${project}`,
    agentId,
    agentName: str(raw['agentName']) || agentId,
    project,
    projectName: str(raw['projectName']) || lastPathComponent(project),
    entries,
  };
}

export function parseMemoryImportScan(value: unknown): MemoryImportScan {
  const raw = asObj(value);
  if (raw === undefined) return { sources: [] };
  const sources: MemoryImportSource[] = [];
  for (const item of asArr(raw['sources'])) {
    const parsed = parseMemoryImportSource(item);
    if (parsed !== undefined) sources.push(parsed);
  }
  return { sources };
}

export function parseMemoryImportResult(value: unknown): MemoryImportResult {
  const raw = asObj(value);
  if (raw === undefined) return { imported: 0, skipped: 0, global: 0 };
  return {
    imported: Math.max(0, Math.round(num(raw['imported'], 0))),
    skipped: Math.max(0, Math.round(num(raw['skipped'], 0))),
    global: Math.max(0, Math.round(num(raw['global'], 0))),
  };
}
