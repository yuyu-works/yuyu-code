import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OFFICIAL_INSTANCE_ID, type InstancesSnapshot } from '@shared/instances'
import type { TeamsSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamDevicesPage from '@renderer/features/team/team-devices-page'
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

function companySession(id: string, state = 'signed-in') {
  return { accounts: { company: { state, account: { id } } } } as unknown as InstancesSnapshot
}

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
