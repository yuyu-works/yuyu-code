import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Toaster } from '@renderer/components/ui/toast'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { openSettings, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  ['en', 'Delete records', 'Detailed records deleted'],
  ['zh-CN', '删除记录', '已删除详细记录'],
] as const)(
  'shows the deletion toast above Advanced settings (%s)',
  async (locale, label, message) => {
    applyLanguage(locale)
    seedStores()
    const clear = vi.spyOn(LOCAL_SCOPE.api.diagnostics, 'clearVerbose').mockResolvedValue(undefined)
    openSettings('advanced')
    const { container } = render(
      <div className="ui-as kettu-settings">
        <SettingsContent />
        <Toaster />
      </div>,
    )
    await settle()
    const remove = container.querySelector<HTMLButtonElement>(
      '[data-setting-row="detailed-records"] button:not([role="switch"])',
    )
    expect(remove?.textContent).toBe(label)
    fireEvent.click(remove!)
    expect(clear).toHaveBeenCalledTimes(1)
    const findToast = () => document.querySelector('[data-toast-id]:not([data-removing])')
    await waitFor(() => expect(findToast()?.textContent).toContain(message))
    fireEvent.click(Array.from(findToast()!.querySelectorAll('button')).at(-1)!)
    await waitFor(() => expect(findToast()).toBeNull())
    expect(useViewStore.getState().settings.open).toBe(true)
  },
)
