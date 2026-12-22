import { equalBytes } from '@noble/ciphers/utils.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { check, encode, fields } from './cbor'
import { parseCommit, type Commit, type Anchor } from './commit'
import {
  type Head,
  type Keys,
  type Signed,
  type Scope,
  sameScope,
  compare,
  deviceID,
  digest,
  matches,
  message,
  verify,
  verifyReceipt,
  recipientsHash,
  uuid,
} from './suite'

type Device = Keys & { kind: number; account: string; revoked: boolean; added: number }
/**
 * One stay in a team or project: whoever leaves and comes back begins a new one. `since` is the
 * team's sequence number it rests on and `epoch` the first key it gets. `added` and `roleSeq` count
 * in the chain itself: the commits that began the stay and that gave it its role.
 */
type Member = { role: number; since: number; epoch: number; added: number; roleSeq: number }
export type Publication = {
  type: number
  id: Uint8Array
  version: number
  digest: Uint8Array
  signer: Uint8Array
  previous: Head
  team: Head
}
export type State = Scope & {
  mode: number
  recovery: number
  owner: string
  head?: Head
  teamHead?: Head
  members: Map<string, Member>
  devices: Map<string, Device>
  recovering: boolean
  epoch: number
  check?: Uint8Array
  recipients: Uint8Array[]
  publications: Map<string, Publication>
}
export function initial(scope: Scope, mode: 1 | 2): State {
  return {
    ...scope,
    mode,
    recovery: 0,
    owner: '',
    members: new Map(),
    devices: new Map(),
    recovering: false,
    epoch: 0,
    recipients: [],
    publications: new Map(),
  }
}
/** A membership once the next commit gives it a role. Without one before, a new stay begins. */
export function withRole(s: State, before: Member | undefined, role: number, since: number) {
  const seq = s.head ? s.head[0] + 1 : 0
  return { since, epoch: s.epoch + 1, added: seq, ...before, role, roleSeq: seq }
}
export function active(s: State, t: State, id: string) {
  const m = s.members.get(id),
    member = t.members.get(id)
  return !!m && !!member && (!s.project || member.since <= m.since)
}
export function manager(s: State, id: string) {
  return s.members.has(id) && (s.owner === id || s.members.get(id)?.role === 1)
}
export function lead(s: State, t: State, id: string) {
  return active(s, t, id) && s.members.get(id)?.role === 1
}
function count(s: State, id: string) {
  return [...s.devices.values()].filter((d) => !d.revoked && d.kind <= 2 && d.account === id).length
}
function recovery(s: State, kind: number) {
  return [...s.devices.values()].find((d) => d.kind === kind && !d.revoked)
}
function used(s: State, k: Keys) {
  return (
    s.devices.has(hex(deviceID(k))) ||
    [...s.devices.values()].some((d) => equalBytes(d.sign, k.sign) || equalBytes(d.kem, k.kem))
  )
}
export function recipientIDs(s: State, t: State) {
  const ids = [...t.devices.values()]
    .filter(
      (d) =>
        !d.revoked &&
        (d.kind === 5 || (d.kind === 3 && !s.project) || (d.kind <= 2 && active(s, t, d.account))),
    )
    .map(deviceID)
  const r = recovery(s, 4)
  if (r) ids.push(deviceID(r))
  return ids.sort(compare)
}
export function checkAnchors(anchors: Anchor[], expected: Map<string, Head>) {
  check(
    anchors.length === expected.size &&
      anchors.every((a) => matches(a.head, expected.get(hex(a.project)))),
    'chain_conflict',
  )
}
export function objectKey(type: number, id: Uint8Array) {
  return type + '-' + hex(id)
}
export function validObjectID(s: State, type: number, id: Uint8Array) {
  uuid(id)
  if (type === 3) return true
  if (!s.project) return type === 5 && equalBytes(s.team, id)
  if (type === 2)
    return [...s.publications.values()].every((p) => p.type !== 2 || equalBytes(p.id, id))
  return [1, 4, 5].includes(type) && equalBytes(s.project, id)
}
function pattern(c: Commit, ...codes: number[]) {
  return c.ops.length === codes.length && c.ops.every((o, i) => o.code === codes[i])
}
function signer(s: State, t: State, c: Commit): Device {
  if (!s.project && !s.head) {
    const g = c.ops[0]
    check(c.ops.length >= 4 && g.code === 1, 'invalid_commit')
    for (const o of c.ops) {
      if (
        o.code === 6 &&
        o.kind <= 2 &&
        equalBytes(o.target!, g.target) &&
        equalBytes(deviceID(o.keys), c.signer)
      )
        return { ...o.keys, account: hex(o.target!), kind: o.kind, added: 0, revoked: false }
    }
    check(false, 'commit_forbidden')
  }
  const d = t.devices.get(hex(c.signer)) ?? s.devices.get(hex(c.signer))
  check(d && !d.revoked, 'commit_forbidden')
  return d
}

function checkTransfer(b: State, c: Commit, d: Device) {
  const [transfer, revoke, add] = c.ops
  check(
    pattern(c, 5, 7, 6, 8) &&
      transfer.code === 5 &&
      revoke.code === 7 &&
      add.code === 6 &&
      (d.kind === 3 || d.kind === 5 || b.owner === d.account) &&
      hex(transfer.target) !== b.owner,
    'commit_forbidden',
  )
  const old = recovery(b, 3),
    accept = b.devices.get(hex(transfer.device))
  check(
    old &&
      equalBytes(revoke.target, deviceID(old)) &&
      revoke.reason === 4 &&
      add.kind === 3 &&
      add.method === 5 &&
      accept &&
      !accept.revoked &&
      accept.kind <= 2 &&
      accept.account === hex(transfer.target),
    'invalid_commit',
  )
  const body = fields(
    b.instance,
    b.team,
    transfer.target,
    revoke.target,
    add.keys.sign,
    add.keys.kem,
    transfer.device,
    b.head,
  )
  check(
    verify(accept.sign, message('transfer-accept', encode(body)), transfer.signature),
    'invalid_signature',
  )
}
function special(b: State, t: State, c: Commit, d: Device, empty: boolean) {
  if (!b.project) {
    if (c.ops.some((o) => o.code === 5)) {
      checkTransfer(b, c, d)
      return
    }
    if (d.kind === 3) {
      const added = c.ops.some((o) => o.code === 6 && o.kind <= 2)
      const revoked = c.ops.some(
        (o) => o.code === 7 && (b.devices.get(hex(o.target))?.kind ?? 3) <= 2,
      )
      check(
        c.ops.some((o) => o.code === 6 && o.kind === 3) && (!revoked || added),
        'invalid_commit',
      )
      if (added) {
        for (const [id, old] of b.devices) {
          if (!old.revoked && old.account === b.owner && old.kind <= 2)
            check(
              c.ops.some((o) => o.code === 7 && hex(o.target) === id),
              'invalid_commit',
            )
        }
      }
      check(c.ops.at(-1)?.code === 8, 'invalid_commit')
    }
    if (d.kind === 5) check(pattern(c, 8) || pattern(c, 7, 6, 8), 'commit_forbidden')
    return
  }
  check(d.kind !== 3, 'commit_forbidden')
  if (d.kind === 4 && !empty)
    check(lead(b, t, d.account) && (pattern(c, 27) || pattern(c, 25, 24, 27)), 'commit_forbidden')
}

// Only a cleanup-only batch may postpone the rotation and the checks
// for departed members. The final batch uses the normal transition.
function emptyRecovery(b: State, n: State, t: State, c: Commit, d: Device, empty: boolean) {
  check(empty && d.kind === (t.recovery === 1 ? 4 : 5) && !c.events.length, 'commit_forbidden')
  const hasBackup = !!recovery(b, 4)
  const tail = hasBackup ? 3 : 2
  if (c.ops.at(-1)?.code === 23) {
    check(b.members.size + tail > 64, 'invalid_commit')
    for (const op of c.ops) {
      check(op.code === 23 && n.members.delete(hex(op.target)), 'invalid_commit')
    }
    n.recovering = true
    return true
  }
  check(!c.ops.some((o) => o.code === 24), 'commit_forbidden')
  check(
    c.ops.length === b.members.size + tail &&
      c.ops.slice(0, -tail).every((o) => o.code === 23) &&
      c.ops.at(-tail)?.code === 22 &&
      (!hasBackup || c.ops.at(-2)?.code === 25) &&
      c.ops.at(-1)?.code === 27,
    'invalid_commit',
  )
  n.recovering = false
  return false
}

export function apply(b: State, record: Signed, team?: State): State {
  const c = parseCommit(record.body)
  const project = !!b.project
  const t = project ? team : b
  check(
    sameScope(b, c) &&
      (b.head
        ? c.seq === b.head[0] + 1 && !!c.previous && equalBytes(b.head[1], c.previous)
        : c.seq === 0),
    'chain_conflict',
  )
  check(
    t &&
      !t.project &&
      equalBytes(t.team, b.team) &&
      equalBytes(t.instance, b.instance) &&
      (!project ||
        (!!c.teamHead &&
          matches(c.teamHead, t.head) &&
          (!b.teamHead || c.teamHead[0] >= b.teamHead[0]))),
    'chain_conflict',
  )
  const d = signer(b, t, c)
  check(verify(d.sign, message('commit', record.body), record.signature), 'invalid_signature')
  const n: State = {
    ...b,
    members: new Map(b.members),
    devices: new Map(b.devices),
    publications: new Map(b.publications),
    teamHead: c.teamHead,
  }
  const auto = c.events.length > 0,
    user = d.kind <= 2,
    owner = user && d.account === t.owner,
    admin = user && manager(t, d.account)
  const isLead = user && lead(b, t, d.account)
  const current = [...b.members.keys()].filter((id) => active(b, t, id))
  const empty = !current.length,
    leaderless = !current.some((id) => lead(b, t, id))
  const since = c.teamHead?.[0] ?? c.seq
  let rotate = false,
    rotated = false
  if (auto) check(user && active(b, t, d.account), 'commit_forbidden')
  if (!c.seq) {
    const g = c.ops[0]
    if (project) {
      check(
        admin &&
          g.code === 21 &&
          hex(g.target) === d.account &&
          (pattern(c, 21, 27) || pattern(c, 21, 24, 27)),
        'invalid_commit',
      )
    } else {
      check(
        g.code === 1 &&
          g.mode === n.mode &&
          !(g.mode === 1 && g.recovery === 2) &&
          c.ops.length === 3 + g.recovery,
        'invalid_commit',
      )
      check(
        c.ops.slice(1, -1).every((o) => o.code === 6 && o.method === 0) && c.ops.at(-1)?.code === 8,
        'invalid_commit',
      )
      n.owner = hex(g.target)
      n.recovery = g.recovery
    }
  } else if (project && c.seq === 1) check(pattern(c, 28) && c.ops[0].type === 1, 'invalid_commit')
  if (
    project &&
    c.seq > 1 &&
    (b.recovering || (empty && (d.kind === 4 || d.kind === 5))) &&
    emptyRecovery(b, n, t, c, d, empty)
  ) {
    n.head = [c.seq, digest('commit-hash', record.body)]
    return n
  }
  special(b, t, c, d, empty)
  for (const [i, o] of c.ops.entries()) {
    if (auto) check([3, 7, 8, 23, 25, 27].includes(o.code), 'invalid_commit')
    if (!c.seq) check([1, 6, 8, 21, 24, 27].includes(o.code), 'invalid_commit')
    const id = o.target ? hex(o.target) : ''
    const m = n.members.get(id)
    switch (o.code) {
      case 1:
      case 21:
        check(!c.seq && !i, 'invalid_commit')
        n.members.set(id, withRole(b, undefined, 1, since))
        rotate = true
        break
      case 2:
        check(admin && !m, 'commit_forbidden')
        n.members.set(id, withRole(b, undefined, 2, since))
        rotate = true
        break
      case 3:
        check(
          m && id !== b.owner && (owner || (admin && b.members.get(id)?.role === 2) || auto),
          'commit_forbidden',
        )
        n.members.delete(id)
        rotate = true
        break
      case 4:
        check(owner && m && id !== b.owner && m.role !== o.role, 'commit_forbidden')
        n.members.set(id, withRole(b, m, o.role, since))
        rotate ||= o.role === 2
        break
      case 5:
        check(m, 'invalid_commit')
        n.members.set(b.owner, withRole(b, b.members.get(b.owner), 2, since))
        n.members.set(id, withRole(b, m, 1, since))
        n.owner = id
        rotate = true
        break
      case 6:
        check(!used(n, o.keys), 'invalid_commit')
        if (o.kind <= 2) {
          check(m && count(n, id) < 20, 'invalid_commit')
          if (!c.seq)
            check(
              !o.method && id === n.owner && equalBytes(deviceID(o.keys), c.signer),
              'invalid_commit',
            )
          else if (count(b, id) > 0 && user)
            check(d.account === id && [1, 2].includes(o.method), 'commit_forbidden')
          else if (id === b.owner) check(d.kind === 3 && o.method === 5, 'commit_forbidden')
          else
            check(
              admin && (o.method === 4 || (!b.members.has(id) && o.method === 3)),
              'commit_forbidden',
            )
        } else {
          check(!recovery(n, o.kind), 'invalid_commit')
          if (!c.seq) check(!o.method, 'invalid_commit')
          else
            check(
              o.method === 5 &&
                (o.kind === 3
                  ? owner || d.kind === 3 || (d.kind === 5 && c.ops[0].code === 5)
                  : d.kind === 5),
              'commit_forbidden',
            )
        }
        n.devices.set(hex(deviceID(o.keys)), {
          ...o.keys,
          kind: o.kind,
          account: id,
          added: c.seq,
          revoked: false,
        })
        break
      case 7: {
        const target = b.devices.get(id)
        check(target && !n.devices.get(id)?.revoked, 'invalid_commit')
        let allowed: boolean
        if (auto) allowed = target.kind <= 2 && target.account !== b.owner
        else if (target.kind === 3)
          allowed = owner || d.kind === 3 || (d.kind === 5 && c.ops[0].code === 5)
        else if (target.kind === 5) allowed = d.kind === 5
        else if (user)
          allowed =
            d.account === target.account ||
            owner ||
            (admin && b.members.get(target.account)?.role === 2)
        else allowed = d.kind === 3 && target.account === b.owner
        check(allowed, 'commit_forbidden')
        n.devices.set(id, { ...target, revoked: true })
        rotate = true
        break
      }
      case 22: {
        const member = t.members.get(id)
        check(member && (!m || (member.since <= m.since && m.role !== o.role)), 'invalid_commit')
        check(
          isLead ||
            (leaderless &&
              o.role === 1 &&
              ((owner && m) || d.kind === 5 || (d.kind === 4 && empty && t.recovery === 1))),
          'commit_forbidden',
        )
        n.members.set(id, withRole(b, m, o.role, since))
        rotate ||= !m || o.role === 2
        break
      }
      case 23:
        check(
          m &&
            (auto ||
              (isLead && id !== d.account) ||
              ((d.kind === 5 || (d.kind === 4 && empty)) && !active(b, t, id))),
          'commit_forbidden',
        )
        n.members.delete(id)
        rotate = true
        break
      case 24:
        check(!recovery(n, 4) && !used(n, o.keys) && !used(t, o.keys), 'invalid_commit')
        check((isLead || !c.seq || d.kind === 4) && d.account === id, 'commit_forbidden')
        n.devices.set(hex(deviceID(o.keys)), {
          ...o.keys,
          kind: 4,
          account: id,
          added: c.seq,
          revoked: false,
        })
        rotate = true
        break
      case 25: {
        const old = b.devices.get(id)
        check(old && !n.devices.get(id)?.revoked, 'invalid_commit')
        if (auto)
          check(
            !lead(b, t, old.account) ||
              c.ops.some((op) => op.code === 23 && hex(op.target) === old.account),
            'commit_forbidden',
          )
        else if (d.kind === 5) check(!lead(b, t, old.account), 'commit_forbidden')
        else check(d.kind === 4 || isLead, 'commit_forbidden')
        n.devices.set(id, { ...old, revoked: true })
        rotate = true
        break
      }
      case 8:
      case 27:
        check(i === c.ops.length - 1, 'invalid_commit')
        check(o.epoch === b.epoch + 1, 'stale_epoch')
        if (project && user && c.seq) check(active(b, t, d.account), 'commit_forbidden')
        n.recipients = recipientIDs(n, project ? t : n)
        check(equalBytes(recipientsHash(n.recipients), o.recipients), 'invalid_recipients')
        n.epoch = o.epoch
        n.check = o.check
        rotated = true
        break
      case 9:
      case 28: {
        check(c.seq && (project ? isLead : admin), 'commit_forbidden')
        check(
          c.ops.at(-1)?.code !== (project ? 27 : 8) && validObjectID(n, o.type, o.target),
          'invalid_commit',
        )
        const key = objectKey(o.type, o.target)
        check(o.version === (n.publications.get(key)?.version ?? 0) + 1, 'invalid_commit')
        n.publications.set(key, {
          type: o.type,
          id: o.target,
          version: o.version,
          digest: o.digest,
          signer: c.signer,
          previous: b.head!,
          team: c.teamHead ?? b.head!,
        })
        break
      }
    }
  }
  if (project) {
    for (const id of n.members.keys()) check(active(n, t, id), 'invalid_commit')
    check(
      auto || !n.members.size || [...n.members.keys()].some((id) => lead(n, t, id)),
      'invalid_commit',
    )
    const r = recovery(n, 4)
    check(!r || lead(n, t, r.account), 'invalid_commit')
    rotate ||= b.recipients.some((id) => t.devices.get(hex(id))?.revoked)
  } else {
    check(
      n.members.has(n.owner) && recovery(n, 3) && !!recovery(n, 5) === (n.recovery === 2),
      'invalid_commit',
    )
    for (const dev of n.devices.values())
      if (dev.kind <= 2 && !dev.revoked) check(n.members.has(dev.account), 'invalid_commit')
  }
  check(!rotate || rotated, 'stale_epoch')
  n.head = [c.seq, digest('commit-hash', record.body)]
  return n
}
export function receive(
  b: State,
  record: Signed,
  receipt: Uint8Array,
  publicKeys: Uint8Array[],
  team?: State,
) {
  const next = apply(b, record, team)
  verifyReceipt(next, next.head!, receipt, publicKeys)
  return next
}

export function checkEnvelopes(state: State, envelopes: ReadonlyMap<string, Uint8Array>) {
  check(
    state.recipients.length === envelopes.size &&
      state.recipients.every((id) => envelopes.get(hex(id))?.length === 80),
    'invalid_recipients',
  )
}
