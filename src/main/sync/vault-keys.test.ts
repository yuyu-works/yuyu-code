// Which vault and which key a computer may write with: after a reset, a lost or an older store, and
// when several computers set sync up.

import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SyncPeerChangeNotification, SyncPeerNotifier } from '@shared/config-sync'
import { encodeRecoveryCode, generateMasterKey } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, pair, removeDevices, service } from './test-devices'

afterEach(removeDevices)

describe('setting up a key', () => {
  it('refuses a recovery code of another vault and keeps the key it has', async () => {
    const gateway = new FakeSyncGateway()
    const first = await device()
    await first.write('a', 'v1')
    const sync = service(first, gateway, { id: 'acc' })
    const { recovery } = await sync.enableFresh()
    sync.stop()

    const second = await device()
    const other = service(second, gateway, { id: 'acc' })
    gateway.requests.length = 0
    const wrong = encodeRecoveryCode(generateMasterKey())
    await expect(other.restoreWithRecoveryCode(wrong)).rejects.toMatchObject({
      code: 'recovery_code_mismatch',
    })
    expect(await second.keys.hasKey('acc')).toBe(false)
    expect((await other.getState()).enabled).toBe(false)
    expect(gateway.writes('acc')).toEqual([])

    await other.restoreWithRecoveryCode(recovery.recoveryCode)
    expect(await second.read('a')).toBe('v1')
    other.stop()
  })

  it('stops at key_mismatch, changes nothing in the vault and asks for the code', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA, recoveryCode } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()

    const stranger = await device()
    await stranger.write('b', 'mine')
    const sync = manager(stranger, gateway, 'dev-c')
    await sync.initializeNewKey()
    const before = gateway.snapshot('acc')
    expect((await sync.sync()).status).toBe('locked')
    expect(await sync.getStatus()).toMatchObject({ state: 'locked', errorCode: 'key_mismatch' })
    expect(gateway.snapshot('acc')).toEqual(before)

    await sync.importRecoveryCode(recoveryCode)
    expect((await sync.sync()).status).toBe('ok')
    expect(await stranger.read('a')).toBe('v1')
    expect(gateway.live('acc')).toHaveLength(2)
  })

  it('makes no new key for a vault that already holds content', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()

    const second = await device()
    const sync = service(second, gateway, { id: 'acc' })
    await expect(sync.enableFresh()).rejects.toMatchObject({ code: 'vault_has_key' })
    expect(await second.keys.hasKey('acc')).toBe(false)
    expect((await sync.getState()).enabled).toBe(false)
    sync.stop()
  })

  it('lets one of two computers win when both set up a key at once', async () => {
    const gateway = new FakeSyncGateway()
    const computers = [await device(), await device()]
    for (const [index, computer] of computers.entries()) {
      await computer.write(`from-${index}`, `text ${index}`)
    }
    // Both have checked the empty vault before either writes to it.
    let waiting = 0
    let release = (): void => {}
    const both = new Promise<void>((resolve) => (release = resolve))
    gateway.before = async (request) => {
      if (request.step !== 'put') return
      if (++waiting === 2) release()
      if (waiting <= 2) await both
    }
    const services = computers.map((computer) => service(computer, gateway, { id: 'acc' }))
    const results = await Promise.allSettled(services.map((sync) => sync.enableFresh()))
    const loser = results.findIndex((result) => result.status === 'rejected')
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    expect(loser).toBeGreaterThanOrEqual(0)
    expect(winner).toBeGreaterThanOrEqual(0)
    expect((results[loser] as PromiseRejectedResult).reason).toMatchObject({
      code: 'vault_has_key',
    })
    expect(await computers[loser]!.keys.hasKey('acc')).toBe(false)

    const { recoveryCode } = await services[winner]!.getRecoveryCode()
    await services[loser]!.restoreWithRecoveryCode(recoveryCode)
    await services[winner]!.syncNow()
    for (const computer of computers) {
      expect(await computer.names()).toEqual(['from-0.md', 'from-1.md'])
    }
    for (const sync of services) sync.stop()
  })
})

describe('a vault that was replaced', () => {
  it('resets only the vault the user saw', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    const before = gateway.vault('acc').generation
    const replaced = gateway.renew('acc')
    gateway.vault('acc').items = new Map()

    await expect(syncA.resetVault()).rejects.toMatchObject({ code: 'vault_generation_mismatch' })
    expect(gateway.vault('acc').generation).toBe(replaced)
    expect((await syncA.getStatus()).state).toBe('generation_mismatch')
    expect((await syncA.resetVault()).vaultGeneration).toBeGreaterThan(replaced)
    expect(replaced).toBeGreaterThan(before)
  })

  it('a reset drops the key and what sync knows, and keeps the content', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('a', 'v1')
    const sync = service(computer, gateway, { id: 'acc' })
    const first = await sync.enableFresh()
    const state = await sync.resetCloudVault()
    expect(state).toMatchObject({ enabled: false, keyInitialized: false })
    expect(gateway.live('acc')).toEqual([])
    expect(await computer.read('a')).toBe('v1')
    await expect(access(join(computer.dir, 'sync', 'acc', 'state.json'))).rejects.toThrow()

    const second = await sync.enableFresh()
    expect(second.recovery.recoveryCode).not.toBe(first.recovery.recoveryCode)
    expect(gateway.live('acc')).toHaveLength(1)
    sync.stop()
  })

  it('writes nothing until the user confirms, then keeps old deletions out of it', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('kept', 'v1')
    await a.write('gone', 'v1')
    await syncA.sync()
    await syncB.sync()
    await b.remove('gone')
    await syncB.sync()

    gateway.renew('acc')
    await syncA.sync({ acceptGenerationReset: true })
    expect(gateway.live('acc')).toHaveLength(2)
    gateway.requests.length = 0
    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])
    expect(await b.names()).toEqual(['kept.md'])

    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('ok')
    expect(gateway.writes('acc').filter((write) => write.startsWith('DELETE'))).toEqual([])
    expect(await b.read('gone')).toBe('v1')
    expect(gateway.live('acc')).toHaveLength(2)
  })

  it('stops when an older copy of the vault is put back', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    const older = gateway.snapshot('acc')
    await a.write('a', 'v2')
    await a.write('b', 'v1')
    await syncA.sync()
    await syncB.sync()

    gateway.restore('acc', older)
    gateway.requests.length = 0
    expect((await syncA.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])
    await syncA.sync({ acceptGenerationReset: true })
    await syncB.sync({ acceptGenerationReset: true })
    for (const computer of [a, b]) {
      expect(await computer.read('b')).toBe('v1')
    }
    const texts = [await a.read('a'), await b.read('a')]
    const conflicts = [...(await syncA.listConflicts()), ...(await syncB.listConflicts())]
    expect(texts.every((text) => text === 'v2') || conflicts.length > 0).toBe(true)
  })

  it('keeps an old key from filling a vault that lost everything', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    await syncB.sync()
    gateway.renew('acc')
    gateway.requests.length = 0

    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])

    // The other computer starts over with a key of its own.
    const fresh = await device()
    await fresh.write('a', 'v1')
    const sync = service(fresh, gateway, { id: 'acc' })
    const { recovery } = await sync.enableFresh()
    const before = gateway.snapshot('acc')
    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('locked')
    expect(gateway.snapshot('acc')).toEqual(before)
    expect(await b.read('a')).toBe('v1')

    await syncB.importRecoveryCode(recovery.recoveryCode)
    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('ok')
    expect(gateway.live('acc')).toHaveLength(1)
    sync.stop()
  })

  it('shows the wait to the user, and only a confirmation ends it', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('a', 'v1')
    const sync = service(computer, gateway, { id: 'acc' })
    await sync.enableFresh()
    gateway.renew('acc')
    expect((await sync.syncNow()).status).toBe('generation_mismatch')
    expect((await sync.syncNow()).status).toBe('generation_mismatch')
    expect(gateway.live('acc')).toEqual([])
    expect((await sync.confirmSync('generation')).status).toBe('idle')
    expect(gateway.live('acc')).toHaveLength(1)

    gateway.renew('acc')
    expect((await sync.confirmSync('generation')).status).toBe('generation_mismatch')
    expect(gateway.live('acc')).toEqual([])
    sync.stop()
  })

  it('lets no message from another computer end the wait', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    let send: (notification: SyncPeerChangeNotification) => void = () => {}
    const peerNotifier: SyncPeerNotifier = {
      notify: async () => {},
      subscribe: (listener) => {
        send = listener
        return () => {}
      },
    }
    const sync = manager(a, gateway, 'dev-a', { peerNotifier })
    sync.startPeerListening()
    gateway.renew('acc')
    expect((await sync.sync()).status).toBe('generation_mismatch')
    gateway.requests.length = 0
    send({
      accountId: 'acc',
      sourceDeviceId: 'dev-b',
      vaultGeneration: gateway.vault('acc').generation,
      changes: [],
      sentAt: Date.now(),
    })
    await sync.listConflicts()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(gateway.requests).toEqual([])
  })
})
