import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Root } from '@renderer/app/root'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { approvals, useStrayApprovals, type StrayApproval } from '@renderer/stores/pair-approvals'
import { useSettingsStore } from '@renderer/stores/settings'
import { seedStores, settle } from './fixtures'

it('keeps a queued approval protected through a failed first load and retry', async () => {
  seedStores()
  await applyLanguage('en')
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
  }))
  const listen = vi.spyOn(approvals, 'listen')
  const decline = vi.fn()
  const agree = vi.fn()
  const question: StrayApproval = {
    approval: {
      state: 'asking',
      asked: {
        kind: 'ssh',
        approvalId: 'queued',
        targetLabel: 'sample.invalid',
        accountLabel: null,
        expiresAt: Date.now() + 60_000,
      },
    },
    adding: { agree, decline, close: vi.fn(), call: vi.fn(), pair: vi.fn() },
  }
  const fail = vi.fn(() => {
    throw new Error('Offline chunk')
  })
  vi.doMock('@renderer/features/settings/add-approval-dialog', fail)
  const button = (text: string) =>
    getProtectedOverlayRoots()
      .flatMap((root) => [...root.querySelectorAll('button')])
      .find((item) => item.textContent?.trim() === text)
  try {
    render(<Root />)
    await settle()
    expect(listen).toHaveBeenCalledTimes(1)
    expect(fail).not.toHaveBeenCalled()
    act(() => useStrayApprovals.setState({ strays: [question] }))
    await settle()
    expect(fail).toHaveBeenCalledOnce()
    expect(agree).not.toHaveBeenCalled()
    expect(decline).not.toHaveBeenCalled()
    vi.doUnmock('@renderer/features/settings/add-approval-dialog')
    fireEvent.click(button(i18n.t('common:actions.retry'))!)
    await settle()
    expect(
      getProtectedOverlayRoots().some((root) => root.textContent?.includes('sample.invalid')),
    ).toBe(true)
    fireEvent.click(button(i18n.t('common:actions.cancel'))!)
    expect(decline).toHaveBeenCalledOnce()
    expect(agree).not.toHaveBeenCalled()
    expect(listen).toHaveBeenCalledTimes(1)
  } finally {
    cleanup()
    useStrayApprovals.setState({ strays: [] })
    vi.doUnmock('@renderer/features/settings/add-approval-dialog')
    listen.mockRestore()
  }
})
