import type { NetworkInterfaceInfo } from 'node:os'
import { expect, it, vi } from 'vitest'
import { WindowsFirewall } from './index'
import { allowPolicy, readPolicy } from './scripts'

const ip = (address: string) => ({ address, internal: false }) as NetworkInterfaceInfo
const interfaces = () => ({
  WiFi: [ip('192.168.2.1'), ip('fe80::1')],
  TUN: [ip('10.0.0.1'), ip('198.18.0.3')],
})
const blocked = JSON.stringify({
  profiles: [{ physical: true, id: 2, enabled: true, all: false, defaultAction: 0 }],
  rules: [],
})
const clear = blocked.replace('"enabled":true', '"enabled":false')

it('only probes an active listener and caches concurrent checks per listener', async () => {
  let port = 0
  const run = vi.fn(async () => blocked)
  const fw = new WindowsFirewall(() => (port ? { port, since: 1 } : null), vi.fn(), run, interfaces)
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
  const fw = new WindowsFirewall(() => ({ port: 443, since: 1 }), vi.fn(), run, interfaces)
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
  const fw = new WindowsFirewall(() => ({ port, since: 1 }), warn, run, interfaces)
  expect(await fw.allow()).toBe('unknown')
  expect(warn).toHaveBeenCalledTimes(1)
  port++
  expect(await fw.check()).toEqual({ state: 'settings' })
  await fw.allow()
  expect(run).toHaveBeenCalledTimes(2)
})

it('passes only advertised listener IPs, even when the port stays the same', async () => {
  let on: string[] | undefined
  const run = vi.fn(async () => blocked)
  const fw = new WindowsFirewall(() => ({ port: 443, since: 1, on }), vi.fn(), run, interfaces)
  await fw.check()
  expect(run).toHaveBeenLastCalledWith(readPolicy, {
    YUYU_FIREWALL_PORT: '443',
    YUYU_FIREWALL_IPS: '192.168.2.1,10.0.0.1',
  })
  on = ['192.168.2.1']
  await fw.check()
  expect(run).toHaveBeenLastCalledWith(readPolicy, {
    YUYU_FIREWALL_PORT: '443',
    YUYU_FIREWALL_IPS: '192.168.2.1',
  })
  on = ['198.18.0.3']
  expect(await fw.check()).toEqual({ state: 'unknown' })
  expect(await fw.allow()).toBe('unknown')
  expect(run).toHaveBeenCalledTimes(2)
})

it('caches blocked for 3 seconds and clear for 30 seconds', async () => {
  let now = 100_000
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const run = vi.fn().mockResolvedValueOnce(blocked).mockResolvedValueOnce(clear)
    const fw = new WindowsFirewall(() => ({ port: 443, since: 1 }), vi.fn(), run, interfaces)
    expect(await fw.check()).toEqual({ state: 'blocked' })
    expect(run).toHaveBeenCalledTimes(1)
    now += 4_000
    expect(await fw.check()).toEqual({ state: 'clear' })
    expect(run).toHaveBeenCalledTimes(2)
    now += 4_000
    expect(await fw.check()).toEqual({ state: 'clear' })
    expect(run).toHaveBeenCalledTimes(2)
  } finally {
    spy.mockRestore()
  }
})
