import type { AccountStatus } from '@shared/account'
import { HOSTED_TEAMS, TEAM_INSTANCES } from '@shared/yuyu/features'
import { useAccountStore } from './account'
import { initTeams, resetTeams } from './teams'
import type { MainView } from './view'

function grant(status: AccountStatus | null) {
  return HOSTED_TEAMS && status?.state === 'signed-in' ? status.canCreateTeam : undefined
}

export function useHostedTeams() {
  return useAccountStore((state) => grant(state.status))
}

export function followHostedTeams() {
  let accountId: string | undefined
  const follow = ({ status }: ReturnType<typeof useAccountStore.getState>) => {
    const id =
      grant(status) !== undefined && status?.state === 'signed-in' ? status.account.id : undefined
    if (accountId === id) return
    accountId = id
    resetTeams(id)
    if (id) void initTeams()
  }
  follow(useAccountStore.getState())
  return useAccountStore.subscribe(follow)
}

/** Back navigation cannot re-open a workspace or a creation form after a grant changes. */
export function allowedTeamView(view: MainView, access: boolean | undefined): MainView {
  if (TEAM_INSTANCES || !view.kind.startsWith('team-')) return view
  if (view.kind === 'team-invite' && HOSTED_TEAMS && view.initialLink) return view
  if (
    access === undefined ||
    (view.kind === 'team-create' && !access) ||
    view.kind === 'team-server-add' ||
    view.kind === 'team-server-info' ||
    view.kind === 'team-tasks'
  )
    return { kind: 'launch' }
  return view
}
