// A conflict stays on the computer that found it. Only a notice goes to the other writer.

import { afterEach, describe, expect, it } from 'vitest'
import type { AccountClient } from '@shared/account-api'
import { decryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { mergeScalarFields, type ScalarFieldMap } from './merge'
import { device, gatewayBackend, manager, pair, removeDevices, service } from './test-devices'

afterEach(removeDevices)

const clients: AccountClient[] = [
  {
    id: 'session-1',
    deviceId: 'dev-a',
    kind: 'desktop',
    name: 'Studio',
    os: '',
    lastUsedAt: 2,
    current: false,
  },
  {
    id: 'session-2',
    deviceId: 'dev-b',
    kind: 'daemon',
    name: 'Laptop',
    os: '',
    lastUsedAt: 1,
    current: false,
  },
]

async function computers(list = async () => clients) {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = service(a, gateway, { id: 'acc' }, { getAccountClients: list })
  const syncB = service(
    b,
    gateway,
    { id: 'acc' },
    {
      getDeviceId: () => 'dev-b',
      getAccountClients: list,
      createBackend: (_backend, account, token) => gatewayBackend(gateway, account, 'dev-b', token),
    },
  )
  await syncA.start()
  await a.write('note', 'base')
  await syncA.enableFresh()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  await syncB.start()
  await syncB.setEnabled(true)
  await a.write('note', 'first')
  await b.write('note', 'second')
  await syncA.syncNow()
  return {
    gateway,
    a,
    b,
    syncA,
    syncB,
    stop: () => {
      syncA.stop()
      syncB.stop()
    },
  }
}

describe('peer conflict notices', () => {
  it('names the other writer and tells only that computer on its next sync', async () => {
    const { a, b, syncA, syncB, stop } = await computers()
    try {
      const found = await syncB.syncNow()
      expect(found.conflicts).toMatchObject([{ remoteDeviceName: 'Studio' }])
      expect(found.peerConflictNotices).toEqual([])
      const next = await syncA.syncNow()
      expect(next.peerConflictNotices).toMatchObject([{ deviceName: 'Laptop' }])
      expect(next.conflicts).toEqual([])
      expect((await syncB.syncNow()).conflicts).toEqual(found.conflicts)
      expect((await syncA.syncNow()).peerConflictNotices).toEqual(next.peerConflictNotices)
      expect(await a.read('note')).toBe('first')
      expect(await b.read('note')).toBe('second')
    } finally {
      stop()
    }
  })

  it('keeps both values of a shared preference and notifies its first writer', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const enabledDomains = ['settings', 'client-prefs'] as const
    const syncA = manager(a, gateway, 'dev-a', { enabledDomains })
    const syncB = manager(b, gateway, 'dev-b', { enabledDomains })
    a.settings.update({ appearance: { theme: 'light' } })
    await syncA.sync()
    await syncB.sync()
    a.settings.update({ appearance: { theme: 'dark' } })
    b.settings.update({ appearance: { theme: 'system' } })
    await syncA.sync()
    const { conflicts } = await syncB.sync()
    expect(conflicts).toMatchObject([
      {
        domain: 'client-prefs',
        remoteDeviceId: 'dev-a',
        localValue: { fields: { 'appearance.theme': 'system' } },
        remoteValue: { fields: { 'appearance.theme': 'dark' } },
      },
    ])
    await syncA.sync()
    expect(await syncA.listPeerConflictNotices()).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    expect(await syncB.listConflicts()).toEqual(conflicts)
    gateway.renew('acc')
    await syncA.sync({ acceptGenerationReset: true })
    expect(await syncA.listPeerConflictNotices()).toEqual([])
  })

  it('does not bring back a resolved conflict when the device list arrives late', async () => {
    let delay = false
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<AccountClient[]>()
    const { syncB, stop } = await computers(async () => {
      if (!delay) return clients
      started.resolve()
      return finish.promise
    })
    try {
      const found = await syncB.syncNow()
      delay = true
      const pending = syncB.getState()
      await started.promise
      await syncB.resolveConflict({ id: found.conflicts[0]!.id, strategy: 'remote' })
      finish.resolve(clients)
      expect((await pending).conflicts).toEqual([])
    } finally {
      finish.resolve(clients)
      stop()
    }
  })

  it('publishes a notice when an online peer triggers the next sync', async () => {
    const { syncA, syncB, stop } = await computers()
    try {
      const { vaultGeneration } = await syncB.syncNow()
      const received = new Promise<string>((resolve) => {
        syncA.onChange((state) => {
          const notice = state.peerConflictNotices?.[0]
          if (notice) resolve(notice.deviceName)
        })
      })
      syncA.handleIncomingPeerNotification({
        accountId: 'acc',
        sourceDeviceId: 'dev-b',
        vaultGeneration,
        changes: [],
        sentAt: Date.now(),
      })
      await expect(received).resolves.toBe('Laptop')
    } finally {
      stop()
    }
  })

  it.each([
    ['deleted computer', async () => []],
    ['legacy sign-in', async () => [{ ...clients[0]!, id: 'dev-a', deviceId: undefined }]],
    ['missing name', async () => [{ ...clients[0]!, name: ' ' }]],
    [
      'unavailable list',
      async () => {
        throw new Error('offline')
      },
    ],
  ] as const)('keeps both copies with an unnamed peer (%s)', async (_, list) => {
    const { a, b, syncA, syncB, stop } = await computers(list)
    try {
      const found = await syncB.syncNow()
      expect(found.conflicts).toMatchObject([{ remoteDeviceName: '' }])
      expect(found.status).toBe('idle')
      expect((await syncA.syncNow()).peerConflictNotices).toMatchObject([{ deviceName: '' }])
      expect(await a.read('note')).toBe('first')
      expect(await b.read('note')).toBe('second')
    } finally {
      stop()
    }
  })

  it('sends an empty settings group that legacy clients can merge without changing any field', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('note', 'first')
    await syncA.sync()
    await b.write('note', 'second')
    await syncB.sync()
    await syncB.sync()
    expect(gateway.writes('acc', 'settings')).toHaveLength(1)
    const [itemId] = gateway.live('acc', 'settings')
    const item = gateway.item('acc', itemId!)
    const payload = decryptSyncJson<{ fields: ScalarFieldMap }>({
      masterKey: (await a.keys.loadKey('acc'))!.masterKey,
      accountId: 'acc',
      domain: 'settings',
      itemId: item.itemId,
      schemaVersion: item.schemaVersion,
      ciphertext: item.blob,
    })
    expect(payload).toEqual({
      kind: 'settings_group',
      groupId: itemId,
      fields: {},
      conflictNotice: { id: expect.any(String), sourceDeviceId: 'dev-b', targetDeviceId: 'dev-a' },
    })
    expect(mergeScalarFields({}, payload.fields)).toMatchObject({ merged: {}, changedKeys: [] })
    const c = await device()
    await c.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const third = manager(c, gateway, 'dev-c')
    await third.sync()
    expect(await third.listPeerConflictNotices()).toEqual([])
    expect(await c.read('note')).toBe('first')
    expect(await syncB.listConflicts()).toHaveLength(1)
  })

  it('reports a blocked notice and replaces it in the same slot on the next conflict', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('note', 'first')
    await syncA.sync()
    await b.write('note', 'second')
    gateway.maxItems = 1
    await syncB.sync()
    expect((await syncB.getStatus()).issues).toMatchObject([{ reason: 'item_limit' }])
    expect(await syncB.listConflicts()).toHaveLength(1)
    gateway.maxItems = 2
    await syncB.sync()
    await syncA.sync()
    const first = await syncA.listPeerConflictNotices()
    expect(first).toHaveLength(1)
    const [conflict] = await syncB.listConflicts()
    await syncB.resolveConflict(conflict!.id, 'remote')
    await a.write('note', 'new')
    await b.write('note', 'newer')
    await syncA.sync()
    await syncB.sync()
    await syncA.sync()
    const second = await syncA.listPeerConflictNotices()
    expect(second).toHaveLength(1)
    expect(second[0]!.id).not.toBe(first[0]!.id)
    expect(gateway.live('acc', 'settings')).toHaveLength(1)
    expect((await syncB.getStatus()).issues).toEqual([])
    expect(await b.read('note')).toBe('newer')
  })

  it('retries a failed notice after restart even when the conflict was already settled', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('note', 'first')
    await syncA.sync()
    await b.write('note', 'second')
    gateway.fault = (r) => (r.step === 'put' ? { status: 503 } : null)
    expect((await syncB.sync()).status).toBe('error')
    const [conflict] = await syncB.listConflicts()
    await syncB.resolveConflict(conflict!.id, 'remote')
    gateway.fault = null
    const restarted = manager(b, gateway, 'dev-b')
    await restarted.sync()
    await syncA.sync()
    const notices = await syncA.listPeerConflictNotices()
    expect(notices).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    expect(await manager(a, gateway, 'dev-a').listPeerConflictNotices()).toEqual(notices)
    expect(await a.read('note')).toBe('first')
    expect(await b.read('note')).toBe('first')
    expect(await restarted.listConflicts()).toEqual([])
  })
})
