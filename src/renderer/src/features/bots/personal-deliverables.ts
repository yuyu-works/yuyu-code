// Helpers for reading Personal Agent deliverables and optional routing metadata on top of
// the shared `BotDeliverable` contract from `@shared/bots`.

import {
  normalizeBotDeliverables,
  type BotDeliverable,
  type BotDeliverableArtifactType,
  type BotHandoffView,
  type BotReassignRef,
} from '@shared/bots'
import type { BotHandoffEntry, FromHandoff, FromHandoffFile } from '@shared/thread'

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
    ...(typeof o.projectPath === 'string' && o.projectPath.trim()
      ? { projectPath: o.projectPath }
      : {}),
    ...(typeof o.projectName === 'string' && o.projectName.trim()
      ? { projectName: o.projectName.trim() }
      : {}),
    ...(o.workspace === true ? { workspace: true } : {}),
  }
}

export interface DeliverableArtifactListState {
  list: readonly { id: string }[] | null
  deleted: readonly { id: string }[] | null
  hidden?: ReadonlySet<string>
  hostsRead: readonly string[]
}

/**
 * Determines whether an artifact deliverable row should stay visible.
 *
 * Unlike `artifactStanding` (which assumes `artifactHost(id) === null` means the artifact lives on
 * this computer's local store), this check respects `item.hostId` and `botHomeHostId`:
 * - Explicitly `deleted` or `hidden` artifacts are always hidden.
 * - Absence from `list` only hides the deliverable when we hold the authoritative lists for the
 *   artifact's true owning host (never hiding remote/offline deliverables on web, 2-hop remote
 *   Bots, or unread/offline paired hosts).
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
    return !(state.list && state.deleted)
  }

  if (botHomeHostId !== null) {
    if (!state.hostsRead.includes(botHomeHostId)) return true
    return !(state.list && state.deleted)
  }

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
 * Opens a workspace file deliverable. When the file lives in a specialist Bot's workspace
 * (`ownerBotId !== botId`) and cannot be revealed natively, switches to `ownerBotId` before
 * focusing its Files column so the preview opens visibly on web and remote hosts.
 */
export async function openDeliverableFile(params: {
  botId: string
  ownerBotId: string
  relativePath: string
  canReveal: boolean
  revealWorkspace: (botId: string, relativePath: string) => Promise<{ ok: boolean }>
  openBot: (botId: string) => void
  openBotSpaceFile: (botId: string, relativePath: string) => void
}): Promise<void> {
  const { botId, ownerBotId, relativePath, canReveal, revealWorkspace, openBot, openBotSpaceFile } =
    params
  if (ownerBotId === botId) {
    openBotSpaceFile(botId, relativePath)
    return
  }
  const openInOwnerBot = () => {
    openBot(ownerBotId)
    openBotSpaceFile(ownerBotId, relativePath)
  }
  if (canReveal) {
    try {
      const res = await revealWorkspace(ownerBotId, relativePath)
      if (!res.ok) openInOwnerBot()
    } catch {
      openInOwnerBot()
    }
    return
  }
  openInOwnerBot()
}
