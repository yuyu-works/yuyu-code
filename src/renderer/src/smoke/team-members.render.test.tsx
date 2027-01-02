import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamDetailSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { LeaveMembership } from '@renderer/features/team/leave-membership'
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
    resources: [],
    postRemovalChecklists: [],
    invites: [],
  }
  useTeamsStore.setState({ loaded: true, snapshot: { byTeamId: { team: detail } } as never })
  const view = render(
    <TooltipProvider>
      <TeamMembersPage teamId={current.teamId} />
    </TooltipProvider>,
  )
  return { view, teams, detail, restoreMember, changeMemberRole, removeOrSuspendMember }
}

it('resumes polling for new requests when submission clears a withdrawn check with 120 items', async () => {
  vi.useFakeTimers()
  try {
    const { view, teams, detail } = await show(true)
    const request = {
      accountId: 'active',
      accountName: 'Robin',
      deviceId: 'phone',
      kind: 'phone' as const,
      inviteId: null,
      hasLinkMac: false,
      linkMacVerified: false,
      isOwnDevice: false,
      projectId: null,
      isAllDevicesLostReset: false,
      revealed: false,
      approverChallengeSent: false,
      checkTimedOut: false,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    }
    const resources = Array.from({ length: 120 }, () => ({}))
    const update = (enrollmentRequests: TeamDetailSnapshot['enrollmentRequests']) => {
      const summary = { ...detail.summary, pendingApprovalsCount: enrollmentRequests.length }
      const team = { ...detail, summary, resources, enrollmentRequests }
      useTeamsStore.setState({ snapshot: { byTeamId: { team } } as never })
    }
    const syncTeam = vi.fn(async () => {
      update([{ ...request, requestId: 'new', fingerprint: 'New phone' }])
    })
    Object.assign(teams, {
      syncTeam,
      approveDeviceRequest: async () => {
        update([])
        return { ok: false, code: 'request_expired' }
      },
    })
    act(() =>
      update([
        {
          ...request,
          requestId: 'old',
          fingerprint: 'Old phone',
          approverChallengeSent: true,
          checkExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
      ]),
    )
    const advance = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
    }
    await advance()
    expect(syncTeam).not.toHaveBeenCalled()
    for (const input of view.getAllByPlaceholderText('5 digits')) {
      fireEvent.change(input, { target: { value: '12345' } })
    }
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'They match, approve device' }))
    })
    expect(view.queryByText('Old phone')).toBeNull()
    expect(view.queryAllByPlaceholderText('5 digits')).toHaveLength(0)
    expect(syncTeam).not.toHaveBeenCalled()
    await advance()
    expect(syncTeam).toHaveBeenCalledExactlyOnceWith('server', 'team')
    expect(view.getByText('New phone')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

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

it.each([
  ['zh-CN', 'official', 'active', '先把团队转让给另一位成员'],
  ['zh-CN', 'official', 'removed', '团队里只有你一个人，不用转让'],
  ['en', 'official', 'suspended', 'remove all other members'],
  ['en', 'official', 'removed', 'only member'],
  ['zh-CN', 'server', 'active', '先把团队转让给另一位成员'],
] as const)(
  'guides an owner on %s %s with another member marked %s',
  async (lang, instanceId, status, text) => {
    await applyLanguage(lang)
    seedStores()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const leave = vi.fn(async () => ({ ok: false, code: 'team_owner' }))
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: { ...kettu, teams: { leave } },
    })
    const detail = {
      summary: {
        ...current,
        instanceId,
        name: 'Example',
        company: instanceId !== 'official',
        myRole: 'owner',
        membersCurrent: true,
        memberCount: status === 'removed' ? 1 : 2,
      },
      members: [
        { accountId: 'owner', status: 'active' },
        { accountId: 'member', status },
      ],
    } as unknown as TeamDetailSnapshot
    try {
      const view = render(<LeaveMembership detail={detail} disabled={false} />)
      fireEvent.click(view.getByRole('button'))
      await settle()
      expect(view.getByRole('alert').textContent).toContain(text)
      const go = view.queryByRole('button', { name: /去官网解散|Dissolve on the website/ })
      if (instanceId === 'official') {
        expect(go).not.toBeNull()
        fireEvent.click(go!)
        expect(open).toHaveBeenCalledWith(
          lang === 'en'
            ? 'https://code.anzhiyu.com/en/account/teams/'
            : 'https://code.anzhiyu.com/account/teams/',
          '_blank',
          'noreferrer',
        )
      } else {
        expect(go).toBeNull()
        expect(open).not.toHaveBeenCalled()
      }
      expect(leave).toHaveBeenCalledTimes(1)
    } finally {
      open.mockRestore()
    }
  },
)

it('does not repeat a confirmed request while its dialog is closing', async () => {
  const { view, restoreMember } = await show(true)
  fireEvent.click(view.getByRole('button', { name: 'Restore' }))
  await settle()
  const dialog = within(view.getByRole('alertdialog'))
  const confirm = dialog.getByRole('button', { name: 'Restore' })
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  await settle()
  expect(restoreMember).toHaveBeenCalledTimes(1)
})
