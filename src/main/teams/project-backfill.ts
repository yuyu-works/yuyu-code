import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { active, type State } from '@shared/team-crypto/chain'
import { sealEnvelope } from '@shared/team-crypto/envelope'
import type { Verified } from '@shared/team-crypto/local'
import { deviceID, keyCheck } from '@shared/team-crypto/suite'
import { bytesToUuid, fromBase64, toBase64, uuidToBytes } from '@shared/teams'
import { limitedUntil } from './envelope-pages'
import { isSignInOver, isShutOut, mapHttpError, type TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpError, WireMemberRecord } from './http'
import type { StoredTeamSecrets } from './storage'

export const BACKFILL_BATCH_MAX = 500

export async function buildBackfillEnvelopesForDevice(
  scopeState: State,
  recipientDeviceId: string,
  recipientKemPk: Uint8Array,
  keysByEpoch: Record<string, string>,
  minEpoch: number,
): Promise<Array<{ epoch: number; deviceId: string; envelope: string }>> {
  const scope = scopeState.project
    ? { instance: scopeState.instance, team: scopeState.team, project: scopeState.project }
    : { instance: scopeState.instance, team: scopeState.team }
  const recipientBytes = uuidToBytes(recipientDeviceId)
  // Newest epoch first so the new device unlocks immediately (lazy backfill order).
  const epochs = Object.keys(keysByEpoch)
    .map(Number)
    .filter((e) => Number.isFinite(e) && e >= minEpoch && e <= scopeState.epoch)
    .sort((a, b) => b - a)
  const out: Array<{ epoch: number; deviceId: string; envelope: string }> = []
  for (const epoch of epochs) {
    const rawKey = fromBase64(keysByEpoch[String(epoch)]!)
    try {
      const env = await sealEnvelope(
        {
          ...scope,
          epoch,
          recipient: recipientBytes,
          check: keyCheck(scope, epoch, rawKey),
        },
        recipientKemPk,
        rawKey,
      )
      out.push({ epoch, deviceId: recipientDeviceId, envelope: toBase64(env) })
    } finally {
      rawKey.fill(0)
    }
  }
  return out
}

interface Project {
  projectId?: string
  state: State
  projectStates?: Map<number, State>
  keys: Record<string, string>
  heldEpochs?: Set<number>
}

interface Backfill {
  teamId: string
  team: State
  commits: Verified[]
  sender: string
  account: string
  members: WireMemberRecord[]
  http: TeamHttpClient
  secrets: StoredTeamSecrets
  scopes: Project[]
  now(): number
  save(): Promise<void>
}

function present(members: WireMemberRecord[], account: string): boolean {
  const id = bytesToUuid(hexToBytes(account))
  const member = members.find((m) => m.accountId === id)
  // Older instances reported only the membership status.
  return (
    member?.status === 'active' &&
    (member.accountStatus === undefined || member.accountStatus === 'active')
  )
}

/** Project references never go backwards. Every rotation from the enrollment on
 * already included this device, even if later publications kept the same epoch. */
function beforeEnrollment(states: Map<number, State>, added: number): number {
  let low = 0
  let high = states.size
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (states.get(mid)!.teamHead![0] < added) low = mid + 1
    else high = mid
  }
  return states.get(low - 1)?.epoch ?? 0
}

interface Failure {
  team: boolean
  reason: TeamFailure
  until?: number
}

function failed(input: Backfill, error: TeamHttpError, team = false): Failure {
  return {
    team: team || isSignInOver(error) || isShutOut(error),
    reason: mapHttpError(error),
    until: limitedUntil(error, input.now),
  }
}

async function projectFailure(input: Backfill, error: TeamHttpError): Promise<Failure> {
  // The server uses the same response for a frozen project and a team-wide restore.
  if (error.errorCode === 'restore_replay_mode') {
    const list = await input.http.listTeams()
    if (!list.ok) return failed(input, list, true)
    const current = list.data.teams.find((t) => t.id === input.teamId)
    if (!current || current.restoreReplayMode) return failed(input, error, true)
  }
  return failed(input, error)
}

/** A batch can take time to seal. A departure, a suspension or a queued revocation
 * in the meantime must stop the handoff before it leaves this computer. */
async function stillCurrent(
  input: Backfill,
  projectId: string,
  project: State,
  recipient: string,
): Promise<Failure | null> {
  const { http, teamId, team, account } = input
  const [members, tasks, t, p] = await Promise.all([
    http.listMembers(teamId),
    http.getRekeyTasks(teamId),
    http.getTeamChain(teamId, team.head![0] + 1),
    http.getProjectChain(teamId, projectId, project.head![0] + 1),
  ])
  if (!members.ok) return failed(input, members, true)
  if (!tasks.ok) return failed(input, tasks, true)
  if (!t.ok) return failed(input, t, true)
  if (!present(members.data.members, account))
    return { team: true, reason: { ok: false, code: 'unauthorized' } }
  if (t.data.head?.seq !== team.head![0] || t.data.head.hash !== toBase64(team.head![1])) {
    return { team: true, reason: { ok: false, code: 'chain_conflict' } }
  }
  if (tasks.data.tasks.some((task) => !task.projectId))
    return { team: true, reason: { ok: false, code: 'rekey_pending' } }
  if (!p.ok) return projectFailure(input, p)
  if (!present(members.data.members, recipient))
    return { team: false, reason: { ok: false, code: 'project_changed' } }
  if (tasks.data.tasks.some((task) => task.projectId === projectId))
    return { team: false, reason: { ok: false, code: 'rekey_pending' } }
  if (p.data.head?.seq !== project.head![0] || p.data.head.hash !== toBase64(project.head![1])) {
    return { team: false, reason: { ok: false, code: 'chain_conflict' } }
  }
  return null
}

type Range = [number, number]

/** Preserve gaps in the sender's own history without expanding long ranges on disk. */
function remaining(ranges: Range[], delivered: number[]): Range[] {
  const result: Range[] = []
  for (const [start, end] of ranges) {
    let from = start
    for (const epoch of delivered) {
      if (epoch < from || epoch > end) continue
      if (epoch > from) result.push([from, epoch - 1])
      from = epoch + 1
    }
    if (from <= end) result.push([from, end])
  }
  return result
}

export async function backfillProjectKeys(input: Backfill): Promise<void> {
  const { sender, team, teamId, account, members, scopes, http, secrets } = input
  const own = bytesToHex(uuidToBytes(sender))
  const source = team.devices.get(own)
  if (!source || source.revoked || source.kind > 2 || source.account !== account) return
  if (!team.head || !present(members, account)) return
  const seq = team.head[0]
  let changed = false
  projects: for (const { projectId, state, projectStates, keys, heldEpochs } of scopes) {
    if (!projectId || !projectStates || !state.head || !active(state, team, account)) continue
    const history = (secrets.projectBackfills ??= {})
    const progress = (history[projectId] ??= { through: -1, pending: {} })
    const pending: Record<string, Range[]> = progress.pending
    // The server only exposes this account's envelopes. Inspect just new enrollments
    // and unfinished history. A grant after enrollment already included the device.
    for (let i = progress.through + 1; i <= seq; i++) {
      for (const op of input.commits[i]!.commit.ops) {
        if (op.code !== 6 || op.kind > 2) continue
        const id = bytesToHex(deviceID(op.keys))
        const device = team.devices.get(id)
        if (!device || id === own || device.revoked) continue
        const grant = state.members.get(device.account)
        if (!grant || device.added <= grant.since || !active(state, team, device.account)) continue
        const last = beforeEnrollment(projectStates, device.added)
        if (last >= grant.epoch) pending[id] = [[grant.epoch, last]]
      }
      progress.through = i
      changed = true
    }
    if ((progress.limitedUntil ?? 0) > input.now()) continue
    for (const [id, owed] of Object.entries(pending)) {
      const device = team.devices.get(id)
      const grant = device && state.members.get(device.account)
      // The queue is a hint, never a grant. Rejoining starts a different stay.
      if (
        !device ||
        device.revoked ||
        device.kind > 2 ||
        id === own ||
        !grant ||
        device.added <= grant.since ||
        !active(state, team, device.account)
      ) {
        delete pending[id]
        changed = true
        continue
      }
      if (!heldEpochs?.size || !present(members, device.account)) continue
      const last = beforeEnrollment(projectStates, device.added)
      const available = [...heldEpochs]
        .filter(
          (e) =>
            e >= grant.epoch &&
            e <= last &&
            keys[e] &&
            owed.some(([from, to]) => e >= from && e <= to),
        )
        .sort((a, b) => b - a)
      let limit = BACKFILL_BATCH_MAX
      while (available.length) {
        const batch = available.slice(0, limit)
        const envelopes = await buildBackfillEnvelopesForDevice(
          state,
          bytesToUuid(hexToBytes(id)),
          device.kem,
          Object.fromEntries(batch.map((e) => [e, keys[e]!])),
          grant.epoch,
        )
        const blocked = await stillCurrent(input, projectId, state, device.account)
        if (blocked) {
          progress.limitedUntil = blocked.until
          changed = true
          if (blocked.team) break projects
          continue projects
        }
        const sent = await http.postProjectEnvelopes(teamId, projectId, {
          senderDeviceId: sender,
          envelopes,
        })
        // A full sender slot rolls back the batch. Isolate it so older gaps can still be filled.
        if (!sent.ok && sent.status === 409 && sent.errorCode === 'team_conflict') {
          if (batch.length > 1) limit = Math.ceil(batch.length / 2)
          else available.shift()
          continue
        }
        // A zero count means the same account already filled those slots.
        if (
          !sent.ok ||
          !Number.isInteger(sent.data.stored) ||
          sent.data.stored < 0 ||
          sent.data.stored > batch.length
        ) {
          const failure = !sent.ok ? await projectFailure(input, sent) : null
          progress.limitedUntil = failure?.until
          changed = true
          if (failure?.team) break projects
          continue projects
        }
        available.splice(0, batch.length)
        pending[id] = remaining(pending[id]!, batch.reverse())
        if (!pending[id]!.length) delete pending[id]
        await input.save()
        changed = false
      }
    }
  }
  if (changed) await input.save()
}
