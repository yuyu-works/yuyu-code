import { decode, map as cborMap } from '@shared/team-crypto/cbor'
import { active as isActive, type State } from '@shared/team-crypto/chain'
import {
  rewrap,
  unwrapDEK,
  type verifyObject,
  verifyRewrap,
  wrapAAD,
} from '@shared/team-crypto/object'
import { head as parseHead, type Head } from '@shared/team-crypto/suite'
import {
  bytesToUuid,
  fromBase64,
  toBase64,
  uuidToBytes,
  type ActivationTableEntry,
} from '@shared/teams'
import type { TeamHttpClient, WireObjectRecord } from './http'
import type { StoredTeamDeviceKey } from './storage'

export function resolveStatesForObjectHeader(
  header: Uint8Array,
  teamStatesBySeq: Map<number, State>,
  projStatesBySeq?: Map<number, State>,
  isRewrap = false,
): { scopeState: State; teamState?: State; teamHead: Head; projectHead?: Head } | null {
  try {
    const required = isRewrap
      ? [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12]
      : [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13]
    const m = cborMap(decode(header), required, [3, 10])
    const th = parseHead(m.get(9))
    const teamSnap = teamStatesBySeq.get(th[0])
    if (!teamSnap) return null
    if (projStatesBySeq) {
      if (!m.has(10)) return null
      const ph = parseHead(m.get(10))
      const projSnap = projStatesBySeq.get(ph[0])
      if (!projSnap) return null
      return { scopeState: projSnap, teamState: teamSnap, teamHead: th, projectHead: ph }
    }
    return { scopeState: teamSnap, teamHead: th }
  } catch {
    return null
  }
}

export function unwrapObjectDek(
  teamStatesBySeq: Map<number, State>,
  projStatesBySeq: Map<number, State> | undefined,
  verified: ReturnType<typeof verifyObject>,
  record: Pick<WireObjectRecord, 'wraps'>,
  keysByEpoch: Record<string, string>,
): Uint8Array | null {
  const directKeyB64 = keysByEpoch[String(verified.ctx.epoch)]
  if (directKeyB64) {
    const epochKey = fromBase64(directKeyB64)
    try {
      return unwrapDEK(epochKey, verified.wrapNonce, verified.wrapped, wrapAAD(verified.ctx))
    } finally {
      epochKey.fill(0)
    }
  }
  // Try verified rewrap records whose epoch is held by this device.
  for (const w of record.wraps ?? []) {
    try {
      const wBody = fromBase64(w.record)
      const wSig = fromBase64(w.signature)
      const wStates = resolveStatesForObjectHeader(wBody, teamStatesBySeq, projStatesBySeq, true)
      if (!wStates) continue
      const wVerified = verifyRewrap(
        wStates.scopeState,
        wStates.teamState,
        { body: wBody, signature: wSig },
        verified.ctx,
      )
      const wKeyB64 = keysByEpoch[String(wVerified.ctx.epoch)]
      if (!wKeyB64) continue
      const wKey = fromBase64(wKeyB64)
      try {
        return unwrapDEK(
          wKey,
          wVerified.wrapNonce,
          wVerified.wrapped,
          wrapAAD({ ...verified.ctx, epoch: wVerified.ctx.epoch }),
        )
      } finally {
        wKey.fill(0)
      }
    } catch {
      // Ignore unusable rewrap candidate and continue.
    }
  }
  return null
}

// A new verified state (including a full recheck) starts a fresh look at historical versions.
const checkedHistory = new WeakMap<State, Set<string>>()
const TEAM_VERSION_LIMIT = 1000

type VerifiedObject = ReturnType<typeof verifyObject>
interface Scope {
  http: TeamHttpClient
  teamId: string
  projectId?: string
  state: State
  team: State
  device: StoredTeamDeviceKey
  keys: Record<string, string>
  teamStates: Map<number, State>
  projectStates?: Map<number, State>
  active: readonly ActivationTableEntry[]
  read: (id: string, version: number) => Promise<void>
}

/** Collect only the headers and wraps of objects opened in this pass. Sign after all checks. */
export class PublishedWraps {
  private objects = new Map<
    string,
    {
      verified: VerifiedObject
      wraps: WireObjectRecord['wraps']
      digest?: string
    }
  >()

  add(verified: VerifiedObject, record: WireObjectRecord, digest?: string) {
    const { type, id, version } = verified.ctx
    this.objects.set(`${type}:${bytesToUuid(id)}:${version}`, {
      verified,
      wraps: record.wraps,
      digest,
    })
  }

  async rewrapPublished(scope: Scope) {
    const { http, teamId, projectId, state, team, device, keys, teamStates, projectStates, read } =
      scope
    const current = keys[String(state.epoch)]
    if (!current) return
    // A member has the keys from their first epoch on. A rotation alone adds no readers.
    let newestJoin = 1
    for (const [id, member] of state.members) {
      if (isActive(state, team, id)) newestJoin = Math.max(newestJoin, member.epoch)
    }
    if (newestJoin <= 1) return
    const checked = checkedHistory.get(state) ?? new Set<string>()
    checkedHistory.set(state, checked)
    const active = new Map(
      scope.active
        .filter((e) => e.scope === 'project')
        .map((e) => [`3:${e.resourceId}:${e.version}`, e]),
    )
    if (projectId) {
      for (const [key, entry] of active) {
        if (!checked.has(key) && !this.objects.has(key)) await read(entry.resourceId, entry.version)
      }
    } else {
      // A team version may be in use by a project this computer cannot list.
      const latest = new Map<string, number>()
      for (const {
        verified: { ctx },
      } of this.objects.values()) {
        if (ctx.type !== 3) continue
        const id = bytesToUuid(ctx.id)
        latest.set(id, Math.max(latest.get(id) ?? 0, ctx.version))
      }
      let left = TEAM_VERSION_LIMIT
      for (const [id, last] of latest) {
        for (let v = 1; v < last && left > 0; v++, left--) {
          const key = `3:${id}:${v}`
          if (!checked.has(key) && !this.objects.has(key)) await read(id, v)
        }
      }
    }
    const key = fromBase64(current)
    const seed = fromBase64(device.seedB64)
    const pending: NonNullable<WireObjectRecord['wraps']> = []
    try {
      for (const [name, object] of this.objects) {
        const { verified, digest } = object
        const { ctx } = verified
        if (ctx.epoch >= newestJoin) {
          if (ctx.type === 3) checked.add(name)
          continue
        }
        if (projectId && ctx.type === 3 && active.get(name)?.digestHex !== digest) continue
        const ready = unwrapObjectDek(teamStates, projectStates, verified, object, {
          [state.epoch]: current,
        })
        if (ready) {
          ready.fill(0)
          if (ctx.type === 3) checked.add(name)
          continue
        }
        checked.delete(name)
        const dek = unwrapObjectDek(teamStates, projectStates, verified, object, keys)
        if (!dek) continue
        try {
          const wrapped = rewrap(
            ctx,
            state,
            projectId ? team : undefined,
            uuidToBytes(device.deviceId),
            seed,
            key,
            dek,
          )
          pending.push({ record: toBase64(wrapped.body), signature: toBase64(wrapped.signature) })
        } finally {
          dek.fill(0)
        }
      }
    } finally {
      seed.fill(0)
      key.fill(0)
    }
    for (let i = 0; i < pending.length; i += 100) {
      const batch = { wraps: pending.slice(i, i + 100) }
      const result = await (projectId
        ? http.postProjectObjectWraps(teamId, projectId, batch)
        : http.postTeamObjectWraps(teamId, batch))
      if (!result.ok) break
    }
  }
}
