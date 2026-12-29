import { act, cleanup, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import type { WebLockManager } from '@renderer/web/lock'
import { WebLockScreen } from '@renderer/web/lock-screen'

// yuyu: The stored cooldown keeps expiring while drawing is paused.
it('enables the lock input when the cooldown expired while the page was hidden', async () => {
  await applyLanguage('en')
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let remaining = 5_000
  const lockManager = { getCooldownRemainingMs: async () => remaining } as WebLockManager
  const onUnlocked = vi.fn()
  const input = () => queryProtectedOverlayLayers('input[type="password"]')[0]
  try {
    await act(async () => {
      render(<WebLockScreen lockManager={lockManager} onUnlocked={onUnlocked} />)
    })
    expect(input()).toHaveProperty('disabled', true)
    act(() => {
      hidden.mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    remaining = 0
    await act(async () => {
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(input()).toHaveProperty('disabled', false)
    expect(onUnlocked).not.toHaveBeenCalled()
  } finally {
    cleanup()
    hidden.mockRestore()
    vi.useRealTimers()
  }
})
