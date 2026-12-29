import type { State } from '@shared/team-crypto/chain'
import { recovery } from '@shared/team-crypto/identity'
import type { Verified } from '@shared/team-crypto/local'
import { deviceID, generateDevice, verifyReceipt, type Head } from '@shared/team-crypto/suite'
import {
  buildTeamRecoveryCommit,
  bytesToUuid,
  fromBase64,
  teamRecoveryTargets,
  toBase64,
  type TeamActionResult,
  type TeamDetailSnapshot,
} from '@shared/teams'
import { isSignInOver, mapHttpError, type TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpError, WireRekeyTask } from './http'
import { buildBackfillEnvelopesForDevice } from './project-backfill'
import { encodeEnvelopeJson, envelopeMapToWire } from './team-signing'
import type { StoredPendingRecovery, StoredTeamSecrets } from './storage'

type AppendResult = Awaited<ReturnType<TeamHttpClient['appendTeamChain']>>

interface OwnerRecovery {
  teamId: string
  accountId: string
  http: TeamHttpClient
  secrets: StoredTeamSecrets
  last: TeamDetailSnapshot | null
  oldSeed: Uint8Array
  newSeed: Uint8Array
  read: (
    recipient: Uint8Array,
    secret: Uint8Array,
    refresh: boolean,
  ) => Promise<TeamActionResult<{ state: State; keys: Record<string, string> }>>
  receiptKeys: () => Uint8Array[]
  save: (secrets: StoredTeamSecrets) => Promise<void>
  sync: () => Promise<TeamActionResult<unknown>>
  reconcile: (deviceId: string) => Promise<TeamActionResult>
}

/** A normal session expiry needs the same sign-in as the recovery time limit. A denial does not. */
export function recoveryFailure(error: TeamHttpError): TeamFailure {
  return isSignInOver(error) ? { ok: false, code: 'reauth_required' } : mapHttpError(error)
}

/** Sync checks the proposal's own slot, even if later commits have already advanced the head. */
export async function checkOwnerRecovery(
  deviceId: string,
  sync: OwnerRecovery['sync'],
  load: () => Promise<StoredTeamSecrets | null>,
): Promise<TeamActionResult> {
  try {
    const synced = await sync()
    const current = await load()
    if (current?.device?.deviceId === deviceId) return { ok: true, data: undefined }
    if (current && !current.pendingRecovery) {
      return { ok: false, code: 'chain_conflict', recoveryDraft: 'discard' }
    }
    return { ok: false, code: synced.ok ? 'network' : synced.code, recoveryDraft: 'pending' }
  } catch {
    // A failed local read cannot establish whether the replacement is already active.
    return { ok: false, code: 'service', recoveryDraft: 'pending' }
  }
}

/** The old device's requests end with it. Its project keys and offline records still belong here. */
function promoted(
  held: StoredTeamSecrets,
  pending: StoredPendingRecovery,
  tasks = pending.recoveryRekeys,
): StoredTeamSecrets {
  return {
    ...held,
    pendingRecovery: undefined,
    device: pending.device,
    teamKeys: { ...held.teamKeys, ...pending.teamKeys },
    recoveryRekeys: tasks,
    pendingEnrollment: null,
    approverChallenges: {},
    pendingTransferAccept: null,
  }
}

/** A shorter read can race a write. Only another verified commit in this slot rules it out. */
export function reconcileRecovery(held: StoredTeamSecrets, verified: readonly Verified[]) {
  const pending = held.pendingRecovery!
  const row = verified[pending.seq]
  if (!row || row.commit.seq !== pending.seq) return null
  return toBase64(row.hash) === pending.hashB64
    ? promoted(held, pending)
    : { ...held, pendingRecovery: undefined }
}

/** A lost reply can coincide with a stale task list. Keep known targets from this same head. */
function knownRemovals(last: TeamDetailSnapshot | null, seq: number): WireRekeyTask[] {
  if (!last || last.summary.chainSeq !== seq) return []
  return last.rekeyTasks
    .filter((t) => t.targetAccountId || t.targetDeviceId)
    .map((t) => ({
      ...t,
      projectId: t.projectId ?? undefined,
      targetAccountId: t.targetAccountId ?? undefined,
      targetDeviceId: t.targetDeviceId ?? undefined,
    }))
}

/** Check the signed receipt against the exact local proposal, never just the returned head. */
function confirmedTasks(
  data: Extract<AppendResult, { ok: true }>['data'],
  state: State,
  keys: Uint8Array[],
  known: WireRekeyTask[],
): WireRekeyTask[] | null {
  const head = state.head!
  if (
    data.seq !== head[0] ||
    data.hash !== toBase64(head[1]) ||
    data.epoch !== state.epoch ||
    typeof data.receipt !== 'string'
  )
    return null
  try {
    verifyReceipt(state, head, fromBase64(data.receipt), keys)
  } catch {
    // A server may have changed receipt keys. The normal chain reader knows how to renew them.
    return null
  }
  const tasks = data.pendingRekeys ?? known
  if (!Array.isArray(tasks) || tasks.some((t) => !t || typeof t.id !== 'string')) return null
  return tasks
}

export async function recoverOwner(request: OwnerRecovery): Promise<TeamActionResult> {
  const first = await proposeRecovery(request, false)
  // Only a definite server conflict allows a second submission. Never replay an uncertain write.
  const result = first === 'conflict' ? await proposeRecovery(request, true) : first
  if (result === 'conflict') return { ok: false, code: 'chain_conflict', recoveryDraft: 'discard' }
  // The one-use draft was consumed before reading the history, even if no POST followed.
  if (result.ok || result.recoveryDraft) return result
  return { ...result, recoveryDraft: 'discard' }
}

async function proposeRecovery(
  request: OwnerRecovery,
  refresh: boolean,
): Promise<TeamActionResult | 'conflict'> {
  const { teamId, http, secrets, oldSeed, newSeed } = request
  const device = generateDevice()
  const previous = recovery(oldSeed, 3)
  const replacement = recovery(newSeed, 3)
  try {
    const history = await request.read(deviceID(previous), previous.secret, refresh)
    if (!history.ok) return history
    const { state, keys } = history.data
    // This endpoint reads current project heads, including projects the owner cannot open.
    const { deviceIds } = teamRecoveryTargets(state, previous)
    let targets = await http.getTeamAnchors(teamId, { deviceIds })
    if (
      !targets.ok &&
      targets.fromServer &&
      targets.status === 400 &&
      targets.errorCode === 'invalid_request'
    ) {
      // Older servers reject unknown request fields. No transport or permission error is a fallback.
      targets = await http.getTeamAnchors(teamId, { accountIds: [request.accountId] })
    }
    if (!targets.ok) {
      if (targets.fromServer && targets.status === 409 && targets.errorCode === 'chain_conflict')
        return 'conflict'
      return recoveryFailure(targets)
    }
    const built = await buildTeamRecoveryCommit({
      state,
      oldRecoverySeed: oldSeed,
      newOwnerDevice: device,
      newOwnerDeviceKind: 1,
      newRecoverySeed: newSeed,
      anchors: targets.data.anchors.map((a) => ({
        projectId: a.projectId,
        head: [a.seq, fromBase64(a.hash)] as Head,
      })),
    })
    const recoveryId = bytesToUuid(deviceID(replacement))
    const deviceId = bytesToUuid(deviceID(device))
    const backfill = [
      ...(await buildBackfillEnvelopesForDevice(state, recoveryId, replacement.kem, keys, 1)),
      ...(await buildBackfillEnvelopesForDevice(
        state,
        deviceId,
        device.kem,
        keys,
        state.members.get(state.owner)?.epoch ?? 1,
      )),
    ]
    const [seq, hash] = built.nextState.head!
    const body = {
      commit: encodeEnvelopeJson(built),
      envelopes: envelopeMapToWire(built.envelopes),
      backfillEnvelopes: backfill,
    }
    const pending: StoredPendingRecovery = {
      proposal: { parent: toBase64(state.head![1]), body },
      seq,
      hashB64: toBase64(hash),
      device: {
        deviceId,
        kind: 1,
        seedB64: toBase64(device.seed),
        secretB64: toBase64(device.secret),
        signB64: toBase64(device.sign),
        kemB64: toBase64(device.kem),
      },
      teamKeys: { ...keys, [String(built.nextState.epoch)]: toBase64(built.epochKey) },
      // Even a server without hints needs a fresh task check before allowing writes.
      recoveryRekeys: knownRemovals(request.last, seq - 1),
    }
    built.epochKey.fill(0)
    await request.save({ ...secrets, pendingRecovery: pending })
    const result = await http.appendTeamChain(teamId, body)
    if (!result.ok && result.fromServer && [400, 401, 403, 404, 409, 429].includes(result.status)) {
      // Only a definite rejection lets us discard the staged identity without checking the chain.
      try {
        await request.save(secrets)
      } catch {
        // Retry only the local cleanup. This slot may stay empty after a rejection.
        await request.save(secrets)
      }
      if (result.status === 409 && result.errorCode === 'chain_conflict') return 'conflict'
      return recoveryFailure(result)
    }
    const tasks =
      result.ok &&
      confirmedTasks(result.data, built.nextState, request.receiptKeys(), pending.recoveryRekeys)
    if (!tasks) return await request.reconcile(deviceId)
    try {
      await request.save(promoted(secrets, pending, tasks))
    } catch {
      // The staging write is still durable. A refresh or restart can finish the swap.
      return await request.reconcile(deviceId)
    }
    await request.sync()
    return { ok: true, data: undefined }
  } finally {
    device.seed.fill(0)
    device.secret.fill(0)
    previous.signSeed.fill(0)
    previous.secret.fill(0)
    replacement.signSeed.fill(0)
    replacement.secret.fill(0)
  }
}
