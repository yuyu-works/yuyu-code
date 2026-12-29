// Automatic answers for tool requests in a session's project and granted folders.
import { isMcpToolDisplay } from '@shared/mcp-call'
import os from 'node:os'
import {
  canonicalizePathSync,
  isInsideDir,
  isSensitiveReadPath,
  sensitiveReadGlob,
} from '../acp/agy-auto-policy'
import { readOnlySteps } from '../read-only-command'
import {
  hasReadOnlySandbox,
  effectiveModeOf,
  effectiveTaskPermissionLevel,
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
import type { Live } from './live'
import { workDir } from './worktree-records'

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
    // Claude Grep historically supplied no scope locations. Its new path is
    // for checking the explicit grant only, never a reason to skip the first card.
    const grep = request.toolName === 'Grep' && harnessOf(live.record.agentId) === 'claude-code'
    const localReadStep =
      scope.level === 'read' &&
      live.record.origin === 'task' &&
      (live.taskPermission ?? live.record.permissionPolicy)?.readOnly
    return resolvedScopeAnswer(
      scope,
      workDir(live.record),
      {
        toolKind: entry.toolKind,
        locations: grep
          ? []
          : entry.locations.map(({ path }) =>
              localReadStep && /^~(?:[/\\]|$)/.test(path) ? os.homedir() + path.slice(1) : path,
            ),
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

  /** One eligibility check for the visible offer and every later automatic answer. */
  readOnlyStepAnswer(live: Live, request: PermissionRequest): string | null {
    const { record } = live
    if (
      record.origin !== 'task' ||
      !record.task ||
      !(live.taskPermission ?? record.permissionPolicy)?.readOnly ||
      live.routineScope?.level !== 'read' ||
      hasReadOnlySandbox(harnessOf(record.agentId)) ||
      request.plan !== undefined ||
      request.questions ||
      request.elicitation ||
      request.nonBlocking ||
      request.mustAsk ||
      request.askedByPlugin ||
      request.unlisted ||
      request.requireTraeApproval ||
      request.risk === 'risky' ||
      request.risk === 'destructive' ||
      request.mcpTool !== undefined ||
      (request.toolName && isMcpToolDisplay({ title: request.toolName }))
    )
      return null
    const entry = live.thread.byId[request.toolEntryId]
    if (
      entry?.kind !== 'tool' ||
      entry.question !== undefined ||
      this.ambiguous(live, entry) ||
      isMcpToolDisplay(entry)
    )
      return null
    const { platform } = this.deps
    let cwd = workDir(record)
    const home = os.homedir()
    const canonicalHome = canonicalizePathSync(home, null, platform, home)
    if (!canonicalHome) return null
    const protectedPath = (value: string, glob: boolean): boolean => {
      const target = canonicalizePathSync(value, cwd, platform, home)
      return (
        target === null ||
        isInsideDir(canonicalHome, target, platform) ||
        /(?:^|[/\\])proc[/\\].*[/\\]environ$/i.test(target) ||
        isSensitiveReadPath(value, cwd, platform, home, null) ||
        (glob && sensitiveReadGlob(value))
      )
    }
    if (protectedPath(cwd, false)) return null
    const { toolKind, rawInput } = entry
    if (toolKind === 'execute') {
      if (
        !rawInput ||
        entry.commandInput ||
        rawInput.length > 64 * 1024 ||
        rawInput.endsWith('\n…')
      )
        return null
      const steps = readOnlySteps(rawInput, request.shell)
      if (!steps) return null
      for (const [index, step] of steps.entries()) {
        let command = step.findIndex(({ text }) => !/^[A-Za-z_]+=/.test(text))
        while (step[command]?.text.split('/').pop() === 'timeout') command += 2
        const name = step[command]?.text.split('/').pop()?.toLowerCase()
        // Paths supplied through the pipe are not available for individual checks.
        if (name === 'xargs') {
          let at = command + 1
          while (step[at]?.text.startsWith('-')) {
            at += /^-(?:[nPLI]|-max-args|-max-procs)$/.test(step[at]!.text) ? 2 : 1
          }
          if (
            !/^(ls|stat|echo|printf|basename|dirname|realpath|readlink|du)$/.test(
              step[at]?.text ?? '',
            )
          )
            return null
        }
        for (const { text, glob } of step) {
          if (/^(?:.*[/\\])?(?:env|printenv)$/i.test(text) || /^env:/i.test(text)) return null
          // A search for comment markers is not a recursive scan of the root.
          const unsafe = (word: string) => word !== '' && word !== '//' && protectedPath(word, glob)
          if (unsafe(text)) return null
          const separator = text.search(/[=:]/)
          if (separator >= 0 && unsafe(text.slice(separator + 1))) return null
        }
        if (index === steps.length - 1 || !['cd', 'sl', 'set-location'].includes(name ?? ''))
          continue
        const args = step.slice(command + 1)
        if (args[0]?.text === '--') args.shift()
        const dir = args[0]
        if (
          args.length !== 1 ||
          !dir ||
          dir.glob ||
          dir.text.startsWith('-') ||
          dir.text.includes('$')
        )
          return null
        const next = canonicalizePathSync(dir.text, cwd, platform, home)
        if (!next) return null
        cwd = next
      }
    } else if (toolKind === 'read' || toolKind === 'search') {
      if (
        !entry.locations.length ||
        entry.locations.some((loc) => protectedPath(loc.path, true)) ||
        (request.searchGlob && protectedPath(request.searchGlob, true))
      )
        return null
    } else return null
    return request.options.find((o) => o.kind === 'allow_once')?.id ?? null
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
   * - `full-access`: only an active routine can use its explicit policy here.
   * - `auto`: auto-approves non-risky in-workspace edits, commands and web fetches only when the
   *   harness is unranked or clamped below rank 3; native rank-3 harnesses keep their own boundary.
   * - `accept-edits`: auto-approves non-risky in-workspace reads/edits only when the harness is
   *   unranked or clamped below rank 2; never auto-approves shell commands.
   * - `ask`: never auto-approves; always prompts the user.
   * - `null` (legacy task without a policy): falls back to non-risky in-workspace `STEP_SCOPE`.
   */
  stepAnswer(live: Live, request: PermissionRequest, fullAccessRoutine: boolean): string | null {
    if (
      request.plan !== undefined ||
      request.elicitation ||
      request.questions ||
      request.nonBlocking ||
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
    if (level === 'full-access') {
      if (!fullAccessRoutine) return null
      return request.options.find((option) => option.kind === 'allow_once')?.id ?? null
    }
    if (request.mustAsk || level === 'ask') return null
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
