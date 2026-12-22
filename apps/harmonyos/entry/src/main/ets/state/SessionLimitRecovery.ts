// Session-level plan-limit notice and composer gauge resolution for HarmonyOS,
// bridging @yuyu/kit failure recovery rules with UsageLimitsModel readings.
// Mirrors Desktop (`resolveLimitReachedNotice`), iOS (`RateLimitCard.resolve`),
// and Android (`resolveComposerTightestLimitWindow`).

import {
  isBooleanOption,
  isQuotaTurnLimit,
  isShortRateLimitFailure,
  isWorktreeGone,
  isWorktreeUnreadable,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotWorkBackup,
  SessionConfig,
  SessionProviderView,
  SessionSummary,
  SessionThread,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { AgentStartOptions } from './BotProtocol';
import type {
  UsageLimitsCardWindow,
  UsageLimitsHost,
  UsageLimitsModelOption,
  UsageLimitsModelOptionChoice,
  UsageLimitsWindow,
} from './UsageLimitsModel';
import { usageLimitsForAgent, usageLimitsHolding, usageLimitsTightest } from './UsageLimitsModel';

export interface ResolvedSessionLimitNotice {
  source: 'live' | 'last_turn';
  limit: UsageLimitsWindow;
  account: string;
  continuesAt: number | null;
}

export interface ResolveSessionLimitInput {
  hosts: UsageLimitsHost[];
  summary: SessionSummary | undefined;
  thread: SessionThread | undefined;
  online: boolean;
  hasPendingSwitch: boolean;
  effectiveProvider: SessionProviderView | null;
  now?: number;
}

function firstNonEmpty(a?: string | null, b?: string | null, c?: string | null): string {
  const candidates: (string | null | undefined)[] = [a, b, c];
  for (let i = 0; i < candidates.length; i++) {
    const value = candidates[i];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return '';
}

function validFutureTime(at: number | null | undefined, now: number): number | null {
  return typeof at === 'number' && Number.isFinite(at) && at > now ? at : null;
}

export function toModelOption(opt: SessionConfig, overrideValue?: string): UsageLimitsModelOption {
  const choices: UsageLimitsModelOptionChoice[] = [];
  const rawChoices = opt.choices ?? [];
  for (let i = 0; i < rawChoices.length; i++) {
    choices.push({
      value: rawChoices[i].value,
      name: rawChoices[i].name,
      description: rawChoices[i].description,
      modelId: rawChoices[i].modelId,
    });
  }
  return {
    value: overrideValue !== undefined ? overrideValue : opt.value,
    choices,
  };
}

function activeModelOption(
  summary: SessionSummary,
  thread: SessionThread | undefined,
): UsageLimitsModelOption | undefined {
  const config: SessionConfig[] = thread?.config ?? [];
  for (let i = 0; i < config.length; i++) {
    const opt = config[i];
    if (opt.category === 'model' && !isBooleanOption(opt)) {
      return toModelOption(opt);
    }
  }
  if (summary.model.length > 0) {
    const choice: UsageLimitsModelOptionChoice = { value: summary.model, name: summary.model };
    return { value: summary.model, choices: [choice] };
  }
  return undefined;
}

function isIdleForLimitCard(summary: SessionSummary, thread: SessionThread | undefined): boolean {
  const status = thread?.status ?? summary.status;
  if (status === undefined) return summary.phase !== 'running';
  if (status === 'ready' || status === 'closed') return true;
  return status === 'running' && thread?.waitingBackground === true;
}

export function isActiveReachedLimit(limit: UsageLimitsWindow, now: number): boolean {
  if (limit.extraUsage === true) return false;
  if (limit.resetsAt !== undefined && limit.resetsAt !== null) {
    if (!Number.isFinite(limit.resetsAt) || limit.resetsAt <= now) return false;
  }
  const used = limit.usedPercent !== undefined && limit.usedPercent !== null
    ? Math.round(limit.usedPercent)
    : -1;
  return limit.state === 'reached' || used >= 100;
}

/**
 * Resolves the exhausted plan-limit card for a session:
 * - Prefers live `UsageLimitsWindow` readings holding the active model.
 * - Falls back to `summary.lastTurn.limit` when the turn stopped on quota exhaustion (including
 *   quota pools without live readings or reset times), while rejecting short-term rate limits.
 */
export function resolveSessionLimitNotice(
  input: ResolveSessionLimitInput,
): ResolvedSessionLimitNotice | null {
  const now = input.now ?? Date.now();
  const summary = input.summary;
  if (!input.online || summary === undefined) return null;
  if (summary.archivedAt !== undefined || input.hasPendingSwitch) return null;
  if (isWorktreeGone(summary.worktree) || isWorktreeUnreadable(summary.worktree)) return null;
  if (input.thread?.heldOutside === true) return null;
  const origin = input.thread?.origin ?? summary.origin;
  if (origin === 'subagent' || origin === 'bot_work') return null;
  if (!isIdleForLimitCard(summary, input.thread)) return null;
  if (input.effectiveProvider !== null) return null;

  const activeAgentId = input.thread?.agentId || summary.agentId;
  const reading = usageLimitsForAgent(input.hosts, summary.hostId, activeAgentId);
  const modelOpt = activeModelOption(summary, input.thread);
  const modelLiveLimits = usageLimitsHolding(reading.limits, modelOpt);

  const sameAgent = summary.agentId === activeAgentId;
  const lastTurn = sameAgent ? summary.lastTurn : undefined;
  const continuesAt = isQuotaTurnLimit(lastTurn)
    ? validFutureTime(lastTurn?.continuesAt, now)
    : null;

  let liveBest: UsageLimitsWindow | null = null;
  for (let i = 0; i < modelLiveLimits.length; i++) {
    const candidate = modelLiveLimits[i];
    if (!isActiveReachedLimit(candidate, now)) continue;
    const candidateResets = candidate.resetsAt ?? Number.POSITIVE_INFINITY;
    const bestResets = liveBest !== null ? (liveBest.resetsAt ?? Number.POSITIVE_INFINITY) : -1;
    if (liveBest === null || candidateResets > bestResets) {
      liveBest = candidate;
    }
  }
  if (liveBest !== null) {
    return {
      source: 'live',
      limit: liveBest,
      account: firstNonEmpty(reading.agent?.account?.label, summary.agentName),
      continuesAt,
    };
  }

  if (lastTurn === undefined || !isQuotaTurnLimit(lastTurn) || lastTurn.limit === undefined) {
    return null;
  }
  const turnLimit = lastTurn.limit;
  if (turnLimit.resetsAt !== undefined && (!Number.isFinite(turnLimit.resetsAt) || turnLimit.resetsAt <= now)) {
    return null;
  }

  const synthetic: UsageLimitsWindow = {
    window: turnLimit.window,
    label: turnLimit.label,
    usedPercent: 100,
    resetsAt: turnLimit.resetsAt ?? null,
    state: 'reached',
    observedAt: lastTurn.endedAt,
  };
  if (usageLimitsHolding([synthetic], modelOpt).length === 0) return null;

  for (let i = 0; i < reading.limits.length; i++) {
    const live = reading.limits[i];
    if (live.window === turnLimit.window && live.extraUsage === true &&
      (live.resetsAt === undefined || live.resetsAt === null || live.resetsAt > now)) {
      return null;
    }
  }

  let latestObservedAt: number | null = null;
  for (let i = 0; i < modelLiveLimits.length; i++) {
    const obs = modelLiveLimits[i].observedAt;
    if (latestObservedAt === null || obs > latestObservedAt) {
      latestObservedAt = obs;
    }
  }
  if (latestObservedAt !== null && latestObservedAt > lastTurn.endedAt) {
    return null;
  }

  return {
    source: 'last_turn',
    limit: synthetic,
    account: firstNonEmpty(reading.agent?.account?.label, turnLimit.account, summary.agentName),
    continuesAt,
  };
}

/**
 * Resolves the tightest composer limit window, falling back to a quota-stopped `lastTurn`
 * while never showing exhausted quota for short-term rate limits or custom providers.
 */
export function resolveComposerTightestLimit(
  input: ResolveSessionLimitInput,
): UsageLimitsCardWindow | null {
  const now = input.now ?? Date.now();
  const summary = input.summary;
  if (!input.online || summary === undefined) return null;
  if (input.effectiveProvider !== null || input.hasPendingSwitch || isWorktreeGone(summary.worktree)) {
    return null;
  }
  const activeAgentId = input.thread?.agentId || summary.agentId;
  const reading = usageLimitsForAgent(input.hosts, summary.hostId, activeAgentId);
  const modelOpt = activeModelOption(summary, input.thread);
  const liveFiltered = usageLimitsHolding(reading.limits, modelOpt)
    .filter((w: UsageLimitsWindow): boolean => w.extraUsage !== true);
  const live = usageLimitsTightest(liveFiltered, now);
  if (live !== null && live.reached) return live;
  if (summary.agentId === activeAgentId && isShortRateLimitFailure(summary.lastTurn)) {
    return live;
  }
  const notice = resolveSessionLimitNotice(input);
  if (notice !== null && notice.source === 'last_turn') {
    return {
      limit: notice.limit,
      percent: 100,
      reached: true,
      level: 'bad',
    };
  }
  return live;
}

/**
 * Verifies a host-suggested backup account is not itself currently exhausted on its target model.
 * Mirrors iOS `SessionModel.botWorkBackup` and Android `BotWorkRetry.kt`.
 */
export function isBackupAccountAvailable(
  hosts: UsageLimitsHost[],
  hostId: string,
  backup: BotWorkBackup | null | undefined,
  agentOptions: ReadonlyArray<AgentStartOptions>,
  now: number = Date.now(),
): boolean {
  if (backup === undefined || backup === null) return false;
  const reading = usageLimitsForAgent(hosts, hostId, backup.agentId);
  if (reading.limits.length === 0) return true;

  let modelOpt: UsageLimitsModelOption | undefined = undefined;
  let startOpt: AgentStartOptions | undefined = undefined;
  for (let i = 0; i < agentOptions.length; i++) {
    if (agentOptions[i].agentId === backup.agentId) {
      startOpt = agentOptions[i];
      break;
    }
  }
  if (startOpt !== undefined) {
    for (let i = 0; i < startOpt.config.length; i++) {
      const opt = startOpt.config[i];
      if (opt.category === 'model' && !isBooleanOption(opt)) {
        const overrideVal = backup.options[opt.id];
        if (typeof overrideVal === 'string' && overrideVal.length > 0) {
          modelOpt = toModelOption(opt, overrideVal);
        } else {
          modelOpt = toModelOption(opt);
        }
        break;
      }
    }
  }
  if (modelOpt === undefined) {
    const rawModel = backup.options['model'];
    if (typeof rawModel === 'string' && rawModel.length > 0) {
      modelOpt = { value: rawModel, choices: [{ value: rawModel, name: rawModel }] };
    }
  }

  const holding = usageLimitsHolding(reading.limits, modelOpt);
  for (let i = 0; i < holding.length; i++) {
    if (isActiveReachedLimit(holding[i], now)) return false;
  }
  return true;
}
