// Defensive runtime decoders for Personal Agent deliverables and routing metadata per Section 4.5
// of the #408 contract. Kept local to the renderer so PR 1B never duplicates PR 1A's shared types.

import type { FromHandoffFile } from '@shared/thread'

export type DeliverableArtifactType = 'page' | 'document' | 'sheet' | 'slides' | 'canvas'

export type DeliverableItem =
  | {
      kind: 'artifact'
      artifactId: string
      version: number
      title: string
      artifactType: DeliverableArtifactType
      hostId: string | null
      projectPath: string
    }
  | {
      kind: 'file'
      name: string
      relativePath: string
      bytes: number
      mimeType: string | null
      hostId: string | null
    }
  | {
      kind: 'code_change'
      requestId: string
    }

const ARTIFACT_TYPES = new Set<string>(['page', 'document', 'sheet', 'slides', 'canvas'])

function isArtifactType(value: unknown): value is DeliverableArtifactType {
  return typeof value === 'string' && ARTIFACT_TYPES.has(value)
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function parseDeliverable(raw: unknown): DeliverableItem | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.kind === 'artifact') {
    if (typeof o.artifactId !== 'string' || o.artifactId.trim().length === 0) return null
    if (typeof o.title !== 'string' || o.title.trim().length === 0) return null
    const version =
      typeof o.version === 'number' && Number.isFinite(o.version) && o.version >= 1
        ? Math.floor(o.version)
        : 1
    const hostId =
      typeof o.hostId === 'string' && o.hostId.trim().length > 0 ? o.hostId.trim() : null
    const projectPath = typeof o.projectPath === 'string' ? o.projectPath : ''
    return {
      kind: 'artifact',
      artifactId: o.artifactId.trim(),
      version,
      title: o.title.trim(),
      artifactType: isArtifactType(o.artifactType) ? o.artifactType : 'document',
      hostId,
      projectPath,
    }
  }
  if (o.kind === 'file') {
    if (typeof o.name !== 'string' || o.name.trim().length === 0) return null
    const rel = o.relativePath ?? o.path
    if (!isSafeRelativePath(rel)) return null
    const bytes =
      typeof o.bytes === 'number' && Number.isFinite(o.bytes) && o.bytes >= 0 ? o.bytes : 0
    const mimeType =
      typeof o.mimeType === 'string' && o.mimeType.trim().length > 0 ? o.mimeType.trim() : null
    const hostId =
      typeof o.hostId === 'string' && o.hostId.trim().length > 0 ? o.hostId.trim() : null
    return {
      kind: 'file',
      name: o.name.trim(),
      relativePath: rel,
      bytes,
      mimeType,
      hostId,
    }
  }
  if (o.kind === 'code_change') {
    if (typeof o.requestId !== 'string' || o.requestId.trim().length === 0) return null
    return { kind: 'code_change', requestId: o.requestId.trim() }
  }
  return null
}

/**
 * Extracts normalized deliverables from an arbitrary host payload (such as `BotRequest`,
 * `FromHandoff`, or `BotHandoffView`) and merges optional legacy `FromHandoffFile[]` entries
 * without duplicating files already listed in `deliverables`.
 */
export function readDeliverables(
  source: unknown,
  legacyFiles?: readonly FromHandoffFile[],
): DeliverableItem[] {
  const byKey = new Map<string, DeliverableItem>()

  const rawList =
    typeof source === 'object' && source !== null && 'deliverables' in source
      ? (source as { deliverables?: unknown }).deliverables
      : Array.isArray(source)
        ? source
        : undefined

  if (Array.isArray(rawList)) {
    for (const raw of rawList) {
      const parsed = parseDeliverable(raw)
      if (!parsed) continue
      if (parsed.kind === 'artifact') {
        const key = `artifact:${parsed.hostId ?? ''}:${parsed.artifactId}`
        const prev = byKey.get(key)
        if (!prev || prev.kind !== 'artifact' || parsed.version >= prev.version) {
          byKey.delete(key)
          byKey.set(key, parsed)
        }
      } else if (parsed.kind === 'file') {
        const key = `file:${parsed.hostId ?? ''}:${parsed.relativePath}`
        byKey.delete(key)
        byKey.set(key, parsed)
      } else {
        const key = `code_change:${parsed.requestId}`
        byKey.delete(key)
        byKey.set(key, parsed)
      }
    }
  }

  if (Array.isArray(legacyFiles)) {
    for (const file of legacyFiles) {
      if (!isSafeRelativePath(file.path)) continue
      const exists = [...byKey.values()].some(
        (item) => item.kind === 'file' && item.relativePath === file.path,
      )
      if (exists) continue
      byKey.set(`file::${file.path}`, {
        kind: 'file',
        name: file.name,
        relativePath: file.path,
        bytes: file.bytes,
        mimeType: null,
        hostId: null,
      })
    }
  }

  return [...byKey.values()]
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
