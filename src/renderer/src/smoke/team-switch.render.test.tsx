import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot, TeamsSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { MainArea } from '@renderer/features/shell/main-area'
import { openTeam } from '@renderer/features/team/team-landing'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { applyTeamsSnapshot, syncAllTeams, useTeamsStore } from '@renderer/stores/teams'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/stores/git', async (original) => ({
  ...(await original<typeof import('@renderer/stores/git')>()),
  showProjects: vi.fn(),
}))

const { kettu } = window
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

function snapshot(activeTeamId: string, name = 'Robin'): TeamsSnapshot {
  const Harbor = detail('Harbor', name)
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

const api = {
  setActiveTeam: vi.fn<(id: string) => Promise<TeamsSnapshot>>(),
  syncAll: vi.fn<() => Promise<TeamsSnapshot>>(),
  syncTeam: vi.fn(),
  createInvite: vi.fn(),
  changeMemberRole: vi.fn(),
  removeOrSuspendMember: vi.fn(),
  setProjectMemberRole: vi.fn(),
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  vi.resetAllMocks()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id))
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams: api } })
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
})

afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
  useViewStore.setState(view)
  useAccountStore.setState(account)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

it('shows the selected team even when the previous members page is still open', () => {
  act(() => applyTeamsSnapshot(snapshot('Lotus')))
  expect(screen.queryByText('Robin')).toBeNull()
  expect(screen.getByText('Jade')).toBeTruthy()
  expect(api.syncTeam).not.toHaveBeenCalled()
})

it('hides the previous members immediately and retries a rate-limited read for the new team', async () => {
  const pending = Promise.withResolvers<TeamsSnapshot>()
  api.setActiveTeam.mockReturnValueOnce(pending.promise)
  api.syncTeam.mockResolvedValueOnce({ ok: false, code: 'rate_limited', retryAfterMs: 30000 })
  let opening: Promise<void>
  act(() => {
    opening = openTeam('Lotus')
  })
  expect(screen.queryByText('Robin')).toBeNull()
  expect(screen.getByText(/Loading Lotus/)).toBeTruthy()
  const missing = snapshot('Lotus')
  delete missing.byTeamId.Lotus
  await act(async () => {
    pending.resolve(missing)
    await opening
  })
  expect(screen.getByText(/Couldn’t load Lotus/)).toBeTruthy()
  expect(screen.queryByText('Robin')).toBeNull()
  expect(screen.getByText(/Too many requests.*30 seconds/)).toBeTruthy()
  expect(api.syncTeam).toHaveBeenCalledWith('server', 'Lotus')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await settle()
  expect(screen.getByText('Jade')).toBeTruthy()
})

it('ignores a late selection on a quick round trip, including a second visit to the same team', async () => {
  const first = Promise.withResolvers<TeamsSnapshot>()
  const second = Promise.withResolvers<TeamsSnapshot>()
  api.setActiveTeam.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await act(async () => {
    void openTeam('Lotus')
    void openTeam('Harbor')
    await openTeam('Lotus')
  })
  expect(screen.getByText('Jade')).toBeTruthy()
  await act(async () => {
    second.resolve(snapshot('Harbor'))
  })
  expect(screen.queryByText('Robin')).toBeNull()
  const old = snapshot('Lotus')
  old.byTeamId.Lotus = detail('Lotus', 'Outdated')
  await act(async () => {
    first.resolve(old)
  })
  expect(screen.getByText('Jade')).toBeTruthy()
  expect(screen.queryByText('Outdated')).toBeNull()
})

it('drops an older refresh even after returning to the original team', async () => {
  const stale = Promise.withResolvers<TeamsSnapshot>()
  api.syncAll.mockReturnValueOnce(stale.promise)
  await act(async () => {
    void syncAllTeams()
    await openTeam('Lotus')
    await openTeam('Harbor')
    stale.resolve(snapshot('Harbor', 'Stale'))
  })
  expect(screen.queryByText('Stale')).toBeNull()
  expect(screen.getByText('Robin')).toBeTruthy()
})

it('guards invitations and role changes before React commits the switch', async () => {
  const invite = screen.getByRole('button', { name: 'Create invite' })
  const role = screen.getByRole('button', { name: 'Make admin' })
  act(() => {
    applyTeamsSnapshot(snapshot('Lotus'))
    fireEvent.click(invite)
    fireEvent.click(role)
  })
  expect(api.createInvite).not.toHaveBeenCalled()
  expect(api.changeMemberRole).not.toHaveBeenCalled()
  api.changeMemberRole.mockResolvedValueOnce({ ok: true })
  fireEvent.click(screen.getByRole('button', { name: 'Make admin' }))
  await settle()
  expect(api.changeMemberRole).toHaveBeenCalledExactlyOnceWith('Lotus', 'member', 'admin')
})

it('does not remove a member with an old confirmation after switching away and back', async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await settle()
  const confirm = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })
  act(() => {
    applyTeamsSnapshot(snapshot('Lotus'))
    applyTeamsSnapshot(snapshot('Harbor'))
    fireEvent.click(confirm)
  })
  expect(api.removeOrSuspendMember).not.toHaveBeenCalled()
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('drops an old project and refuses its add button when the team changes', async () => {
  const snap = snapshot('Harbor')
  snap.byTeamId.Harbor!.projects = [
    {
      teamId: 'Harbor',
      projectId: 'coral',
      name: 'Coral',
      myRole: 'lead',
      lockState: { level: 'none' },
      code: 'coral',
      description: null,
      leadCount: 1,
      memberCount: 1,
      leaderless: false,
      empty: false,
      hasProjectRecovery: false,
      projectRecoveryCustodianId: null,
      projectRecoveryCustodianName: null,
      chainSeq: 1,
      keyEpoch: 1,
      rekeyPending: false,
      recovering: false,
      markedPublicationsCount: 0,
      repo: null,
      localBinding: null,
      activeResourcesCount: 0,
      members: [{ accountId: 'owner', displayName: 'Morgan', role: 'lead' }],
      pendingInvitees: ['member'],
      writesPaused: false,
    },
  ]
  act(() => {
    applyTeamsSnapshot(snap)
    useViewStore.setState({ main: { kind: 'team-project', teamId: 'Harbor', projectId: 'coral' } })
  })
  await settle()
  expect(screen.getByText(/Robin accepted the invitation/)).toBeTruthy()
  const add = screen
    .getAllByRole('button', { name: 'Add to project' })
    .find((b) => !b.hasAttribute('disabled'))
  act(() => {
    applyTeamsSnapshot(snapshot('Lotus'))
    fireEvent.click(add!)
  })
  expect(api.setProjectMemberRole).not.toHaveBeenCalled()
  expect(screen.queryByText(/Robin accepted/)).toBeNull()
  expect(screen.getByText('Jade')).toBeTruthy()
})

it('never lets a late failure replace the next team', async () => {
  const read = Promise.withResolvers<unknown>()
  const partial = snapshot('Lotus')
  partial.byTeamId.Lotus!.summary.connection = 'partial'
  api.setActiveTeam.mockResolvedValueOnce(partial)
  api.syncTeam.mockReturnValueOnce(read.promise)
  await act(async () => {
    void openTeam('Lotus')
  })
  expect(screen.getByText(/Loading Lotus/)).toBeTruthy()
  await act(async () => {
    await openTeam('Harbor')
    read.resolve({ ok: false, code: 'rate_limited' })
  })
  expect(screen.getByText('Robin')).toBeTruthy()
  expect(screen.queryByText(/Couldn’t load Lotus/)).toBeNull()
})

it('does not show a late refresh error in the new team', async () => {
  const old = Promise.withResolvers<TeamsSnapshot>()
  api.syncAll.mockReturnValueOnce(old.promise)
  await act(async () => {
    const refreshing = syncAllTeams()
    await openTeam('Lotus')
    old.reject(new Error('Harbor unavailable'))
    await refreshing
  })
  expect(useTeamsStore.getState().error).toBeNull()
  expect(screen.getByText('Jade')).toBeTruthy()
})

it('shows a failed team read even when the original page was the automatic landing page', async () => {
  const snap = snapshot('Harbor')
  delete snap.byTeamId.Lotus
  act(() => {
    applyTeamsSnapshot(snap)
    useViewStore.setState({ main: { kind: 'launch' } })
  })
  expect(screen.getByText('Robin')).toBeTruthy()
  api.setActiveTeam.mockResolvedValueOnce({ ...snap, activeTeamId: null })
  api.syncTeam.mockResolvedValueOnce({ ok: false, code: 'network' })
  await act(async () => {
    await openTeam('Lotus')
  })
  expect(screen.getByText(/Couldn’t load Lotus/)).toBeTruthy()
  expect(screen.queryByText('Robin')).toBeNull()
})

it('keeps the new refresh busy when the previous team finishes first', async () => {
  const old = Promise.withResolvers<TeamsSnapshot>()
  const fresh = Promise.withResolvers<TeamsSnapshot>()
  api.syncAll.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  await act(async () => {
    const earlier = syncAllTeams()
    await openTeam('Lotus')
    void syncAllTeams()
    old.resolve(snapshot('Harbor'))
    await earlier
  })
  expect(useTeamsStore.getState().syncing).toBe(true)
  await act(async () => {
    fresh.resolve(snapshot('Lotus'))
  })
  expect(useTeamsStore.getState().syncing).toBe(false)
})
