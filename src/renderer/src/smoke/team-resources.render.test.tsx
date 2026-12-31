import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import TeamResourcesPage from '@renderer/features/team/team-resources-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useTeamsStore } from '@renderer/stores/teams'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
  platform: 'linux',
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const initial = useTeamsStore.getState()

afterEach(() => {
  cleanup()
  useTeamsStore.setState(initial)
})

it.each([2, 3])('keeps focus and selection together across %i resource tabs', async (count) => {
  await applyLanguage('en')
  seedStores()
  const detail = {
    summary: {
      teamId: 'team',
      name: 'Example',
      myRole: 'owner',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState: { level: 'none' },
    },
    projects: [],
    resources: [
      {
        resourceId: 'guide',
        name: 'Guide',
        kind: 'skill',
        scope: 'team',
        version: 1,
        body: 'Original',
        createdAt: '2026-01-01T00:00:00Z',
        withdrawn: null,
      },
    ],
  }
  useTeamsStore.setState({ loaded: true, snapshot: { byTeamId: { team: detail } } as never })
  const view = render(
    <TooltipProvider>
      <TeamResourcesPage teamId="team" />
    </TooltipProvider>,
  )
  fireEvent.click(view.getByRole('button', { name: count === 2 ? 'Publish…' : 'Edit' }))
  const editor = view.getByRole('textbox', { name: 'Content' })
  fireEvent.change(editor, { target: { value: 'Updated' } })
  const tabs = within(view.getByRole('tablist')).getAllByRole('tab')
  expect(tabs).toHaveLength(count)
  const panel = view.getByRole('tabpanel')
  expect(panel.id).toBeTruthy()
  tabs.forEach((tab, index) => {
    expect(tab.getAttribute('aria-setsize')).toBe(String(count))
    expect(tab.getAttribute('aria-posinset')).toBe(String(index + 1))
    expect(tab.getAttribute('aria-controls')).toBe(panel.id)
  })

  const move = async (key: string, target: number) => {
    fireEvent.keyDown(document.activeElement!, { key })
    await settle()
    expect(document.activeElement).toBe(tabs[target])
    expect(view.getByRole('tab', { selected: true })).toBe(tabs[target])
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[target]])
    expect(view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabs[target]!.id)
  }
  tabs[0]!.focus()
  await move('ArrowLeft', count - 1)
  await move('ArrowRight', 0)
  await move('ArrowRight', 1)
  expect(view.queryByRole('textbox', { name: 'Content' })).toBeNull()
  expect(within(panel).getByText('Updated', { ignore: '[hidden]' })).toBeTruthy()
  await move('ArrowLeft', 0)
  await move('End', count - 1)
  await move('Home', 0)
  expect(view.getByRole('textbox', { name: 'Content' })).toBe(view.getByDisplayValue('Updated'))
})
