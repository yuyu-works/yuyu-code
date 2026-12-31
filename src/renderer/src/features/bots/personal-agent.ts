// Capability gating, ordering, reassignment error classification, and candidate selection helpers
// for the Personal Agent (#408).

import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  BOT_HANDLE_RE,
  BOT_REASSIGN_PROMPT_CHARS,
  botChatOfSession,
  isBotPrivate,
  isBotRequestAwaitingApproval,
  normalizeBotCollab,
  slugifyBotHandle,
  type BotHandoffView,
  type BotHostTarget,
  type BotReassignTarget,
  type BotRequest,
  type BotRoutingMode,
  type BotView,
} from '@shared/bots'
import { botDeliveryWaits } from '@shared/bot-delivery'
import { interruptedRoutineId } from '@shared/bot-work-source'
import { formatPortErrorMessage, portErrorCode } from '@shared/port-rpc'
import type { HostConnection, HostsStatus } from '@shared/remote/hosts'
import { PERSONAL_AGENT_V1 } from '@shared/yuyu/features'
import { errorMessage } from '@renderer/lib/host'
import { hostPath } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import { botErrorOneLine } from './bot-tasks'
import { resolveHandoffEffectiveState, type HandoffEffectiveTone } from './personal-deliverables'

/** Capability flag advertised in `welcome.features` by hosts supporting Personal Agent v1. */
export const PERSONAL_AGENT_V1_FEATURE = 'personal-agent-v1'

const DISMISSED_SETUP_KEY = 'bots.personalSetupDismissed'

function selfSupportsPersonalAgent(status: HostsStatus | null | undefined): boolean {
  const selfFeatures = status?.self?.features
  if (Array.isArray(selfFeatures)) {
    return selfFeatures.includes(PERSONAL_AGENT_V1_FEATURE)
  }
  return PERSONAL_AGENT_V1
}

/**
 * Whether `hostId` supports Personal Agent v1 UI and RPCs.
 *
 * - Remote paired hosts (`hostId !== null`) and the web client's primary host (`isWeb && hostId === null`)
 *   require the `personal-agent-v1` capability flag on the live connection so legacy hosts stay clean
 *   and never receive unsupported RPCs.
 * - On desktop local host (`!isWeb && hostId === null`), use `HostsStatus.self.features`; fall
 *   back to the shared feature switch only when the host does not report a feature list.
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

/** Whether a connection says its computer has no Personal Agent; one that is out of reach says nothing. */
function lacksPersonalAgent(connection: HostConnection | undefined): boolean {
  return connection?.state === 'online' && !connection.features?.includes(PERSONAL_AGENT_V1_FEATURE)
}

/**
 * The Personal Agents of `hosts`, in that order. A computer out of reach keeps the one it named
 * last, so its rows and receipts do not turn into another Bot's each time the connection drops.
 */
export function usePersonalBotIds(hosts: readonly (string | null)[]): readonly string[] {
  const without = useHostsStore(
    useShallow((s) =>
      hosts.filter((id) =>
        id === null
          ? !isWeb && !selfSupportsPersonalAgent(s.status)
          : lacksPersonalAgent(s.status?.hosts?.find((host) => host.id === id)?.connection),
      ),
    ),
  )
  const servedWithout = useWebHostStore((s) => isWeb && lacksPersonalAgent(s.host?.connection))
  return useBotsStore(
    useShallow((s) =>
      hosts.flatMap((id) =>
        without.includes(id) || (id === null && servedWithout)
          ? []
          : (s.personalBotByHost[id ?? ''] ?? []),
      ),
    ),
  )
}

/** The Personal Agent of `hostId`, or null when it has none; see `usePersonalBotIds`. */
export function usePersonalBotId(hostId: string | null): string | null {
  const hosts = useMemo(() => [hostId], [hostId])
  return usePersonalBotIds(hosts)[0] ?? null
}

/** Returns the configured Personal Agent routing mode on `hostId`. */
export function usePersonalRoutingMode(hostId: string | null): BotRoutingMode {
  return useBotsStore((s) => s.routingModeByHost[hostId ?? ''] ?? 'auto')
}

/** Returns whether `botId` is the configured Personal Agent on its home host. */
export function useIsPersonalBot(botId: string | null | undefined): boolean {
  const home = useBotsStore((s) => (botId ? (s.homes[botId] ?? null) : null))
  const personalId = usePersonalBotId(home)
  return Boolean(botId && personalId === botId)
}

/** Whether the session is one of the Personal Agent's own chats. */
export function useIsPersonalChat(sessionId: string): boolean {
  const botId = useBotsStore(
    (s) => Object.values(s.byId).find((bot) => botChatOfSession(bot, sessionId) !== null)?.id,
  )
  return useIsPersonalBot(botId)
}

/** How long a job has run, in the fewest words: "just now", "6 min", "2 h". */
export function jobElapsed(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return i18n.t('common:time.justNow')
  return minutes < 60
    ? i18n.t('bots:tasks.minutes', { count: minutes })
    : i18n.t('bots:tasks.hours', { count: Math.floor(minutes / 60) })
}

export type ReassignErrorKind = 'already_reassigned' | 'quota_or_limit' | 'conflict' | 'rejected'

export interface ClassifiedReassignError {
  kind: ReassignErrorKind
  code: string | null
  detail: string
}

const HOST_STILL_OFFLINE_RE = /^(.+?)\s+is still offline\.?$/i
const HOST_OFFLINE_RE = /^(.+?)\s+is offline\.?$/i
const BOT_PAUSED_REASSIGN_RE =
  /^Bot\s+"(.+?)"\s+is paused\.\s*Resume it before reassigning work to it\.?$/i
const BOT_PAUSED_RE = /^Bot\s+"(.+?)"\s+is paused(?:\..*|\s.*)?$/i
const BOT_DAILY_LIMIT_RE = /^Bot\s+"(.+?)"\s+reached its daily dispatch limit\s*\((\d+)\)\.?$/i
const BOT_MOVED_RE =
  /^Bot\s+"(.+?)"\s+moved to another computer(?:\.|(?:\s+and cannot be set as the Personal Agent here\.?))?$/i
const ALREADY_ASSIGNED_TO_BOT_RE =
  /^This job (?:is|was) already (?:assigned to|owned by)\s+"(.+?)"\.?$/i
const ALREADY_RUNNING_TARGET_RE = /^This work request is already running on that target\.?$/i
const ALREADY_REASSIGNED_RE =
  /^This (?:work request|handoff) was already reassigned(?:\s+or superseded)?\.?$/i
const PREVIOUS_STOPPING_RE = /^The previous work session has not stopped yet\.?$/i
const REQUEST_NOT_WAITING_RE = /^Request\s+\S+\s+is not waiting for its computer\.?$/i
const REQUEST_STATUS_RE = /^Request\s+\S+\s+is in status\s+\S+\.?$/i
const COMPUTER_NOT_FOUND_RE = /^Computer\s+.+?\s+not found\.?$/i
const HOST_UNREACHABLE_RE = /^Could not check work session on\s+(.+?)(?::.*|\.?)$/i
const REQUEST_NOT_FOUND_RE = /^Bot(?: request| handoff)?\s+\S+\s+not found\.?$/i
const BOT_START_FAILED_RE = /^(.+?)\s+could not start the work:\s*(.+)$/i

type PersonalErrorKey =
  | 'personalAgent.errors.hostStillOffline'
  | 'personalAgent.errors.hostOffline'
  | 'personalAgent.errors.botPaused'
  | 'personalAgent.errors.botPausedReassign'
  | 'personalAgent.errors.botDailyLimit'
  | 'personalAgent.errors.botMoved'
  | 'personalAgent.errors.alreadyAssignedToBot'
  | 'personalAgent.errors.alreadyRunningTarget'
  | 'personalAgent.errors.alreadyReassigned'
  | 'personalAgent.errors.previousStillStopping'
  | 'personalAgent.errors.requestNotWaiting'
  | 'personalAgent.errors.requestStatusChanged'
  | 'personalAgent.errors.computerNotFound'
  | 'personalAgent.errors.hostUnreachable'
  | 'personalAgent.errors.requestNotFound'
  | 'personalAgent.errors.botStartFailed'

/**
 * Translates common English host errors from `bots.retryPending`, `bots.moveRequest`,
 * `bots.cancelRequest`, `bots.reassign`, and `bots.setPersonal` into localized strings so users
 * never see raw English sentences in non-English locales.
 */
export function formatPersonalActionError(
  error: unknown,
  translate?: (key: PersonalErrorKey, params?: Record<string, unknown>) => string,
): string {
  const tr = (key: PersonalErrorKey, params?: Record<string, unknown>): string =>
    translate ? translate(key, params) : i18n.t(`yuyu:${key}`, params)
  const raw = errorMessage(error).trim()
  const stillOfflineMatch = HOST_STILL_OFFLINE_RE.exec(raw)
  if (stillOfflineMatch) {
    return tr('personalAgent.errors.hostStillOffline', { host: stillOfflineMatch[1]!.trim() })
  }
  const offlineMatch = HOST_OFFLINE_RE.exec(raw)
  if (offlineMatch) {
    return tr('personalAgent.errors.hostOffline', { host: offlineMatch[1]!.trim() })
  }
  const pausedReassignMatch = BOT_PAUSED_REASSIGN_RE.exec(raw)
  if (pausedReassignMatch) {
    return tr('personalAgent.errors.botPausedReassign', { name: pausedReassignMatch[1]!.trim() })
  }
  const pausedMatch = BOT_PAUSED_RE.exec(raw)
  if (pausedMatch) {
    return tr('personalAgent.errors.botPaused', { name: pausedMatch[1]!.trim() })
  }
  const dailyLimitMatch = BOT_DAILY_LIMIT_RE.exec(raw)
  if (dailyLimitMatch) {
    return tr('personalAgent.errors.botDailyLimit', {
      name: dailyLimitMatch[1]!.trim(),
      max: dailyLimitMatch[2]!.trim(),
    })
  }
  const movedMatch = BOT_MOVED_RE.exec(raw)
  if (movedMatch) {
    return tr('personalAgent.errors.botMoved', { name: movedMatch[1]!.trim() })
  }
  const assignedMatch = ALREADY_ASSIGNED_TO_BOT_RE.exec(raw)
  if (assignedMatch) {
    return tr('personalAgent.errors.alreadyAssignedToBot', { name: assignedMatch[1]!.trim() })
  }
  if (ALREADY_RUNNING_TARGET_RE.test(raw)) {
    return tr('personalAgent.errors.alreadyRunningTarget')
  }
  if (ALREADY_REASSIGNED_RE.test(raw)) {
    return tr('personalAgent.errors.alreadyReassigned')
  }
  if (PREVIOUS_STOPPING_RE.test(raw)) {
    return tr('personalAgent.errors.previousStillStopping')
  }
  if (REQUEST_NOT_WAITING_RE.test(raw)) {
    return tr('personalAgent.errors.requestNotWaiting')
  }
  if (REQUEST_STATUS_RE.test(raw)) {
    return tr('personalAgent.errors.requestStatusChanged')
  }
  if (COMPUTER_NOT_FOUND_RE.test(raw)) {
    return tr('personalAgent.errors.computerNotFound')
  }
  const unreachableMatch = HOST_UNREACHABLE_RE.exec(raw)
  if (unreachableMatch) {
    return tr('personalAgent.errors.hostUnreachable', { host: unreachableMatch[1]!.trim() })
  }
  if (REQUEST_NOT_FOUND_RE.test(raw)) {
    return tr('personalAgent.errors.requestNotFound')
  }
  const startFailedMatch = BOT_START_FAILED_RE.exec(raw)
  if (startFailedMatch) {
    const innerReason = formatPersonalActionError(startFailedMatch[2]!.trim(), translate)
    return tr('personalAgent.errors.botStartFailed', {
      name: startFailedMatch[1]!.trim(),
      reason: innerReason,
    })
  }
  return raw
}

/** Says why a job expired in the user's language, or null when its request does not tell. */
export function expiredJobReason(
  request: BotRequest | null | undefined,
  hostName: string | null | undefined,
): string | null {
  if (request?.status !== 'expired') return null
  switch (request.errorCode) {
    case 'bot_offline':
      return hostName ? i18n.t('yuyu:personalAgent.ticket.expiredNote', { host: hostName }) : null
    case 'bot_no_answer':
      return i18n.t('yuyu:personalAgent.ticket.expiredNoAnswer', {
        hours: request.errorParams?.hours ?? 24,
      })
    default:
      return botErrorOneLine(request)
  }
}

/**
 * Classifies an error rejected by `bots.reassign` so the UI can distinguish a concurrent
 * reassignment (`conflict` / already reassigned or superseded) from a retryable admission or
 * launch rejection where the original work continues running untouched.
 */
export function classifyReassignError(
  error: unknown,
  translate?: (key: PersonalErrorKey, params?: Record<string, unknown>) => string,
): ClassifiedReassignError {
  const code = portErrorCode(error)
  const rawDetail = formatPortErrorMessage(error)
  const translated = formatPersonalActionError(error, translate)
  const detail =
    translated && translated !== '[object Object]'
      ? translated
      : formatPersonalActionError(rawDetail, translate)
  const data =
    typeof error === 'object' && error !== null && 'data' in error
      ? (error as { data?: { reason?: unknown } }).data
      : undefined
  const reason = typeof data?.reason === 'string' ? data.reason : null

  if (code === 'conflict') {
    if (
      reason === 'already_reassigned' ||
      /\balready reassigned\b|\bsuperseded\b/i.test(rawDetail)
    ) {
      return { kind: 'already_reassigned', code, detail }
    }
    if (
      reason === 'queue_full' ||
      reason === 'daily_limit' ||
      /\bdaily dispatch limit\b|\bquota\b|\bqueue\b|\blimit\b/i.test(rawDetail)
    ) {
      return { kind: 'quota_or_limit', code, detail }
    }
    return { kind: 'conflict', code, detail }
  }
  return { kind: 'rejected', code, detail }
}

function escapeAttrValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

function findExactReassignReceiptLead(
  root: ParentNode,
  ids: { nextRequestId?: string; nextHandoffId?: string },
): HTMLElement | null {
  if (ids.nextRequestId) {
    const el = root.querySelector<HTMLElement>(
      `[data-personal-ticket][data-personal-request-id="${escapeAttrValue(ids.nextRequestId)}"] .kpa-ticket__lead`,
    )
    if (el && !el.hasAttribute('disabled')) return el
  }
  if (ids.nextHandoffId) {
    const el = root.querySelector<HTMLElement>(
      `[data-personal-ticket][data-personal-handoff-id="${escapeAttrValue(ids.nextHandoffId)}"] .kpa-ticket__lead`,
    )
    if (el && !el.hasAttribute('disabled')) return el
  }
  return null
}

/**
 * Picks a sensible element to focus after a reassignment (when the old receipt's
 * Reassign button disappears): prefers the newly created receipt, then the message composer,
 * then the latest visible routing receipt.
 */
export function findPersonalReassignFocusTarget(
  root: ParentNode,
  ids: { nextRequestId?: string; nextHandoffId?: string },
): HTMLElement | null {
  const exact = findExactReassignReceiptLead(root, ids)
  if (exact) return exact
  const composer = root.querySelector<HTMLElement>(
    '[data-composer] [contenteditable="true"], [data-composer] [role="textbox"], [data-composer] textarea',
  )
  if (composer) return composer
  const leads = root.querySelectorAll<HTMLElement>('[data-personal-ticket] .kpa-ticket__lead')
  return leads.length > 0 ? (leads[leads.length - 1] ?? null) : null
}

/**
 * Moves focus to the newly created receipt (or chat composer fallback) once a job is reassigned, as
 * the button that did it goes away, so keyboard focus never drops to `document.body`.
 */
export function scheduleFocusAfterPersonalReassign(ids: {
  nextRequestId?: string
  nextHandoffId?: string
}): void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return
  const focusExact = (): boolean => {
    const exact = findExactReassignReceiptLead(document, ids)
    if (!exact) return false
    exact.focus()
    return true
  }
  requestAnimationFrame(() => {
    if (focusExact()) return
    requestAnimationFrame(() => {
      if (focusExact()) return
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement) return
      findPersonalReassignFocusTarget(document, ids)?.focus()
    })
  })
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

/**
 * Effective `acceptAutoRoute` switch aligned with #620: honors an explicit boolean on
 * `bot.routing.acceptAutoRoute`, otherwise defaults to `false` for private Bots and `true`
 * for non-private Bots.
 */
export function effectiveAutoRouteEnabled(bot: Pick<BotView, 'collab' | 'routing'>): boolean {
  if (typeof bot.routing?.acceptAutoRoute === 'boolean') return bot.routing.acceptAutoRoute
  return !isBotPrivate(bot)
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
  return effectiveAutoRouteEnabled(target)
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
 * Lists same-host Bots visible to the Personal Agent in the Reassign menu, in the order of `peers`
 * with the ones that cannot take the job last.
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
  const blocked = ({ current, selectable }: ReassignBotCandidate) => !current && !selectable
  return out.sort((a, b) => Number(blocked(a)) - Number(blocked(b)))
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

/** A job the sidebar row names. */
export interface PersonalSidebarJob {
  /** The Bot it was handed to; null when the assistant does it itself. */
  botId: string | null
  title: string
  /** What it asks the user, as the agent worded the call. */
  asks?: string | null
}

export interface PersonalSidebarCounts {
  workingCount: number
  queuedCount: number
  waitingHostCount: number
  needsCount: number
  failedCount: number
  doneToday: number
  /** The one job that needs the user, or else the only one there is; null for several. */
  only: PersonalSidebarJob | null
}

function startOfLocalDay(now: number): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

type PersonalBucket = 'needs' | 'failed' | 'working' | 'host' | 'queued' | 'done'

const BUCKET_OF_TONE: Partial<Record<HandoffEffectiveTone, PersonalBucket>> = {
  needs_you: 'needs',
  failed: 'failed',
  expired: 'failed',
  running: 'working',
  waiting_host: 'host',
  queued: 'queued',
  done: 'done',
}

function bucketOfRequest(request: BotRequest): PersonalBucket | undefined {
  if (interruptedRoutineId(request)) return undefined
  if (isBotRequestAwaitingApproval(request)) return 'needs'
  switch (request.status) {
    case 'running':
    case 'received':
      return 'working'
    case 'queued':
      return 'queued'
    case 'waiting_host':
      return 'host'
    case 'failed':
    case 'expired':
      return 'failed'
    case 'delivered':
      return botDeliveryWaits(request.delivery) ? 'needs' : 'done'
    default:
      return undefined
  }
}

/**
 * Aggregates active self-work requests and outgoing handoffs for the Personal Agent sidebar row.
 * - Takes `bot.needsYouCount`, which holds what its own chats ask, and adds the handed-off jobs that
 *   wait for the user somewhere else.
 * - Routes handed-off jobs into their true live buckets (`needs_you`, `waiting_host`, `queued`,
 *   `running`, `failed`/`expired`, `done`) rather than labeling every running handoff as working.
 * - Filters `doneToday` and settled handoff failures to the current local day (`startOfLocalDay`)
 *   so 3+ day old records in the 7-day ledger never inflate today's count.
 */
export function computePersonalSidebarCounts(
  bot: Pick<BotView, 'id' | 'needsYouCount' | 'handoffs'> &
    Partial<Pick<BotView, 'chats' | 'mainSessionId'>>,
  requests: readonly BotRequest[],
  unread: boolean,
  options?: {
    now?: number
    requestsById?: Readonly<Record<string, BotRequest>>
  },
): PersonalSidebarCounts {
  const dayStart = startOfLocalDay(options?.now ?? Date.now())
  const requestsById = options?.requestsById ?? {}
  const jobs: Record<PersonalBucket, PersonalSidebarJob[]> = {
    needs: [],
    failed: [],
    working: [],
    host: [],
    queued: [],
    done: [],
  }
  const add = (bucket: PersonalBucket | undefined, job: PersonalSidebarJob, at: number) => {
    if (!bucket || ((bucket === 'failed' || bucket === 'done') && at < dayStart)) return
    jobs[bucket].push(job)
  }

  const ownChats = new Set([bot.mainSessionId, ...(bot.chats ?? []).map((chat) => chat.sessionId)])
  let needsCount = bot.needsYouCount
  for (const handoff of bot.handoffs ?? []) {
    if (handoff.fromBotId !== bot.id || handoff.reassignedTo) continue
    const { tone, linkedRequest } = resolveHandoffEffectiveState({ handoff, requestsById })
    const bucket = BUCKET_OF_TONE[tone]
    if (bucket === 'failed' && handoff.dismissedAt !== undefined) continue
    const askedIn = linkedRequest?.escalatedSessionId
    if (tone === 'needs_you' && (!askedIn || !ownChats.has(askedIn))) needsCount++
    add(
      bucket,
      { botId: handoff.toBotId, title: handoff.title, asks: linkedRequest?.waitingTitle },
      handoff.endedAt ?? handoff.createdAt,
    )
  }
  for (const request of requests) {
    if (request.archivedAt !== null || request.supersededBy || request.reassignedTo) continue
    const bucket = bucketOfRequest(request)
    if (bucket === 'done' && !unread) continue
    add(
      bucket,
      { botId: null, title: request.title, asks: request.waitingTitle },
      request.endedAt ?? request.updatedAt,
    )
  }

  const openCount =
    needsCount + jobs.failed.length + jobs.working.length + jobs.host.length + jobs.queued.length
  const named =
    needsCount > 0
      ? jobs.needs
      : openCount > 0
        ? [...jobs.failed, ...jobs.working, ...jobs.host, ...jobs.queued]
        : jobs.done
  return {
    workingCount: jobs.working.length,
    queuedCount: jobs.queued.length,
    waitingHostCount: jobs.host.length,
    needsCount,
    failedCount: jobs.failed.length,
    doneToday: jobs.done.length,
    only: needsCount <= 1 && named.length === 1 ? named[0]! : null,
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

/** The words of an ended job that a host lost in a restart, to go with its reassignment. */
export function lostPromptOf(
  handoff: BotHandoffView | undefined,
  prompt: string | undefined,
): string | undefined {
  const fits = prompt !== undefined && prompt.length <= BOT_REASSIGN_PROMPT_CHARS
  return handoff?.originalPromptUnavailable && fits ? prompt : undefined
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
