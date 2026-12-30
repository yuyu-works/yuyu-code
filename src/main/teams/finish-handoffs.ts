import { bytesToHex } from '@noble/hashes/utils.js'
import { active, lead, manager as isTeamManager } from '@shared/team-crypto/chain'
import { toBase64, uuidToBytes, type TeamDetailSnapshot } from '@shared/teams'
import { TeamHttpClient, type WireMemberRecord } from './http'
import { isSignInOver, isShutOut, type TeamFailure } from './failures'
import type { SyncPass } from './manager'
import { backfillProjectKeys, remainingBackfills } from './project-backfill'
import { finishOwnDeviceBackfill } from './own-device-backfill'
import type { BackfillWatch } from './backfill-watch'

export interface KeyWork {
  failure?: TeamFailure
  retryAt?: number
}

function denied(failure?: TeamFailure): boolean {
  return failure?.code === 'reauth_required' || failure?.code === 'device_not_allowed'
}

/** Keep the earliest retry across scopes. The next sync reads the task list again. */
export function noteKeyFailure(
  work: KeyWork,
  failure: TeamFailure,
  secrets: NonNullable<SyncPass['secrets']>,
  now: number,
  projectId?: string,
): void {
  if (!work.failure || denied(failure)) work.failure = failure
  if (failure.code !== 'rate_limited' && failure.code !== 'network') return
  const limit = secrets.keyLimits?.['rekey/' + (projectId ?? 'team')]
  const due = limit && limit > now ? limit : now + 60_000
  work.retryAt = Math.min(work.retryAt ?? Infinity, due)
}

/** Run only after the verified chains and keys have been saved. A project-specific
 * hold must not affect a different project's recipients. */
export async function finishHandoffs(
  pass: SyncPass,
  detail: TeamDetailSnapshot,
  input: {
    watch: BackfillWatch
    budget: { left: number }
    now: () => number
    listed: boolean
    members?: WireMemberRecord[]
    locked: (projectId?: string) => boolean
    save: () => Promise<void>
    read: (scope: SyncPass['scopes'][number], id: string, version: number) => Promise<unknown>
  },
) {
  const { http, ctx, teamId, team: replay, secrets, localState, missing } = pass
  const { summary, projects, resources } = detail
  const { watch, now, listed, members, locked, save, read } = input
  const head = replay.state.head
  if (
    !secrets?.device ||
    !head ||
    summary.myDeviceStatus !== 'approved' ||
    summary.deviceNotAllowed ||
    denied(pass.keyWork.failure) ||
    summary.connection === 'signed-out' ||
    locked() ||
    localState.method4Confirmation ||
    missing.some((e) => isSignInOver(e) || isShutOut(e))
  ) {
    watch.forget(teamId)
    return
  }
  const account = bytesToHex(uuidToBytes(ctx.accountId))
  const canWrite =
    !pass.restoring && !summary.rekeyPending && pass.whole && !pass.checking.size && !!pass.tasks
  const held = projects.some(
    (p) =>
      p.myRole &&
      !locked(p.projectId) &&
      Object.keys(secrets.projectKeys[p.projectId] ?? {}).length,
  )
  const available = pass.scopes.filter(
    (s) =>
      s.projectId &&
      !s.state.recovering &&
      !locked(s.projectId) &&
      !localState.unconfirmedProjectLeaves?.includes(s.projectId),
  )
  // Receiving an envelope does not change the team head. Only wait for a verified,
  // readable project whose current key is still absent on this approved device.
  const awaitingKey =
    listed &&
    !pass.restoring &&
    available.some(
      (s) =>
        active(s.state, replay.state, account) &&
        !s.keys[String(s.state.epoch)] &&
        !s.heldEpochs?.has(s.state.epoch),
    )
  if (canWrite && secrets.teamBackfills && watch.online()) {
    const failure = await finishOwnDeviceBackfill(
      new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher),
      teamId,
      replay.state,
      account,
      secrets,
      now,
      save,
      () => watch.online(),
    )
    if (failure) {
      pass.keyWork.failure = failure
      if (denied(failure)) {
        watch.forget(teamId)
        return
      }
    }
  }
  const remaining = Object.values(secrets.teamBackfills ?? {})
  for (const job of remaining) {
    const due = job.retryAt > now() ? job.retryAt : now() + 60_000
    pass.keyWork.retryAt = Math.min(pass.keyWork.retryAt ?? Infinity, due)
  }
  const result =
    canWrite && listed && members && watch.online()
      ? await backfillProjectKeys({
          http: new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher),
          now,
          teamId,
          account,
          sender: secrets.device.deviceId,
          team: replay.state,
          commits: replay.verified,
          members,
          secrets,
          scopes: available,
          budget: input.budget,
          save,
          online: () => watch.online(),
        })
      : remainingBackfills(secrets)
  if (result.failure && (!pass.keyWork.failure || denied(result.failure)))
    pass.keyWork.failure = result.failure
  const refused = denied(result.failure)
  const retry = pass.keyWork.retryAt
  if (!refused && (held || awaitingKey || retry !== undefined || result.retryAt !== undefined)) {
    // A new project task can clear without advancing the team chain. Revisit it on the slow pass.
    const due = result.retryAt
    const retryAt =
      due !== undefined && due > now()
        ? due
        : due !== undefined ||
            summary.rekeyPending ||
            projects.some((p) => p.myRole && p.rekeyPending)
          ? now() + 600_000
          : undefined
    watch.track({
      awaitingKey,
      teamBackfill: remaining.length > 0,
      teamId,
      instanceId: ctx.instanceId,
      accountId: ctx.accountId,
      storageKey: ctx.storageKey,
      seq: head[0],
      hash: toBase64(head[1]),
      retryAt: retry === undefined ? retryAt : Math.min(retry, retryAt ?? Infinity),
    })
  } else watch.forget(teamId)
  if (!canWrite || pass.cutShort || refused || !watch.online()) return
  // A cached list can still be displayed when this pass could not verify it.
  const ready = new Set(
    pass.scopes
      .filter((s) => s.listsVerified && !s.state.recovering && !locked(s.projectId))
      .map((s) => s.projectId),
  )
  const confirmed = listed && !pass.behind && ready.has(undefined)
  const allVisible = confirmed && projects.every((p) => ready.has(p.projectId))
  for (const phase of ['controls', 'resources'] as const) {
    for (const scope of pass.scopes) {
      const { state, projectId, wraps } = scope
      if (locked(projectId) || state.recovering || state.epoch <= 1) continue
      if (projectId ? !lead(state, replay.state, account) : !isTeamManager(state, account)) continue
      const active =
        phase === 'resources' && (projectId ? confirmed && ready.has(projectId) : allVisible)
          ? resources.filter(
              (r) =>
                r.projectId === (projectId ?? null) &&
                !r.withdrawn &&
                r.activeProjectIds?.some((id) => (projectId ? id === projectId : ready.has(id))),
            )
          : []
      if (phase === 'resources' && !active.length) continue
      await wraps
        .rewrapPublished({
          http,
          teamId,
          projectId,
          state,
          team: replay.state,
          device: secrets.device,
          keys: scope.keys,
          teamStates: replay.statesBySeq,
          projectStates: scope.projectStates,
          phase,
          active,
          read: async (id, version) => {
            await read(scope, id, version)
          },
        })
        .catch(() => {
          // The next pass retries missing wraps independently of this successful sync.
        })
    }
  }
}
