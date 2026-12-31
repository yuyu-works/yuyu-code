import { bytesToHex } from '@noble/hashes/utils.js'
import { objectKey, type Publication, type State } from '@shared/team-crypto/chain'
import { checkVersion, effective, type Verified } from '@shared/team-crypto/local'
import { decryptObject, verifyObject } from '@shared/team-crypto/object'
import type { Head } from '@shared/team-crypto/suite'
import {
  bytesToUuid,
  fromBase64,
  toBase64,
  uuidToBytes,
  type TeamProjectSummary,
  type TeamRestoredList,
  type TeamRolledBackItem,
  type WithdrawalEntry,
} from '@shared/teams'
import type { LocalTeam } from './manager'
import type { TeamHttpError, WireObjectRecord } from './http'
import type { StoredList, StoredTeamState, StoredWithdrawal } from './storage'
import { resolveStatesForObjectHeader, unwrapObjectDek } from './published-wraps'
import { noteDigests, resourceKey } from './withdrawals'

/** What the records of each type hold, from type 1 on. */
export const RECORD_KINDS = [
  'project-info',
  'repo',
  'resource',
  'activations',
  'withdrawals',
] as const

/** How this computer's notes on versions name a record. */
export const recordName = (projectId: string | null | undefined, type: number, id: string) =>
  `${projectId ?? 'team'}:${type}:${id}`

/** Whether a record that went back pauses its scope. A skill that is only gone does not. */
export const pausesFor = ({ kind, found }: TeamRolledBackItem) => kind !== 'resource' || found > 0

export function resourceRollback(
  items: readonly TeamRolledBackItem[],
  id: string,
  from: string | null,
) {
  return items.find((i) => i.kind === 'resource' && i.id === id && i.projectId === from)
}

/** Notes what the user agreed to go on with, for the checks that follow. */
export function goOnWith(
  items: readonly TeamRolledBackItem[],
  { secrets, localState }: LocalTeam,
): void {
  const accepted = (localState.acceptedVersions ??= {})
  const lists = secrets?.offlineCache
  if (lists) noteDigests(lists, lists)
  for (const item of items) {
    const { kind, id, projectId, known, found } = item
    const name = recordName(projectId, RECORD_KINDS.indexOf(kind) + 1, id)
    if (pausesFor(item)) accepted[name] = { known, found }
    else delete localState.highestVersions[name]
  }
  if (!secrets || !lists) return
  const gone = (secrets.withdrawnContent ??= {})
  for (const [from, list] of Object.entries(lists.withdrawals ?? {})) {
    // A replacement can already have the same number when only the lists went back.
    const olderList = items.some(
      (i) => i.kind === 'withdrawals' && (i.projectId ?? 'team') === from,
    )
    list.entries = list.entries.filter((entry) => {
      const { reason, mode, scope, resourceId } = entry
      const projectId = scope === 'team' ? null : from
      if (!olderList && !resourceRollback(items, resourceId, projectId)) return true
      entry.digestHex ??= null
      if (!entry.digestHex) return true
      const name = `${from}:${entry.digestHex}`
      const target = { scope, resourceId, version: entry.version }
      if (gone[name]?.mode !== 'security-stop') gone[name] = { reason, mode, target }
      else gone[name].target = target
      return false
    })
  }
}

// Offer explicit publication only for lists this computer accepted in a still-visible scope.
export function restoredLists(
  { acceptedVersions }: StoredTeamState,
  teamId: string,
  projects: readonly TeamProjectSummary[],
): TeamRestoredList[] | undefined {
  if (!acceptedVersions) return undefined
  const lists: TeamRestoredList[] = []
  const offer = (projectId: string | null, type: 4 | 5) => {
    const choice = acceptedVersions[recordName(projectId, type, projectId ?? teamId)]
    if (!choice) return
    lists.push({
      projectId,
      kind: type === 4 ? 'activations' : 'withdrawals',
      publishedVersion: choice.known,
    })
  }
  offer(null, 5)
  for (const { projectId } of projects) {
    offer(projectId, 4)
    offer(projectId, 5)
  }
  return lists.length ? lists : undefined
}

export interface VersionPoint {
  version: number
  team: Head
  project?: Head
}

/**
 * Compares a record with the newest version of it seen here, and notes it as that. Returns the
 * version seen when this one does not follow it, unless the user agreed to go on with it.
 */
export function checkSeen(
  localState: StoredTeamState,
  name: string,
  point: VersionPoint,
): number | null {
  const { highestVersions, acceptedVersions } = localState
  const seen = highestVersions[name]
  const agreed = acceptedVersions?.[name]
  if (seen && agreed && seen.version <= agreed.known && agreed.found === point.version) {
    // From here on the older one is the newest seen. A resource has no other use for the note.
    if (name.split(':')[1] === '3') delete acceptedVersions![name]
  } else if (seen) {
    const { version, teamSeq, teamHashB64, projectSeq, projectHashB64 } = seen
    const project: Head | undefined =
      projectSeq !== undefined && projectHashB64
        ? [projectSeq, fromBase64(projectHashB64)]
        : undefined
    try {
      checkVersion(
        { version, team: [teamSeq, fromBase64(teamHashB64)], ...(project ? { project } : {}) },
        point,
      )
    } catch {
      return version
    }
  }
  if (agreed && point.version >= agreed.known && name.split(':')[1] === '3') {
    delete acceptedVersions![name]
  }
  const { version, team, project } = point
  highestVersions[name] = {
    version,
    teamSeq: team[0],
    teamHashB64: toBase64(team[1]),
    ...(project ? { projectSeq: project[0], projectHashB64: toBase64(project[1]) } : {}),
  }
  return null
}

export function verifyAndDecryptObject(
  teamStatesBySeq: Map<number, State>,
  projStatesBySeq: Map<number, State> | undefined,
  record: WireObjectRecord,
  keysByEpoch: Record<string, string>,
  localState: StoredTeamState,
  projectId: string | undefined,
  pub: Publication,
  enforceWatermark = true,
):
  | {
      ok: true
      plain: Uint8Array
      versionPoint: VersionPoint
      verified: ReturnType<typeof verifyObject>
    }
  | { ok: false; reason: 'invalid' | 'no_key'; versionPoint?: VersionPoint } {
  try {
    const header = fromBase64(record.header)
    const ciphertext = fromBase64(record.ciphertext)
    const signature = fromBase64(record.signature)
    const resolved = resolveStatesForObjectHeader(header, teamStatesBySeq, projStatesBySeq)
    if (!resolved) return { ok: false, reason: 'invalid' }
    const verified = verifyObject(
      resolved.scopeState,
      resolved.teamState,
      { body: header, signature },
      ciphertext,
      pub,
    )
    const versionPoint: VersionPoint = {
      version: verified.ctx.version,
      team: resolved.teamHead,
      ...(resolved.projectHead ? { project: resolved.projectHead } : {}),
    }
    if (enforceWatermark) {
      const name = recordName(projectId, verified.ctx.type, bytesToUuid(verified.ctx.id))
      if (checkSeen(localState, name, versionPoint) !== null) {
        return { ok: false, reason: 'invalid' }
      }
    }
    const dek = unwrapObjectDek(teamStatesBySeq, projStatesBySeq, verified, record, keysByEpoch)
    if (!dek) return { ok: false, reason: 'no_key', versionPoint }
    try {
      const plain = decryptObject(dek, verified.nonce, header, ciphertext, verified.ctx.type)
      return { ok: true, plain, versionPoint, verified }
    } finally {
      dek.fill(0)
    }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}

/** A published record, checked against the chain that names it. */
export interface Published<T> {
  original?: WireObjectRecord
  /** Names the publication and its versions in force, to tell a saved copy of them from others. */
  source: string
  latest: number
  /** Absent when it could not be read just now. */
  value?: T
}

/** What a team or project has published, as it counts on this computer. */
export interface PublishedRecords {
  state: State
  /** Versions in force by record, for a project whose chain may leave some out. */
  versions?: Map<string, number[]>
  /** By record, the older version that the user agreed to go on with after a restore. */
  accepted: Map<string, number>
}

/**
 * What a team or project has published. Where the user agreed to go on with an older version, the
 * newer ones count as never published until another one follows them.
 */
export function recordsOf(
  { state, verified }: { state: State; verified: Verified[] },
  { acceptedVersions }: StoredTeamState,
  project?: { team: { verified: Verified[] }; effective: ReturnType<typeof effective> | null },
): PublishedRecords {
  const accepted = new Map<string, number>()
  const projectId = state.project && bytesToUuid(state.project)
  for (const [key, { type, id, version }] of state.publications) {
    const agreed = acceptedVersions?.[recordName(projectId, type, bytesToUuid(id))]
    if (agreed?.known === version) accepted.set(key, agreed.found)
  }
  if (!project) return { state, accepted }
  if (accepted.size === 0) return { state, accepted, versions: project.effective?.versions }
  const rows = verified.map((row) => {
    const ops = row.commit.ops.filter(
      (op) =>
        op.code !== 28 || op.version <= (accepted.get(objectKey(op.type, op.target)) ?? op.version),
    )
    return { ...row, commit: { ...row.commit, ops } }
  })
  return { state, accepted, versions: effective(rows, project.team.verified).versions }
}

/** A published record and its versions in force, with a name for exactly these. */
export function publishedAt(scope: PublishedRecords, type: 1 | 2 | 4 | 5, objectId: string) {
  const key = objectKey(type, uuidToBytes(objectId))
  const newest = scope.state.publications.get(key)
  if (!newest) return null
  const latest = scope.accepted.get(key) ?? newest.version
  const inForce = scope.versions ? (scope.versions.get(key) ?? []) : latest ? [latest] : []
  const source = [latest, bytesToHex(newest.digest), ...inForce].join(':')
  return { key, newest, latest, inForce, source }
}

/** A scope's list as saved: empty when it never published one, null when a newer one is out. */
export function entriesInForce<T>(
  saved: StoredList<T> | undefined,
  scope: PublishedRecords,
  type: 4 | 5,
  objectId: string,
): T[] | null {
  const published = publishedAt(scope, type, objectId)
  if (!published) return []
  return saved?.source === published.source ? saved.entries : null
}

/** An accepted older list cannot undo withdrawals already known to this computer. */
export function withKnown(
  read: Published<WithdrawalEntry[]> | null,
  scope: PublishedRecords,
  saved: StoredList<StoredWithdrawal> | undefined,
  objectId: string,
): Published<WithdrawalEntry[]> | null {
  const accepted = scope.accepted.has(objectKey(5, uuidToBytes(objectId)))
  // Older clients kept number-only withdrawals without marking them after confirmation.
  // Keep them even when a different computer manages to republish first.
  const carried = saved?.entries.filter((e) => accepted || e.digestHex === null) ?? []
  if (!carried.length) return read
  for (const entry of carried) entry.digestHex ??= null
  if (!read?.value) return read
  const known = new Map<string, WithdrawalEntry>()
  for (const entry of [...carried, ...read.value]) {
    const key = resourceKey(entry)
    if (!known.has(key) || entry.mode === 'security-stop') known.set(key, entry)
  }
  return { ...read, value: [...known.values()] }
}

/** Files a list just read. False when one is out that this computer has not read. */
export function keepList<T>(
  store: Record<string, StoredList<T>>,
  key: string,
  read: Published<T[]> | null,
): boolean {
  if (!read) delete store[key]
  else if (read.value) {
    const original = read.original ?? store[key]?.original
    store[key] = { source: read.source, entries: read.value, ...(original && { original }) }
  }
  return !read || store[key]?.source === read.source
}

/** Both fields are needed. A legacy version conflict grants no permission to fill a gap. */
export function listGap(error: TeamHttpError) {
  if (!error.fromServer || error.status !== 409 || error.errorCode !== 'version_conflict')
    return null
  const { publishedVersion, storedVersion } = error.body ?? {}
  if (
    typeof publishedVersion !== 'number' ||
    typeof storedVersion !== 'number' ||
    !Number.isSafeInteger(publishedVersion) ||
    !Number.isSafeInteger(storedVersion) ||
    storedVersion < 0 ||
    publishedVersion <= storedVersion
  )
    return null
  return { publishedVersion, storedVersion }
}
