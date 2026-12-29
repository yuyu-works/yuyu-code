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
const WRAP_BATCH_SIZE = 16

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
  phase: 'controls' | 'resources'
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
    const { projectId, state, team, keys, read } = scope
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
    const selected = new Map<string, ActivationTableEntry | undefined>()
    if (scope.phase === 'controls') {
      for (const [name, object] of this.objects) {
        if (object.verified.ctx.type !== 3) selected.set(name, undefined)
      }
    } else {
      for (const entry of scope.active) {
        if (entry.scope !== (projectId ? 'project' : 'team')) continue
        selected.set(`3:${entry.resourceId}:${entry.version}`, entry)
      }
    }
    const entries = [...selected]
    for (let i = 0; i < entries.length; i += WRAP_BATCH_SIZE) {
      const batch = entries.slice(i, i + WRAP_BATCH_SIZE)
      for (const [name, entry] of batch) {
        if (entry && !this.objects.has(name) && !checked.has(`${name}:${entry.digestHex}`)) {
          await read(entry.resourceId, entry.version)
        }
      }
      if (!(await this.sendBatch(scope, current, batch, checked, newestJoin))) break
    }
  }

  private async sendBatch(
    scope: Scope,
    current: string,
    batch: [string, ActivationTableEntry | undefined][],
    checked: Set<string>,
    newestJoin: number,
  ) {
    const { http, teamId, projectId, state, team, device, keys, teamStates, projectStates } = scope
    const key = fromBase64(current)
    const seed = fromBase64(device.seedB64)
    const pending: NonNullable<WireObjectRecord['wraps']> = []
    try {
      for (const [name, entry] of batch) {
        const object = this.objects.get(name)
        if (!object || object.digest !== entry?.digestHex) continue
        const marker = `${name}:${object.digest}`
        const { verified } = object
        const { ctx } = verified
        if (ctx.epoch >= newestJoin) {
          if (ctx.type === 3) checked.add(marker)
          continue
        }
        const ready = unwrapObjectDek(teamStates, projectStates, verified, object, {
          [state.epoch]: current,
        })
        if (ready) {
          ready.fill(0)
          if (ctx.type === 3) checked.add(marker)
          continue
        }
        checked.delete(marker)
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
    if (!pending.length) return true
    const result = await (projectId
      ? http.postProjectObjectWraps(teamId, projectId, { wraps: pending })
      : http.postTeamObjectWraps(teamId, { wraps: pending }))
    return result.ok
  }
}
