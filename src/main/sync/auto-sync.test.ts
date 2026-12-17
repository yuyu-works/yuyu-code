// When sync runs on its own, and when it leaves the user alone.

import { afterEach, describe, expect, it } from 'vitest'
import { FakeSyncGateway } from './fake-gateway'
import { device, gatewayBackend, manager, removeDevices, service } from './test-devices'

afterEach(removeDevices)

const MINUTE = 60_000

async function running() {
  const gateway = new FakeSyncGateway()
  const computer = await device()
  await computer.write('a', 'v1')
  const session = { id: 'A' as string | null }
  let next: { run: () => Promise<void>; delayMs: number } | null = null
  const sync = service(computer, gateway, session, {
    schedule: (run, delayMs) => {
      const planned = { run, delayMs }
      next = planned
      return () => {
        if (next === planned) next = null
      }
    },
  })
  await sync.start()
  const plannedIn = (): number | null => next?.delayMs ?? null
  const tick = async (): Promise<number | null> => {
    const planned = next
    next = null
    gateway.requests.length = 0
    await planned?.run()
    return plannedIn()
  }
  return { gateway, computer, session, sync, plannedIn, tick }
}

describe('automatic sync', () => {
  it('runs a minute after the start and then every 15 minutes, only while sync is on', async () => {
    const { gateway, computer, sync, plannedIn, tick } = await running()
    expect(plannedIn()).toBe(MINUTE)
    expect(await tick()).toBe(15 * MINUTE)
    expect(gateway.requests).toEqual([])

    await sync.enableFresh()
    await computer.write('b', 'v1')
    expect(await tick()).toBe(15 * MINUTE)
    expect(gateway.live('A')).toHaveLength(2)

    await sync.setEnabled(false)
    await tick()
    expect(gateway.requests).toEqual([])
    sync.stop()
    expect(plannedIn()).toBe(null)
  })

  it('runs a few seconds after a conflict is resolved, so the others get the answer', async () => {
    const { gateway, computer, sync, plannedIn, tick } = await running()
    await sync.enableFresh()
    await sync.syncNow()
    const other = await device()
    await other.keys.saveKey('A', (await computer.keys.loadKey('A'))!.masterKey)
    const far = manager(other, gateway, 'dev-b', {
      accountId: 'A',
      backend: gatewayBackend(gateway, 'A', 'dev-b'),
    })
    await far.sync()
    await other.write('a', 'theirs')
    await far.sync()
    await computer.write('a', 'mine')
    const [conflict] = (await sync.syncNow()).conflicts

    await sync.resolveConflict({ id: conflict!.id, strategy: 'local' })
    expect(plannedIn()).toBeLessThanOrEqual(5_000)
    expect(await tick()).toBe(15 * MINUTE)
    await far.sync()
    expect(await other.read('a')).toBe('mine')
    sync.stop()
  })

  it('waits longer after each failure, two hours at most', async () => {
    const { gateway, sync, tick } = await running()
    await sync.enableFresh()
    gateway.offline = true
    const delays: Array<number | null> = []
    for (let round = 0; round < 5; round++) delays.push(await tick())
    expect(delays).toEqual([30, 60, 120, 120, 120].map((minutes) => minutes * MINUTE))
    gateway.offline = false
    expect(await tick()).toBe(15 * MINUTE)
    sync.stop()
  })

  it('stops for this launch when the service has no sync', async () => {
    const { gateway, session, sync, plannedIn, tick } = await running()
    await sync.enableFresh()
    gateway.fault = () => ({ status: 503, error: 'sync_disabled' })
    expect(await tick()).toBe(null)
    session.id = 'B'
    await sync.onAccountChanged()
    expect(plannedIn()).toBe(null)
    sync.stop()
  })

  it.each(['vault_erased', 'invalid_token'])(
    'stops after %s until signing in again',
    async (error) => {
      const { gateway, session, sync, plannedIn, tick } = await running()
      await sync.enableFresh()
      gateway.fault = () => ({ status: error === 'vault_erased' ? 403 : 401, error })
      expect(await tick()).toBe(null)
      gateway.fault = null
      session.id = null
      await sync.onAccountChanged()
      session.id = 'A'
      await sync.onAccountChanged()
      expect(plannedIn()).toBe(MINUTE)
      expect(await tick()).toBe(15 * MINUTE)
      expect(gateway.requests.length).toBeGreaterThan(0)
      sync.stop()
    },
  )

  it('leaves the cloud alone while the user has something to decide', async () => {
    const { gateway, session, sync, tick } = await running()
    await sync.enableFresh()
    gateway.renew('A')
    await tick()
    expect((await sync.getState()).status).toBe('generation_mismatch')
    await tick()
    expect(gateway.requests).toEqual([])

    session.id = 'B'
    await sync.onAccountChanged()
    await sync.setEnabled(true)
    await tick()
    expect(gateway.requests).toEqual([])
    sync.stop()
  })
})
