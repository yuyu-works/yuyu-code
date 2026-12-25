// Wire protocol parsers, encoders & RPC wrappers for Model Providers
// (`providers.*` & `agentProviders.listAll`), aligned 1:1 with desktop host-admin & iOS PR #222.
// One-way principle: providers manage endpoints/keys/models only; agents choose providers.

import type {
  AgentDefaultProviderChoice,
  AgentProviderBinding,
  AgentProviderBindingConfig,
  AgentProvidersConfig,
  AgentProviderTerminalConfig,
  DiscoveredConfigProvider,
  HostModelProvider,
  PendingSessionProvider,
  ProviderBalance,
  ProviderCategory,
  ProviderEndpoints,
  ProviderModel,
  ProviderPreset,
  ProviderPricing,
  ProviderProtocol,
  ProviderProtocolProbeStatus,
  ProviderStatusInfo,
  ProviderSyncModelsResult,
  ProviderTestResult,
  SessionProviderSwitchResult,
  SessionProviderView,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type ProvidersRpcCaller = (method: string, params: Object | null) => Promise<Object | null>;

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

function optBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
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

export const PRESET_PICKER_CATEGORIES: ProviderCategory[] = ['builtin', 'aggregator', 'local'];

export function matchesProviderPresetQuery(preset: ProviderPreset, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  const fields: string[] = [
    preset.id,
    preset.name,
    preset.zhName ?? '',
    preset.description ?? '',
    preset.zhDescription ?? '',
  ];
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].toLowerCase().includes(q)) return true;
  }
  const keywords = preset.modelKeywords ?? [];
  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i].trim().toLowerCase();
    if (kw.length > 0 && (kw.includes(q) || q.includes(kw))) return true;
  }
  for (let i = 0; i < preset.defaultModels.length; i++) {
    const m = preset.defaultModels[i];
    if (m.id.toLowerCase().includes(q) || (m.name !== undefined && m.name.toLowerCase().includes(q))) {
      return true;
    }
  }
  return false;
}

export function filterPresetsByCategory(
  presets: ProviderPreset[],
  category: ProviderCategory,
  query: string = '',
): ProviderPreset[] {
  const out: ProviderPreset[] = [];
  for (let i = 0; i < presets.length; i++) {
    if (presets[i].category === category && matchesProviderPresetQuery(presets[i], query)) {
      out.push(presets[i]);
    }
  }
  return out;
}

function parseCategory(raw: unknown): ProviderCategory {
  const s = str(raw).trim().toLowerCase();
  if (s === 'aggregator' || s === 'gateway' || s === 'proxy') return 'aggregator';
  if (s === 'local' || s === 'self-hosted' || s === 'ollama') return 'local';
  if (s === 'custom') return 'custom';
  return 'builtin';
}

function parseProtocol(raw: unknown): ProviderProtocol | undefined {
  const s = str(raw).trim().toLowerCase();
  if (s === 'anthropic' || s === 'chat' || s === 'responses' || s === 'gemini') return s;
  if (s === 'openai_chat' || s === 'openaichat') return 'chat';
  if (s === 'openai_responses' || s === 'openairesponses') return 'responses';
  return undefined;
}

function parseProtocolArray(raw: unknown): ProviderProtocol[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ProviderProtocol[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = parseProtocol(raw[i]);
    if (p !== undefined && !out.includes(p)) out.push(p);
  }
  return out.length > 0 ? out : undefined;
}

function parseProviderStatus(raw: unknown): ProviderStatusInfo | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const state = optStr(o.state);
  const rawProtocols = obj(o.protocols);
  let protocols: Record<string, ProviderProtocolProbeStatus> | undefined = undefined;
  if (rawProtocols !== undefined) {
    const map: Record<string, ProviderProtocolProbeStatus> = {};
    const keys = Object.keys(rawProtocols);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const pObj = obj(rawProtocols[k]);
      if (pObj === undefined) continue;
      const st = optStr(pObj.status);
      if (st === undefined) continue;
      map[k] = {
        status: st,
        latencyMs: optNum(pObj.latencyMs),
        error: optStr(pObj.error),
      };
    }
    if (Object.keys(map).length > 0) protocols = map;
  }
  if (state === undefined && protocols === undefined) return undefined;
  return { state, protocols };
}

export function parseProviderEndpoints(raw: unknown, fallbackBaseUrl?: string): ProviderEndpoints {
  const o = obj(raw);
  const out: ProviderEndpoints = {};
  if (o !== undefined) {
    out.anthropic = optStr(o.anthropic) ?? optStr(o.anthropicUrl);
    out.openaiChat = optStr(o.openaiChat) ?? optStr(o.openai_chat) ?? optStr(o.chat) ?? optStr(o.openai);
    out.openaiResponses = optStr(o.openaiResponses) ?? optStr(o.openai_responses) ?? optStr(o.responses);
    out.gemini = optStr(o.gemini) ?? optStr(o.geminiUrl);
  }
  if (out.anthropic === undefined && out.openaiChat === undefined &&
    out.openaiResponses === undefined && out.gemini === undefined) {
    const fb = optStr(fallbackBaseUrl);
    if (fb !== undefined) out.openaiChat = fb;
  }
  return out;
}

function parsePricing(raw: unknown): ProviderPricing | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const input = optNum(o.input) ?? optNum(o.inputPerMillion) ?? optNum(o.prompt);
  const output = optNum(o.output) ?? optNum(o.outputPerMillion) ?? optNum(o.completion);
  const cacheRead = optNum(o.cacheRead);
  const cacheWrite = optNum(o.cacheWrite);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined;
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    currency: optStr(o.currency),
  };
}

/** `source` is for models the host lists without one: a preset's, and those found at the address. */
export function parseProviderModel(raw: unknown, source?: string): ProviderModel | undefined {
  const o = obj(raw);
  const id = str(o?.id);
  if (o === undefined || id.length === 0) return undefined;
  const reasoningLevels = strArray(o.reasoningLevels);
  return {
    id,
    name: optStr(o.name),
    enabled: bool(o.enabled, true),
    contextWindow: optNum(o.contextWindow),
    pricing: parsePricing(o.price),
    protocols: parseProtocolArray(o.protocols),
    reasoning: optBool(o.reasoning),
    reasoningLevels: reasoningLevels.length > 0 ? reasoningLevels : undefined,
    missingUpstream: optBool(o.missingUpstream),
    wire: source === undefined ? o : { ...o, source },
  };
}

function parseProviderModels(raw: unknown, source?: string): ProviderModel[] {
  if (!Array.isArray(raw)) return [];
  const out: ProviderModel[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = parseProviderModel(raw[i], source);
    if (m !== undefined) out.push(m);
  }
  return out;
}

/** A preset's models, with only the recommended ones on when it recommends any. */
function parsePresetModels(raw: unknown): ProviderModel[] {
  const models = parseProviderModels(raw, 'preset');
  const recommended = (m: ProviderModel): boolean => (m.wire as WireObject).recommended === true;
  if (models.some(recommended)) {
    for (let i = 0; i < models.length; i++) models[i].enabled = recommended(models[i]);
  }
  return models;
}

/** The last four characters the host shows of a key. */
function keyHint(last4: unknown): string | undefined {
  const shown = optStr(last4);
  return shown !== undefined ? `••••${shown}` : undefined;
}

/** The host's `total` is what is left, and its `limit` the most a key may spend. */
export function parseProviderBalance(raw: unknown): ProviderBalance | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const remaining = optNum(o.total);
  const error = optStr(o.error);
  if (remaining === undefined && error === undefined) return undefined;
  return {
    amount: remaining,
    currency: optStr(o.currency),
    total: optNum(o.limit),
    remaining,
    updatedAt: optNum(o.fetchedAt),
    error,
  };
}

export function parseHostModelProvider(raw: unknown): HostModelProvider | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = str(o.id);
  if (id.length === 0) return undefined;
  const baseUrl = optStr(o.baseUrl) ?? optStr(o.url);
  return {
    id,
    name: str(o.name) || id,
    presetId: optStr(o.presetId) ?? optStr(o.preset),
    category: parseCategory(o.category ?? (o.isLocal === true ? 'local' : o.kind)),
    hasKey: bool(obj(o.key)?.set, false),
    keyHint: keyHint(obj(o.key)?.last4),
    endpoints: parseProviderEndpoints(o.endpoints, baseUrl),
    models: parseProviderModels(o.models),
    modelsPicked: optBool(o.modelsPicked),
    followPresetUpdates: optBool(o.followPresetUpdates),
    balance: parseProviderBalance(o.balance),
    status: parseProviderStatus(o.status),
    createdAt: optNum(o.createdAt),
    updatedAt: optNum(o.updatedAt),
  };
}

export function parseHostModelProviders(raw: unknown): HostModelProvider[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.providers;
  if (!Array.isArray(arr)) return [];
  const out: HostModelProvider[] = [];
  for (let i = 0; i < arr.length; i++) {
    const p = parseHostModelProvider(arr[i]);
    if (p !== undefined) out.push(p);
  }
  return out;
}

export function parseProviderPreset(raw: unknown): ProviderPreset | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = str(o.id);
  if (id.length === 0) return undefined;
  const keywords = strArray(o.modelKeywords);
  return {
    id,
    name: str(o.name) || id,
    zhName: optStr(o.zhName),
    category: parseCategory(o.category ?? (o.isLocal === true ? 'local' : o.catalogGroup)),
    website: optStr(o.website),
    apiKeyUrl: optStr(o.apiKeyUrl),
    description: optStr(o.description),
    zhDescription: optStr(o.zhDescription),
    modelKeywords: keywords.length > 0 ? keywords : undefined,
    endpoints: parseProviderEndpoints(o.endpoints, optStr(o.baseUrl)),
    defaultModels: parsePresetModels(o.models),
    supportsBalance: optBool(o.supportsBalance),
    supportsModelSync: optBool(o.supportsModelSync),
    envVars: strArray(o.envVars),
  };
}

export function parseProviderPresets(raw: unknown): ProviderPreset[] {
  const arr = Array.isArray(raw) ? raw : obj(raw)?.presets;
  if (!Array.isArray(arr)) return [];
  const out: ProviderPreset[] = [];
  for (let i = 0; i < arr.length; i++) {
    const p = parseProviderPreset(arr[i]);
    if (p !== undefined) out.push(p);
  }
  return out;
}

export function parseProviderTestResult(raw: unknown): ProviderTestResult {
  const o = obj(raw) ?? {};
  // An address that lists no models still answered.
  const ok = o.outcome === 'ok' || o.outcome === 'no_models_endpoint';
  return {
    ok,
    latencyMs: optNum(o.latencyMs),
    error: ok ? undefined : optStr(o.message),
    statusCode: optNum(o.httpStatus),
  };
}

export function parseProviderSyncModelsResult(raw: unknown): ProviderSyncModelsResult {
  const o = obj(raw) ?? {};
  return {
    added: parseProviderModels(o.added, 'synced'),
    missing: strArray(o.missing),
    unchangedCount: strArray(o.unchanged).length,
  };
}

export function parseDiscoveredConfigProviders(raw: unknown): DiscoveredConfigProvider[] {
  if (!Array.isArray(raw)) return [];
  const out: DiscoveredConfigProvider[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    const id = optStr(o?.id);
    const agentId = optStr(o?.agentId);
    if (o === undefined || id === undefined || agentId === undefined) continue;
    out.push({
      id,
      agentId,
      name: optStr(o.matchedPresetName) ?? optStr(o.hostLabel) ?? id,
      source: optStr(o.sourceFile) ?? str(o.sourceFileName),
      endpoint: optStr(o.baseUrl),
      hasKey: bool(o.keyFound, false),
      keyHint: keyHint(o.keyLast4),
      alreadyImported: optStr(o.matchedProviderId) !== undefined,
    });
  }
  return out;
}

export function parseSessionProviderView(raw: unknown): SessionProviderView | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const providerId = optStr(o.providerId);
  const model = optStr(o.model);
  if (providerId === undefined || model === undefined) return undefined;
  const protocol = parseProtocol(o.protocol);
  return protocol !== undefined ? { providerId, model, protocol } : { providerId, model };
}

export function encodeSessionProviderView(provider: SessionProviderView | null): WireObject | null {
  if (provider === null) return null;
  const out: WireObject = {
    providerId: provider.providerId,
    model: provider.model,
  };
  if (provider.protocol !== undefined) {
    out.protocol = provider.protocol;
  }
  return out;
}

export function parsePendingSessionProvider(raw: unknown): PendingSessionProvider | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const provider = o.provider === null ? null : (parseSessionProviderView(o.provider) ?? null);
  return {
    provider,
    sameProtocol: bool(o.sameProtocol, false),
  };
}

export function parseSessionProviderSwitchResult(raw: unknown): SessionProviderSwitchResult {
  const o = obj(raw) ?? {};
  const applied = str(o.applied) === 'next-turn' ? 'next-turn' : 'in-place';
  const provider = o.provider === null ? null : (parseSessionProviderView(o.provider) ?? null);
  const pending = optBool(o.pending);
  return pending !== undefined ? { applied, provider, pending } : { applied, provider };
}

function parseAgentTerminalConfig(raw: unknown): AgentProviderTerminalConfig | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  return {
    enabled: bool(o.enabled, false),
    backedUp: optBool(o.backedUp),
  };
}

function parseAgentBindingConfig(raw: unknown): AgentProviderBindingConfig | undefined {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return { providerId: raw.trim() };
  }
  const o = obj(raw);
  if (o === undefined) return undefined;
  const providerId = optStr(o.providerId) ?? optStr(o.id);
  if (providerId === undefined) return undefined;
  const out: AgentProviderBindingConfig = { providerId };
  const mainModel = optStr(o.mainModel);
  if (mainModel !== undefined) out.mainModel = mainModel;
  if (o.fastModel === null) out.fastModel = null;
  else {
    const fast = optStr(o.fastModel);
    if (fast !== undefined) out.fastModel = fast;
  }
  if (o.subagentModel === null) out.subagentModel = null;
  else {
    const sub = optStr(o.subagentModel);
    if (sub !== undefined) out.subagentModel = sub;
  }
  if (o.contextWindow === null) out.contextWindow = null;
  else {
    const ctx = optNum(o.contextWindow);
    if (ctx !== undefined) out.contextWindow = ctx;
  }
  const terminal = parseAgentTerminalConfig(o.terminal);
  if (terminal !== undefined) out.terminal = terminal;
  const convert = optBool(o.convert);
  if (convert !== undefined) out.convert = convert;
  return out;
}

function parseAgentDefaultSelection(raw: unknown): AgentDefaultProviderChoice | null | undefined {
  if (raw === null) return null;
  const o = obj(raw);
  if (o === undefined) return undefined;
  const kind = str(o.kind).trim().toLowerCase();
  if (kind === 'official') {
    const model = o.model === null ? null : optStr(o.model);
    return model !== undefined ? { kind: 'official', model } : { kind: 'official' };
  }
  if (kind === 'provider') {
    const providerId = optStr(o.providerId);
    if (providerId === undefined) return undefined;
    const model = o.model === null ? null : optStr(o.model);
    return model !== undefined ? { kind: 'provider', providerId, model } : { kind: 'provider', providerId };
  }
  return undefined;
}

export function encodeAgentDefaultProviderChoice(choice: AgentDefaultProviderChoice | null): WireObject | null {
  if (choice === null) return null;
  if (choice.kind === 'provider') {
    const out: WireObject = { kind: 'provider', providerId: choice.providerId ?? '' };
    if (choice.model !== undefined) out.model = choice.model;
    return out;
  }
  const out: WireObject = { kind: 'official' };
  if (choice.model !== undefined) out.model = choice.model;
  return out;
}

export function parseAgentProvidersConfig(raw: unknown): AgentProvidersConfig {
  const o = obj(raw);
  if (o === undefined) {
    return { bindings: [] };
  }
  const bindings: AgentProviderBindingConfig[] = [];
  const seen = new Set<string>();
  if (Array.isArray(o.bindings)) {
    for (let i = 0; i < o.bindings.length; i++) {
      const parsed = parseAgentBindingConfig(o.bindings[i]);
      if (parsed !== undefined && !seen.has(parsed.providerId)) {
        seen.add(parsed.providerId);
        bindings.push(parsed);
      }
    }
  } else {
    const legacyIds = strArray(o.providerIds ?? o.providers);
    for (let i = 0; i < legacyIds.length; i++) {
      const pid = legacyIds[i];
      if (!seen.has(pid)) {
        seen.add(pid);
        bindings.push({ providerId: pid });
      }
    }
  }

  let defaultSelection = parseAgentDefaultSelection(o.defaultSelection);
  if (defaultSelection === undefined) {
    const legacyDefault = optStr(o.defaultProviderId) ?? optStr(o.providerId);
    if (legacyDefault !== undefined) {
      defaultSelection = { kind: 'provider', providerId: legacyDefault };
      if (!seen.has(legacyDefault)) {
        seen.add(legacyDefault);
        bindings.push({ providerId: legacyDefault });
      }
    }
  }

  const out: AgentProvidersConfig = { bindings };
  if (defaultSelection !== undefined) out.defaultSelection = defaultSelection;
  const officialDisabled = optBool(o.officialDisabled);
  if (officialDisabled !== undefined) out.officialDisabled = officialDisabled;
  return out;
}

export function parseAgentProvidersMap(raw: unknown): Record<string, AgentProvidersConfig> {
  const out: Record<string, AgentProvidersConfig> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const o = obj(raw[i]);
      if (o === undefined) continue;
      const agentId = str(o.agentId) || str(o.id);
      if (agentId.length === 0) continue;
      out[agentId] = parseAgentProvidersConfig(o);
    }
    return out;
  }
  const map = obj(raw);
  if (map === undefined) return out;
  const inner = obj(map.agents) ?? obj(map.configs) ?? map;
  const keys = Object.keys(inner);
  for (let i = 0; i < keys.length; i++) {
    const agentId = keys[i];
    const entry = obj(inner[agentId]);
    if (entry === undefined) continue;
    out[agentId] = parseAgentProvidersConfig(entry);
  }
  return out;
}

export function parseAgentProviderBindings(raw: unknown): AgentProviderBinding[] {
  const out: AgentProviderBinding[] = [];
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const o = obj(raw[i]);
      if (o === undefined) continue;
      const agentId = str(o.agentId) || str(o.id);
      if (agentId.length === 0) continue;
      const cfg = parseAgentProvidersConfig(o);
      const ids: string[] = [];
      for (let j = 0; j < cfg.bindings.length; j++) {
        const pid = cfg.bindings[j].providerId;
        if (!ids.includes(pid)) ids.push(pid);
      }
      const defId = cfg.defaultSelection?.kind === 'provider'
        ? optStr(cfg.defaultSelection.providerId)
        : (optStr(o.defaultProviderId) ?? optStr(o.providerId));
      if (defId !== undefined && !ids.includes(defId)) ids.push(defId);
      out.push({
        agentId,
        agentName: str(o.agentName) || str(o.name) || agentId,
        providerIds: ids,
        defaultProviderId: defId,
      });
    }
    return out;
  }
  const map = obj(raw);
  if (map === undefined) return out;
  const inner = obj(map.agents) ?? obj(map.bindings) ?? map;
  const keys = Object.keys(inner);
  for (let i = 0; i < keys.length; i++) {
    const agentId = keys[i];
    const entry = obj(inner[agentId]);
    if (entry === undefined) continue;
    const cfg = parseAgentProvidersConfig(entry);
    const ids: string[] = [];
    for (let j = 0; j < cfg.bindings.length; j++) {
      const pid = cfg.bindings[j].providerId;
      if (!ids.includes(pid)) ids.push(pid);
    }
    const defId = cfg.defaultSelection?.kind === 'provider'
      ? optStr(cfg.defaultSelection.providerId)
      : (optStr(entry.defaultProviderId) ?? optStr(entry.providerId));
    if (defId !== undefined && !ids.includes(defId)) ids.push(defId);
    out.push({
      agentId,
      agentName: str(entry.agentName) || str(entry.name) || agentId,
      providerIds: ids,
      defaultProviderId: defId,
    });
  }
  return out;
}

export interface CreateModelProviderInput {
  name: string;
  presetId?: string;
  category?: ProviderCategory;
  apiKey?: string;
  endpoints: ProviderEndpoints;
  models: ProviderModel[];
  followPresetUpdates?: boolean;
}

export interface UpdateModelProviderPatch {
  name?: string;
  endpoints?: ProviderEndpoints;
  models?: ProviderModel[];
  followPresetUpdates?: boolean;
}

function encodeEndpoints(ep: ProviderEndpoints): WireObject {
  const out: WireObject = {};
  if (ep.anthropic !== undefined) out.anthropic = ep.anthropic;
  if (ep.openaiChat !== undefined) out.chat = ep.openaiChat;
  if (ep.openaiResponses !== undefined) out.responses = ep.openaiResponses;
  if (ep.gemini !== undefined) out.gemini = ep.gemini;
  return out;
}

/** The model as the host sent it, with what this app may change on top. */
function encodeModel(model: ProviderModel): WireObject {
  const wire: WireObject = { ...(model.wire as WireObject | undefined) };
  const out: WireObject = {
    ...wire,
    id: model.id,
    enabled: model.enabled,
    contextWindow: model.contextWindow ?? null,
    price: wire.price ?? null,
    source: wire.source ?? 'custom',
  };
  if (model.name !== undefined) out.name = model.name;
  return out;
}

function encodeModels(models: ProviderModel[]): WireObject[] {
  return models.map(encodeModel);
}

/** The same models with one of them changed, marked so that a preset's update leaves it alone. */
function withModel(models: ProviderModel[], modelId: string, change: (model: ProviderModel) => void): ProviderModel[] {
  return models.map((model: ProviderModel): ProviderModel => {
    if (model.id !== modelId) return model;
    const wire: WireObject = { ...(model.wire as WireObject | undefined), userModified: true };
    const next: ProviderModel = { ...model, wire };
    change(next);
    return next;
  });
}

export function withModelEnabled(models: ProviderModel[], modelId: string, enabled: boolean): ProviderModel[] {
  return withModel(models, modelId, (model: ProviderModel): void => { model.enabled = enabled; });
}

export function withModelContext(models: ProviderModel[], modelId: string, tokens: number): ProviderModel[] {
  return withModel(models, modelId, (model: ProviderModel): void => { model.contextWindow = tokens; });
}

export function encodeCreateProviderInput(input: CreateModelProviderInput): WireObject {
  const out: WireObject = {
    name: input.name,
    endpoints: encodeEndpoints(input.endpoints),
    models: encodeModels(input.models),
  };
  if (input.presetId !== undefined) out.presetId = input.presetId;
  if (input.apiKey !== undefined && input.apiKey.length > 0) out.apiKey = input.apiKey;
  if (input.followPresetUpdates !== undefined) out.followPresetUpdates = input.followPresetUpdates;
  return out;
}

export function encodeUpdateProviderPatch(patch: UpdateModelProviderPatch): WireObject {
  const out: WireObject = {};
  if (patch.name !== undefined) out.name = patch.name;
  if (patch.endpoints !== undefined) out.endpoints = encodeEndpoints(patch.endpoints);
  if (patch.models !== undefined) out.models = encodeModels(patch.models);
  if (patch.followPresetUpdates !== undefined) out.followPresetUpdates = patch.followPresetUpdates;
  return out;
}

export async function listModelProviders(rpc: ProvidersRpcCaller): Promise<HostModelProvider[]> {
  return parseHostModelProviders(await rpc('providers.list', null));
}

export async function getModelProvider(
  rpc: ProvidersRpcCaller,
  id: string,
): Promise<HostModelProvider | undefined> {
  const params: WireObject = { providerId: id };
  const res = await rpc('providers.get', params as Object);
  return parseHostModelProvider(obj(res)?.provider ?? res);
}

export async function listProviderPresets(rpc: ProvidersRpcCaller): Promise<ProviderPreset[]> {
  return parseProviderPresets(await rpc('providers.presets', null));
}

export async function createModelProvider(
  rpc: ProvidersRpcCaller,
  input: CreateModelProviderInput,
): Promise<HostModelProvider | undefined> {
  const payload = encodeCreateProviderInput(input);
  const res = await rpc('providers.create', payload as Object);
  return parseHostModelProvider(obj(res)?.provider ?? res);
}

export async function updateModelProvider(
  rpc: ProvidersRpcCaller,
  id: string,
  patch: UpdateModelProviderPatch,
): Promise<HostModelProvider | undefined> {
  const params: WireObject = { providerId: id, patch: encodeUpdateProviderPatch(patch) };
  const res = await rpc('providers.update', params as Object);
  return parseHostModelProvider(obj(res)?.provider ?? res);
}

export async function setModelProviderKey(
  rpc: ProvidersRpcCaller,
  id: string,
  apiKey: string,
): Promise<void> {
  const params: WireObject = { providerId: id, apiKey };
  await rpc('providers.setKey', params as Object);
}

export async function clearModelProviderKey(rpc: ProvidersRpcCaller, id: string): Promise<void> {
  const params: WireObject = { providerId: id };
  await rpc('providers.clearKey', params as Object);
}

export async function removeModelProvider(rpc: ProvidersRpcCaller, id: string): Promise<void> {
  const params: WireObject = { providerId: id };
  await rpc('providers.remove', params as Object);
}

export async function testModelProvider(
  rpc: ProvidersRpcCaller,
  id: string,
  modelId?: string,
): Promise<ProviderTestResult> {
  const params: WireObject = { providerId: id };
  if (modelId !== undefined && modelId.length > 0) params.modelId = modelId;
  return parseProviderTestResult(await rpc('providers.test', params as Object));
}

export async function refreshModelProviderBalance(
  rpc: ProvidersRpcCaller,
  id: string,
): Promise<ProviderBalance | undefined> {
  const params: WireObject = { providerId: id };
  const res = await rpc('providers.refreshBalance', params as Object);
  return parseProviderBalance(obj(res)?.balance ?? res);
}

export async function syncModelProviderModels(
  rpc: ProvidersRpcCaller,
  id: string,
): Promise<ProviderSyncModelsResult> {
  const params: WireObject = { providerId: id };
  return parseProviderSyncModelsResult(await rpc('providers.syncModels', params as Object));
}

export async function applyModelProviderSync(
  rpc: ProvidersRpcCaller,
  id: string,
  add: ProviderModel[],
  remove: string[],
): Promise<HostModelProvider | undefined> {
  const params: WireObject = { providerId: id, add: encodeModels(add), remove };
  return parseHostModelProvider(await rpc('providers.applyModelSync', params as Object));
}

export async function discoverConfigProviders(rpc: ProvidersRpcCaller): Promise<DiscoveredConfigProvider[]> {
  return parseDiscoveredConfigProviders(await rpc('providers.discover', null));
}

/** Imports one, and lets the agent whose settings it was found in use it. */
export async function importDiscoveredProvider(
  rpc: ProvidersRpcCaller,
  found: DiscoveredConfigProvider,
): Promise<HostModelProvider | undefined> {
  const params: WireObject = {
    agentId: found.agentId, discoveredId: found.id, name: found.name, bindAgent: true,
  };
  return parseHostModelProvider(obj(await rpc('providers.import', params as Object))?.provider);
}

export async function listAgentProviderBindings(rpc: ProvidersRpcCaller): Promise<AgentProviderBinding[]> {
  return parseAgentProviderBindings(await rpc('agentProviders.listAll', null));
}

export async function listAllAgentProviders(
  rpc: ProvidersRpcCaller,
): Promise<Record<string, AgentProvidersConfig>> {
  return parseAgentProvidersMap(await rpc('agentProviders.listAll', null));
}

export async function getAgentProvidersConfig(
  rpc: ProvidersRpcCaller,
  agentId: string,
): Promise<AgentProvidersConfig> {
  const params: WireObject = { agentId };
  return parseAgentProvidersConfig(await rpc('agentProviders.get', params as Object));
}

export async function setAgentDefaultProvider(
  rpc: ProvidersRpcCaller,
  agentId: string,
  choice: AgentDefaultProviderChoice | null,
): Promise<AgentProvidersConfig> {
  const params: WireObject = {
    agentId,
    choice: encodeAgentDefaultProviderChoice(choice),
  };
  return parseAgentProvidersConfig(await rpc('agentProviders.setDefault', params as Object));
}

export async function setAgentOfficialDisabled(
  rpc: ProvidersRpcCaller,
  agentId: string,
  disabled: boolean,
): Promise<AgentProvidersConfig> {
  const params: WireObject = { agentId, disabled };
  return parseAgentProvidersConfig(await rpc('agentProviders.setOfficialDisabled', params as Object));
}

export async function setSessionProvider(
  rpc: ProvidersRpcCaller,
  sessionId: string,
  provider: SessionProviderView | null,
  sameProtocol?: boolean,
): Promise<SessionProviderSwitchResult> {
  const params: WireObject = {
    sessionId,
    provider: encodeSessionProviderView(provider),
  };
  if (sameProtocol !== undefined) {
    params.sameProtocol = sameProtocol;
  }
  return parseSessionProviderSwitchResult(await rpc('sessions.setProvider', params as Object));
}
