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

it('marks only invalid addresses and networks and clears errors after editing', async () => {
  const { inspectOrigin, modelPolicy } = await show('admin')
  fireEvent.click(screen.getByText('Add the first service'))
  const url = screen.getByLabelText('Service URL')
  const networks = screen.getByLabelText('Networks')
  const fill = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
  fill(url, 'http://models.example')
  expect(url.getAttribute('aria-invalid')).toBe('true')
  inspectOrigin.mockResolvedValueOnce({ ok: true, data: { state: 'local', suggested: [] } })
  fill(url, 'https://localhost')
  await waitFor(() => expect(inspectOrigin).toHaveBeenCalledTimes(1))
  expect(url.getAttribute('aria-invalid')).toBe('true')
  fill(url, 'https://models.example')
  await screen.findByDisplayValue('10.0.0.2/32')
  expect(url.hasAttribute('aria-invalid')).toBe(false)
  for (const range of [
    'bad',
    '10.0.0.0/33',
    '10.0.0.1/24',
    'fd12::/129',
    '10.0.0.0/8,10.0.0.0/8',
    Array.from({ length: 33 }, (_, i) => '10.0.0.' + i + '/32').join(','),
  ]) {
    fill(networks, range)
    expect(networks.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('Save list').closest('button')?.disabled).toBe(true)
  }
  fill(networks, '10.0.0.0/24, fd12::/64')
  expect(networks.hasAttribute('aria-invalid')).toBe(false)
  modelPolicy.mockResolvedValueOnce({
    ok: true,
    data: { modelOrigins: [{ origin: 'https://models.example' }], policyVersion: 3 },
  })
  fireEvent.click(screen.getByText('Save list'))
  fireEvent.click(await screen.findByText('Add service'))
  const next = screen.getByLabelText('Service URL')
  fill(next, 'https://models.example/v1')
  expect(next.getAttribute('aria-invalid')).toBe('true')
})
