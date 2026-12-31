import type { State } from '@shared/team-crypto/chain'
import type { Verified } from '@shared/team-crypto/local'
import { bytesToHex } from '@noble/hashes/utils.js'
import { uuidToBytes } from '@shared/teams'
import { readProjectKeys } from './envelope-pages'
import { keyFailure, type TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpError } from './http'
import { backfillProjectKeys, type BackfillProject } from './project-backfill'
import type { LocalTeam, TeamTransportContext } from './manager'

interface Scope {
  failed: TeamHttpError | null
  team?: { state: State; verified: Verified[] }
  project?: {
    state: State
    statesBySeq: Map<number, State>
    keyCheckByEpoch: Map<number, Uint8Array>
    effective: { pauseWrites: boolean } | null
  }
}

/** Only the last, confirmed operation checks parked slots. No new queue is built here. */
export async function retryParked(
  ctx: TeamTransportContext,
  http: TeamHttpClient,
  teamId: string,
  local: LocalTeam,
  onlyProject: string | null,
  now: () => number,
  locked: (id: string) => boolean,
  pull: (id: string) => Promise<Scope>,
  save: () => Promise<void>,
): Promise<TeamFailure | undefined> {
  const { secrets, localState } = local
  if (!secrets?.device || !secrets.projectBackfills) return
  const { device } = secrets
  const ids = Object.entries(secrets.projectBackfills).filter(
    ([id, entry]) =>
      (!onlyProject || onlyProject === id) &&
      Object.values(entry.full ?? {}).some((counts) => Object.values(counts).some((n) => n >= 3)),
  )
  if (!ids.length) return
  if (secrets.recoveryRekeys) return { ok: false, code: 'rekey_pending' }
  const roster = await http.listMembers(teamId)
  if (!roster.ok) return keyFailure(roster)
  const scopes: BackfillProject[] = []
  let current: Scope['team']
  for (const [projectId, entry] of ids) {
    if (localState.unconfirmedProjectLeaves?.includes(projectId)) continue
    if (locked(projectId) || localState.method4Confirmation)
      return { ok: false, code: 'scope_locked' }
    if (Math.max(entry.limitedUntil ?? 0, entry.page?.retryAt ?? 0) > now())
      return { ok: false, code: 'rate_limited' }
    const { team, project, failed } = await pull(projectId)
    if (failed) return keyFailure(failed)
    if (!team || !project || locked(projectId)) return { ok: false, code: 'scope_locked' }
    if (project.state.recovering || project.effective?.pauseWrites)
      return { ok: false, code: 'rekey_pending' }
    const keys = secrets.projectKeys[projectId]
    if (!keys) continue
    const missing: TeamHttpError[] = []
    const heldEpochs = await readProjectKeys({
      device,
      team: team.state,
      project,
      projectId,
      secrets,
      keys,
      missing,
      now,
      read: (from) => http.getProjectEnvelopes(teamId, projectId, device.deviceId, from),
    })
    if (missing.length) {
      await save()
      return keyFailure(missing[0]!)
    }
    current = team
    scopes.push({
      projectId,
      state: project.state,
      projectStates: project.statesBySeq,
      heldEpochs,
      keys,
    })
  }
  if (!current) return
  // One queue for the team. Each batch still rechecks both heads and the current grants.
  let result = await backfillProjectKeys({
    teamId,
    team: current.state,
    commits: current.verified,
    sender: device.deviceId,
    account: bytesToHex(uuidToBytes(ctx.accountId)),
    members: roster.data.members,
    http,
    secrets,
    scopes,
    now,
    save,
    departing: true,
  })
  while (result.nextRound) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    result = await result.nextRound()
  }
  return result.failure
}
