// Render smoke test for #13480: when moving a Kettu-managed custom agent's folder to Trash
// fails, Settings > Agents surfaces the failure reason clearly and offers explicit user-confirmed
// recovery by removing only the agent entry and keeping its folder.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { DangerGroup } from '@renderer/features/settings/agent-danger'
import { applyLanguage } from '@renderer/lib/i18n'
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
let removeAgentMock: ReturnType<
  typeof vi.fn<(agentId: string, trash: boolean) => Promise<void>>
>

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

async function triggerTrashRemove(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  await settle()
  fireEvent.click(screen.getByText('Also move its config folder to Trash'))
  await settle()
  expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await settle()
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

    await triggerTrashRemove()

    await waitFor(() => {
      expect(screen.getAllByText(/Failed to perform delete operation/).length).toBeGreaterThan(0)
    })
    expect(screen.getByText(customAgent.configDir!.runs)).toBeTruthy()
    expect(useViewStore.getState().settings.item).toBe(customAgent.id)

    expect(screen.queryByRole('button', { name: 'Delete permanently & remove' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep folder & remove from list' }))
    await waitFor(() => {
      expect(removeAgentMock).toHaveBeenCalledTimes(2)
    })

    expect(removeAgentMock).toHaveBeenNthCalledWith(1, customAgent.id, true)
    expect(removeAgentMock).toHaveBeenNthCalledWith(2, customAgent.id, false)
    expect(useViewStore.getState().settings.item).toBeNull()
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

    await triggerTrashRemove()

    await waitFor(() => {
      expect(screen.getAllByText(/Failed to perform delete operation/).length).toBeGreaterThan(0)
    })

    // Cancelling keeps a clear inline alert and lets the user reopen the fallback choices.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toContain('Failed to perform delete operation')

    fireEvent.click(screen.getByRole('button', { name: 'Choose fallback…' }))
    await settle()

    // A failed registration change must not be described as another trash failure.
    fireEvent.click(screen.getByRole('button', { name: 'Keep folder & remove from list' }))
    await waitFor(() => {
      expect(screen.getAllByText(/EBUSY: resource busy or locked/).length).toBeGreaterThan(0)
    })
    expect(useViewStore.getState().settings.item).toBe(customAgent.id)

    expect(screen.queryByRole('button', { name: 'Choose fallback…' })).toBeNull()
    expect(removeAgentMock).toHaveBeenNthCalledWith(2, customAgent.id, false)
    fireEvent.click(screen.getByRole('button', { name: 'Remove…' }))
    await settle()
    const checkbox = screen.getByRole('checkbox')
    if (checkbox.getAttribute('aria-checked') === 'true') fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => {
      expect(removeAgentMock).toHaveBeenCalledTimes(3)
    })

    expect(removeAgentMock).toHaveBeenNthCalledWith(3, customAgent.id, false)
    expect(useViewStore.getState().settings.item).toBeNull()
  })
})
