import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { IslandState } from '@shared/island'
import { IslandSettings } from '@renderer/features/marketplace/native-island-settings'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'

const kettu = window.kettu
const settings = useSettingsStore.getState().settings

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
  useSettingsStore.setState({ settings })
})

async function setup(status: () => Promise<IslandState>) {
  await applyLanguage('en')
  const update = vi.fn()
  const displays = vi.fn(async () => [])
  const listeners = new Set<(state: IslandState) => void>()
  const emit = (state: IslandState) =>
    act(async () => listeners.forEach((listener) => listener(state)))
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: {
      ...kettu,
      settings: { ...kettu.settings, update },
      island: {
        status,
        onChanged(listener: (state: IslandState) => void) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        displays,
      },
    },
  })
  const islandDisplay = { mode: 'fixed', displayId: 4, name: 'Studio' } as const
  useSettingsStore.setState({
    settings: { ...settings, notifications: { ...settings.notifications, islandDisplay } },
  })
  return { ...render(<IslandSettings installed />), emit, displays, update }
}

it('shows the saved display only while the installed island helper advertises display support', async () => {
  const { container, rerender, emit, displays, update } = await setup(async () => ({
    state: 'running',
  }))
  expect(container.querySelector('.mkt-line b')?.textContent).toBe('Display cutout style')
  expect(screen.getByText('Approve requests on the island')).toBeTruthy()
  expect(screen.queryByText('Display')).toBeNull()
  expect(displays).not.toHaveBeenCalled()

  await emit({ state: 'running', supportsDisplay: true })
  expect(screen.getByText('Studio (disconnected)')).toBeTruthy()
  await emit({ state: 'starting' })
  expect(screen.queryByText('Display')).toBeNull()
  await emit({ state: 'running' })
  expect(screen.queryByText('Display')).toBeNull()
  await emit({ state: 'running', supportsDisplay: true })
  expect(screen.getByText('Studio (disconnected)')).toBeTruthy()
  rerender(<IslandSettings installed={false} />)
  expect(screen.queryByText('Display')).toBeNull()
  expect(update).not.toHaveBeenCalled()
})

it('ignores a late display capability from a previous island helper', async () => {
  const old = Promise.withResolvers<IslandState>()
  const { emit } = await setup(() => old.promise)
  await emit({ state: 'running' })
  await act(async () => old.resolve({ state: 'running', supportsDisplay: true }))
  expect(screen.queryByText('Display')).toBeNull()
})
