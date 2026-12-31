import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppCommand } from '@shared/ipc'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { useAppCommands } from '@renderer/app/commands'
import { openSettings, useViewStore } from '@renderer/stores/view'
import type { AccountStatus } from '@shared/account'
import { HostSwitcher } from '@renderer/features/account/host-switcher'
import { useAccountStore } from '@renderer/stores/account'
import { applyLanguage } from '@renderer/lib/i18n'
import InvitePage from '@renderer/features/team/invite-page'
import { allowedTeamView, followHostedTeams } from '@renderer/stores/hosted-teams'
import { useTeamsStore } from '@renderer/stores/teams'
import { seedStores, settle } from './fixtures'

const { kettu } = window
const initial = useAccountStore.getState()
const previewInviteWithChain = vi.fn()
const snapshot = vi.fn()
beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(kettu, {
      teams: { value: { previewInviteWithChain, snapshot, onChanged: () => () => {} } },
    }),
  })
})
afterEach(() => {
  cleanup()
  useAccountStore.setState(initial)
  vi.clearAllMocks()
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})
it.each([undefined, false, true])(
  'shows only hosted actions allowed for this account (%s)',
  async (canCreateTeam) => {
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'A' }, canCreateTeam } as AccountStatus,
    })
    const page = render(<HostSwitcher />)
    await settle()
    if (canCreateTeam === undefined) {
      expect(page.container.querySelector('.kettu-host-switcher')).toBeNull()
      return
    }
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(screen.getByText(/join with.*invite/i)).toBeTruthy()
    expect(Boolean(screen.queryByText(/create team|new team/i))).toBe(canCreateTeam)
    expect(screen.queryByText(/add.*server/i)).toBeNull()
  },
)

it('never restores server setup or team pages while hidden, including a stale account snapshot', async () => {
  const stop = followHostedTeams()
  try {
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'A' } } as AccountStatus,
    })
    expect(snapshot).not.toHaveBeenCalled()
    for (const view of [
      { kind: 'team-server-add' },
      { kind: 'team-members', teamId: 'T' },
      { kind: 'team-create' },
      { kind: 'team-invite' },
    ] as const) {
      expect(allowedTeamView(view, undefined).kind).toBe('launch')
    }
    const late = Promise.withResolvers<unknown>()
    snapshot.mockReturnValueOnce(late.promise)
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'A' }, canCreateTeam: true } as AccountStatus,
    })
    expect(snapshot).toHaveBeenCalledOnce()
    useAccountStore.setState({
      status: { state: 'signed-in', account: { id: 'B' } } as AccountStatus,
    })
    late.resolve({ teams: [{ myAccountId: 'A' }] })
    await settle()
    expect(useTeamsStore.getState().snapshot).toBeNull()
  } finally {
    stop()
  }
})

it('opens an explicit hosted invitation even without a grant and keeps invalid link errors', async () => {
  useAccountStore.setState({
    status: {
      state: 'signed-in',
      account: { id: 'A' },
      manageUrl: 'https://example.org/account/',
    } as AccountStatus,
  })
  const initialLink = 'https://example.org/team/invite#1234567890123456'
  expect(allowedTeamView({ kind: 'team-invite', initialLink }, undefined).kind).toBe('team-invite')
  previewInviteWithChain.mockResolvedValueOnce({ ok: false, code: 'invalid_code' })
  render(<InvitePage initialLink={initialLink} />)
  await settle()
  expect(previewInviteWithChain).toHaveBeenCalledWith(initialLink, undefined)
  expect(screen.queryByText(/add.*server/i)).toBeNull()
})

it('opens the updater from a team invitation that requires an update', async () => {
  useAccountStore.setState({
    status: {
      state: 'signed-in',
      account: { id: 'A' },
      manageUrl: 'https://example.org/account/',
    } as AccountStatus,
  })
  previewInviteWithChain.mockResolvedValueOnce({ ok: false, code: 'client_upgrade_required' })
  render(<InvitePage initialLink="https://example.org/team/invite#1234567890123456" />)
  await settle()
  expect(screen.getByText(/This team uses a newer feature/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  expect(useViewStore.getState().settings).toMatchObject({ open: true, section: 'about' })
  expect(previewInviteWithChain).toHaveBeenCalledOnce()
})

it('rejects a company invitation before any onboarding or team request', async () => {
  useAccountStore.setState({
    status: {
      state: 'signed-in',
      account: { id: 'A' },
      manageUrl: 'https://example.org/account/',
    } as AccountStatus,
  })
  render(<InvitePage initialLink="https://corp.example/team/invite#1234567890123456" />)
  await settle()
  expect(screen.getByText(/not supported in this version/i)).toBeTruthy()
  expect(previewInviteWithChain).not.toHaveBeenCalled()
  expect(screen.queryByText(/add.*server/i)).toBeNull()
})

it.each(['signed-out', 'hidden'] as const)(
  'keeps settings, menu and ordinary commands free of teams when %s',
  async (state) => {
    useAccountStore.setState({
      status:
        state === 'signed-out'
          ? { state: 'signed-out', reason: null, failure: null }
          : ({
              state: 'signed-in',
              account: { id: 'A', email: 'test@example.org' },
            } as AccountStatus),
    })
    let send!: (command: AppCommand) => void
    const app = Object.create(window.kettu.app, {
      onCommand: {
        value: (listener: typeof send) => {
          send = listener
          return () => {}
        },
      },
    })
    Object.defineProperty(window.kettu, 'app', { value: app })
    function Commands() {
      useAppCommands()
      return null
    }
    openSettings('about')
    const before = useViewStore.getState().main
    const { container } = render(
      <>
        <Commands />
        <HostSwitcher />
        <SettingsContent />
      </>,
    )
    await settle()
    expect(container.querySelector('.kettu-host-switcher')).toBeNull()
    expect(
      container.querySelector(
        '[data-settings-section*="team"],[data-settings-section*="instance"]',
      ),
    ).toBeNull()
    expect(container.textContent).not.toMatch(/join with invite|new team|add company server/i)
    act(() => send({ kind: 'open-team-server-add', initialUrl: 'https://corp.example' }))
    expect(useViewStore.getState().main).toBe(before)
    expect(snapshot).not.toHaveBeenCalled()
    expect(previewInviteWithChain).not.toHaveBeenCalled()
  },
)
