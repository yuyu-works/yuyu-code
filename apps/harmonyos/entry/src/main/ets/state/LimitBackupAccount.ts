// The account the plan-limit card offers to run the stopped turn on: one of the same harness that
// lists the very same model and has the most quota left, as on iOS (`LimitBackupAccount`) and
// Android (`LimitBackupAccount.kt`). Desktop (`src/shared/limit-account-fallback.ts`) takes the same
// accounts and puts one whose week has started first. The host names one itself only for Bot work.

import {
  effortOptionForModel,
  harnessIdOf,
  isBooleanOption,
  optionTakes,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotWorkBackup,
  ConfigChoice,
  SessionConfig,
  SwitchAgentTarget,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { AgentStartOptions } from './BotProtocol';
import { isActiveReachedLimit, toModelOption } from './SessionLimitRecovery';
import type { UsageLimitsHost, UsageLimitsWindow } from './UsageLimitsModel';
import { usageLimitsForAgent, usageLimitsHolding } from './UsageLimitsModel';

export interface LimitBackupAccount extends BotWorkBackup {
  /** Quota left in the fullest window that counts the model; null when none was read. */
  remainingPercent: number | null;
}

export interface ResolveLimitBackupInput {
  hosts: UsageLimitsHost[];
  hostId: string;
  currentAgentId: string;
  config: SessionConfig[];
  /** Names the model of a session whose options are not read yet. */
  summaryModel: string;
  /** Who can take the session over, from `resolveSwitchAgentTargets`. */
  targets: ReadonlyArray<SwitchAgentTarget>;
  agentOptions: ReadonlyArray<AgentStartOptions>;
  now: number;
}

interface SourceModel {
  value: string;
  modelId: string;
  canonicalId: string;
}

/** Names that say no model, since they may stand for another one tomorrow. */
const MODEL_ALIASES: string[] = ['default', 'auto'];

/** A context tag, an effort and a snapshot date. `-max` stays, as it names a tier: `qwen-max`. */
const MODEL_ID_SUFFIXES: RegExp[] = [
  /\[[^\]]*\]$/,
  /\/(?:minimal|low|medium|high|xhigh|extra-high|max|none)$/,
  /-(?:minimal|low|medium|high|xhigh|extra-high)$/,
  /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/,
];

/** The levels agents name alike, from least to most, as in the desktop's `src/shared/effort.ts`. */
const EFFORT_ORDER: string[] = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/** A model id as two accounts of one harness can compare it, empty for an alias like `default`. */
function canonicalModelId(raw: string | undefined): string {
  let id = (raw ?? '').trim().toLowerCase();
  for (let pass = 0; pass < MODEL_ID_SUFFIXES.length; pass++) {
    for (const suffix of MODEL_ID_SUFFIXES) {
      id = id.replace(suffix, '').trim();
    }
  }
  return MODEL_ALIASES.includes(id) ? '' : id;
}

function isModelSelect(option: SessionConfig): boolean {
  return option.category === 'model' && !isBooleanOption(option);
}

/** The model the stopped session runs; null for one known only by an alias. */
function sourceModel(config: SessionConfig[], summaryModel: string): SourceModel | null {
  const option = config.find(isModelSelect);
  const chosen = typeof option?.value === 'string' ? option.value.trim() : '';
  const value = chosen.length > 0 ? chosen : summaryModel.trim();
  const lower = value.toLowerCase();
  const choices: ConfigChoice[] = option?.choices ?? [];
  const choice = choices.find((item: ConfigChoice): boolean => item.value === value)
    ?? choices.find((item: ConfigChoice): boolean => item.modelId === value)
    ?? choices.find((item: ConfigChoice): boolean =>
      item.value.toLowerCase() === lower || item.modelId?.toLowerCase() === lower);
  const modelId = (choice?.modelId ?? value).trim();
  const canonicalId = canonicalModelId(modelId) || canonicalModelId(value);
  if (canonicalId.length === 0) return null;
  return { value: lower, modelId: modelId.toLowerCase(), canonicalId };
}

/** The value of `option` that is the same model as `source`, an alias only when nothing else is. */
function matchingModel(option: SessionConfig, source: SourceModel): string | null {
  if (option.choices.length === 0) {
    const only = typeof option.value === 'string' ? option.value.trim() : '';
    return canonicalModelId(only) === source.canonicalId ? only : null;
  }
  const same = option.choices.filter((choice: ConfigChoice): boolean =>
    (canonicalModelId(choice.modelId) || canonicalModelId(choice.value)) === source.canonicalId);
  const named = same.filter((choice: ConfigChoice): boolean =>
    !MODEL_ALIASES.includes(choice.value.trim().toLowerCase()));
  const match: ConfigChoice | undefined =
    named.find((choice: ConfigChoice): boolean => choice.value.toLowerCase() === source.value)
    ?? named.find((choice: ConfigChoice): boolean => choice.modelId?.toLowerCase() === source.modelId)
    ?? named[0]
    ?? same[0];
  return match?.value ?? null;
}

/** The level of `option` that `wanted` carries to: itself, or the highest offered one below it. */
function carriedEffort(option: SessionConfig, wanted: string): string | null {
  if (optionTakes(option, wanted)) return wanted;
  const rank = EFFORT_ORDER.indexOf(wanted);
  let best = -1;
  for (const choice of option.choices) {
    const at = EFFORT_ORDER.indexOf(choice.value);
    if (at < rank && at > best) best = at;
  }
  return best < 0 ? null : EFFORT_ORDER[best];
}

/** What the account starts with: the model, the effort kept or lowered to one it has, and the mode. */
function carriedOptions(
  config: SessionConfig[],
  start: AgentStartOptions,
  modelOptionId: string,
  model: string,
): Record<string, string | boolean> {
  const options: Record<string, string | boolean> = {};
  options[modelOptionId] = model;
  const effort = config.find((option: SessionConfig): boolean => option.category === 'thought_level')?.value;
  const levels = effortOptionForModel(start.config, start.levels, start.noLevels, model);
  if (typeof effort === 'string' && levels !== undefined) {
    const level = carriedEffort(levels, effort);
    if (level !== null) options[levels.id] = level;
  }
  const mode = config.find((option: SessionConfig): boolean => option.category === 'mode')?.value;
  const modes = start.config.find((option: SessionConfig): boolean => option.category === 'mode');
  if (mode !== undefined && modes !== undefined && optionTakes(modes, mode)) options[modes.id] = mode;
  return options;
}

function quotaLeft(limits: UsageLimitsWindow[]): number | null {
  let used: number | null = null;
  for (const limit of limits) {
    if (limit.extraUsage === true || typeof limit.usedPercent !== 'number') continue;
    if (used === null || limit.usedPercent > used) used = limit.usedPercent;
  }
  return used === null ? null : Math.min(100, Math.max(0, Math.round(100 - used)));
}

/** The account with the most quota left for the session's model, the first of those that tie. */
export function resolveLimitBackupAccount(input: ResolveLimitBackupInput): LimitBackupAccount | null {
  const source = sourceModel(input.config, input.summaryModel);
  if (source === null) return null;
  const harness = harnessIdOf(input.currentAgentId);
  let best: LimitBackupAccount | null = null;
  for (const target of input.targets) {
    // The retry goes through the account's own sign-in, never through the user's model API.
    if (!target.official || harnessIdOf(target.agentId) !== harness) continue;
    const start = input.agentOptions.find((item: AgentStartOptions): boolean => item.agentId === target.agentId);
    const option = start?.config.find(isModelSelect);
    if (start === undefined || option === undefined) continue;
    const model = matchingModel(option, source);
    if (model === null) continue;
    const reading = usageLimitsForAgent(input.hosts, input.hostId, target.agentId);
    const limits = usageLimitsHolding(reading.limits, toModelOption(option, model))
      .filter((limit: UsageLimitsWindow): boolean => (limit.resetsAt ?? Number.POSITIVE_INFINITY) > input.now);
    if (limits.some((limit: UsageLimitsWindow): boolean => isActiveReachedLimit(limit, input.now))) continue;
    const remainingPercent = quotaLeft(limits);
    if (best !== null && (remainingPercent ?? -1) <= (best.remainingPercent ?? -1)) continue;
    best = {
      agentId: target.agentId,
      name: target.name,
      options: carriedOptions(input.config, start, option.id, model),
      remainingPercent,
    };
  }
  return best;
}
