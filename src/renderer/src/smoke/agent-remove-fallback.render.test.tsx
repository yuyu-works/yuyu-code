// Render smoke test for #13480: when moving a Kettu-managed custom agent's folder to Trash
// fails, Settings > Agents surfaces the failure reason clearly and offers explicit user-confirmed
// recovery by removing only the agent entry and keeping its folder.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { DangerGroup } from '@renderer/features/settings/agent-danger'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { openAgentSettings, useViewStore } from '@renderer/stores/view'
import { useAgentsStore } from '@renderer/stores/agents'
import { seedStores, settle } from './fixtures'

function makeCustomAgent(): AgentStatus {
  const base = Object.values(useAgentsStore.getState().byId)[0]!
  return {
    ...base,
    id: 'codebuddy~agent',
    harnessId: 'codebuddy',
    harnessName: 'Codebuddy Code',
    name: 'Agent',
    isDefault: false,
    disabled: true,
    registered: true,
    configDir: {
      runs: 'C:\\Users\\Alice\\.kettu\\agents\\codebuddy~agent',
      active: 'C:\\Users\\Alice\\.kettu\\agents\\codebuddy~agent',
      created: true,
    },
    account: null,
  }
}

let customAgent: AgentStatus
let removeAgentMock: ReturnType<typeof vi.fn<(agentId: string, trash: boolean) => Promise<void>>>

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  customAgent = makeCustomAgent()
  openAgentSettings(customAgent.id)
  removeAgentMock = vi.fn()
  Object.defineProperty(window.kettu, 'settings', {
    value: {
      ...window.kettu.settings,
      removeAgent: removeAgentMock,
    },
    configurable: true,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

function protectedDialog(title: string) {
  return waitFor(() => {
    const dialogs = queryProtectedOverlayLayers('[role="alertdialog"]')
    expect(dialogs).toHaveLength(1)
    const [dialog] = dialogs
    if (!(dialog instanceof HTMLElement)) throw new Error('Missing protected agent dialog')
    const controls = within(dialog)
    expect(controls.getByText(title)).toBeTruthy()
    return controls
  })
}

async function recoveryDialog() {
  const dialog = await protectedDialog('Couldn’t move folder to Trash')
  expect(dialog.getByText(/Failed to perform delete operation/)).toBeTruthy()
  const folder = customAgent.configDir?.runs
  if (!folder) throw new Error('Missing managed agent folder')
  expect(dialog.getByText(folder)).toBeTruthy()
  expect(dialog.queryByRole('button', { name: 'Delete permanently & remove' })).toBeNull()
  expect(dialog.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  expect(dialog.getByRole('button', { name: 'Keep folder & remove from list' })).toBeTruthy()
  return dialog
}

async function triggerTrashRemove() {
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  const dialog = await protectedDialog('Remove Agent?')
  expect(dialog.getByRole('checkbox').getAttribute('aria-checked')).toBe('false')
  fireEvent.click(dialog.getByText('Also move its config folder to Trash'))
  expect(dialog.getByRole('checkbox').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(dialog.getByRole('button', { name: 'Remove' }))
  return recoveryDialog()
}

describe('Settings > Agents custom agent remove trash fallback (#13480)', () => {
  it('surfaces trash failure details and removes only the registration on request', async () => {
    removeAgentMock
      .mockRejectedValueOnce(
        new Error(
          'Could not delete folder C:\\Users\\Alice\\.kettu\\agents\\codebuddy~agent: Failed to perform delete operation',
        ),
      )
      .mockResolvedValueOnce(undefined)

    render(
      <TooltipProvider>
        <DangerGroup status={customAgent} />
      </TooltipProvider>,
    )
    await settle()

    const recovery = await triggerTrashRemove()
    expect(useViewStore.getState().settings.item).toBe(customAgent.id)

    expect(screen.queryByRole('button', { name: 'Delete permanently & remove' })).toBeNull()
    fireEvent.click(recovery.getByRole('button', { name: 'Keep folder & remove from list' }))
    await waitFor(() => {
      expect(removeAgentMock).toHaveBeenCalledTimes(2)
      expect(useViewStore.getState().settings.item).toBeNull()
    })

    expect(removeAgentMock).toHaveBeenNthCalledWith(1, customAgent.id, true)
    expect(removeAgentMock).toHaveBeenNthCalledWith(2, customAgent.id, false)
  })

  it('can reopen the recovery dialog after cancelling and retry after a failed removal', async () => {
    removeAgentMock
      .mockRejectedValueOnce(new Error('Failed to perform delete operation'))
      .mockRejectedValueOnce(new Error('EBUSY: resource busy or locked'))
      .mockResolvedValueOnce(undefined)

    render(
      <TooltipProvider>
        <DangerGroup status={customAgent} />
      </TooltipProvider>,
    )
    await settle()

    const recovery = await triggerTrashRemove()

    // Cancelling keeps a clear inline alert and lets the user reopen the fallback choices.
    fireEvent.click(recovery.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(queryProtectedOverlayLayers('[role="alertdialog"]')).toHaveLength(0)
    })
    expect(removeAgentMock).toHaveBeenCalledTimes(1)
    expect(removeAgentMock).toHaveBeenNthCalledWith(1, customAgent.id, true)
    expect(useViewStore.getState().settings.item).toBe(customAgent.id)
    expect(screen.getByRole('alert').textContent).toContain('Failed to perform delete operation')

    fireEvent.click(screen.getByRole('button', { name: 'Choose fallback…' }))
    const reopened = await recoveryDialog()

    // A failed registration change must not be described as another trash failure.
    fireEvent.click(reopened.getByRole('button', { name: 'Keep folder & remove from list' }))
    await waitFor(() => {
      expect(queryProtectedOverlayLayers('[role="alertdialog"]')).toHaveLength(0)
      expect(screen.getByRole('alert').textContent).toContain('EBUSY: resource busy or locked')
    })
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t remove Agent')
    expect(useViewStore.getState().settings.item).toBe(customAgent.id)

    expect(screen.queryByRole('button', { name: 'Choose fallback…' })).toBeNull()
    expect(removeAgentMock).toHaveBeenNthCalledWith(2, customAgent.id, false)
    fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
    const retry = await protectedDialog('Remove Agent?')
    const checkbox = retry.getByRole('checkbox')
    if (checkbox.getAttribute('aria-checked') === 'true') {
      fireEvent.click(retry.getByText('Also move its config folder to Trash'))
    }
    await waitFor(() => {
      expect(retry.getByRole('checkbox').getAttribute('aria-checked')).toBe('false')
    })
    fireEvent.click(retry.getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(removeAgentMock).toHaveBeenCalledTimes(3)
      expect(useViewStore.getState().settings.item).toBeNull()
    })

    expect(removeAgentMock).toHaveBeenNthCalledWith(3, customAgent.id, false)
  })
})
