import { expect, it, vi } from 'vitest'
import { WindowsFirewall } from './index'
import { allowPolicy, readPolicy } from './scripts'

const blocked = JSON.stringify({
  active: 2,
  route: 2,
  profiles: [{ id: 2, enabled: true, all: false, defaultAction: 0 }],
  rules: [],
})
const clear = blocked.replace('"enabled":true', '"enabled":false')

it('only probes an active listener and caches concurrent checks per listener', async () => {
  let port = 0
  const run = vi.fn(async () => blocked)
  const fw = new WindowsFirewall(() => (port ? { port, since: 1 } : null), vi.fn(), run)
  expect(run).not.toHaveBeenCalled()
  expect(await fw.check()).toEqual({ state: 'unknown' })
  expect(run).not.toHaveBeenCalled()
  port = 1234
  await Promise.all([fw.check(), fw.check()])
  expect(await fw.check()).toEqual({ state: 'blocked' })
  expect(run).toHaveBeenCalledTimes(1)
  port++
  await fw.check()
  expect(run).toHaveBeenCalledTimes(2)
})

it.each([
  ['cancelled', blocked, 'cancelled'],
  ['', blocked, 'failed'],
  ['', clear, 'clear'],
  ['', 'invalid', 'unknown'],
])('rechecks after the prompt (%s) with %s', async (response, after, result) => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(blocked)
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(after)
  const fw = new WindowsFirewall(() => ({ port: 443, since: 1 }), vi.fn(), run)
  expect(await fw.check()).toEqual({ state: 'blocked' })
  expect(await fw.allow()).toBe(result)
  expect(run.mock.calls.map((args) => args[0])).toEqual([readPolicy, allowPolicy, readPolicy])
})

it('leaves the system alone on a failed probe or a block-all network', async () => {
  const warn = vi.fn()
  const run = vi
    .fn()
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValue(blocked.replace('"all":false', '"all":true'))
  let port = 443
  const fw = new WindowsFirewall(() => ({ port, since: 1 }), warn, run)
  expect(await fw.allow()).toBe('unknown')
  expect(warn).toHaveBeenCalledTimes(1)
  port++
  expect(await fw.check()).toEqual({ state: 'settings' })
  await fw.allow()
  expect(run).toHaveBeenCalledTimes(2)
})
