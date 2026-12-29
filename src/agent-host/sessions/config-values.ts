// A session's option values: what was chosen, what the agent reports and what it could not keep.

import type { StartNotice } from '@shared/agent-host'
import { isFullAccessMode, isQoder, canonicalClaudeModel, type HarnessId } from '@shared/agents'
import { workflowPermissionOfGrantLevel } from '@shared/bot-grants'
import { readStartValues } from '@shared/bot-read-agents'
import {
  DROID_MODE_OPTION_ID,
  modeOptionIdFor,
  workflowPermissionForRank,
  workflowPermissionRank,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import { askingModeForScope } from '@shared/routines'
import { harnessOf, type AgentId, type ConfigOption, type PermissionOption } from '@shared/thread'
import { MODE_OPTION as AGY_MODE_OPTION } from '../acp/agy-plan'
import { GROK_MODE_OPTION } from '../acp/grok-access'
import { OMP_MODE_OPTION } from '../acp/omp-access'
import { CONFIG as PI_CONFIG } from '../pi/options'
import {
  isValueOf,
  mergeStartValues,
  resolveModelChoiceValue,
  resolveStartOption,
  startModeIn,
  type ReplacedValue,
} from '../agent-options'
import {
  DEFAULT_MODEL as CLAUDE_DEFAULT_MODEL,
  OPTION_IDS as CLAUDE_OPTION_IDS,
} from '../claude/config'
import { MODE_ID as CODEX_MODE_ID } from '../codex/config'
import { CONFIG as DSH_CONFIG } from '../dsh/options'
import {
  isInactiveWhenMissing,
  lostValues,
  lostValuesMessage,
  lostValuesNotice,
} from '../config-notice'
import { HostError } from '../errors'
import { t } from '../i18n'
import { SYNTHETIC_MODE_ID } from '../session-updates'
import type { AgentConnection } from '../connection'
import type { LastRequest } from '../outside-sessions'
import {
  FULL_ACCESS_RANK,
  isRanked,
  modeRank,
  STARTED_MAX,
  unrankedModeAllowed,
} from '../started-mode'
import type { OutsideValues, PendingCarry, SessionRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'
import { stricterRank, takeoverMode } from './switch-back'

/** The values a session's last request outside Kettu ran with, to take on its first attach. */
export function outsideValuesOf(last: LastRequest): OutsideValues | null {
  const values: OutsideValues = {
    ...(last.model ? { model: last.model } : {}),
    ...(last.effort ? { effort: last.effort } : {}),
    ...(last.fast !== null ? { fast: last.fast } : {}),
    ...(last.mode ? { mode: last.mode } : {}),
  }
  return Object.keys(values).length > 0 ? values : null
}

/** The choice of a Claude Code model option that runs the model `id` names, suffix and all. */
function claudeModelChoice(option: ConfigOption, id: string): string | null {
  const choices = option.choices ?? []
  const named = (value: string | undefined): boolean =>
    value !== undefined && value.toLowerCase() === id.toLowerCase()
  const current = choices.find((choice) => choice.value === option.value)
  if (current && (named(current.modelId) || named(current.value))) return current.value
  return (
    choices.find((choice) => named(choice.modelId))?.value ??
    choices.find((choice) => named(choice.value))?.value ??
    null
  )
}

/**
 * The option values that make a Claude Code session's next request like its last one outside
 * Kettu: the model it named, its effort and fast mode, and its mode unless that was full access,
 * which is never taken.
 */
export function outsideOptionValues(
  config: readonly ConfigOption[],
  outside: OutsideValues,
): { values: Record<string, string | boolean>; fullAccess: boolean } {
  const values: Record<string, string | boolean> = {}
  const option = (id: string): ConfigOption | undefined => config.find((o) => o.id === id)
  const model = option(CLAUDE_OPTION_IDS.model)
  const modelValue = model && outside.model ? claudeModelChoice(model, outside.model) : null
  if (modelValue !== null) values[CLAUDE_OPTION_IDS.model] = modelValue
  const effort = option(CLAUDE_OPTION_IDS.effort)
  if (effort && outside.effort && isValueOf(effort, outside.effort)) {
    values[CLAUDE_OPTION_IDS.effort] = outside.effort
  }
  if (option(CLAUDE_OPTION_IDS.fast) && outside.fast !== undefined) {
    values[CLAUDE_OPTION_IDS.fast] = outside.fast
  }
  const fullAccess = outside.mode === 'bypassPermissions'
  const mode = option(CLAUDE_OPTION_IDS.mode)
  if (mode && outside.mode && !fullAccess && isValueOf(mode, outside.mode)) {
    values[CLAUDE_OPTION_IDS.mode] = outside.mode
  }
  return { values, fullAccess }
}

export function agentValues(config: readonly ConfigOption[]): Record<string, string | boolean> {
  return Object.fromEntries(
    config
      .filter((option) => !option.inheritedServiceTier)
      .map((option) => [option.id, option.value]),
  )
}

/**
 * Reconciles saved model option values in `values` against a freshly opened `offered` config:
 * - maps aliases <-> full model ids via `resolveModelChoiceValue` and the saved choice's
 *   `shownAs`/`modelId` metadata when the agent renamed or changed choice ids across processes;
 * - preserves the concrete model when a Claude session previously ran on `default` (pointing to
 *   e.g. `claude-fable-5-2`) and the reopened session's `default` now resolves to another model.
 */
export function resolveRestoredModelValues(
  sourceConfig: readonly ConfigOption[],
  offeredConfig: readonly ConfigOption[],
  values: Record<string, string | boolean>,
): void {
  for (const ownModel of sourceConfig) {
    if (ownModel.category !== 'model' || ownModel.type !== 'select') continue
    const wanted = values[ownModel.id]
    if (typeof wanted !== 'string') continue
    const offeredModel = offeredConfig.find(
      (option) => option.id === ownModel.id && option.type === 'select',
    )
    if (!offeredModel?.choices?.length) continue
    const ownChoice = ownModel.choices?.find((choice) => choice.value === wanted)
    if (wanted.toLowerCase() === CLAUDE_DEFAULT_MODEL) {
      const ownConcrete =
        ownChoice?.modelId ??
        (ownChoice?.shownAs && ownChoice.shownAs.toLowerCase() !== CLAUDE_DEFAULT_MODEL
          ? ownChoice.shownAs
          : undefined)
      const offeredDefault = offeredModel.choices.find(
        (choice) => choice.value.toLowerCase() === CLAUDE_DEFAULT_MODEL,
      )
      const offeredConcrete =
        offeredDefault?.modelId ??
        (offeredDefault?.shownAs && offeredDefault.shownAs.toLowerCase() !== CLAUDE_DEFAULT_MODEL
          ? offeredDefault.shownAs
          : undefined)
      if (
        ownConcrete &&
        offeredConcrete &&
        canonicalClaudeModel(ownConcrete) !== canonicalClaudeModel(offeredConcrete)
      ) {
        const mapped =
          (ownChoice?.shownAs && ownChoice.shownAs.toLowerCase() !== CLAUDE_DEFAULT_MODEL
            ? resolveModelChoiceValue(offeredModel, ownChoice.shownAs)
            : null) ?? resolveModelChoiceValue(offeredModel, ownConcrete)
        if (mapped !== null) values[ownModel.id] = mapped
      }
      continue
    }
    if (isValueOf(offeredModel, wanted)) continue
    const mapped =
      resolveModelChoiceValue(offeredModel, wanted) ??
      (ownChoice?.shownAs && ownChoice.shownAs.toLowerCase() !== CLAUDE_DEFAULT_MODEL
        ? resolveModelChoiceValue(offeredModel, ownChoice.shownAs)
        : null) ??
      (ownChoice?.modelId ? resolveModelChoiceValue(offeredModel, ownChoice.modelId) : null)
    if (mapped !== null) values[ownModel.id] = mapped
  }
}

/** True when `config` only holds a synthetic Claude ultracode fallback added to an empty thread. */
export function isSyntheticOnlyConfig(config: readonly ConfigOption[]): boolean {
  return config.length > 0 && config.every((option) => option.id === CLAUDE_OPTION_IDS.ultracode)
}

/** `config` with each option in `values` at that value when the option takes it. */
export function chosenConfig(
  config: readonly ConfigOption[],
  values: Record<string, string | boolean>,
): ConfigOption[] {
  const byId = new Map<string, string | boolean>()
  for (const [id, raw] of Object.entries(values)) {
    const resolved = resolveStartOption(config, id, raw)
    if (resolved && isValueOf(resolved.option, resolved.value)) {
      byId.set(resolved.option.id, resolved.value)
    }
  }
  return config.map((option) => {
    const value = byId.get(option.id)
    return value !== undefined ? { ...option, value } : option
  })
}

/** What a user reads for a value: its name in the session's list, else in the cached one. */
function nameOf(
  option: ConfigOption,
  value: string | boolean,
  cached: readonly ConfigOption[],
): string | boolean {
  if (typeof value === 'boolean') return value
  const choice =
    option.choices?.find((c) => c.value === value) ??
    cached.find((o) => o.id === option.id)?.choices?.find((c) => c.value === value)
  return choice?.name ?? value
}

export function replacedNotice(
  replaced: ReplacedValue,
  config: readonly ConfigOption[],
  cached: readonly ConfigOption[],
): StartNotice {
  const { option, wanted } = replaced
  const now = config.find((o) => o.id === option.id) ?? option
  return {
    reason: 'replaced',
    optionId: option.id,
    category: option.category,
    option: option.name,
    type: option.type,
    wanted: nameOf(option, wanted, cached),
    actual: nameOf(now, now.value, cached),
  }
}

// A current_mode_update during set_mode is authoritative even when the agent
// reports the same value it started with (e.g. an untrusted project).
export async function setSyntheticMode(
  live: Live,
  connection: AgentConnection,
  value: string,
  config?: ConfigOption[],
): Promise<ConfigOption[]> {
  const before = live.thread.session.config.find((o) => o.id === SYNTHETIC_MODE_ID)
  await connection.setMode(live.record.acpSessionId, value)
  const current = live.thread.session.config.find((o) => o.id === SYNTHETIC_MODE_ID)
  const harness = harnessOf(live.record.agentId)
  const reported =
    (isQoder(harness) || harness === 'kimi') && current !== before ? current : undefined
  return (config ?? live.thread.session.config).map((o) =>
    o.id === SYNTHETIC_MODE_ID ? (reported ?? { ...o, value }) : o,
  )
}

/** The permission mode option id, when known. */
export function modeOptionId(agentId: AgentId, config?: readonly ConfigOption[]): string | null {
  switch (harnessOf(agentId)) {
    case 'claude-code':
      return CLAUDE_OPTION_IDS.mode
    case 'codex':
      return CODEX_MODE_ID
    case 'deepseek':
      return DSH_CONFIG.mode
    case 'qoder':
    case 'qoder-cn':
      return modeOptionIdFor(agentId, config)
    case 'codebuddy':
      return 'mode'
    case 'antigravity':
      return AGY_MODE_OPTION
    case 'grok':
      return GROK_MODE_OPTION
    case 'pi':
      return PI_CONFIG.mode
    case 'omp':
      return OMP_MODE_OPTION
    case 'droid':
      return DROID_MODE_OPTION_ID
    default:
      return null
  }
}

/** The switch composer sends only the changed values. Supply the target's own defaults first. */
function firstStartValues(
  live: Live,
  picks: Record<string, string | boolean>,
  deps: Pick<SessionManagerDeps, 'options' | 'settings'>,
): Record<string, string | boolean> {
  const { agentId, provider } = live.record
  const entry = deps.options?.get(agentId)
  const config = entry?.config ?? []
  const mode = config.find((option) => option.category === 'mode' && option.type === 'select')
  const configured = startModeIn(deps.settings(), agentId)
  const remembered = deps.options?.rememberedOf(agentId) ?? {}
  const defaults: Record<string, string | boolean> = {}
  for (const option of config) {
    if (option.category === 'mode' || (option.category === 'model' && !provider)) {
      defaults[option.id] = option.value
      const value = remembered[option.id]
      if (value !== undefined && !isValueOf(option, value)) delete remembered[option.id]
    }
    if (provider && option.category === 'model') delete remembered[option.id]
  }
  if (provider) delete remembered.model
  const start =
    configured && (!mode || isValueOf(mode, configured))
      ? { [mode?.id ?? modeOptionId(agentId) ?? 'mode']: configured }
      : undefined
  return mergeStartValues(config, defaults, remembered, start, picks)
}

/** A pending first prompt has no history to hand over. Only the new agent's picks apply. */
export function resetFirstStart(
  live: Live,
  carry: PendingCarry,
  deps: Pick<SessionManagerDeps, 'options' | 'settings'>,
  stripModes: (values: Record<string, string | boolean>) => Record<string, string | boolean>,
  allowFullAccess: boolean,
): void {
  const { record, startedMode: hold, routineScope: scope } = live
  const { agentId } = record
  const harness = harnessOf(agentId)
  const policy = live.taskPermission ?? record.permissionPolicy
  const from = live.first?.from
  const tier = policy?.level ? workflowPermissionRank(policy.level) : undefined
  let limit = stricterRank(carry.maxRank, policy?.readOnly ? 1 : tier)
  // Remote starts may omit permissionMode even on a ranked agent. A mode pick is no grant.
  if (!tier && (record.remoteStartedBy || (from?.hostId && !hold))) limit = 1
  if (hold?.scope === 'cross-scope') limit = stricterRank(limit, STARTED_MAX)
  if (from?.ceiling) {
    const senderRank = workflowPermissionRank(workflowPermissionOfGrantLevel(from.ceiling))
    limit = stricterRank(limit, senderRank)
  }
  limit = stricterRank(limit, hold?.starter ?? undefined)
  limit = stricterRank(limit, hold?.ceiling ?? undefined)
  const read = scope?.level === 'read' || policy?.readOnly
  const level = read ? 'read' : scope?.level
  const asking = level ? askingModeForScope(agentId, level) : null
  // scopedStartValues removed the target's mode keys, including cached and synthetic ids.
  const picks = carry.values ?? {}
  const values = firstStartValues(live, picks, deps)
  const scoped = stripModes(values)
  const key = Object.keys(values).findLast((id) => id === 'mode' || !(id in scoped))
  const raw = key ? values[key] : undefined
  let mode = typeof raw === 'string' && raw ? raw : asking
  if (level) {
    const rank = asking && isRanked(harness) ? modeRank(harness, asking) : null
    limit = stricterRank(limit, rank ?? 1)
  }
  if (!mode && (hold || limit)) mode = askingModeForScope(agentId, 'read')
  if (mode && isRanked(harness)) {
    mode = takeoverMode(
      harness,
      mode,
      limit ?? FULL_ACCESS_RANK,
      allowFullAccess,
      { ...carry, values },
      new Set([key ?? 'mode']),
    )
  } else if (mode && limit && !unrankedModeAllowed(mode, limit, agentId)) {
    mode = askingModeForScope(agentId, 'read')
  }

  delete record.carry
  delete live.rememberedModeKeys
  delete live.inheritedModeKeys
  delete live.skipRememberKeys
  delete live.startRoleSuggestions
  delete live.externalConfigChanged
  delete live.explicitStartCategories
  live.sessionAlwaysAllow = false
  delete record.sessionAlwaysAllow
  live.startValues = { ...scoped }
  if (limit && limit < FULL_ACCESS_RANK) {
    live.startValues = readStartValues(agentId, live.startValues)
    if ('auto_approve' in live.startValues) live.startValues.auto_approve = false
  }
  delete live.startValues.mode
  if (mode) live.startValues[modeOptionId(agentId) ?? key ?? 'mode'] = mode
  live.explicitStartKeys = new Set(Object.keys(live.startValues))
  live.skipRememberKeys = new Set(
    Object.keys(live.startValues).filter((id) => picks[id] !== live.startValues[id]),
  )
  if (typeof picks.model === 'string') live.explicitStartCategories = new Set(['model'])
  record.pendingFirstStart = true
  record.config = { ...live.startValues }
  live.routineMode = level ? mode : null
  if (hold || (limit && !scope)) {
    live.startedMode = {
      ...hold,
      scope: hold?.scope ?? 'same-scope',
      starter: limit ?? null,
      ceiling: hold?.ceiling === null ? null : (limit ?? null),
      wanted: mode,
      explicitPlan: mode === 'plan' ? true : undefined,
    }
  }
}

/** Pending choices outrank a partial preview or a refused session's own defaults. */
export function savedConfigMode(
  record: SessionRecord,
  own: readonly ConfigOption[],
  options: SessionManagerDeps['options'],
): string | undefined {
  const mode = own.find((option) => option.category === 'mode')?.value
  if (!record.pendingFirstStart && typeof mode === 'string') return mode
  const saved = record.config
  if (!saved) return undefined
  const knownId = modeOptionId(record.agentId)
  if (knownId !== null && typeof saved[knownId] === 'string') return saved[knownId]
  if (typeof saved[SYNTHETIC_MODE_ID] === 'string') return saved[SYNTHETIC_MODE_ID]
  if (record.pendingFirstStart && typeof saved.mode === 'string') return saved.mode
  const cached = options?.get(record.agentId)?.config ?? []
  const cachedMode = cached.find((option) => option.category === 'mode')
  if (
    harnessOf(record.agentId) === 'kimi' &&
    !cachedMode &&
    typeof saved.mode === 'string' &&
    !cached.some((option) => option.id === 'mode')
  )
    return saved.mode
  const cachedValue = cachedMode ? saved[cachedMode.id] : undefined
  return typeof cachedValue === 'string' ? cachedValue : undefined
}

/** A reopened session no longer has the in-memory hold. Its saved choice may only narrow it. */
export function pendingStartPermission(
  record: SessionRecord,
  ceiling: WorkflowPermissionMode,
): WorkflowPermissionMode {
  const harness = harnessOf(record.agentId)
  const mode = savedConfigMode(record, [], undefined)
  const rank = mode && isRanked(harness) ? modeRank(harness, mode) : null
  if (rank === null) return 'ask'
  return rank < workflowPermissionRank(ceiling) ? workflowPermissionForRank(rank) : ceiling
}

/** Recover the requested options even when the stored thread has no config to compare. */
export function restoredOptions(
  values: Record<string, string | boolean>,
  config: readonly ConfigOption[],
  initialConfig: readonly ConfigOption[],
  cached: readonly ConfigOption[],
): ConfigOption[] {
  const wanted: ConfigOption[] = []
  for (const [id, value] of Object.entries(values)) {
    const resolved =
      resolveStartOption(config, id, value, { carryThoughtLevel: false }) ??
      resolveStartOption(initialConfig, id, value, { carryThoughtLevel: false }) ??
      resolveStartOption(cached, id, value, { carryThoughtLevel: false })
    if (resolved && !wanted.some((option) => option.id === resolved.option.id)) {
      wanted.push({ ...resolved.option, value: resolved.value })
    }
  }
  return wanted
}

export function nativeModeOption(config: readonly ConfigOption[]): ConfigOption | undefined {
  const options = config.filter((option) => option.category === 'mode' && option.type === 'select')
  return options.length === 1 ? options[0] : undefined
}

// A Kimi step or Bot grant may require a confirmed limit before the first prompt.
// Other native Bot picks are preferences, including picks from another agent.
export function verifyNativeStartMode(
  live: Live,
  initial: readonly ConfigOption[],
  workMode: string | null,
  disconnected = false,
): ReturnType<typeof lostValuesNotice> {
  const { agentId, origin } = live.record
  const kimi = harnessOf(agentId) === 'kimi'
  const step = kimi && origin === 'task' && live.taskPermission != null
  const cap = step || (kimi && origin === 'bot_work') ? live.startedMode?.ceiling : null
  const capped = cap != null && cap < FULL_ACCESS_RANK
  if (!workMode && !capped && !step) return null
  const before = nativeModeOption(initial)
  // A step can inherit a Full access preference that the agent declines in this folder.
  const pick = step && before && !capped ? live.startValues[before.id] : null
  const wanted =
    workMode ?? (typeof pick === 'string' && isFullAccessMode(pick, agentId) ? pick : null)
  const current = live.thread.session.config
  const option = nativeModeOption(current)
  if (
    capped &&
    (disconnected ||
      !option ||
      option.pending ||
      typeof option.value !== 'string' ||
      !unrankedModeAllowed(option.value, cap, agentId) ||
      (workMode && before && isValueOf(before, workMode) && option.value !== workMode))
  ) {
    throw new HostError('restricted', t('session.startedModeFailed', { agent: agentId }))
  }
  if (wanted && option?.value !== wanted) {
    // The generic missing-option check would otherwise hold the first message.
    if (before && live.startValues[before.id] === wanted) delete live.startValues[before.id]
    return lostValuesNotice(
      before
        ? lostValues([{ ...before, value: wanted }], current)
        : [{ type: 'select', option: 'Mode', wanted, actual: null }],
      { subject: 'start' },
    )
  }
  if (
    !capped ||
    typeof before?.value !== 'string' ||
    unrankedModeAllowed(before.value, cap, agentId)
  )
    return null
  return lostValuesNotice(lostValues([before], current), { subject: 'start' })
}

/** Only release the saved start after the agent confirms its permission controls. */
export function finishFirstStart(
  live: Live,
  config: readonly ConfigOption[],
  values: Record<string, string | boolean>,
  restored?: readonly ConfigOption[],
): void {
  const { record } = live
  if (!record.pendingFirstStart) return
  const mode = values[modeOptionId(record.agentId) ?? 'mode'] ?? values[SYNTHETIC_MODE_ID]
  if (
    (mode && !config.some((option) => option.category === 'mode' && option.value === mode)) ||
    (values.auto_approve === false &&
      !config.some((option) => option.id === 'auto_approve' && option.value === false))
  ) {
    throw new HostError('restricted', t('session.startedModeFailed', { agent: record.agentId }))
  }
  if (restored) {
    const detail = lostValuesMessage(lostValues(restored, config))
    if (detail) throw new HostError('agent_error', detail)
  }
  delete record.pendingFirstStart
}

/** The values a prepared session was meant to start with and does not hold, and why. */
export function unmetValues(
  wanted: Record<string, string | boolean>,
  own: readonly ConfigOption[],
  config: readonly ConfigOption[],
  cached: readonly ConfigOption[],
): StartNotice[] {
  const out: StartNotice[] = []
  for (const [id, value] of Object.entries(wanted)) {
    const resolved = resolveStartOption(config, id, value, { carryThoughtLevel: false })
    if (resolved) {
      if (resolved.option.value === resolved.value) continue
      out.push({
        reason: isValueOf(resolved.option, resolved.value) ? 'refused' : 'not_offered',
        optionId: resolved.option.id,
        category: resolved.option.category,
        option: resolved.option.name,
        type: resolved.option.type,
        wanted: nameOf(resolved.option, resolved.value, cached),
        actual: nameOf(resolved.option, resolved.option.value, cached),
      })
      continue
    }
    const known = own.find((o) => o.id === id) ?? cached.find((o) => o.id === id)
    if (!known) continue
    // Per-model capability options (`thought_level` and `model_config`) are legitimately omitted
    // by models that do not support them (e.g. Antigravity Orchestrator or Codex models without
    // speed tiers); skip them here just as `adoptPrepared` and `create` do.
    if (known.category === 'thought_level' || known.category === 'model_config') continue
    if (isInactiveWhenMissing(known, value)) continue
    out.push({
      reason: 'not_offered',
      optionId: id,
      category: known.category,
      option: known.name,
      type: known.type,
      wanted: nameOf(known, value, cached),
      actual: null,
    })
  }
  return out
}

/**
 * Harness-managed persistent `allow_always` options that write outside Kettu's revocable Bot
 * grants (e.g. Claude Code `.claude/settings.local.json`, Codex persistent approval store,
 * OpenCode persistent permission rules, Cline auto-approve rules). Stripped on Bot MCP prompts
 * where Kettu offers its own revocable Bot-scoped `KETTU_ALLOW_BOT_MCP_OPTION_ID`.
 */
export function isPersistentHarnessAlwaysOption(
  harness: HarnessId,
  option: PermissionOption,
): boolean {
  if (option.kind !== 'allow_always') return false
  return (
    (harness === 'claude-code' && option.id === 'allow-with-updates') ||
    (harness === 'codex' && option.id === 'allow_always') ||
    (harness === 'opencode' && option.id === 'allow-always') ||
    (harness === 'cline' && option.id === 'allow-always')
  )
}
