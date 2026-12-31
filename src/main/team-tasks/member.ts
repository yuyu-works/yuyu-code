import type { TeamTaskResult } from '@shared/teams'
import type { TeamAccount, TeamAccountContext, TeamManager } from '../teams/manager'
import { fail } from './failures'

interface Accounts {
  teams: Pick<TeamManager, 'snapshot'>
  listAccounts(): readonly TeamAccount[]
}

/** Capture the owner before either the task queue or the team queue can yield. */
export function taskMember(
  options: Accounts,
  { teamId, myAccountId }: { teamId: string; myAccountId?: string },
  purpose: 'signed-in' | 'local-stop' = 'signed-in',
): TeamTaskResult<TeamAccount> {
  const team = options.teams.snapshot().teams.find((t) => t.teamId === teamId)
  if (!team) return fail('not_found')
  const member = options.listAccounts().find((a) => a.instanceId === team.instanceId)
  // Expiry leaves an owner for a local stop. Signing out removes that owner altogether.
  if (!member || (member.access === 'signed-out' && purpose !== 'local-stop'))
    return fail('signed_out')
  // A window or a team snapshot may still show the previous member.
  if (team.myAccountId !== member.accountId || (myAccountId && myAccountId !== member.accountId)) {
    return fail('account_changed')
  }
  return { ok: true, data: { ...member } }
}

export function sameMember(a: TeamAccountContext, b: TeamAccountContext): boolean {
  return (
    a.instanceId === b.instanceId && a.storageKey === b.storageKey && a.accountId === b.accountId
  )
}

export function currentMember(options: Accounts, member: TeamAccount): boolean {
  return options.listAccounts().some((a) => a.access !== 'signed-out' && sameMember(member, a))
}
