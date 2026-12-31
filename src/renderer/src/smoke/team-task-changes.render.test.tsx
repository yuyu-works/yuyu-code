import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { CopyChanges } from '@renderer/features/team/tasks/copy-changes'
import { useTeamsStore } from '@renderer/stores/teams'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores } from './fixtures'

const original = useTeamsStore.getState()
const { teamTasks, dialogs } = window.kettu
afterEach(() => {
  cleanup()
  useTeamsStore.setState(original)
  Object.assign(window.kettu, { teamTasks, dialogs })
})
const request = {
  teamId: 't',
  projectId: 'p',
  taskId: 'one',
  attemptId: 'local',
  myAccountId: 'me',
}
async function show(account: string) {
  await applyLanguage('en')
  seedStores()
  useTeamsStore.setState({
    loaded: true,
    snapshot: {
      byTeamId: { t: { summary: { myAccountId: account, connection: 'online' } } },
    } as never,
  })
  const patch = new Uint8Array([1, 2]).buffer
  const copyChanges = vi.fn(async () => ({
    ok: true,
    data: {
      committed: [{ path: 'a.txt', bytes: 56, kind: 'text', patch: '+hello' }],
      pending: [{ path: 'img.png', bytes: 3000, kind: 'binary', patch: null }],
      sensitive: true,
      fileCount: 2,
      limited: false,
      patch,
    },
  }))
  const exportFile = vi.fn(async () => true)
  Object.assign(window.kettu, { teamTasks: { copyChanges }, dialogs: { exportFile } })
  render(
    <TooltipProvider>
      <CopyChanges request={request} />
    </TooltipProvider>,
  )
  return { copyChanges, exportFile, patch }
}
it('saves the reviewed bytes only after showing the count and warning', async () => {
  const { copyChanges, exportFile, patch } = await show('me')
  fireEvent.click(await screen.findByText('Export patch…'))
  expect(screen.getAllByText(/may contain a key/).length).toBeGreaterThan(0)
  expect(screen.getAllByText(/includes 2 files/).length).toBeGreaterThan(0)
  expect(exportFile).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByText('Choose where to save'))
  await waitFor(() => expect(exportFile).toHaveBeenCalledWith('team-task.patch', patch))
  expect(copyChanges).toHaveBeenCalledTimes(1)
  expect(copyChanges).toHaveBeenCalledWith(request)
})
it('never asks for changes under the next account', async () => {
  const { copyChanges } = await show('other')
  expect(screen.getByText(/can’t read this copy/)).toBeTruthy()
  expect(copyChanges).not.toHaveBeenCalled()
})
