import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot, TeamsSnapshot, TeamSummary } from '@shared/teams'
import * as toasts from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { HostSwitcher } from '@renderer/features/account/host-switcher'
import { MainArea } from '@renderer/features/shell/main-area'
import { SidebarList } from '@renderer/features/sidebar/app-sidebar'
import { useSidebarNav } from '@renderer/features/sidebar/sidebar-nav'
import { back, canShow, forward, goToPlace, historyPlaces } from '@renderer/app/history'
import { openServer, openTeam } from '@renderer/features/team/team-landing'
import TeamInvitePage from '@renderer/features/team/invite-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useSessionsStore } from '@renderer/stores/sessions'
import { applyTeamsSnapshot, initTeams, resetTeams, useTeamsStore } from '@renderer/stores/teams'
import {
  openNewSession,
  openSession,
  openSettings,
  openTeamMembers,
  useViewStore,
} from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/stores/git', async (original) => ({
  ...(await original<typeof import('@renderer/stores/git')>()),
  showProjects: vi.fn(),
}))

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
}))

const { kettu } = window
const initial = useTeamsStore.getState()
const account = useAccountStore.getState()
const view = useViewStore.getState()

function detail(teamId: string, displayName: string, own: Partial<TeamSummary> = {}) {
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
      ...own,
    },
    members:
      own.syncedAt === null
        ? []
        : [{ accountId: 'member', displayName, role: 'member', status: 'active' }],
    enrollmentRequests: [],
    projects: [],
    resources: [],
    postRemovalChecklists: [],
    invites: [],
    devices: [],
    transferAccepts: [],
    rekeyTasks: [],
  } as unknown as TeamDetailSnapshot
}

/** What main shows of a team that it could not read even once. */
const UNREAD = {
  connection: 'offline',
  syncedAt: null,
  myDeviceStatus: 'pending-enroll',
} as const

function snapshot(activeTeamId: string | null, lotus: Partial<TeamSummary> = {}): TeamsSnapshot {
  const Harbor = detail('Harbor', 'Robin')
  const Lotus = detail('Lotus', 'Jade', lotus)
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
  onChanged: vi.fn(),
  snapshot: vi.fn<() => Promise<TeamsSnapshot>>(),
  setActiveTeam: vi.fn<(id: string | null) => Promise<TeamsSnapshot>>(),
  syncAll: vi.fn<() => Promise<TeamsSnapshot>>(),
  syncTeam: vi.fn(),
  previewInviteWithChain: vi.fn(),
  joinAndEnrollFromInvite: vi.fn(),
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
  applyTeamsSnapshot(snapshot('Harbor'))
  useViewStore.setState({
    main: { kind: 'team-members', teamId: 'Harbor' },
    history: { back: [], forward: [] },
  })
})

afterEach(() => {
  cleanup()
  // Without an account, every later snapshot would be dropped as a signed-out one.
  resetTeams('owner')
  vi.restoreAllMocks()
  useTeamsStore.setState(initial)
  useViewStore.setState(view)
  useAccountStore.setState(account)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

async function open() {
  render(
    <TooltipProvider>
      <MainArea />
    </TooltipProvider>,
  )
  await settle()
  expect(screen.getByText('Robin')).toBeTruthy()
}

it('shows the selected team even when the previous members page is still open', async () => {
  await open()
  act(() => applyTeamsSnapshot(snapshot('Lotus')))
  expect(screen.queryByText('Robin')).toBeNull()
  expect(screen.getByText('Jade')).toBeTruthy()
})

it.each(['saved as unread', 'not known to main'])(
  'shows a team %s by name while it is read, then why it was not, and reads it again',
  async (how) => {
    await open()
    const unread = (id: string | null) => {
      const snap = snapshot(id, UNREAD)
      if (how === 'not known to main') {
        delete snap.byTeamId.Lotus
        snap.activeTeamId = null
      }
      return snap
    }
    const read = Promise.withResolvers<unknown>()
    api.setActiveTeam.mockImplementation(async (id) => unread(id))
    api.syncTeam.mockReturnValueOnce(read.promise)
    await act(async () => void openTeam('Lotus'))
    await settle()
    expect(screen.queryByText('Robin')).toBeNull()
    expect(screen.getByText('Lotus')).toBeTruthy()
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(api.syncTeam).toHaveBeenCalledExactlyOnceWith('server', 'Lotus')

    await act(async () => read.resolve({ ok: false, code: 'rate_limited', retryAfterMs: 30_000 }))
    await settle()
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(screen.getByText('Lotus')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/Too many requests/)

    api.syncTeam.mockResolvedValueOnce({ ok: true, data: snapshot('Lotus').byTeamId.Lotus })
    api.setActiveTeam.mockImplementation(async (id) => snapshot(id))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(useTeamsStore.getState().opening).toBeNull()
    expect(useTeamsStore.getState().snapshot?.activeTeamId).toBe('Lotus')
  },
)

it('drops the failure once the team is read in the background', async () => {
  await open()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id, UNREAD))
  api.syncTeam.mockResolvedValueOnce({ ok: false, code: 'network' })
  await act(() => openTeam('Lotus'))
  await settle()
  expect(screen.getByRole('alert')).toBeTruthy()
  // A list of teams that still has nothing of this one changes neither the choice nor the page.
  act(() => applyTeamsSnapshot(snapshot('Lotus', UNREAD)))
  expect(screen.getByRole('alert')).toBeTruthy()
  act(() => applyTeamsSnapshot(snapshot('Lotus')))
  expect(useTeamsStore.getState().opening).toBeNull()
  expect(screen.queryByText(/Couldn’t reach the server/)).toBeNull()
})

it.each([
  ['network', 'Couldn’t reach the server. Check your connection and try again.'],
  ['service', 'Couldn’t read this just now.'],
])('says once why a team was not read (%s)', async (code, text) => {
  await open()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id, UNREAD))
  api.syncTeam.mockResolvedValueOnce({ ok: false, code })
  await act(() => openTeam('Lotus'))
  await settle()
  expect(screen.getByRole('alert').textContent).toBe(`${text}Try again`)
})

function TeamSidebar() {
  const { nav } = useSidebarNav()
  return (
    <TooltipProvider>
      <HostSwitcher />
      <nav>
        {nav?.map(({ label, end }) => (
          <div key={label}>
            {label}
            {end}
          </div>
        ))}
      </nav>
      <SidebarList />
    </TooltipProvider>
  )
}

it('asks for approval in the sidebar only once the team was read', async () => {
  const APPROVAL = 'Projects show here after this computer is approved'
  const own = { instanceName: 'Server', projectCount: 0, pendingApprovalsCount: 2 }
  const unread = { ...UNREAD, ...own }
  const read = Promise.withResolvers<unknown>()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id, unread))
  api.syncTeam.mockReturnValueOnce(read.promise)
  // The sidebar asks the host for more than the team pages do.
  const value = Object.create(kettu, { teams: { value: api } })
  Object.defineProperty(window, 'kettu', { configurable: true, value })
  const { container } = render(<TeamSidebar />)
  const note = () => container.querySelector('.ui-as-side__empty')?.textContent
  const top = () => container.querySelector('.kettu-host-switcher__note')?.textContent
  const counts = () => container.querySelector('nav')?.textContent?.match(/\d+/g) ?? []

  await act(async () => void openTeam('Lotus'))
  await settle()
  expect(note()).toBe('Loading…')
  expect(top()).toBe('Server')
  expect(counts()).toEqual([])

  await act(async () => read.resolve({ ok: false, code: 'network' }))
  await settle()
  expect(note()).toBe('Couldn’t read this just now.')
  expect(top()).toBe('Offline')
  expect(counts()).toEqual([])

  act(() =>
    applyTeamsSnapshot(
      snapshot('Lotus', { ...own, connection: 'online', myDeviceStatus: 'pending-enroll' }),
    ),
  )
  await settle()
  expect(useTeamsStore.getState().opening).toBeNull()
  expect(note()).toBe(APPROVAL)
  expect(top()).not.toBe('Offline')
  expect(counts().length).toBe(2)
})

it.each([
  ['saved content', { connection: 'offline', syncedAt: 1 }],
  ['a request waiting for approval', { ...UNREAD, myDeviceStatus: 'waiting-approval' }],
] as const)('opens a team with %s as usual while its server is away', async (_, own) => {
  await open()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id, own))
  await act(() => openTeam('Lotus'))
  await settle()
  expect(useTeamsStore.getState()).toMatchObject({
    opening: null,
    snapshot: { activeTeamId: 'Lotus' },
  })
  expect(useViewStore.getState().main).toMatchObject({ teamId: 'Lotus' })
  expect(api.syncTeam).not.toHaveBeenCalled()
})

it('stays where it is and says so when the team could not be selected', async () => {
  const toast = vi.spyOn(toasts, 'toast').mockImplementation(() => {})
  await open()
  api.setActiveTeam.mockRejectedValueOnce(new Error('closed'))
  await act(() => openTeam('Lotus'))
  expect(screen.getByText('Robin')).toBeTruthy()
  expect(useViewStore.getState().main).toEqual({ kind: 'team-members', teamId: 'Harbor' })
  expect(toast.mock.calls.map(([text]) => text)).toEqual(['Couldn’t open Lotus. Try again.'])
})

it.each(['cannot be selected', 'was not read yet'])(
  'accepts an invitation to a team that %s',
  async (how) => {
    const toast = vi.spyOn(toasts, 'toast').mockImplementation(() => {})
    const page = { kind: 'team-invite' as const }
    useViewStore.setState({ main: page })
    api.previewInviteWithChain.mockResolvedValue({
      ok: true,
      data: {
        instanceId: 'server',
        instanceName: 'Server',
        origin: 'https://team.example',
        teamId: 'Reef',
        teamName: 'Reef',
        inviterId: 'member',
        inviterName: 'Robin',
        projectId: null,
        projectCode: null,
        recoveryMode: 'members-only',
        companyRecoveryFingerprint: null,
        method: 3,
        anchorVerified: true,
        expiresAt: '2099-01-01T00:00:00Z',
      },
    })
    api.joinAndEnrollFromInvite.mockResolvedValue({
      ok: true,
      data: { teamId: 'Reef', status: 'pending', requestId: 'request' },
    })
    api.syncAll.mockResolvedValue(snapshot(null))
    api.syncTeam.mockResolvedValue({ ok: false, code: 'rate_limited' })
    if (how === 'cannot be selected') api.setActiveTeam.mockRejectedValue(new Error('closed'))
    else api.setActiveTeam.mockResolvedValue(snapshot(null))
    render(
      <TooltipProvider>
        <TeamInvitePage />
      </TooltipProvider>,
    )
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'token.3.1.hash' },
    })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Join team' }))
    await settle()
    if (how === 'cannot be selected') {
      expect(useViewStore.getState().main).toBe(page)
      expect(toast).toHaveBeenCalledOnce()
    } else {
      expect(useViewStore.getState().main).toEqual({ kind: 'team-devices', teamId: 'Reef' })
      expect(useTeamsStore.getState().opening).toMatchObject({
        name: 'Reef',
        failure: { code: 'rate_limited' },
      })
    }
  },
)

const shownTeam = () => {
  const { main } = useViewStore.getState()
  return [
    'teamId' in main && main.teamId,
    useTeamsStore.getState().snapshot?.activeTeamId,
    screen.queryByText('Robin') ? 'Robin' : screen.queryByText('Jade') ? 'Jade' : null,
  ]
}
const HARBOR = ['Harbor', 'Harbor', 'Robin']
const LOTUS = ['Lotus', 'Lotus', 'Jade']

it('selects the team again with its page on Back, Forward and in the history', async () => {
  await open()
  await act(() => openTeam('Lotus'))
  await settle()
  expect(shownTeam()).toEqual(LOTUS)
  act(back)
  expect(shownTeam()).toEqual(HARBOR)
  await settle()
  expect(shownTeam()).toEqual(HARBOR)
  act(forward)
  await settle()
  expect(shownTeam()).toEqual(LOTUS)
  const [step] = historyPlaces(useViewStore.getState().history, 'back')
  act(() => goToPlace('back', step!))
  await settle()
  expect(shownTeam()).toEqual(HARBOR)
  expect(api.setActiveTeam.mock.calls).toEqual([['Lotus'], ['Harbor'], ['Lotus'], ['Harbor']])
})

it('keeps to the last of several quick steps whatever main says of the earlier ones', async () => {
  await open()
  await act(() => openTeam('Lotus'))
  await settle()
  const first = Promise.withResolvers<TeamsSnapshot>()
  const last = Promise.withResolvers<TeamsSnapshot>()
  api.setActiveTeam.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
  act(back)
  act(forward)
  expect(shownTeam()).toEqual(LOTUS)
  await act(async () => {
    applyTeamsSnapshot(snapshot('Harbor'))
    first.resolve(snapshot('Harbor'))
  })
  expect(shownTeam()).toEqual(LOTUS)
  await act(async () => last.resolve(snapshot('Lotus')))
  expect(shownTeam()).toEqual(LOTUS)
})

it.each(['left', 'removed', 'unread'])('passes over the page of a team that is %s', async (how) => {
  await open()
  await act(() => openTeam('Lotus'))
  act(() => openTeamMembers('Lotus'))
  const now = snapshot('Lotus')
  if (how === 'left') delete now.byTeamId.Harbor
  else {
    now.byTeamId.Harbor = detail(
      'Harbor',
      'Robin',
      how === 'unread' ? UNREAD : { myDeviceStatus: 'removed' },
    )
  }
  act(() => applyTeamsSnapshot(now))
  expect(canShow({ kind: 'team-members', teamId: 'Harbor' })).toBe(false)
  const before = api.setActiveTeam.mock.calls.length
  act(back)
  await settle()
  expect(shownTeam()).toEqual(LOTUS)
  expect(api.setActiveTeam).toHaveBeenCalledTimes(before)
})

it('takes the step back when its team cannot be selected', async () => {
  const toast = vi.spyOn(toasts, 'toast').mockImplementation(() => {})
  await open()
  await act(() => openTeam('Lotus'))
  await settle()
  const { history } = useViewStore.getState()
  api.setActiveTeam.mockRejectedValueOnce(new Error('closed'))
  act(back)
  await settle()
  expect(shownTeam()).toEqual(LOTUS)
  expect(useViewStore.getState().history).toBe(history)
  expect(toast).toHaveBeenCalledOnce()
})

const ownPage = () => [
  useViewStore.getState().main,
  useTeamsStore.getState().snapshot?.activeTeamId,
]

it('goes forward to New session on this computer after Back showed a team', async () => {
  await open()
  await act(() => openServer('official'))
  await settle()
  expect(ownPage()).toMatchObject([{ kind: 'new' }, null])
  act(back)
  await settle()
  expect(shownTeam()).toEqual(HARBOR)
  act(forward)
  expect(ownPage()).toMatchObject([{ kind: 'new' }, null])
  await settle()
  expect(ownPage()).toMatchObject([{ kind: 'new' }, null])
  expect(screen.queryByText('Robin')).toBeNull()
})

it('goes back past a team to a session without staying in the team', async () => {
  applyTeamsSnapshot(snapshot(null))
  const { projectPath } = useSessionsStore.getState().byId.running!
  openSession('running', projectPath)
  await openTeam('Harbor')
  await openServer('official')
  back()
  await settle()
  expect(useTeamsStore.getState().snapshot?.activeTeamId).toBe('Harbor')
  back()
  await settle()
  expect(ownPage()).toMatchObject([{ kind: 'session', sessionId: 'running' }, null])
  forward()
  await settle()
  expect(useTeamsStore.getState().snapshot?.activeTeamId).toBe('Harbor')
  // A choice of one's own stays, whatever page Back reaches.
  await openTeam('Lotus')
  await openTeam('Harbor')
  back()
  back()
  back()
  await settle()
  expect(ownPage()).toMatchObject([{ kind: 'session' }, 'Harbor'])
})

it('shows the members that came when a browser could not read another list', async () => {
  await open()
  const partly = snapshot('Lotus', {
    connection: 'offline',
    syncedAt: null,
    myDeviceStatus: 'browser',
  })
  partly.byTeamId.Lotus!.members = snapshot('Lotus').byTeamId.Lotus!.members
  api.setActiveTeam.mockResolvedValue(partly)
  await act(() => openTeam('Lotus'))
  await settle()
  expect(screen.getByText('Jade')).toBeTruthy()
  expect(useTeamsStore.getState().opening).toBeNull()
  expect(api.syncTeam).not.toHaveBeenCalled()
})

it.each(['after the read failed', 'during the read'])(
  'leaves the user where they went when the team comes %s',
  async (when) => {
    await open()
    const missing = snapshot(null)
    delete missing.byTeamId.Lotus
    const read = Promise.withResolvers<unknown>()
    api.setActiveTeam.mockResolvedValue(missing)
    api.syncTeam.mockReturnValueOnce(read.promise)
    await act(async () => void openTeam('Lotus'))
    if (when === 'after the read failed') {
      await act(async () => read.resolve({ ok: false, code: 'network' }))
      expect(useTeamsStore.getState().opening?.failure).toEqual({ ok: false, code: 'network' })
    }
    act(() => openNewSession(null, null))
    api.setActiveTeam.mockClear()
    if (when === 'during the read') {
      await act(async () => read.resolve({ ok: true, data: snapshot('Lotus').byTeamId.Lotus }))
    }
    act(() => applyTeamsSnapshot(snapshot(null)))
    await settle()
    expect(ownPage()).toMatchObject([{ kind: 'new' }, null])
    expect(useTeamsStore.getState().opening).toBeNull()
    expect(api.setActiveTeam).not.toHaveBeenCalled()
  },
)

it('selects a team that came while its page was still open', async () => {
  await open()
  const missing = snapshot(null)
  delete missing.byTeamId.Lotus
  api.setActiveTeam.mockResolvedValue(missing)
  api.syncTeam.mockResolvedValueOnce({ ok: false, code: 'network' })
  await act(() => openTeam('Lotus'))
  api.setActiveTeam.mockClear()
  api.setActiveTeam.mockImplementation(async (id) => snapshot(id))
  act(() => applyTeamsSnapshot(snapshot(null)))
  await settle()
  expect(api.setActiveTeam).toHaveBeenCalledExactlyOnceWith('Lotus')
  expect(useTeamsStore.getState().snapshot?.activeTeamId).toBe('Lotus')
})

it.each(['signs out', 'signs out with Settings open', 'is out of the team', 'is told it is gone'])(
  'returns to this computer when the user %s and the team was never read',
  async (how) => {
    const toast = vi.spyOn(toasts, 'toast').mockImplementation(() => {})
    await open()
    api.onChanged.mockReturnValue(() => {})
    api.snapshot.mockResolvedValue(snapshot('Harbor'))
    await act(initTeams)
    const missing = snapshot(null)
    delete missing.byTeamId.Lotus
    if (how === 'is told it is gone') missing.teams.pop()
    api.setActiveTeam.mockResolvedValue(missing)
    const code = how === 'is told it is gone' ? 'not_found' : 'network'
    api.syncTeam.mockResolvedValueOnce({ ok: false, code })
    await act(() => openTeam('Lotus', { instanceId: 'official', name: 'Lotus' }))
    if (how !== 'is told it is gone') {
      expect(useTeamsStore.getState().opening).toMatchObject({ failure: { code: 'network' } })
      expect(screen.getByRole('alert')).toBeTruthy()
    }
    if (how === 'signs out with Settings open') act(() => openSettings('account'))
    if (how.startsWith('signs out')) {
      act(() =>
        useAccountStore.setState({ status: { state: 'signed-out', reason: null, failure: null } }),
      )
    } else if (how === 'is out of the team') {
      const without = snapshot(null)
      without.teams.pop()
      delete without.byTeamId.Lotus
      act(() => applyTeamsSnapshot(without))
    }
    await settle()
    expect(useTeamsStore.getState().opening).toBeNull()
    expect(ownPage()).toMatchObject([{ kind: 'new' }, null])
    expect(useViewStore.getState().settings.open).toBe(how === 'signs out with Settings open')
    expect(api.setActiveTeam).toHaveBeenLastCalledWith(null)
    expect(toast).toHaveBeenCalledTimes(how.startsWith('signs out') ? 0 : 1)
  },
)
