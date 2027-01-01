import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OFFICIAL_INSTANCE_ID, type InstancesSnapshot } from '@shared/instances'
import type { TeamFormFields, TeamFormRequest, TeamsSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamCreatePage from '@renderer/features/team/team-create-page'
import TeamDevicesPage from '@renderer/features/team/team-devices-page'
import TeamProjectPage from '@renderer/features/team/team-project-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useInstancesStore } from '@renderer/stores/instances'
import { useTeamsStore } from '@renderer/stores/teams'
import * as view from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const { kettu } = window
const initial = useTeamsStore.getState()
const instances = useInstancesStore.getState()
const account = useAccountStore.getState()
const verifyGroups = [1, 2, 3, 4].map((index) => ({ index, expected: `EX0${index}` }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useTeamsStore.setState(initial)
  useInstancesStore.setState(instances)
  useAccountStore.setState(account)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

it.each([false, true])(
  'waits before opening an earlier team (used current code: %s)',
  async (usedCurrentCode) => {
    await applyLanguage('en')
    seedStores()
    const open = vi.spyOn(view, 'openTeamMembers').mockImplementation(() => {})
    const snapshot: TeamsSnapshot = {
      teams: [],
      activeTeamId: null,
      keyringAvailable: true,
      isWebShrinkOnly: false,
      teamLists: {},
      byTeamId: {},
    }
    const syncAll = vi.fn(async () => snapshot)
    const setActiveTeam = vi.fn(async () => snapshot)
    const createTeam = vi.fn(async () => ({
      ok: true,
      data: { teamId: 'old', previous: { name: 'Studio', usedCurrentCode } },
    }))
    const prepareRecoveryCode = async () => ({
      ok: true,
      data: { code: 'sample-current', verifyGroups, draftToken: 'current' },
    })
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: { ...kettu, teams: { createTeam, prepareRecoveryCode, syncAll, setActiveTeam } },
    })
    useInstancesStore.setState({ loaded: true, snapshot: null })
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'owner' } } as NonNullable<
        typeof account.status
      >,
    })
    useTeamsStore.setState({ loaded: true, snapshot })
    render(
      <TooltipProvider>
        <TeamCreatePage />
      </TooltipProvider>,
    )
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'New team' } })
    fireEvent.click(screen.getByText('Generate recovery code'))
    await settle()
    for (const { index, expected } of verifyGroups) {
      fireEvent.change(screen.getByLabelText(`Group ${index}`), { target: { value: expected } })
    }
    fireEvent.click(screen.getByText('Create team'))
    await settle()
    expect(createTeam).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
    expect(syncAll).not.toHaveBeenCalled()
    expect(setActiveTeam).not.toHaveBeenCalled()
    expect(screen.getByText('Your previous attempt created a team')).toBeTruthy()
    if (usedCurrentCode) {
      expect(screen.getByText('“Studio” uses the recovery code you just wrote down.')).toBeTruthy()
      expect(screen.getByText('Generate recovery code')).toBeTruthy()
      expect(screen.queryByText('sample-current')).toBeNull()
    } else {
      expect(screen.getByText(/Replace team recovery code/)).toBeTruthy()
      expect(screen.getByText('sample-current')).toBeTruthy()
      expect(screen.getByLabelText('Group 1')).toHaveProperty('value', 'EX01')
      expect(screen.getByText('Create team').closest('button')).toHaveProperty('disabled', false)
    }
    const openPrevious = screen.getByRole('button', { name: 'Open “Studio”' })
    fireEvent.click(openPrevious)
    fireEvent.click(openPrevious)
    await settle()
    expect(syncAll).toHaveBeenCalledTimes(1)
    expect(setActiveTeam).toHaveBeenCalledExactlyOnceWith('old')
    expect(open).toHaveBeenCalledExactlyOnceWith('old')
  },
)

it.each([
  [false, false],
  [true, false],
  [true, true],
])(
  'keeps newer project edits and only an unused recovery code (%s, create another: %s)',
  async (unusedCode, createAnother) => {
    await applyLanguage('en')
    seedStores()
    const open = vi.spyOn(view, 'openTeamProject').mockImplementation(() => {})
    const attemptId = '5e5d3a09-ded3-489d-906e-7f12f80d8054'
    let saved: TeamFormFields = { name: 'Studio', attemptId }
    const formDraft = vi.fn(async ({ values }: TeamFormRequest) => {
      if (values) saved = values
      return saved
    })
    const createProject = vi.fn().mockResolvedValue({
      ok: true,
      data: { projectId: 'first', previous: true, unusedCode },
    })
    const prepareRecoveryCode = async () => ({
      ok: true,
      data: { code: 'sample-project', verifyGroups, draftToken: 'current' },
    })
    const syncTeam = vi.fn(async () => ({ ok: false, code: 'network' }))
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: { ...kettu, teams: { createProject, prepareRecoveryCode, syncTeam, formDraft } },
    })
    const summary = {
      teamId: 'team',
      instanceId: 'company',
      myAccountId: 'owner',
      myRole: 'owner',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState: { level: 'none' },
    }
    useTeamsStore.setState({
      loaded: true,
      snapshot: { byTeamId: { team: { summary, projects: [] } } } as unknown as TeamsSnapshot,
    })
    render(
      <TooltipProvider>
        <TeamProjectPage teamId="team" projectId={null} />
      </TooltipProvider>,
    )
    await settle()
    expect(screen.getByDisplayValue('Studio')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Description (optional)'), {
      target: { value: 'Edited' },
    })
    fireEvent.click(screen.getByText('Generate recovery code'))
    await settle()
    for (const { index, expected } of verifyGroups) {
      fireEvent.change(screen.getByLabelText(`Group ${index}`), { target: { value: expected } })
    }
    fireEvent.click(screen.getByText('Create project'))
    await settle()
    expect(createProject).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Edited')).toBeTruthy()
    expect(!!screen.queryByText('sample-project')).toBe(unusedCode)
    if (unusedCode) expect(screen.getByLabelText('Group 1')).toHaveProperty('value', 'EX01')
    if (createAnother) {
      expect(createProject.mock.calls[0][0].attemptId).toBe(attemptId)
      fireEvent.click(screen.getByRole('button', { name: 'Create another project' }))
      fireEvent.click(screen.getByText('Create project'))
      await settle()
      const next = createProject.mock.calls[1][0].attemptId
      expect(next).toEqual(expect.any(String))
      expect(next).not.toBe(attemptId)
      expect(formDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          values: { name: 'Studio', description: 'Edited', attemptId: next },
        }),
      )
      return
    }
    fireEvent.click(screen.getByRole('button', { name: 'Open existing project' }))
    expect(open).toHaveBeenCalledExactlyOnceWith('team', 'first')
    expect(createProject).toHaveBeenCalledOnce()
  },
)

function companySession(id: string, state = 'signed-in') {
  return { accounts: { company: { state, account: { id } } } } as unknown as InstancesSnapshot
}

it('offers another request on a computer signed out from another device', async () => {
  await applyLanguage('en')
  seedStores()
  useInstancesStore.setState({ snapshot: companySession('owner') })
  const summary = {
    instanceId: 'company',
    teamId: 'team',
    name: 'Example',
    myAccountId: 'owner',
    myDeviceStatus: 'removed',
    removedInfo: { deviceRevoked: 'self' },
    connection: 'online',
    lockState: { level: 'none' },
  }
  useTeamsStore.setState({
    loaded: true,
    snapshot: { byTeamId: { team: { summary } } } as unknown as TeamsSnapshot,
  })
  render(
    <TooltipProvider>
      <TeamDevicesPage teamId="team" />
    </TooltipProvider>,
  )
  expect(screen.getByText('Computer signed out')).toBeTruthy()
  expect(screen.getByText('You signed this computer out from another device')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Request again' }).hasAttribute('disabled')).toBe(false)
})

async function confirmReplacement() {
  fireEvent.click(screen.getByText('Next'))
  await settle()
  for (const { index, expected } of verifyGroups) {
    fireEvent.change(screen.getByLabelText(`Group ${index}`), { target: { value: expected } })
  }
  fireEvent.click(screen.getByText('Recover team access'))
  await settle()
}

async function requestRecovery(instanceId = 'company') {
  await applyLanguage('en')
  seedStores()
  let draft = 0
  const prepareRecoveryCode = vi.fn(async () => ({
    ok: true,
    data: { code: 'sample-replacement', verifyGroups, draftToken: `draft-${++draft}` },
  }))
  const recoverTeamWithCode = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, code: 'reauth_required' })
    .mockResolvedValue({ ok: true })
  const signIn = vi.fn(async () => ({ snapshot: companySession('owner', 'signing-in') }))
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: {
      ...kettu,
      instances: { signIn },
      teams: { prepareRecoveryCode, recoverTeamWithCode, cancelRecoveryDraft: vi.fn() },
    },
  })
  useInstancesStore.setState({ snapshot: companySession('owner') })
  useAccountStore.setState({ status: { state: 'signed-in', account: { id: 'owner' } } as never })
  const team = {
    summary: {
      instanceId,
      teamId: 'team',
      name: 'Example',
      myRole: 'owner',
      myAccountId: 'owner',
      myDeviceStatus: 'pending-enroll',
      connection: 'online',
      lockState: { level: 'none' },
      deviceResetNotices: [],
    },
    members: [],
    devices: [],
    projects: [],
    transferAccepts: [],
  }
  useTeamsStore.setState({
    loaded: true,
    snapshot: { byTeamId: { team } } as unknown as TeamsSnapshot,
  })
  render(
    <TooltipProvider>
      <TeamDevicesPage teamId="team" />
    </TooltipProvider>,
  )
  fireEvent.change(screen.getByLabelText('Team recovery code'), {
    target: { value: 'sample-original' },
  })
  await confirmReplacement()
  expect(screen.getByText(/10 minutes/)).toBeTruthy()
  expect(screen.queryByText('sample-replacement')).toBeNull()
  fireEvent.click(screen.getByText('Sign in again'))
  await settle()
  return { signIn, recoverTeamWithCode }
}

it('continues recovery with the original code and a fresh replacement after sign-in', async () => {
  const { signIn, recoverTeamWithCode } = await requestRecovery()
  expect(signIn).toHaveBeenCalledExactlyOnceWith('company')
  act(() => useInstancesStore.setState({ snapshot: companySession('owner') }))
  expect(recoverTeamWithCode).toHaveBeenCalledTimes(1)
  await confirmReplacement()
  expect(recoverTeamWithCode).toHaveBeenCalledTimes(2)
  expect(recoverTeamWithCode).toHaveBeenLastCalledWith(
    expect.objectContaining({ recoveryCode: 'sample-original', newRecoveryDraftToken: 'draft-2' }),
  )
  expect(screen.queryByDisplayValue('sample-original')).toBeNull()
})

it('discards recovery input when the server signs in a different account first', async () => {
  const { recoverTeamWithCode } = await requestRecovery()
  act(() => useInstancesStore.setState({ snapshot: companySession('another') }))
  expect(screen.queryByDisplayValue('sample-original')).toBeNull()
  act(() => useInstancesStore.setState({ snapshot: companySession('owner') }))
  expect(screen.queryByDisplayValue('sample-original')).toBeNull()
  expect(recoverTeamWithCode).toHaveBeenCalledTimes(1)
})

it('opens account settings for an already signed-in official account', async () => {
  const settings = vi.spyOn(view, 'openSettings').mockImplementation(() => {})
  const { signIn } = await requestRecovery(OFFICIAL_INSTANCE_ID)
  expect(settings).toHaveBeenCalledExactlyOnceWith('account')
  expect(signIn).not.toHaveBeenCalled()
})

it('retries only the stored recovery when a computer resumes with a pending proposal', async () => {
  const { recoverTeamWithCode } = await requestRecovery()
  act(() => {
    useInstancesStore.setState({ snapshot: companySession('owner') })
    const snapshot = useTeamsStore.getState().snapshot!
    const detail = snapshot.byTeamId.team!
    const summary = {
      ...detail.summary,
      connection: 'partial' as const,
      syncedAt: null,
      pendingRecovery: true as const,
      pendingRecoveryId: 'staged',
    }
    useTeamsStore.setState({
      snapshot: { ...snapshot, byTeamId: { team: { ...detail, summary } } },
    })
  })
  expect(screen.queryByText('Next')).toBeNull()
  const retry = screen.getAllByRole('button', { name: /^(retry|try again)$/i })
  fireEvent.click(retry[retry.length - 1]!)
  await settle()
  expect(recoverTeamWithCode).toHaveBeenLastCalledWith({ teamId: 'team', retryPending: 'staged' })
})
