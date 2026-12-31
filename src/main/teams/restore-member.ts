import {
  canRestoreMember,
  type RestoreMemberInput,
  type RestoreMemberResult,
  type TeamDetailSnapshot,
  type TeamErrorCode,
} from '@shared/teams'
import type { InstanceManager } from '../instances'
import { mapHttpError } from './failures'
import { TeamHttpClient } from './http'
import type { TeamAccountContext, TeamManager } from './manager'
import { needsUpdate } from './update-required'
import { sameAccount } from './sync-scope'

/** Runs inside onTeam. Restoring membership grants no device keys or project roles. */
export async function restoreMember(
  teams: Pick<TeamManager, 'snapshot' | 'syncTeam' | 'captureSync' | 'noteRestorePending'> &
    Partial<Pick<TeamManager, 'updates'>>,
  instances: Pick<InstanceManager, 'teamAccounts' | 'resolveTeamTransport'>,
  input: RestoreMemberInput,
): Promise<RestoreMemberResult> {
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
    if (summary.updateRequired) return 'client_upgrade_required'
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
  const account = instances.teamAccounts().find(matches)
  if (!account) return { ok: false, code: 'unauthorized' }
  const scope = teams.captureSync(account)
  const currentLogin = teams.updates?.currentLogin(account)
  const ctx = await instances.resolveTeamTransport(instanceId)
  if (!ctx) return { ok: false, code: 'network' }
  if (!scope.current() || !sameAccount(ctx, scope.account)) {
    return { ok: false, code: 'unauthorized' }
  }
  // An account can change while credentials are being renewed, even in the team's queue.
  const changed = blocked(current())
  if (changed) return { ok: false, code: changed }

  const http = new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher)
  const result = await http.patchMember(teamId, accountId, { status: 'active' })
  if (!result.ok) {
    if (needsUpdate(result) && currentLogin?.() && scope.current()) {
      teams.updates?.require(instanceId, teamId)
    }
    return mapHttpError(result)
  }
  const saved = result.data
  if (saved.accountId !== accountId || saved.status !== 'active' || saved.role !== 'member') {
    return { ok: false, code: 'service' }
  }
  // The server has committed. A missing refresh must not prompt a second PATCH.
  const pending = { ok: true, data: { refreshPending: true } } as const
  if (!scope.current()) return pending
  const refreshed = await teams
    .syncTeam(instanceId, teamId, undefined, undefined, scope)
    .catch(() => null)
  if (!scope.current()) return pending
  const row =
    refreshed?.ok &&
    refreshed.data.summary.membersCurrent &&
    refreshed.data.members.find((m) => m.accountId === accountId)
  if (row && row.status !== 'suspended') return { ok: true, data: undefined }
  teams.noteRestorePending(scope, teamId, accountId)
  return pending
}
