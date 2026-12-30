// Pure helpers for persisted/live permission mode rank extraction, top-level native/unranked
// handoff caller permission derivation (#13319), and Bot workspace `additionalDirectories`
// resolution (#13521).

import { harnessOf, type AgentId } from '@shared/agents'
import {
  grantLevelOfWorkflowPermission,
  isTrustedBotWorkSource,
  minGrantLevel,
  requestedModeGrantLevel,
  scopeOfLevel,
} from '@shared/bot-grants'
import type { BotGrantLevel, BotRequestSourceKind } from '@shared/bots'
import {
  CODEX_COLLABORATION_OPTION_ID,
  effectiveModeOf,
  isReadOnlyModeValue,
  modeOptionIdFor,
  permissionModeRank,
  widestAllowedRankedMode,
  workflowPermissionRank,
  type ModeRank,
  type TaskPermissionPolicy,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import type { Platform } from '@shared/platform'
import type { PermissionScope } from '@shared/routines'
import { piPermissionModesEnabled, type HostSettings } from '@shared/settings'
import type { ConfigOption, FromSession, ToolEntry } from '@shared/thread'
import { workRequestContent, workRequestInput } from '../bots/work-permissions'
import { isInside, pathKey, samePath } from '../paths'
import { withinResolvedScope } from '../routines/scope'
import { SYNTHETIC_MODE_ID } from '../session-updates'
import { isRanked, starterRank } from '../started-mode'
import type { SessionRecord } from '../storage'
import type { TurnOrigin } from '../turn-origin'
import { isSyntheticOnlyConfig } from './config-values'
import type { BotWorkPermissionReason, BotWorkPermissionSnapshot } from './deps'
import type { Live } from './live'
import { parentOrFormer } from './top-level'
import { workDir } from './worktree-records'

/** Match remote dispatch even when a peer supplied only one of the outside-origin fields. */
export function trustedBotWorkSource(
  kind: BotRequestSourceKind | undefined,
  from?: FromSession,
): BotRequestSourceKind | undefined {
  if (
    !isTrustedBotWorkSource(kind) ||
    from?.outside ||
    from?.turnOrigin === 'outside' ||
    from?.ceiling != null ||
    from?.webhookCall !== undefined ||
    from?.channelMessage !== undefined
  ) {
    return undefined
  }
  return kind
}

/** Keep the capped routine scope if the target would round the grant down to a lower mode. */
export function needsRoutineScope(agentId: AgentId, tier: WorkflowPermissionMode): boolean {
  if (tier !== 'auto' && tier !== 'accept-edits') return false
  const harness = harnessOf(agentId)
  if (!isRanked(harness)) return true
  const rank = workflowPermissionRank(tier)
  const mode = widestAllowedRankedMode(harness, rank, false, null)
  return mode === null || permissionModeRank(harness, mode) !== rank
}

/** Reads the permission mode string persisted in `record.config`, if any. */
export function storedModeOfRecord(
  record: Pick<SessionRecord, 'agentId' | 'config'>,
  cachedModeId: string | null | undefined,
): string | undefined {
  const saved = record.config
  if (!saved) return undefined
  const knownId = modeOptionIdFor(record.agentId)
  const fromKnown = knownId !== null ? saved[knownId] : undefined
  if (typeof fromKnown === 'string') return fromKnown
  const fromSynthetic = saved[SYNTHETIC_MODE_ID]
  if (typeof fromSynthetic === 'string') return fromSynthetic
  const fromCached = cachedModeId ? saved[cachedModeId] : undefined
  if (typeof fromCached === 'string') return fromCached
  return knownId === null && typeof saved.mode === 'string' ? saved.mode : undefined
}

/** Reads the saved mode rank from `record.config` and reports whether a mode key was persisted. */
export function savedModeRankOfRecord(
  record: Pick<SessionRecord, 'agentId' | 'config'>,
  settings: HostSettings,
  cachedModeId: string | null | undefined,
): { hasMode: boolean; rank: ModeRank | null } {
  const harness = harnessOf(record.agentId)
  const saved = record.config
  const piNative = harness === 'pi' && !piPermissionModesEnabled(settings)
  if (!saved) return { hasMode: false, rank: isRanked(harness) && !piNative ? 1 : null }
  const rawMode = storedModeOfRecord(record, cachedModeId)
  const planning =
    rawMode === 'plan' || (harness === 'codex' && saved[CODEX_COLLABORATION_OPTION_ID] === 'plan')
  const hasMode = rawMode !== undefined || planning
  if (piNative && rawMode === undefined) return { hasMode, rank: null }
  if (!isRanked(harness)) return { hasMode, rank: planning ? 1 : null }
  return { hasMode, rank: starterRank(harness, rawMode, planning) }
}

/** Resolves `starterRank` from a session's live or restored `ConfigOption[]`. */
export function starterRankFromConfig(
  agentId: AgentId,
  config: readonly ConfigOption[],
  settings: HostSettings,
): ModeRank | null {
  const harness = harnessOf(agentId)
  const effective = effectiveModeOf(agentId, config)
  if (harness === 'pi' && effective === null && !piPermissionModesEnabled(settings)) {
    return null
  }
  if (!isRanked(harness)) {
    // Unranked agents in an explicit plan mode (e.g. OpenCode/Cline `plan`) stay capped to rank 1.
    return effective?.planning ? 1 : null
  }
  return starterRank(harness, effective?.value, effective?.planning === true)
}

export interface NativeCallerLevelInput {
  record: Pick<
    SessionRecord,
    | 'agentId'
    | 'origin'
    | 'parentId'
    | 'formerParentId'
    | 'ownerDelegatedFullAccess'
    | 'ownerDelegatedTraeEdits'
    | 'startedBy'
    | 'remoteStartedBy'
    | 'side'
    | 'startedOutside'
    | 'bot'
    | 'config'
    | 'permissionPolicy'
  > | null
  prepared: boolean
  liveConfig: readonly ConfigOption[] | null
  cachedModeId: string | null | undefined
  settings: HostSettings
  turnOrigin: TurnOrigin
  outsideHeld: boolean
  botTurn: boolean
  routineScope: PermissionScope | null
  hasStartedMode: boolean
  taskPermission: TaskPermissionPolicy | null
  isReadOnlyOrPlan: boolean
}

/**
 * Resolves the effective `handoff_to_bot` caller permission level for a verified top-level user
 * session whose `starterRank()` intentionally returns `null`:
 * - Top-level Pi sessions running with default `agents.pi.permissionModes !== true` and no active
 *   or persisted explicit mode option (matching `start_session` child inheritance).
 * - Top-level non-plan user sessions on unranked harnesses (e.g. OpenCode `build` or Kimi
 *   `auto`/`yolo`), mapped through any explicit mode ceiling on that harness.
 *
 * Strictly returns `null` (fail-closed) for ranked harnesses, Pi with `permissionModes: true`,
 * derived/child/Bot/routine/task/side/outside/restricted sessions, or any active read-only/plan
 * restriction.
 */
export function resolveNativeCallerLevel(input: NativeCallerLevelInput): BotGrantLevel | null {
  const { record } = input
  if (!record || input.prepared) return null
  if (record.origin !== 'user') return null
  if (
    parentOrFormer(record) !== null ||
    record.ownerDelegatedFullAccess !== undefined ||
    record.ownerDelegatedTraeEdits !== undefined ||
    record.startedBy !== undefined ||
    record.remoteStartedBy !== undefined ||
    record.side !== undefined ||
    record.startedOutside === true ||
    record.bot !== undefined
  ) {
    return null
  }
  if (
    input.turnOrigin === 'outside' ||
    input.outsideHeld ||
    input.botTurn ||
    input.routineScope !== null ||
    input.hasStartedMode ||
    input.isReadOnlyOrPlan
  ) {
    return null
  }

  let policyCap: BotGrantLevel = 'full'
  for (const policy of [input.taskPermission, record.permissionPolicy]) {
    if (!policy) continue
    if (policy.readOnly) return 'read'
    policyCap = minGrantLevel(
      policyCap,
      policy.level != null ? grantLevelOfWorkflowPermission(policy.level) : null,
      policy.ceiling != null ? grantLevelOfWorkflowPermission(policy.ceiling) : null,
      requestedModeGrantLevel(policy.agentId ?? record.agentId, policy.mode),
    )
  }

  const harness = harnessOf(record.agentId)
  const hasLiveConfig =
    input.liveConfig !== null &&
    input.liveConfig.length > 0 &&
    !isSyntheticOnlyConfig(input.liveConfig)
  const liveEffective = hasLiveConfig ? effectiveModeOf(record.agentId, input.liveConfig!) : null
  const storedMode = storedModeOfRecord(record, input.cachedModeId)

  if (harness === 'pi' && !piPermissionModesEnabled(input.settings)) {
    if (hasLiveConfig) {
      if (
        liveEffective !== null ||
        input.liveConfig?.some((option) => option.category === 'mode')
      ) {
        return null
      }
    } else if (storedMode !== undefined) {
      return null
    }
    return policyCap
  }

  if (isRanked(harness)) return null

  const rawMode = hasLiveConfig ? liveEffective?.value : storedMode
  if (typeof rawMode === 'string' && rawMode.trim() !== '') {
    const trimmed = rawMode.trim()
    if (isReadOnlyModeValue(trimmed) || trimmed.toLowerCase() === 'plan') {
      return 'read'
    }
    if (harness === 'opencode') {
      // OpenCode also lists custom primary agent IDs here. Only interpret known presets.
      if (trimmed === 'build') return policyCap
      if (trimmed !== 'default' && trimmed !== 'ask' && trimmed !== 'accept-edits') return null
    }
    const modeLevel = requestedModeGrantLevel(record.agentId, trimmed)
    if (modeLevel !== null) return minGrantLevel(modeLevel, policyCap)
  }
  // An unknown mode or a missing option on an unranked agent proves no native grant.
  return null
}

/**
 * Merges a local writable non-worktree `bot_work` session's granted `botWriteRoots` into
 * `additionalDirectories` so agent sandboxes (Claude Code, Codex, Pi, ACP harnesses with
 * `additionalDirectories`) allow writes into granted non-Git projects and extra folders.
 * Read-only, worktree, and cross-host `bot_work` sessions never receive extra write directories.
 */
export function resolveBotWorkspaceAdditionalDirectories(params: {
  record: Pick<
    SessionRecord,
    'origin' | 'worktree' | 'agentWorktree' | 'bot' | 'botWorkPermission' | 'permissionPolicy'
  >
  cwd: string
  extraRoots: readonly string[]
  botWriteRoots: readonly string[]
  routineScopeLevel: PermissionScope['level'] | null
  isReadOnlyOrPlan: boolean
  platform: Platform
}): string[] {
  const { record, cwd, extraRoots, botWriteRoots, routineScopeLevel, isReadOnlyOrPlan, platform } =
    params
  const merged: string[] = [...extraRoots]
  const isLocalNonWorktreeBotWork =
    record.origin === 'bot_work' &&
    !record.worktree &&
    !record.agentWorktree &&
    record.bot !== undefined &&
    (record.bot.homeHostId === undefined || record.bot.homeHostId === null)
  if (!isLocalNonWorktreeBotWork || botWriteRoots.length === 0) {
    return merged
  }
  if (
    routineScopeLevel === 'read' ||
    record.botWorkPermission?.level === 'read' ||
    record.permissionPolicy?.level === 'ask' ||
    record.permissionPolicy?.ceiling === 'ask' ||
    record.permissionPolicy?.readOnly ||
    isReadOnlyOrPlan
  ) {
    return merged
  }

  const seen = new Set(merged.map((dir) => pathKey(dir, platform)))
  for (const raw of botWriteRoots) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (cwd && (samePath(trimmed, cwd, platform) || isInside(trimmed, cwd, platform))) continue
    const key = pathKey(trimmed, platform)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(trimmed)
  }
  return merged
}

/** Classifies a pending Bot work session request and whether the Bot can self-approve it. */
export function classifyBotWorkPermission(params: {
  live: Pick<Live, 'record' | 'routineScope' | 'launchMapping'>
  tool: ToolEntry | undefined
  permission: Pick<
    NonNullable<ToolEntry['permission']>,
    'questions' | 'plan' | 'elicitation' | 'risky' | 'risk'
  >
  platform: Platform
  readRoots: readonly string[]
  writeRoots: readonly string[]
}): Pick<BotWorkPermissionSnapshot, 'reason' | 'requiresUser'> {
  const { live, tool, permission, platform, readRoots, writeRoots } = params
  const toolKind = tool?.toolKind ?? 'other'
  const locations = tool?.locations ?? []
  let reason: BotWorkPermissionReason
  let requiresUser: boolean
  if (permission.questions && permission.questions.length > 0) {
    reason = 'question'
    requiresUser = false
  } else if (permission.plan !== undefined) {
    reason = 'plan'
    requiresUser = false
  } else if (permission.elicitation) {
    reason = 'elicitation'
    requiresUser = true
  } else if (permission.risky || (permission.risk && permission.risk !== 'safe')) {
    reason = 'risky'
    requiresUser = true
  } else {
    const policyLevel = live.record.permissionPolicy?.level ?? null
    const effectiveScope =
      live.routineScope ??
      (policyLevel !== null
        ? scopeOfLevel(
            policyLevel === 'full-access' || policyLevel === 'auto'
              ? 'commands'
              : policyLevel === 'accept-edits'
                ? 'write'
                : 'read',
          )
        : null)
    const scopeOptions = { writeRoots, launchMapping: live.launchMapping }
    const inGrant =
      effectiveScope !== null &&
      withinResolvedScope(
        effectiveScope,
        workDir(live.record),
        { toolKind, locations: locations.map((loc) => loc.path) },
        platform,
        readRoots,
        scopeOptions,
      )
    if (!inGrant) {
      const outsidePath =
        locations.length > 0 &&
        effectiveScope !== null &&
        withinResolvedScope(
          { ...effectiveScope, level: 'commands', web: true },
          workDir(live.record),
          { toolKind, locations: locations.map((loc) => loc.path) },
          platform,
          readRoots,
          scopeOptions,
        ) === false
      reason = outsidePath ? 'outside_scope' : 'above_grant'
      requiresUser = true
    } else {
      reason = 'other'
      requiresUser = false
    }
  }
  return { reason, requiresUser }
}

export function buildBotWorkPermissionSnapshot(params: {
  live: Pick<Live, 'id' | 'record' | 'routineScope' | 'launchMapping'>
  requestId: string
  tool: ToolEntry | undefined
  permission: NonNullable<ToolEntry['permission']>
  mcpTool?: { server: string; tool: string } | null
  workDecision?: Pick<BotWorkPermissionSnapshot, 'reason' | 'requiresUser'>
  hostId: string | null
  platform: Platform
  defaultTitle: string
  readRoots: readonly string[]
  writeRoots: readonly string[]
}): BotWorkPermissionSnapshot | null {
  const { live, requestId, tool, permission, mcpTool, hostId, defaultTitle } = params
  const bot = live.record.bot
  if (!bot) return null
  const decision = params.workDecision ?? classifyBotWorkPermission(params)
  const content = workRequestContent(permission, tool?.content)
  return {
    workSessionId: live.id,
    botId: bot.botId,
    ...(bot.requestId ? { botRequestId: bot.requestId } : {}),
    requestId,
    toolEntryId: tool?.id ?? '',
    toolTitle: tool?.title ?? defaultTitle,
    ...(tool?.titleTemplate ? { toolTitleTemplate: tool.titleTemplate } : {}),
    toolKind: tool?.toolKind ?? 'other',
    agentId: live.record.agentId,
    hostId,
    hostName: null,
    projectPath: live.record.projectPath,
    ...workRequestInput(tool),
    ...(content.length > 0 ? { content } : {}),
    permission,
    ...decision,
    ...(mcpTool ? { mcpTool } : {}),
    ...(live.record.origin === 'routine' ? { requiresUser: true, userOnly: true as const } : {}),
  }
}
