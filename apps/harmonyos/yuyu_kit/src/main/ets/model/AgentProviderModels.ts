// Pure ArkTS-strict agent-provider routing, default selection, and officialDisabled
// filtering helpers aligned with Kettu's shared agent-providers contract.

import type { ConfigChoice } from './DomainModels';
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
