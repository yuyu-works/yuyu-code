import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot, TeamsSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { MainArea } from '@renderer/features/shell/main-area'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { applyTeamsSnapshot, useTeamsStore } from '@renderer/stores/teams'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/stores/git', async (original) => ({
  ...(await original<typeof import('@renderer/stores/git')>()),
  showProjects: vi.fn(),
}))

const initial = useTeamsStore.getState()
const account = useAccountStore.getState()
const view = useViewStore.getState()

function detail(teamId: string, displayName: string) {
  return {
    summary: {
      teamId,
      name: teamId,
      instanceId: 'server',
      myAccountId: 'owner',
      myRole: 'owner',
      myDeviceStatus: 'approved',
      membersCurrent: true,
      connection: 'online',
      lockState: { level: 'none' },
      deviceResetNotices: [],
      method4Confirmation: null,
    },
    members: [{ accountId: 'member', displayName, role: 'member', status: 'active' }],
    enrollmentRequests: [],
    projects: [],
    resources: [],
    postRemovalChecklists: [],
    invites: [],
  } as unknown as TeamDetailSnapshot
}

function snapshot(activeTeamId: string): TeamsSnapshot {
  const Harbor = detail('Harbor', 'Robin')
  const Lotus = detail('Lotus', 'Jade')
  return {
    activeTeamId,
    teams: [Harbor.summary, Lotus.summary],
    byTeamId: { Harbor, Lotus },
    teamLists: {},
    keyringAvailable: true,
    isWebShrinkOnly: false,
  }
}

afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
  useViewStore.setState(view)
  useAccountStore.setState(account)
})

it('shows the selected team even when the previous members page is still open', async () => {
  await applyLanguage('en')
  seedStores()
  useAccountStore.setState({
    status: { state: 'signed-in', account: { id: 'owner' }, canCreateTeam: true } as never,
  })
  useTeamsStore.setState({ loaded: true, snapshot: snapshot('Harbor') })
  useViewStore.setState({ main: { kind: 'team-members', teamId: 'Harbor' } })
  render(
    <TooltipProvider>
      <MainArea />
    </TooltipProvider>,
  )
  await settle()
  expect(screen.getByText('Robin')).toBeTruthy()

  act(() => applyTeamsSnapshot(snapshot('Lotus')))
  expect(screen.queryByText('Robin')).toBeNull()
  expect(screen.getByText('Jade')).toBeTruthy()
})
