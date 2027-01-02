import { setImmediate } from 'node:timers/promises'
import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import { expect, it, vi } from 'vitest'
import { AgentRequestError, type SessionOptions, type SessionSetup } from '../connection'
import { DoubaoLoads } from './doubao-load'

const busy = () =>
  new AgentRequestError('agent_error', 'Busy', -32901, { reason: 'session_already_open' })
const setup: SessionSetup = { config: [] }
const chunk = (text: string): SessionUpdate => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
})

function fixture() {
  const deliver = vi.fn()
  const loads = new DoubaoLoads(deliver)
  const run = vi.fn(async (): Promise<SessionSetup> => {
    throw busy()
  })
  const load = (id: string, options: SessionOptions = {}) =>
    loads.load(id, options, [], run, async () => {})
  async function closeDuringLoad(id: string, failure?: Error) {
    const result = Promise.withResolvers<SessionSetup>()
    run.mockImplementationOnce(() => result.promise)
    const stop = new AbortController()
    const opened = load(id, { signal: stop.signal })
    expect(loads.buffer(id, chunk('first'))).toBe(true)
    stop.abort()
    await expect(opened).rejects.toBe(stop.signal.reason)
    expect(loads.buffer(id, chunk('last'))).toBe(true)
    if (failure) result.reject(failure)
    else result.resolve(setup)
    await setImmediate()
  }
  return { loads, load, closeDuringLoad, run, deliver }
}

it('replays a finished Doubao load once when the user opens the import twice', async () => {
  const t = fixture()
  await t.closeDuringLoad('a')
  expect(t.deliver).not.toHaveBeenCalled()
  const both = await Promise.all([t.load('a'), t.load('a')])
  expect(both).toEqual([setup, setup])
  expect(t.run).toHaveBeenCalledOnce()
  expect(t.deliver.mock.calls).toEqual([
    ['a', chunk('first')],
    ['a', chunk('last')],
  ])
  await expect(t.load('a')).rejects.toMatchObject({ data: { reason: 'session_already_open' } })
  expect(t.deliver).toHaveBeenCalledTimes(2)
})

it('retries a failed background load without replaying its partial history', async () => {
  const t = fixture()
  await t.closeDuringLoad('a', new Error('load failed'))
  expect(t.loads.has('a')).toBe(false)
  t.run.mockResolvedValueOnce(setup)
  await expect(t.load('a')).resolves.toBe(setup)
  expect(t.run).toHaveBeenCalledTimes(2)
  expect(t.deliver).not.toHaveBeenCalled()
})

it('keeps only the latest unclaimed replay and leaves it for a non-quiet load', async () => {
  const t = fixture()
  await t.closeDuringLoad('a')
  await t.closeDuringLoad('b')
  await expect(t.load('a')).rejects.toMatchObject({ data: { reason: 'session_already_open' } })
  await t.load('b', { quiet: true })
  expect(t.deliver).not.toHaveBeenCalled()
  await t.load('b')
  expect(t.deliver.mock.calls).toEqual([
    ['b', chunk('first')],
    ['b', chunk('last')],
  ])
})

it.each(['forget', 'clear'] as const)('drops a finished replay on %s', async (action) => {
  const t = fixture()
  await t.closeDuringLoad('a')
  if (action === 'clear') t.loads.clear()
  else t.loads.forget('a')
  await expect(t.load('a')).rejects.toMatchObject({ data: { reason: 'session_already_open' } })
  expect(t.run).toHaveBeenCalledTimes(2)
  expect(t.deliver).not.toHaveBeenCalled()
})
