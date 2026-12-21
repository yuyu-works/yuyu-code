import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { equalBytes } from '@noble/ciphers/utils.js'
import { check, bytes, list, uint, type Value } from './cbor'
import { objectKey } from './chain'
import { type Commit } from './commit'
import { type Head, matches } from './suite'

// Inputs are verified histories, including the account at signing time.
// Recompute on either chain's advance. Never mutate the verified snapshots.
export type Verified = { commit: Commit; hash: Uint8Array; account?: Uint8Array }
export function effective(project: Verified[], team: Verified[]) {
  const id = project[0]?.commit.project
  check(id, 'chain_conflict')
  const revoked = new Map<string, { seq: number; limit: number }[]>()
  for (const [index, { commit: r }] of team.entries()) {
    check(
      r.seq === index &&
        !r.project &&
        equalBytes(r.team, project[0].commit.team) &&
        equalBytes(r.instance, project[0].commit.instance),
      'chain_conflict',
    )
    const anchor = r.anchors.find((a) => equalBytes(a.project, id))
    if (anchor) {
      const row = project[anchor.head[0]]
      check(row, 'sync_required')
      check(equalBytes(anchor.head[1], row.hash), 'chain_conflict')
    }
    for (const op of r.ops) {
      if (op.code !== 3 && op.code !== 7) continue
      const k = op.code + '-' + hex(op.target)
      const rows = revoked.get(k) ?? []
      rows.push({ seq: r.seq, limit: anchor?.head[0] ?? -1 })
      revoked.set(k, rows)
    }
  }
  const members = new Set<string>(),
    unconfirmed = new Set<string>(),
    blocked = new Set<string>()
  const marked = new Set<number>(),
    review = new Set<string>()
  const versions = new Map<string, number[]>(),
    latest = new Map<string, number>()
  for (const [i, { commit: c, account }] of project.entries()) {
    check(c.seq === i && c.project && equalBytes(c.project, id) && c.teamHead, 'chain_conflict')
    const ref = c.teamHead[0]
    const refRow = team[ref]
    check(refRow, 'sync_required')
    check(equalBytes(refRow.hash, c.teamHead[1]), 'chain_conflict')
    const affected = (key: string) => revoked.get(key)?.some((r) => r.seq > ref && c.seq > r.limit)
    const bad =
      affected('7-' + hex(c.signer)) ||
      (!!account && (affected('3-' + hex(account)) || unconfirmed.has(hex(account))))
    if (bad) marked.add(i)
    for (const o of c.ops) {
      if (o.code === 28) {
        const k = objectKey(o.type, o.target)
        latest.set(k, o.version)
        if (!bad) versions.set(k, [o.version])
        else if (o.type === 5) versions.set(k, [...(versions.get(k) ?? []), o.version])
      } else if (o.code === 21 || o.code === 22 || o.code === 23) {
        const key = hex(o.target)
        if (o.code === 23) {
          members.delete(key)
          blocked.delete(key)
          unconfirmed.delete(key)
          if (bad) review.add(key)
        } else {
          if (o.code === 22) {
            if (o.role === 1) {
              if (bad || blocked.has(key)) unconfirmed.add(key)
            } else {
              unconfirmed.delete(key)
              if (bad) {
                if (members.has(key)) review.add(key)
                else blocked.add(key)
              }
            }
          }
          members.add(key)
        }
      }
    }
  }
  // In a verified history only an intermediate recovery batch ends in op 23.
  const recovering = project.at(-1)?.commit.ops.at(-1)?.code === 23
  return {
    marked,
    unconfirmed,
    blocked,
    review,
    versions,
    latest,
    pauseWrites: blocked.size > 0 || recovering,
  }
}

// The caller must fetch and verify the latest version even when excluded.
export function requiredVersions(selected: number[], latest: number) {
  return [...new Set([latest, ...selected])]
}
export function mergeWithdrawals(selected: number[], rows: Map<number, Value[]>) {
  const union = new Map<string, Value[]>()
  for (const v of selected) {
    const entries = rows.get(v)
    check(entries, 'invalid_object')
    for (const item of entries) {
      const row = list(item, 5, 5)
      const key = [hex(bytes(row[0], 16)), uint(row[1], 1, 2), uint(row[2], 1)].join('/')
      if (!union.has(key) || uint(row[4], 1, 2) === 2) union.set(key, row)
    }
  }
  return [...union.values()]
}
export function checkVersion(
  before: { version: number; team: Head; project?: Head },
  after: { version: number; team: Head; project?: Head },
) {
  const ordered = (a: Head, b: Head) => a[0] < b[0] || matches(a, b)
  check(
    after.version >= before.version &&
      ordered(before.team, after.team) &&
      (before.project ? after.project && ordered(before.project, after.project) : !after.project),
    'chain_conflict',
  )
}

// Compare only after verifying the chain with the approver as trust anchor.
// A mismatch is an alarm. An unchanged preview still needs confirmation.
export function confirmPreview(
  preview: { recovery: number; fingerprint?: string },
  actual: { recovery: number; fingerprint?: string },
  confirmed: boolean,
) {
  check(
    preview.recovery === actual.recovery && preview.fingerprint === actual.fingerprint,
    'chain_conflict',
  )
  check(confirmed, 'commit_forbidden')
}
