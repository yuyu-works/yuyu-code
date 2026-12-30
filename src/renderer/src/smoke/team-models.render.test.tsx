import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamModelsPage from '@renderer/features/team/team-models-page'
import { useTeamsStore } from '@renderer/stores/teams'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores } from './fixtures'

vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))
const initial = useTeamsStore.getState()
const original = window.kettu.teamTasks
afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
  Object.assign(window.kettu, { teamTasks: original })
})
async function show(myRole: string) {
  await applyLanguage('en')
  seedStores()
  const detail = {
    summary: { myRole, teamId: 'team', myAccountId: 'me', name: 'Studio', connection: 'online' },
    projects: [{ myRole: 'lead' }],
  }
  useTeamsStore.setState({ loaded: true, snapshot: { byTeamId: { team: detail } } as never })
  const modelPolicy = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, data: { modelOrigins: [], policyVersion: 2 } })
  const inspectOrigin = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { state: 'private', suggested: ['10.0.0.2/32'] } })
  Object.assign(window.kettu, { teamTasks: { modelPolicy, inspectOrigin } })
  render(
    <TooltipProvider>
      <TeamModelsPage teamId="team" />
    </TooltipProvider>,
  )
  await screen.findByText(/No model services/)
  return { modelPolicy, inspectOrigin }
}
it('a project lead sees the list without controls', async () => {
  await show('member')
  expect(screen.getByText(/Only an owner/)).toBeTruthy()
  expect(screen.queryByText('Add the first service')).toBeNull()
})
it('keeps only an origin, suggests a narrow network and lets the member review both lists', async () => {
  const { modelPolicy, inspectOrigin } = await show('admin')
  fireEvent.click(screen.getByText('Add the first service'))
  fireEvent.change(screen.getByLabelText('Service URL'), {
    target: { value: 'https://Models.example:443/v1?x=1' },
  })
  await waitFor(() => expect(screen.getByDisplayValue('10.0.0.2/32')).toBeTruthy())
  expect(inspectOrigin).toHaveBeenCalledWith({
    teamId: 'team',
    myAccountId: 'me',
    origin: 'https://models.example',
  })
  modelPolicy.mockResolvedValueOnce({
    ok: true,
    data: { conflict: true, modelOrigins: [{ origin: 'https://other.example' }], policyVersion: 3 },
  })
  fireEvent.click(screen.getByText('Save list'))
  await screen.findByText(/Someone saved/)
  expect(modelPolicy).toHaveBeenLastCalledWith({
    teamId: 'team',
    myAccountId: 'me',
    replace: {
      modelOrigins: [{ origin: 'https://models.example', cidrs: ['10.0.0.2/32'] }],
      policyVersion: 2,
    },
  })
  expect(screen.getAllByText('https://other.example').length).toBeGreaterThan(0)
  expect(screen.getByText('https://models.example')).toBeTruthy()
  expect(modelPolicy).toHaveBeenCalledTimes(2)
})
