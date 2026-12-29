import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { CopyButton } from '@renderer/features/git/copy-button'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function mountButton() {
  const { getByRole, unmount } = render(
    <TooltipProvider>
      <CopyButton label="Copy" text="commit" />
    </TooltipProvider>,
  )
  const button = getByRole('button')
  const copy = () =>
    act(async () => {
      fireEvent.click(button)
    })
  return { copy, unmount }
}

it('restarts the confirmation timer on each successful copy', async () => {
  const { copy } = mountButton()
  await copy()
  act(() => vi.advanceTimersByTime(1000))
  await copy()
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(1499))
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(1))
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the confirmation timer when the button unmounts', async () => {
  const { copy, unmount } = mountButton()
  await copy()
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('starts no timer when the clipboard finishes after unmount', async () => {
  const write = Promise.withResolvers<void>()
  vi.mocked(navigator.clipboard.writeText).mockReturnValueOnce(write.promise)
  const { copy, unmount } = mountButton()
  await copy()
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('commit')
  unmount()
  await act(async () => {
    write.resolve()
  })
  expect(vi.getTimerCount()).toBe(0)
})
