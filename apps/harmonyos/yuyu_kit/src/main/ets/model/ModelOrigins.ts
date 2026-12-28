// Where a model comes from, told by one rule wherever a model is listed or named: its source (the
// account or provider it comes in through), its upstream (who serves it behind a gateway: the
// prefix of the model ID as it is) and its name.

import { offeredProviderModels, decodeProviderModelChoice, harnessIdOf, providerModelDisplayName } from './AgentProviderModels';
import type { ConfigChoice } from './DomainModels';
import type { HostModelProvider, ProviderModel } from './HostAdminModels';
import { formatProviderContextTokens } from './HostAdminModels';

export interface ModelOriginItem {
  key: string;
  displayName: string;
  modelId: string;
  sourceId: string;
  sourceName: string;
  /** Tells two sources of one name apart, such as a provider's address. */
  sourceHint: string;
}

export interface ModelOrigin {
  source: string;
  /** Empty when the source has just one. */
  upstream: string;
}

/** The account an agent is signed in to, as the computer names it. */
export interface ModelAccount {
  kind: string;
  label: string;
}

/** A model read for a row: where it comes from, its bare name and what its second line ends with. */
export interface ReadModel extends ModelOriginItem {
  /** The name without its qualifier, as "Opus 5.5" of "Opus 5.5 (1M context)". */
  title: string;
  /** The context length, or what else qualifies the name. */
  size: string;
  /** What the agent says of the model, without prices. */
  about: string;
  isDefault: boolean;
}

/** The words a button or a line of text names a model with. */
export interface ModelWords {
  source: string;
  upstream: string;
  name: string;
}

/** The words for one whose origin is not known, or needs no telling. */
export function modelNameOnly(name: string): ModelWords {
  return { source: '', upstream: '', name };
}

export interface NamedModelChoice {
  value: string;
  words: ModelWords;
}

function joined(parts: string[]): string {
  return parts.filter((part: string): boolean => part.length > 0).join(' · ');
}

export function originText(origin: ModelOrigin): string {
  return joined([origin.source, origin.upstream]);
}

export function modelLine(words: ModelWords): string {
  return joined([words.source, words.upstream, words.name]);
}

/** The prefix before the last `/` of a model ID, or an empty string. */
export function modelIdNamespace(modelId: string): string {
  const trimmed = modelId.trim();
  const slash = trimmed.lastIndexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return '';
  return trimmed.slice(0, slash).trim();
}

function upstreamOf(item: ModelOriginItem): string {
  // As in `openrouter/anthropic/<model>`, an ID of an agent signed in to OpenRouter.
  const own = `${item.sourceName.trim()}/`.toLowerCase();
  const bare = item.modelId.trim();
  const rest = own !== '/' && bare.toLowerCase().startsWith(own) ? bare.slice(own.length) : bare;
  return modelIdNamespace(rest);
}

/** Each source's label: its name, and its address too when several sources have that name. */
function sourceLabels(items: ModelOriginItem[]): Map<string, string> {
  const sources = new Map<string, ModelOriginItem>();
  for (const item of items) sources.set(item.sourceId, item);
  const all: ModelOriginItem[] = Array.from(sources.values());
  const labels = new Map<string, string>();
  for (const one of all) {
    const name = one.sourceName.trim();
    const hint = one.sourceHint.trim();
    const namesakes = all.filter((other: ModelOriginItem): boolean =>
      other.sourceName.trim().toLowerCase() === name.toLowerCase());
    if (name.length === 0 || namesakes.length < 2) {
      labels.set(one.sourceId, name.length > 0 ? name : hint);
      continue;
    }
    const sameHint = namesakes.filter((other: ModelOriginItem): boolean =>
      other.sourceHint.trim().toLowerCase() === hint.toLowerCase());
    labels.set(one.sourceId, joined([name, sameHint.length < 2 ? hint : one.sourceId]));
  }
  return labels;
}

/**
 * The origin of every model of a menu, whichever others are listed: its source, and its upstream
 * when the source has several. Models of one source, upstream and name take their full ID as the
 * upstream.
 */
export function resolveModelOrigins(items: ModelOriginItem[]): Map<string, ModelOrigin> {
  const labels = sourceLabels(items);
  const upstreams = new Map<string, Set<string>>();
  for (const item of items) {
    const known = upstreams.get(item.sourceId) ?? new Set<string>();
    upstreams.set(item.sourceId, known.add(upstreamOf(item).toLowerCase()));
  }
  const shownUpstream = (item: ModelOriginItem): string =>
    (upstreams.get(item.sourceId)?.size ?? 0) > 1 ? upstreamOf(item) : '';
  const reading = (item: ModelOriginItem): string =>
    [item.sourceId, shownUpstream(item), item.displayName.trim()].join('\0').toLowerCase();
  const ids = new Map<string, Set<string>>();
  for (const item of items) {
    const alike = ids.get(reading(item)) ?? new Set<string>();
    ids.set(reading(item), alike.add(item.modelId.trim()));
  }
  const origins = new Map<string, ModelOrigin>();
  for (const item of items) {
    const unclear = (ids.get(reading(item))?.size ?? 0) > 1;
    origins.set(item.key, {
      source: labels.get(item.sourceId) ?? '',
      upstream: unclear ? item.modelId.trim() : shownUpstream(item),
    });
  }
  return origins;
}

// MARK: The agent's own models

const VIA_GATEWAY: RegExp = /(?:^|\s·\s)via (\S.*)$/;
const PRICE: RegExp = /[$€£¥]\s?\d/;
const LONG_CONTEXT: RegExp = /\[(\d+[km])\]$/i;

/** The name the gateway behind an agent's own models gives itself, or an empty string. */
export function gatewayName(choices: ConfigChoice[]): string {
  const names = new Set<string>();
  for (const choice of choices) {
    const via = VIA_GATEWAY.exec(choice.description ?? '');
    if (via !== null) names.add(via[1].trim());
  }
  if (names.size !== 1) return '';
  const name = Array.from(names)[0];
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function isDefaultChoice(choice: ConfigChoice): boolean {
  return /^default$/i.test(choice.value) || /^default\b/i.test(choice.name);
}

function ownModelId(choice: ConfigChoice): string {
  if (choice.modelId === undefined || choice.modelId.length === 0) return choice.value;
  return choice.value.endsWith(`/${choice.modelId}`) ? choice.value : choice.modelId;
}

/** The provider an agent signed in to several takes a model from, or an empty string. */
function nativeProvider(choice: ConfigChoice): string {
  if (choice.group !== undefined && choice.group.length > 0) return choice.group;
  if (choice.modelId !== undefined && choice.modelId.length > 0) {
    // An ID that the value holds without a `<provider>/` before it is a bare model.
    return choice.value.endsWith(`/${choice.modelId}`)
      ? choice.value.slice(0, -(choice.modelId.length + 1)) : '';
  }
  const named = choice.name.lastIndexOf('/');
  if (named > 0) return choice.name.slice(0, named);
  const valued = choice.value.lastIndexOf('/');
  return valued > 0 ? choice.value.slice(0, valued) : '';
}

function withoutProvider(choice: ConfigChoice, provider: string): string {
  const prefix = `${provider}/`;
  if (provider.length > 0 && choice.name.startsWith(prefix) && choice.name.length > prefix.length) {
    return choice.name.slice(prefix.length);
  }
  if ((choice.group ?? '').length > 0 || ((choice.modelId ?? '').length > 0 && provider.length === 0)) {
    return choice.name;
  }
  return choice.name.slice(choice.name.lastIndexOf('/') + 1);
}

interface NameParts {
  title: string;
  qualifier: string;
  full: string;
}

/** A name apart from what qualifies it, which leaves out the upstream some gateways write there. */
function nameParts(name: string, modelId: string): NameParts {
  const at = /\s+(?:·|\()/.exec(name);
  if (at === null) return { title: name, qualifier: '', full: name };
  const title = name.slice(0, at.index);
  const rest = name.slice(at.index).trim().replace(/^·\s*/, '');
  const qualifier = /^\(.*\)$/.test(rest) ? rest.slice(1, -1) : rest;
  const upstream = modelIdNamespace(modelId).toLowerCase();
  const words = qualifier.split(/\s+(?=\()/);
  if (upstream.length === 0 || words[0].toLowerCase() !== upstream) return { title, qualifier, full: name };
  const left = words.slice(1).join(' ').replace(/^\((.*)\)$/, '$1');
  return { title, qualifier: left, full: left.length > 0 ? `${title} (${left})` : title };
}

function withoutPrices(description: string): string {
  return joined(description.split(' · ').filter((part: string): boolean => !PRICE.test(part)));
}

/**
 * The models an agent offers of its own: from its account, from a gateway in its settings, or from
 * several providers it is signed in to, which are then the sources. `ownLabel` names the account
 * when the computer does not.
 */
export function readOwnModels(
  choices: ConfigChoice[],
  account: ModelAccount | undefined,
  ownLabel: string,
): ReadModel[] {
  const gateway = gatewayName(choices);
  const viaGateway = account !== undefined ? account.kind === 'gateway' : gateway.length > 0;
  const accountLabel = account !== undefined && account.kind !== 'none' ? account.label : '';
  const ownName = viaGateway && gateway.length > 0 ? gateway : (accountLabel.length > 0 ? accountLabel : ownLabel);
  const providers = new Set<string>();
  for (const choice of choices) {
    if (!isDefaultChoice(choice) && !choice.value.startsWith('kettu_')) providers.add(nativeProvider(choice));
  }
  const several = providers.size > 1 && !viaGateway;
  return choices.map((choice: ConfigChoice): ReadModel => {
    const isDefault = isDefaultChoice(choice);
    const modelId = ownModelId(choice);
    const native = nativeProvider(choice);
    const parts = nameParts(withoutProvider(choice, native), modelId);
    const long = viaGateway ? LONG_CONTEXT.exec(modelId) : null;
    const qualifier = isDefault ? '' : parts.qualifier.charAt(0).toUpperCase() + parts.qualifier.slice(1);
    const about = withoutPrices(choice.description ?? '');
    const source = several ? native : '';
    const model: ReadModel = {
      key: choice.value,
      displayName: parts.full,
      modelId,
      sourceId: source.length > 0 ? `native:${source}` : '',
      sourceName: source.length > 0 ? source : ownName,
      sourceHint: '',
      title: parts.title,
      size: joined([qualifier, long !== null ? long[1].toUpperCase() : '']),
      about: viaGateway ? joined([isDefault ? '' : modelId, about.replace(VIA_GATEWAY, '')]) : about,
      isDefault,
    };
    return model;
  });
}

// MARK: The models of the computer's providers

function providerAddress(provider: HostModelProvider): string {
  const ends = provider.endpoints;
  const urls: (string | undefined)[] = [ends.anthropic, ends.openaiChat, ends.openaiResponses, ends.gemini];
  for (const url of urls) {
    const bare = (url ?? '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '');
    if (bare.length > 0) return bare.slice(bare.lastIndexOf('@') + 1);
  }
  return '';
}

/**
 * `choices` are the agent's own models, whose name an unnamed model of a provider takes. The size is
 * the one the agent `agentId` goes by, and empty when that is not known.
 */
export function readProviderModels(
  provider: HostModelProvider,
  models: ProviderModel[],
  choices: ConfigChoice[],
  agentId: string = '',
): ReadModel[] {
  const codex = harnessIdOf(agentId) === 'codex';
  return models.map((model: ProviderModel): ReadModel => {
    const name = providerModelName(model, choices);
    const read: ReadModel = {
      key: `${provider.id}/${model.id}`,
      displayName: name,
      modelId: model.id,
      sourceId: provider.id,
      sourceName: provider.name,
      sourceHint: providerAddress(provider),
      title: name,
      size: codex && model.codexKeepsWindow === true ? '' : formatProviderContextTokens(model.contextWindow),
      about: '',
      isDefault: false,
    };
    return read;
  });
}

function providerModelName(model: ProviderModel, choices: ConfigChoice[]): string {
  const name = providerModelDisplayName(model.id, model.name);
  if (name !== model.id) return name;
  const id = model.id.trim().toLowerCase();
  const own = choices.find((choice: ConfigChoice): boolean => !isDefaultChoice(choice) &&
    (choice.value.toLowerCase() === id || choice.modelId?.toLowerCase() === id));
  return own !== undefined ? withoutProvider(own, nativeProvider(own)) : name;
}

// MARK: One line

/** The words for each of the agent's own models; one of its only account has just its name. */
export function namedModelChoices(choices: ConfigChoice[], account?: ModelAccount): NamedModelChoice[] {
  const models = readOwnModels(choices, account, '');
  const origins = resolveModelOrigins(models);
  const oneAccount = !models.some((model: ReadModel): boolean => model.sourceId.length > 0);
  const viaGateway = account !== undefined ? account.kind === 'gateway' : gatewayName(choices).length > 0;
  return models.map((model: ReadModel): NamedModelChoice => {
    const origin = origins.get(model.key);
    const bare = oneAccount && !viaGateway;
    const named: NamedModelChoice = {
      value: model.key,
      words: {
        source: bare ? '' : (origin?.source ?? ''),
        upstream: bare ? '' : (origin?.upstream ?? ''),
        name: model.displayName,
      },
    };
    return named;
  });
}

/** The words for a model of one of `providers`, which are those the agent has in its menu. */
export function providerModelWords(
  providerId: string,
  modelId: string,
  providers: HostModelProvider[],
  choices: ConfigChoice[],
): ModelWords {
  const items: ReadModel[] = [];
  for (const provider of providers) {
    let models = offeredProviderModels(provider);
    if (provider.id === providerId && !models.some((model: ProviderModel): boolean => model.id === modelId)) {
      const kept = provider.models.find((model: ProviderModel): boolean => model.id === modelId);
      models = models.concat([kept ?? { id: modelId, enabled: true }]);
    }
    items.push(...readProviderModels(provider, models, choices));
  }
  const key = `${providerId}/${modelId}`;
  const origin = resolveModelOrigins(items).get(key);
  return {
    source: origin?.source ?? providerId,
    upstream: origin?.upstream ?? '',
    name: items.find((item: ReadModel): boolean => item.key === key)?.displayName ?? modelId,
  };
}

/** The words for a model kept by its value, which is one of a provider or one of the agent's own. */
export function modelWords(
  value: string,
  choices: ConfigChoice[],
  providers: HostModelProvider[],
  account?: ModelAccount,
): ModelWords {
  const chosen = decodeProviderModelChoice(value);
  if (chosen !== null) return providerModelWords(chosen.providerId, chosen.modelId, providers, choices);
  const own = namedModelChoices(choices, account).find((one: NamedModelChoice): boolean => one.value === value);
  return own?.words ?? modelNameOnly(value);
}

// MARK: Models that ran

/** What a session offers, by which the models that ran for it are named. */
export interface RanModelMenu {
  choices: ConfigChoice[];
  /** The efforts an ID can end with, as in `gemini-4-neon-xhigh`. */
  efforts: ConfigChoice[];
  /** The provider the session runs on, or an empty string. */
  providerId: string;
  providers: HostModelProvider[];
  account?: ModelAccount;
}

export interface RanModel {
  words: ModelWords;
  /** The effort the ID ends with, or an empty string. */
  effort: string;
}

/** A model ID without a window in brackets or a release date, which one model has or has not. */
function bareModelId(id: string): string {
  return id.trim().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '').toLowerCase();
}

function offeredModelWords(id: string, menu: RanModelMenu): ModelWords | null {
  const bare = bareModelId(id);
  const own = menu.choices.filter((choice: ConfigChoice): boolean => !isDefaultChoice(choice));
  let choice = own.find((one: ConfigChoice): boolean => one.value === id || one.modelId === id) ??
    own.find((one: ConfigChoice): boolean => one.modelId !== undefined && bareModelId(one.modelId) === bare) ??
    own.find((one: ConfigChoice): boolean => bareModelId(one.value) === bare);
  if (choice === undefined) {
    const def = menu.choices.find((one: ConfigChoice): boolean =>
      isDefaultChoice(one) && one.modelId !== undefined && bareModelId(one.modelId) === bare);
    if (def !== undefined && def.shownAs !== undefined && def.shownAs.length > 0) {
      choice = menu.choices.find((one: ConfigChoice): boolean => one.value === def.shownAs && one.name.length > 0);
    }
  }
  const chosen = decodeProviderModelChoice(choice?.value ?? id);
  const provider = menu.providers.find((one: HostModelProvider): boolean =>
    one.id === (chosen?.providerId ?? menu.providerId));
  const ids: string[] = [chosen?.modelId ?? '', choice?.modelId ?? '', choice?.value ?? '', id].map(bareModelId);
  const served = provider?.models.find((one: ProviderModel): boolean => ids.includes(bareModelId(one.id)));
  if (provider !== undefined && served !== undefined) {
    return providerModelWords(provider.id, served.id, menu.providers, menu.choices);
  }
  if (choice === undefined && chosen === null) return null;
  return modelWords(choice?.value ?? id, menu.choices, menu.providers, menu.account);
}

/** Efforts an ID can end with when the session names none; `-max` is part of some models' names. */
const EFFORT_ENDS: ConfigChoice[] = ['minimal', 'low', 'medium', 'high', 'xhigh']
  .map((value: string): ConfigChoice => ({ value, name: value }));

/** Names a model by the ID it ran under, which is all there is when the session offers none such. */
export function ranModel(id: string, menu: RanModelMenu): RanModel {
  const whole = offeredModelWords(id, menu);
  if (whole !== null) return { words: whole, effort: '' };
  for (const effort of menu.efforts.concat(EFFORT_ENDS)) {
    const end = `-${effort.value.toLowerCase()}`;
    if (id.length <= end.length || !id.toLowerCase().endsWith(end)) continue;
    const words = offeredModelWords(id.slice(0, -end.length), menu);
    if (words !== null) return { words, effort: effort.name };
  }
  return { words: modelNameOnly(id), effort: '' };
}

// MARK: One line in a narrow space

/** The note stands after the name, as the effort does. */
export type ModelLinePart = 'agent' | 'source' | 'upstream' | 'name' | 'note';

/** A part of a model's line, with the dot after it. */
export interface ModelLineSlot {
  part: ModelLinePart;
  /** What it takes whole. */
  width: number;
  /** What it takes cut to its first letters, fewer of which say nothing. */
  least: number;
}

/**
 * The width of each part in `room`, 0 for one left out. The source is cut first and then left out,
 * then the note goes, then the upstream is cut, then the agent, and the name last.
 */
export function fitModelLine(slots: ModelLineSlot[], room: number, gap: number): number[] {
  const widths = slots.map((slot: ModelLineSlot): number => slot.width);
  const indexOf = (part: ModelLinePart): number => slots.findIndex((slot: ModelLineSlot): boolean => slot.part === part);
  const over = (): number => {
    const shown = widths.filter((width: number): boolean => width > 0);
    const all = shown.reduce((sum: number, width: number): number => sum + width, gap * Math.max(0, shown.length - 1));
    return all - room > 0.01 ? all - room : 0;
  };
  const cut = (part: ModelLinePart): void => {
    const at = indexOf(part);
    if (at >= 0) widths[at] = Math.max(Math.min(slots[at].least, widths[at]), widths[at] - over());
  };
  const leaveOut = (part: ModelLinePart): void => {
    const at = indexOf(part);
    if (at >= 0 && over() > 0) widths[at] = 0;
  };
  cut('source');
  leaveOut('source');
  leaveOut('note');
  cut('upstream');
  cut('agent');
  cut('name');
  if (over() === 0) return widths;
  // There is room for one part only.
  const last = indexOf('name') >= 0 ? indexOf('name') : indexOf('agent');
  return slots.map((slot: ModelLineSlot, at: number): number => at === last ? Math.min(slot.width, Math.max(0, room)) : 0);
}
