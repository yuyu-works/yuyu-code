// Capability gating, ordering, reassignment error classification, and candidate selection helpers
// for the Personal Agent (#408).

import {
  BOT_HANDLE_RE,
  isBotPrivate,
  normalizeBotCollab,
  normalizeBotRoutingProfile,
  slugifyBotHandle,
  type BotHostTarget,
  type BotReassignTarget,
  type BotRequest,
  type BotRoutingMode,
  type BotView,
} from '@shared/bots'
import { formatPortErrorMessage, portErrorCode } from '@shared/port-rpc'
import type { HostsStatus } from '@shared/remote/hosts'
import { errorMessage } from '@renderer/lib/host'
import { hostPath } from '@renderer/lib/host-paths'
import { isWeb } from '@renderer/lib/platform'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'

/** Capability flag advertised in `welcome.features` by hosts supporting Personal Agent v1. */
export const PERSONAL_AGENT_V1_FEATURE = 'personal-agent-v1'

/**
 * Whether the bundled local desktop host declares `personal-agent-v1` by default.
 * Kept false until the final host PR declares `personal-agent-v1` (routing receipts, catalog
 * injection, and push payload fields). When `HostsStatus.self` explicitly carries a `features`
 * array, that declaration takes precedence automatically.
 */
export const LOCAL_HOST_PERSONAL_AGENT_V1 = false

const DISMISSED_SETUP_KEY = 'bots.personalSetupDismissed'

function selfSupportsPersonalAgent(status: HostsStatus | null | undefined): boolean {
  const selfFeatures = (status?.self as { features?: readonly string[] } | undefined)?.features
  if (Array.isArray(selfFeatures)) {
    return selfFeatures.includes(PERSONAL_AGENT_V1_FEATURE)
  }
  return LOCAL_HOST_PERSONAL_AGENT_V1
}

/**
 * Whether `hostId` supports Personal Agent v1 UI and RPCs.
 *
 * - Remote paired hosts (`hostId !== null`) and the web client's primary host (`isWeb && hostId === null`)
 *   require the `personal-agent-v1` capability flag on the live connection so legacy hosts stay clean
 *   and never receive unsupported RPCs.
 * - On desktop local host (`!isWeb && hostId === null`), the feature stays hidden until
 *   `personal-agent-v1` is declared (either via `HostsStatus.self.features` or once the bundled
 *   host enables `LOCAL_HOST_PERSONAL_AGENT_V1`).
 */
export function hostSupportsPersonalAgent(hostId: string | null): boolean {
  if (hostId === null) {
    if (!isWeb) {
      return selfSupportsPersonalAgent(useHostsStore.getState().status)
    }
    const conn = useWebHostStore.getState().host?.connection
    return conn?.state === 'online' && conn.features?.includes(PERSONAL_AGENT_V1_FEATURE) === true
  }
  const match = useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)
  return (
    match?.connection.state === 'online' &&
    match.connection.features?.includes(PERSONAL_AGENT_V1_FEATURE) === true
  )
}

/** Reactive subscription to whether `hostId` advertises Personal Agent v1 support. */
export function useHostSupportsPersonalAgent(hostId: string | null): boolean {
  const webSupports = useWebHostStore((state) => {
    if (!isWeb || hostId !== null) return false
    const conn = state.host?.connection
    return conn?.state === 'online' && conn.features?.includes(PERSONAL_AGENT_V1_FEATURE) === true
  })
  const desktopHostSupports = useHostsStore((state) => {
    if (hostId === null) {
      return !isWeb && selfSupportsPersonalAgent(state.status)
    }
    const match = state.status?.hosts?.find((h) => h.id === hostId)
    return (
      match?.connection.state === 'online' &&
      match.connection.features?.includes(PERSONAL_AGENT_V1_FEATURE) === true
    )
  })
  if (hostId === null) return isWeb ? webSupports : desktopHostSupports
  return desktopHostSupports
}

/** Returns the configured Personal Agent Bot ID on `hostId` when supported, else null. */
export function usePersonalBotId(hostId: string | null): string | null {
  const supported = useHostSupportsPersonalAgent(hostId)
  const id = useBotsStore((s) => s.personalBotByHost[hostId ?? ''] ?? null)
  return supported ? id : null
}

/** Returns the configured Personal Agent routing mode on `hostId`. */
export function usePersonalRoutingMode(hostId: string | null): BotRoutingMode {
  return useBotsStore((s) => s.routingModeByHost[hostId ?? ''] ?? 'auto')
}

/** Returns whether `botId` is the configured Personal Agent on its home host (and capability is active). */
export function useIsPersonalBot(botId: string | null | undefined): boolean {
  const home = useBotsStore((s) => (botId ? (s.homes[botId] ?? null) : null))
  const personalId = usePersonalBotId(home)
  return Boolean(botId && personalId === botId)
}

export type ReassignErrorKind = 'already_reassigned' | 'quota_or_limit' | 'conflict' | 'rejected'

export interface ClassifiedReassignError {
  kind: ReassignErrorKind
  code: string | null
  detail: string
}

/**
 * Classifies an error rejected by `bots.reassign` so the UI can distinguish a concurrent
 * reassignment (`conflict` / already reassigned or superseded) from a retryable admission or
 * launch rejection where the original work continues running untouched.
 */
export function classifyReassignError(error: unknown): ClassifiedReassignError {
  const code = portErrorCode(error)
  const rawDetail = formatPortErrorMessage(error)
  const translated = errorMessage(error)
  const detail = translated && translated !== '[object Object]' ? translated : rawDetail
  const data =
    typeof error === 'object' && error !== null && 'data' in error
      ? (error as { data?: { reason?: unknown } }).data
      : undefined
  const reason = typeof data?.reason === 'string' ? data.reason : null

  if (code === 'conflict') {
    if (/\balready reassigned\b|\bsuperseded\b/i.test(rawDetail)) {
      return { kind: 'already_reassigned', code, detail }
    }
    if (
      reason === 'queue_full' ||
      /\bdaily dispatch limit\b|\bquota\b|\bqueue\b|\blimit\b/i.test(rawDetail)
    ) {
      return { kind: 'quota_or_limit', code, detail }
    }
    return { kind: 'conflict', code, detail }
  }
  return { kind: 'rejected', code, detail }
}

/** Pins the Personal Agent Bot to row 0 while preserving the relative order of all other Bots. */
export function sortWithPersonalFirst(
  bots: readonly BotView[],
  personalBotId: string | null,
): BotView[] {
  if (!personalBotId) return [...bots]
  const index = bots.findIndex((bot) => bot.id === personalBotId)
  if (index <= 0) return [...bots]
  const personal = bots[index]!
  return [personal, ...bots.slice(0, index), ...bots.slice(index + 1)]
}

/** Whether `target` can receive auto-routed jobs from `personalBotId` on the same host. */
export function isAutoRoutablePeer(target: BotView, personalBotId: string | null): boolean {
  if (target.id === personalBotId || target.relocatedTo || target.paused) return false
  const collab = normalizeBotCollab(target.collab)
  if (collab.private) {
    if (!personalBotId || !collab.exceptions.includes(personalBotId)) return false
  } else if (!collab.acceptHandoffs) {
    return false
  }
  const routing = normalizeBotRoutingProfile(target.routing)
  return routing.acceptAutoRoute
}

/** Splits same-host peer Bots into auto-routable specialists and excluded peers for display. */
export function partitionAutoRoutePeers(
  peers: readonly BotView[],
  personalBotId: string | null,
): { enabled: BotView[]; excluded: BotView[] } {
  const enabled: BotView[] = []
  const excluded: BotView[] = []
  for (const peer of peers) {
    if (peer.id === personalBotId || peer.relocatedTo) continue
    if (isAutoRoutablePeer(peer, personalBotId)) enabled.push(peer)
    else excluded.push(peer)
  }
  return { enabled, excluded }
}

export interface ReassignBotCandidate {
  bot: BotView
  /** True when the candidate is currently assigned to the job. */
  current: boolean
  /** True when the candidate can accept a reassigned handoff now. */
  selectable: boolean
  /** Human-meaningful blocker code when not selectable. */
  disabledReason: 'current' | 'paused' | 'no_handoffs' | null
}

/**
 * Lists same-host Bots visible to the Personal Agent in the Reassign dialog.
 * Private Bots that did not whitelist `originBotId` are excluded entirely so private Bots stay hidden.
 */
export function personalAgentReassignCandidates(params: {
  peers: readonly BotView[]
  originBotId: string
  currentTargetBotId: string | null
}): ReassignBotCandidate[] {
  const { peers, originBotId, currentTargetBotId } = params
  const out: ReassignBotCandidate[] = []
  for (const bot of peers) {
    if (bot.id === originBotId || bot.relocatedTo) continue
    const collab = normalizeBotCollab(bot.collab)
    if (isBotPrivate(bot) && !collab.exceptions.includes(originBotId)) continue
    const current = bot.id === currentTargetBotId
    const blockedByHandoffs = !collab.private && !collab.acceptHandoffs
    const disabledReason = current
      ? 'current'
      : bot.paused
        ? 'paused'
        : blockedByHandoffs
          ? 'no_handoffs'
          : null
    out.push({
      bot,
      current,
      selectable: disabledReason === null,
      disabledReason,
    })
  }
  return out.sort(
    (a, b) => Number(b.selectable) - Number(a.selectable) || a.bot.name.localeCompare(b.bot.name),
  )
}

/** Generates a valid, non-colliding `@handle` for one-click Personal Agent creation on a host. */
export function pickPersonalHandle(
  preferredName: string,
  existingHandles: Iterable<string>,
  preferredBase = 'me',
): string {
  const taken = new Set<string>()
  for (const h of existingHandles) taken.add(h.trim().toLowerCase())
  const candidates = [preferredBase, 'assistant', slugifyBotHandle(preferredName)].filter(
    (item): item is string => Boolean(item) && BOT_HANDLE_RE.test(item),
  )
  for (const base of candidates) {
    if (!taken.has(base)) return base
  }
  const stem = (candidates[0] ?? 'assistant').slice(0, 28)
  for (let n = 2; n <= 99; n++) {
    const next = `${stem}-${n}`
    if (BOT_HANDLE_RE.test(next) && !taken.has(next)) return next
  }
  return `me-${Date.now().toString(36).slice(-4)}`
}

/** Reads whether the user dismissed the one-click setup row for `hostId` on this device. */
export function isPersonalSetupDismissed(hostId: string | null): boolean {
  const map = readJson<Record<string, boolean>>(DISMISSED_SETUP_KEY, {})
  return map[hostId ?? ''] === true
}

/** Persists dismissal (or re-enabling) of the one-click setup row for `hostId` on this device. */
export function setPersonalSetupDismissed(hostId: string | null, dismissed: boolean): void {
  const map = readJson<Record<string, boolean>>(DISMISSED_SETUP_KEY, {})
  const key = hostId ?? ''
  if (dismissed) map[key] = true
  else delete map[key]
  writeJson(DISMISSED_SETUP_KEY, map)
}

/**
 * Whether `bots.moveRequest(requestId, null)` can move `request` to the Bot's Home Host.
 * `bots.moveRequest` strictly requires `status === 'waiting_host'`, and `targets` must have been
 * fetched from `botHome` rather than cached from another host.
 */
export function canMovePersonalRequestLocal(params: {
  request: BotRequest | undefined
  workspace?: boolean
  targets: readonly BotHostTarget[]
  targetsHome: string | null
  botHome: string | null
}): boolean {
  const { request, workspace, targets, targetsHome, botHome } = params
  if (!request || request.status !== 'waiting_host') return false
  if (request.targetHostId === null || workspace) return false
  if (targetsHome !== botHome) return false
  const localTarget = targets.find((item) => item.hostId === null && item.online)
  if (!localTarget) return false
  const rawReqPath = hostPath(request.projectPath)
  return localTarget.projects.some(
    (p) => hostPath(p.path) === rawReqPath || p.name === request.projectName,
  )
}

/** Strips any `kettu-host:<hostId>:` qualifier so receipt paths compare cleanly against raw Bot grants. */
export function normalizeReassignProjectPath(
  projectPath: string | null | undefined,
): string | null {
  if (!projectPath) return null
  const raw = hostPath(projectPath)
  return raw || null
}

/**
 * Whether the chosen "handle directly" target `(selectedHostId, selectedProjectPath)` matches the
 * job's current self-work target. Compares BOTH normalized `hostId` and stripped `projectPath` so
 * cross-host moves to the same folder path remain selectable while identical targets stay disabled.
 */
export function isSameSelfReassignTarget(params: {
  currentTargetKind: 'bot' | 'self'
  currentHostId?: string | null
  currentProjectPath?: string | null
  selectedHostId?: string | null
  selectedProjectPath?: string | null
}): boolean {
  if (params.currentTargetKind !== 'self') return false
  const curPath = normalizeReassignProjectPath(params.currentProjectPath)
  const selPath = normalizeReassignProjectPath(params.selectedProjectPath)
  if (curPath !== selPath) return false
  if (curPath === null) return true
  return (params.currentHostId ?? null) === (params.selectedHostId ?? null)
}

export interface PersonalSidebarCounts {
  workingCount: number
  queuedCount: number
  waitingHostCount: number
  needsCount: number
  failedCount: number
  doneToday: number
  hasRunningOutgoing: boolean
}

/**
 * Aggregates active self-work requests and outgoing handoffs for the Personal Agent sidebar row.
 * Uses `bot.needsYouCount` directly because the host already counts awaiting-approval requests in it.
 */
export function computePersonalSidebarCounts(
  bot: Pick<BotView, 'id' | 'needsYouCount' | 'handoffs'>,
  requests: readonly BotRequest[],
  unread: boolean,
): PersonalSidebarCounts {
  const outgoing = (bot.handoffs ?? []).filter((h) => h.fromBotId === bot.id && !h.reassignedTo)
  const activeReqs = requests.filter(
    (r) => r.archivedAt === null && !r.supersededBy && !r.reassignedTo,
  )
  const runningOutgoing = outgoing.filter((h) => h.status === 'running').length
  return {
    workingCount:
      activeReqs.filter((r) => r.status === 'running' || r.status === 'received').length +
      runningOutgoing,
    queuedCount: activeReqs.filter((r) => r.status === 'queued').length,
    waitingHostCount: activeReqs.filter((r) => r.status === 'waiting_host').length,
    needsCount: bot.needsYouCount,
    failedCount:
      activeReqs.filter((r) => r.status === 'failed').length +
      outgoing.filter((h) => h.status === 'failed').length,
    doneToday:
      outgoing.filter((h) => h.status === 'completed').length +
      (unread ? activeReqs.filter((r) => r.status === 'delivered').length : 0),
    hasRunningOutgoing: runningOutgoing > 0,
  }
}

/**
 * Whether the one-click Personal Assistant setup row should be eligible to render for `hostId`.
 * Waits for `syncedAt[hostId]` on remote hosts so the row never flashes before `bots.list` loads.
 */
export function shouldShowPersonalSetupRow(params: {
  supportsPersonal: boolean
  away: boolean
  personalBotId: string | null
  hostId: string | null
  loaded: boolean
  syncedAt: Readonly<Record<string, number>>
}): boolean {
  const { supportsPersonal, away, personalBotId, hostId, loaded, syncedAt } = params
  if (!supportsPersonal || away || personalBotId !== null) return false
  if (hostId === null) return loaded
  return hostId in syncedAt
}

/**
 * Undoes a Personal Agent reassignment and removes any routing rule memory created during the
 * original reassignment once the reverse reassignment succeeds.
 */
export async function undoPersonalReassignment(params: {
  homeHostId: string | null
  originBotId: string
  nextRequestId?: string
  nextHandoffId?: string
  previousTarget: BotReassignTarget
  rememberedMemoryId?: string | null
  reassign: (input: {
    requestId?: string
    handoffId?: string
    target: BotReassignTarget
    rememberRule: boolean
    homeHostId: string | null
  }) => Promise<unknown>
  removeMemory: (homeHostId: string | null, botId: string, memoryId: string) => Promise<unknown>
}): Promise<void> {
  await params.reassign({
    ...(params.nextRequestId ? { requestId: params.nextRequestId } : {}),
    ...(params.nextHandoffId && !params.nextRequestId ? { handoffId: params.nextHandoffId } : {}),
    target: params.previousTarget,
    rememberRule: false,
    homeHostId: params.homeHostId,
  })
  if (params.rememberedMemoryId) {
    await params
      .removeMemory(params.homeHostId, params.originBotId, params.rememberedMemoryId)
      .catch(() => {})
  }
}
