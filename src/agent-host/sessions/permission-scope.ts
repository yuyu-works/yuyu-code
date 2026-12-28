// Automatic answers for tool requests in a session's project and granted folders.
import {
  effectiveModeOf,
  effectiveTaskPermissionLevel,
  type WorkflowPermissionMode,
} from '@shared/permission-modes'
import type { PermissionScope } from '@shared/routines'
import { harnessOf, type ThreadEntry, type ToolEntry } from '@shared/thread'
import { riskyRequest } from '../command-safety'
import type { PermissionRequest } from '../connection'
import { ambiguousMappedPath } from '../mapped-paths'
import { resolvedScopeAnswer, type ScopeCheckOptions } from '../routines/scope'
import { isRanked, modeRank } from '../started-mode'
import { STEP_SCOPE } from './constants'
import type { SessionManagerDeps } from './deps'
import type { SessionRecord } from '../storage'
import type { Live } from './live'
import { workDir } from './worktree-records'

// A paired step is created through sessions.create and keeps its remote starter.
export function readOnlyStepLevel(record: SessionRecord): WorkflowPermissionMode | undefined {
  if (record.origin !== 'task' && !(record.origin === 'user' && record.remoteStartedBy))
    return undefined
  const policy = record.permissionPolicy
  return policy?.readOnlyTaskLevel ?? (policy?.readOnly ? 'ask' : undefined)
}

export class SessionPermissionScope {
  constructor(private readonly deps: SessionManagerDeps) {}

  /** Also cover grants that bypass the normal filesystem scope check. */
  ambiguous(live: Live, entry: ThreadEntry | undefined): boolean {
    return (
      this.deps.platform === 'win32' &&
      entry?.kind === 'tool' &&
      entry.locations.some(({ path }) => ambiguousMappedPath(path, live.launchMapping))
    )
  }

  private answer(
    live: Live,
    scope: PermissionScope,
    entry: ToolEntry,
    request: PermissionRequest,
    readRoots: readonly string[] = [],
    options?: ScopeCheckOptions,
  ): string | null {
    return resolvedScopeAnswer(
      scope,
      workDir(live.record),
      {
        toolKind: entry.toolKind,
        locations: entry.locations.map((location) => location.path),
        options: request.options,
      },
      this.deps.platform,
      readRoots,
      { ...options, launchMapping: live.launchMapping },
    )
  }

  /** Extra readable and writable roots configured for a routine or Bot session. */
  extraRoots(live: Live): { readRoots: string[]; writeRoots: string[] } {
    const bot = live.record.bot
    const readRoots = bot
      ? (this.deps.botReadRoots?.(bot.botId, live.id) ?? [])
      : live.routineReadRoots
    const writeRoots = bot ? (this.deps.botWriteRoots?.(bot.botId, live.id) ?? []) : []
    return { readRoots: [...new Set(readRoots)], writeRoots: [...new Set(writeRoots)] }
  }

  /** The `allow_once` option the run's scope allows, or null when the request waits. */
  routineAnswer(
    live: Live,
    scope: PermissionScope,
    request: PermissionRequest,
    allowOutsideReads: boolean,
  ): string | null {
    // A plan, user question and an MCP server's request are the user's to answer, whatever the scope.
    if (request.plan !== undefined || request.elicitation || request.questions) return null
    if (request.unlisted || request.askedByPlugin) return null
    // Full access asks nothing, so there the agent's own ask rules do not count either.
    if (request.mustAsk && !allowOutsideReads) return null
    const entry = live.thread.byId[request.toolEntryId]
    if (entry?.kind !== 'tool') return null
    if (live.record.origin === 'bot_work' && request.risk === 'destructive') {
      return null
    }
    const { readRoots, writeRoots } = this.extraRoots(live)
    return this.answer(live, scope, entry, request, readRoots, { allowOutsideReads, writeRoots })
  }

  /**
   * Resolves the automatic `allow_once` answer for a workflow step (or policy-governed unranked
   * sub/remote session) according to its unified `WorkflowPermissionMode`:
   * - `full-access`: the caller has already handled direct owner requests.
   * - `auto`: auto-approves non-risky in-workspace edits, commands and web fetches only when the
   *   harness is unranked or clamped below rank 3; native rank-3 harnesses keep their own boundary.
   * - `accept-edits`: auto-approves non-risky in-workspace reads/edits only when the harness is
   *   unranked or clamped below rank 2; never auto-approves shell commands.
   * - `ask`: never auto-approves; always prompts the user.
   * - `null` (legacy task without a policy): falls back to non-risky in-workspace `STEP_SCOPE`.
   */
  stepAnswer(live: Live, request: PermissionRequest): string | null {
    if (
      request.plan !== undefined ||
      request.elicitation ||
      request.questions ||
      request.nonBlocking ||
      request.mustAsk ||
      request.askedByPlugin
    ) {
      return null
    }
    const entry = live.thread.byId[request.toolEntryId]
    if (entry?.kind === 'tool' && entry.question !== undefined) return null
    const policy = live.taskPermission ?? live.record.permissionPolicy ?? null
    const level = effectiveTaskPermissionLevel({
      agentId: live.record.agentId,
      config: live.thread.session.config,
      policy,
    })
    if (level === 'full-access' || level === 'ask') return null
    if (entry?.kind !== 'tool') return null
    const heuristicRisky = riskyRequest(entry.toolKind, entry.rawInput, request.shell)
    if (request.risk === 'destructive' || request.risk === 'risky' || heuristicRisky) {
      return null
    }
    const harness = harnessOf(live.record.agentId)
    const liveEffective = effectiveModeOf(live.record.agentId, live.thread.session.config)
    const liveRank =
      isRanked(harness) && liveEffective && !liveEffective.planning
        ? modeRank(harness, liveEffective.value)
        : null
    if (level === 'auto') {
      if (liveRank !== null && liveRank >= 3) return null
      return this.answer(live, { level: 'commands', web: true }, entry, request)
    }
    if (level === 'accept-edits') {
      if (liveRank !== null && liveRank >= 2) return null
      return this.answer(live, { level: 'edit', web: false }, entry, request)
    }
    if (live.record.origin !== 'task' || !this.deps.task?.current?.working(live.id)) {
      return null
    }
    return this.answer(live, STEP_SCOPE, entry, request)
  }
}
