import { cleanup, fireEvent, render } from '@testing-library/react'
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

async function openPage(teams: Partial<TeamsApi>, scope?: string | null, role = 'lead') {
  await applyLanguage('en')
  seedStores()
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams } })
  const lockState = { level: 'none' }
  const team = {
    summary: {
      teamId: 'team',
      name: 'Example',
      myRole: 'admin',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState,
    },
    members: [],
    projects: [{ ...info, myRole: role, lockState, members: [], writesPaused: false }],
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
      { projectId: 'project', kind: 'activations' },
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
