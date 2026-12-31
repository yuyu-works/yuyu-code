import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useSending } from '@renderer/features/team/tasks/store'

it('allows another action after the current task action throws', async () => {
  const { result, unmount } = renderHook(useSending)
  await act(async () => {
    await result.current.send('save', async () => {
      throw new Error('Interrupted')
    })
  })
  expect(result.current.sending).toBeNull()
  expect(result.current.failure?.code).toBe('service')
  unmount()
})
