// Helpers for reading Personal Agent deliverables and optional routing metadata on top of
// the shared `BotDeliverable` contract from `@shared/bots`.

import {
  normalizeBotDeliverables,
  type BotDeliverable,
  type BotDeliverableArtifactType,
} from '@shared/bots'
import type { FromHandoffFile } from '@shared/thread'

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
