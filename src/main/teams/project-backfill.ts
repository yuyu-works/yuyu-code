import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { active, type State } from '@shared/team-crypto/chain'
import { sealEnvelope } from '@shared/team-crypto/envelope'
import type { Verified } from '@shared/team-crypto/local'
import { deviceID, keyCheck } from '@shared/team-crypto/suite'
import { bytesToUuid, fromBase64, toBase64, uuidToBytes } from '@shared/teams'
import { limitedUntil } from './envelope-pages'
import { isSignInOver, isShutOut, keyFailure, type TeamFailure } from './failures'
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

export interface BackfillProject {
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
  scopes: BackfillProject[]
  budget?: { left: number }
  online?: () => boolean
  departing?: boolean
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
    reason: keyFailure(error),
    until: limitedUntil(error, input.now),
  }
}

async function projectFailure(
  input: Backfill,
  error: TeamHttpError,
  budget: { left: number },
): Promise<Failure> {
  // The server uses the same response for a frozen project and a team-wide restore.
  if (error.errorCode === 'restore_replay_mode') {
    if (budget.left === 0) return failed(input, error, true)
    budget.left--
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
  budget: { left: number },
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
  if (!p.ok) return projectFailure(input, p, budget)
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

type Progress = NonNullable<StoredTeamSecrets['projectBackfills']>[string]

interface Delivery {
  projectId: string
  state: State
  keys: Record<string, string>
  progress: Progress
  id: string
  recipient: string
  kem: Uint8Array
  minEpoch: number
  available: number[]
}

function clearSlot(progress: Progress, id: string, epoch: number) {
  const counts = progress.full?.[id]
  if (!counts) return
  delete counts[epoch]
  if (!Object.keys(counts).length) delete progress.full![id]
}

/** A persisted queue only tells us where to look. Derive grants again on both paths. */
function prepare(input: Backfill, own: string) {
  const { team, account, members, secrets } = input
  const projects: Delivery[][] = []
  let changed = false
  const seq = team.head![0]
  for (const { projectId, state, projectStates, keys, heldEpochs } of input.scopes) {
    if (!projectId || !projectStates || !state.head || !active(state, team, account)) continue
    const history = (secrets.projectBackfills ??= {})
    const progress: Progress = (history[projectId] ??= { through: -1, pending: {} })
    const { pending } = progress
    // A grant after enrollment already included this device.
    for (let i = progress.through + 1; !input.departing && i <= seq; i++) {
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
    const work: Delivery[] = []
    for (const [id, owed] of Object.entries(pending)) {
      const device = team.devices.get(id)
      const grant = device && state.members.get(device.account)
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
        delete progress.full?.[id]
        delete progress.split?.[id]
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
            owed.some(([from, to]) => e >= from && e <= to) &&
            (progress.full?.[id]?.[e] ?? 0) >= 3 === !!input.departing,
        )
        .sort((a, b) => b - a)
      if (available.length)
        work.push({
          projectId,
          state,
          keys,
          progress,
          id,
          recipient: device.account,
          kem: device.kem,
          minEpoch: grant.epoch,
          available,
        })
    }
    if (work.length) projects.push(work)
    else if (
      !input.departing &&
      Object.keys(pending).length &&
      Math.max(progress.retryAt ?? 0, progress.limitedUntil ?? 0) <= input.now()
    ) {
      // A member or their own envelopes may become available without a team commit.
      const previous = progress.retryAt
      retryRemaining(progress, input.now(), 600_000)
      changed ||= previous !== progress.retryAt
    }
  }
  // The cursor is a project id, not an index into a list that can change between passes.
  const start = projects.findIndex((work) => work[0]!.projectId === secrets.nextBackfillProject)
  if (start > 0) projects.push(...projects.splice(0, start))
  return { projects, changed }
}

export const backfillBudget = () => ({ left: 40 })

async function sendBatch(
  input: Backfill,
  job: Delivery,
  budget: { left: number },
): Promise<Failure | null> {
  const { projectId, state, keys, progress, id, recipient, kem, minEpoch, available } = job
  const split = progress.split?.[id]
  // A large batch can take more than one round to bisect. Do not start over on restart.
  const size = input.departing
    ? 1
    : split && split.first === available[0]
      ? split.size
      : BACKFILL_BATCH_MAX
  const batch = available.slice(0, size)
  const envelopes = await buildBackfillEnvelopesForDevice(
    state,
    bytesToUuid(hexToBytes(id)),
    kem,
    Object.fromEntries(batch.map((e) => [e, keys[e]!])),
    minEpoch,
  )
  if (input.online?.() === false) return { team: true, reason: { ok: false, code: 'network' } }
  budget.left -= 4
  const blocked = await stillCurrent(input, projectId, state, recipient, budget)
  if (blocked) return blocked
  if (input.online?.() === false) return { team: true, reason: { ok: false, code: 'network' } }
  budget.left--
  const sent = await input.http.postProjectEnvelopes(input.teamId, projectId, {
    senderDeviceId: input.sender,
    envelopes,
  })
  if (!sent.ok && sent.status === 409 && sent.errorCode === 'team_conflict') {
    // A conflict rolls back the whole batch. Only an isolated epoch counts as full.
    if (batch.length > 1) {
      const split = (progress.split ??= {})
      split[id] = { first: batch[0]!, size: Math.ceil(batch.length / 2) }
    } else {
      const epoch = available.shift()!
      if (!input.departing) {
        const counts = ((progress.full ??= {})[id] ??= {})
        counts[epoch] = (counts[epoch] ?? 0) + 1
        delete progress.split?.[id]
      }
    }
    return null
  }
  if (!sent.ok) return projectFailure(input, sent, budget)
  // A zero count means this account already filled the slots.
  if (
    !Number.isInteger(sent.data.stored) ||
    sent.data.stored < 0 ||
    sent.data.stored > batch.length
  ) {
    return { team: false, reason: { ok: false, code: 'service' } }
  }
  available.splice(0, batch.length)
  delete progress.split?.[id]
  for (const epoch of batch) clearSlot(progress, id, epoch)
  const { pending } = progress
  pending[id] = remaining(pending[id]!, batch.reverse())
  if (!pending[id]!.length) delete pending[id]
  return null
}

interface BackfillResult {
  projects: Record<string, Pick<Progress, 'pending' | 'retryAt' | 'page'>>
  retryAt?: number
  failure?: TeamFailure
  /** Only a confirmed departure can continue without a later sync. Never persist a grant. */
  nextRound?: () => Promise<BackfillResult>
}

/** Parked slots remain visible to the departure check but never drive a background retry. */
export function remainingBackfills(
  secrets: StoredTeamSecrets,
  failure?: TeamFailure,
): BackfillResult {
  const projects: BackfillResult['projects'] = {}
  let retryAt: number | undefined
  for (const [id, progress] of Object.entries(secrets.projectBackfills ?? {})) {
    const { page, pending } = progress
    if (!page && !Object.keys(pending).length) continue
    const when = page?.retryAt ?? progress.retryAt
    projects[id] = { pending, retryAt: when, page }
    if (when !== undefined) retryAt = Math.min(retryAt ?? Infinity, when)
  }
  return { projects, retryAt, failure }
}

function defer(progress: Progress, input: Backfill, job: Delivery, failure: Failure): void {
  progress.limitedUntil = failure.until
  // A different verified head can resolve a transient failure early, never a server limit.
  progress.retryHead = toBase64(job.state.head![1])
  progress.delay = Math.min(600_000, 2 * (progress.delay ?? 30_000))
  progress.retryAt = failure.until ?? input.now() + progress.delay
}

function retryRemaining(progress: Progress, now: number, wait = 60_000): void {
  delete progress.delay
  delete progress.retryHead
  delete progress.limitedUntil
  delete progress.retryAt
  for (const [id, ranges] of Object.entries(progress.pending)) {
    const counts = progress.full?.[id]
    for (const [from, to] of ranges) {
      for (let epoch = from; epoch <= to; epoch++) {
        if ((counts?.[epoch] ?? 0) < 3) {
          progress.retryAt = now + wait
          return
        }
      }
    }
  }
}

export async function backfillProjectKeys(input: Backfill): Promise<BackfillResult> {
  const { sender, team, account, members, secrets } = input
  const own = bytesToHex(uuidToBytes(sender))
  const source = team.devices.get(own)
  if (
    !source ||
    source.revoked ||
    source.kind > 2 ||
    source.account !== account ||
    !team.head ||
    !present(members, account)
  ) {
    return remainingBackfills(secrets, { ok: false, code: 'unauthorized' })
  }
  const { projects, changed } = prepare(input, own)
  // A crash or a shared refusal can leave later projects unvisited.
  let save = changed
  if (!input.departing)
    for (const jobs of projects) {
      const { progress } = jobs[0]!
      if (progress.retryAt === undefined || progress.retryAt <= input.now()) {
        progress.retryAt = input.now() + 60_000
        delete progress.retryHead
        save = true
      }
    }
  if (save) await input.save()
  return deliverRound(input, projects, input.budget ?? backfillBudget())
}

async function deliverRound(
  input: Backfill,
  projects: Delivery[][],
  budget: { left: number },
): Promise<BackfillResult> {
  const { secrets } = input
  let issue: TeamFailure | undefined
  // Reserve four uncached checks and one post. One batch per project per turn.
  while (projects.length && budget.left >= 5) {
    const work = projects.shift()!
    const job = work.shift()!
    const { progress } = job
    if ((progress.limitedUntil ?? 0) > input.now()) {
      if (input.departing) return remainingBackfills(secrets, { ok: false, code: 'rate_limited' })
      continue
    }
    if (
      !input.departing &&
      progress.retryHead === toBase64(job.state.head![1]) &&
      (progress.retryAt ?? 0) > input.now()
    )
      continue
    const failure = await sendBatch(input, job, budget)
    if (failure) {
      issue ??= failure.reason
      defer(progress, input, job, failure)
      // A refusal of a shared read applies to the rest of the team as well.
      if (failure.team && failure.until) {
        for (const work of projects) {
          const other = work[0]!.progress
          other.limitedUntil = Math.max(other.limitedUntil ?? 0, failure.until)
          other.retryAt = Math.max(other.retryAt ?? 0, other.limitedUntil)
        }
      }
    } else {
      if (!input.departing) retryRemaining(progress, input.now())
      if (job.available.length) work.push(job)
      if (work.length) projects.push(work)
    }
    if (!input.departing) secrets.nextBackfillProject = projects[0]?.[0]?.projectId
    await input.save()
    if (failure && (failure.team || input.departing))
      return remainingBackfills(secrets, failure.reason)
  }
  const result = remainingBackfills(secrets, issue)
  if (input.departing && projects.length)
    result.nextRound = () => deliverRound(input, projects, backfillBudget())
  return result
}
