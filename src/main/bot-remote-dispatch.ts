import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { hostKnownSince, SINCE_KETTU_0_1_107, SINCE_KETTU_0_2_0 } from '@shared/yuyu/kettu-version'
// 桌面端主进程与 Headless Daemon 共用的 Bot 跨主机调度与远端桥接分发器：
// 统一路由全部 BotRemoteCall 变体，透传权限范围与归属元数据，对旧版远端主机安全降级，
// 并借助 TypeScript 穷尽检查防止桌面端与 Daemon 再次出现分支漂移。

import path from 'node:path'
import {
  MAX_ARCHIVED_LIST_LIMIT,
  type AgentStatus,
  type ArchivedSessionsPage,
  type ArchivedSessionsStats,
  type HostParams,
  type Project,
  type SessionSummary,
  type SessionSummaryResult,
} from '@shared/agent-host'
import type { ArtifactSummary } from '@shared/artifacts'
import { normalizeWorktreeBaseBranch } from '@shared/branch-name'
import {
  botProjectBasename,
  checkBotExtraFolderSafety,
  countHostWorkingSessions,
  isExternalBotSource,
  isHomeRelativeBotFolderPath,
  isRestrictedBotScope,
  lastTurnError,
  normalizeBotDeliverables,
  type BotAccountContextData,
  type BotCheckFolderResult,
  type BotDeliverable,
  type BotDeliverableArtifactType,
  type BotGrantLevel,
  type BotHostTarget,
  type BotList,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRemoteEvent,
  type BotRemoteRequestSessionMatch,
  type BotWorkSessionState,
} from '@shared/bots'
import type { BotRemoteHandoffEvent, RemoteHostBots } from '@shared/bot-remote-handoff'
import {
  botWorktreeForLevel,
  grantLevelOfScope,
  grantLevelOfWorkflowPermission,
  isTrustedBotWorkSource,
  minGrantLevel,
  remoteBotPermissionMode,
  requestedModeGrantLevel,
  scopeLevelOf,
} from '@shared/bot-grants'
import { workerOfSummary } from '@shared/bot-worker'
import { EMPTY_TURN, endedEmpty } from '@shared/empty-reply'
import {
  resolveRemoteHostTargetProjects,
  resolveToolAgentStatus,
  toHostTargetProject,
} from '@shared/host-dispatch'
import type { WorktreeInspection } from '@shared/git'
import type { Platform } from '@shared/platform'
import { isBotWorkRulesContext } from '@shared/prompt-headers'
import { hostIsSince } from '@shared/project-menu'
import { formatPortErrorMessage, isPortError } from '@shared/port-rpc'
import type { PathCompletion } from '@shared/remote/host-admin'
import {
  canWaitForHostPort,
  hostDisplayName,
  isHostOnDemandStandby,
  isHostOnDemandWakeable,
  type HostStatus,
} from '@shared/remote/hosts'
import {
  ARCHIVED_SESSIONS_LAZY_FEATURE,
  SESSION_AUTHORIZED_ROOT_FEATURE,
  SESSION_SCOPE_FEATURE,
} from '@shared/remote/protocol'
import type { OlderPage, SessionSnapshot, ThreadEntry } from '@shared/thread'
import { isTurnOrigin, type TurnOrigin } from '@shared/turn-origin'
import { pathKey } from '../agent-host/paths'
import { sameWorktreeState } from '../agent-host/worktrees/held-work'
import {
  messageNeedsUpdate,
  moveNeedsUpdate,
  resumeUnsure,
  supportsVerifiedBotMove,
  tellsRepeats,
} from './outdated-host'
import {
  hasOutsideOrigin,
  isRemoteOfflineError,
  isUnknownRemoteMethod,
  isUnpairedHost,
  unsupportedField,
} from './remote-compatibility'

export type BotDispatchRemoteCall = Extract<BotRemoteCall, { kind: 'dispatch_session' }>
export type BotCheckFolderRemoteCall = Extract<BotRemoteCall, { kind: 'check_folder' }>
export type BotReadSessionArtifactsRemoteCall = Extract<
  BotRemoteCall,
  { kind: 'read_session_artifacts' }
>
export type BotReadArtifactRemoteCall = Extract<BotRemoteCall, { kind: 'read_artifact' }>

/**
 * Per-host probe timeout for remote target discovery (well under the 10s bridge timeout) so one
 * hung or reconnecting peer degrades only itself without dropping healthy paired hosts.
 */
export const REMOTE_HOST_DISCOVERY_TIMEOUT_MS = 3_500

function settleWithinTimeout<T extends readonly unknown[]>(
  tasks: { [K in keyof T]: () => Promise<T[K]> },
  timeoutMs: number,
): Promise<{ [K in keyof T]: PromiseSettledResult<T[K]> }> {
  const count = tasks.length
  if (count === 0) {
    return Promise.resolve([] as unknown as { [K in keyof T]: PromiseSettledResult<T[K]> })
  }
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REMOTE_HOST_DISCOVERY_TIMEOUT_MS
  return new Promise((resolve) => {
    const timeoutError = new Error(`Remote host discovery timed out after ${effectiveTimeoutMs} ms`)
    const results: PromiseSettledResult<unknown>[] = Array.from({ length: count }, () => ({
      status: 'rejected' as const,
      reason: timeoutError,
    }))
    let remaining = count
    let finished = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (): void => {
      if (finished) return
      finished = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve(results as { [K in keyof T]: PromiseSettledResult<T[K]> })
    }
    timer = setTimeout(finish, effectiveTimeoutMs)
    timer.unref?.()

    for (let i = 0; i < count; i++) {
      let promise: Promise<unknown>
      try {
        promise = Promise.resolve(tasks[i]!())
      } catch (error) {
        promise = Promise.reject(error)
      }
      promise.then(
        (value) => {
          if (finished) return
          results[i] = { status: 'fulfilled', value }
          remaining -= 1
          if (remaining === 0) finish()
        },
        (reason: unknown) => {
          if (finished) return
          results[i] = { status: 'rejected', reason }
          remaining -= 1
          if (remaining === 0) finish()
        },
      )
    }
  })
}

/**
 * Builds live `BotHostTarget` snapshots for paired remote hosts. `load.workingSessions` uses
 * `countHostWorkingSessions` so local and remote hosts report the same active session count
 * (listed non-routine/non-task sessions in starting, running, or awaiting_permission status).
 */
export async function listRemoteBotTargets(params: {
  hosts: readonly HostStatus[]
  openHostIds: ReadonlySet<string>
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
  /** Per-host timeout (ms) for discovery probes; defaults to `REMOTE_HOST_DISCOVERY_TIMEOUT_MS`. */
  perHostTimeoutMs?: number
}): Promise<BotHostTarget[]> {
  const {
    hosts,
    openHostIds,
    callHost,
    perHostTimeoutMs = REMOTE_HOST_DISCOVERY_TIMEOUT_MS,
  } = params
  const known = hosts.filter((h) => !h.removed)
  return Promise.all(
    known.map(async (h): Promise<BotHostTarget> => {
      const online = openHostIds.has(h.id)
      if (!online) {
        return {
          hostId: h.id,
          name: hostDisplayName(h),
          platform: h.platform,
          ...(h.version ? { version: h.version } : {}),
          online: false,
          ...(isHostOnDemandStandby(h)
            ? { onDemand: true as const }
            : isHostOnDemandWakeable(h)
              ? { retryWake: true as const }
              : {}),
          self: false,
          projects: [],
          agents: [],
          load: null,
        }
      }
      const startedAt = Date.now()
      const [projRes, agentRes, sessRes] = await settleWithinTimeout(
        [
          () => callHost(h.id, 'projects.list', undefined) as Promise<Project[]>,
          () => callHost(h.id, 'agents.list', undefined) as Promise<AgentStatus[]>,
          () =>
            callHost(
              h.id,
              'sessions.list',
              remoteHostSupportsArchivedSessionsLazy(h) ? { excludeArchived: true } : {},
            ) as Promise<SessionSummary[]>,
        ] as const,
        perHostTimeoutMs,
      )
      const anyProbeSucceeded =
        projRes.status === 'fulfilled' ||
        agentRes.status === 'fulfilled' ||
        sessRes.status === 'fulfilled'
      if (!anyProbeSucceeded) {
        return {
          hostId: h.id,
          name: hostDisplayName(h),
          platform: h.platform,
          ...(h.version ? { version: h.version } : {}),
          online: false,
          ...(isHostOnDemandStandby(h) ? { onDemand: true as const } : {}),
          self: false,
          projects: [],
          agents: [],
          load: null,
        }
      }
      const rawProjects =
        projRes.status === 'fulfilled' && Array.isArray(projRes.value)
          ? projRes.value.filter((p) => !p.missing)
          : []
      const remainingTimeoutMs = Math.max(0, perHostTimeoutMs - (Date.now() - startedAt))
      const projects = await resolveRemoteHostTargetProjects({
        hostId: h.id,
        platform: h.platform,
        projects: rawProjects,
        callHost,
        timeoutMs: remainingTimeoutMs,
      })
      const agents =
        agentRes.status === 'fulfilled' && Array.isArray(agentRes.value)
          ? agentRes.value
              .filter((a) => !a.disabled && !a.uninstalled)
              .map((a) => ({
                id: a.id,
                name: a.name,
                ready:
                  (a.state === 'ready' || a.state === 'available') &&
                  resolveToolAgentStatus(a) === 'ready',
                mcp: a.kettuServer?.runs !== false && a.capabilities?.mcpHttp !== false,
              }))
          : []
      const workingSessions =
        sessRes.status === 'fulfilled' && Array.isArray(sessRes.value)
          ? countHostWorkingSessions(sessRes.value)
          : 0
      return {
        hostId: h.id,
        name: hostDisplayName(h),
        platform: h.platform,
        ...(h.version ? { version: h.version } : {}),
        online: true,
        self: false,
        projects,
        agents,
        load: { cpuPct: null, memPct: null, workingSessions },
      }
    }),
  )
}

/** Whether the connected remote host advertises `sessions.create` scope enforcement support. */
export function remoteHostSupportsSessionScope(host: HostStatus | undefined): boolean {
  return (
    host?.connection.state === 'online' &&
    host.connection.features?.includes(SESSION_SCOPE_FEATURE) === true
  )
}

/** Whether the connected remote host advertises `sessions.create` authorized-root containment support. */
export function remoteHostSupportsAuthorizedRoot(host: HostStatus | undefined): boolean {
  return (
    host?.connection.state === 'online' &&
    host.connection.features?.includes(SESSION_AUTHORIZED_ROOT_FEATURE) === true
  )
}

/** Whether the connected remote host advertises lazy archived session RPC support. */
export function remoteHostSupportsArchivedSessionsLazy(host: HostStatus | undefined): boolean {
  return (
    host?.connection.state === 'online' &&
    host.connection.features?.includes(ARCHIVED_SESSIONS_LAZY_FEATURE) === true
  )
}

function remoteDispatchResult(created: SessionSummary): {
  sessionId: string
  branch: string | null
  worktree?: boolean
  error?: string
  baseBranch?: string | null
  missingTools?: string[]
} {
  const wt = created.worktree
  const worktree =
    wt !== undefined
      ? wt.path !== '' && wt.state !== 'gone' && wt.state !== 'removed'
      : 'origin' in created
        ? false
        : undefined
  const error = lastTurnError(created.lastTurn)
  const baseBranch = wt ? normalizeWorktreeBaseBranch(wt.base) : undefined
  return {
    sessionId: created.id,
    branch: created.branch,
    ...(worktree !== undefined ? { worktree } : {}),
    ...(error ? { error } : {}),
    ...(baseBranch !== undefined && baseBranch !== null ? { baseBranch } : {}),
    ...(created.missingBotTools?.length ? { missingTools: created.missingBotTools } : {}),
  }
}

/**
 * Dispatches a Bot work session to an online remote host, forwarding `scope`, `bot`, and `title`.
 * Refuses the dispatch (fail-closed) if the Bot requires permission scope enforcement and the
 * remote host runs an older Kettu version without `SESSION_SCOPE_FEATURE` support.
 */
export async function dispatchRemoteBotSession(params: {
  call: BotDispatchRemoteCall
  host: HostStatus | undefined
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, host, callHost } = params
  const hostLabel = host ? hostDisplayName(host) : call.hostId

  const isTrustedBotSource =
    (!call.from || !hasOutsideOrigin(call.from)) && isTrustedBotWorkSource(call.bot.sourceKind)
  const modeLevel = isTrustedBotSource ? requestedModeGrantLevel(call.agentId, call.mode) : null
  const explicitReadOnly = modeLevel === 'read'
  const source = isTrustedBotSource ? call.bot.sourceKind : undefined
  const narrowedScopeLevel =
    modeLevel !== null
      ? minGrantLevel(
          grantLevelOfScope(call.scope.level),
          modeLevel === 'full' ? 'commands' : modeLevel,
        )
      : null
  const effectiveScope =
    narrowedScopeLevel !== null
      ? {
          level: scopeLevelOf(narrowedScopeLevel as Exclude<BotGrantLevel, 'full'>),
          web: explicitReadOnly ? true : call.scope.web,
        }
      : call.scope
  const ownerTier = remoteBotPermissionMode(source, call.scope, call.permissionMode, modeLevel)
  const needsScopeGuard = ownerTier !== 'full-access' && isRestrictedBotScope(effectiveScope)
  if (needsScopeGuard && !remoteHostSupportsSessionScope(host)) {
    return {
      ok: false,
      code: 'failed',
      message: `Remote computer "${hostLabel}" is running an older version of ${PRODUCT_NAME} that does not enforce Bot permission scopes. Upgrade ${PRODUCT_NAME} on "${hostLabel}" before dispatching work there.`,
    }
  }
  let authorizedRoots: string[] | undefined
  if (call.authorizedRoots !== undefined) {
    if (!Array.isArray(call.authorizedRoots) || call.authorizedRoots.length === 0) {
      return {
        ok: false,
        code: 'failed',
        message: 'Remote Bot dispatch requires at least one authorized root path.',
      }
    }
    if (!remoteHostSupportsAuthorizedRoot(host)) {
      return {
        ok: false,
        code: 'failed',
        message: `Remote computer "${hostLabel}" is running an older version of ${PRODUCT_NAME} that does not verify Bot authorized root containment for subdirectories. Upgrade ${PRODUCT_NAME} on "${hostLabel}" before dispatching work there.`,
      }
    }
    authorizedRoots = call.authorizedRoots
  }

  const options: Record<string, string | boolean> = {}
  if (call.model) options.model = call.model
  if (call.effort) options.thought_level = call.effort
  if (isTrustedBotSource && call.mode) options.mode = call.mode
  if (call.serviceTier) options.service_tier = call.serviceTier
  const effectiveLevel = explicitReadOnly
    ? 'read'
    : ownerTier !== null
      ? grantLevelOfWorkflowPermission(ownerTier)
      : grantLevelOfScope(effectiveScope.level)
  const useWorktree = botWorktreeForLevel(effectiveLevel, { extraFolder: call.extraFolder })
  const targetPlatform: Platform = host?.platform ?? 'linux'
  const resolvedRepositories =
    useWorktree && call.repositories && call.repositories.length > 0
      ? (() => {
          const targetPath = targetPlatform === 'win32' ? path.win32 : path.posix
          return call.repositories.map((repo) =>
            targetPath.isAbsolute(repo) ? repo : targetPath.resolve(call.projectPath, repo),
          )
        })()
      : undefined

  const createPayload: Record<string, unknown> = {
    agentId: call.agentId,
    projectPath: call.projectPath,
    prompt: [{ type: 'text', text: call.prompt }],
    title: call.title,
    scope: effectiveScope,
    ...(ownerTier ? { permissionMode: ownerTier } : {}),
    bot: call.bot,
    // Hosts before it ignore it, and older hosts that reject `from` are retried without it below.
    ...(call.from ? { from: call.from } : {}),
    // Hosts before it ignore it, and their work just has no delivery card.
    ...((useWorktree || isBotWorkRulesContext(call.context)) && call.context
      ? { botContext: call.context }
      : {}),
    ...(useWorktree && call.currentBranch ? { currentBranch: true } : {}),
    // Hosts before it ignore it, and give the session everything they have for all sessions.
    ...(call.tools ? { botTools: call.tools } : {}),
    ...(call.extraFolder ? { registerProject: false } : {}),
    ...(authorizedRoots !== undefined ? { authorizedRoots } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(call.role ? { role: call.role } : {}),
    ...(useWorktree
      ? {
          worktree: {
            base: call.baseBranch ?? 'HEAD',
            ...(resolvedRepositories ? { repositories: resolvedRepositories } : {}),
          },
        }
      : {}),
  }

  try {
    const created = (await callHost(
      call.hostId,
      'sessions.create',
      createPayload,
    )) as SessionSummary
    return { ok: true, data: remoteDispatchResult(created) }
  } catch (error) {
    if (!isPortError(error) || error.code !== 'invalid_params') return botRemoteErrorAnswer(error)
    const field = unsupportedField(error)
    if (
      call.from &&
      // Someone else's text must not start work that no longer says so.
      !hasOutsideOrigin(call.from) &&
      !isExternalBotSource(call.bot.sourceKind) &&
      (field === 'from' ||
        /^from (?:is invalid|must be a valid session origin)\.?$/i.test(error.message.trim()))
    ) {
      try {
        const retryPayload = { ...createPayload }
        delete retryPayload.from
        const created = (await callHost(
          call.hostId,
          'sessions.create',
          retryPayload,
        )) as SessionSummary
        return { ok: true, data: remoteDispatchResult(created) }
      } catch (retryError) {
        return botRemoteErrorAnswer(retryError)
      }
    }
    if (field === 'authorizedRoots' && authorizedRoots !== undefined) {
      return {
        ok: false,
        code: 'failed',
        message: `Remote computer "${hostLabel}" rejected Bot authorized root parameters (${error.message}). Upgrade ${PRODUCT_NAME} on "${hostLabel}" to enforce Bot directory containment.`,
      }
    }
    if (field === 'scope' && isRestrictedBotScope(effectiveScope)) {
      return {
        ok: false,
        code: 'failed',
        message: `Remote computer "${hostLabel}" rejected Bot scope parameters (${error.message}). Upgrade ${PRODUCT_NAME} on "${hostLabel}" to enforce Bot permissions.`,
      }
    }
    return botRemoteErrorAnswer(error)
  }
}

/** 将远端 RPC 异常统一映射为结构化 BotRemoteAnswer 错误码。 */
export function botRemoteErrorAnswer(error: unknown): BotRemoteAnswer {
  // It tells a session whose record did not read from one that is gone.
  const data = isPortError(error) && error.data !== undefined ? { data: error.data } : {}
  if (isPortError(error) && error.code === 'not_found') {
    return { ok: false, code: 'not_found', message: error.message, ...data }
  }
  const message = formatPortErrorMessage(error)
  if (isPortError(error) && error.code === 'timeout') {
    return { ok: false, code: 'timeout', message, ...data }
  }
  if (isPortError(error) && error.code === 'conflict') {
    return { ok: false, code: 'conflict', message, ...data }
  }
  if (isPortError(error) && error.code === 'forbidden') {
    return { ok: false, code: 'forbidden', message, ...data }
  }
  if (isRemoteOfflineError(error, message)) return { ok: false, code: 'offline', message, ...data }
  if (isPortError(error) && error.code !== 'internal' && error.code !== 'unavailable') {
    return { ok: false, code: 'failed', remoteCode: error.code, message: error.message, ...data }
  }
  return { ok: false, code: 'failed', message, ...data }
}

function ensureTrailingSeparator(value: string, platform: Platform): string {
  const sep = platform === 'win32' ? '\\' : '/'
  return value.endsWith('/') || (platform === 'win32' && value.endsWith('\\'))
    ? value
    : `${value}${sep}`
}

/**
 * Validates that a remote folder exists, is a directory, and passes Bot extra-folder safety rules.
 * Prefers the remote host's `bots.checkFolder` RPC (which checks `realpath`, remote home dir, and
 * remote Kettu data path), falling back to `paths.complete` on older remote hosts.
 */
export async function checkRemoteBotFolder(params: {
  call: BotCheckFolderRemoteCall
  host: HostStatus | undefined
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, host, callHost } = params
  const platform: Platform = host?.platform ?? 'linux'
  const trimmed = call.path.trim()

  const preCheck = checkBotExtraFolderSafety(trimmed, platform, { allowHomePrefix: true })
  if (!preCheck.ok) {
    const denied: BotCheckFolderResult = {
      ok: false,
      code: preCheck.code,
      reason: preCheck.reason,
    }
    return { ok: true, data: denied }
  }

  try {
    const remoteResult = (await callHost(call.hostId, 'bots.checkFolder', {
      hostId: null,
      path: trimmed,
    })) as BotCheckFolderResult
    if (remoteResult && typeof remoteResult === 'object' && 'ok' in remoteResult) {
      if (remoteResult.ok) {
        const finalSafety = checkBotExtraFolderSafety(remoteResult.path, platform)
        if (!finalSafety.ok) {
          return {
            ok: true,
            data: {
              ok: false,
              code: finalSafety.code,
              reason: finalSafety.reason,
            } satisfies BotCheckFolderResult,
          }
        }
      }
      return { ok: true, data: remoteResult }
    }
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'bots.checkFolder')) {
      return botRemoteErrorAnswer(error)
    }
  }

  // Fallback for older remote hosts that do not yet expose `bots.checkFolder`: probe via `paths.complete`.
  try {
    const completion = (await callHost(call.hostId, 'paths.complete', {
      path: trimmed,
    })) as PathCompletion
    if (!completion?.exact) {
      const hostLabel = host ? hostDisplayName(host) : call.hostId
      return {
        ok: true,
        data: {
          ok: false,
          code: 'not_found',
          reason: `Folder "${trimmed}" does not exist on "${hostLabel}".`,
        } satisfies BotCheckFolderResult,
      }
    }
    if (completion.exact.kind !== 'folder') {
      return {
        ok: true,
        data: {
          ok: false,
          code: 'not_directory',
          reason: `Path "${trimmed}" is not a folder.`,
        } satisfies BotCheckFolderResult,
      }
    }
    let resolvedPath = trimmed
    if (isHomeRelativeBotFolderPath(trimmed, platform)) {
      const expanded = (await callHost(call.hostId, 'paths.complete', {
        path: ensureTrailingSeparator(trimmed, platform),
      })) as PathCompletion
      if (expanded?.folder) resolvedPath = expanded.folder
    }
    const finalSafety = checkBotExtraFolderSafety(resolvedPath, platform)
    if (!finalSafety.ok) {
      return {
        ok: true,
        data: {
          ok: false,
          code: finalSafety.code,
          reason: finalSafety.reason,
        } satisfies BotCheckFolderResult,
      }
    }
    return {
      ok: true,
      data: {
        ok: true,
        path: resolvedPath,
        name: botProjectBasename(resolvedPath, platform),
      } satisfies BotCheckFolderResult,
    }
  } catch (error) {
    return botRemoteErrorAnswer(error)
  }
}

export type BotStopRemoteCall = Extract<BotRemoteCall, { kind: 'stop_session' }>
export type BotSendRemoteCall = Extract<BotRemoteCall, { kind: 'send_session' }>
export type BotArchiveRemoteCall = Extract<BotRemoteCall, { kind: 'archive_session' }>
export type BotDeleteRemoteCall = Extract<BotRemoteCall, { kind: 'delete_session' }>
export type BotDetachRemoteCall = Extract<BotRemoteCall, { kind: 'detach_session' }>
export type BotSessionStateRemoteCall = Extract<BotRemoteCall, { kind: 'session_state' }>
export type BotFindRequestSessionRemoteCall = Extract<
  BotRemoteCall,
  { kind: 'find_request_session' }
>
export type BotReadWorkRequestsRemoteCall = Extract<BotRemoteCall, { kind: 'read_work_requests' }>
export type BotRespondPermissionRemoteCall = Extract<BotRemoteCall, { kind: 'respond_permission' }>
export type BotCopyWorkRemoteCall = Extract<BotRemoteCall, { kind: 'copy_work_session' }>
export type BotWorkDeliveryRemoteCall = Extract<BotRemoteCall, { kind: 'work_delivery' }>
export type BotMoveRemoteCall = Extract<BotRemoteCall, { kind: 'move_bot' }>
export type BotReadSessionReplyRemoteCall = Extract<BotRemoteCall, { kind: 'read_session_reply' }>

function sameInspectionReachability(
  now: WorktreeInspection,
  shown: WorktreeInspection,
  keyOf: (value: string) => string,
): boolean {
  if (
    Boolean(now.outOfReach) !== Boolean(shown.outOfReach) ||
    Boolean(now.unreachable) !== Boolean(shown.unreachable) ||
    Boolean(now.unlisted) !== Boolean(shown.unlisted)
  ) {
    return false
  }
  if (!shown.repositories) return true
  const byPath = new Map(shown.repositories.map((entry) => [keyOf(entry.path), entry]))
  const current = now.repositories ?? []
  return (
    current.length === byPath.size &&
    current.every((entry) => {
      const before = byPath.get(keyOf(entry.path))
      return (
        before !== undefined &&
        Boolean(entry.outOfReach) === Boolean(before.outOfReach) &&
        Boolean(entry.unreachable) === Boolean(before.unreachable) &&
        Boolean(entry.unlisted) === Boolean(before.unlisted)
      )
    })
  )
}

/** Reads, answers or cleans up the delivery of a Bot's work session on another computer. */
export async function remoteBotWorkDelivery(params: {
  call: BotWorkDeliveryRemoteCall
  host?: HostStatus
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, host, callHost } = params
  // Older hosts have no chat-only marker and treat passedAt alone as rework.
  // Keep this chat-only update at home without overwriting the work host's own delivery.
  if (
    call.op === 'sync' &&
    call.delivery.passedInChat === true &&
    hostKnownSince(host?.version, SINCE_KETTU_0_2_0) === false
  ) {
    return { ok: true, data: {} }
  }
  // Older hosts ignore `expected` on `sessions.botWorkDelivery({ op: 'clean', why: 'discarded' })`
  // and force-remove uncommitted changes without an atomic check. Never send that discard call to
  // them: keep without `expected`, and with `expected` use `worktrees.remove`, which re-verifies
  // `expected` atomically under the host's removal lock.
  if (
    call.op === 'clean' &&
    call.why === 'discarded' &&
    !hostKnownSince(host?.version, SINCE_KETTU_0_1_107)
  ) {
    if (!call.expected) return { ok: true, data: { result: 'kept' } }
    let state: WorktreeInspection & { others?: string[] }
    try {
      state = (await callHost(call.hostId, 'worktrees.inspect', {
        sessionId: call.sessionId,
      })) as WorktreeInspection & { others?: string[] }
    } catch (error) {
      if (isUnknownRemoteMethod(error, 'worktrees.inspect')) {
        return { ok: true, data: { result: 'kept' } }
      }
      throw error
    }
    const isGone =
      !state.exists &&
      !state.branchExists &&
      !state.unlisted &&
      !state.outOfReach &&
      !state.unreachable
    if (isGone) return { ok: true, data: { result: 'gone' } }
    const keyOf = (value: string): string => pathKey(value, host?.platform ?? 'linux')
    if (
      !sameInspectionReachability(state, call.expected, keyOf) ||
      !sameWorktreeState(state, call.expected, keyOf)
    ) {
      return {
        ok: false,
        code: 'conflict',
        message: 'The worktree changed since it was inspected.',
      }
    }
    if (state.outOfReach || state.unreachable || (state.others?.length ?? 0) > 0) {
      return { ok: true, data: { result: 'kept' } }
    }
    try {
      const removed = (await callHost(call.hostId, 'worktrees.remove', {
        sessionId: call.sessionId,
        branch: 'delete',
        expected: call.expected,
      })) as SessionSummary | null | undefined
      const wt = removed?.worktree
      const stillPresent =
        wt !== undefined &&
        ((wt.kept?.length ?? 0) > 0 ||
          (wt.path !== '' && wt.state !== 'removed' && wt.state !== 'gone'))
      return { ok: true, data: { result: stillPresent ? 'kept' : 'removed' } }
    } catch (error) {
      if (isUnknownRemoteMethod(error, 'worktrees.remove')) {
        return { ok: true, data: { result: 'kept' } }
      }
      if (isPortError(error) && error.code === 'restricted') {
        return { ok: true, data: { result: 'kept' } }
      }
      if (isPortError(error) && error.code === 'conflict') {
        return botRemoteErrorAnswer(error)
      }
      throw error
    }
  }
  const payload: Partial<BotWorkDeliveryRemoteCall> = { ...call }
  delete payload.kind
  delete payload.hostId
  try {
    return { ok: true, data: await callHost(call.hostId, 'sessions.botWorkDelivery', payload) }
  } catch (error) {
    if (isPortError(error) && error.code === 'conflict') {
      return botRemoteErrorAnswer(error)
    }
    throw error
  }
}

/**
 * Sends a follow-up message from a Bot to its remote work session. A host that cannot take who it
 * comes from and its level gets nothing: its plain queue would run the text as the user's own.
 */
export async function sendRemoteBotSession(params: {
  call: BotSendRemoteCall | Extract<BotRemoteCall, { kind: 'check_send' }>
  hosts: readonly HostStatus[]
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, hosts, callHost } = params
  const { requestId } = call
  if (call.kind === 'check_send' || (call.again && requestId !== undefined)) {
    const unsure = (): BotRemoteAnswer => ({
      ok: false,
      code: 'unsure',
      message: resumeUnsure(hosts, call.hostId),
    })
    if (!tellsRepeats(hosts, call.hostId)) return unsure()
    try {
      const { sent } = (await callHost(call.hostId, 'sessions.checkSend', {
        scope: call.sessionId,
        requestId,
      })) as { sent: boolean }
      if (sent === true) return { ok: true, data: { delivered: 'queued', arrived: true } }
      if (sent !== false) return unsure()
      if (call.kind === 'check_send') return { ok: true, data: { arrived: false } }
    } catch (error) {
      if (!isUnknownRemoteMethod(error, 'sessions.checkSend')) throw error
      return unsure()
    }
  }
  try {
    const delivery = await callHost(call.hostId, 'sessions.toolSend', {
      sessionId: call.sessionId,
      text: call.text,
      ...(call.from ? { from: call.from } : {}),
      now: call.now === true,
      ...(requestId !== undefined ? { requestId } : {}),
    })
    return { ok: true, data: delivery ?? null }
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'sessions.toolSend')) throw error
    return { ok: false, code: 'outdated', message: messageNeedsUpdate(hosts, call.hostId) }
  }
}

/** Archives a remote Bot work session through the tool RPC, falling back on older hosts. */
export async function archiveRemoteBotSession(params: {
  call: BotArchiveRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  try {
    await callHost(call.hostId, 'sessions.toolArchive', {
      sessionId: call.sessionId,
      subSessions: true,
      ...(call.ifUnused ? { ifUnused: true } : {}),
      ...(call.summary ? { summary: call.summary } : {}),
    })
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'sessions.toolArchive')) throw error
    await callHost(call.hostId, 'sessions.archive', {
      sessionId: call.sessionId,
      subSessions: true,
    })
  }
  return { ok: true, data: null }
}

/** Permanently deletes a remote Bot work session, falling back to archiving on older hosts. */
export async function deleteRemoteBotSession(params: {
  call: BotDeleteRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  try {
    await callHost(call.hostId, 'sessions.deleteBotWork', {
      sessionId: call.sessionId,
    })
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'sessions.deleteBotWork')) throw error
    return archiveRemoteBotSession({
      call: { kind: 'archive_session', hostId: call.hostId, sessionId: call.sessionId },
      callHost,
    })
  }
  return { ok: true, data: null }
}

/** Hands a deleted Bot's work session on another computer to the user there, as their own. */
export async function detachRemoteBotSession(params: {
  call: BotDetachRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  await callHost(call.hostId, 'bots.detachSession', { sessionId: call.sessionId })
  return { ok: true, data: null }
}

/** Reads pending permission/question/plan entries of a remote Bot work session. */
export async function readRemoteBotWorkRequests(params: {
  call: BotReadWorkRequestsRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  const res = (await callHost(call.hostId, 'sessions.requests', {
    sessionId: call.sessionId,
  })) as { entries?: unknown[]; fullAccess?: unknown; received?: unknown }
  if (!Array.isArray(res?.entries)) {
    return { ok: false, code: 'failed', message: 'Invalid remote work request list.' }
  }
  const { entries, fullAccess } = res
  const received = receivedOf(res.received)
  // An older computer says neither.
  if (!Array.isArray(fullAccess) && !received.received) return { ok: true, data: entries }
  return {
    ok: true,
    data: { entries, ...(Array.isArray(fullAccess) ? { fullAccess } : {}), ...received },
  }
}

/** Answers a pending permission request on a remote Bot work session. */
export async function respondRemoteBotPermission(params: {
  call: BotRespondPermissionRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  const payload = {
    sessionId: call.sessionId,
    requestId: call.requestId,
    ...call.answer,
  }
  try {
    const res = await callHost(call.hostId, 'sessions.toolRespondPermission', {
      ...payload,
      ...(call.from ? { from: call.from } : {}),
    })
    return { ok: true, data: res }
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'sessions.toolRespondPermission')) throw error
    await callHost(call.hostId, 'permissions.respond', payload)
    return { ok: true, data: null }
  }
}

/** Stops a remote Bot work session if active and creates a separate user-owned copy there. */
export async function copyRemoteBotWorkSession(params: {
  call: BotCopyWorkRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  const raw = await callHost(call.hostId, 'sessions.copyBotWork', {
    sessionId: call.sessionId,
  })
  const session =
    raw && typeof raw === 'object' && 'session' in raw ? (raw as { session: unknown }).session : raw
  return { ok: true, data: session }
}

/**
 * Stops a Bot work session on another computer together with every sub-session and subagent it
 * started there, as a local stop does; an older host without the tool stop only cancels the turn.
 */
export async function stopRemoteBotSession(params: {
  call: BotStopRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  try {
    await callHost(call.hostId, 'sessions.toolStop', {
      sessionId: call.sessionId,
      cascade: true,
      ...(call.routineAccessRevoked ? { routineAccessRevoked: true } : {}),
    })
  } catch (error) {
    if (!isUnknownRemoteMethod(error, 'sessions.toolStop')) throw error
    await callHost(call.hostId, 'sessions.cancelContinue', { sessionId: call.sessionId }).catch(
      () => {},
    )
    await callHost(call.hostId, 'sessions.cancel', { sessionId: call.sessionId })
  }
  return { ok: true, data: null }
}

function summaryContinuesAt(summary: SessionSummary): number | null {
  if (summary.lastTurn?.reason !== 'limit') return null
  const at = summary.lastTurn.continuesAt
  return typeof at === 'number' && Number.isFinite(at) ? at : null
}

function remoteSessionState(summary: SessionSummary): BotWorkSessionState {
  const continuesAt = summaryContinuesAt(summary)
  return {
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: lastTurnError(summary.lastTurn) ?? summary.error ?? null,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    ...(summary.botResumedAt !== undefined ? { resumedAt: summary.botResumedAt } : {}),
    ...(summary.lastTurn?.botTurnId ? { lastTurnId: summary.lastTurn.botTurnId } : {}),
    lastTurnReason: summary.lastTurn?.reason ?? null,
    ...(continuesAt !== null ? { lastTurnContinuesAt: continuesAt } : {}),
    workPending: summary.workPending === true,
    ...workerOfSummary(summary),
    ...(summary.botOutsideOnly ? { outsideOnly: true as const } : {}),
    ...(summary.botOutsideTurns ? { outsideTurns: true as const } : {}),
    ...(summary.botDroppedCalls ? { droppedCalls: summary.botDroppedCalls } : {}),
    ...(summary.archivedAt !== null ? { archivedAt: summary.archivedAt } : {}),
    ...(summary.pinnedAt !== null ? { pinnedAt: summary.pinnedAt } : {}),
    ...(summary.interrupted ? { interrupted: summary.interrupted } : {}),
    ...receivedOf(summary.botReceived),
  }
}

/** What a Bot's work session says it has received; nothing from an older or a newer computer. */
function receivedOf(value: unknown): { received?: TurnOrigin } {
  return isTurnOrigin(value) ? { received: value } : {}
}

const MAX_ARCHIVED_REQUEST_SCAN_PAGES = 100

// A moved Bot keeps its request IDs. Only the sending device can claim a late dispatch
// by request ID. Updates for an already identified session still travel by session ID.
function sentFromHere(summary: SessionSummary, deviceId?: string | null): boolean {
  return deviceId === undefined || (deviceId !== null && summary.bot?.homeHostId === deviceId)
}

function pickBestBotRequestSession(
  summaries: readonly (SessionSummary | null | undefined)[],
  call: BotFindRequestSessionRemoteCall,
  excluded: ReadonlySet<string> | null,
  deviceId?: string | null,
): SessionSummary | undefined {
  let best: SessionSummary | undefined
  for (const summary of summaries) {
    if (!summary || typeof summary.id !== 'string' || summary.id.length === 0) continue
    if (excluded?.has(summary.id)) continue
    if (
      summary.bot?.role !== 'work' ||
      summary.bot.requestId !== call.requestId ||
      summary.bot.botId !== call.botId ||
      !sentFromHere(summary, deviceId)
    ) {
      continue
    }
    if (
      !best ||
      (summary.createdAt ?? 0) > (best.createdAt ?? 0) ||
      ((summary.createdAt ?? 0) === (best.createdAt ?? 0) &&
        (summary.updatedAt ?? 0) >= (best.updatedAt ?? 0))
    ) {
      best = summary
    }
  }
  return best
}

function toRemoteRequestSessionMatch(best: SessionSummary): BotRemoteRequestSessionMatch {
  const dispatch = remoteDispatchResult(best)
  return {
    sessionId: dispatch.sessionId,
    branch: dispatch.branch,
    ...(dispatch.worktree !== undefined ? { worktree: dispatch.worktree } : {}),
    ...(dispatch.baseBranch !== undefined ? { baseBranch: dispatch.baseBranch } : {}),
    createdAt: typeof best.createdAt === 'number' ? best.createdAt : 0,
    state: remoteSessionState(best),
    ...(best.botDeliveryAt !== undefined ? { deliveryAt: best.botDeliveryAt } : {}),
  }
}

/** A detached or reassigned session is no longer the target of a pending stop. */
function sessionStateAnswer(
  call: BotSessionStateRemoteCall,
  summary: SessionSummary,
): BotRemoteAnswer {
  const { owner } = call
  if (
    owner &&
    (summary.id !== call.sessionId ||
      summary.bot?.role !== 'work' ||
      summary.bot.botId !== owner.botId ||
      summary.bot.requestId !== owner.requestId)
  ) {
    return { ok: true, data: null }
  }
  return { ok: true, data: remoteSessionState(summary) }
}

/** Reads a Bot work session's state on another computer, as its summary says it. */
export async function readRemoteBotSessionState(params: {
  call: BotSessionStateRemoteCall
  host?: HostStatus
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, host, callHost } = params
  if (remoteHostSupportsArchivedSessionsLazy(host)) {
    try {
      const res = (await callHost(call.hostId, 'sessions.summary', {
        sessionId: call.sessionId,
      })) as SessionSummaryResult | null
      if (!res || typeof res !== 'object' || !('summary' in res)) {
        return {
          ok: false,
          code: 'failed',
          message: 'Invalid sessions.summary response from remote host.',
        }
      }
      if (!res.summary) return { ok: false, code: 'not_found', message: 'Session not found.' }
      return sessionStateAnswer(call, res.summary)
    } catch (error) {
      if (!isUnknownRemoteMethod(error, 'sessions.summary')) throw error
    }
  }
  const list = (await callHost(call.hostId, 'sessions.list', {})) as SessionSummary[]
  if (!Array.isArray(list)) {
    return {
      ok: false,
      code: 'failed',
      message: 'Invalid sessions.list response from remote host.',
    }
  }
  const summary = list.find((s) => s.id === call.sessionId)
  if (!summary) return { ok: false, code: 'not_found', message: 'Session not found.' }
  return sessionStateAnswer(call, summary)
}

/**
 * Finds an existing remote Bot work session created for `(botId, requestId)`.
 * On hosts advertising `ARCHIVED_SESSIONS_LAZY_FEATURE`, queries active sessions first and only
 * paginates archived sessions when this Bot has archived work, avoiding oversized full-list frames.
 */
export async function findRemoteBotRequestSession(params: {
  call: BotFindRequestSessionRemoteCall
  deviceId?: string | null
  host?: HostStatus
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, host, callHost } = params
  const excluded =
    Array.isArray(call.excludeSessionIds) && call.excludeSessionIds.length > 0
      ? new Set(call.excludeSessionIds)
      : null

  if (remoteHostSupportsArchivedSessionsLazy(host)) {
    const activeList = (await callHost(call.hostId, 'sessions.list', {
      excludeArchived: true,
    })) as SessionSummary[]
    if (!Array.isArray(activeList)) {
      return {
        ok: false,
        code: 'failed',
        message: 'Invalid sessions.list response from remote host.',
      }
    }
    const activeMatch = pickBestBotRequestSession(activeList, call, excluded, params.deviceId)
    if (activeMatch) {
      return { ok: true, data: toRemoteRequestSessionMatch(activeMatch) }
    }

    // Skip archived pagination when archivedStats proves this Bot has no archived work sessions.
    try {
      const stats = (await callHost(
        call.hostId,
        'sessions.archivedStats',
        undefined,
      )) as ArchivedSessionsStats | null
      if (
        stats &&
        typeof stats === 'object' &&
        typeof stats.total === 'number' &&
        stats.byBot &&
        typeof stats.byBot === 'object' &&
        !Array.isArray(stats.byBot)
      ) {
        const botEntry = (stats.byBot as Record<string, { workSessions?: unknown } | undefined>)[
          call.botId
        ]
        if (
          botEntry === undefined ||
          (typeof botEntry.workSessions === 'number' &&
            Number.isFinite(botEntry.workSessions) &&
            botEntry.workSessions <= 0)
        ) {
          return { ok: true, data: null }
        }
      }
    } catch (error) {
      if (!isUnknownRemoteMethod(error, 'sessions.archivedStats')) throw error
    }

    let cursor: string | undefined
    const seenCursors = new Set<string>()
    for (let pageIdx = 0; pageIdx < MAX_ARCHIVED_REQUEST_SCAN_PAGES; pageIdx += 1) {
      const page = (await callHost(call.hostId, 'sessions.listArchived', {
        includeDescendants: true,
        limit: MAX_ARCHIVED_LIST_LIMIT,
        ...(cursor ? { cursor } : {}),
      })) as ArchivedSessionsPage | null
      if (!page || typeof page !== 'object' || !Array.isArray(page.items)) {
        return {
          ok: false,
          code: 'failed',
          message: 'Invalid sessions.listArchived response from remote host.',
        }
      }
      const match = pickBestBotRequestSession(
        page.items.map((item) => item?.summary),
        call,
        excluded,
        params.deviceId,
      )
      if (match) {
        return { ok: true, data: toRemoteRequestSessionMatch(match) }
      }
      if (page.nextCursor === null || page.nextCursor === undefined) {
        return { ok: true, data: null }
      }
      if (
        typeof page.nextCursor !== 'string' ||
        page.nextCursor.length === 0 ||
        seenCursors.has(page.nextCursor)
      ) {
        return {
          ok: false,
          code: 'failed',
          message: 'Invalid sessions.listArchived cursor from remote host.',
        }
      }
      seenCursors.add(page.nextCursor)
      cursor = page.nextCursor
    }
    return {
      ok: false,
      code: 'failed',
      message: 'Archived session scan exceeded page limit while probing remote Bot request.',
    }
  }

  const list = (await callHost(call.hostId, 'sessions.list', {})) as SessionSummary[]
  if (!Array.isArray(list)) {
    return {
      ok: false,
      code: 'failed',
      message: 'Invalid sessions.list response from remote host.',
    }
  }
  const best = pickBestBotRequestSession(list, call, excluded, params.deviceId)
  if (!best) return { ok: true, data: null }
  return { ok: true, data: toRemoteRequestSessionMatch(best) }
}

/** Send or withdraw a move only on a host that understands verified transfers. */
export async function moveRemoteBot(params: {
  call: BotMoveRemoteCall | { hostId: string; bundle: HostParams<'bots.moveIn'> }
  hosts: readonly HostStatus[]
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, hosts, callHost } = params
  if (!supportsVerifiedBotMove(hosts, call.hostId)) {
    return {
      ok: false,
      code: 'outdated',
      message: moveNeedsUpdate(hosts, call.hostId),
      unsent: true,
    }
  }
  const data = await callHost(call.hostId, 'bots.moveIn', call.bundle)
  return { ok: true, data: data ?? null }
}

const opensTurn = (entry: ThreadEntry): boolean => entry.kind === 'user' && !entry.steered

/** 读取远端 Bot 工作会话快照中最近一轮的最后一条非空 Agent 回复文本。 */
export async function readRemoteBotSessionReply(params: {
  call: BotReadSessionReplyRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  const snap = (await callHost(call.hostId, 'sessions.snapshot', {
    sessionId: call.sessionId,
  })) as SessionSnapshot
  const entries = snap.entries ?? []
  if (endedEmpty(entries)) return { ok: true, data: EMPTY_TURN }
  // Only of the latest turn that ended, since an earlier one's reply was sent back before.
  const end = entries.findLastIndex((entry) => entry.kind === 'turn_end')
  const next = end < 0 ? -1 : entries.findIndex((entry, at) => at > end && opensTurn(entry))
  const turn = next < 0 ? entries : entries.slice(0, next)
  const reply = turn
    .slice(Math.max(0, turn.findLastIndex(opensTurn)))
    .findLast((entry) => entry.kind === 'agent' && entry.markdown.trim().length > 0)
  return { ok: true, data: reply?.kind === 'agent' ? reply.markdown : null }
}

/** Maximum older pages walked when collecting remote work session artifact deliverables. */
const MAX_REMOTE_SESSION_ARTIFACT_PAGES = 100

/** Collects artifact deliverables written during a remote Bot work session across thread pages. */
export async function readRemoteBotSessionArtifacts(params: {
  call: BotReadSessionArtifactsRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  const snap = (await callHost(call.hostId, 'sessions.snapshot', {
    sessionId: call.sessionId,
  })) as SessionSnapshot
  const pages: ThreadEntry[][] = [Array.isArray(snap?.entries) ? snap.entries : []]
  let cursor =
    typeof snap?.older === 'number' && Number.isSafeInteger(snap.older) && snap.older > 0
      ? snap.older
      : null
  while (cursor !== null && pages.length < MAX_REMOTE_SESSION_ARTIFACT_PAGES) {
    let page: OlderPage
    try {
      page = (await callHost(call.hostId, 'sessions.page', {
        sessionId: call.sessionId,
        before: cursor,
      })) as OlderPage
    } catch {
      // Stop paging on older hosts or transient errors while keeping pages already collected.
      break
    }
    if (Array.isArray(page?.entries)) pages.push(page.entries)
    const nextOlder =
      typeof page?.older === 'number' && Number.isSafeInteger(page.older) && page.older > 0
        ? page.older
        : null
    if (nextOlder === null || nextOlder >= cursor) break
    cursor = nextOlder
  }

  // Walk newest-to-oldest so the latest action per artifactId wins (including deletion).
  const seen = new Set<string>()
  const latestItems: Array<{ artifactId: string; version: number; title: string }> = []
  for (const pageEntries of pages) {
    for (let i = pageEntries.length - 1; i >= 0; i--) {
      const entry = pageEntries[i]
      if (!entry || entry.kind !== 'artifact') continue
      if (seen.has(entry.artifactId)) continue
      seen.add(entry.artifactId)
      if (entry.action === 'delete' || entry.version === null) continue
      latestItems.push({
        artifactId: entry.artifactId,
        version: entry.version,
        title: entry.title,
      })
    }
  }
  latestItems.reverse()
  if (latestItems.length === 0) return { ok: true, data: [] }
  const summaries = new Map<string, ArtifactSummary>()
  try {
    const listed = (await callHost(call.hostId, 'artifacts.list', {
      deleted: false,
    })) as ArtifactSummary[]
    if (Array.isArray(listed)) {
      for (const item of listed) {
        if (item && typeof item.id === 'string') summaries.set(item.id, item)
      }
    }
  } catch {
    // Older hosts or transient list failures still return basic artifact deliverables from snapshot.
  }
  const deliverables: BotDeliverable[] = []
  for (const item of latestItems) {
    const summary = summaries.get(item.artifactId)
    if (summary?.deletedAt) continue
    const artifactType: BotDeliverableArtifactType =
      summary?.type === 'document' || summary?.type === 'sheet' || summary?.type === 'slides'
        ? summary.type
        : summary?.canvas
          ? 'canvas'
          : 'page'
    deliverables.push({
      kind: 'artifact',
      artifactId: item.artifactId,
      version: Math.max(item.version, summary?.version ?? item.version),
      title: summary?.title || item.title,
      artifactType,
      hostId: call.hostId,
      projectPath: summary?.project ?? snap.session?.projectPath ?? '',
    })
  }
  return { ok: true, data: normalizeBotDeliverables(deliverables) }
}

/**
 * Proxies a single-hop read-only artifact RPC to a paired remote host. Never forwards `hostId`
 * onward so transitive cross-host hops are structurally impossible.
 */
export async function readRemoteBotArtifact(params: {
  call: BotReadArtifactRemoteCall
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
}): Promise<BotRemoteAnswer> {
  const { call, callHost } = params
  switch (call.op) {
    case 'read':
      return {
        ok: true,
        data: await callHost(call.hostId, 'artifacts.read', {
          id: call.id,
          ...(call.version !== undefined ? { version: call.version } : {}),
        }),
      }
    case 'file':
      if (call.version === undefined || typeof call.path !== 'string') {
        return { ok: false, code: 'failed', message: 'Missing artifact version or file path.' }
      }
      return {
        ok: true,
        data: await callHost(call.hostId, 'artifacts.file', {
          id: call.id,
          version: call.version,
          path: call.path,
        }),
      }
    case 'versions':
      return {
        ok: true,
        data: await callHost(call.hostId, 'artifacts.versions', { id: call.id }),
      }
    case 'export':
      if (call.version === undefined || !call.format) {
        return { ok: false, code: 'failed', message: 'Missing artifact version or export format.' }
      }
      return {
        ok: true,
        data: await callHost(call.hostId, 'artifacts.export', {
          id: call.id,
          version: call.version,
          format: call.format,
          ...(call.sheet !== undefined ? { sheet: call.sheet } : {}),
          ...(call.results !== undefined ? { results: call.results } : {}),
        }),
      }
  }
}

export function botRemoteProjectsEvent(
  hostId: string,
  projects: Project[],
  platform: Platform | undefined,
): BotRemoteEvent {
  if (!platform) return { kind: 'projects_changed', hostId }
  return {
    kind: 'projects_changed',
    hostId,
    projects: projects.filter((p) => !p.missing).map((p) => toHostTargetProject(p, platform)),
  }
}

export function botRemoteHandoffEvent(
  hostId: string,
  event: BotRemoteHandoffEvent,
): BotRemoteEvent {
  return {
    kind: 'handoff_settled',
    hostId,
    handoffId: event.handoffId,
    botId: event.botId,
    botName: event.botName,
    botHandle: event.botHandle,
    status: event.status,
    summary: event.summary,
    endedAt: event.endedAt,
    ...(event.files ? { files: event.files } : {}),
  }
}

/** 将远端主机推送的 `session.summary` 统一转换为 Bot 桥的 `session_update` 事件。 */
export function botRemoteSessionUpdateEvent(
  hostId: string,
  summary: SessionSummary,
  deviceId?: string | null,
): Extract<BotRemoteEvent, { kind: 'session_update' }> {
  const wt = summary.worktree
  const worktree =
    wt !== undefined ? wt.path !== '' && wt.state !== 'gone' && wt.state !== 'removed' : undefined
  const baseBranch = wt ? normalizeWorktreeBaseBranch(wt.base) : undefined
  const continuesAt = summaryContinuesAt(summary)
  return {
    kind: 'session_update',
    ...(summary.origin === 'bot_work' ? { agentId: summary.agentId } : {}),
    hostId,
    sessionId: summary.id,
    status: summary.status,
    permissionCount: summary.permissionCount,
    error: lastTurnError(summary.lastTurn) ?? summary.error ?? null,
    title: summary.title,
    branch: summary.branch,
    archivedAt: summary.archivedAt,
    workPending: summary.workPending === true,
    lastTurnEndedAt: summary.lastTurn?.endedAt ?? null,
    ...(summary.lastTurn?.botTurnId ? { lastTurnId: summary.lastTurn.botTurnId } : {}),
    lastTurnReason: summary.lastTurn?.reason ?? null,
    ...(continuesAt !== null ? { lastTurnContinuesAt: continuesAt } : {}),
    ...workerOfSummary(summary),
    ...(summary.interrupted ? { interrupted: summary.interrupted } : {}),
    ...(summary.botDeliveryAt !== undefined ? { deliveryAt: summary.botDeliveryAt } : {}),
    ...(summary.botResumedAt !== undefined ? { resumedAt: summary.botResumedAt } : {}),
    ...receivedOf(summary.botReceived),
    ...(summary.origin === 'bot_work' &&
    typeof summary.botGrantCheck === 'string' &&
    summary.botGrantCheck.length > 0 &&
    summary.botGrantCheck.length <= 64
      ? { grantCheck: summary.botGrantCheck }
      : {}),
    ...(summary.botSeen ? { seen: true as const } : {}),
    ...(summary.botDroppedCalls ? { droppedCalls: summary.botDroppedCalls } : {}),
    ...(summary.bot?.role === 'work' && summary.bot.requestId && sentFromHere(summary, deviceId)
      ? { botId: summary.bot.botId, botRequestId: summary.bot.requestId }
      : {}),
    ...(typeof summary.createdAt === 'number' ? { createdAt: summary.createdAt } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
    ...(baseBranch !== undefined && baseBranch !== null ? { baseBranch } : {}),
  }
}

/** Lists Bots hosted on paired online hosts without waking sleeping on-demand hosts unless targeted. */
export async function listRemoteHostBots(params: {
  hosts: readonly HostStatus[]
  openHostIds: ReadonlySet<string>
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
  hostId?: string
  perHostTimeoutMs?: number
  ensureHostOnline?: (hostId: string) => Promise<boolean>
}): Promise<RemoteHostBots[]> {
  const {
    hosts,
    openHostIds,
    callHost,
    hostId,
    perHostTimeoutMs = REMOTE_HOST_DISCOVERY_TIMEOUT_MS,
    ensureHostOnline,
  } = params
  const known = hosts.filter((h) => !h.removed && (hostId === undefined || h.id === hostId))
  return Promise.all(
    known.map(async (h): Promise<RemoteHostBots> => {
      let online = openHostIds.has(h.id)
      if (!online && hostId !== undefined && ensureHostOnline && canWaitForHostPort(h, true)) {
        online = await ensureHostOnline(h.id)
      }
      if (!online) {
        return {
          hostId: h.id,
          hostName: hostDisplayName(h),
          platform: h.platform,
          online: false,
          bots: [],
        }
      }
      const [listRes] = await settleWithinTimeout(
        [() => callHost(h.id, 'bots.list', undefined) as Promise<BotList>] as const,
        perHostTimeoutMs,
      )
      if (listRes.status !== 'fulfilled' || !listRes.value || !Array.isArray(listRes.value.bots)) {
        return {
          hostId: h.id,
          hostName: hostDisplayName(h),
          platform: h.platform,
          online: false,
          bots: [],
        }
      }
      return {
        hostId: h.id,
        hostName: hostDisplayName(h),
        platform: h.platform,
        online: true,
        bots: listRes.value.bots,
        ...(listRes.value.bots.length && !hostIsSince(h.version, SINCE_KETTU_0_2_0)
          ? { handoffUnavailable: remoteHandoffNeedsUpdate(hosts, h.id) }
          : {}),
      }
    }),
  )
}

function remoteHandoffNeedsUpdate(hosts: readonly HostStatus[], hostId: string): string {
  const target = hosts.find((item) => item.id === hostId)
  const hostLabel = target ? hostDisplayName(target) : hostId
  return `Remote computer "${hostLabel}" is running an older version of ${PRODUCT_NAME} that does not support cross-host Bot handoffs. Upgrade ${PRODUCT_NAME} on "${hostLabel}" and try again.`
}

/** 穷尽检查兜底：保证编译期已覆盖全部 BotRemoteCall 分支，运行期遇未知形态安全返回失败。 */
function unknownBotRemoteCall(call: never): BotRemoteAnswer {
  void call
  return { ok: false, code: 'failed', message: 'Unknown remote Bot call' }
}

/**
 * 统一分发全部 `BotRemoteCall`（桌面端主进程与 Headless Daemon 共用）。
 * 通过 `switch (call.kind)` 与 `never` 穷尽检查，确保未来新增任何 `BotRemoteCall` 变体都在编译期强制补齐。
 */
export async function handleBotRemoteCall(params: {
  call: BotRemoteCall
  hosts: readonly HostStatus[]
  /** Includes hosts hidden by an account switch. Null until a complete snapshot is available. */
  knownHosts?: readonly HostStatus[] | null
  /** The device ID this computer connects with, as stored on the runner. */
  deviceId?: string | null
  openHostIds: ReadonlySet<string>
  getAccountContext(): Promise<BotAccountContextData>
  callHost(hostId: string, method: string, payload: unknown): Promise<unknown>
  /** The computer a paired device is, from a confirmed two-way pairing, or null. */
  hostOfDevice?(deviceId: string): string | null
  /** Optional per-host discovery timeout override (ms) forwarded to `listRemoteBotTargets`. */
  perHostTimeoutMs?: number
  /** Transparently wakes a standby `on_demand` host and waits until its session port is open. */
  ensureHostOnline?: (hostId: string) => Promise<boolean>
}): Promise<BotRemoteAnswer> {
  const {
    hostOfDevice,
    hosts,
    openHostIds,
    getAccountContext,
    callHost,
    perHostTimeoutMs,
    ensureHostOnline,
  } = params
  // Work another computer sent here names that computer by the device ID it called with.
  const call =
    params.call.kind === 'work_retry'
      ? { ...params.call, hostId: hostOfDevice?.(params.call.hostId) ?? params.call.hostId }
      : params.call
  try {
    if (call.kind === 'account_context') {
      return { ok: true, data: await getAccountContext() }
    }
    if (call.kind === 'list_targets') {
      if (call.retryHostId) {
        const host = hosts.find((h) => !h.removed && h.id === call.retryHostId)
        if (host?.ssh?.startup !== 'on_demand') return { ok: true, data: [] }
        const online =
          openHostIds.has(host.id) ||
          (isHostOnDemandWakeable(host) &&
            !isHostOnDemandStandby(host) &&
            (await ensureHostOnline?.(host.id)))
        if (!online) return { ok: true, data: [] }
        const data = await listRemoteBotTargets({
          hosts: [host],
          openHostIds: new Set([host.id]),
          callHost,
          perHostTimeoutMs,
        })
        return { ok: true, data }
      }
      const targets = await listRemoteBotTargets({ hosts, openHostIds, callHost, perHostTimeoutMs })
      return { ok: true, data: targets }
    }
    if (call.kind === 'list_remote_bots') {
      const listed = await listRemoteHostBots({
        hosts: call.handoffOnly
          ? hosts.filter((host) => hostIsSince(host.version, SINCE_KETTU_0_2_0))
          : hosts,
        openHostIds,
        callHost,
        hostId: call.hostId,
        perHostTimeoutMs,
        ensureHostOnline,
      })
      return { ok: true, data: listed }
    }
    if (
      call.kind === 'has_bot' &&
      call.moveId !== undefined &&
      isUnpairedHost(params.knownHosts, call.hostId)
    ) {
      return { ok: true, data: { unpaired: true } }
    }
    if (!openHostIds.has(call.hostId)) {
      const host = hosts.find((item) => !item.removed && item.id === call.hostId)
      const retry = call.kind === 'dispatch_session' || call.kind === 'send_session'
      const mayWake =
        call.kind !== 'session_state' &&
        call.kind !== 'find_request_session' &&
        call.kind !== 'read_remote_handoff' &&
        !(call.kind === 'stop_session' && call.guard === 'checked') &&
        !(call.kind === 'work_delivery' && call.op === 'recheck_gone')
      let woke = false
      if (mayWake && host && ensureHostOnline && canWaitForHostPort(host, retry)) {
        woke = await ensureHostOnline(host.id)
      }
      if (!woke) {
        return {
          ok: false,
          code: 'offline',
          message: `Host ${call.hostId} is offline.`,
          ...(isUnpairedHost(params.knownHosts, call.hostId) ? { unpaired: true as const } : {}),
          ...(call.kind === 'send_session' ||
          call.kind === 'move_bot' ||
          call.kind === 'agent_handoff'
            ? { unsent: true as const }
            : {}),
        }
      }
    }
    switch (call.kind) {
      case 'work_retry':
        return {
          ok: true,
          data: await callHost(call.hostId, 'bots.workRetry', {
            sessionId: call.sessionId,
            action: call.action,
            ...(call.action !== 'check' ? { attempt: call.attempt } : {}),
            ...('level' in call ? { level: call.level } : {}),
          }),
        }
      case 'dispatch_session': {
        const targetHost = hosts.find((host) => host.id === call.hostId)
        return await dispatchRemoteBotSession({ call, host: targetHost, callHost })
      }
      case 'check_folder': {
        const targetHost = hosts.find((host) => host.id === call.hostId)
        return await checkRemoteBotFolder({ call, host: targetHost, callHost })
      }
      case 'check_send':
      case 'send_session':
        return await sendRemoteBotSession({ call, hosts, callHost })
      case 'stop_session': {
        // The first stop can have waited for a connection. Recheck the turn after waking.
        const { guard, hostId, sessionId } = call
        if (guard && guard !== 'checked') {
          const answer = await readRemoteBotSessionState({
            call: { kind: 'session_state', hostId, sessionId, owner: guard },
            host: hosts.find((host) => host.id === hostId),
            callHost,
          })
          if (!answer.ok) return answer
          const state = answer.data as BotWorkSessionState | null
          if (
            !state ||
            state.archivedAt != null ||
            (state.resumedAt ?? 0) !== guard.resumedAt ||
            (guard.turnEndedAt !== null &&
              state.lastTurnEndedAt != null &&
              state.lastTurnEndedAt !== guard.turnEndedAt)
          ) {
            return { ok: true, data: 'changed' }
          }
        }
        return await stopRemoteBotSession({ call, callHost })
      }
      case 'has_bot': {
        if (call.moveId !== undefined) {
          const bundle = {
            botId: call.botId,
            cancelMove: call.moveId,
            ...(call.withdraw && { withdraw: call.withdraw }),
          }
          return await moveRemoteBot({ call: { hostId: call.hostId, bundle }, hosts, callHost })
        }
        const list = (await callHost(
          call.hostId,
          'bots.list',
          undefined,
        )) as Partial<BotList> | null
        if (!Array.isArray(list?.bots) || !list.bots.every((bot) => typeof bot?.id === 'string')) {
          return { ok: false, code: 'failed', message: 'Bot list is unavailable.' }
        }
        return { ok: true, data: list.bots.some((bot) => bot.id === call.botId) }
      }
      case 'count_bot_requests': {
        // Older hosts return the work of all Bots together. Only the total needs to cross the bridge.
        const list = (await callHost(
          call.hostId,
          'bots.list',
          undefined,
        )) as Partial<BotList> | null
        return Array.isArray(list?.requests)
          ? { ok: true, data: list.requests.length }
          : { ok: false, code: 'failed', message: 'Work history is unavailable.' }
      }
      case 'move_bot':
        return await moveRemoteBot({ call, hosts, callHost })
      case 'session_state': {
        const targetHost = hosts.find((host) => host.id === call.hostId)
        return await readRemoteBotSessionState({ call, host: targetHost, callHost })
      }
      case 'find_request_session': {
        const targetHost = hosts.find((host) => host.id === call.hostId)
        return await findRemoteBotRequestSession({
          call,
          host: targetHost,
          deviceId: params.deviceId,
          callHost,
        })
      }
      case 'read_work_requests':
        return await readRemoteBotWorkRequests({ call, callHost })
      case 'respond_permission':
        return await respondRemoteBotPermission({ call, callHost })
      case 'confirm_full_access': {
        const { sessionId, id, holds } = call
        await callHost(call.hostId, 'sessions.botWorkFullAccess', { sessionId, id, holds })
        return { ok: true, data: null }
      }
      case 'work_delivery': {
        const targetHost = hosts.find((host) => host.id === call.hostId)
        return await remoteBotWorkDelivery({ call, host: targetHost, callHost })
      }
      case 'copy_work_session':
        return await copyRemoteBotWorkSession({ call, callHost })
      case 'archive_session':
        return await archiveRemoteBotSession({ call, callHost })
      case 'delete_session':
        return await deleteRemoteBotSession({ call, callHost })
      case 'detach_session':
        return await detachRemoteBotSession({ call, callHost })
      case 'read_session_reply':
        return await readRemoteBotSessionReply({ call, callHost })
      case 'read_session_artifacts':
        return await readRemoteBotSessionArtifacts({ call, callHost })
      case 'read_artifact':
        return await readRemoteBotArtifact({ call, callHost })
      case 'agent_handoff':
        try {
          return { ok: true, data: await callHost(call.hostId, 'bots.agentHandoff', call.payload) }
        } catch (error) {
          if (isUnknownRemoteMethod(error, 'bots.agentHandoff')) {
            return {
              ok: false,
              code: 'outdated',
              message: remoteHandoffNeedsUpdate(hosts, call.hostId),
            }
          }
          throw error
        }
      case 'read_remote_handoff':
        try {
          return {
            ok: true,
            data: await callHost(call.hostId, 'bots.agentHandoffResult', {
              handoffId: call.handoffId,
              ...(call.requestBotId ? { requestBotId: call.requestBotId } : {}),
            }),
          }
        } catch (error) {
          if (isUnknownRemoteMethod(error, 'bots.agentHandoffResult')) {
            return {
              ok: false,
              code: 'outdated',
              message: remoteHandoffNeedsUpdate(hosts, call.hostId),
            }
          }
          throw error
        }
      case 'agent_handoff_follow_up':
        try {
          return {
            ok: true,
            data: await callHost(call.hostId, 'bots.agentHandoffFollowUp', call.payload),
          }
        } catch (error) {
          if (isUnknownRemoteMethod(error, 'bots.agentHandoffFollowUp')) {
            return {
              ok: false,
              code: 'outdated',
              message: remoteHandoffNeedsUpdate(hosts, call.hostId),
            }
          }
          throw error
        }
      default: {
        const _exhaustive: never = call
        return unknownBotRemoteCall(_exhaustive)
      }
    }
  } catch (error) {
    return botRemoteErrorAnswer(error)
  }
}
