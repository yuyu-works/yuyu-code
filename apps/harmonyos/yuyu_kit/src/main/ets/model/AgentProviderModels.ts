// Pure ArkTS-strict agent-provider routing, default selection, and officialDisabled
// filtering helpers aligned with Kettu's shared agent-providers contract.

import { effortOptionForModel, isBooleanOption } from './ConfigOptions';
import type { ConfigChoice, SessionConfig } from './DomainModels';
import type {
  AgentProviderBindingConfig,
  AgentProvidersConfig,
  HostModelProvider,
  PendingSessionProvider,
  ProviderEndpoints,
  ProviderModel,
  ProviderProtocol,
  SessionProviderView,
} from './HostAdminModels';
import { PROVIDER_PROTOCOLS } from './HostAdminModels';

export const PROVIDER_CHOICE_PREFIX: string = 'kettu-provider:';

export interface BoundModelProvider {
  provider: HostModelProvider;
  binding: AgentProviderBindingConfig;
  protocol: ProviderProtocol;
  mainModel: string;
}

export type ProviderRouteKind = 'direct' | 'convert' | 'unavailable';

export type ProviderRouteUnavailableReason =
  | 'unsupported-agent'
  | 'no-endpoints'
  | 'conversion-disabled'
  | 'no-compatible-protocol';

export interface ProviderRoute {
  kind: ProviderRouteKind;
  protocol?: ProviderProtocol;
  agentProtocol?: ProviderProtocol;
  upstreamProtocol?: ProviderProtocol;
  reason?: ProviderRouteUnavailableReason;
  availableProtocols: ProviderProtocol[];
  supportedProtocols: ProviderProtocol[];
}

export interface DecodedProviderModelChoice {
  providerId: string;
  modelId: string;
}

export type ProviderSwitchKind = 'in-place' | 'same-protocol' | 'handoff';

export interface SessionProviderSwitchResult {
  applied: 'in-place' | 'next-turn';
  provider: SessionProviderView | null;
  pending?: boolean;
}

/** Strips profile suffix (`harness~profile` -> `harness`). */
export function harnessIdOf(agentId: string): string {
  const tilde = agentId.indexOf('~');
  return tilde > 0 ? agentId.slice(0, tilde) : agentId;
}

/** The protocols each built-in harness speaks on its own, the ones it prefers first. */
export function supportedProtocolsForHarness(agentOrHarnessId: string): ProviderProtocol[] {
  const harness = harnessIdOf(agentOrHarnessId);
  switch (harness) {
    case 'claude-code':
      return ['anthropic'];
    case 'codex':
    case 'muse':
      return ['responses'];
    case 'opencode':
    case 'pi':
    case 'kilo':
      return ['anthropic', 'chat', 'responses'];
    case 'deepseek':
    case 'fast-agent':
    case 'codewhale':
    case 'mistral-vibe':
    case 'zcode':
    case 'copilot':
    case 'grok':
      return ['chat', 'responses', 'anthropic'];
    case 'gemini':
      return ['gemini'];
    case 'goose':
    case 'junie':
    case 'vtcode':
    case 'qoder':
    case 'qoder-cn':
    case 'dimcode':
    case 'kimchi':
    case 'trae':
    case 'cline':
    case 'qwen':
      return ['chat', 'responses', 'anthropic', 'gemini'];
    case 'deepagents':
      return ['anthropic', 'responses'];
    case 'poolside':
    case 'dirac':
    case 'sigit':
    case 'glm':
    case 'minion':
    case 'crow-cli':
      return ['chat'];
    case 'codebuddy':
    case 'hermes':
      return ['chat', 'responses'];
    case 'omp':
    case 'minimax':
    case 'kimi':
      return ['anthropic', 'chat', 'responses', 'gemini'];
    case 'antigravity':
      return ['gemini', 'chat'];
    case 'stakpak':
      return ['anthropic', 'chat'];
    case 'droid':
      return ['anthropic', 'responses', 'chat'];
    default:
      return [];
  }
}

/** The protocols a harness takes a model on. Stakpak picks one by the model's name. */
function supportedProtocolsForModel(harness: string, modelId?: string): ProviderProtocol[] {
  if (harness !== 'stakpak' || modelId === undefined) return supportedProtocolsForHarness(harness);
  if (modelId.startsWith('anthropic/') || modelId.includes('claude')) return ['anthropic'];
  if (modelId.startsWith('openai/') || modelId.includes('gpt')) return ['chat'];
  return [];
}

/** Whether the agent can run a model of this name at all. */
export function agentTakesModel(agentId: string, modelId: string): boolean {
  return supportedProtocolsForModel(harnessIdOf(agentId), modelId).length > 0;
}

/** Returns true when the agent/harness supports bound Model API providers. */
export function supportsModelProviders(agentOrHarnessId: string): boolean {
  return supportedProtocolsForHarness(agentOrHarnessId).length > 0;
}

/** Which of a provider's protocols is converted when it lacks the one the agent speaks. */
function conversionOrder(agentProtocol: ProviderProtocol): ProviderProtocol[] {
  switch (agentProtocol) {
    case 'anthropic':
      return ['gemini', 'chat', 'responses'];
    case 'responses':
      return ['gemini', 'chat', 'anthropic'];
    case 'gemini':
      return ['chat', 'anthropic', 'responses'];
    default:
      return ['anthropic', 'responses', 'gemini'];
  }
}

/** Harnesses that never convert: a provider must offer one of their own protocols. */
const DIRECT_ONLY_HARNESSES: string[] = ['opencode', 'pi', 'deepseek'];

/** Harnesses that reach every provider through the converter. */
const BRIDGED_HARNESSES: string[] = ['glm'];

/** Whether protocol conversion is enabled for a binding (defaults to true when absent). */
export function isProviderConversionEnabled(binding?: AgentProviderBindingConfig | null): boolean {
  return binding === undefined || binding === null || binding.convert !== false;
}

function endpointUrlForProtocol(endpoints: ProviderEndpoints, proto: ProviderProtocol): string | undefined {
  switch (proto) {
    case 'anthropic':
      return endpoints.anthropic;
    case 'chat':
      return endpoints.openaiChat;
    case 'responses':
      return endpoints.openaiResponses;
    case 'gemini':
      return endpoints.gemini;
    default:
      return undefined;
  }
}

/** Protocols configured with non-empty endpoint URLs on a provider. */
export function configuredProviderProtocols(provider: HostModelProvider): ProviderProtocol[] {
  const out: ProviderProtocol[] = [];
  for (let i = 0; i < PROVIDER_PROTOCOLS.length; i++) {
    const proto = PROVIDER_PROTOCOLS[i];
    const url = endpointUrlForProtocol(provider.endpoints, proto);
    if (url !== undefined && url.trim().length > 0) {
      out.push(proto);
    }
  }
  return out;
}

/** Protocols usable for a provider (and optional model), respecting latest probe results. */
export function providerAvailableProtocols(
  provider: HostModelProvider,
  model?: ProviderModel | null,
): ProviderProtocol[] {
  const configured = configuredProviderProtocols(provider);
  let scoped: ProviderProtocol[] = configured;
  if (model !== undefined && model !== null && model.protocols !== undefined && model.protocols.length > 0) {
    const declared = model.protocols;
    const filtered: ProviderProtocol[] = [];
    for (let i = 0; i < configured.length; i++) {
      if (declared.includes(configured[i])) {
        filtered.push(configured[i]);
      }
    }
    if (filtered.length > 0) {
      scoped = filtered;
    }
  }
  const probed = provider.status?.protocols;
  if (probed === undefined) return scoped;

  let hasAnyProbedOk = false;
  for (let i = 0; i < configured.length; i++) {
    const entry = probed[configured[i]];
    if (entry !== undefined && entry.status === 'ok') {
      hasAnyProbedOk = true;
      break;
    }
  }
  if (!hasAnyProbedOk) return scoped;

  const verified: ProviderProtocol[] = [];
  for (let i = 0; i < scoped.length; i++) {
    const entry = probed[scoped[i]];
    const st = entry !== undefined ? entry.status : undefined;
    if (st !== 'error' && st !== 'unsupported') {
      verified.push(scoped[i]);
    }
  }
  return verified;
}

/**
 * Resolves how an agent reaches a custom model provider:
 * - `direct` when the agent and provider share a native protocol;
 * - `convert` when protocols differ, the harness has a conversion path, and conversion is enabled;
 * - `unavailable` with a structured reason otherwise.
 */
export function resolveProviderRoute(
  agentId: string,
  provider: HostModelProvider,
  binding?: AgentProviderBindingConfig | null,
  model?: ProviderModel | null,
): ProviderRoute {
  const harness = harnessIdOf(agentId);
  const supported = supportedProtocolsForModel(harness, model?.id);
  const available = providerAvailableProtocols(provider, model);

  if (supported.length === 0) {
    return {
      kind: 'unavailable',
      reason: supportsModelProviders(harness) ? 'no-compatible-protocol' : 'unsupported-agent',
      availableProtocols: available,
      supportedProtocols: supported,
    };
  }

  for (let i = 0; i < supported.length; i++) {
    const proto = supported[i];
    if (available.includes(proto)) {
      if (BRIDGED_HARNESSES.includes(harness)) {
        return {
          kind: 'convert',
          agentProtocol: proto,
          upstreamProtocol: proto,
          availableProtocols: available,
          supportedProtocols: supported,
        };
      }
      return {
        kind: 'direct',
        protocol: proto,
        availableProtocols: available,
        supportedProtocols: supported,
      };
    }
  }

  if (available.length === 0) {
    return {
      kind: 'unavailable',
      reason: 'no-endpoints',
      availableProtocols: available,
      supportedProtocols: supported,
    };
  }

  if (!DIRECT_ONLY_HARNESSES.includes(harness)) {
    const own = supported[0];
    const upstreams = conversionOrder(own);
    for (let i = 0; i < upstreams.length; i++) {
      const upstream = upstreams[i];
      if (!available.includes(upstream)) continue;
      if (!isProviderConversionEnabled(binding)) {
        return {
          kind: 'unavailable',
          reason: 'conversion-disabled',
          agentProtocol: own,
          upstreamProtocol: upstream,
          availableProtocols: available,
          supportedProtocols: supported,
        };
      }
      return {
        kind: 'convert',
        agentProtocol: own,
        upstreamProtocol: upstream,
        availableProtocols: available,
        supportedProtocols: supported,
      };
    }
  }

  return {
    kind: 'unavailable',
    reason: 'no-compatible-protocol',
    availableProtocols: available,
    supportedProtocols: supported,
  };
}

/** Whether the provider is on for the agent and can be reached. */
export function isProviderOnFor(
  agentId: string,
  provider: HostModelProvider,
  config: AgentProvidersConfig | undefined,
): boolean {
  const bindings = config?.bindings ?? [];
  for (let i = 0; i < bindings.length; i++) {
    if (bindings[i].providerId !== provider.id) continue;
    return resolveProviderRoute(agentId, provider, bindings[i]).kind !== 'unavailable';
  }
  return false;
}

/** Upstream protocol selected by a route, or null when unavailable. */
export function routeUpstreamProtocol(route: ProviderRoute): ProviderProtocol | null {
  if (route.kind === 'direct' && route.protocol !== undefined) return route.protocol;
  if (route.kind === 'convert' && route.upstreamProtocol !== undefined) return route.upstreamProtocol;
  return null;
}

/** Encodes a custom provider + model selection into a unified model-menu choice value. */
export function encodeProviderModelChoice(providerId: string, modelId: string): string {
  return `${PROVIDER_CHOICE_PREFIX}${encodeURIComponent(providerId)}/${modelId}`;
}

/** Decodes a unified model-menu provider choice value, or null when it is not a provider choice. */
export function decodeProviderModelChoice(value: string): DecodedProviderModelChoice | null {
  if (!value.startsWith(PROVIDER_CHOICE_PREFIX)) return null;
  const rest = value.slice(PROVIDER_CHOICE_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  try {
    const providerId = decodeURIComponent(rest.slice(0, slash));
    const modelId = rest.slice(slash + 1);
    if (providerId.length === 0 || modelId.length === 0) return null;
    return { providerId, modelId };
  } catch {
    return null;
  }
}

/** Compares two SessionProviderView values for logical equality (both null/undefined also equal). */
export function sameSessionProvider(
  a?: SessionProviderView | null,
  b?: SessionProviderView | null,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  return left.providerId === right.providerId && left.model === right.model;
}

/** The provider with only the models the agent can run, which is all of them for most agents. */
function withModelsFor(agentId: string, provider: HostModelProvider): HostModelProvider {
  const models = provider.models.filter((m: ProviderModel): boolean => agentTakesModel(agentId, m.id));
  if (models.length === provider.models.length) return provider;
  const own: HostModelProvider = {
    id: provider.id,
    name: provider.name,
    presetId: provider.presetId,
    category: provider.category,
    enabled: provider.enabled,
    hasKey: provider.hasKey,
    keyHint: provider.keyHint,
    keyUnconfirmed: provider.keyUnconfirmed,
    keyHeld: provider.keyHeld,
    endpoints: provider.endpoints,
    models,
    followPresetUpdates: provider.followPresetUpdates,
    status: provider.status,
    balance: provider.balance,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  };
  return own;
}

/** Resolves the bound, routable Model API providers for an agent, preserving binding order. */
export function boundProvidersFor(
  agentId: string,
  config: AgentProvidersConfig | undefined,
  providers: HostModelProvider[],
): BoundModelProvider[] {
  if (!supportsModelProviders(agentId) || config === undefined || config.bindings.length === 0) {
    return [];
  }
  const byId = new Map<string, HostModelProvider>();
  for (let i = 0; i < providers.length; i++) {
    byId.set(providers[i].id, providers[i]);
  }
  const out: BoundModelProvider[] = [];
  for (let i = 0; i < config.bindings.length; i++) {
    const binding = config.bindings[i];
    const provider = byId.get(binding.providerId);
    if (provider === undefined) continue;
    const route = resolveProviderRoute(agentId, provider, binding);
    const proto = routeUpstreamProtocol(route);
    if (proto === null) continue;
    out.push({
      provider: withModelsFor(agentId, provider),
      binding,
      protocol: proto,
      mainModel: (binding.mainModel ?? '').trim(),
    });
  }
  return out;
}

/** Returns true when `agentId` has at least one bound provider with a usable route. */
export function hasUsableBoundProvider(
  agentId: string,
  config: AgentProvidersConfig | undefined,
  providers: HostModelProvider[],
): boolean {
  return boundProvidersFor(agentId, config, providers).length > 0;
}

/** Returns true when official/native login and models are disabled for `agentId`. */
export function isOfficialDisabledFor(
  agentId: string,
  config: AgentProvidersConfig | undefined,
): boolean {
  return supportsModelProviders(agentId) && config !== undefined && config.officialDisabled === true;
}

/** Picks the effective model ID for a bound provider with an optional preferred override. */
export function pickModelForBoundProvider(
  bound: BoundModelProvider,
  preferredModel?: string | null,
): string {
  const preferred = preferredModel !== undefined && preferredModel !== null ? preferredModel.trim() : '';
  if (preferred.length > 0) return preferred;
  if (bound.mainModel.length > 0) return bound.mainModel;

  const models = bound.provider.models;
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (m.enabled && m.missingUpstream !== true && m.id.trim().length > 0) return m.id.trim();
  }
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (m.missingUpstream !== true && m.id.trim().length > 0) return m.id.trim();
  }
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (m.id.trim().length > 0) return m.id.trim();
  }
  return '';
}

/**
 * Resolves an agent's default provider selection for new sessions:
 * 1) If `defaultSelection` targets a usable bound provider, returns it.
 * 2) If `officialDisabled === true` and `defaultSelection` is absent, `'official'`, or points to
 *    an unavailable provider, falls back to the first usable bound provider with a model (never official).
 * 3) Otherwise returns `null` (official default).
 */
export function defaultProviderViewFor(
  agentId: string,
  config: AgentProvidersConfig | undefined,
  providers: HostModelProvider[],
): SessionProviderView | null {
  if (!supportsModelProviders(agentId) || config === undefined) return null;
  const bound = boundProvidersFor(agentId, config, providers);
  if (bound.length === 0) return null;

  const def = config.defaultSelection;
  if (def !== undefined && def !== null && def.kind === 'provider' &&
    def.providerId !== undefined && def.providerId.length > 0) {
    for (let i = 0; i < bound.length; i++) {
      if (bound[i].provider.id === def.providerId) {
        const model = pickModelForBoundProvider(bound[i], def.model);
        if (model.length > 0) {
          return {
            providerId: bound[i].provider.id,
            model,
            protocol: bound[i].protocol,
          };
        }
        break;
      }
    }
  }

  if (config.officialDisabled === true) {
    for (let i = 0; i < bound.length; i++) {
      const model = pickModelForBoundProvider(bound[i]);
      if (model.length > 0) {
        return {
          providerId: bound[i].provider.id,
          model,
          protocol: bound[i].protocol,
        };
      }
    }
  }

  return null;
}

/** Classifies how a mid-session provider switch takes effect on the host. */
export function classifyProviderSwitch(
  agentId: string,
  hasTurns: boolean,
  current: SessionProviderView | null,
  next: SessionProviderView | null,
): ProviderSwitchKind {
  if (!hasTurns) return 'in-place';
  if (current === null && next === null) return 'in-place';
  if (current !== null && next !== null && current.providerId === next.providerId) {
    return 'in-place';
  }
  if (current !== null && next === null) {
    const harness = harnessIdOf(agentId);
    if (harness === 'claude-code' || harness === 'codex') {
      return 'handoff';
    }
    return 'same-protocol';
  }
  return 'same-protocol';
}

/** Computes the effective provider displayed in UI by precedence: optimistic -> pending -> session. */
export function resolveEffectiveSessionProvider(
  optimisticSet: boolean,
  optimistic: SessionProviderView | null,
  pendingProvider: PendingSessionProvider | null | undefined,
  sessionProvider: SessionProviderView | null | undefined,
): SessionProviderView | null {
  if (optimisticSet) return optimistic;
  if (pendingProvider !== undefined && pendingProvider !== null) return pendingProvider.provider;
  return sessionProvider ?? null;
}

/**
 * Returns true when the model picker should render grouped provider/official sections
 * (or the empty-sources state when `officialDisabled` is true with no bound providers).
 */
export function shouldUseGroupedModelMenu(
  agentId: string,
  boundCount: number,
  activeProvider: SessionProviderView | null | undefined,
  officialDisabled: boolean,
): boolean {
  if (!supportsModelProviders(agentId)) return false;
  return boundCount > 0 || (activeProvider !== undefined && activeProvider !== null) || officialDisabled;
}

/**
 * Filters official native model choices for the model picker:
 * - Always strips host-internal `kettu_*` choices so they never duplicate Model API sections.
 * - When `officialDisabled === true`, hides all official models EXCEPT the single currently active
 *   model of an existing official session that already has turns (`activeProvider == null && hasTurns`).
 */
export function filterOfficialModelChoices(
  choices: ConfigChoice[],
  officialDisabled: boolean,
  activeProvider: SessionProviderView | null | undefined,
  hasTurns: boolean,
  currentOfficialValue?: string,
): ConfigChoice[] {
  const nonManaged: ConfigChoice[] = [];
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i];
    if (!c.value.startsWith('kettu_')) {
      nonManaged.push(c);
    }
  }
  if (!officialDisabled) {
    return nonManaged;
  }
  const isLegacyOfficialWithTurns =
    (activeProvider === undefined || activeProvider === null) &&
    hasTurns &&
    currentOfficialValue !== undefined &&
    currentOfficialValue.length > 0;
  if (!isLegacyOfficialWithTurns) {
    return [];
  }
  const kept: ConfigChoice[] = [];
  for (let i = 0; i < nonManaged.length; i++) {
    if (nonManaged[i].value === currentOfficialValue) {
      kept.push(nonManaged[i]);
      break;
    }
  }
  return kept;
}

/**
 * Returns whether official sign-in should be flagged as blocking/required in New Session.
 * When `officialDisabled` is true or a usable Model API provider is bound, official sign-in
 * never blocks starting a session.
 */
export function shouldBlockNewSessionSignIn(
  needsOfficialSignIn: boolean,
  officialDisabled: boolean,
  hasUsableProvider: boolean,
): boolean {
  if (!needsOfficialSignIn) return false;
  if (officialDisabled || hasUsableProvider) return false;
  return true;
}

/** Formats a custom provider model's display label, falling back to its raw model ID. */
export function providerModelDisplayName(modelId: string, modelName?: string): string {
  const trimmed = modelName !== undefined ? modelName.trim() : '';
  return trimmed.length > 0 ? trimmed : modelId;
}

/** Resolves display name for an active SessionProviderView against cached host providers. */
export function resolveSessionProviderModelLabel(
  view: SessionProviderView,
  providers: HostModelProvider[],
): string {
  for (let i = 0; i < providers.length; i++) {
    if (providers[i].id === view.providerId) {
      const models = providers[i].models;
      for (let j = 0; j < models.length; j++) {
        if (models[j].id === view.model) {
          return providerModelDisplayName(view.model, models[j].name);
        }
      }
      break;
    }
  }
  return view.model;
}


export interface ModelChoiceOptionEntry {
  agentId: string;
  config: SessionConfig[];
  levels?: Record<string, SessionConfig>;
  noLevels?: string[];
}

export interface ModelAndEffortLabels {
  model: string | null;
  effort: string | null;
}

const CODEX_EFFORT_LEVELS: string[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const CODEX_DEFAULT_EFFORT_LEVELS: string[] = ['low', 'medium', 'high', 'xhigh'];
const CLAUDE_EFFORT_LEVELS: string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_DEFAULT_EFFORT_LEVELS: string[] = ['low', 'medium', 'high', 'max'];
const CLAUDE_VERSION_RE: RegExp =
  /(?:^|[^a-z0-9])(fable|opus|sonnet|haiku)[\s_-]+(\d{1,2})(?:[.-](\d{1,2})(?![0-9]))?(?![0-9])/;

function namesAllClaudeLevels(modelId?: string): boolean {
  if (modelId === undefined || modelId.length === 0) return false;
  const match = CLAUDE_VERSION_RE.exec(modelId.toLowerCase());
  if (match === null) return false;
  const family = match[1];
  if (family === 'fable') return true;
  const major = Number.parseInt(match[2], 10);
  const minor = match[3] !== undefined ? Number.parseInt(match[3], 10) : 0;
  if (family === 'haiku') return major >= 6 || (major === 5 && minor >= 5);
  return major >= 5 || (major === 4 && minor >= 7);
}
const PI_EFFORT_LEVELS: string[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const PI_DEFAULT_EFFORT_LEVELS: string[] = ['off', 'minimal', 'low', 'medium', 'high'];
const OPENCODE_EFFORT_LEVELS: string[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const OPENCODE_DEFAULT_EFFORT_LEVELS: string[] = ['low', 'medium', 'high', 'max'];
const DEEPSEEK_EFFORT_LEVELS: string[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const DEEPSEEK_DEFAULT_EFFORT_LEVELS: string[] = ['low', 'medium', 'high', 'max'];
const EFFORT_ORDER: string[] = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const NON_TUNABLE_EFFORT_VALUES: string[] = ['', 'none', 'off', 'default'];

/** True when the user explicitly cleared all models on this provider (matching desktop `providerModelsCleared`). */
export function providerModelsCleared(provider: HostModelProvider): boolean {
  if (provider.modelsPicked !== true || provider.models.length === 0) return false;
  for (let i = 0; i < provider.models.length; i++) {
    if (provider.models[i].enabled) return false;
  }
  return true;
}

/**
 * Models a provider offers in menus and pickers (matching desktop `offeredProviderModels`):
 * enabled non-missing models, or all non-missing models when the user has not explicitly picked yet.
 */
export function offeredProviderModels(provider: HostModelProvider): ProviderModel[] {
  const available: ProviderModel[] = [];
  const enabled: ProviderModel[] = [];
  for (let i = 0; i < provider.models.length; i++) {
    const m = provider.models[i];
    if (m.missingUpstream === true) continue;
    available.push(m);
    if (m.enabled) enabled.push(m);
  }
  if (enabled.length > 0 || provider.modelsPicked === true) {
    return enabled;
  }
  return available;
}

/** Resolves the `thought_level` option id for a harness when custom provider effort is supported. */
export function providerEffortOptionId(agentOrHarnessId: string): string | null {
  switch (harnessIdOf(agentOrHarnessId)) {
    case 'codex':
      return 'reasoning_effort';
    case 'claude-code':
      return 'effort';
    case 'pi':
      return 'thought_level';
    case 'opencode':
      return 'effort';
    case 'deepseek':
      return 'effort';
    default:
      return null;
  }
}

function normalizeEffortLevels(
  raw: string[],
  allowed: string[],
  remapNoneToOff: boolean,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = remapNoneToOff && raw[i] === 'none' ? 'off' : raw[i];
    if (allowed.includes(item) && !out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

/** Resolves tunable effort levels for a custom provider model on a harness. */
export function providerModelEffortLevels(
  agentOrHarnessId: string,
  model?: ProviderModel | null,
): string[] {
  if (model !== undefined && model !== null && model.reasoning === false) return [];
  const raw = model !== undefined && model !== null ? model.reasoningLevels : undefined;
  const hasRaw = raw !== undefined && raw.length > 0;
  const harness = harnessIdOf(agentOrHarnessId);
  switch (harness) {
    case 'codex': {
      if (hasRaw && raw !== undefined) {
        const levels = normalizeEffortLevels(raw, CODEX_EFFORT_LEVELS, false);
        if (levels.length > 0) return levels;
      }
      return CODEX_DEFAULT_EFFORT_LEVELS.slice();
    }
    case 'claude-code': {
      if (hasRaw && raw !== undefined) {
        const levels = normalizeEffortLevels(raw, CLAUDE_EFFORT_LEVELS, false);
        if (levels.length > 0) return levels;
      }
      return namesAllClaudeLevels(model?.id)
        ? CLAUDE_EFFORT_LEVELS.slice()
        : CLAUDE_DEFAULT_EFFORT_LEVELS.slice();
    }
    case 'pi': {
      if (hasRaw && raw !== undefined) {
        const levels = normalizeEffortLevels(raw, PI_EFFORT_LEVELS, true);
        if (levels.length > 0) return levels;
      }
      return PI_DEFAULT_EFFORT_LEVELS.slice();
    }
    case 'opencode': {
      if (hasRaw && raw !== undefined) {
        const levels = normalizeEffortLevels(raw, OPENCODE_EFFORT_LEVELS, false);
        if (levels.length > 0) return levels;
      }
      if (model !== undefined && model !== null && model.reasoning === true) {
        return OPENCODE_DEFAULT_EFFORT_LEVELS.slice();
      }
      return [];
    }
    case 'deepseek': {
      if (hasRaw && raw !== undefined) {
        const levels = normalizeEffortLevels(raw, DEEPSEEK_EFFORT_LEVELS, true);
        let hasTunable = false;
        for (let i = 0; i < levels.length; i++) {
          if (levels[i] !== 'off') {
            hasTunable = true;
            break;
          }
        }
        if (hasTunable) return levels;
        if (levels.length > 0) return [];
      }
      if (model !== undefined && model !== null && model.reasoning === true) {
        return DEEPSEEK_DEFAULT_EFFORT_LEVELS.slice();
      }
      return [];
    }
    default:
      return [];
  }
}

/** Carries an existing effort selection onto a new list of supported levels. */
export function carriedEffort(levels: string[], current?: string | null): string | null {
  if (current === undefined || current === null || current.length === 0 || levels.length === 0) {
    return null;
  }
  if (levels.includes(current)) return current;
  const currentRank = EFFORT_ORDER.indexOf(current);
  if (currentRank < 0) return null;
  let bestLowerRank = -1;
  let bestLower: string | null = null;
  let bestHigherRank = 999;
  let bestHigher: string | null = null;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    const rank = EFFORT_ORDER.indexOf(level);
    if (rank < 0) continue;
    if (rank <= currentRank) {
      if (rank > bestLowerRank) {
        bestLowerRank = rank;
        bestLower = level;
      }
    } else if (rank < bestHigherRank) {
      bestHigherRank = rank;
      bestHigher = level;
    }
  }
  return bestLower ?? bestHigher;
}

/** Whether a cached or reported `thought_level` option exposes at least one tunable effort choice. */
export function hasUsableEffortChoices(option?: SessionConfig | null): boolean {
  if (option === undefined || option === null || isBooleanOption(option) || option.choices.length === 0) {
    return false;
  }
  for (let i = 0; i < option.choices.length; i++) {
    const v = option.choices[i].value.trim().toLowerCase();
    if (!NON_TUNABLE_EFFORT_VALUES.includes(v)) return true;
  }
  return false;
}

/**
 * Resolves the effective `thought_level` select option for a custom provider model, aligned with
 * desktop `resolveProviderEffortOption` (`src/shared/agent-providers.ts`).
 */
export function resolveProviderEffortOption(
  agentId: string,
  providerView: SessionProviderView | null,
  providerRecord?: HostModelProvider | null,
  knownLevels?: Record<string, SessionConfig>,
  fallbackOption?: SessionConfig,
  pickedValue?: string | null,
): SessionConfig | undefined {
  if (providerView === null) return fallbackOption;
  let modelMeta: ProviderModel | undefined = undefined;
  if (providerRecord !== undefined && providerRecord !== null) {
    for (let i = 0; i < providerRecord.models.length; i++) {
      if (providerRecord.models[i].id === providerView.model) {
        modelMeta = providerRecord.models[i];
        break;
      }
    }
  }
  if (modelMeta !== undefined && modelMeta.reasoning === false) return undefined;

  const fallbackValue =
    hasUsableEffortChoices(fallbackOption) && fallbackOption !== undefined && typeof fallbackOption.value === 'string'
      ? fallbackOption.value
      : undefined;
  const currentVal = pickedValue !== undefined && pickedValue !== null ? pickedValue : fallbackValue;
  const harness = harnessIdOf(agentId);

  const hasExplicitLevels =
    modelMeta !== undefined && modelMeta.reasoningLevels !== undefined && modelMeta.reasoningLevels.length > 0;
  if (harness !== 'claude-code' && harness !== 'deepseek' && !hasExplicitLevels && knownLevels !== undefined) {
    const knownKey =
      harness === 'opencode'
        ? encodeProviderModelChoice(providerView.providerId, providerView.model)
        : providerView.model;
    const known = knownLevels[knownKey];
    if (known !== undefined && hasUsableEffortChoices(known)) {
      const values: string[] = [];
      for (let i = 0; i < known.choices.length; i++) {
        values.push(known.choices[i].value);
      }
      const carried = carriedEffort(values, currentVal);
      const nextVal = carried ?? (typeof known.value === 'string' ? known.value : values[0]);
      return {
        id: known.id,
        category: known.category,
        name: known.name,
        description: known.description,
        type: known.type,
        value: nextVal,
        choices: known.choices,
        idleOnly: known.idleOnly,
        defaultValue: known.defaultValue,
      };
    }
  }

  const optionId = providerEffortOptionId(harness);
  if (optionId === null) return fallbackOption;
  const fallbackModel: ProviderModel = { id: providerView.model, enabled: true };
  const levels = providerModelEffortLevels(harness, modelMeta ?? fallbackModel);
  if (levels.length === 0) return undefined;
  const offered: string[] =
    harness === 'opencode' && !levels.includes('default') ? ['default'].concat(levels) : levels;
  const carried = carriedEffort(offered, currentVal);
  const chosen =
    carried ??
    (offered.includes('default')
      ? 'default'
      : offered.includes('medium')
        ? 'medium'
        : (offered.find((l: string): boolean => !NON_TUNABLE_EFFORT_VALUES.includes(l)) ?? offered[0]));
  const optionName = harness === 'codex' ? 'Reasoning effort' : harness === 'pi' ? 'Thinking' : 'Effort';
  const choices: ConfigChoice[] = [];
  for (let i = 0; i < offered.length; i++) {
    const lvl = offered[i];
    const title = harness === 'pi'
      ? `Thinking: ${lvl}`
      : `${lvl.charAt(0).toUpperCase()}${lvl.slice(1)}`;
    choices.push({ value: lvl, name: title });
  }
  return {
    id: optionId,
    category: 'thought_level',
    name: optionName,
    type: 'select',
    value: chosen,
    choices,
  };
}

/**
 * Resolves the selectable reasoning-effort option for either an encoded `kettu-provider:` model
 * or an official model choice (falling back to `effortOptionForModel`).
 */
export function selectableEffortOption(
  agentId: string,
  model: string | null | undefined,
  agentOptions: ModelChoiceOptionEntry[],
  providers: HostModelProvider[],
): SessionConfig | undefined {
  const trimmedModel = model !== undefined && model !== null ? model.trim() : '';
  const entry = findOptionEntry(agentOptions, agentId);
  if (trimmedModel.length > 0) {
    const decoded = decodeProviderModelChoice(trimmedModel);
    if (decoded !== null) {
      let provider: HostModelProvider | undefined = undefined;
      for (let i = 0; i < providers.length; i++) {
        if (providers[i].id === decoded.providerId) {
          provider = providers[i];
          break;
        }
      }
      const resolved = resolveProviderEffortOption(
        agentId,
        { providerId: decoded.providerId, model: decoded.modelId },
        provider,
        entry?.levels,
        undefined,
        undefined,
      );
      return resolved !== undefined && resolved.choices.length > 0 ? resolved : undefined;
    }
  }
  if (entry === undefined) return undefined;
  return effortOptionForModel(
    entry.config,
    entry.levels,
    entry.noLevels,
    trimmedModel.length > 0 ? trimmedModel : undefined,
  );
}

function isChoiceTokenDelimiter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code <= 0x20 || code > 0x7f) return true;
  return (
    ch === '"' ||
    ch === "'" ||
    ch === '`' ||
    ch === '(' ||
    ch === ')' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '<' ||
    ch === '>' ||
    ch === ',' ||
    ch === ';'
  );
}

function isTrailingSentencePunctuation(ch: string): boolean {
  return ch === '.' || ch === ':' || ch === '!' || ch === '?';
}

function isModelIdWordChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    ch === '-' ||
    ch === '_' ||
    ch === '.'
  );
}

function matchRegisteredProviderModelEnd(
  text: string,
  afterPrefix: number,
  providers: HostModelProvider[],
): number {
  if (providers.length === 0) return -1;
  const slash = text.indexOf('/', afterPrefix);
  if (slash <= afterPrefix || slash + 1 >= text.length) return -1;
  const rawProvider = text.slice(afterPrefix, slash);
  if (rawProvider.includes(PROVIDER_CHOICE_PREFIX)) return -1;
  let providerId = '';
  try {
    providerId = decodeURIComponent(rawProvider);
  } catch {
    return -1;
  }
  let provider: HostModelProvider | undefined = undefined;
  for (let i = 0; i < providers.length; i++) {
    if (providers[i].id === providerId) {
      provider = providers[i];
      break;
    }
  }
  if (provider === undefined || provider.models.length === 0) return -1;
  const restStart = slash + 1;
  const ordered = provider.models.slice().sort((a: ProviderModel, b: ProviderModel): number => b.id.length - a.id.length);
  for (let i = 0; i < ordered.length; i++) {
    const modelId = ordered[i].id;
    if (modelId.length === 0) continue;
    if (!text.startsWith(modelId, restStart)) continue;
    const matchEnd = restStart + modelId.length;
    if (
      matchEnd < text.length &&
      isModelIdWordChar(modelId.charAt(modelId.length - 1)) &&
      isModelIdWordChar(text.charAt(matchEnd))
    ) {
      continue;
    }
    return matchEnd;
  }
  return -1;
}

function findOptionEntry(
  agentOptions: ModelChoiceOptionEntry[],
  agentId: string,
): ModelChoiceOptionEntry | undefined {
  for (let i = 0; i < agentOptions.length; i++) {
    if (agentOptions[i].agentId === agentId) return agentOptions[i];
  }
  return undefined;
}

function findModelChoiceName(
  entry: ModelChoiceOptionEntry | undefined,
  rawValue: string,
): string | null {
  if (entry === undefined) return null;
  for (let i = 0; i < entry.config.length; i++) {
    const opt = entry.config[i];
    if (opt.category !== 'model' || isBooleanOption(opt)) continue;
    for (let j = 0; j < opt.choices.length; j++) {
      if (opt.choices[j].value === rawValue) {
        const trimmedName = opt.choices[j].name.trim();
        if (trimmedName.length > 0 && !trimmedName.startsWith(PROVIDER_CHOICE_PREFIX)) {
          return trimmedName;
        }
      }
    }
  }
  return null;
}

/**
 * Formats a stored model value (official id, encoded `kettu-provider:<id>/<model>`, or unknown id)
 * for display. Checks the agent's model catalog first, then decodes provider choices and falls back
 * to the raw model id when the provider is no longer present.
 */
export function formatModelChoiceLabel(
  agentId: string,
  rawValue: string | null | undefined,
  agentOptions: ModelChoiceOptionEntry[],
  providers: HostModelProvider[],
  includeProvider: boolean = true,
): string | null {
  const trimmed = rawValue !== undefined && rawValue !== null ? rawValue.trim() : '';
  if (trimmed.length === 0) return null;

  const listed = findModelChoiceName(findOptionEntry(agentOptions, agentId), trimmed);
  if (listed !== null) return listed;

  const decoded = decodeProviderModelChoice(trimmed);
  if (decoded !== null) {
    let provider: HostModelProvider | undefined = undefined;
    for (let i = 0; i < providers.length; i++) {
      if (providers[i].id === decoded.providerId) {
        provider = providers[i];
        break;
      }
    }
    let modelName: string | undefined = undefined;
    if (provider !== undefined) {
      for (let j = 0; j < provider.models.length; j++) {
        if (provider.models[j].id === decoded.modelId) {
          modelName = provider.models[j].name;
          break;
        }
      }
    }
    const display = providerModelDisplayName(decoded.modelId, modelName);
    const provName = provider !== undefined ? provider.name.trim() : '';
    if (includeProvider && provName.length > 0) {
      return `${provName} · ${display}`;
    }
    return display;
  }

  return trimmed;
}

/**
 * Formats a stored reasoning-effort value for display using the agent's cached level choices or
 * provider effort naming rules.
 */
export function formatEffortChoiceLabel(
  agentId: string,
  modelRawValue: string | null | undefined,
  effortRawValue: string | null | undefined,
  agentOptions: ModelChoiceOptionEntry[],
  providers: HostModelProvider[],
): string | null {
  const trimmedEffort = effortRawValue !== undefined && effortRawValue !== null ? effortRawValue.trim() : '';
  if (trimmedEffort.length === 0) return null;

  const rawModel = modelRawValue !== undefined && modelRawValue !== null ? modelRawValue.trim() : '';
  const modelKey = rawModel.length > 0 ? rawModel : undefined;

  const entry = findOptionEntry(agentOptions, agentId);
  if (entry !== undefined) {
    const effortOpt = effortOptionForModel(entry.config, entry.levels, entry.noLevels, modelKey);
    if (effortOpt !== undefined) {
      for (let i = 0; i < effortOpt.choices.length; i++) {
        if (effortOpt.choices[i].value === trimmedEffort) {
          const name = effortOpt.choices[i].name.trim();
          if (name.length > 0) return name;
        }
      }
    }
  }

  if (modelKey !== undefined) {
    const decoded = decodeProviderModelChoice(modelKey);
    if (decoded !== null) {
      let provider: HostModelProvider | undefined = undefined;
      for (let i = 0; i < providers.length; i++) {
        if (providers[i].id === decoded.providerId) {
          provider = providers[i];
          break;
        }
      }
      const resolved = resolveProviderEffortOption(
        agentId,
        { providerId: decoded.providerId, model: decoded.modelId },
        provider,
        entry?.levels,
        undefined,
        trimmedEffort,
      );
      if (resolved !== undefined) {
        for (let i = 0; i < resolved.choices.length; i++) {
          if (resolved.choices[i].value === trimmedEffort) {
            const name = resolved.choices[i].name.trim();
            if (name.length > 0) return name;
          }
        }
      }
    }
  }

  return trimmedEffort;
}

/** Formats both model and reasoning-effort labels together. */
export function formatModelAndEffortLabels(
  agentId: string,
  modelRawValue: string | null | undefined,
  effortRawValue: string | null | undefined,
  agentOptions: ModelChoiceOptionEntry[],
  providers: HostModelProvider[],
  includeProvider: boolean = true,
): ModelAndEffortLabels {
  return {
    model: formatModelChoiceLabel(agentId, modelRawValue, agentOptions, providers, includeProvider),
    effort: formatEffortChoiceLabel(agentId, modelRawValue, effortRawValue, agentOptions, providers),
  };
}

/**
 * Replaces embedded `kettu-provider:<id>/<model>` tokens in user-facing diagnostic text with
 * readable model names while preserving surrounding punctuation.
 */
export function formatProviderChoicesInText(
  text: string,
  providers: HostModelProvider[],
  includeProvider: boolean = true,
): string {
  if (!text.includes(PROVIDER_CHOICE_PREFIX)) return text;
  let out = '';
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf(PROVIDER_CHOICE_PREFIX, cursor);
    if (start < 0) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, start);
    const afterPrefix = start + PROVIDER_CHOICE_PREFIX.length;
    const registeredEnd = matchRegisteredProviderModelEnd(text, afterPrefix, providers);
    if (registeredEnd > afterPrefix) {
      const core = text.slice(start, registeredEnd);
      const label = formatModelChoiceLabel('', core, [], providers, includeProvider);
      out += label ?? core;
      cursor = registeredEnd;
      continue;
    }
    let end = afterPrefix;
    while (
      end < text.length &&
      !text.startsWith(PROVIDER_CHOICE_PREFIX, end) &&
      !isChoiceTokenDelimiter(text.charAt(end))
    ) {
      end++;
    }
    let coreEnd = end;
    while (
      coreEnd > start + PROVIDER_CHOICE_PREFIX.length &&
      isTrailingSentencePunctuation(text.charAt(coreEnd - 1))
    ) {
      coreEnd--;
    }
    const core = text.slice(start, coreEnd);
    const trailing = text.slice(coreEnd, end);
    if (decodeProviderModelChoice(core) !== null) {
      const label = formatModelChoiceLabel('', core, [], providers, includeProvider);
      out += `${label ?? core}${trailing}`;
    } else {
      out += text.slice(start, end);
    }
    cursor = end;
  }
  return out;
}

/**
 * Builds selectable model choices for config pickers (Bot settings, New Bot, Routine form):
 * bound Model API provider models (encoded with `kettu-provider:...`) followed by official
 * models unless `officialDisabled` is set, plus a fallback entry for `currentModel` when its
 * provider was deleted or unbound.
 */
export function selectableModelChoices(
  agentId: string,
  agentOptions: ModelChoiceOptionEntry[],
  providers: HostModelProvider[],
  config: AgentProvidersConfig | undefined,
  currentModel?: string | null,
): ConfigChoice[] {
  const out: ConfigChoice[] = [];
  const seen = new Set<string>();
  const boundList = boundProvidersFor(agentId, config, providers);
  for (let i = 0; i < boundList.length; i++) {
    const bound = boundList[i];
    if (providerModelsCleared(bound.provider)) continue;
    const candidates: ProviderModel[] = offeredProviderModels(bound.provider);
    if (candidates.length === 0 && bound.mainModel.length > 0) {
      candidates.push({ id: bound.mainModel, enabled: true });
    }
    const provName = bound.provider.name.trim();
    for (let j = 0; j < candidates.length; j++) {
      const entry = candidates[j];
      const encoded = encodeProviderModelChoice(bound.provider.id, entry.id);
      if (seen.has(encoded)) continue;
      seen.add(encoded);
      const entryName = entry.name !== undefined ? entry.name.trim() : '';
      const display = entryName.length > 0 ? entryName : entry.id;
      const label = provName.length > 0 ? `${provName} · ${display}` : display;
      const choice: ConfigChoice = provName.length > 0
        ? { value: encoded, name: label, description: provName }
        : { value: encoded, name: label };
      out.push(choice);
    }
  }
  if (!isOfficialDisabledFor(agentId, config)) {
    const optEntry = findOptionEntry(agentOptions, agentId);
    if (optEntry !== undefined) {
      for (let i = 0; i < optEntry.config.length; i++) {
        const opt = optEntry.config[i];
        if (opt.category !== 'model' || isBooleanOption(opt)) continue;
        for (let j = 0; j < opt.choices.length; j++) {
          if (seen.has(opt.choices[j].value)) continue;
          seen.add(opt.choices[j].value);
          out.push(opt.choices[j]);
        }
        break;
      }
    }
  }
  const trimmedCurrent = typeof currentModel === 'string' ? currentModel.trim() : '';
  if (trimmedCurrent.length > 0 && !seen.has(trimmedCurrent)) {
    const label = formatModelChoiceLabel(agentId, trimmedCurrent, agentOptions, providers) ?? trimmedCurrent;
    out.unshift({ value: trimmedCurrent, name: label });
  }
  return out;
}
