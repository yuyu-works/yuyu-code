// A conflict stays on the computer that found it. Only a notice goes to the other writer.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountClient } from '@shared/account-api'
import { SettingsStore } from '../settings'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { ConfigSyncManager } from './manager'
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

async function computers(list = async () => clients, now = Date.now) {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const syncA = service(a, gateway, { id: 'acc' }, { getAccountClients: list, now })
  const syncB = service(
    b,
    gateway,
    { id: 'acc' },
    {
      getDeviceId: () => 'dev-b',
      getAccountClients: list,
      now,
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

async function writers() {
  const gateway = new FakeSyncGateway()
  const { a, b, syncA, syncB } = await pair(gateway)
  await a.write('note', 'first')
  await syncA.sync()
  await b.write('note', 'second')
  return { gateway, a, b, syncA, syncB }
}

async function rewriteNotice(
  gateway: FakeSyncGateway,
  masterKey: Uint8Array,
  fields: ScalarFieldMap,
) {
  const { itemId, schemaVersion, etag } = gateway.item('acc', 'conflict-notice-')
  const vault = gateway.vault('acc')
  const params = {
    itemId,
    schemaVersion,
    domain: 'settings' as const,
    vaultGeneration: vault.generation,
  }
  const { ciphertext } = encryptSyncJson({
    ...params,
    masterKey,
    accountId: 'acc',
    payload: { kind: 'settings_group', groupId: itemId, fields },
  })
  const put = await gatewayBackend(gateway, 'acc', 'old').put({
    ...params,
    ifMatch: etag,
    deviceId: 'old',
    keyId: vault.keyId!,
    ciphertext,
  })
  expect(put.ok).toBe(true)
  return gateway.item('acc', itemId).etag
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

  it.each(['local', 'remote'] as const)(
    'holds both copies across ordinary syncs until the %s preference is chosen',
    async (choice) => {
      const gateway = new FakeSyncGateway()
      const { a, b } = await pair(gateway)
      const enabledDomains = ['settings', 'client-prefs'] as const
      const syncA = manager(a, gateway, 'dev-a', { enabledDomains })
      const syncB = manager(b, gateway, 'dev-b', { enabledDomains })
      b.settings.update({ appearance: { theme: 'light' } })
      await syncB.sync()
      await syncA.sync()
      a.settings.update({ appearance: { theme: 'dark' } })
      b.settings.update({ appearance: { theme: 'system', alwaysOnTop: true } })
      await syncA.sync()
      const { conflicts } = await syncB.sync()
      expect(conflicts).toHaveLength(1)
      await syncA.sync()
      expect.soft(a.settings.get().appearance.theme).toBe('dark')
      expect(a.settings.get().appearance.alwaysOnTop).toBe(true)
      await syncB.sync()
      expect.soft(b.settings.get().appearance.theme).toBe('system')
      expect(await syncB.listConflicts()).toEqual(conflicts)
      await syncB.resolveConflict(conflicts[0]!.id, choice)
      await syncB.sync()
      await syncA.sync()
      expect(await syncA.listPeerConflictNotices()).toEqual([])
      for (const computer of [a, b]) {
        expect(computer.settings.get().appearance.theme).toBe(
          choice === 'local' ? 'system' : 'dark',
        )
      }
    },
  )

  it('does not send an unconfirmed setting over a conflict from a preferences-only peer', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const syncA = manager(a, gateway, 'dev-a', { enabledDomains: ['client-prefs'] })
    const syncB = manager(b, gateway, 'dev-b', { enabledDomains: ['settings', 'client-prefs'] })
    b.settings.update({ appearance: { theme: 'light' } })
    await syncB.sync()
    await syncA.sync()
    b.settings.update({ appearance: { theme: 'system', alwaysOnTop: true } })
    gateway.fault = (r) =>
      r.step === 'put' && r.path.endsWith('/settings/appearance') ? { status: 503 } : null
    expect((await syncB.sync()).status).toBe('error')
    gateway.fault = null
    a.settings.update({ appearance: { theme: 'dark' } })
    await syncA.sync()
    const appearance = gateway.item('acc', 'appearance')
    const { conflicts } = await syncB.sync()
    expect(conflicts).toHaveLength(1)
    await syncB.sync()
    const latest = gateway.item('acc', 'appearance')
    const payload = decryptSyncJson<{ fields: ScalarFieldMap }>({
      masterKey: (await b.keys.loadKey('acc'))!.masterKey,
      accountId: 'acc',
      domain: 'settings',
      itemId: appearance.itemId,
      schemaVersion: latest.schemaVersion,
      ciphertext: latest.blob,
    })
    expect(payload.fields['appearance.theme']?.value).toBe('light')
    await syncB.resolveConflict(conflicts[0]!.id, 'remote')
    await syncB.sync()
    expect(b.settings.get().appearance.theme).toBe('dark')
    expect(b.settings.get().appearance.alwaysOnTop).toBe(true)
  })

  it('keeps the same live notice when restoring an older settings file resets the cursor', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const enabledDomains = ['settings', 'client-prefs'] as const
    const syncA = manager(a, gateway, 'dev-a', { enabledDomains })
    const syncB = manager(b, gateway, 'dev-b', { enabledDomains })
    const file = join(b.dir, 'settings.json')
    b.settings.update({ appearance: { theme: 'light' } })
    await b.settings.flush()
    const saved = await readFile(file)
    await syncB.sync()
    await syncA.sync()
    a.settings.update({ appearance: { theme: 'dark' } })
    b.settings.update({ appearance: { theme: 'system' } })
    await b.settings.flush()
    await syncA.sync()
    const { conflicts } = await syncB.sync()
    expect(conflicts).toHaveLength(1)
    await syncA.sync()
    const notices = await syncA.listPeerConflictNotices()
    expect(notices).toHaveLength(1)
    const slot = notices[0]!.slot

    await writeFile(file, saved)
    const settings = await SettingsStore.load(b.dir)
    const adapter = new DesktopLocalSyncAdapter({ userDataPath: b.dir, settings })
    const recover = vi.spyOn(adapter, 'recoverSyncedSettings')
    const backend = gatewayBackend(gateway, 'acc', 'dev-b')
    const list = vi.spyOn(backend, 'list')
    const restarted = manager(b, gateway, 'dev-b', { enabledDomains, adapter, backend })
    expect((await restarted.getStatus()).cursor).toBeGreaterThan(0)
    gateway.requests.length = 0
    expect((await restarted.sync()).status).toBe('ok')
    await expect(recover.mock.results[0]?.value).resolves.toBe(true)
    expect(list).toHaveBeenCalledWith({ since: 0, includeDeleted: true })
    await restarted.sync()
    await syncA.sync()
    expect(gateway.writes('acc', 'settings').filter((write) => write.endsWith(slot))).toEqual([])
    expect(await syncA.listPeerConflictNotices()).toEqual(notices)
    expect(await restarted.listConflicts()).toEqual(conflicts)
    expect(settings.get().appearance.theme).toBe('system')
    expect(a.settings.get().appearance.theme).toBe('dark')
  })

  it('keeps a delivered notice when both computers lose their item baselines', async () => {
    const { gateway, a, b, syncA, syncB } = await writers()
    const { conflicts } = await syncB.sync()
    await syncA.sync()
    const notices = await syncA.listPeerConflictNotices()
    expect(notices).toHaveLength(1)
    gateway.requests.length = 0
    for (const [computer, id] of [
      [b, 'dev-b'],
      [a, 'dev-a'],
    ] as const) {
      vi.spyOn(computer.adapter, 'losses').mockResolvedValue([{ at: Date.now(), files: null }])
      const backend = gatewayBackend(gateway, 'acc', id)
      const list = vi.spyOn(backend, 'list')
      const restarted = manager(computer, gateway, id, { backend })
      expect((await restarted.sync()).status).toBe('ok')
      expect(list).toHaveBeenCalledWith({ since: 0, includeDeleted: true })
      await restarted.sync()
      if (id === 'dev-b') expect(await restarted.listConflicts()).toEqual(conflicts)
      else expect(await restarted.listPeerConflictNotices()).toEqual(notices)
    }
    expect(gateway.writes('acc', 'settings')).toEqual([])
    expect(await a.read('note')).toBe('first')
    expect(await b.read('note')).toBe('second')
  })

  it('shares one device lookup, retains names offline and respects a later removal', async () => {
    let now = Date.now()
    const list = vi.fn(async () => clients)
    const { syncA, syncB, stop } = await computers(list, () => now)
    try {
      expect(list).not.toHaveBeenCalled()
      await syncB.syncNow()
      await syncA.syncNow()
      await Promise.all([syncA.getState(), syncA.getState(), syncB.getState()])
      expect.soft(list).toHaveBeenCalledTimes(2)
      now += 6 * 60_000
      list.mockRejectedValueOnce(new Error('offline'))
      const [a, b] = await Promise.all([syncA.getState(), syncA.getState()])
      expect.soft(a.peerConflictNotices).toMatchObject([{ deviceName: 'Laptop' }])
      expect(b.peerConflictNotices).toEqual(a.peerConflictNotices)
      await syncA.getState()
      expect(list).toHaveBeenCalledTimes(3)
      now += 6 * 60_000
      list.mockResolvedValueOnce([])
      expect((await syncA.getState()).peerConflictNotices).toMatchObject([{ deviceName: '' }])
      expect(list).toHaveBeenCalledTimes(4)
    } finally {
      stop()
    }
  })

  it('uses a sanitized Bot host name only when the account has no name', async () => {
    const { syncA, syncB, stop } = await computers(async () => [clients[1]!])
    const backups = vi.spyOn(ConfigSyncManager.prototype, 'listRemoteBotBackups')
    const bot = {
      id: 'bot',
      name: 'Bot',
      handle: 'bot',
      description: '',
      updatedAt: 1,
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      syncMode: 'single_host',
      homeHostId: null,
      homeHostName: 'Home\n\u001b Mac',
      homeDeviceId: 'dev-a',
    } as const
    backups.mockResolvedValue([bot, { ...bot, homeDeviceId: 'dev-b' }])
    try {
      expect((await syncB.syncNow()).conflicts).toMatchObject([{ remoteDeviceName: 'Home Mac' }])
      expect((await syncA.syncNow()).peerConflictNotices).toMatchObject([{ deviceName: 'Laptop' }])
      backups.mockResolvedValue([])
      expect((await syncB.getState()).conflicts).toMatchObject([{ remoteDeviceName: '' }])
    } finally {
      backups.mockRestore()
      stop()
    }
  })

  it('does not bring back a resolved conflict when the device list arrives late', async () => {
    let now = Date.now()
    let delay = false
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<AccountClient[]>()
    const { syncB, stop } = await computers(
      async () => {
        if (!delay) return clients
        started.resolve()
        return finish.promise
      },
      () => now,
    )
    try {
      const found = await syncB.syncNow()
      now += 6 * 60_000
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
    const { gateway, a, syncB } = await writers()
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
    const { gateway, a, b, syncA, syncB } = await writers()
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

  it('retries a failed notice after restart while the conflict is open', async () => {
    const { gateway, a, b, syncA, syncB } = await writers()
    gateway.fault = (r) => (r.step === 'put' ? { status: 503 } : null)
    expect((await syncB.sync()).status).toBe('error')
    gateway.fault = null
    const restarted = manager(b, gateway, 'dev-b')
    await restarted.sync()
    await syncA.sync()
    const notices = await syncA.listPeerConflictNotices()
    expect(notices).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    expect(await manager(a, gateway, 'dev-a').listPeerConflictNotices()).toEqual(notices)
    expect(await a.read('note')).toBe('first')
    expect(await b.read('note')).toBe('second')
    expect(await restarted.listConflicts()).toHaveLength(1)
  })

  it.each(['item_limit', 'quota'])(
    'cancels a blocked notice and its %s issue on resolution',
    async (reason) => {
      const { gateway, b, syncA, syncB } = await writers()
      if (reason === 'quota') gateway.quotaBytes = 1
      else gateway.maxItems = 1
      await syncB.sync()
      expect((await syncB.getStatus()).issues).toMatchObject([{ reason }])
      const [conflict] = await syncB.listConflicts()
      await syncB.resolveConflict(conflict!.id, 'remote')
      expect((await syncB.getStatus()).issues).toEqual([])
      gateway.maxItems = 10
      gateway.quotaBytes = 1024 ** 3
      gateway.requests.length = 0
      await manager(b, gateway, 'dev-b').sync()
      expect(gateway.writes('acc', 'settings')).toEqual([])
      await syncA.sync()
      expect(await syncA.listPeerConflictNotices()).toEqual([])
      expect(await b.read('note')).toBe('first')
    },
  )

  it('withdraws a delivered notice only after the last conflict with that writer is settled', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    for (const name of ['one', 'two']) {
      await a.write(name, 'first')
      await b.write(name, 'second')
    }
    await syncA.sync()
    const { conflicts } = await syncB.sync()
    expect(conflicts).toHaveLength(2)
    await syncA.sync()
    const first = await syncA.listPeerConflictNotices()
    expect(first).toHaveLength(1)
    await syncB.resolveConflict(conflicts[1]!.id, 'remote')
    await syncB.sync()
    await syncA.sync()
    expect(await syncA.listPeerConflictNotices()).toEqual(first)
    await syncB.resolveConflict(conflicts[0]!.id, 'remote')
    await manager(b, gateway, 'dev-b').sync()
    await syncA.sync()
    expect(await syncA.listPeerConflictNotices()).toEqual([])
    expect(await syncA.needsPeerNames()).toBe(false)
    expect(await manager(a, gateway, 'dev-a').listPeerConflictNotices()).toEqual([])
  })

  it('withdraws a notice whose upload landed but lost its reply', async () => {
    const { gateway, b, syncA, syncB } = await writers()
    gateway.fault = (r) => (r.step === 'put' ? { status: 503, afterApplying: true } : null)
    expect((await syncB.sync()).status).toBe('error')
    gateway.fault = null
    await syncA.sync()
    expect(await syncA.listPeerConflictNotices()).toHaveLength(1)
    const [conflict] = await syncB.listConflicts()
    await syncB.resolveConflict(conflict!.id, 'remote')
    await manager(b, gateway, 'dev-b').sync()
    await syncA.sync()
    expect(await syncA.listPeerConflictNotices()).toEqual([])
  })

  it('sends an outstanding notice after accepting a new vault generation', async () => {
    const { gateway, a, b, syncA, syncB } = await writers()
    gateway.maxItems = 1
    await syncB.sync()
    expect((await syncB.getStatus()).issues).toMatchObject([{ reason: 'item_limit' }])
    gateway.renew('acc')
    gateway.maxItems = 10
    await syncB.sync({ acceptGenerationReset: true })
    await syncA.sync({ acceptGenerationReset: true })
    expect(await syncA.listPeerConflictNotices()).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    expect(await syncB.listConflicts()).toHaveLength(1)
    expect(await a.read('note')).toBe('first')
    expect(await b.read('note')).toBe('second')
  })

  it('repairs a legacy empty notice with its new ETag in one round without blaming other computers', async () => {
    const { gateway, a, b, syncA, syncB } = await writers()
    await syncB.sync()
    // Another conflict needs a fresh notice even though the earlier one is still open.
    await a.write('other', 'left')
    await syncA.sync()
    await b.write('other', 'right')
    const c = await device()
    const { masterKey } = (await a.keys.loadKey('acc'))!
    await c.keys.saveKey('acc', masterKey)
    const third = manager(c, gateway, 'dev-c')
    // A v0.2.x client restoring a missing blob serializes just its empty field map.
    const legacyEtag = await rewriteNotice(gateway, masterKey, {})
    for (const reader of [syncA, third]) {
      await reader.sync()
      expect.soft((await reader.getStatus()).issues).toEqual([])
    }
    gateway.requests.length = 0
    await syncB.sync()
    expect.soft((await syncB.getStatus()).issues).toEqual([])
    expect(gateway.requests.filter((r) => r.step === 'list')).toHaveLength(1)
    const writes = gateway.requests.filter((r) => r.step === 'put')
    expect(writes).toHaveLength(1)
    expect(writes[0]!.headers['if-match']).toContain(legacyEtag)
    await syncA.sync()
    await third.sync()
    expect(await syncA.listPeerConflictNotices()).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    expect(await third.listPeerConflictNotices()).toEqual([])
    expect(await syncB.listConflicts()).toHaveLength(2)
    expect(await a.read('note')).toBe('first')
    expect(await b.read('note')).toBe('second')
  })

  it('never applies, overwrites or withdraws settings stored in a malformed notice', async () => {
    const { gateway, a, syncA, syncB } = await writers()
    await syncB.sync()
    const { masterKey } = (await a.keys.loadKey('acc'))!
    const original = a.settings.get().appearance.theme
    const etag = await rewriteNotice(gateway, masterKey, {
      appearance: { value: { theme: 'dark' }, deviceId: 'old', lamport: 10, updatedAt: 123 },
    })
    gateway.requests.length = 0
    await syncA.sync()
    expect(a.settings.get().appearance.theme).toBe(original)
    expect((await syncA.getStatus()).issues).toEqual([])
    await syncB.sync()
    const [conflict] = await syncB.listConflicts()
    await syncB.resolveConflict(conflict!.id, 'remote')
    await syncB.sync()
    expect(gateway.writes('acc', 'settings')).toEqual([])
    expect(gateway.item('acc', 'conflict-notice-').etag).toBe(etag)
  })

  it('alerts the new writer of an open conflict even if their previous notice was dismissed', async () => {
    const { gateway, a, b, syncA, syncB } = await writers()
    await syncB.sync()
    const c = await device()
    await c.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const third = manager(c, gateway, 'dev-c')
    await third.sync()
    await c.write('other', 'left')
    await third.sync()
    await b.write('other', 'right')
    const { conflicts } = await syncB.sync()
    await third.sync()
    const [prior] = await third.listPeerConflictNotices()
    expect(prior).toBeDefined()
    await syncB.resolveConflict(conflicts[0]!.id, 'remote')
    await syncB.sync()
    await third.sync()
    expect(await third.listPeerConflictNotices()).toEqual([])
    await c.write('note', 'third')
    await third.sync()
    await syncB.sync()
    await syncA.sync()
    await third.sync()
    expect(await syncA.listPeerConflictNotices()).toEqual([])
    const notices = await third.listPeerConflictNotices()
    expect(notices).toHaveLength(1)
    expect(notices[0]!.id).not.toBe(prior!.id)
    expect(await b.read('note')).toBe('second')
  })

  it.each(['AAAA', 'AA=='])(
    'lets only the sender repair an unreadable notice (%s) with a confirmed key',
    async (placeholder) => {
      const { gateway, a, syncA, syncB } = await writers()
      await syncB.sync()
      const { masterKey } = (await a.keys.loadKey('acc'))!
      const etag = await rewriteNotice(gateway, masterKey, {})
      const notice = gateway.item('acc', 'conflict-notice-')
      notice.blob = Buffer.from(placeholder, 'base64')
      gateway.requests.length = 0
      expect((await syncA.sync()).status).toBe('ok')
      expect.soft((await syncA.getStatus()).issues).toEqual([])
      expect(gateway.writes('acc', 'settings')).toEqual([])
      expect((await syncB.sync()).status).toBe('ok')
      expect.soft((await syncB.getStatus()).issues).toEqual([])
      expect(gateway.writes('acc', 'settings')).toEqual([`PUT ${notice.itemId}`])
      expect(gateway.requests.find((r) => r.step === 'put')?.headers['if-match']).toContain(etag)
      await syncA.sync()
      expect(await syncA.listPeerConflictNotices()).toMatchObject([{ sourceDeviceId: 'dev-b' }])
    },
  )

  it('still checks an unconfirmed key when only an unreadable notice arrives', async () => {
    const { gateway, a, syncB } = await writers()
    await syncB.sync()
    gateway.item('acc', 'conflict-notice-').blob = new Uint8Array(3)
    gateway.vault('acc').keyId = null
    const c = await device()
    await c.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const reader = manager(c, gateway, 'dev-c', { enabledDomains: ['themes'] })
    expect((await reader.sync()).status).toBe('locked')
    expect((await reader.getStatus()).errorCode).toBe('key_mismatch')
  })

  it('clears a saved notice error even after the cursor has passed its revision', async () => {
    const { gateway, a, syncA, syncB } = await writers()
    await syncB.sync()
    const notice = gateway.item('acc', 'conflict-notice-')
    notice.blob = new Uint8Array(3)
    await syncA.sync()
    const path = join(a.dir, 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(path, 'utf8'))
    const itemId = notice.itemId
    const issue = { domain: 'settings', itemId, remoteItemId: itemId, reason: 'undecryptable' }
    await writeFile(path, JSON.stringify({ ...state, remoteIssues: [issue] }))
    const restarted = manager(a, gateway, 'dev-a')
    expect((await restarted.getStatus()).issues).toHaveLength(1)
    await restarted.sync()
    expect((await restarted.getStatus()).issues).toEqual([])
  })

  it('ignores a missing notice blob on the recipient and unrelated computers', async () => {
    const { gateway, a, syncA, syncB } = await writers()
    await syncB.sync()
    const c = await device()
    await c.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    gateway.fault = (r) =>
      r.step === 'get' && r.path.includes('conflict-notice-')
        ? { status: 404, error: 'blob_missing' }
        : null
    for (const reader of [syncA, manager(c, gateway, 'dev-c')]) {
      await reader.sync()
      expect((await reader.getStatus()).issues).toEqual([])
      expect(await reader.listPeerConflictNotices()).toEqual([])
    }
    expect(gateway.writes('acc', 'settings')).toHaveLength(1)
  })
})
