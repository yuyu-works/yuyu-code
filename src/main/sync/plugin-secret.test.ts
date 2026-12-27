import { expect, it, onTestFinished, vi } from 'vitest'
import { encodeSyncItemId } from '@shared/config-sync'
import type { PluginSource } from '@shared/plugins'
import * as json from '../json-file'
import { InMemorySyncKeyStore } from './crypto'
import { ConfigSyncManager } from './manager'
import { matchesSecretSource } from './plugin-ids'
import type { PortableSecretItem } from './provider'
import * as files from './synced-files'
import { marketplacePluginHost } from './test-plugins'
import { FakeVault } from './testing/fakes'

const id = 'p0123456789ab'
const itemId = `plugin-secret:${id}`
const source = { kind: 'github', url: 'https://github.com/example/kit' } as const
const original = { first: 'old-first', second: 'old-second' }

/** Both computers already have the same untagged group when they upgrade. */
async function legacyPair() {
  const state = new Map<string, string>()
  const read = vi.spyOn(json, 'readJsonFile').mockImplementation(async (path) => {
    const text = state.get(path)
    return text ? { kind: 'ok', value: JSON.parse(text) } : { kind: 'missing' }
  })
  const write = vi.spyOn(files, 'writeForSync').mockImplementation(async (path, data) => {
    state.set(path, data)
  })
  onTestFinished(() => {
    read.mockRestore()
    write.mockRestore()
  })

  const backend = new FakeVault()
  const keyStore = new InMemorySyncKeyStore()
  // An installation matched by id lets us start with the legacy untagged snapshot.
  const plugin = (await marketplacePluginHost(id).readSnapshot())!.plugins[0]!
  const computer = (deviceId: string) => {
    const local = {
      source: plugin.source as PluginSource | null,
      values: {} as Record<string, string>,
      cleared: false,
    }
    const open = () =>
      new ConfigSyncManager({
        accountId: 'fixture',
        deviceId,
        dataDir: deviceId,
        keyStore,
        backend,
        enabledDomains: ['secrets'],
        adapter: {
          readLocalInput: async () => ({
            plugins: local.source ? [{ ...plugin, source: local.source }] : [],
            secretsVault: { pluginSecrets: { [id]: { ...local.values } } },
          }),
          pluginClearState: () => (local.cleared ? 'cleared' : undefined),
          applyRemoteChanges: async ({ upserts, deletes }) => {
            for (const { value } of upserts) {
              const group = value as Extract<PortableSecretItem, { kind: 'plugin_secret' }>
              if (!local.source || !matchesSecretSource(local.source, group.sourceId)) {
                return { upserts: [{ domain: 'secrets', itemId, status: 'deferred' }] }
              }
              local.values = { ...group.values }
            }
            if (deletes.length) local.values = {}
          },
          restoreBackupState: async () => {},
        },
      })
    return { local, open }
  }
  const a = computer('writer')
  const b = computer('reader')
  a.local.values = { ...original }
  const writer = a.open()
  await writer.initializeNewKey()
  expect(await writer.sync()).toMatchObject({ status: 'ok', pushed: 1 })
  expect(await b.open().sync()).toMatchObject({ status: 'ok', conflicts: [] })
  expect(b.local.values).toEqual(original)
  a.local.source = source
  b.local.source = source
  return { a, b, writer, remote: () => backend.store.get(encodeSyncItemId(itemId)) }
}

it.each(['tag', 'undo', 'edit', 'delete', 'other branch'])(
  'preserves a deferred plugin edit across a remote change (%s)',
  async (change) => {
    const { a, b, writer, remote } = await legacyPair()
    const edited: Record<string, string> = { ...original }
    if (change === 'tag' || change === 'undo') delete edited.first
    else edited.first = 'local-first'
    if (change === 'other branch') b.local.source = { ...source, url: `${source.url}/tree/beta` }
    b.local.values = { ...edited }
    const reader = b.open()
    expect(await reader.sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
    expect(await reader.pendingLocalChanges()).toBeNull()

    if (change === 'undo') b.local.source = null
    if (change === 'edit') a.local.values.second = 'remote-second'
    if (change === 'delete') {
      a.local.values = {}
      a.local.cleared = true
    }
    expect(await writer.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    const update = remote()
    expect(update).toMatchObject({ revision: 2, deleted: change === 'delete' })
    const next = change === 'edit' ? b.open() : reader
    expect(await next.sync()).toMatchObject({ status: 'ok' })
    if (change === 'undo') b.local.source = source
    expect(await next.sync()).toMatchObject({ status: 'ok' })
    const reopened = b.open()
    expect(await reopened.sync()).toMatchObject({ status: 'ok', pushed: 0 })
    expect(b.local.values).toEqual(edited)
    expect(remote()).toEqual(update)
    expect(await reopened.listConflicts()).toMatchObject([
      {
        itemId,
        localDeviceId: 'reader',
        localValue: { values: edited },
        remoteValue:
          change === 'delete' ? null : { sourceId: `github:${source.url}`, values: a.local.values },
      },
    ])
    expect(await reopened.pendingLocalChanges()).toBeNull()
  },
)

it('accepts the remote update after a deferred plugin edit is reverted locally', async () => {
  const { a, b, writer, remote } = await legacyPair()
  const reader = b.open()
  delete b.local.values.first
  for (const sync of [reader, reader, b.open()]) {
    expect(await sync.sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
    expect(b.local.values).toEqual({ second: original.second })
    expect(remote()?.revision).toBe(1)
  }
  b.local.values = { ...original }
  a.local.values.second = 'remote-second'
  expect(await writer.sync()).toMatchObject({ status: 'ok', pushed: 1 })
  expect(await b.open().sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
  expect(b.local.values).toEqual(a.local.values)
  expect(remote()?.revision).toBe(2)
})
