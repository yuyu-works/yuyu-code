// Reading an agent's session config options the way New session's composer and its menus need
// them: effort dials, switches, model-config selects, active speed tiers and the values a
// session starts with. 1:1 port of Kettu for iOS ConfigOption/EffortLevels (Session.swift,
// EffortLevels.swift, ComposerParts.swift).

import type { ConfigChoice, PendingConfig, PendingConfigWait, SessionConfig } from './DomainModels';

export interface EffortStop {
  value: string;
  name: string;
  isDefault: boolean;
}

export interface EffortDial {
  stops: EffortStop[];
  shown: string | null;
}

export interface ActiveSpeed {
  ultrafast: boolean;
  label: string;
  isSelect: boolean;
}

/** A boolean switch rather than a select. */
export function isBooleanOption(option: SessionConfig): boolean {
  return option.type === 'boolean' || typeof option.value === 'boolean';
}

/** Effective value of a boolean switch, resolving `'default'` through `defaultValue`. */
export function booleanConfigValue(option: SessionConfig): boolean | undefined {
  if (typeof option.value === 'boolean') return option.value;
  if (option.value === 'default') return option.defaultValue ?? undefined;
  return undefined;
}

/** Whether a boolean switch is effectively on. */
export function isBooleanOn(option: SessionConfig): boolean {
  return booleanConfigValue(option) === true;
}

/** Whether the choice is the agent's own Default, which menus with a row for it leave out. */
export function isDefaultChoice(choice: ConfigChoice): boolean {
  return choice.value.toLowerCase() === 'default' || /^default\b/i.test(choice.name);
}

/** Drops the option's heading when every level repeats it, as Pi's "Thinking: low" does. */
function withoutHeading(heading: string, levels: ConfigChoice[]): ConfigChoice[] {
  if (heading.length === 0 || levels.length === 0) return levels;
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('^' + escaped + '\\s*:\\s*', 'i');
  const stripped: ConfigChoice[] = [];
  for (const level of levels) {
    const match = pattern.exec(level.name);
    if (match === null || match[0].length >= level.name.length) return levels;
    stripped.push({ value: level.value, name: level.name.substring(match[0].length), description: level.description, group: level.group });
  }
  return stripped;
}

/**
 * The effort stops and the value shown as chosen: the agent's Default first (with parenthetical
 * qualifiers stripped), followed by the levels with any uniform heading prefix removed.
 */
export function effortDial(option: SessionConfig, selected?: string): EffortDial {
  const value = selected ?? (typeof option.value === 'string' ? option.value : undefined);
  const allChoices = option.choices;
  const levels = withoutHeading(option.name, allChoices.filter((choice: ConfigChoice): boolean => !isDefaultChoice(choice)))
    .map((choice: ConfigChoice): EffortStop => ({ value: choice.value, name: choice.name, isDefault: false }));
  const fallback = allChoices.find(isDefaultChoice);

  let stops: EffortStop[];
  if (fallback !== undefined) {
    // Parenthetical qualifiers like "Default (High)" name the level the agent picks.
    const simplified = fallback.name.replace(/\s*[(（].*$/, '');
    stops = [{ value: fallback.value, name: simplified.length > 0 ? simplified : fallback.name, isDefault: true }].concat(levels);
  } else {
    stops = levels;
  }

  let shown: string | null;
  if (value !== undefined && stops.some((stop: EffortStop): boolean => stop.value === value)) {
    shown = value;
  } else if (fallback !== undefined) {
    shown = fallback.value;
  } else if (levels.length > 0) {
    shown = levels[Math.floor((levels.length - 1) / 2)].value;
  } else {
    shown = null;
  }
  return { stops, shown };
}

/** The level label shown on compact chips: nil when the value resolves to the agent's Default. */
export function shownEffortName(option: SessionConfig): string | null {
  const dial = effortDial(option);
  if (dial.shown === null) return null;
  const stop = dial.stops.find((item: EffortStop): boolean => item.value === dial.shown);
  return stop !== undefined && !stop.isDefault ? stop.name : null;
}

function isSpeedSelect(option: SessionConfig): boolean {
  return !isBooleanOption(option) && option.id === 'service-tier';
}

function isFastSwitch(option: SessionConfig): boolean {
  return isBooleanOption(option) && option.id.toLowerCase().includes('fast');
}

function isStandardSpeed(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized.length === 0 || ['default', 'standard', 'off', 'normal'].includes(normalized);
}

function isUltrafastSpeed(value: string): boolean {
  return /ultra[\s_-]*fast/i.test(value);
}

/** Normalizes a host-reported pending wait kind, treating unknown values as waiting for the current turn. */
export function normalizePendingConfigWait(raw: unknown): PendingConfigWait {
  if (typeof raw !== 'string') return 'turn';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'background' || normalized === 'restarting' || normalized === 'turn') {
    return normalized;
  }
  return 'turn';
}

/** Parses an optional host-reported pending config switch payload, ignoring absent or malformed values. */
export function parsePendingConfig(raw: unknown): PendingConfig | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.value !== 'string' || record.value.trim().length === 0) {
    return undefined;
  }
  return {
    value: record.value,
    wait: normalizePendingConfigWait(record.wait),
  };
}

export function activeChoice(option: SessionConfig): ConfigChoice | undefined {
  if (typeof option.value !== 'string') return undefined;
  return choiceForValue(option, option.value);
}

/** The choice matching `value`, if any. */
export function choiceForValue(option: SessionConfig, value: string): ConfigChoice | undefined {
  return option.choices.find((choice: ConfigChoice): boolean => choice.value === value);
}

/** The host's own name for `value`, or `value` itself when no choice names it. */
export function choiceNameForValue(option: SessionConfig, value: string): string {
  return choiceForValue(option, value)?.name ?? value;
}

/** Whether `value` matches the host-reported pending target value. */
export function matchesPendingConfig(option: SessionConfig, value: string | boolean): boolean {
  return option.pending !== undefined && typeof value === 'string' && option.pending.value === value;
}

export type ModeMenuPickAction = 'dismiss_pending' | 'pick';

/** Resolves whether tapping `choiceValue` in the permission mode menu sends a pick or only closes the menu. */
export function modeMenuPickAction(option: SessionConfig, choiceValue: string): ModeMenuPickAction {
  return matchesPendingConfig(option, choiceValue) ? 'dismiss_pending' : 'pick';
}

/** Value to send when cancelling a pending switch (re-sending the current active value), or undefined during restart. */
export function cancelPendingConfigValue(option: SessionConfig): string | boolean | undefined {
  if (option.pending === undefined || option.pending.wait === 'restarting') return undefined;
  return option.value;
}

/** The active non-standard speed tier of one option, or null when standard/off. */
export function optionSpeed(option: SessionConfig): ActiveSpeed | null {
  if (isSpeedSelect(option)) {
    if (typeof option.value !== 'string' || isStandardSpeed(option.value)) return null;
    const choice = activeChoice(option);
    const label = choice?.name ?? option.value;
    return { ultrafast: isUltrafastSpeed(option.value) || (choice !== undefined && isUltrafastSpeed(choice.name)), label, isSelect: true };
  }
  if (isFastSwitch(option) && isBooleanOn(option)) {
    return { ultrafast: false, label: option.name, isSelect: false };
  }
  return null;
}

/** The active non-standard speed tier across the options, preferring a service-tier select. */
export function activeSpeed(options: SessionConfig[]): ActiveSpeed | null {
  const select = options.find((option: SessionConfig): boolean => isSpeedSelect(option));
  if (select !== undefined) {
    const speed = optionSpeed(select);
    if (speed !== null) return speed;
  }
  const fast = options.find((option: SessionConfig): boolean => isFastSwitch(option));
  return fast === undefined ? null : optionSpeed(fast);
}

/** The Ultracode switch of the agent's options. */
export function ultracodeOption(options: SessionConfig[]): SessionConfig | undefined {
  return options.find((option: SessionConfig): boolean =>
    isBooleanOption(option) && (option.id === '__ultracode' || option.name.toLowerCase().includes('ultracode')));
}

export function ultracodeOn(options: SessionConfig[]): boolean {
  const ultra = ultracodeOption(options);
  return ultra !== undefined && isBooleanOn(ultra);
}

/** The switches the model menu lists: every boolean the agent has for the model in use. */
export function switchesOf(options: SessionConfig[]): SessionConfig[] {
  return options.filter(isBooleanOption);
}

/** Model-configuration selects, such as Codex's service-tier speed picker. */
export function modelConfigSelects(options: SessionConfig[]): SessionConfig[] {
  return options.filter((option: SessionConfig): boolean =>
    !isBooleanOption(option) && (option.category === 'model_config' || isSpeedSelect(option)) && option.choices.length > 0);
}

/** Whether a config option accepts `pick` as a valid value. */
export function optionTakes(option: SessionConfig, pick: string | boolean): boolean {
  if (typeof pick === 'boolean') {
    return isBooleanOption(option);
  }
  return !isBooleanOption(option) && option.choices.some((choice: ConfigChoice): boolean => choice.value === pick);
}

function cloneConfigWithValue(option: SessionConfig, value: string | boolean): SessionConfig {
  return {
    id: option.id,
    category: option.category,
    name: option.name,
    description: option.description,
    type: option.type,
    value,
    choices: option.choices,
    idleOnly: option.idleOnly,
    defaultValue: option.defaultValue,
  };
}

/**
 * Returns these options as the composer and its model picker show them: any non-boolean `model`
 * option with a host-queued `pending` target displays `pending.value` while keeping `pending`
 * intact; every other option stays untouched. Returns `options` itself when nothing changes.
 */
export function showingPendingModel(options: SessionConfig[]): SessionConfig[] {
  let changed = false;
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    if (option.category === 'model' && !isBooleanOption(option) &&
      option.pending !== undefined && option.pending.value.length > 0 &&
      option.value !== option.pending.value) {
      changed = true;
      break;
    }
  }
  if (!changed) return options;
  return options.map((option: SessionConfig): SessionConfig => {
    if (option.category !== 'model' || isBooleanOption(option) ||
      option.pending === undefined || option.pending.value.length === 0 ||
      option.value === option.pending.value) {
      return option;
    }
    return {
      id: option.id,
      category: option.category,
      name: option.name,
      description: option.description,
      type: option.type,
      value: option.pending.value,
      choices: option.choices,
      idleOnly: option.idleOnly,
      defaultValue: option.defaultValue,
      pending: option.pending,
    };
  });
}

/** Applies an optimistic local pick: keeps host state when matching `pending`, otherwise overrides value and clears stale `pending`. */
export function applyOptimisticConfigPick(option: SessionConfig, pick: string | boolean): SessionConfig {
  if (matchesPendingConfig(option, pick)) return option;
  return cloneConfigWithValue(option, pick);
}

/**
 * Resolves the config options shown when `picks` are selected before the agent responds. While another
 * model is picked, `thought_level` is the one that model offered when last seen (`levels`), or hidden
 * when it is in `noLevels`. For the model in use the options hold the computer's own answer, which what
 * was last seen, and may be long out of date, never replaces.
 * 1:1 port of Kettu for iOS `[ConfigOption].showing(picks:levels:noLevels:)`.
 */
export function showingConfigOptions(
  config: SessionConfig[],
  picks: Map<string, string | boolean>,
  levels: Record<string, SessionConfig> = {},
  noLevels: string[] = [],
): SessionConfig[] {
  const modelOption = config.find((option: SessionConfig): boolean => option.category === 'model' && !isBooleanOption(option));
  let pickedModel: string | undefined;
  if (modelOption !== undefined) {
    const pick = picks.get(modelOption.id);
    if (typeof pick === 'string' && pick !== modelOption.value && optionTakes(modelOption, pick)) {
      pickedModel = pick;
    }
  }
  const hidesLevel = pickedModel !== undefined && noLevels.includes(pickedModel);
  const hasLevel = config.some((option: SessionConfig): boolean => option.category === 'thought_level');
  const addedLevel = !hasLevel && !hidesLevel && pickedModel !== undefined ? levels[pickedModel] : undefined;

  const resolved: SessionConfig[] = [];
  for (const raw of config) {
    let option = raw;
    if (option.category === 'thought_level') {
      if (hidesLevel) {
        continue;
      }
      if (pickedModel !== undefined && levels[pickedModel] !== undefined) {
        option = levels[pickedModel];
      }
    }
    const pick = picks.get(option.id);
    if (pick !== undefined && optionTakes(option, pick)) {
      resolved.push(applyOptimisticConfigPick(option, pick));
    } else {
      resolved.push(option);
    }
  }

  if (addedLevel !== undefined) {
    const pick = picks.get(addedLevel.id);
    const extra = pick !== undefined && optionTakes(addedLevel, pick)
      ? cloneConfigWithValue(addedLevel, pick)
      : addedLevel;
    const modelIndex = resolved.findIndex((option: SessionConfig): boolean => option.category === 'model');
    if (modelIndex >= 0) {
      resolved.splice(modelIndex + 1, 0, extra);
    } else {
      resolved.push(extra);
    }
  }
  return resolved;
}

/**
 * Resolves the `thought_level` option for `model`, returning `undefined` when `model` is in `noLevels`.
 * 1:1 port of Kettu for iOS `AgentOptions.effortOption(for:)`.
 */
export function effortOptionForModel(
  config: SessionConfig[],
  levels: Record<string, SessionConfig> | undefined,
  noLevels: string[] | undefined,
  model: string | undefined,
): SessionConfig | undefined {
  if (model !== undefined && noLevels !== undefined && noLevels.includes(model)) {
    return undefined;
  }
  const own = model !== undefined && levels !== undefined ? levels[model] : undefined;
  const fallback = config.find((option: SessionConfig): boolean => option.category === 'thought_level' && !isBooleanOption(option));
  const chosen = own ?? fallback;
  return chosen !== undefined && chosen.choices.length > 0 ? chosen : undefined;
}

/**
 * Resolves start options for an agent combining defaults, remembered picks, startMode, explicit picks,
 * per-model levels, and `noLevels` exclusions (1:1 port of iOS `AgentOptions.startConfig(picks:)`).
 */
export function startConfigOptions(
  config: SessionConfig[],
  picks: Map<string, string | boolean>,
  levels?: Record<string, SessionConfig>,
  noLevels?: string[],
  remembered?: Record<string, string | boolean>,
  startMode?: string,
): SessionConfig[] {
  const carried = new Set<string>();
  for (const option of config) {
    if (option.category === 'model' || option.category === 'model_config' || option.category === 'thought_level') {
      carried.add(option.id);
    }
  }
  if (levels !== undefined) {
    for (const key of Object.keys(levels)) {
      const opt = levels[key];
      if (opt.category === 'thought_level') {
        carried.add(opt.id);
      }
    }
  }
  const merged = new Map<string, string | boolean>();
  if (remembered !== undefined) {
    for (const id of Object.keys(remembered)) {
      if (carried.has(id)) {
        merged.set(id, remembered[id]);
      }
    }
  }
  if (startMode !== undefined && startMode.length > 0) {
    const modeOpt = config.find((option: SessionConfig): boolean => option.category === 'mode' && !isBooleanOption(option));
    if (modeOpt !== undefined) {
      merged.set(modeOpt.id, startMode);
    }
  }
  picks.forEach((value: string | boolean, id: string): void => {
    merged.set(id, value);
  });
  return showingConfigOptions(config, merged, levels ?? {}, noLevels ?? []);
}

function hasSelectModelChoices(options: SessionConfig[]): boolean {
  return options.some(
    (option: SessionConfig): boolean =>
      option.category === 'model' && !isBooleanOption(option) && option.choices.length > 0,
  );
}

/** Prefer live session choices. While the harness starts, use the options for this agent only. */
export function resolveDraftSessionConfig(
  preparedConfig: SessionConfig[],
  knownConfig: SessionConfig[],
  picks: Map<string, string | boolean>,
  levels?: Record<string, SessionConfig>,
  noLevels?: string[],
  remembered?: Record<string, string | boolean>,
  startMode?: string,
): SessionConfig[] {
  if (preparedConfig.length === 0) {
    return startConfigOptions(knownConfig, picks, levels, noLevels, remembered, startMode);
  }
  if (!hasSelectModelChoices(preparedConfig) && hasSelectModelChoices(knownConfig)) {
    const fallback = startConfigOptions(knownConfig, picks, levels, noLevels, remembered, startMode);
    const model = fallback.find((opt: SessionConfig): boolean =>
      opt.category === 'model' && !isBooleanOption(opt) && opt.choices.length > 0);
    if (model !== undefined) {
      // Keep the prepared permission mode and other live settings intact. Its effort is the one of the
      // model it opened with, so it only stands while no other is picked.
      const opened = startConfigOptions(knownConfig, new Map(), levels, noLevels, remembered, startMode)
        .find((opt: SessionConfig): boolean => opt.id === model.id);
      const hasLevel = preparedConfig.some((opt: SessionConfig): boolean => opt.category === 'thought_level');
      const takesLevel = !hasLevel || opened?.value !== model.value;
      const own = preparedConfig.filter((opt: SessionConfig): boolean =>
        opt.category !== 'model' && opt.id !== model.id && !(takesLevel && opt.category === 'thought_level'));
      const level = takesLevel ? fallback.filter((opt: SessionConfig): boolean => opt.category === 'thought_level') : [];
      return showingConfigOptions(own, picks).concat(model, level);
    }
  }
  return showingConfigOptions(preparedConfig, picks, levels, noLevels);
}

/** Only forward explicit picks still supported by the current agent and model. */
export function sanitizeDraftPicks(
  options: SessionConfig[],
  picks: Map<string, string | boolean>,
): Record<string, string | boolean> {
  const clean: Record<string, string | boolean> = {};
  for (const option of options) {
    const pick = picks.get(option.id);
    if (pick !== undefined && optionTakes(option, pick)) clean[option.id] = pick;
  }
  return clean;
}

/**
 * What sessions.create starts a session with: each shown option at the value picked or else the
 * agent's own. An option outside the model's and the mode's categories goes only when picked.
 */
export function startValues(options: SessionConfig[], picks: Map<string, string | boolean>): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const option of options) {
    const pick = picks.get(option.id);
    const takes = pick !== undefined && (typeof pick === 'boolean' ? isBooleanOption(option) :
      !isBooleanOption(option) && option.choices.some((choice: ConfigChoice): boolean => choice.value === pick));
    if (option.category === 'other') {
      if (takes) values[option.id] = pick as string | boolean;
    } else {
      values[option.id] = takes ? (pick as string | boolean) : option.value;
    }
  }
  return values;
}
