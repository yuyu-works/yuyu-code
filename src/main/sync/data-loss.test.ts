// What one device deletes, uploads or recovers must never take along what the other one has.

import type { PluginSyncBackendAnswer, PluginSyncBackendCall } from '@shared/plugin-sync'
import type { SyncStorageBackend } from '@shared/config-sync'
import type { MarketServer } from '@shared/marketplace'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemorySyncKeyStore } from './crypto'
import { ConfigSyncManager, type SyncApplyBatch } from './manager'
import {
  computeSyncChecksum,
  createActiveRecord,
  createTombstoneRecord,
  mergeCollectionItem,
} from './merge'
import { PluginSyncStorageBackend } from './plugin-backend'
import { FakeVault, SettingsAdapter } from './testing/fakes'

const ACCOUNT = 'acc-9830'
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/**
 * Refuses the settings a test names, as a store that finds a value invalid does, and deletions
 * while files are locked. Also holds MCP servers, their values and the keys of providers.
 */
class PickyAdapter extends SettingsAdapter {
  refuses: string | null = null
  locked = false
  readonly servers = new Map<string, MarketServer>()
  readonly serverValues: Record<string, Record<string, string>> = {}
  readonly keys: Record<string, string> = {}

  override async readLocalInput() {
    return {
      ...(await super.readLocalInput()),
      mcp: { servers: [...this.servers.values()] },
      secretsVault: { providerKeys: { ...this.keys }, mcpValues: { ...this.serverValues } },
    }
  }

  override async applyRemoteChanges(batch: SyncApplyBatch) {
    if (this.refuses && Object.hasOwn(batch.settings, this.refuses)) throw new Error('refused')
    const upserts = batch.upserts.filter(({ domain, value }) => {
      if (domain === 'mcp') this.servers.set((value as MarketServer).id, value as MarketServer)
      if (domain === 'secrets') {
        const { providerId, apiKey } = value as { providerId: string; apiKey: string }
        this.keys[providerId] = apiKey
      }
      return domain === 'commands-roles'
    })
    const deletes = this.locked ? [] : batch.deletes
    for (const { itemId } of deletes) {
      this.servers.delete(itemId.replace('server:', ''))
      delete this.keys[itemId.replace('provider-key:', '')]
    }
    await super.applyRemoteChanges({ ...batch, upserts, deletes })
    if (!this.locked) return
    return { deletes: batch.deletes.map((item) => ({ ...item, status: 'failed' as const })) }
  }
}

interface StoredState {
  cursor?: number
  items: Record<string, Record<string, unknown>>
}

function setup(backend: SyncStorageBackend) {
  const keyStore = new InMemorySyncKeyStore()
  let recoveryCode: string | null = null
  let clock = 1_720_000_000_000
  return async (deviceId: string, settings: Record<string, unknown> = {}) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kettu-sync-loss-'))
    tempDirs.push(dataDir)
    const adapter = new PickyAdapter(settings)
    const open = () =>
      new ConfigSyncManager({
        accountId: ACCOUNT,
        deviceId,
        dataDir,
        keyStore,
        backend,
        adapter,
        enabledDomains: ['settings', 'commands-roles', 'mcp', 'secrets'],
        requireExecutableGate: false,
        now: () => (clock += 100),
      })
    const device = {
      adapter,
      manager: open(),
      sync: async () => {
        const result = await device.manager.sync()
        expect(result).toMatchObject({ status: 'ok' })
        return result
      },
      /** Starts Kettu again, after an optional change to what it had stored. */
      restart: async (edit?: (state: StoredState) => void) => {
        await device.manager.dispose()
        if (edit) {
          const path = join(dataDir, 'state.json')
          const state = JSON.parse(await readFile(path, 'utf8')) as StoredState
          edit(state)
          await writeFile(path, JSON.stringify(state))
        }
        device.manager = open()
      },
    }
    if (recoveryCode === null) recoveryCode = (await device.manager.initializeNewKey()).recoveryCode
    else await device.manager.importRecoveryCode(recoveryCode)
    return device
  }
}

/** Both devices with the same command, synced. */
async function pair(backend: SyncStorageBackend) {
  const device = setup(backend)
  const a = await device('dev_a')
  const b = await device('dev_b')
  a.adapter.commands.set('cmd', 'v1')
  for (const each of [a, b, a]) await each.sync()
  expect(b.adapter.commands.get('cmd')).toBe('v1')
  return { a, b }
}

/** A storage plugin that keeps items in memory; `checks` is whether it looks at what it is told. */
function fakePlugin({ checks }: { checks: boolean }) {
  const vault = new FakeVault()
  const calls: PluginSyncBackendCall[] = []
  const hooks: { before: ((call: PluginSyncBackendCall) => Promise<void>) | null } = {
    before: null,
  }
  const listItem = (itemId: string) => {
    const { ciphertext, ...entry } = vault.store.get(itemId)!
    return {
      ...entry,
      sizeBytes: entry.deleted ? 0 : ciphertext.byteLength,
      tombstoneExpiresAt: entry.deleted ? entry.updatedAt + 1 : null,
      deviceId: null,
    }
  }
  const answer = async (call: PluginSyncBackendCall): Promise<unknown> => {
    if (call.action === 'getStatus') {
      const { usedBytes, quotaBytes } = await vault.status()
      const nextRevision = vault.revision + 1
      return { generation: vault.generation, nextRevision, itemCount: 0, usedBytes, quotaBytes }
    }
    if (call.action === 'listItems') {
      const { items } = await vault.list({ since: call.payload.sinceRevision })
      return {
        generation: vault.generation,
        latestRevision: vault.revision,
        hasMore: false,
        items: items.map(({ itemId }) => listItem(itemId)),
      }
    }
    if (call.action === 'resetVault') {
      const { vaultGeneration } = await vault.reset()
      return { generation: vaultGeneration, nextRevision: 1, updatedAt: 1 }
    }
    const { domain, itemId } = call.payload
    const stored = vault.store.get(itemId)
    if (call.action === 'getItem') {
      if (!stored) return null
      const ciphertextBase64 = stored.deleted
        ? ''
        : Buffer.from(stored.ciphertext).toString('base64')
      return { ...listItem(itemId), ciphertextBase64 }
    }
    const { expectedEtag, generation } = call.payload
    if (checks && generation !== vault.generation) throw new Error('another generation')
    const known = checks ? expectedEtag : stored?.etag
    if (checks && stored && !stored.deleted && stored.etag !== expectedEtag) {
      const { etag: currentEtag, revision: currentRevision } = stored
      return { ok: false, conflict: true, currentEtag, currentRevision }
    }
    if (call.action === 'putItem') {
      const put = await vault.put({
        domain,
        itemId,
        schemaVersion: call.payload.schemaVersion,
        vaultGeneration: generation,
        ciphertext: new Uint8Array(Buffer.from(call.payload.ciphertextBase64, 'base64')),
        ...(known ? { ifMatch: known } : { ifNoneMatch: '*' as const }),
      })
      return { ...put, sizeBytes: 1 }
    }
    if (!stored) return { ok: false, conflict: true, currentEtag: '', currentRevision: 0 }
    const gone = await vault.delete({ domain, itemId, vaultGeneration: generation })
    return { ...gone, tombstoneExpiresAt: 1 }
  }
  const invoke = async (call: PluginSyncBackendCall): Promise<PluginSyncBackendAnswer> => {
    calls.push(call)
    const { before } = hooks
    hooks.before = null
    await before?.(call)
    try {
      return { ok: true, result: await answer(call) }
    } catch (error) {
      return { ok: false, code: 'failed', message: String(error) }
    }
  }
  const backend = new PluginSyncStorageBackend({ backendId: 'plugin:p000000000000:fake', invoke })
  /** Acts once, just before the plugin gets the next call of this kind. */
  const beforeNext = (action: PluginSyncBackendCall['action'], act: () => Promise<void>) => {
    const wait = async (call: PluginSyncBackendCall): Promise<void> => {
      if (call.action === action) await act()
      else hooks.before = wait
    }
    hooks.before = wait
  }
  return { vault, calls, backend, beforeNext }
}

describe('a deletion in the cloud (#9830)', () => {
  const live = (content: string, baseChecksum?: string | null) =>
    createActiveRecord({
      domain: 'commands-roles',
      itemId: 'command:cmd',
      value: { id: 'cmd', content },
      lamport: 10,
      updatedAt: 2000,
      deviceId: 'dev_b',
      ...(baseChecksum === undefined ? {} : { baseChecksum }),
    })
  const deletionOf = (content: string | null) =>
    createTombstoneRecord({
      domain: 'commands-roles',
      itemId: 'command:cmd',
      lamport: 2,
      deletedAt: 1000,
      deviceId: 'dev_a',
      baseChecksum: content && computeSyncChecksum({ id: 'cmd', content }),
    })

  it.each([
    ['an earlier version', deletionOf('v1')],
    ['a version it does not name', deletionOf(null)],
  ])('of %s keeps the item and reports a conflict', (_, deletion) => {
    const local = live('v2')
    const merged = mergeCollectionItem(local, deletion, { now: 3000 })
    expect(merged).toMatchObject({ winner: 'conflict', record: { value: local.value } })
    expect(merged.conflict).toMatchObject({ localValue: local.value, remoteValue: null })
    // The same the other way round: deleted here, changed in the cloud.
    expect(mergeCollectionItem(deletion, local, { now: 3000 }).winner).toBe('conflict')
  })

  it('of this very version deletes the item', () => {
    const merged = mergeCollectionItem(live('v2', null), deletionOf('v2'), { now: 3000 })
    expect(merged).toMatchObject({ winner: 'remote', conflict: null, record: { deleted: true } })
  })

  it('takes along what was uploaded here and not changed since, and it stays deleted', async () => {
    const { a, b } = await pair(new FakeVault())
    b.adapter.commands.set('cmd', 'v2')
    for (const each of [b, a]) await each.sync()
    a.adapter.commands.delete('cmd')
    for (const each of [a, b, a, b]) expect((await each.sync()).conflicts).toEqual([])
    expect([a.adapter.commands.size, b.adapter.commands.size]).toEqual([0, 0])
  })

  it('keeps what was changed here, and asks only once', async () => {
    const { a, b } = await pair(new FakeVault())
    a.adapter.commands.delete('cmd')
    await a.sync()
    b.adapter.commands.set('cmd', 'v2')
    const { conflicts } = await b.sync()
    expect(conflicts).toHaveLength(1)
    for (const each of [a, b, b]) expect((await each.sync()).conflicts).toEqual([])
    expect(b.adapter.commands.get('cmd')).toBe('v2')
    await b.manager.resolveConflict(conflicts[0]!.id, 'local')
    for (const each of [b, a, b]) expect((await each.sync()).conflicts).toEqual([])
    expect([a, b].map(({ adapter }) => adapter.commands.get('cmd'))).toEqual(['v2', 'v2'])
  })

  it('keeps the item when the deletion is older than what was uploaded here', async () => {
    const vault = new FakeVault()
    const { b } = await pair(vault)
    const stored = [...vault.store.values()].find(({ domain }) => domain === 'commands-roles')
    b.adapter.commands.set('cmd', 'v2')
    await b.sync()
    // A store that lost the upload to a deletion made before it.
    vault.store.set(stored!.itemId, {
      ...stored!,
      deleted: true,
      etag: '"old"',
      updatedAt: 1_720_000_000_000,
    })
    await b.restart((state) => void Object.assign(state, { cursor: 0 }))
    expect((await b.sync()).conflicts).toHaveLength(1)
    expect(b.adapter.commands.get('cmd')).toBe('v2')
  })

  it('is not sent over an item another device created meanwhile', async () => {
    const vault = new FakeVault()
    const device = setup(vault)
    const a = await device('dev_a')
    const b = await device('dev_b')
    for (const each of [a, b]) await each.sync()
    // Never reached the cloud from here, so its deletion is about nothing in there.
    a.adapter.commands.set('cmd', 'from a')
    vault.beforePut = () => Promise.reject(new Error('offline'))
    expect((await a.manager.sync()).status).toBe('error')
    a.adapter.commands.delete('cmd')
    const list = vault.list.bind(vault)
    vault.list = async (params) => {
      const listed = await list(params)
      vault.list = list
      b.adapter.commands.set('cmd', 'from b')
      await b.sync()
      return listed
    }
    await a.sync()
    expect([...vault.store.values()].map(({ deleted }) => deleted)).toEqual([false])
    await a.sync()
    await b.sync()
    expect(a.adapter.commands.get('cmd')).toBe('from b')
    expect(b.adapter.commands.get('cmd')).toBe('from b')
  })

  it.each([true, false])(
    'spares a newer upload in the storage of a plugin (which checks: %s)',
    async (checks) => {
      const { backend, beforeNext } = fakePlugin({ checks })
      const { a, b } = await pair(backend)
      a.adapter.commands.delete('cmd')
      beforeNext('getItem', async () => {
        b.adapter.commands.set('cmd', 'v2')
        await b.sync()
      })
      const firstA = await a.sync()
      await b.sync()
      expect(b.adapter.commands.get('cmd')).toBe('v2')
      const secondA = await a.sync()
      const conflicts = [...firstA.conflicts, ...secondA.conflicts]
      if (conflicts.length > 0) {
        expect(conflicts).toMatchObject([{ remoteValue: { content: 'v2' } }])
      } else {
        expect(a.adapter.commands.get('cmd')).toBe('v2')
      }
    },
  )

  it.each([true, false])(
    'deletes an unchanged item through a plugin (which checks: %s)',
    async (checks) => {
      const { a, b } = await pair(fakePlugin({ checks }).backend)
      a.adapter.commands.delete('cmd')
      for (const each of [a, b, a, b]) expect((await each.sync()).conflicts).toEqual([])
      expect([a.adapter.commands.size, b.adapter.commands.size]).toEqual([0, 0])
    },
  )
})

describe('a conflict whose item is changed again before it is settled', () => {
  async function conflicted() {
    const { a, b } = await pair(new FakeVault())
    a.adapter.commands.set('cmd', 'from a')
    await a.sync()
    b.adapter.commands.set('cmd', 'from b')
    const { conflicts } = await b.sync()
    b.adapter.commands.set('cmd', 'from b, later')
    return { a, b, id: conflicts[0]!.id }
  }

  it.each([false, true])('keeps the latest text of this device (synced: %s)', async (synced) => {
    const { a, b, id } = await conflicted()
    if (synced) await b.sync()
    await b.manager.resolveConflict(id, 'local')
    for (const each of [b, a]) await each.sync()
    expect([a, b].map(({ adapter }) => adapter.commands.get('cmd'))).toEqual([
      'from b, later',
      'from b, later',
    ])
  })

  it('keeps an item made again after its deletion here', async () => {
    const { a, b } = await pair(new FakeVault())
    a.adapter.commands.set('cmd', 'from a')
    await a.sync()
    b.adapter.commands.delete('cmd')
    const { conflicts } = await b.sync()
    b.adapter.commands.set('cmd', 'made again')
    await b.manager.resolveConflict(conflicts[0]!.id, 'local')
    expect(b.adapter.commands.get('cmd')).toBe('made again')
  })
})

describe('the storage of a plugin (#9832)', () => {
  it.each([
    ['getItem', true],
    ['getItem', false],
    // One that does not check cannot be held back between the look before and the look after.
    ['putItem', true],
  ] as const)(
    'keeps the first upload when two devices start at once (before %s, which checks: %s)',
    async (action, checks) => {
      const { backend, beforeNext, calls } = fakePlugin({ checks })
      const device = setup(backend)
      const a = await device('dev_a')
      const b = await device('dev_b')
      a.adapter.commands.set('cmd', 'from a')
      b.adapter.commands.set('cmd', 'from b')
      beforeNext(action, () => a.sync().then(() => undefined))
      const { conflicts } = await b.sync()
      const puts = calls.filter((call) => call.action === 'putItem')
      expect(puts[0]!.payload).toMatchObject({ expectedEtag: null, ifNoneMatch: '*' })
      expect(conflicts).toMatchObject([
        { localValue: { content: 'from b' }, remoteValue: { content: 'from a' } },
      ])
      for (const each of [a, b]) await each.sync()
      expect(a.adapter.commands.get('cmd')).toBe('from a')
      expect(b.adapter.commands.get('cmd')).toBe('from b')
    },
  )

  const about = { domain: 'settings', itemId: 'general', vaultGeneration: 1 } as const
  const upload = (text: string) => ({
    ...about,
    schemaVersion: 1,
    ciphertext: new TextEncoder().encode(text),
    ifNoneMatch: '*' as const,
  })

  it('reports an upload that was replaced at once as a conflict', async () => {
    const { backend, beforeNext, vault } = fakePlugin({ checks: false })
    // The other device's upload arrives between this one's and the look after it.
    beforeNext('putItem', async () => {
      beforeNext('getItem', async () => {
        const [stored] = vault.store.values()
        const ciphertext = new TextEncoder().encode('theirs')
        await vault.put({ ...upload('theirs'), ciphertext, ifMatch: stored!.etag })
      })
    })
    expect(await backend.put(upload('mine'))).toMatchObject({ ok: false, reason: 'etag_mismatch' })
  })

  it('tells why it did not delete', async () => {
    const { backend, vault } = fakePlugin({ checks: true })
    const remove = { ...about, ifMatch: '"1"' }
    expect(await backend.delete(remove)).toEqual({ ok: false, reason: 'not_found' })
    const put = await backend.put(upload('v1'))
    expect(put).toMatchObject({ ok: true, etag: '"1"' })
    expect(await backend.delete({ ...remove, ifMatch: '"0"' })).toEqual({
      ok: false,
      reason: 'etag_mismatch',
      currentEtag: '"1"',
    })
    vault.generation = 2
    expect(await backend.delete(remove)).toEqual({
      ok: false,
      reason: 'vault_generation_mismatch',
      serverGeneration: 2,
    })
    vault.generation = 1
    expect(await backend.delete(remove)).toMatchObject({ ok: true })
    expect(await backend.delete(remove)).toEqual({ ok: false, reason: 'not_found' })
  })

  it('passes on the reason a plugin gives', async () => {
    const answer = { ok: false, conflict: true, currentEtag: '', currentRevision: 0 }
    const { vault, backend } = fakePlugin({ checks: true })
    await backend.put(upload('v1'))
    const saying = (more: object) => {
      const told = new PluginSyncStorageBackend({
        backendId: backend.id,
        invoke: async () => ({ ok: true, result: { ...answer, ...more } }),
      })
      return told.delete(about)
    }
    expect(await saying({ reason: 'not_found' })).toEqual({ ok: false, reason: 'not_found' })
    expect(
      await saying({ reason: 'vault_generation_mismatch', currentGeneration: 4 }),
    ).toMatchObject({ reason: 'vault_generation_mismatch', serverGeneration: 4 })
    expect(vault.store.size).toBe(1)
  })
})
