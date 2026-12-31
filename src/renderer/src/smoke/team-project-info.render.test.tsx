import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TeamsApi, TeamsSnapshot } from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamProjectPage from '@renderer/features/team/team-project-page'
import TeamResourcesPage from '@renderer/features/team/team-resources-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useTeamsStore } from '@renderer/stores/teams'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const { kettu } = window
const initial = useTeamsStore.getState()
const info = { teamId: 'team', projectId: 'project', name: 'Atlas', description: 'Map editor' }

afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

async function openPage(
  teams: Partial<TeamsApi>,
  scope?: string | null,
  role = 'lead',
  missingPreJoinKeys = false,
) {
  await applyLanguage('en')
  seedStores()
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams } })
  const lockState = { level: 'none' }
  const team = {
    summary: {
      teamId: 'team',
      instanceId: 'company',
      myAccountId: 'editor',
      name: 'Example',
      myRole: 'admin',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState,
    },
    members: [],
    projects: [
      { ...info, missingPreJoinKeys, myRole: role, lockState, members: [], writesPaused: false },
    ],
    resources: [
      {
        resourceId: 'guide',
        scope: 'team',
        name: 'Guide',
        kind: 'skill',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        withdrawn: { reason: 'policy', mode: 'block-new' },
      },
    ],
    restoredLists: [
      { projectId: null, kind: 'withdrawals' },
      { projectId: 'project', kind: 'activations', publishedVersion: 3 },
    ],
  }
  useTeamsStore.setState({
    loaded: true,
    snapshot: { byTeamId: { team } } as unknown as TeamsSnapshot,
  })
  return render(
    <TooltipProvider>
      {scope === undefined ? (
        <TeamProjectPage teamId="team" projectId="project" />
      ) : (
        <TeamResourcesPage teamId="team" initialProjectId={scope} />
      )}
    </TooltipProvider>,
  )
}

it.each([true, false])(
  'explains which earlier project content the new code can open (joined later: %s)',
  async (missing) => {
    const { getByText, queryByText } = await openPage(
      {
        prepareRecoveryCode: vi.fn().mockResolvedValue({
          ok: true,
          data: { code: 'sample', draftToken: 'token', verifyGroups: [], fingerprint: 'sample' },
        }),
      },
      undefined,
      'lead',
      missing,
    )
    fireEvent.click(getByText('Rotate project recovery code'))
    await settle()
    expect(getByText('sample')).toBeTruthy()
    expect(!!queryByText(/This computer has no keys for content from before you joined/)).toBe(
      missing,
    )
  },
)

it('lets a project lead republish the displayed name and description unchanged', async () => {
  const updateProjectMetadata = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const { getByText, getByDisplayValue } = await openPage({ updateProjectMetadata })
  expect(getByText(info.name)).toBeTruthy()
  expect(getByText(info.description)).toBeTruthy()
  fireEvent.click(getByText('Name and description'))
  expect(getByDisplayValue(info.name)).toBeTruthy()
  expect(getByDisplayValue(info.description)).toBeTruthy()
  fireEvent.click(getByText('Save'))
  await settle()
  expect(updateProjectMetadata).toHaveBeenCalledExactlyOnceWith(info)
})

it('keeps the project readable without an edit action on an older desktop', async () => {
  const { getByText, queryByText } = await openPage({})
  expect(getByText(info.name)).toBeTruthy()
  expect(queryByText('Name and description')).toBeNull()
})

it.each([
  { projectId: null, kind: 'withdrawals', label: 'List of withdrawn versions' },
  { projectId: 'project', kind: 'activations', label: 'Active skills and prompts' },
])('only saves the restored $kind list on request when all items are withdrawn', async (list) => {
  const republishRestoredList = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const { getByText } = await openPage({ republishRestoredList }, list.projectId)
  expect(getByText('Withdrawn')).toBeTruthy()
  expect(getByText(list.label)).toBeTruthy()
  expect(republishRestoredList).not.toHaveBeenCalled()
  fireEvent.click(getByText('Republish'))
  await settle()
  expect(republishRestoredList).toHaveBeenCalledExactlyOnceWith('team', list.projectId, list.kind)
})

it('hides the restored project list from a team admin who is not a lead', async () => {
  const { queryByText } = await openPage({ republishRestoredList: vi.fn() }, 'project', 'member')
  expect(queryByText('Republish')).toBeNull()
})

const originalNeeded = { ok: false, code: 'list_original_needed' } as const

it('requires a separate confirmation to rebuild a list and names the exact version', async () => {
  const republishRestoredList = vi.fn().mockResolvedValue(originalNeeded)
  const rebuildRestoredList = vi.fn().mockResolvedValue({ ok: true })
  const { getByText, queryByText } = await openPage(
    { republishRestoredList, rebuildRestoredList },
    'project',
  )
  expect(queryByText('Rebuild list')).toBeNull()
  fireEvent.click(getByText('Republish'))
  await settle()
  expect(republishRestoredList).toHaveBeenCalledExactlyOnceWith('team', 'project', 'activations')
  expect(getByText(/computer that read the latest version/i)).toBeTruthy()
  fireEvent.click(getByText('Rebuild list'))
  expect(getByText(/stay off/i)).toBeTruthy()
  expect(rebuildRestoredList).not.toHaveBeenCalled()
  fireEvent.click(getByText('Cancel'))
  expect(queryByText('Rebuild and publish')).toBeNull()
  fireEvent.click(getByText('Rebuild list'))
  fireEvent.click(getByText('Rebuild and publish'))
  await settle()
  expect(rebuildRestoredList).toHaveBeenCalledExactlyOnceWith('team', 'project', 'activations', 3)
})

it.each(['account', 'server', 'version'])('drops rebuild on %s change', async (what) => {
  const republishRestoredList = vi.fn().mockResolvedValue(originalNeeded)
  const rebuildRestoredList = vi.fn()
  const { getByText, queryByText } = await openPage(
    { republishRestoredList, rebuildRestoredList },
    'project',
  )
  fireEvent.click(getByText('Republish'))
  await settle()
  fireEvent.click(getByText('Rebuild list'))
  const snapshot = useTeamsStore.getState().snapshot!
  const team = snapshot.byTeamId.team!
  const changed = {
    ...team,
    summary: {
      ...team.summary,
      ...(what === 'account' ? { myAccountId: 'another' } : {}),
      ...(what === 'server' ? { instanceId: 'another' } : {}),
    },
    restoredLists: team.restoredLists?.map((list) =>
      what === 'version' ? { ...list, publishedVersion: 4 } : list,
    ),
  }
  act(() => useTeamsStore.setState({ snapshot: { ...snapshot, byTeamId: { team: changed } } }))
  expect(queryByText('Rebuild and publish')).toBeNull()
  expect(queryByText('Rebuild list')).toBeNull()
  expect(rebuildRestoredList).not.toHaveBeenCalled()
})

it.each(['missing API', 'no version', 'incomplete history'])(
  'does not offer a rebuild with %s',
  async (why) => {
    const incomplete = why === 'incomplete history'
    const failure = incomplete ? { ok: false, code: 'list_withdrawals_incomplete' } : originalNeeded
    const republishRestoredList = vi.fn().mockResolvedValue(failure)
    const api = why === 'missing API' ? {} : { rebuildRestoredList: vi.fn() }
    const { getByText, queryByText } = await openPage(
      { republishRestoredList, ...api },
      why === 'no version' ? null : 'project',
    )
    fireEvent.click(getByText('Republish'))
    await settle()
    expect(queryByText('Rebuild list')).toBeNull()
    expect(getByText(incomplete ? /complete withdrawal history/i : /latest version/i)).toBeTruthy()
  },
)

it('submits a project recovery replacement only once while the answer is pending', async () => {
  const verifyGroups = [1, 2, 3, 4].map((index) => ({ index, expected: 'EX0' + index }))
  const pending = Promise.withResolvers<{ ok: true; data: undefined }>()
  const rotateProjectRecoveryCode = vi.fn(() => pending.promise)
  const { getByText, container } = await openPage({
    prepareRecoveryCode: vi.fn().mockResolvedValue({
      ok: true,
      data: { code: 'sample', draftToken: 'token', verifyGroups, fingerprint: 'sample' },
    }),
    rotateProjectRecoveryCode,
  })
  fireEvent.click(getByText('Rotate project recovery code'))
  await settle()
  for (const { index, expected } of verifyGroups) {
    fireEvent.change(container.querySelector('#rc-group-token-' + index)!, {
      target: { value: expected },
    })
  }
  const last = container.querySelector('#rc-group-token-4')!
  fireEvent.keyDown(last, { key: 'Enter' })
  fireEvent.keyDown(last, { key: 'Enter' })
  await act(async () => pending.resolve({ ok: true, data: undefined }))
  expect(rotateProjectRecoveryCode).toHaveBeenCalledTimes(1)
})
