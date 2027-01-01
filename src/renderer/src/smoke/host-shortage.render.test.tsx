import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HostShortageAnswer } from '@shared/yuyu/host-shortage'
import {
  hostShortageOpened,
  receiveAppIssue,
  useHostShortageStore,
  useShortage,
} from '@renderer/stores/host-shortage'

const ask = vi.fn()
vi.mock('@renderer/lib/host', () => ({
  hostAt: (_id: string | null, method: string) =>
    method === 'host.shortage.watch' ? ask() : Promise.resolve(),
  errorMessage: String,
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useHostShortageStore.setState({ app: {} })
})

async function watch(hostId: string | null, answer: HostShortageAnswer) {
  ask.mockResolvedValue(answer)
  const { result } = renderHook(() => useShortage(hostId))
  await act(async () => {})
  return result
}

it('learns of an existing suspension when a new window first watches', async () => {
  const result = await watch('studio', { shortage: null, app: 'suspended' })
  expect(result.current.app).toBe('suspended')
})

it('restores an early app event cleared on connection when the watch is renewed', async () => {
  const result = await watch('studio', { shortage: null })
  act(() => receiveAppIssue('studio', 'suspended'))
  expect(result.current.app).toBe('suspended')
  act(() => receiveAppIssue('studio', null)) // connected
  expect(result.current.app).toBeUndefined()
  ask.mockResolvedValue({ shortage: null, app: 'suspended' })
  await act(async () => hostShortageOpened('studio'))
  expect(result.current.app).toBe('suspended')
})

it('clears a suspension after the web client reconnects to a recovered computer', async () => {
  const result = await watch(null, { shortage: null, app: null })
  act(() => receiveAppIssue(null, 'suspended'))
  expect(result.current.app).toBe('suspended')
  ask.mockResolvedValue({ shortage: null, app: null })
  await act(async () => hostShortageOpened(null))
  expect(result.current.app).toBeUndefined()
})

it('keeps the last app event when an older computer says nothing about its app', async () => {
  receiveAppIssue('studio', 'suspended')
  const result = await watch('studio', { shortage: null })
  expect(result.current.app).toBe('suspended')
  ask.mockRejectedValueOnce(Object.assign(new Error('Unknown method'), { code: 'unknown_method' }))
  await act(async () => hostShortageOpened('studio'))
  expect(result.current.app).toBe('suspended')
})

it('renews each visible computer once while its watch is pending', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<HostShortageAnswer>()
  ask.mockClear().mockReturnValue(pending.promise)
  const main = renderHook(() => useShortage(null))
  renderHook(() => useShortage(null))
  renderHook(() => useShortage('studio'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180_000)
    hostShortageOpened(null)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(ask).toHaveBeenCalledTimes(2)
  await act(async () => pending.resolve({ shortage: null, app: 'suspended' }))
  expect(main.result.current.app).toBe('suspended')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(ask).toHaveBeenCalledTimes(4)
})
