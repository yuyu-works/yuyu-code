import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateMasterKey } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { device, removeDevices, service } from './test-devices'

afterEach(removeDevices)

describe('sync keeps accounts apart', () => {
  it('starts a new account switched off and sends nothing for it until the user confirms', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('private-of-a', 'A wrote this')
    const session = { id: 'A' as string | null }
    const sync = service(computer, gateway, session)
    await sync.start()
    await sync.enableFresh()
    expect(gateway.live('A')).toHaveLength(1)

    session.id = null
    await sync.onAccountChanged()
    session.id = 'B'
    await sync.onAccountChanged()
    expect((await sync.getState()).enabled).toBe(false)

    await expect(sync.enableFresh()).rejects.toMatchObject({ code: 'account_confirm' })
    expect((await sync.getState()).status).toBe('account_confirm')
    await sync.setEnabled(true)
    await sync.syncNow()
    expect((await sync.getState()).status).toBe('account_confirm')
    expect(gateway.requests.filter((request) => request.account === 'B')).toEqual([])

    await sync.confirmSync('account')
    await sync.enableFresh()
    expect(gateway.live('B')).toHaveLength(1)
    const owner = JSON.parse(await readFile(join(computer.dir, 'sync', 'owner.json'), 'utf8'))
    expect(owner).toEqual({ version: 1, accountId: 'B' })
    sync.stop()
  })

  it('turns back off when the user declines to merge', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    const session = { id: 'A' as string | null }
    const sync = service(computer, gateway, session)
    await sync.start()
    await sync.enableFresh()
    session.id = 'B'
    await sync.onAccountChanged()
    await expect(sync.enableFresh()).rejects.toMatchObject({ code: 'account_confirm' })
    expect((await sync.setEnabled(false)).status).toBe('disabled')
    expect(gateway.requests.some((request) => request.account === 'B')).toBe(false)
    sync.stop()
  })

  it('never deletes from an account what another one deleted here', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('kept', 'shared text')
    const session = { id: 'B' as string | null }
    const sync = service(computer, gateway, session)
    await sync.start()
    await sync.enableFresh()
    expect(gateway.live('B')).toHaveLength(1)

    session.id = 'A'
    await sync.onAccountChanged()
    await expect(sync.enableFresh()).rejects.toMatchObject({ code: 'account_confirm' })
    await sync.confirmSync('account')
    await sync.enableFresh()
    await computer.remove('kept')
    await sync.syncNow()

    session.id = 'B'
    await sync.onAccountChanged()
    expect((await sync.getState()).status).toBe('account_confirm')
    await sync.confirmSync('account')
    expect(gateway.writes('B').filter((write) => write.startsWith('DELETE'))).toEqual([])
    expect(await computer.read('kept')).toBe('shared text')
    sync.stop()
  })

  it.each(['status', 'list', 'get', 'put', 'delete', 'reset'])(
    'leaves the next account alone when it signs in during %s',
    async (step) => {
      const gateway = new FakeSyncGateway()
      const computer = await device()
      for (const name of ['one', 'two', 'three']) await computer.write(name, `A ${name}`)
      const session = { id: 'A' as string | null }
      const sync = service(computer, gateway, session)
      await sync.start()
      const { recovery } = await sync.enableFresh()

      // Another computer of A changes one item, so this round has something to get, too.
      const other = await device()
      const peer = service(other, gateway, { id: 'A' })
      await peer.start()
      await peer.restoreWithRecoveryCode(recovery.recoveryCode)
      await other.write('one', 'A one, elsewhere')
      await peer.syncNow()
      peer.stop()

      await computer.keys.saveKey('B', generateMasterKey())
      const keyOfB = await computer.keys.loadKey('B')
      await computer.write('two', 'A two, changed')
      await computer.remove('three')
      const before = gateway.vault('A').generation

      let switched: Promise<void> | null = null
      gateway.before = (request) => {
        if (request.step !== step || switched) return
        session.id = 'B'
        switched = sync.onAccountChanged()
      }
      await (step === 'reset' ? sync.resetCloudVault() : sync.syncNow()).catch(() => {})
      expect(switched).not.toBeNull()
      await switched

      expect(gateway.requests.filter((request) => request.account === 'B')).toEqual([])
      expect(gateway.vault('A').generation).toBe(before)
      expect(await computer.keys.hasKey('A')).toBe(true)
      expect(await computer.keys.loadKey('B')).toEqual(keyOfB)
      sync.stop()
    },
  )

  it('stops when the service says the token belongs to another account', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('one', 'A one')
    // The token store already moved on while the status still names A.
    let tokenAccount = 'A'
    const sync = service(
      computer,
      gateway,
      { id: 'A' },
      {
        getAccessToken: async () => gateway.tokenOf(tokenAccount),
      },
    )
    await sync.start()
    await sync.enableFresh()
    tokenAccount = 'B'
    await computer.write('two', 'A two')
    const state = await sync.syncNow()
    expect(state.status).toBe('error')
    expect(gateway.vault('B').items.size).toBe(0)
    tokenAccount = 'A'
    expect((await sync.syncNow()).status).toBe('idle')
    expect(gateway.live('A')).toHaveLength(2)
    sync.stop()
  })
})
