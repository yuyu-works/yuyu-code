import type { LastTurn } from './agent-host'
import type { AgentId } from './agents'

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
export const AT_LIMIT_MODES = ['wait', 'stop'] as const
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { harnessOf, isAgentId, type AgentId } from './agents'
import type { AgentState, AgentStatus, LastTurn, PlanLimit } from './agent-host'
import { carriedLevel } from './effort'
import {
  findMatchingModelChoice,
  normalizeCanonicalModelId,
  resolveSourceModelIdentity,
  type MatchedModelChoice,
  type SourceModelIdentity,
} from './limit-account-fallback'
import {
  effectiveModeOf,
  FULL_ACCESS_RANK,
  isRankedHarness,
  modeOptionIdFor,
  permissionModeRank,
  resolveInheritedParentMode,
  type ModeRank,
} from './permission-modes'
import {
  compareReachedLimits,
  isLimitExhausted,
  limitsHoldingModel,
  modelOptionForValue,
} from './plan-limits'
import { isConfigValue, type ConfigOption } from './thread'

export const AT_LIMIT_MODES = ['wait', 'swap', 'stop'] as const
=======
import { harnessOf, isAgentId, isFullAccessMode, type AgentId } from './agents'
import type { AgentState, AgentStatus, LastTurn, PlanLimit } from './agent-host'
import { carriedLevel } from './effort'
import {
  findMatchingModelChoice,
  normalizeCanonicalModelId,
  resolveSourceModelIdentity,
  type MatchedModelChoice,
  type SourceModelIdentity,
} from './limit-account-fallback'
import {
  effectiveModeOf,
  FULL_ACCESS_RANK,
  isPlanMode,
  isRankedHarness,
  isSafeUnrankedModeValue,
  modeOptionIdFor,
  permissionModeRank,
  resolveInheritedParentMode,
  safeUnrankedModeValue,
  widestAllowedRankedMode,
  type ModeRank,
} from './permission-modes'
import {
  compareReachedLimits,
  isLimitExhausted,
  limitsHoldingModel,
  modelOptionForValue,
} from './plan-limits'
import { isConfigValue, type ConfigOption } from './thread'

export const AT_LIMIT_MODES = ['wait', 'swap', 'stop'] as const
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
export type AtLimitMode = (typeof AT_LIMIT_MODES)[number]

export interface AtLimitRule {
  mode: AtLimitMode
}

export type AtLimitSettings = Partial<Record<AgentId, AtLimitRule>>

export function isAtLimitMode(value: unknown): value is AtLimitMode {
  return value === 'wait' || value === 'stop'
}

export function isLimitRule(rule: unknown): rule is AtLimitRule {
  return (
    typeof rule === 'object' &&
    rule !== null &&
    Object.keys(rule).length === 1 &&
    'mode' in rule &&
    isAtLimitMode(rule.mode)
  )
}

export function resolveAtLimitRule(input: {
  agentId: AgentId
  atLimit?: AtLimitSettings
  continueAfterLimit?: boolean
}): AtLimitRule {
  return (
    input.atLimit?.[input.agentId] ?? { mode: input.continueAfterLimit === false ? 'stop' : 'wait' }
  )
}

/** Retry interval when a quota-exhausted agent reports neither a limit reset nor a future retryAt. */
export const AT_LIMIT_FALLBACK_WAIT_MS = 30 * 60 * 1000

/** The current session may already have a pending timer, even without a published reset. */
export function chooseAtLimitWait(input: {
  currentAgentId: AgentId
  rule: AtLimitRule
  current?: { disabled?: boolean }
  currentLimitResetsAt?: number | null
  currentRetryAt?: number | null
  plannedAt?: number | null
  forceWait?: boolean
  now: number
}): {
  agentId: AgentId
  resetsAt: number
  source: 'limit' | 'retry_at' | 'planned' | 'fallback_30m'
} | null {
  if (input.current?.disabled || (!input.forceWait && input.rule.mode === 'stop')) return null
  const {
    currentAgentId: agentId,
    currentLimitResetsAt: reset,
    currentRetryAt: retry,
    plannedAt,
    now,
  } = input
  if (reset && reset > now) return { agentId, resetsAt: reset, source: 'limit' }
  if (retry && retry > now) return { agentId, resetsAt: retry, source: 'retry_at' }
  if (plannedAt && plannedAt > now) return { agentId, resetsAt: plannedAt, source: 'planned' }
  return { agentId, resetsAt: now + AT_LIMIT_FALLBACK_WAIT_MS, source: 'fallback_30m' }
}

/** Whether `lastTurn` represents a quota-exhausted stop (never billing, auth, or other errors). */
export function isQuotaLimitLastTurn<T extends Pick<LastTurn, 'reason' | 'failureReason'>>(
  lastTurn: T | null | undefined,
): lastTurn is T {
  if (!lastTurn) return false
  if (lastTurn.reason === 'limit') return true
  return lastTurn.reason === 'failed' && lastTurn.failureReason === 'usage_limit'
}
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc

/**
 * Resolves the effective at-limit rule for `agentId`: its own rule when configured, otherwise
 * falling back to the legacy `autoSwitchAccountOnLimit` and `continueAfterLimit` toggles.
 */
export function resolveAtLimitRule(input: {
  agentId: AgentId
  atLimit?: AtLimitSettings | null
  continueAfterLimit?: boolean
  autoSwitchAccountOnLimit?: boolean
  /** Known agents in the user's display order. */
  agentOrder: readonly AgentId[]
}): ResolvedAtLimitRule {
  const own = input.atLimit?.[input.agentId]
  if (own && isAtLimitMode(own.mode)) {
    const seen = new Set<AgentId>([input.agentId])
    const to: AtLimitStep[] = []
    for (const step of Array.isArray(own.to) ? own.to : []) {
      if (!step || !isAgentId(step.agent) || seen.has(step.agent)) continue
      seen.add(step.agent)
      to.push({
        agent: step.agent,
        ...(typeof step.model === 'string' && step.model.trim()
          ? { model: step.model.trim() }
          : {}),
        ...(typeof step.effort === 'string' && step.effort.trim()
          ? { effort: step.effort.trim() }
          : {}),
      })
    }
    return {
      mode: own.mode,
      to,
      waitWhenAllExhausted: own.mode !== 'stop',
      legacy: false,
    }
  }

  if (input.autoSwitchAccountOnLimit === true) {
    const harness = harnessOf(input.agentId)
    const peers: AgentId[] = []
    const seen = new Set<AgentId>([input.agentId])
    for (const id of input.agentOrder) {
      if (seen.has(id) || harnessOf(id) !== harness) continue
      seen.add(id)
      peers.push(id)
    }
    if (peers.length > 0) {
      return {
        mode: 'swap',
        to: peers.map((agent) => ({ agent })),
        waitWhenAllExhausted: input.continueAfterLimit !== false,
        legacy: true,
      }
    }
  }

  if (input.continueAfterLimit === false) {
    return {
      mode: 'stop',
      to: [],
      waitWhenAllExhausted: false,
      legacy: true,
    }
  }

  return {
    mode: 'wait',
    to: [],
    waitWhenAllExhausted: true,
    legacy: true,
  }
}

/**
 * Computes the initial steps when the user switches an agent to `'swap'` with no steps arranged:
 * other accounts of the same harness in order, else the first other agent with its default model.
 */
export function defaultAtLimitSteps(input: {
  agentId: AgentId
  candidates: readonly { id: AgentId; defaultModel?: string | null }[]
}): AtLimitStep[] {
  const harness = harnessOf(input.agentId)
  const others = input.candidates.filter((c) => c.id !== input.agentId)
  const kin = others.filter((c) => harnessOf(c.id) === harness)
  if (kin.length > 0) {
    return kin.map((c) => ({ agent: c.id }))
  }
  const first = others[0]
  if (!first) return []
  const model = first.defaultModel?.trim()
  return [{ agent: first.id, ...(model ? { model } : {}) }]
}

/** Returns `[home, ...steps]` in evaluation order without duplicate agents. */
export function atLimitChain(home: SessionHome, rule: ResolvedAtLimitRule): AtLimitChainStep[] {
  const chain: AtLimitChainStep[] = [
    {
      agent: home.agentId,
      isHome: true,
      ...(home.model ? { model: home.model } : {}),
      ...(home.effort ? { effort: home.effort } : {}),
    },
  ]
  if (rule.mode !== 'swap') return chain
  const seen = new Set<AgentId>([home.agentId])
  for (const step of rule.to) {
    if (seen.has(step.agent)) continue
    seen.add(step.agent)
    chain.push({
      agent: step.agent,
      isHome: false,
      ...(step.model ? { model: step.model } : {}),
      ...(step.effort ? { effort: step.effort } : {}),
    })
  }
  return chain
}

function modelOptionOf(config: readonly ConfigOption[] | undefined): ConfigOption | undefined {
  return config?.find((option) => option.category === 'model' && option.type === 'select')
}

function matchExplicitModel(
  targetModelOption: ConfigOption | undefined,
  wantedModel: string,
): MatchedModelChoice | null {
  const trimmed = wantedModel.trim()
  if (!trimmed) return null
  if (!targetModelOption) {
    return {
      optionId: 'model',
      value: trimmed,
      modelId: trimmed,
      name: trimmed,
    }
  }
  const choices = targetModelOption.choices ?? []
  if (choices.length === 0) {
    const raw = typeof targetModelOption.value === 'string' ? targetModelOption.value.trim() : ''
    if (!raw) {
      return {
        optionId: targetModelOption.id,
        value: trimmed,
        modelId: trimmed,
        name: trimmed,
      }
    }
    const lower = trimmed.toLowerCase()
    if (
      raw.toLowerCase() === lower ||
      (normalizeCanonicalModelId(raw) !== '' &&
        normalizeCanonicalModelId(raw) === normalizeCanonicalModelId(trimmed))
    ) {
      return {
        optionId: targetModelOption.id,
        value: raw,
        modelId: raw,
        name: raw,
      }
    }
    return null
  }

  const lower = trimmed.toLowerCase()
  const exact =
    choices.find((c) => c.value === trimmed) ??
    choices.find((c) => c.modelId === trimmed) ??
    choices.find((c) => c.value.toLowerCase() === lower || c.modelId?.toLowerCase() === lower)
  if (exact) {
    return {
      optionId: targetModelOption.id,
      value: exact.value,
      modelId: exact.modelId ?? exact.value,
      name: exact.name?.trim() || exact.modelId || exact.value,
    }
  }

  const canonicalId = normalizeCanonicalModelId(trimmed)
  if (!canonicalId) return null
  const identity: SourceModelIdentity = {
    rawValue: trimmed,
    resolvedModelId: trimmed,
    canonicalId,
    displayName: trimmed,
  }
  return findMatchingModelChoice(targetModelOption, identity)
}

function resolveStepModel(
  step: AtLimitChainStep,
  home: SessionHome,
  homeSource: SourceModelIdentity | null,
  candidate: AtLimitCandidate,
): { matched: MatchedModelChoice | null; unavailable: boolean } {
  const targetModelOption = modelOptionOf(candidate.config)
  const sameHarness = harnessOf(step.agent) === harnessOf(home.agentId)

  if (step.isHome) {
    const wanted = home.model?.trim()
    if (!wanted) {
      const value =
        typeof targetModelOption?.value === 'string' && targetModelOption.value.trim()
          ? targetModelOption.value.trim()
          : null
      if (!value) return { matched: null, unavailable: false }
      const choice = targetModelOption?.choices?.find((c) => c.value === value)
      return {
        matched: {
          optionId: targetModelOption!.id,
          value,
          modelId: choice?.modelId ?? value,
          name: choice?.name?.trim() || choice?.modelId || value,
        },
        unavailable: false,
      }
    }
    const matched = matchExplicitModel(targetModelOption, wanted)
    return { matched, unavailable: matched === null }
  }

  if (step.model) {
    const matched = matchExplicitModel(targetModelOption, step.model)
    return { matched, unavailable: matched === null }
  }

  if (!sameHarness) {
    return { matched: null, unavailable: true }
  }

  if (!homeSource) {
    return { matched: null, unavailable: true }
  }
  const matched = findMatchingModelChoice(targetModelOption, homeSource)
  return { matched, unavailable: matched === null }
}

function candidateBlockReason(candidate: AtLimitCandidate | undefined): AtLimitSkipReason | null {
  if (!candidate || candidate.registered === false) return 'missing'
  if (
    candidate.disabled ||
    candidate.officialDisabled ||
    candidate.hidden ||
    candidate.uninstalled
  ) {
    return 'disabled'
  }
  if (candidate.signIn === 'required' || candidate.credentialExpired === true) {
    return 'signed_out'
  }
  if (
    candidate.startable === false ||
    (candidate.state !== 'ready' && candidate.state !== 'available')
  ) {
    return 'unavailable'
  }
  return null
}

/** Whether an agent could take a session over at `now` with the model it is set to. */
export function canTakeOverNow(candidate: AtLimitCandidate, now: number): boolean {
  return (
    candidateBlockReason(candidate) === null &&
    candidateExhaustedLimits(candidate.limits, modelOptionOf(candidate.config), now).length === 0
  )
}

/** Exhausted active plan limits holding `modelOption` at `now`, latest-resetting first. */
export function candidateExhaustedLimits(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): PlanLimit[] {
  if (!limits || limits.length === 0) return []
  return limitsHoldingModel(limits, modelOption)
    .filter((limit) => isLimitExhausted(limit, now))
    .sort(compareReachedLimits)
}

/** Latest future reset timestamp among exhausted limits for `modelOption`, or null if unknown/ok. */
export function candidateExhaustedResetAt(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): { exhausted: boolean; resetsAt: number | null } {
  const reached = candidateExhaustedLimits(limits, modelOption, now)
  if (reached.length === 0) return { exhausted: false, resetsAt: null }
  let latest: number | null = null
  for (const limit of reached) {
    if (limit.resetsAt !== null && Number.isFinite(limit.resetsAt) && limit.resetsAt > now) {
      if (latest === null || limit.resetsAt > latest) latest = limit.resetsAt
    }
  }
  return { exhausted: true, resetsAt: latest }
}

/** Tightest remaining quota percentage across active non-extra-usage limits for `modelOption`. */
export function candidateRemainingPercent(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): number | null {
  if (!limits || limits.length === 0) return null
  const relevant = limitsHoldingModel(limits, modelOption).filter(
    (limit) => limit.resetsAt === null || (Number.isFinite(limit.resetsAt) && limit.resetsAt > now),
  )
  let maxUsed: number | null = null
  for (const limit of relevant) {
    if (limit.extraUsage) continue
    if (limit.usedPercent !== null && Number.isFinite(limit.usedPercent)) {
      if (maxUsed === null || limit.usedPercent > maxUsed) maxUsed = limit.usedPercent
    }
  }
  if (maxUsed === null) return null
  return Math.max(0, Math.min(100, Math.round(100 - maxUsed)))
}

/**
 * Home's config with the mode the session had there. While another agent has the session,
 * `homeConfig` holds that agent's defaults for new sessions, whose mode is not the session's.
 */
function homeModeConfigOf(
  home: SessionHome,
  homeConfig: readonly ConfigOption[] | undefined,
  homeIsCurrent: boolean,
): readonly ConfigOption[] | undefined {
  const { mode } = home
  const effective = homeConfig ? effectiveModeOf(home.agentId, homeConfig) : null
  if (!mode || (effective && (homeIsCurrent || effective.value === mode))) return homeConfig
  if (homeConfig && effective) {
    return homeConfig.map((option) => {
      if (option.id !== effective.optionId) return option
      const own: ConfigOption = { ...option, value: mode }
      delete own.pending
      return own
    })
  }
  const optionId = modeOptionIdFor(home.agentId) ?? 'mode'
  const synthetic: ConfigOption = {
    id: optionId,
    name: 'Mode',
    category: 'mode',
    type: 'select',
    value: mode,
    choices: [{ value: mode, name: mode }],
  }
  return homeConfig ? [...homeConfig, synthetic] : [synthetic]
}

function effectiveRankOf(
  agentId: AgentId,
  config: readonly ConfigOption[] | undefined,
  fallbackMode?: string | null,
): ModeRank | undefined {
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness)) return undefined
  const mode = config ? effectiveModeOf(agentId, config) : null
  if (mode) {
    if (mode.planning) return 1
    return permissionModeRank(harness, mode.value) ?? 1
  }
  if (fallbackMode) {
    if (fallbackMode === 'plan') return 1
    return permissionModeRank(harness, fallbackMode) ?? 1
  }
  return undefined
}

function buildStepChoice(input: {
  step: AtLimitChainStep
  home: SessionHome
  homeConfig?: readonly ConfigOption[]
  currentAgentId: AgentId
  currentConfig?: readonly ConfigOption[]
  candidate: AtLimitCandidate
  matchedModel: MatchedModelChoice | null
  remainingPercent: number | null
  allowFullAccess?: (agentId: AgentId) => boolean
}): AtLimitTakeoverChoice {
  const { step, home, candidate, matchedModel } = input
  const options: Record<string, string | boolean> = {}

  if (matchedModel) {
    options[matchedModel.optionId] = matchedModel.value
  }

  let effortOptionId: string | null = null
  let effortValue: string | null = null
  const targetEffort =
    (matchedModel ? candidate.levels?.[matchedModel.value] : undefined) ??
    candidate.config?.find((o) => o.category === 'thought_level')
  const wantedEffort = step.isHome ? (home.effort ?? null) : (step.effort ?? home.effort ?? null)
  if (wantedEffort && targetEffort) {
    if (isConfigValue(targetEffort, wantedEffort)) {
      effortOptionId = targetEffort.id
      effortValue = wantedEffort
      options[targetEffort.id] = wantedEffort
    } else {
      const carried = carriedLevel(targetEffort, wantedEffort)
      if (carried !== null) {
        effortOptionId = targetEffort.id
        effortValue = carried
        options[targetEffort.id] = carried
      }
    }
  } else if (wantedEffort && step.effort && !targetEffort) {
    effortValue = wantedEffort
  }

  const homeModeConfig = homeModeConfigOf(
    home,
    input.homeConfig,
    input.currentAgentId === home.agentId,
  )
  const homeRank = effectiveRankOf(home.agentId, homeModeConfig, home.mode)
  const currentRank =
    input.currentAgentId !== home.agentId
      ? effectiveRankOf(input.currentAgentId, input.currentConfig)
      : undefined
  const maxRank: ModeRank | undefined =
    homeRank !== undefined && currentRank !== undefined
      ? (Math.min(homeRank, currentRank) as ModeRank)
      : (homeRank ?? currentRank)

  const allowFull =
    (input.allowFullAccess ? input.allowFullAccess(step.agent) : true) &&
    (maxRank === undefined || maxRank >= FULL_ACCESS_RANK)

  let modeOptionId: string | null = null
  let modeValue: string | null = null
  if (homeModeConfig) {
    const inherited = resolveInheritedParentMode({
      parentAgentId: home.agentId,
      parentConfig: homeModeConfig,
      targetAgentId: step.agent,
      targetConfig: candidate.config,
      allowFullAccess: allowFull,
    })
    if (inherited) {
      modeOptionId = inherited.optionId
      modeValue = inherited.value
      options[inherited.optionId] = inherited.value
    }
  }

  return {
    agentId: step.agent,
    name: candidate.name,
    isHome: step.isHome,
    modelOptionId: matchedModel?.optionId ?? null,
    modelValue: matchedModel?.value ?? null,
    modelName: matchedModel?.name ?? null,
    effortOptionId,
    effortValue,
    modeOptionId,
    modeValue,
    ...(maxRank !== undefined ? { maxRank } : {}),
    remainingPercent: input.remainingPercent,
    options,
  }
}

export interface ChooseAtLimitTakeoverInput {
  home: SessionHome
  currentAgentId: AgentId
  rule: ResolvedAtLimitRule
  /** Config options of the home agent (or current session when still on home). */
  homeConfig?: readonly ConfigOption[]
  /** Live config options of the current session, if different from home. */
  currentConfig?: readonly ConfigOption[]
  candidates: readonly AtLimitCandidate[]
  now: number
  /** Agents already tried in this exhaustion round (each agent is tried at most once). */
  excludeAgentIds?: ReadonlySet<AgentId>
  allowFullAccess?: (agentId: AgentId) => boolean
}

/**
 * Evaluates `[home, ...steps]` in order and returns the first usable takeover target other than
 * `currentAgentId`, along with every earlier step that was skipped and why.
 */
export function chooseAtLimitTakeover(input: ChooseAtLimitTakeoverInput): AtLimitTakeoverResult {
  if (input.rule.mode !== 'swap') return { target: null, skipped: [] }

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const chain = atLimitChain(input.home, input.rule)
  const skipped: AtLimitSkippedStep[] = []

  for (const step of chain) {
    if (step.agent === input.currentAgentId) continue
    const candidate = byId.get(step.agent)

    if (input.excludeAgentIds?.has(step.agent)) {
      skipped.push({
        agentId: step.agent,
        ...(candidate?.name ? { agentName: candidate.name } : {}),
        reason: 'tried',
      })
      continue
    }

    const blocked = candidateBlockReason(candidate)
    if (blocked !== null || !candidate) {
      skipped.push({
        agentId: step.agent,
        ...(candidate?.name ? { agentName: candidate.name } : {}),
        reason: blocked ?? 'missing',
      })
      continue
    }

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable) {
      skipped.push({
        agentId: step.agent,
        agentName: candidate.name,
        reason: 'model_unavailable',
      })
      continue
    }

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)
    if (quota.exhausted) {
      skipped.push({
        agentId: step.agent,
        agentName: candidate.name,
        reason: 'exhausted',
        resetsAt: quota.resetsAt,
      })
      continue
    }

    const remainingPercent = candidateRemainingPercent(candidate.limits, modelForLimits, input.now)
    const target = buildStepChoice({
      step,
      home: input.home,
      homeConfig: input.homeConfig,
      currentAgentId: input.currentAgentId,
      currentConfig: input.currentConfig,
      candidate,
      matchedModel: matched,
      remainingPercent,
      allowFullAccess: input.allowFullAccess,
    })
    return { target, skipped }
  }

  return { target: null, skipped }
}

/**
 * Returns every currently usable takeover target in `[home, ...steps]` order. Used by pre-send
 * stand-ins, plugin routing, and the limit-reached card's quick retry button.
 */
export function atLimitStandInChoices(input: ChooseAtLimitTakeoverInput): AtLimitTakeoverChoice[] {
  if (input.rule.mode !== 'swap') return []

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const chain = atLimitChain(input.home, input.rule)
  const choices: AtLimitTakeoverChoice[] = []

  for (const step of chain) {
    if (step.agent === input.currentAgentId) continue
    if (input.excludeAgentIds?.has(step.agent)) continue
    const candidate = byId.get(step.agent)
    if (!candidate || candidateBlockReason(candidate) !== null) continue

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable) continue

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)
    if (quota.exhausted) continue

    const remainingPercent = candidateRemainingPercent(candidate.limits, modelForLimits, input.now)
    choices.push(
      buildStepChoice({
        step,
        home: input.home,
        homeConfig: input.homeConfig,
        currentAgentId: input.currentAgentId,
        currentConfig: input.currentConfig,
        candidate,
        matchedModel: matched,
        remainingPercent,
        allowFullAccess: input.allowFullAccess,
      }),
    )
  }

  return choices
}

export interface ChooseAtLimitWaitInput {
  home: SessionHome
  currentAgentId: AgentId
  rule: ResolvedAtLimitRule
  homeConfig?: readonly ConfigOption[]
  currentConfig?: readonly ConfigOption[]
  candidates: readonly AtLimitCandidate[]
  now: number
  /** Reset time of the limit window that stopped the current agent, if known. */
  currentLimitResetsAt?: number | null
  /** Future retryAt parsed from the current agent's error text, if any. */
  currentRetryAt?: number | null
  /** Agents already tried and exhausted in this round. */
  triedAgentIds?: ReadonlySet<AgentId>
  /** True when the user explicitly clicked "continue at the reset" on a stopped session. */
  forceWait?: boolean
  allowFullAccess?: (agentId: AgentId) => boolean
}

function futureTime(value: number | null | undefined, now: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > now ? value : null
}

/**
 * Picks which agent to wait for and when to wake up once no step can take over immediately:
 * - `'stop'` (or legacy `'swap'` with `continueAfterLimit: false`) returns `null` unless `forceWait`.
 * - `'wait'` waits for the current agent (limit reset, else error `retryAt`, else +30 min).
 * - `'swap'` with all usable steps exhausted waits for whichever step in `[home, ...steps]` resets
 *   earliest, breaking ties in chain order so home wins.
 */
export function chooseAtLimitWait(input: ChooseAtLimitWaitInput): AtLimitWaitChoice | null {
  if (!input.forceWait && !input.rule.waitWhenAllExhausted) return null

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const stepsToCheck: AtLimitChainStep[] =
    input.rule.mode === 'swap'
      ? atLimitChain(input.home, input.rule)
      : [
          {
            agent: input.currentAgentId,
            isHome: input.currentAgentId === input.home.agentId,
            ...(input.currentAgentId === input.home.agentId && input.home.model
              ? { model: input.home.model }
              : {}),
            ...(input.currentAgentId === input.home.agentId && input.home.effort
              ? { effort: input.home.effort }
              : {}),
          },
        ]

  let best: { choice: AtLimitWaitChoice; order: number } | null = null

  for (let i = 0; i < stepsToCheck.length; i += 1) {
    const step = stepsToCheck[i]!
    const candidate = byId.get(step.agent)
    const isCurrent = step.agent === input.currentAgentId

    if (!candidate) {
      if (!isCurrent) continue
      const limitAt = futureTime(input.currentLimitResetsAt, input.now)
      const retryAt = futureTime(input.currentRetryAt, input.now)
      const resetsAt = limitAt ?? retryAt ?? input.now + AT_LIMIT_FALLBACK_WAIT_MS
      const source: AtLimitWaitSource = limitAt ? 'limit' : retryAt ? 'retry_at' : 'fallback_30m'
      const choice: AtLimitWaitChoice = {
        agentId: step.agent,
        name: step.agent,
        isHome: step.isHome,
        resetsAt,
        source,
        modelValue: step.model ?? null,
        modelName: step.model ?? null,
        effortValue: step.effort ?? null,
        options: {},
      }
      if (!best || choice.resetsAt < best.choice.resetsAt) best = { choice, order: i }
      continue
    }

    // The current agent just ran this session, so a status or model list that has not loaded says
    // nothing about it: only an agent that was turned off, signed out or removed is not waited for.
    const blocked = candidateBlockReason(candidate)
    if (blocked !== null && !(isCurrent && blocked === 'unavailable')) continue

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable && !isCurrent) continue

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)

    let resetsAt: number
    let source: AtLimitWaitSource

    if (quota.exhausted && quota.resetsAt !== null) {
      resetsAt = quota.resetsAt
      source = 'limit'
    } else if (isCurrent) {
      const limitAt = futureTime(input.currentLimitResetsAt, input.now)
      const retryAt = futureTime(input.currentRetryAt, input.now)
      if (limitAt !== null) {
        resetsAt = limitAt
        source = 'limit'
      } else if (retryAt !== null) {
        resetsAt = retryAt
        source = 'retry_at'
      } else {
        resetsAt = input.now + AT_LIMIT_FALLBACK_WAIT_MS
        source = 'fallback_30m'
      }
    } else if (
      quota.exhausted ||
      (input.triedAgentIds?.has(step.agent) && (candidate.limits?.length ?? 0) === 0)
    ) {
      resetsAt = input.now + AT_LIMIT_FALLBACK_WAIT_MS
      source = 'fallback_30m'
    } else {
      continue
    }

    const built = buildStepChoice({
      step,
      home: input.home,
      homeConfig: input.homeConfig,
      currentAgentId: input.currentAgentId,
      currentConfig: input.currentConfig,
      candidate,
      matchedModel: matched,
      remainingPercent: 0,
      allowFullAccess: input.allowFullAccess,
    })

    const choice: AtLimitWaitChoice = {
      agentId: built.agentId,
      name: built.name,
      isHome: built.isHome,
      resetsAt,
      source,
      modelValue: built.modelValue,
      modelName: built.modelName,
      effortValue: built.effortValue,
      ...(built.maxRank !== undefined ? { maxRank: built.maxRank } : {}),
      options: built.options,
    }

    if (
      !best ||
      choice.resetsAt < best.choice.resetsAt ||
      (choice.resetsAt === best.choice.resetsAt && i < best.order)
    ) {
      best = { choice, order: i }
    }
  }

  return best?.choice ?? null
}
=======

/**
 * Resolves the effective at-limit rule for `agentId`: its own rule when configured, otherwise
 * falling back to the legacy `autoSwitchAccountOnLimit` and `continueAfterLimit` toggles.
 */
export function resolveAtLimitRule(input: {
  agentId: AgentId
  atLimit?: AtLimitSettings | null
  continueAfterLimit?: boolean
  autoSwitchAccountOnLimit?: boolean
  /** Known agents in the user's display order. */
  agentOrder: readonly AgentId[]
}): ResolvedAtLimitRule {
  const own = input.atLimit?.[input.agentId]
  if (own && isAtLimitMode(own.mode)) {
    const seen = new Set<AgentId>([input.agentId])
    const to: AtLimitStep[] = []
    for (const step of Array.isArray(own.to) ? own.to : []) {
      if (!step || !isAgentId(step.agent) || seen.has(step.agent)) continue
      seen.add(step.agent)
      to.push({
        agent: step.agent,
        ...(typeof step.model === 'string' && step.model.trim()
          ? { model: step.model.trim() }
          : {}),
        ...(typeof step.effort === 'string' && step.effort.trim()
          ? { effort: step.effort.trim() }
          : {}),
      })
    }
    return {
      mode: own.mode,
      to,
      waitWhenAllExhausted: own.mode !== 'stop',
      legacy: false,
    }
  }

  if (input.autoSwitchAccountOnLimit === true) {
    const harness = harnessOf(input.agentId)
    const peers: AgentId[] = []
    const seen = new Set<AgentId>([input.agentId])
    for (const id of input.agentOrder) {
      if (seen.has(id) || harnessOf(id) !== harness) continue
      seen.add(id)
      peers.push(id)
    }
    if (peers.length > 0) {
      return {
        mode: 'swap',
        to: peers.map((agent) => ({ agent })),
        waitWhenAllExhausted: input.continueAfterLimit !== false,
        legacy: true,
      }
    }
  }

  if (input.continueAfterLimit === false) {
    return {
      mode: 'stop',
      to: [],
      waitWhenAllExhausted: false,
      legacy: true,
    }
  }

  return {
    mode: 'wait',
    to: [],
    waitWhenAllExhausted: true,
    legacy: true,
  }
}

/**
 * Computes the initial steps when the user switches an agent to `'swap'` with no steps arranged:
 * other accounts of the same harness in order, else the first other agent with its default model.
 */
export function defaultAtLimitSteps(input: {
  agentId: AgentId
  candidates: readonly { id: AgentId; defaultModel?: string | null }[]
}): AtLimitStep[] {
  const harness = harnessOf(input.agentId)
  const others = input.candidates.filter((c) => c.id !== input.agentId)
  const kin = others.filter((c) => harnessOf(c.id) === harness)
  if (kin.length > 0) {
    return kin.map((c) => ({ agent: c.id }))
  }
  const first = others[0]
  if (!first) return []
  const model = first.defaultModel?.trim()
  return [{ agent: first.id, ...(model ? { model } : {}) }]
}

/** Returns `[home, ...steps]` in evaluation order without duplicate agents. */
export function atLimitChain(home: SessionHome, rule: ResolvedAtLimitRule): AtLimitChainStep[] {
  const chain: AtLimitChainStep[] = [
    {
      agent: home.agentId,
      isHome: true,
      ...(home.model ? { model: home.model } : {}),
      ...(home.effort ? { effort: home.effort } : {}),
    },
  ]
  if (rule.mode !== 'swap') return chain
  const seen = new Set<AgentId>([home.agentId])
  for (const step of rule.to) {
    if (seen.has(step.agent)) continue
    seen.add(step.agent)
    chain.push({
      agent: step.agent,
      isHome: false,
      ...(step.model ? { model: step.model } : {}),
      ...(step.effort ? { effort: step.effort } : {}),
    })
  }
  return chain
}

function modelOptionOf(config: readonly ConfigOption[] | undefined): ConfigOption | undefined {
  return config?.find((option) => option.category === 'model' && option.type === 'select')
}

function matchExplicitModel(
  targetModelOption: ConfigOption | undefined,
  wantedModel: string,
): MatchedModelChoice | null {
  const trimmed = wantedModel.trim()
  if (!trimmed) return null
  if (!targetModelOption) {
    return {
      optionId: 'model',
      value: trimmed,
      modelId: trimmed,
      name: trimmed,
    }
  }
  const choices = targetModelOption.choices ?? []
  if (choices.length === 0) {
    const raw = typeof targetModelOption.value === 'string' ? targetModelOption.value.trim() : ''
    if (!raw) {
      return {
        optionId: targetModelOption.id,
        value: trimmed,
        modelId: trimmed,
        name: trimmed,
      }
    }
    const lower = trimmed.toLowerCase()
    if (
      raw.toLowerCase() === lower ||
      (normalizeCanonicalModelId(raw) !== '' &&
        normalizeCanonicalModelId(raw) === normalizeCanonicalModelId(trimmed))
    ) {
      return {
        optionId: targetModelOption.id,
        value: raw,
        modelId: raw,
        name: raw,
      }
    }
    return null
  }

  const lower = trimmed.toLowerCase()
  const exact =
    choices.find((c) => c.value === trimmed) ??
    choices.find((c) => c.modelId === trimmed) ??
    choices.find((c) => c.value.toLowerCase() === lower || c.modelId?.toLowerCase() === lower)
  if (exact) {
    return {
      optionId: targetModelOption.id,
      value: exact.value,
      modelId: exact.modelId ?? exact.value,
      name: exact.name?.trim() || exact.modelId || exact.value,
    }
  }

  const canonicalId = normalizeCanonicalModelId(trimmed)
  if (!canonicalId) return null
  const identity: SourceModelIdentity = {
    rawValue: trimmed,
    resolvedModelId: trimmed,
    canonicalId,
    displayName: trimmed,
  }
  return findMatchingModelChoice(targetModelOption, identity)
}

function resolveStepModel(
  step: AtLimitChainStep,
  home: SessionHome,
  homeSource: SourceModelIdentity | null,
  candidate: AtLimitCandidate,
): { matched: MatchedModelChoice | null; unavailable: boolean } {
  const targetModelOption = modelOptionOf(candidate.config)
  const sameHarness = harnessOf(step.agent) === harnessOf(home.agentId)

  if (step.isHome) {
    const wanted = home.model?.trim()
    if (!wanted) {
      const value =
        typeof targetModelOption?.value === 'string' && targetModelOption.value.trim()
          ? targetModelOption.value.trim()
          : null
      if (!value) return { matched: null, unavailable: false }
      const choice = targetModelOption?.choices?.find((c) => c.value === value)
      return {
        matched: {
          optionId: targetModelOption!.id,
          value,
          modelId: choice?.modelId ?? value,
          name: choice?.name?.trim() || choice?.modelId || value,
        },
        unavailable: false,
      }
    }
    const matched = matchExplicitModel(targetModelOption, wanted)
    return { matched, unavailable: matched === null }
  }

  if (step.model) {
    const matched = matchExplicitModel(targetModelOption, step.model)
    return { matched, unavailable: matched === null }
  }

  if (!sameHarness) {
    return { matched: null, unavailable: true }
  }

  if (!homeSource) {
    return { matched: null, unavailable: true }
  }
  const matched = findMatchingModelChoice(targetModelOption, homeSource)
  return { matched, unavailable: matched === null }
}

function candidateBlockReason(candidate: AtLimitCandidate | undefined): AtLimitSkipReason | null {
  if (!candidate || candidate.registered === false) return 'missing'
  if (
    candidate.disabled ||
    candidate.officialDisabled ||
    candidate.hidden ||
    candidate.uninstalled
  ) {
    return 'disabled'
  }
  if (candidate.signIn === 'required' || candidate.credentialExpired === true) {
    return 'signed_out'
  }
  if (
    candidate.startable === false ||
    (candidate.state !== 'ready' && candidate.state !== 'available')
  ) {
    return 'unavailable'
  }
  return null
}

/** Whether an agent could take a session over at `now` with the model it is set to. */
export function canTakeOverNow(candidate: AtLimitCandidate, now: number): boolean {
  return (
    candidateBlockReason(candidate) === null &&
    candidateExhaustedLimits(candidate.limits, modelOptionOf(candidate.config), now).length === 0
  )
}

/** Exhausted active plan limits holding `modelOption` at `now`, latest-resetting first. */
export function candidateExhaustedLimits(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): PlanLimit[] {
  if (!limits || limits.length === 0) return []
  return limitsHoldingModel(limits, modelOption)
    .filter((limit) => isLimitExhausted(limit, now))
    .sort(compareReachedLimits)
}

/** Latest future reset timestamp among exhausted limits for `modelOption`, or null if unknown/ok. */
export function candidateExhaustedResetAt(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): { exhausted: boolean; resetsAt: number | null } {
  const reached = candidateExhaustedLimits(limits, modelOption, now)
  if (reached.length === 0) return { exhausted: false, resetsAt: null }
  let latest: number | null = null
  for (const limit of reached) {
    if (limit.resetsAt !== null && Number.isFinite(limit.resetsAt) && limit.resetsAt > now) {
      if (latest === null || limit.resetsAt > latest) latest = limit.resetsAt
    }
  }
  return { exhausted: true, resetsAt: latest }
}

/** Tightest remaining quota percentage across active non-extra-usage limits for `modelOption`. */
export function candidateRemainingPercent(
  limits: readonly PlanLimit[] | undefined,
  modelOption: ConfigOption | undefined,
  now: number,
): number | null {
  if (!limits || limits.length === 0) return null
  const relevant = limitsHoldingModel(limits, modelOption).filter(
    (limit) => limit.resetsAt === null || (Number.isFinite(limit.resetsAt) && limit.resetsAt > now),
  )
  let maxUsed: number | null = null
  for (const limit of relevant) {
    if (limit.extraUsage) continue
    if (limit.usedPercent !== null && Number.isFinite(limit.usedPercent)) {
      if (maxUsed === null || limit.usedPercent > maxUsed) maxUsed = limit.usedPercent
    }
  }
  if (maxUsed === null) return null
  return Math.max(0, Math.min(100, Math.round(100 - maxUsed)))
}

/**
 * Home's config with the mode the session had there. While another agent has the session,
 * `homeConfig` holds that agent's defaults for new sessions, whose mode is not the session's.
 */
function homeModeConfigOf(
  home: SessionHome,
  homeConfig: readonly ConfigOption[] | undefined,
  homeIsCurrent: boolean,
): readonly ConfigOption[] | undefined {
  const { mode } = home
  const effective = homeConfig ? effectiveModeOf(home.agentId, homeConfig) : null
  if (!mode || (effective && (homeIsCurrent || effective.value === mode))) return homeConfig
  if (homeConfig && effective) {
    return homeConfig.map((option) => {
      if (option.id !== effective.optionId) return option
      const own: ConfigOption = { ...option, value: mode }
      delete own.pending
      return own
    })
  }
  const optionId = modeOptionIdFor(home.agentId) ?? 'mode'
  const synthetic: ConfigOption = {
    id: optionId,
    name: 'Mode',
    category: 'mode',
    type: 'select',
    value: mode,
    choices: [{ value: mode, name: mode }],
  }
  return homeConfig ? [...homeConfig, synthetic] : [synthetic]
}

function effectiveRankOf(
  agentId: AgentId,
  config: readonly ConfigOption[] | undefined,
  fallbackMode?: string | null,
  options?: { failClosedWhenMissing?: boolean },
): ModeRank | undefined {
  const harness = harnessOf(agentId)
  const mode = config ? effectiveModeOf(agentId, config) : null
  if (!isRankedHarness(harness)) {
    const rawValue = mode?.value ?? fallbackMode ?? null
    if (rawValue === null) {
      return options?.failClosedWhenMissing ? 1 : undefined
    }
    if (mode?.planning || isPlanMode(harness, rawValue)) return 1
    return isFullAccessMode(rawValue, agentId) ? FULL_ACCESS_RANK : 1
  }
  if (mode) {
    if (mode.planning) return 1
    return permissionModeRank(harness, mode.value) ?? 1
  }
  if (fallbackMode) {
    if (isPlanMode(harness, fallbackMode)) return 1
    return permissionModeRank(harness, fallbackMode) ?? 1
  }
  return options?.failClosedWhenMissing ? 1 : undefined
}

function buildStepChoice(input: {
  step: AtLimitChainStep
  home: SessionHome
  homeConfig?: readonly ConfigOption[]
  currentAgentId: AgentId
  currentConfig?: readonly ConfigOption[]
  candidate: AtLimitCandidate
  matchedModel: MatchedModelChoice | null
  remainingPercent: number | null
  allowFullAccess?: (agentId: AgentId) => boolean
}): AtLimitTakeoverChoice {
  const { step, home, candidate, matchedModel } = input
  const options: Record<string, string | boolean> = {}

  if (matchedModel) {
    options[matchedModel.optionId] = matchedModel.value
  }

  let effortOptionId: string | null = null
  let effortValue: string | null = null
  const targetEffort =
    (matchedModel ? candidate.levels?.[matchedModel.value] : undefined) ??
    candidate.config?.find((o) => o.category === 'thought_level')
  const wantedEffort = step.isHome ? (home.effort ?? null) : (step.effort ?? home.effort ?? null)
  if (wantedEffort && targetEffort) {
    if (isConfigValue(targetEffort, wantedEffort)) {
      effortOptionId = targetEffort.id
      effortValue = wantedEffort
      options[targetEffort.id] = wantedEffort
    } else {
      const carried = carriedLevel(targetEffort, wantedEffort)
      if (carried !== null) {
        effortOptionId = targetEffort.id
        effortValue = carried
        options[targetEffort.id] = carried
      }
    }
  } else if (wantedEffort && step.effort && !targetEffort) {
    effortValue = wantedEffort
  }

  const homeModeConfig = homeModeConfigOf(
    home,
    input.homeConfig,
    input.currentAgentId === home.agentId,
  )
  const homeRank = effectiveRankOf(home.agentId, homeModeConfig, home.mode, {
    failClosedWhenMissing: !isRankedHarness(harnessOf(home.agentId)),
  })
  const currentRank =
    input.currentAgentId !== home.agentId
      ? effectiveRankOf(input.currentAgentId, input.currentConfig)
      : undefined
  const maxRank: ModeRank | undefined =
    homeRank !== undefined && currentRank !== undefined
      ? (Math.min(homeRank, currentRank) as ModeRank)
      : (homeRank ?? currentRank)

  const allowFull =
    (input.allowFullAccess ? input.allowFullAccess(step.agent) : true) &&
    (maxRank === undefined || maxRank >= FULL_ACCESS_RANK)

  let modeOptionId: string | null = null
  let modeValue: string | null = null
  const targetHarness = harnessOf(step.agent)
  const targetModeOpt =
    candidate.config?.find((o) => o.category === 'mode' && o.type === 'select') ?? null

  if (homeModeConfig) {
    const inherited = resolveInheritedParentMode({
      parentAgentId: home.agentId,
      parentConfig: homeModeConfig,
      targetAgentId: step.agent,
      targetConfig: candidate.config,
      allowFullAccess: allowFull,
    })
    if (inherited) {
      let resolvedValue = inherited.value
      if (maxRank !== undefined && isRankedHarness(targetHarness)) {
        const inheritedRank = isPlanMode(targetHarness, resolvedValue)
          ? 1
          : (permissionModeRank(targetHarness, resolvedValue) ?? 1)
        if (
          inheritedRank > maxRank ||
          (!allowFull && isFullAccessMode(resolvedValue, step.agent))
        ) {
          const clamped = widestAllowedRankedMode(targetHarness, maxRank, allowFull, targetModeOpt)
          if (clamped !== null) resolvedValue = clamped
        }
      }
      modeOptionId = inherited.optionId
      modeValue = resolvedValue
      options[inherited.optionId] = resolvedValue
    }
  }

  if (modeValue === null && maxRank !== undefined) {
    if (isRankedHarness(targetHarness)) {
      const optionId = targetModeOpt?.id ?? modeOptionIdFor(step.agent)
      const currentTargetValue =
        typeof targetModeOpt?.value === 'string' ? targetModeOpt.value : null
      const currentTargetRank =
        currentTargetValue !== null
          ? isPlanMode(targetHarness, currentTargetValue)
            ? 1
            : (permissionModeRank(targetHarness, currentTargetValue) ?? 1)
          : null
      const mustClamp =
        maxRank < FULL_ACCESS_RANK ||
        (currentTargetRank !== null && currentTargetRank > maxRank) ||
        (currentTargetValue !== null &&
          !allowFull &&
          isFullAccessMode(currentTargetValue, step.agent))
      if (optionId !== null && mustClamp) {
        const limit =
          currentTargetRank !== null ? (Math.min(maxRank, currentTargetRank) as ModeRank) : maxRank
        const clamped = widestAllowedRankedMode(targetHarness, limit, allowFull, targetModeOpt)
        if (clamped !== null) {
          modeOptionId = optionId
          modeValue = clamped
          options[optionId] = clamped
        }
      }
    } else if (maxRank < FULL_ACCESS_RANK && targetModeOpt) {
      const currentTargetValue =
        typeof targetModeOpt.value === 'string' ? targetModeOpt.value : null
      const targetSafe =
        currentTargetValue !== null &&
        !isFullAccessMode(currentTargetValue, step.agent) &&
        isSafeUnrankedModeValue(currentTargetValue)
      const safe = targetSafe
        ? currentTargetValue
        : safeUnrankedModeValue(targetModeOpt.choices?.map((choice) => choice.value) ?? [])
      if (safe !== null) {
        modeOptionId = targetModeOpt.id
        modeValue = safe
        options[targetModeOpt.id] = safe
      }
    }
  }

  return {
    agentId: step.agent,
    name: candidate.name,
    isHome: step.isHome,
    modelOptionId: matchedModel?.optionId ?? null,
    modelValue: matchedModel?.value ?? null,
    modelName: matchedModel?.name ?? null,
    effortOptionId,
    effortValue,
    modeOptionId,
    modeValue,
    ...(maxRank !== undefined ? { maxRank } : {}),
    remainingPercent: input.remainingPercent,
    options,
  }
}

export interface ChooseAtLimitTakeoverInput {
  home: SessionHome
  currentAgentId: AgentId
  rule: ResolvedAtLimitRule
  /** Config options of the home agent (or current session when still on home). */
  homeConfig?: readonly ConfigOption[]
  /** Live config options of the current session, if different from home. */
  currentConfig?: readonly ConfigOption[]
  candidates: readonly AtLimitCandidate[]
  now: number
  /** Agents already tried in this exhaustion round (each agent is tried at most once). */
  excludeAgentIds?: ReadonlySet<AgentId>
  allowFullAccess?: (agentId: AgentId) => boolean
}

/**
 * Evaluates `[home, ...steps]` in order and returns the first usable takeover target other than
 * `currentAgentId`, along with every earlier step that was skipped and why.
 */
export function chooseAtLimitTakeover(input: ChooseAtLimitTakeoverInput): AtLimitTakeoverResult {
  if (input.rule.mode !== 'swap') return { target: null, skipped: [] }

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const chain = atLimitChain(input.home, input.rule)
  const skipped: AtLimitSkippedStep[] = []

  for (const step of chain) {
    if (step.agent === input.currentAgentId) continue
    const candidate = byId.get(step.agent)

    if (input.excludeAgentIds?.has(step.agent)) {
      skipped.push({
        agentId: step.agent,
        ...(candidate?.name ? { agentName: candidate.name } : {}),
        reason: 'tried',
      })
      continue
    }

    const blocked = candidateBlockReason(candidate)
    if (blocked !== null || !candidate) {
      skipped.push({
        agentId: step.agent,
        ...(candidate?.name ? { agentName: candidate.name } : {}),
        reason: blocked ?? 'missing',
      })
      continue
    }

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable) {
      skipped.push({
        agentId: step.agent,
        agentName: candidate.name,
        reason: 'model_unavailable',
      })
      continue
    }

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)
    if (quota.exhausted) {
      skipped.push({
        agentId: step.agent,
        agentName: candidate.name,
        reason: 'exhausted',
        resetsAt: quota.resetsAt,
      })
      continue
    }

    const remainingPercent = candidateRemainingPercent(candidate.limits, modelForLimits, input.now)
    const target = buildStepChoice({
      step,
      home: input.home,
      homeConfig: input.homeConfig,
      currentAgentId: input.currentAgentId,
      currentConfig: input.currentConfig,
      candidate,
      matchedModel: matched,
      remainingPercent,
      allowFullAccess: input.allowFullAccess,
    })
    return { target, skipped }
  }

  return { target: null, skipped }
}

/**
 * Returns every currently usable takeover target in `[home, ...steps]` order. Used by pre-send
 * stand-ins, plugin routing, and the limit-reached card's quick retry button.
 */
export function atLimitStandInChoices(input: ChooseAtLimitTakeoverInput): AtLimitTakeoverChoice[] {
  if (input.rule.mode !== 'swap') return []

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const chain = atLimitChain(input.home, input.rule)
  const choices: AtLimitTakeoverChoice[] = []

  for (const step of chain) {
    if (step.agent === input.currentAgentId) continue
    if (input.excludeAgentIds?.has(step.agent)) continue
    const candidate = byId.get(step.agent)
    if (!candidate || candidateBlockReason(candidate) !== null) continue

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable) continue

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)
    if (quota.exhausted) continue

    const remainingPercent = candidateRemainingPercent(candidate.limits, modelForLimits, input.now)
    choices.push(
      buildStepChoice({
        step,
        home: input.home,
        homeConfig: input.homeConfig,
        currentAgentId: input.currentAgentId,
        currentConfig: input.currentConfig,
        candidate,
        matchedModel: matched,
        remainingPercent,
        allowFullAccess: input.allowFullAccess,
      }),
    )
  }

  return choices
}

export interface ChooseAtLimitWaitInput {
  home: SessionHome
  currentAgentId: AgentId
  rule: ResolvedAtLimitRule
  homeConfig?: readonly ConfigOption[]
  currentConfig?: readonly ConfigOption[]
  candidates: readonly AtLimitCandidate[]
  now: number
  /** Reset time of the limit window that stopped the current agent, if known. */
  currentLimitResetsAt?: number | null
  /** Future retryAt parsed from the current agent's error text, if any. */
  currentRetryAt?: number | null
  /** Agents already tried and exhausted in this round. */
  triedAgentIds?: ReadonlySet<AgentId>
  /** True when the user explicitly clicked "continue at the reset" on a stopped session. */
  forceWait?: boolean
  allowFullAccess?: (agentId: AgentId) => boolean
}

function futureTime(value: number | null | undefined, now: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > now ? value : null
}

/**
 * Picks which agent to wait for and when to wake up once no step can take over immediately:
 * - `'stop'` (or legacy `'swap'` with `continueAfterLimit: false`) returns `null` unless `forceWait`.
 * - `'wait'` waits for the current agent (limit reset, else error `retryAt`, else +30 min).
 * - `'swap'` with all usable steps exhausted waits for whichever step in `[home, ...steps]` resets
 *   earliest, breaking ties in chain order so home wins.
 */
export function chooseAtLimitWait(input: ChooseAtLimitWaitInput): AtLimitWaitChoice | null {
  if (!input.forceWait && !input.rule.waitWhenAllExhausted) return null

  const byId = new Map<AgentId, AtLimitCandidate>()
  for (const candidate of input.candidates) byId.set(candidate.id, candidate)

  const homeSource = resolveSourceModelIdentity(input.homeConfig, input.home.model)
  const stepsToCheck: AtLimitChainStep[] =
    input.rule.mode === 'swap'
      ? atLimitChain(input.home, input.rule)
      : [
          {
            agent: input.currentAgentId,
            isHome: input.currentAgentId === input.home.agentId,
            ...(input.currentAgentId === input.home.agentId && input.home.model
              ? { model: input.home.model }
              : {}),
            ...(input.currentAgentId === input.home.agentId && input.home.effort
              ? { effort: input.home.effort }
              : {}),
          },
        ]

  let best: { choice: AtLimitWaitChoice; order: number } | null = null

  for (let i = 0; i < stepsToCheck.length; i += 1) {
    const step = stepsToCheck[i]!
    const candidate = byId.get(step.agent)
    const isCurrent = step.agent === input.currentAgentId

    if (!candidate) {
      if (!isCurrent) continue
      const limitAt = futureTime(input.currentLimitResetsAt, input.now)
      const retryAt = futureTime(input.currentRetryAt, input.now)
      const resetsAt = limitAt ?? retryAt ?? input.now + AT_LIMIT_FALLBACK_WAIT_MS
      const source: AtLimitWaitSource = limitAt ? 'limit' : retryAt ? 'retry_at' : 'fallback_30m'
      const choice: AtLimitWaitChoice = {
        agentId: step.agent,
        name: step.agent,
        isHome: step.isHome,
        resetsAt,
        source,
        modelValue: step.model ?? null,
        modelName: step.model ?? null,
        effortValue: step.effort ?? null,
        options: {},
      }
      if (!best || choice.resetsAt < best.choice.resetsAt) best = { choice, order: i }
      continue
    }

    // The current agent just ran this session, so a status or model list that has not loaded says
    // nothing about it: only an agent that was turned off, signed out or removed is not waited for.
    const blocked = candidateBlockReason(candidate)
    if (blocked !== null && !(isCurrent && blocked === 'unavailable')) continue

    const { matched, unavailable } = resolveStepModel(step, input.home, homeSource, candidate)
    if (unavailable && !isCurrent) continue

    const targetModelConfig = modelOptionOf(candidate.config)
    const modelForLimits = matched
      ? modelOptionForValue(targetModelConfig, matched.value)
      : targetModelConfig
    const quota = candidateExhaustedResetAt(candidate.limits, modelForLimits, input.now)

    let resetsAt: number
    let source: AtLimitWaitSource

    if (quota.exhausted && quota.resetsAt !== null) {
      resetsAt = quota.resetsAt
      source = 'limit'
    } else if (isCurrent) {
      const limitAt = futureTime(input.currentLimitResetsAt, input.now)
      const retryAt = futureTime(input.currentRetryAt, input.now)
      if (limitAt !== null) {
        resetsAt = limitAt
        source = 'limit'
      } else if (retryAt !== null) {
        resetsAt = retryAt
        source = 'retry_at'
      } else {
        resetsAt = input.now + AT_LIMIT_FALLBACK_WAIT_MS
        source = 'fallback_30m'
      }
    } else if (
      quota.exhausted ||
      (input.triedAgentIds?.has(step.agent) && (candidate.limits?.length ?? 0) === 0)
    ) {
      resetsAt = input.now + AT_LIMIT_FALLBACK_WAIT_MS
      source = 'fallback_30m'
    } else {
      continue
    }

    const built = buildStepChoice({
      step,
      home: input.home,
      homeConfig: input.homeConfig,
      currentAgentId: input.currentAgentId,
      currentConfig: input.currentConfig,
      candidate,
      matchedModel: matched,
      remainingPercent: 0,
      allowFullAccess: input.allowFullAccess,
    })

    const choice: AtLimitWaitChoice = {
      agentId: built.agentId,
      name: built.name,
      isHome: built.isHome,
      resetsAt,
      source,
      modelValue: built.modelValue,
      modelName: built.modelName,
      effortValue: built.effortValue,
      ...(built.maxRank !== undefined ? { maxRank: built.maxRank } : {}),
      options: built.options,
    }

    if (
      !best ||
      choice.resetsAt < best.choice.resetsAt ||
      (choice.resetsAt === best.choice.resetsAt && i < best.order)
    ) {
      best = { choice, order: i }
    }
  }

  return best?.choice ?? null
}
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
