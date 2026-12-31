import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { dismissToast, showToast, Toaster, useToastArea } from '@renderer/components/ui/toast'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import InboxToastHost from '@renderer/features/inbox/inbox-toast'
import { seedStores, settle } from './fixtures'

afterEach(() => {
  cleanup()
  useInboxUiStore.getState().dismissInboxToast()
  vi.restoreAllMocks()
})

function Area({ active }: { active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useToastArea('main', ref, active)
  return (
    <div ref={ref} data-area>
      <InboxToastHost />
      <Toaster />
    </div>
  )
}

it.each([true, false])('keeps notices below the inbox toast with a main area: %s', async (area) => {
  seedStores()
  const measure = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches('[data-area]')) return new DOMRect(0, 0, 640, 600)
    if (this.matches('[data-kettu-region="inbox-toast"]')) return new DOMRect(110, 52, 420, 72)
    return measure.call(this)
  })
  const inbox = () =>
    useInboxUiStore.getState().showInboxToast({
      itemId: 'notice',
      sessionId: 'session',
      senderKey: 'sender',
      hostId: null,
      senderName: 'Stock',
      title: 'Check quantities',
      kind: 'hand_off',
    })
  if (!area) inbox()
  render(<Area active={area} />)
  const anchor = () => document.querySelector<HTMLElement>('[data-kettu-slot="toast"]')!
  const top = () => Number.parseFloat(anchor().style.inset)
  let id!: ReturnType<typeof showToast>
  act(() => {
    id = showToast('Session finished')
  })
  try {
    await settle()
    if (area) {
      expect(top()).toBeLessThan(100)
      act(inbox)
    }
    await settle()
    expect(anchor().dataset.toastPlacement).toBe('top')
    expect(top()).toBeGreaterThanOrEqual(124 + 8 - 20)
    expect(anchor().style.clipPath).toContain('inset(')
    act(() => useInboxUiStore.getState().dismissInboxToast())
    await settle()
    expect(top()).toBeLessThan(100)
    expect(anchor().style.clipPath).toBe('')
  } finally {
    act(() => dismissToast(id))
  }
})
