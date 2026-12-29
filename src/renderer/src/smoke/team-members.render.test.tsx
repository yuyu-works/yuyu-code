import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamMembersPage from '@renderer/features/team/team-members-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useTeamsStore } from '@renderer/stores/teams'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
  platform: 'linux',
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const { kettu } = window
const initial = useTeamsStore.getState()
const current = { teamId: 'team', instanceId: 'server', myAccountId: 'owner' }

afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

async function show(
  supported: boolean,
  membersCurrent = true,
  member: { accountStatus?: 'active' | 'disabled'; restorePending?: true } = {},
) {
  await applyLanguage('en')
  seedStores()
  const restoreMember = vi.fn(async () => ({ ok: true, data: null }))
  const changeMemberRole = vi.fn()
  const removeOrSuspendMember = vi.fn()
  const teams = { changeMemberRole, removeOrSuspendMember, ...(supported && { restoreMember }) }
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams } })
  const detail = {
    summary: {
      ...current,
      membersCurrent,
      name: 'Example',
      myRole: 'owner',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState: { level: 'none' },
      deviceResetNotices: [],
    },
    members: [
      {
        accountId: 'member',
        displayName: 'Alex',
        role: 'member',
        status: 'suspended',
        ...member,
      },
      { accountId: 'active', displayName: 'Robin', role: 'member', status: 'active' },
    ],
    enrollmentRequests: [],
    projects: [],
    postRemovalChecklists: [],
    invites: [],
  }
  useTeamsStore.setState({ loaded: true, snapshot: { byTeamId: { team: detail } } as never })
  const view = render(
    <TooltipProvider>
      <TeamMembersPage teamId={current.teamId} />
    </TooltipProvider>,
  )
  return { view, restoreMember, changeMemberRole, removeOrSuspendMember }
}

it('restores only the confirmed suspended member without changing roles', async () => {
  const { view, restoreMember, changeMemberRole, removeOrSuspendMember } = await show(true)
  fireEvent.click(view.getByRole('button', { name: 'Restore' }))
  await settle()
  expect(restoreMember).not.toHaveBeenCalled()
  const dialog = within(view.getByRole('alertdialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Restore' }))
  await settle()
  expect(restoreMember).toHaveBeenCalledExactlyOnceWith({ ...current, accountId: 'member' })
  expect(changeMemberRole).not.toHaveBeenCalled()
  expect(removeOrSuspendMember).not.toHaveBeenCalled()
})

it('omits Restore when the host lacks the API', async () => {
  const { view } = await show(false)
  expect(view.getByText('Alex')).toBeTruthy()
  expect(view.queryByRole('button', { name: 'Restore' })).toBeNull()
})

it('shows a confirmed restoration while the list catches up', async () => {
  const { view } = await show(true, true, { restorePending: true })
  expect(view.getByText('Membership restored. The member list hasn’t refreshed yet.')).toBeTruthy()
  expect(view.queryByText('Suspended')).toBeNull()
  expect(view.queryByRole('button', { name: 'Restore' })).toBeNull()
})

it('omits Restore for a cached list even when the desktop supports it', async () => {
  const { view } = await show(true, false)
  expect(view.getByText('Alex')).toBeTruthy()
  expect(view.queryByRole('button', { name: 'Restore' })).toBeNull()
})

it('disables Restore and explains when the company has disabled the account', async () => {
  const { view, restoreMember } = await show(true, true, { accountStatus: 'disabled' })
  const button = view.getByRole('button', { name: 'Restore' })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(view.getByText('The company has disabled this account.')).toBeTruthy()
  fireEvent.click(button)
  expect(view.queryByRole('alertdialog')).toBeNull()
  expect(restoreMember).not.toHaveBeenCalled()
})
