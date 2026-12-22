// Helpers for reading Personal Agent deliverables and optional routing metadata on top of
// the shared `BotDeliverable` contract from `@shared/bots`.

import {
  isBotRequestAwaitingApproval,
  normalizeBotDeliverables,
  type BotDeliverable,
  type BotDeliverableArtifactType,
  type BotHandoffView,
  type BotReassignRef,
  type BotRequest,
  type BotRoutingTarget,
} from '@shared/bots'
import type {
  BotHandoffDispatchRef,
  BotHandoffEntry,
  FromHandoff,
  FromHandoffFile,
} from '@shared/thread'
import { botDeliveryOutcome } from './bot-tasks'

export type DeliverableArtifactType = BotDeliverableArtifactType
export type DeliverableItem = BotDeliverable

function hasExplicitDeliverablesArray(source: unknown): readonly unknown[] | null {
  if (Array.isArray(source)) return source
  if (
    typeof source === 'object' &&
    source !== null &&
    'deliverables' in source &&
    Array.isArray((source as { deliverables?: unknown }).deliverables)
  ) {
    return (source as { deliverables: readonly unknown[] }).deliverables
  }
  return null
}

function legacyFilesToDeliverables(
  legacyFiles: readonly FromHandoffFile[] | undefined,
): BotDeliverable[] {
  if (!Array.isArray(legacyFiles) || legacyFiles.length === 0) return []
  return normalizeBotDeliverables(
    legacyFiles.map((file) => ({
      kind: 'file' as const,
      name: file.name,
      relativePath: file.path,
      bytes: file.bytes,
      mimeType: null,
      hostId: null,
    })),
  )
}

/**
 * Extracts normalized `BotDeliverable` entries from a host payload (such as `BotRequest`,
 * `BotHandoffEntry`, `BotHandoffView`, or `FromHandoff`).
 *
 * When `source` explicitly includes a `deliverables` array (including an explicit empty array `[]`
 * emitted after an artifact is deleted), that array is authoritative and clears any stale legacy
 * file fallback. Legacy `FromHandoffFile[]` entries are converted only when `deliverables` is
 * absent (older hosts) or appended without duplicating paths already listed in a non-empty list.
 */
export function readDeliverables(
  source: unknown,
  legacyFiles?: readonly FromHandoffFile[],
): BotDeliverable[] {
  const explicit = hasExplicitDeliverablesArray(source)
  if (explicit !== null) {
    // Explicit empty array (`deliverables: []`) clears the deliverable card after deletion.
    if (explicit.length === 0) return []
    const normalized = normalizeBotDeliverables(explicit)
    if (!Array.isArray(legacyFiles) || legacyFiles.length === 0) return normalized
    const existingFiles = new Set(
      normalized
        .filter((item): item is Extract<BotDeliverable, { kind: 'file' }> => item.kind === 'file')
        .map((item) => item.relativePath),
    )
    const extraLegacy = legacyFilesToDeliverables(legacyFiles).filter(
      (item) => item.kind === 'file' && !existingFiles.has(item.relativePath),
    )
    return extraLegacy.length > 0 ? [...normalized, ...extraLegacy] : normalized
  }
  return legacyFilesToDeliverables(legacyFiles)
}

/**
 * Resolves live deliverables across an authoritative source (such as a live `BotHandoffEntry`
 * patched via `entry.update` with explicit `deliverables: []`) and an optional historical fallback
 * snapshot (such as `FromHandoff` or `BotReceiptJob`).
 */
export function resolveLiveDeliverables(params: {
  /** Authoritative live entry whose explicit `deliverables` array (even `[]`) wins immediately. */
  entry?: unknown
  /** Live host record (`BotRequest` or `BotHandoffView`) if present in the Bots store. */
  liveRecord?: unknown
  /** Whether `liveRecord` itself is authoritative even when its `deliverables` property was deleted. */
  liveRecordAuthoritative?: boolean
  /** Historical/stored snapshot used only when neither `entry` nor `liveRecord` carries state. */
  fallback?: unknown
  /** Optional legacy `FromHandoffFile[]` fallback for hosts predating structured deliverables. */
  legacyFiles?: readonly FromHandoffFile[]
}): BotDeliverable[] {
  const { entry, liveRecord, liveRecordAuthoritative = false, fallback, legacyFiles } = params
  if (hasExplicitDeliverablesArray(entry) !== null) {
    return readDeliverables(entry)
  }
  if (hasExplicitDeliverablesArray(liveRecord) !== null) {
    return readDeliverables(liveRecord)
  }
  if (liveRecordAuthoritative && liveRecord !== undefined && liveRecord !== null) {
    return []
  }
  return readDeliverables(fallback, legacyFiles)
}

/** Reads optional routing rationale text from a receipt job, request, or handoff payload. */
export function readRoutingReason(source: unknown): string | null {
  if (typeof source !== 'object' || source === null) return null
  const o = source as Record<string, unknown>
  for (const key of ['routingReason', 'routeReason', 'dispatchReason']) {
    const val = o[key]
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return null
}

/** Reads optional explicit handoff ID stamped on a `BotHandoffEntry` payload. */
export function readHandoffId(source: unknown): string | null {
  if (typeof source !== 'object' || source === null) return null
  const o = source as Record<string, unknown>
  const val = o.handoffId
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null
}

function readReassignRefField(
  source: unknown,
  key: 'reassignedTo' | 'reassignedFrom',
): BotReassignRef | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const val = (source as Record<string, unknown>)[key]
  if (typeof val !== 'object' || val === null) return undefined
  const ref = val as Partial<BotReassignRef>
  if ((ref.kind !== 'bot' && ref.kind !== 'self') || typeof ref.botId !== 'string') {
    return undefined
  }
  return ref as BotReassignRef
}

/** Reads optional `reassignedTo` stamped on a `BotHandoffEntry` or `BotReceiptJob`. */
export function readReassignedTo(source: unknown): BotReassignRef | undefined {
  return readReassignRefField(source, 'reassignedTo')
}

/** Reads optional `reassignedFrom` stamped on a `BotHandoffEntry` or `BotReceiptJob`. */
export function readReassignedFrom(source: unknown): BotReassignRef | undefined {
  return readReassignRefField(source, 'reassignedFrom')
}

/** Reads optional target host/project metadata stamped directly on a `BotHandoffEntry`. */
export function readHandoffTargetMeta(source: unknown): {
  targetHostId?: string | null
  targetHostName?: string
  projectPath?: string
  projectName?: string
  workspace?: boolean
} {
  if (typeof source !== 'object' || source === null) return {}
  const o = source as Record<string, unknown>
  return {
    ...(o.targetHostId === null || typeof o.targetHostId === 'string'
      ? { targetHostId: o.targetHostId }
      : {}),
    ...(typeof o.targetHostName === 'string' && o.targetHostName.trim()
      ? { targetHostName: o.targetHostName.trim() }
      : {}),
    ...(typeof o.projectPath === 'string' ? { projectPath: o.projectPath } : {}),
    ...(typeof o.projectName === 'string' && o.projectName.trim()
      ? { projectName: o.projectName.trim() }
      : {}),
    ...(typeof o.workspace === 'boolean' ? { workspace: o.workspace } : {}),
  }
}

export interface HandoffDisplayTarget {
  isWorkspace: boolean
  targetHostId: string | null
  targetHostFallbackName: string
  projectPath: string | null
  projectName: string
}

/**
 * Resolves the display destination (workspace vs project + host) for a handed-off ticket while
 * honoring #620's explicit `workspace: boolean` contract:
 * - `workspace === true` stays scoped to the specialist Bot's workspace and never falls back to
 *   `targetBot.routing.defaultTarget`.
 * - `workspace === false` (or an explicit project dispatch/request) displays the concrete project
 *   and host.
 */
export function resolveHandoffDisplayTarget(params: {
  entryMeta: ReturnType<typeof readHandoffTargetMeta>
  primaryDispatch?: BotHandoffDispatchRef
  linkedRequest?: BotRequest
  defaultTarget: BotRoutingTarget | null
}): HandoffDisplayTarget {
  const { entryMeta, primaryDispatch, linkedRequest, defaultTarget } = params
  const dispatchHostName =
    primaryDispatch && 'targetHostName' in primaryDispatch
      ? ((primaryDispatch as { targetHostName?: unknown }).targetHostName as string | undefined)
      : undefined
  const isWorkspace =
    entryMeta.workspace === true ||
    (entryMeta.workspace !== false && linkedRequest?.workspace === true)
  if (isWorkspace) {
    return {
      isWorkspace: true,
      targetHostId: null,
      targetHostFallbackName: '',
      projectPath: null,
      projectName: '',
    }
  }
  const targetHostId =
    entryMeta.targetHostId !== undefined
      ? entryMeta.targetHostId
      : linkedRequest
        ? linkedRequest.targetHostId
        : (primaryDispatch?.targetHostId ?? defaultTarget?.hostId ?? null)
  const targetHostFallbackName =
    entryMeta.targetHostName ?? dispatchHostName ?? linkedRequest?.targetHostName ?? ''
  const rawProjectPath =
    (entryMeta.projectPath && entryMeta.projectPath.trim().length > 0
      ? entryMeta.projectPath
      : undefined) ??
    linkedRequest?.projectPath ??
    primaryDispatch?.projectPath ??
    defaultTarget?.projectPath ??
    null
  const projectName =
    entryMeta.projectName ??
    linkedRequest?.projectName ??
    primaryDispatch?.projectName ??
    (rawProjectPath ? (rawProjectPath.split(/[\\/]/).pop() ?? '') : '')
  return {
    isWorkspace: false,
    targetHostId,
    targetHostFallbackName,
    projectPath: rawProjectPath,
    projectName,
  }
}

export type HandoffEffectiveTone =
  | 'running'
  | 'queued'
  | 'waiting_host'
  | 'needs_you'
  | 'done'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'reassigned'

/** The endings a host reports as `failed` although nothing went wrong in the work. */
export type HandoffEnding = 'expired' | 'cancelled'

export type HandoffTaskGroup = 'you' | 'running' | 'queued' | 'host' | 'done'

export interface HandoffEffectiveState {
  tone: HandoffEffectiveTone
  taskGroup: HandoffTaskGroup
  linkedRequest: BotRequest | undefined
  primaryDispatch: BotHandoffDispatchRef | undefined
  /**
   * Set when a job reported as `failed` expired or was cancelled, also once it was run again or
   * given to another Bot: its report stays in the chat.
   */
  ended?: HandoffEnding
}

const HOST_ENDING_RE = /^(?:Task ".+"|Parent task) (expired|was cancelled)\.$/s

/** Reads the sentence, always English, with which a host closes an expired or cancelled job. */
export function readHostEnding(text: string | null | undefined): HandoffEnding | null {
  const match = HOST_ENDING_RE.exec(text?.trim() ?? '')
  if (!match) return null
  return match[1] === 'expired' ? 'expired' : 'cancelled'
}

function requestUrgency(req: BotRequest): number {
  if (
    isBotRequestAwaitingApproval(req) ||
    req.status === 'waiting_user' ||
    req.status === 'approval_timeout' ||
    (req.status === 'delivered' && botDeliveryOutcome(req.delivery)?.kind === 'choose')
  ) {
    return 7
  }
  if (req.status === 'waiting_host') return 6
  if (req.status === 'queued') return 5
  if (req.status === 'running' || req.status === 'received') return 4
  if (req.status === 'expired') return 3
  if (req.status === 'failed') return 2
  if (req.status === 'delivered') return 1
  return 0
}

function dispatchUrgency(status: BotHandoffDispatchRef['status']): number {
  if (status === 'waiting_user' || status === 'approval_timeout') return 7
  if (status === 'waiting_host') return 6
  if (status === 'queued') return 5
  if (status === 'running' || status === 'received') return 4
  if (status === 'expired') return 3
  if (status === 'failed') return 2
  if (status === 'delivered') return 1
  return 0
}

/**
 * Derives the real user-facing state and Tasks panel group for an outgoing handoff by consulting
 * linked specialist `BotRequest` records (and `entry.dispatches` when live requests are absent).
 * Ensures handed-off jobs surface "Needs you", "Waiting for computer", "Queued", and localized
 * "Expired" and "Cancelled" instead of collapsing into generic "Working" or raw English "Failed".
 */
export function resolveHandoffEffectiveState(params: {
  handoff?: BotHandoffView
  entry?: Pick<BotHandoffEntry, 'status' | 'summary' | 'dispatches'> & {
    handoffId?: string
    reassignedTo?: BotReassignRef
  }
  entrySummary?: string | null
  requestsById: Readonly<Record<string, BotRequest>>
}): HandoffEffectiveState {
  const { handoff, entry, entrySummary, requestsById } = params
  const handoffId = handoff?.id ?? readHandoffId(entry)
  const dispatches = entry?.dispatches ?? []
  const primaryDispatch = dispatches.length
    ? [...dispatches].sort((a, b) => dispatchUrgency(b.status) - dispatchUrgency(a.status))[0]
    : undefined

  // Collect all BotRequests created for this handoff (matching by `source.handoffId` or dispatch IDs).
  const linkedList: BotRequest[] = []
  const seenReqIds = new Set<string>()
  if (handoffId) {
    for (const req of Object.values(requestsById)) {
      if (
        req.source.kind === 'handoff' &&
        req.source.handoffId === handoffId &&
        !req.reassignedTo &&
        !req.supersededBy
      ) {
        linkedList.push(req)
        seenReqIds.add(req.id)
      }
    }
  }
  for (const d of dispatches) {
    if (seenReqIds.has(d.requestId)) continue
    const req = requestsById[d.requestId]
    if (req && !req.reassignedTo && !req.supersededBy) {
      linkedList.push(req)
      seenReqIds.add(req.id)
    }
  }
  const linkedRequest =
    linkedList.length > 0
      ? [...linkedList].sort(
          (a, b) => requestUrgency(b) - requestUrgency(a) || b.updatedAt - a.updatedAt,
        )[0]
      : undefined

  const settledDone = handoff?.status === 'completed' || entry?.status === 'completed'
  const settledFailed = !settledDone && (handoff?.status === 'failed' || entry?.status === 'failed')
  const latestTerminal = [...linkedList]
    .filter((req) => req.status === 'expired' || req.status === 'failed')
    .sort((a, b) => (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt))[0]
  const hostEnding = readHostEnding(entrySummary ?? entry?.summary)
  // The host's sentence counts first, because the user may have run the request again since. The
  // urgency order puts `cancelled` last, so it only tells when no other job failed or expired.
  const lastStatus =
    hostEnding ?? latestTerminal?.status ?? primaryDispatch?.status ?? linkedRequest?.status
  const ended =
    settledFailed && (lastStatus === 'expired' || lastStatus === 'cancelled')
      ? lastStatus
      : undefined

  const reassignedTo = handoff?.reassignedTo ?? readReassignedTo(entry)
  if (reassignedTo) {
    return {
      tone: 'reassigned',
      taskGroup: 'done',
      linkedRequest: ended ? (latestTerminal ?? linkedRequest) : linkedRequest,
      primaryDispatch,
      ended,
    }
  }

  // Settled handoffs take precedence over stale/historical linked requests so a completed
  // multi-dispatch handoff is never overwritten by an earlier `expired` or lagging request.
  // Only a `delivered` request awaiting a delivery choice (`choose`) keeps `needs_you`.
  if (settledDone || settledFailed) {
    const chooseDeliveryReq = linkedList.find(
      (req) => req.status === 'delivered' && botDeliveryOutcome(req.delivery)?.kind === 'choose',
    )
    if (chooseDeliveryReq) {
      return {
        tone: 'needs_you',
        taskGroup: 'you',
        linkedRequest: chooseDeliveryReq,
        primaryDispatch,
        ended,
      }
    }
    if (settledDone) {
      const latestDelivered = [...linkedList]
        .filter((req) => req.status === 'delivered')
        .sort((a, b) => (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt))[0]
      return {
        tone: 'done',
        taskGroup: 'done',
        linkedRequest: latestDelivered ?? linkedRequest,
        primaryDispatch,
      }
    }
    return {
      tone: ended ?? 'failed',
      taskGroup: 'done',
      linkedRequest: latestTerminal ?? linkedRequest,
      primaryDispatch,
      ended,
    }
  }

  if (linkedRequest) {
    const st = linkedRequest.status
    if (
      isBotRequestAwaitingApproval(linkedRequest) ||
      st === 'waiting_user' ||
      st === 'approval_timeout' ||
      (st === 'delivered' && botDeliveryOutcome(linkedRequest.delivery)?.kind === 'choose')
    ) {
      return { tone: 'needs_you', taskGroup: 'you', linkedRequest, primaryDispatch }
    }
    if (st === 'waiting_host') {
      return { tone: 'waiting_host', taskGroup: 'host', linkedRequest, primaryDispatch }
    }
    if (st === 'queued') {
      return { tone: 'queued', taskGroup: 'queued', linkedRequest, primaryDispatch }
    }
    if (st === 'expired') {
      return { tone: 'expired', taskGroup: 'done', linkedRequest, primaryDispatch }
    }
    if (st === 'running' || st === 'received') {
      return { tone: 'running', taskGroup: 'running', linkedRequest, primaryDispatch }
    }
    if (st === 'failed') {
      return {
        tone: hostEnding === 'expired' ? 'expired' : 'failed',
        taskGroup: 'done',
        linkedRequest,
        primaryDispatch,
      }
    }
  } else if (primaryDispatch) {
    const st = primaryDispatch.status
    if (st === 'waiting_user' || st === 'approval_timeout') {
      return { tone: 'needs_you', taskGroup: 'you', linkedRequest, primaryDispatch }
    }
    if (st === 'waiting_host') {
      return { tone: 'waiting_host', taskGroup: 'host', linkedRequest, primaryDispatch }
    }
    if (st === 'queued') {
      return { tone: 'queued', taskGroup: 'queued', linkedRequest, primaryDispatch }
    }
    if (st === 'expired') {
      return { tone: 'expired', taskGroup: 'done', linkedRequest, primaryDispatch }
    }
  }

  return { tone: 'running', taskGroup: 'running', linkedRequest, primaryDispatch }
}

export interface DeliverableArtifactListState {
  list: readonly { id: string }[] | null
  deleted: readonly { id: string }[] | null
  hidden?: ReadonlySet<string>
  hostsRead: readonly string[]
  behind?: ReadonlySet<string | null>
}

/**
 * Determines whether an artifact deliverable row should stay visible.
 *
 * Unlike `artifactStanding` (which assumes `artifactHost(id) === null` means the artifact lives on
 * this computer's local store), this check respects `item.hostId` and `botHomeHostId`:
 * - Explicitly `deleted` or `hidden` artifacts are always hidden.
 * - Absence from `list` only hides the deliverable when we hold the authoritative lists for the
 *   artifact's true owning host (never hiding remote/offline deliverables on web, 2-hop remote
 *   Bots, or unread/offline paired hosts), read since its artifacts last changed: a job hands back
 *   what it has just made.
 */
export function isDeliverableArtifactVisible(
  item: Extract<BotDeliverable, { kind: 'artifact' }>,
  state: DeliverableArtifactListState,
  botHomeHostId: string | null,
): boolean {
  const id = item.artifactId
  if (state.list?.some((a) => a.id === id)) return true
  if (state.deleted?.some((a) => a.id === id)) return false
  if (state.hidden?.has(id)) return false

  if (item.hostId !== null) {
    // 2-hop remote peer behind a remote Bot is never synced into this client's artifact lists.
    if (botHomeHostId !== null) return true
    // On web or when the remote paired host is offline/unread, keep visible so offline hints show.
    if (!state.hostsRead.includes(item.hostId)) return true
  } else if (botHomeHostId !== null && !state.hostsRead.includes(botHomeHostId)) {
    return true
  }
  if (state.behind?.has(item.hostId ?? botHomeHostId)) return true
  return !(state.list && state.deleted)
}

export type HandoffEntryLike = Pick<BotHandoffEntry, 'id' | 'botId' | 'title'> & {
  handoffId?: string
  deliverables?: readonly BotDeliverable[]
}

export interface HandoffLedgerPairing<T extends HandoffEntryLike = HandoffEntryLike> {
  entryToHandoff: Map<string, BotHandoffView>
  handoffToEntry: Map<string, T>
}

/**
 * Pairs thread `bot_handoff` entries (in chronological `state.order`) 1-to-1 with `originBot.handoffs`
 * ledger records for `sessionId`.
 *
 * 1. Entries with an explicit `handoffId` strictly match by ID and never fall through to title matching.
 * 2. Remaining entries and ledger items sharing `(botId, title)` are aligned from the tail (newest
 *    first) so reassign + undo sequences (`entry-1`, `entry-3`) and 7-day ledger truncation never
 *    bind an older superseded entry to a newer handoff.
 */
export function pairHandoffEntriesWithLedger<T extends HandoffEntryLike>(
  entriesInOrder: readonly T[],
  ledger: readonly BotHandoffView[] | undefined,
  sessionId: string,
): HandoffLedgerPairing<T> {
  const entryToHandoff = new Map<string, BotHandoffView>()
  const handoffToEntry = new Map<string, T>()
  const sessionLedger = (ledger ?? []).filter((item) => item.fromSessionId === sessionId)
  if (sessionLedger.length === 0 || entriesInOrder.length === 0) {
    return { entryToHandoff, handoffToEntry }
  }

  const ledgerById = new Map<string, BotHandoffView>()
  for (const item of sessionLedger) ledgerById.set(item.id, item)
  const usedLedgerIds = new Set<string>()
  const unmatchedEntriesByKey = new Map<string, T[]>()

  for (const entry of entriesInOrder) {
    const explicitId = readHandoffId(entry)
    if (explicitId) {
      const matched = ledgerById.get(explicitId)
      if (matched && !usedLedgerIds.has(matched.id)) {
        entryToHandoff.set(entry.id, matched)
        handoffToEntry.set(matched.id, entry)
        usedLedgerIds.add(matched.id)
      }
      continue
    }
    const key = `${entry.botId}\0${entry.title}`
    let bucket = unmatchedEntriesByKey.get(key)
    if (!bucket) {
      bucket = []
      unmatchedEntriesByKey.set(key, bucket)
    }
    bucket.push(entry)
  }

  // Host stores handoffs newest-first; reverse then stable-sort ascending by `createdAt` so the
  // tail aligns newest-to-newest with `entriesInOrder`.
  const chronologicalLedger = [...sessionLedger].reverse().sort((a, b) => a.createdAt - b.createdAt)
  const unmatchedLedgerByKey = new Map<string, BotHandoffView[]>()
  for (const item of chronologicalLedger) {
    if (usedLedgerIds.has(item.id)) continue
    const key = `${item.toBotId}\0${item.title}`
    let bucket = unmatchedLedgerByKey.get(key)
    if (!bucket) {
      bucket = []
      unmatchedLedgerByKey.set(key, bucket)
    }
    bucket.push(item)
  }

  for (const [key, entries] of unmatchedEntriesByKey) {
    const items = unmatchedLedgerByKey.get(key)
    if (!items || items.length === 0) continue
    const count = Math.min(entries.length, items.length)
    for (let offset = 0; offset < count; offset++) {
      const entry = entries[entries.length - 1 - offset]!
      const item = items[items.length - 1 - offset]!
      entryToHandoff.set(entry.id, item)
      handoffToEntry.set(item.id, entry)
    }
  }

  return { entryToHandoff, handoffToEntry }
}

/**
 * Resolves the `bot_handoff` ticket entry corresponding to a `HandoffResultCard` (`FromHandoff`).
 * Prioritizes explicit `handoffId`, then 1-to-1 ledger pairing, and finally scans newest-first
 * strictly before `resultEntryId` so superseded earlier tickets never wipe a newer run's deliverables.
 */
export function matchHandoffResultToEntry<T extends HandoffEntryLike>(params: {
  entries: readonly T[]
  orderIds?: readonly string[]
  resultEntryId?: string
  handoff: Pick<FromHandoff, 'id' | 'botId' | 'title'>
  ledger?: readonly BotHandoffView[]
  sessionId: string
}): T | undefined {
  const { entries, orderIds, resultEntryId, handoff, ledger, sessionId } = params
  if (entries.length === 0) return undefined

  for (const entry of entries) {
    if (readHandoffId(entry) === handoff.id) return entry
  }

  const pairing = pairHandoffEntriesWithLedger(entries, ledger, sessionId)
  const byLedger = pairing.handoffToEntry.get(handoff.id)
  if (byLedger) return byLedger

  const resultPos = resultEntryId && orderIds ? orderIds.indexOf(resultEntryId) : -1
  const entryPos = orderIds ? new Map(orderIds.map((id, idx) => [id, idx])) : null

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (resultPos >= 0 && entryPos) {
      const pos = entryPos.get(entry.id)
      if (pos !== undefined && pos >= resultPos) continue
    }
    const explicitId = readHandoffId(entry)
    if (explicitId && explicitId !== handoff.id) continue
    const pairedHandoff = pairing.entryToHandoff.get(entry.id)
    if (pairedHandoff && pairedHandoff.id !== handoff.id) continue
    if (entry.botId === handoff.botId && entry.title === handoff.title) {
      return entry
    }
  }
  return undefined
}

/**
 * Opens a workspace file deliverable in-place inside `botId`'s right-side column while reading
 * from `ownerBotId`'s workspace, keeping the user inside the Personal Assistant chat across
 * desktop, web, and remote hosts (the separate folder icon handles native Finder reveal).
 */
export function openDeliverableFile(params: {
  botId: string
  ownerBotId: string
  relativePath: string
  openBotSpaceFile: (
    panelBotId: string,
    relativePath: string,
    line?: number | null,
    options?: { ownerBotId?: string },
  ) => void
}): void {
  const { botId, ownerBotId, relativePath, openBotSpaceFile } = params
  openBotSpaceFile(botId, relativePath, null, { ownerBotId })
}

const TABLE_SEPARATOR_RE = /^(?:\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?|\|\s*:?-{3,}:?\s*\|)$/

function hasUnescapedPipe(line: string): boolean {
  let inCode = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      continue
    }
    if (ch === '|' && !inCode) return true
  }
  return false
}

function splitTableRowCells(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inCode = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '\\' && i + 1 < line.length) {
      const next = line[i + 1]!
      if (next === '|' && !inCode) {
        current += '|'
        i++
        continue
      }
      current += ch + next
      i++
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      current += ch
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  const trimmed = line.trim()
  if (trimmed.startsWith('|') && cells.length > 0 && cells[0] === '') cells.shift()
  if (
    trimmed.endsWith('|') &&
    !trimmed.endsWith('\\|') &&
    cells.length > 0 &&
    cells.at(-1) === ''
  ) {
    cells.pop()
  }
  return cells
}

function stripInlineMarkdown(input: string): string {
  let line = input
  // Keep URLs intact (protected from `_` / `*` emphasis rules) using null-byte placeholders.
  const placeholders: string[] = []
  const stash = (text: string): string => {
    const idx = placeholders.push(text) - 1
    return `\u0000${idx}\u0000`
  }

  // Replace images with their alt text first so they are not treated as links.
  line = line.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()]*\))*[^)]*)\)/g, '$1')
  // Preserve link URLs: `[label](url)` -> `label (url)` (avoiding duplication when label === url).
  line = line.replace(
    /\[([^\]]+)\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
    (_, rawLabel: string, angledUrl?: string, bareUrl?: string) => {
      const url = (angledUrl ?? bareUrl ?? '').trim()
      const cleanLabel = stripInlineFormattingOnly(rawLabel).trim()
      if (!url) return cleanLabel
      if (!cleanLabel || cleanLabel === url) return stash(url)
      return stash(`${cleanLabel} (${url})`)
    },
  )
  // Unwrap angle-bracket autolinks (`<https://example.com>` -> `https://example.com`).
  line = line.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url: string) => stash(url))

  line = stripInlineFormattingOnly(line)
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u0000(\d+)\u0000/g, (_, idx: string) => placeholders[Number(idx)] ?? '')
}

function stripInlineFormattingOnly(input: string): string {
  let line = input
  // Strip inline code backticks while keeping code text.
  line = line.replace(/`([^`]+)`/g, '$1')
  // Strip bold, italic, and strikethrough without touching snake_case identifiers (`a_b_c`) or math (`2 * 3`).
  line = line.replace(/\*\*\*([^\s*](?:[^*]*[^\s*])?)\*\*\*/g, '$1')
  line = line.replace(/___([^\s_](?:[^_]*[^\s_])?)___/g, '$1')
  line = line.replace(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g, '$1')
  line = line.replace(/__([^\s_](?:[^_]*[^\s_])?)__/g, '$1')
  line = line.replace(/~~([^\s~](?:[^~]*[^\s~])?)~~/g, '$1')
  line = line.replace(/(^|[^\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?=[^\w*]|$)/g, '$1$2')
  line = line.replace(/(^|[^\w_])_([^\s_](?:[^_]*[^\s_])?)_(?=[^\w_]|$)/g, '$1$2')
  // Unescape Markdown backslash escapes (`\*`, `\_`, `\[`, etc.).
  line = line.replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, '$1')
  return line
}

/**
 * Converts a Markdown reply into clean plain text suitable for pasting into chat apps (WeChat,
 * Slack, email): strips headings, emphasis (`**`, `*`, `__`, `_`, `~~`), inline code backticks,
 * code fences, and table pipes/delimiters while preserving line breaks, bullet/numbered lists,
 * link URLs, and `snake_case`.
 */
export function markdownToPlainText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inFence = false
  let inTable = false

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence
      inTable = false
      continue
    }
    if (inFence) {
      out.push(rawLine)
      continue
    }
    // Strip leading blockquote markers before checking table/rule structure.
    const unquoted = rawLine.replace(/^\s*(?:>\s?)+/, '')
    const unquotedTrimmed = unquoted.trim()
    if (TABLE_SEPARATOR_RE.test(unquotedTrimmed)) {
      inTable = true
      continue
    }
    if (/^[-*_]{3,}$/.test(unquotedTrimmed)) {
      inTable = false
      continue
    }

    const nextUnquoted = lines[i + 1]?.replace(/^\s*(?:>\s?)+/, '').trim() ?? ''
    const startsTable = hasUnescapedPipe(unquoted) && TABLE_SEPARATOR_RE.test(nextUnquoted)
    const isOuterPipedRow = /^\s*\|.*\|\s*$/.test(unquoted) && hasUnescapedPipe(unquoted)
    const isTableRow = startsTable || isOuterPipedRow || (inTable && hasUnescapedPipe(unquoted))

    if (isTableRow) {
      const cells = splitTableRowCells(unquoted).map((cell) => stripInlineMarkdown(cell).trim())
      while (cells.length > 0 && cells.at(-1) === '') cells.pop()
      out.push(cells.join('\t'))
      inTable = true
      continue
    }
    inTable = false

    let line = unquoted
    line = line.replace(/^\s*#{1,6}\s+/, '')
    // Normalize `* ` / `+ ` bullets to `- ` so no raw asterisk stays in pasted lists.
    line = line.replace(/^(\s*)[*+]\s+/, '$1- ')
    line = stripInlineMarkdown(line)

    out.push(line.replace(/[ \t]+$/g, ''))
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
