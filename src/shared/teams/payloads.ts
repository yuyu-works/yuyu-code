// Deterministic CBOR payload codecs for team encrypted objects (types 1-5), plain-text
// resource validation, and line diffing for resource previews.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { bytes, check, encode, fields, list, map, uint } from '../team-crypto/cbor'
import { pad7816, payload } from '../team-crypto/object'
import type {
  GitHostType,
  PlainTextDiffLine,
  TeamResourceKind,
  TeamResourceScope,
  TeamResourceWithdrawalMode,
  TeamResourceWithdrawalReason,
} from './types'
import { bytesToUuid, uuidToBytes } from './commits'

const textEncoder = new TextEncoder()

export interface ProjectMetadataPayload {
  name: string
  description?: string
}

export interface RepoLocatorPayload {
  hostType: GitHostType
  canonicalUrl: string
  immutableRepoId?: string
  defaultBranch?: string
  displayName?: string
}

export interface ResourceVersionPayload {
  kind: TeamResourceKind
  name: string
  body: string
  summary?: string
}

export interface ActivationTableEntry {
  resourceId: string
  scope: TeamResourceScope
  version: number
  digestHex: string
}

export interface ActivationTablePayload {
  entries: ActivationTableEntry[]
}

export interface WithdrawalEntry {
  resourceId: string
  scope: TeamResourceScope
  version: number
  reason: TeamResourceWithdrawalReason
  mode: TeamResourceWithdrawalMode
}

export interface WithdrawalListPayload {
  entries: WithdrawalEntry[]
}

const HOST_TO_CODE: Record<GitHostType, number> = {
  github: 1,
  gitlab: 2,
  gitea: 3,
  custom: 4,
}
const CODE_TO_HOST: Record<number, GitHostType> = {
  1: 'github',
  2: 'gitlab',
  3: 'gitea',
  4: 'custom',
}

const REASON_TO_CODE: Record<TeamResourceWithdrawalReason, number> = {
  superseded: 1,
  security: 2,
  policy: 3,
  other: 4,
}
const CODE_TO_REASON: Record<number, TeamResourceWithdrawalReason> = {
  1: 'superseded',
  2: 'security',
  3: 'policy',
  4: 'other',
}

export function encodeProjectMetadata(input: ProjectMetadataPayload): Uint8Array {
  const raw = encode(
    fields(input.name.trim(), input.description?.trim() ? input.description.trim() : undefined),
    true,
  )
  payload(1, raw)
  return raw
}

export function decodeProjectMetadata(raw: Uint8Array): ProjectMetadataPayload {
  const m = map(payload(1, raw), [0], [1])
  return {
    name: m.get(0) as string,
    ...(m.has(1) ? { description: m.get(1) as string } : {}),
  }
}

export function encodeRepoLocator(input: RepoLocatorPayload): Uint8Array {
  const raw = encode(
    fields(
      HOST_TO_CODE[input.hostType],
      input.canonicalUrl.trim(),
      input.immutableRepoId?.trim() || undefined,
      input.defaultBranch?.trim() || undefined,
      input.displayName?.trim() || undefined,
    ),
    true,
  )
  payload(2, raw)
  return raw
}

export function decodeRepoLocator(raw: Uint8Array): RepoLocatorPayload {
  const m = map(payload(2, raw), [0, 1], [2, 3, 4])
  return {
    hostType: CODE_TO_HOST[uint(m.get(0), 1, 4)]!,
    canonicalUrl: m.get(1) as string,
    ...(m.has(2) ? { immutableRepoId: m.get(2) as string } : {}),
    ...(m.has(3) ? { defaultBranch: m.get(3) as string } : {}),
    ...(m.has(4) ? { displayName: m.get(4) as string } : {}),
  }
}

export const MAX_RESOURCE_PADDED_BYTES = 256 * 1024

/** Validates a Phase-1 plain-text skill or prompt version before encrypting. */
export function validatePlainTextResource(input: ResourceVersionPayload):
  | { ok: true; encodedBytes: number; paddedBytes: number }
  | {
      ok: false
      reason: 'empty-name' | 'name-too-long' | 'summary-too-long' | 'binary-content' | 'too-large'
    } {
  const name = input.name.trim()
  if (!name) return { ok: false, reason: 'empty-name' }
  if (textEncoder.encode(name).length > 128) return { ok: false, reason: 'name-too-long' }
  if (input.summary && textEncoder.encode(input.summary.trim()).length > 512) {
    return { ok: false, reason: 'summary-too-long' }
  }
  // Reject NUL bytes and disallowed C0 control bytes (keep \t, \n, \r) to enforce plain text.
  for (let i = 0; i < input.body.length; i++) {
    const code = input.body.charCodeAt(i)
    if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      return { ok: false, reason: 'binary-content' }
    }
  }
  try {
    const raw = encodeResourceVersion(input)
    const padded = pad7816(raw, 3)
    return { ok: true, encodedBytes: raw.length, paddedBytes: padded.length }
  } catch {
    return { ok: false, reason: 'too-large' }
  }
}

export function encodeResourceVersion(input: ResourceVersionPayload): Uint8Array {
  const raw = encode(
    fields(
      input.kind === 'skill' ? 1 : 2,
      input.name.trim(),
      input.body,
      input.summary?.trim() ? input.summary.trim() : undefined,
    ),
    true,
  )
  payload(3, raw)
  pad7816(raw, 3)
  return raw
}

export function decodeResourceVersion(raw: Uint8Array): ResourceVersionPayload {
  const m = map(payload(3, raw), [0, 1, 2], [3])
  return {
    kind: uint(m.get(0), 1, 2) === 1 ? 'skill' : 'prompt',
    name: m.get(1) as string,
    body: m.get(2) as string,
    ...(m.has(3) ? { summary: m.get(3) as string } : {}),
  }
}

export function encodeActivationTable(input: ActivationTablePayload): Uint8Array {
  const rows = input.entries.map((entry) => {
    check(/^[0-9a-f]{64}$/i.test(entry.digestHex))
    return [
      uuidToBytes(entry.resourceId),
      entry.scope === 'team' ? 1 : 2,
      uint(entry.version, 1),
      hexToBytes(entry.digestHex.toLowerCase()),
    ]
  })
  const raw = encode(fields(rows), true)
  payload(4, raw)
  return raw
}

export function decodeActivationTable(raw: Uint8Array): ActivationTablePayload {
  const m = map(payload(4, raw), [0])
  const entries: ActivationTableEntry[] = list(m.get(0)).map((item) => {
    const row = list(item, 4, 4)
    return {
      resourceId: bytesToUuid(bytes(row[0], 16)),
      scope: uint(row[1], 1, 2) === 1 ? 'team' : 'project',
      version: uint(row[2], 1),
      digestHex: bytesToHex(bytes(row[3], 32)),
    }
  })
  return { entries }
}

export function encodeWithdrawalList(input: WithdrawalListPayload): Uint8Array {
  const rows = input.entries.map((entry) => [
    uuidToBytes(entry.resourceId),
    entry.scope === 'team' ? 1 : 2,
    uint(entry.version, 1),
    REASON_TO_CODE[entry.reason],
    entry.mode === 'security-stop' ? 2 : 1,
  ])
  const raw = encode(fields(rows), true)
  payload(5, raw)
  return raw
}

export function decodeWithdrawalList(raw: Uint8Array): WithdrawalListPayload {
  const m = map(payload(5, raw), [0])
  const entries: WithdrawalEntry[] = list(m.get(0)).map((item) => {
    const row = list(item, 5, 5)
    return {
      resourceId: bytesToUuid(bytes(row[0], 16)),
      scope: uint(row[1], 1, 2) === 1 ? 'team' : 'project',
      version: uint(row[2], 1),
      reason: CODE_TO_REASON[uint(row[3], 1, 4)]!,
      mode: uint(row[4], 1, 2) === 2 ? 'security-stop' : 'block-new',
    }
  })
  return { entries }
}

/**
 * Computes a deterministic line-level diff between two plain-text resource versions using LCS,
 * capping memory for large documents by falling back to prefix/suffix diff when needed.
 */
export function diffPlainTextLines(before: string, after: string): PlainTextDiffLine[] {
  const a = before ? before.split('\n') : []
  const b = after ? after.split('\n') : []
  if (a.length * b.length > 250_000) {
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) start++
    let endA = a.length - 1
    let endB = b.length - 1
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
      endA--
      endB--
    }
    const out: PlainTextDiffLine[] = []
    for (let i = 0; i < start; i++) out.push({ kind: 'same', text: a[i]! })
    for (let i = start; i <= endA; i++) out.push({ kind: 'removed', text: a[i]! })
    for (let i = start; i <= endB; i++) out.push({ kind: 'added', text: b[i]! })
    for (let i = endA + 1; i < a.length; i++) out.push({ kind: 'same', text: a[i]! })
    return out
  }

  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const out: PlainTextDiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'removed', text: a[i]! })
      i++
    } else {
      out.push({ kind: 'added', text: b[j]! })
      j++
    }
  }
  while (i < m) out.push({ kind: 'removed', text: a[i++]! })
  while (j < n) out.push({ kind: 'added', text: b[j++]! })
  return out
}
