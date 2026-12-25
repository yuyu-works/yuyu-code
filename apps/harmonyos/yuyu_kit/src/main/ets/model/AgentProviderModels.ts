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

interface ConversionPreference {
  agentProtocol: ProviderProtocol;
  upstreams: ProviderProtocol[];
}

/** Strips profile suffix (`harness~profile` -> `harness`). */
export function harnessIdOf(agentId: string): string {
  const tilde = agentId.indexOf('~');
  return tilde > 0 ? agentId.slice(0, tilde) : agentId;
}

/** Native direct-connection protocols supported by each built-in harness. */
export function supportedProtocolsForHarness(agentOrHarnessId: string): ProviderProtocol[] {
  const harness = harnessIdOf(agentOrHarnessId);
  switch (harness) {
    case 'claude-code':
      return ['anthropic'];
    case 'codex':
      return ['responses'];
    case 'opencode':
      return ['anthropic', 'chat', 'responses'];
    case 'pi':
      return ['anthropic', 'chat', 'responses'];
    case 'deepseek':
      return ['chat', 'responses', 'anthropic'];
    case 'gemini':
      return ['gemini'];
    default:
      return [];
  }
}

/** Returns true when the agent/harness supports bound Model API providers. */
export function supportsModelProviders(agentOrHarnessId: string): boolean {
  return supportedProtocolsForHarness(agentOrHarnessId).length > 0;
}

function conversionPreferenceForHarness(harness: string): ConversionPreference | null {
  switch (harness) {
    case 'claude-code':
      return { agentProtocol: 'anthropic', upstreams: ['gemini', 'chat', 'responses'] };
    case 'codex':
      return { agentProtocol: 'responses', upstreams: ['gemini', 'chat', 'anthropic'] };
    case 'gemini':
      return { agentProtocol: 'gemini', upstreams: ['chat', 'anthropic', 'responses'] };
    default:
      return null;
  }
}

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
  const supported = supportedProtocolsForHarness(harness);
  const available = providerAvailableProtocols(provider, model);

  if (supported.length === 0) {
    return {
      kind: 'unavailable',
      reason: 'unsupported-agent',
      availableProtocols: available,
      supportedProtocols: supported,
    };
  }

  for (let i = 0; i < supported.length; i++) {
    const proto = supported[i];
    if (available.includes(proto)) {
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

  const conversion = conversionPreferenceForHarness(harness);
  if (conversion !== null) {
    for (let i = 0; i < conversion.upstreams.length; i++) {
      const upstream = conversion.upstreams[i];
      if (!available.includes(upstream)) continue;
      if (!isProviderConversionEnabled(binding)) {
        return {
          kind: 'unavailable',
          reason: 'conversion-disabled',
          agentProtocol: conversion.agentProtocol,
          upstreamProtocol: upstream,
          availableProtocols: available,
          supportedProtocols: supported,
        };
      }
      return {
        kind: 'convert',
        agentProtocol: conversion.agentProtocol,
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
      provider,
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

const KNOWN_EFFORT_LEVELS: string[] = [
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
];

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
      let reasoningDisabled = false;
      for (let i = 0; i < providers.length; i++) {
        if (providers[i].id === decoded.providerId) {
          for (let j = 0; j < providers[i].models.length; j++) {
            if (providers[i].models[j].id === decoded.modelId) {
              if (providers[i].models[j].reasoning === false) {
                reasoningDisabled = true;
              }
              break;
            }
          }
          break;
        }
      }
      const lower = trimmedEffort.toLowerCase();
      if (!reasoningDisabled && KNOWN_EFFORT_LEVELS.includes(lower)) {
        const harness = harnessIdOf(agentId);
        if (harness === 'pi') {
          return `Thinking: ${lower}`;
        }
        return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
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
    let end = start + PROVIDER_CHOICE_PREFIX.length;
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
    const enabled: ProviderModel[] = [];
    for (let j = 0; j < bound.provider.models.length; j++) {
      if (bound.provider.models[j].enabled) enabled.push(bound.provider.models[j]);
    }
    const candidates: ProviderModel[] = enabled.length > 0 ? enabled : bound.provider.models.slice();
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
