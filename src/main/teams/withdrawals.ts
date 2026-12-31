import { bytesToHex } from '@noble/hashes/utils.js'
import { decode, encode, fields, list as cborList, map as cborMap } from '@shared/team-crypto/cbor'
import { mergeWithdrawals } from '@shared/team-crypto/local'
import type { State } from '@shared/team-crypto/chain'
import { objectDigest, verifyObject } from '@shared/team-crypto/object'
import {
  bytesToUuid,
  decodeWithdrawalList,
  fromBase64,
  type TeamActionResult,
  type ActivationTableEntry,
  type TeamResourceScope,
  type WithdrawalEntry,
  type WithdrawResourceInput,
} from '@shared/teams'
import { mapHttpError, type TeamFailure } from './failures'
import type { TeamHttpClient, WireObjectRecord } from './http'
import { resolveStatesForObjectHeader } from './published-wraps'
import type { StoredOfflineTeamCache, StoredTeamSecrets, StoredTeamState } from './storage'
import { currentSync } from './sync-scope'

export const resourceKey = (r: { scope: TeamResourceScope; resourceId: string; version: number }) =>
  `${r.scope}:${r.resourceId}:${r.version}`

/** What the versions in force withdraw together. */
export function withdrawalsIn(
  contents: Array<{ version: number; plain: Uint8Array }>,
): WithdrawalEntry[] {
  const rows = new Map(
    contents.map((c) => [c.version, cborList(cborMap(decode(c.plain, true), [0]).get(0))]),
  )
  const merged = mergeWithdrawals([...rows.keys()], rows)
  return decodeWithdrawalList(encode(fields(merged), true)).entries
}

export function withdrawalTarget(input: WithdrawResourceInput): WithdrawalEntry {
  const { resourceId, resourceScope, version, reason, mode } = input
  return { resourceId, scope: resourceScope, version, reason, mode }
}

function index<T extends Parameters<typeof resourceKey>[0]>(items: readonly T[]) {
  const result = new Map<string, T>()
  for (const item of items) {
    const key = resourceKey(item)
    if (!result.has(key)) result.set(key, item)
  }
  return result
}

/** Rebuild a complete list, including stops kept separately when a restore was confirmed. */
export function withdrawalsForPublication(
  from: string,
  entries: readonly WithdrawalEntry[],
  next: WithdrawalEntry | null,
  moved: StoredTeamSecrets['withdrawnContent'],
  versions: readonly ActivationTableEntry[],
  tables: StoredOfflineTeamCache['activations'] = {},
): WithdrawalEntry[] | null {
  const result = new Map<string, WithdrawalEntry>()
  const add = (entry: WithdrawalEntry) => {
    const key = resourceKey(entry)
    // A later block on new use must never relax an existing stop.
    if (result.get(key)?.mode !== 'security-stop') result.set(key, entry)
  }
  entries.forEach(add)
  if (next) add(next)
  if (moved) {
    const byNumber = index(versions)
    const byDigest = new Map(versions.map((v) => [v.digestHex, v]))
    // A verified table identifies a digest even when the body is no longer available here.
    for (const [projectId, table] of Object.entries(tables)) {
      if (from !== 'team' && from !== projectId) continue
      for (const entry of table.entries) {
        if (from !== 'team' || entry.scope === 'team') byDigest.set(entry.digestHex, entry)
      }
    }
    for (const [name, { target, mode, reason }] of Object.entries(moved)) {
      if (!name.startsWith(from + ':')) continue
      const digest = name.slice(from.length + 1)
      const versioned = target ?? byDigest.get(digest)
      if (!versioned) return null
      // An inactive version may have left the snapshot. Only a verified replacement with
      // the same number rules out publishing the old stop for that number.
      const current = byNumber.get(resourceKey(versioned))
      if (current && current.digestHex !== digest) continue
      const { scope, resourceId, version } = versioned
      add({ scope, resourceId, version, mode, reason })
    }
  }
  return [...result.values()]
}

// A digest covers the signed scope, resource id and version. A server-supplied number
// alone cannot tell us which content an older installation stopped.
function historicalDigest(
  record: WireObjectRecord,
  resourceId: string,
  version: number,
  team: Map<number, State>,
  project?: Map<number, State>,
): string | null {
  try {
    const body = fromBase64(record.header)
    const states = resolveStatesForObjectHeader(body, team, project)
    if (!states || record.version !== version) return null
    const ciphertext = fromBase64(record.ciphertext)
    const { ctx } = verifyObject(
      states.scopeState,
      states.teamState,
      { body, signature: fromBase64(record.signature) },
      ciphertext,
    )
    if (ctx.type !== 3 || ctx.version !== version || bytesToUuid(ctx.id) !== resourceId) return null
    return bytesToHex(objectDigest(body, ciphertext))
  } catch {
    return null
  }
}

/** Resolve legacy stops only for the list being written. Missing history stays pending. */
async function recoverWithdrawalTargets(
  from: string,
  teamId: string,
  http: TeamHttpClient,
  moved: NonNullable<StoredTeamSecrets['withdrawnContent']>,
  highest: StoredTeamState['highestVersions'],
  team: Map<number, State>,
  project: Map<number, State> | undefined,
  save: () => Promise<void>,
): Promise<TeamFailure | null> {
  const missing = new Set(
    Object.keys(moved).filter((key) => key.startsWith(from + ':') && !moved[key]?.target),
  )
  // Bound the search by resource versions this account has already verified.
  for (const [key, head] of Object.entries(highest)) {
    const [id, type, resourceId] = key.split(':')
    if (type !== '3' || !resourceId || (id !== 'team' && (id !== from || !project))) continue
    for (let version = head.version; version > 0 && missing.size; version--) {
      if (!currentSync()) return { ok: false, code: 'unauthorized' }
      const res =
        id === 'team'
          ? await http.getTeamResourceVersion(teamId, resourceId, version)
          : await http.getProjectResourceVersion(teamId, from, resourceId, version)
      if (!res.ok) {
        if (res.fromServer && res.status === 404) continue
        return mapHttpError(res)
      }
      const digest = historicalDigest(
        res.data,
        resourceId,
        version,
        team,
        id === 'team' ? undefined : project,
      )
      if (!digest || !missing.delete(from + ':' + digest)) continue
      moved[from + ':' + digest]!.target = {
        resourceId,
        version,
        scope: id === 'team' ? 'team' : 'project',
      }
      await save()
    }
  }
  return null
}

/** The server replaces the entire list. Never let a partial local lookup shorten it. */
export async function completeWithdrawals(input: {
  from: string
  entries: WithdrawalEntry[]
  target: WithdrawalEntry | null
  teamId: string
  http: TeamHttpClient
  secrets: StoredTeamSecrets
  localState: StoredTeamState
  team: Map<number, State>
  project?: Map<number, State>
  save: () => Promise<void>
}): Promise<TeamActionResult<WithdrawalEntry[]>> {
  const { from, entries, target, teamId, http, secrets, localState, team, project, save } = input
  const { offlineCache: cache, withdrawnContent: moved } = secrets
  const resources = (cache?.detail?.resources ?? []).filter(
    (r) => r.scope === 'team' || r.projectId === from,
  )
  const build = () =>
    withdrawalsForPublication(from, entries, target, moved, resources, cache?.activations)
  let list = build()
  if (!list && moved) {
    const failure = await recoverWithdrawalTargets(
      from,
      teamId,
      http,
      moved,
      localState.highestVersions,
      team,
      project,
      save,
    )
    if (failure) return failure
    list = build()
  }
  return list ? { ok: true, data: list } : { ok: false, code: 'list_withdrawals_incomplete' }
}

/** Pair cached stops with their own tables. A missing or older table can hide a reused number. */
export function noteDigests(
  next: Omit<StoredOfflineTeamCache, 'detail'> & {
    detail: Pick<StoredOfflineTeamCache['detail'], 'resources'>
  },
  prev?: StoredOfflineTeamCache,
  complete = true,
  withdrawalHeads?: ReadonlyMap<string, number>,
) {
  // Keep the verified head with a cached body when a reread fails.
  if (next.resourceHeads && prev?.resourceHeads) {
    for (const { digestHex } of next.detail?.resources ?? []) {
      const head = prev.resourceHeads[digestHex]
      if (head !== undefined) next.resourceHeads[digestHex] ??= head
    }
  }
  const prior = index(prev?.detail?.resources ?? [])
  const current = index(next.detail?.resources ?? [])
  for (const [from, list] of Object.entries(next.withdrawals ?? {})) {
    const saved = prev?.withdrawals?.[from]
    const cached = list === saved
    const previousEntries = index(saved?.entries ?? [])
    const tables = (cached && prev ? prev.activations : next.activations) ?? {}
    const ids = from === 'team' ? Object.keys(tables) : [from]
    const active = ids.flatMap((id) =>
      cached || tables[id] !== prev?.activations?.[id] ? (tables[id]?.entries ?? []) : [],
    )
    const digests = new Map<string, string | null>()
    for (const entry of active) {
      const key = resourceKey(entry)
      const digest = entry.digestHex
      digests.set(key, !digests.has(key) || digests.get(key) === digest ? digest : null)
    }
    list.entries = list.entries.map((entry) => {
      const key = resourceKey(entry)
      const previous = previousEntries.get(key)
      const known = previous?.digestHex
      if (known !== undefined) return { ...entry, digestHex: known }
      const copy = prior.get(key) ?? (cached ? undefined : current.get(key))
      if (!copy) return cached && next !== prev ? { ...entry, digestHex: null } : entry
      if (from === 'team' && !complete) return { ...entry, digestHex: null }
      // An inactive version has no table entry. Its signed head can still place it before
      // a new stop in its own scope. A replacement signed after the stop cannot qualify.
      const head = prev?.resourceHeads?.[copy.digestHex] ?? next.resourceHeads?.[copy.digestHex]
      const beforeStop = withdrawalHeads?.get(from)
      const confirmed = digests.has(key)
        ? digests.get(key) === copy.digestHex
        : complete &&
          !previous &&
          !cached &&
          (copy.projectId ?? 'team') === from &&
          head !== undefined &&
          beforeStop !== undefined &&
          head <= beforeStop
      return { ...entry, digestHex: confirmed ? copy.digestHex : null }
    })
  }
}

/** Earlier withdrawals by digest, which covers both version number and content. */
export function withdrawnBefore(
  secrets: StoredTeamSecrets | null,
  from: string,
  versions: readonly ActivationTableEntry[],
): WithdrawalEntry[] {
  return versions.flatMap(({ scope, resourceId, version, digestHex }) => {
    const info = secrets?.withdrawnContent?.[`${from}:${digestHex}`]
    return info ? [{ scope, resourceId, version, ...info }] : []
  })
}
