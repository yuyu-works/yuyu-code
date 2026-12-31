import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { active, type State } from '@shared/team-crypto/chain'
import type { Head } from '@shared/team-crypto/suite'
import {
  buildTeamRemoveMemberCommit,
  buildTeamRevokeDeviceCommit,
  buildPureRotationCommit,
  buildProjectAutoRekeyCommit,
  bytesToUuid,
  fromBase64,
  toBase64,
  uuidToBytes,
  type BuiltRotatedCommitResult,
} from '@shared/teams'
import { limitedUntil } from './envelope-pages'
import { keyFailure, type TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpError, WireRekeyTask } from './http'
import type { TeamTransportContext } from './manager'
import type { StoredTeamSecrets, StoredTeamState } from './storage'
import { toSigningDevice, encodeEnvelopeJson, envelopeMapToWire } from './team-signing'

type TaskResult = 'none' | 'done' | TeamFailure
type Operation = 'rotate' | 'rekey' | 'revoke'

interface Support {
  now(): number
  jitter: number
  save(ctx: TeamTransportContext, teamId: string, secrets: StoredTeamSecrets): Promise<void>
  alarm(
    ctx: TeamTransportContext,
    teamId: string,
    state: StoredTeamState,
    reason: string,
    message: string,
    projectId?: string,
    head?: Head,
  ): Promise<void>
  protocol(err: unknown): TeamFailure
}

/** These operations share a route, but not the server's quotas. The encrypted vault
 * already separates accounts, instances and teams. Never infer a task from a limit. */
export class KeyChanges {
  constructor(private readonly support: Support) {}

  waiting(
    secrets: StoredTeamSecrets,
    operation: Operation,
    projectId?: string | null,
  ): TeamFailure | undefined {
    const until = secrets.keyLimits?.[operation + '/' + (projectId ?? 'team')]
    const now = this.support.now()
    if (until && until > now) return { ok: false, code: 'rate_limited', retryAfterMs: until - now }
  }

  async refused(
    ctx: TeamTransportContext,
    teamId: string,
    secrets: StoredTeamSecrets,
    operation: Operation,
    err: TeamHttpError,
    projectId?: string | null,
  ): Promise<TeamFailure> {
    const until = limitedUntil(err, this.support.now)
    if (until && err.errorCode === 'rate_limited') {
      const limits = (secrets.keyLimits ??= {})
      limits[operation + '/' + (projectId ?? 'team')] = until
      await this.support.save(ctx, teamId, secrets)
    }
    return keyFailure(err)
  }

  private async pause() {
    if (this.support.jitter > 0)
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.floor(Math.random() * this.support.jitter)),
      )
  }
  /**
   * Executes pending shrink-only `team_rekey` tasks automatically after strict safety checks.
   * Refuses and raises a security alarm if any task attempts to remove the owner, revoke an owner
   * device, revoke a recovery identity, or perform an unauthorized action.
   */
  async team(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    teamState: State,
    secrets: StoredTeamSecrets,
    localState: StoredTeamState,
    tasks: readonly WireRekeyTask[],
  ): Promise<TaskResult> {
    const teamTasks = tasks.filter((t) => !t.projectId)
    if (teamTasks.length === 0) return 'none'
    if (!secrets.device) return { ok: false, code: 'unauthorized' }
    const wait = this.waiting(secrets, 'rekey')
    if (wait) return wait

    const ownerUuid = bytesToUuid(hexToBytes(teamState.owner))
    for (const task of teamTasks) {
      if (
        (task.reason === 'member_removed' ||
          task.reason === 'member_suspended' ||
          task.reason === 'account_disabled' ||
          task.reason === 'account_erased') &&
        task.targetAccountId === ownerUuid
      ) {
        await this.support.alarm(
          ctx,
          teamId,
          localState,
          'commit_forbidden',
          'Refused unsafe key update targeting the team owner.',
          undefined,
          teamState.head,
        )
        return { ok: false, code: 'rekey_pending' }
      }
      if (task.reason === 'device_revoked' && task.targetDeviceId) {
        const dev = teamState.devices.get(bytesToHex(uuidToBytes(task.targetDeviceId)))
        if (dev && (dev.kind >= 3 || dev.account === teamState.owner)) {
          await this.support.alarm(
            ctx,
            teamId,
            localState,
            'commit_forbidden',
            'Refused unsafe key update targeting a protected device.',
            undefined,
            teamState.head,
          )
          return { ok: false, code: 'rekey_pending' }
        }
      }
    }

    await this.pause()

    const signing = toSigningDevice(secrets.device)
    try {
      const first = teamTasks[0]!
      const anchors = (first.projectAnchors ?? []).map((a) => ({
        projectId: a.projectId,
        head: [a.seq, fromBase64(a.hash)] as Head,
      }))

      let built: BuiltRotatedCommitResult
      if (
        (first.reason === 'member_removed' ||
          first.reason === 'member_suspended' ||
          first.reason === 'account_disabled' ||
          first.reason === 'account_erased') &&
        first.targetAccountId
      ) {
        const reasonMap = {
          member_removed: 'removed',
          member_suspended: 'suspended',
          account_disabled: 'disabled',
          account_erased: 'erased',
        } as const
        built = await buildTeamRemoveMemberCommit({
          state: teamState,
          signer: signing,
          accountId: first.targetAccountId,
          reason: reasonMap[first.reason],
          eventIds: [first.id],
          anchors,
        })
      } else if (first.reason === 'device_revoked' && first.targetDeviceId) {
        built = await buildTeamRevokeDeviceCommit({
          state: teamState,
          signer: signing,
          deviceId: first.targetDeviceId,
          reason: 1,
          eventIds: [first.id],
          anchors,
        })
      } else if (first.reason === 'wrap_limit' || first.reason === 'restore') {
        built = await buildPureRotationCommit({
          state: teamState,
          signer: signing,
          eventIds: [first.id],
        })
      } else return { ok: false, code: 'rekey_pending' }

      const res = await http.appendTeamChain(teamId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return this.refused(ctx, teamId, secrets, 'rekey', res)
      secrets.teamKeys[String(built.nextState.epoch)] = toBase64(built.epochKey)
      await this.support.save(ctx, teamId, secrets)
      return 'done'
    } catch (err) {
      return this.support.protocol(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }

  /**
   * Executes pending project-scoped `team_rekey` tasks automatically:
   * removes departed/revoked project members (`op 23`), revokes orphaned kind-4 custodian (`op 25`),
   * and rotates PK (`op 27`) carrying field 10 (`eventIds`).
   */
  async project(
    ctx: TeamTransportContext,
    http: TeamHttpClient,
    teamId: string,
    projectId: string,
    teamState: State,
    projState: State,
    secrets: StoredTeamSecrets,
    tasks: readonly WireRekeyTask[],
  ): Promise<TaskResult> {
    const projTasks = tasks.filter((t) => t.projectId === projectId)
    if (projTasks.length === 0) return 'none'
    if (!secrets.device) return { ok: false, code: 'unauthorized' }
    if (projState.recovering) return { ok: false, code: 'rekey_pending' }
    const wait = this.waiting(secrets, 'rekey', projectId)
    if (wait) return wait
    const myAccountHex = bytesToHex(uuidToBytes(ctx.accountId))
    if (!active(projState, teamState, myAccountHex)) return { ok: false, code: 'unauthorized' }

    const removals: Array<{
      accountId: string
      reason: 'lead-revoked' | 'team-removed' | 'disabled' | 'erased'
    }> = []
    const eventIds: string[] = []
    for (const task of projTasks) {
      // A commit holds 64 steps, and revoking the recovery device and rotating take two of them.
      if (eventIds.length >= 62) break
      if (
        task.reason === 'project_member_removed' ||
        task.reason === 'member_removed' ||
        task.reason === 'member_suspended' ||
        task.reason === 'account_disabled' ||
        task.reason === 'account_erased'
      ) {
        if (!task.targetAccountId) continue
        const targetHex = bytesToHex(uuidToBytes(task.targetAccountId))
        if (targetHex === myAccountHex) continue
        const mapped =
          task.reason === 'project_member_removed'
            ? 'lead-revoked'
            : task.reason === 'account_disabled'
              ? 'disabled'
              : task.reason === 'account_erased'
                ? 'erased'
                : 'team-removed'
        if (projState.members.has(targetHex)) {
          removals.push({ accountId: task.targetAccountId, reason: mapped })
        }
        eventIds.push(task.id)
      } else if (
        task.reason === 'device_revoked' ||
        task.reason === 'company_key_rotated' ||
        task.reason === 'wrap_limit' ||
        task.reason === 'restore'
      ) {
        eventIds.push(task.id)
      }
    }
    if (eventIds.length === 0) return { ok: false, code: 'rekey_pending' }

    await this.pause()

    const signing = toSigningDevice(secrets.device)
    try {
      const built = await buildProjectAutoRekeyCommit({
        projectState: projState,
        teamState,
        signer: signing,
        removals,
        eventIds,
      })
      const res = await http.appendProjectChain(teamId, projectId, {
        commit: encodeEnvelopeJson(built),
        envelopes: envelopeMapToWire(built.envelopes),
      })
      if (!res.ok) return this.refused(ctx, teamId, secrets, 'rekey', res, projectId)
      secrets.projectKeys[projectId] = {
        ...(secrets.projectKeys[projectId] ?? {}),
        [String(built.nextState.epoch)]: toBase64(built.epochKey),
      }
      await this.support.save(ctx, teamId, secrets)
      return 'done'
    } catch (err) {
      return this.support.protocol(err)
    } finally {
      signing.seed.fill(0)
      signing.secret.fill(0)
    }
  }
}
