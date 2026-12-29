import {
  canRestoreMember,
  type RestoreMemberInput,
  type TeamActionResult,
  type TeamDetailSnapshot,
  type TeamErrorCode,
} from '@shared/teams'
import type { InstanceManager } from '../instances'
import { mapHttpError } from './failures'
import { TeamHttpClient } from './http'
import type { TeamAccountContext, TeamManager } from './manager'

/** Runs inside onTeam. Restoring membership grants no device keys or project roles. */
export async function restoreMember(
  teams: Pick<TeamManager, 'snapshot' | 'syncTeam'>,
  instances: Pick<InstanceManager, 'teamAccounts' | 'resolveTeamTransport'>,
  input: RestoreMemberInput,
): Promise<TeamActionResult> {
  const { teamId, instanceId, myAccountId, accountId } = input
  const current = () => teams.snapshot().byTeamId[teamId]
  const before = current()
  const origin = before?.summary.instanceOrigin
  const matches = (account: TeamAccountContext) =>
    account.instanceId === instanceId &&
    account.accountId === myAccountId &&
    account.origin === origin

  function blocked(detail: TeamDetailSnapshot | undefined): TeamErrorCode | null {
    if (!detail) return 'not_found'
    const { summary, members } = detail
    const access = instances.teamAccounts().find(matches)?.access
    if (
      summary.teamId !== teamId ||
      summary.instanceId !== instanceId ||
      summary.myAccountId !== myAccountId ||
      summary.instanceOrigin !== origin ||
      (access !== 'open' && access !== 'away')
    ) {
      return 'unauthorized'
    }
    if (summary.deviceNotAllowed) return 'device_not_allowed'
    if (summary.restoreReplayMode || summary.missingInRestore) return 'restore_replay_mode'
    if (summary.rekeyPending) return 'rekey_pending'
    if (summary.lockState.level !== 'none') return 'scope_locked'
    if (access === 'away' || summary.connection !== 'online') return 'network'
    const member = members.find((m) => m.accountId === accountId)
    return member && canRestoreMember(summary, member) ? null : 'unauthorized'
  }

  const reason = blocked(before)
  if (reason) return { ok: false, code: reason }
  const ctx = await instances.resolveTeamTransport(instanceId)
  if (!ctx) return { ok: false, code: 'network' }
  if (!matches(ctx)) return { ok: false, code: 'unauthorized' }
  // An account can change while credentials are being renewed, even in the team's queue.
  const changed = blocked(current())
  if (changed) return { ok: false, code: changed }

  const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
  const result = await http.patchMember(teamId, accountId, { status: 'active' })
  if (!result.ok) return mapHttpError(result)
  const saved = result.data
  if (saved.accountId !== accountId || saved.status !== 'active' || saved.role !== 'member') {
    return { ok: false, code: 'service' }
  }
  await teams.syncTeam(instanceId, teamId)
  return { ok: true, data: undefined }
}
