// The plugins of two computers. A list of plugins that one of them cannot read, or that lacks some
// though nobody uninstalled them, takes no plugin away from the other. GitHub credentials
// must stay with their source even when two installations share a legacy local id.

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { pluginId } from '../../agent-host/plugins/plugin-id'
import {
  PLAN_KIT,
  platformPackage,
  pluginPackage,
  pluginRepos,
  REVIEW_KIT,
  SHIP_KIT,
} from '../../agent-host/plugins/sync-fixture'
import {
  CONFIG_SYNC_SCHEMA_VERSION,
  DEFAULT_SYNC_OPTIONAL_DOMAINS,
  encodeSyncItemId,
} from '@shared/config-sync'
import { pluginQuotaSourceKey } from '@shared/external-quotas'
import { decryptSyncJson, encryptSyncJson, syncKeyId } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { createActiveRecord, sentItem } from './merge'
import { sanitizePluginItem } from './provider'
import { gatewayBackend, removeDevices } from './test-devices'
import { marketplacePluginHost, pluginComputer } from './test-plugins'

afterEach(removeDevices)

const NOTES = 'What the plugin keeps.'

type Computer = Awaited<ReturnType<typeof pluginComputer>>

/** Has the plugin keep something on the computer, and gives the file. */
async function keepNotes({ host }: Computer, id: string): Promise<string> {
  const file = join(host().plugins.dataDir(id), 'notes.txt')
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, NOTES)
  return file
}

/** Two computers with the review kit, which keeps something on the second. */
async function pair(files?: Record<string, string>) {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  if (files) repos.files[REVIEW_KIT] = files
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  const settle = async (): Promise<void> => {
    for (const { sync } of [a, b, a, b]) expect(await sync.sync()).toMatchObject({ status: 'ok' })
  }
  const { id } = await a.host().install(REVIEW_KIT)
  await settle()
  if (files) await b.host().install(REVIEW_KIT)
  expect(await b.names()).toEqual(['review-kit'])
  const kept = await keepNotes(b, id)
  const expectKept = async (): Promise<void> => {
    expect(await b.names()).toContain('review-kit')
    expect(b.removed).toEqual([])
    expect(await readFile(kept, 'utf8')).toBe(NOTES)
  }
  /** What went over the network so far. */
  const traffic = (): number[] => [
    gateway.requests.filter(({ step }) => step === 'put').length,
    repos.downloads,
  ]
  return { a, b, id, settle, expectKept, traffic }
}

/** Starts the app again on a list whose record of the plugin a later version wrote. */
async function restartOnLaterRecord(computer: Computer, id: string): Promise<void> {
  await computer.restart()
  const list = JSON.parse(await readFile(computer.list, 'utf8'))
  Object.assign((list.plugins[id].contents.platform ??= {}), { later: true })
  await writeFile(computer.list, JSON.stringify(list))
}

describe('a computer whose list of plugins cannot be read', () => {
  it('leaves the plugins of the others alone, and syncs again once it reads', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    a.host().disk.fails = true
    await settle()
    await expectKept()
    await b.host().install(SHIP_KIT)
    await settle()
    a.host().disk.fails = false
    await settle()
    await expectKept()
    expect((await a.names()).sort()).toEqual(['review-kit', 'ship-kit'])
  })
})

describe('a computer whose list of plugins was damaged', () => {
  it.each<[string, (list: string, id: string) => string]>([
    ['all of it', () => '{"version":1,"plugins":{'],
    [
      'one record',
      (list, id) => {
        const read = JSON.parse(list)
        read.plugins[id].updatedAt = null
        return JSON.stringify(read)
      },
    ],
  ])('has its plugins back in the same run as they were, for %s', async (_, damage) => {
    const { a, id, settle, expectKept, traffic } = await pair()
    await a.host().install(SHIP_KIT)
    await a.host().plugins.setSetting(id, 'team', 'blue')
    const kept = await keepNotes(a, id)
    await settle()
    await a.restart()
    await writeFile(a.list, damage(await readFile(a.list, 'utf8'), id))
    await settle()
    expect((await a.names()).sort()).toEqual(['review-kit', 'ship-kit'])
    const plugin = (await a.host().plugins.list()).find((one) => one.id === id)
    expect(plugin).toMatchObject({ enabled: true, values: { team: 'blue' } })
    expect(a.removed).toEqual([])
    expect(await readFile(kept, 'utf8')).toBe(NOTES)
    await expectKept()
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
  })

  it('has them back when its user installed another first', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, '{"version":1,"plugins":{')
    await a.host().install(SHIP_KIT)
    await settle()
    await expectKept()
    for (const { names } of [a, b]) {
      expect((await names()).sort()).toEqual(['review-kit', 'ship-kit'])
    }
  })

  it('leaves one that sync never installs to its user, and downloads it once', async () => {
    const { a, id, settle, expectKept, traffic } = await pair(platformPackage('review-kit'))
    await a.host().plugins.setSetting(id, 'team', 'blue')
    await settle()
    await restartOnLaterRecord(a, id)
    await settle()
    expect(await a.names()).toEqual([])
    expect((await a.sync.getStatus()).issues).toMatchObject([{ reason: 'install_by_hand' }])
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
    await a.host().install(REVIEW_KIT)
    await settle()
    expect(await a.sync.getStatus()).toMatchObject({ issues: [], unresolvedConflicts: 0 })
    expect((await a.host().plugins.list())[0]).toMatchObject({ values: { team: 'blue' } })
    await expectKept()
  })
})

describe('a computer whose list lacks a plugin', () => {
  it('takes none from the others when nobody uninstalled one there', async () => {
    const { a, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, JSON.stringify({ version: 1, plugins: {} }))
    await settle()
    await expectKept()
    await a.host().install(SHIP_KIT)
    await settle()
    await expectKept()
  })

  it('takes none from the others when a record does not read', async () => {
    const { a, b, id, settle, expectKept } = await pair(platformPackage('review-kit'))
    await a.host().install(SHIP_KIT)
    await settle()
    await restartOnLaterRecord(a, id)
    await settle()
    await expectKept()
    await a.host().install(PLAN_KIT)
    await settle()
    await expectKept()
    await a.restart()
    await settle()
    await expectKept()
    expect((await b.names()).sort()).toEqual(['plan-kit', 'review-kit', 'ship-kit'])
  })

  it.each([
    ['over itself', false],
    ['after it was uninstalled', true],
  ])('takes none away for one installed from another spelling %s', async (_, isUninstalled) => {
    const { a, id, settle, expectKept, traffic } = await pair()
    if (isUninstalled) await a.host().plugins.uninstall(id)
    expect((await a.host().install('https://github.com/Example/Review-Kit')).id).toBe(id)
    await settle()
    await expectKept()
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
  })

  it('takes away what its user uninstalled, also when the app started again since', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.restart()
    await settle()
    expect(await b.names()).toEqual([])
    expect(b.removed).toEqual([id])
  })

  it('takes away only the one its user uninstalled', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().install(SHIP_KIT)
    await settle()
    await a.host().plugins.uninstall(id)
    await settle()
    expect(await b.names()).toEqual(['ship-kit'])
    expect(b.removed).toEqual([id])
  })

  it.each([
    ['where it was installed', 'a'],
    ['on the other computer', 'b'],
  ] as const)('takes away one from a link to its readme, uninstalled %s', async (_, where) => {
    const { settle, ...both } = await pair()
    const { id } = await both.a.host().install(`${SHIP_KIT}#readme`)
    await settle()
    expect(await both.b.names()).toContain('ship-kit')
    await both[where].host().plugins.uninstall(id)
    await settle()
    for (const { names } of [both.a, both.b]) expect(await names()).toEqual(['review-kit'])
  })

  it('takes away a plugin that came back and was uninstalled again', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.host().install(REVIEW_KIT)
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    await a.host().plugins.uninstall(id)
    await settle()
    expect(await b.names()).toEqual([])
  })
})

const ALIAS = 'https://github.com/Example/Review-Kit.git/'

it('syncs settings and removal under one id across GitHub spellings', async () => {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  const { id } = await a.host().install(ALIAS)
  expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
  const settle = async () => {
    for (const each of [a, b, a, b]) {
      expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
  }
  await settle()
  expect(gateway.live('acc', 'plugins')).toEqual([encodeSyncItemId(`github:${REVIEW_KIT}`)])
  await b.host().plugins.setSetting(id, 'team', 'blue')
  await settle()
  expect((await a.host().plugins.list())[0]?.values).toEqual({ team: 'blue' })
  await a.host().plugins.uninstall(id)
  await settle()
  expect(await b.names()).toEqual([])
  expect(gateway.live('acc', 'plugins')).toEqual([])
})

const KITS = 'https://github.com/example/kits'
const FOLDER = `${KITS}/tree/main/plugins/foo`
const MIXED = 'https://github.com/Example/Review-Kit'
const BETA = `${REVIEW_KIT}/tree/beta`

/** Keep the installations independent, even when a different branch has the same local id. */
async function syncSecrets(sync: Computer['sync']) {
  sync.updateDomainConfig(['secrets'], DEFAULT_SYNC_OPTIONAL_DOMAINS)
  expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
}

async function credentialPair() {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  const tokens: Record<string, Record<string, string>> = {}
  const received: typeof tokens = {}
  const a = await pluginComputer(gateway, repos, 'dev-a', undefined, tokens)
  const b = await pluginComputer(gateway, repos, 'dev-b', a, received)
  return { a, b, tokens, received, gateway, repos }
}

/** Hiding the sender's plugin list produces the same untagged value as a legacy export. */
async function legacyCredential(
  url: string,
  values: Record<string, string> = { token: 'fixture-token' },
) {
  const pair = await credentialPair()
  const { a, tokens, gateway } = pair
  const { id } = await a.host().install(url)
  tokens[id] = { ...values }
  a.reads.as = (snapshot) => ({ ...snapshot, plugins: [] })
  expect(await a.sync.sync()).toMatchObject({ status: 'ok' })
  expect(gateway.live('acc', 'secrets')).toEqual([encodeSyncItemId(`plugin-secret:${id}`)])
  return { ...pair, id }
}

/** Keep only the metadata an older version recorded after saving the value locally. */
async function legacySecretState(computer: Computer, id: string) {
  const path = join(computer.list, '..', '..', 'sync', 'acc', 'state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const key = `secrets\0plugin-secret:${id}`
  const { record, etag, revision, remoteItemId } = state.items[key]
  expect(record).toMatchObject({ deviceId: 'dev-a', value: null })
  state.items[key] = { record, etag, revision, remoteItemId }
  await writeFile(path, JSON.stringify(state))
}

it.each(['sender', 'receiver'])(
  'does not relabel a legacy credential before an update by the %s',
  async (writer) => {
    const { a, b, id, received, gateway, repos } = await legacyCredential(BETA)
    await syncSecrets(b.sync)
    await legacySecretState(b, id)
    received[id] = { token: 'fixture-token' }

    expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
    const writes = gateway.writes('acc', 'secrets')
    await syncSecrets(b.open())
    expect(gateway.writes('acc', 'secrets')).toEqual(writes)
    expect(received[id]).toEqual({ token: 'fixture-token' })
    const other: typeof received = {}
    const c = await pluginComputer(gateway, repos, 'dev-c', a, other)
    expect((await c.host().install(REVIEW_KIT)).id).toBe(id)
    await syncSecrets(c.sync)
    expect(other).toEqual({})

    if (writer === 'sender') {
      a.reads.as = (snapshot) => snapshot
      await syncSecrets(a.open())
      await syncSecrets(b.open())
      await syncSecrets(c.open())
      expect(other).toEqual({})
      await c.host().plugins.uninstall(id)
      expect((await c.host().install(BETA)).id).toBe(id)
    } else {
      received[id] = { token: 'new-local-value' }
      await syncSecrets(b.open())
    }
    await syncSecrets(c.open())
    expect(other).toEqual(received)
    expect(gateway.writes('acc', 'secrets')).toHaveLength(writes.length + 1)
  },
)

it.each(['edit', 'clear'])(
  'keeps an untouched legacy field off another branch after a partial %s',
  async (operation) => {
    const original = { first: 'beta-first', second: 'beta-second' }
    const { a, b, id, received, gateway, repos } = await legacyCredential(BETA, original)
    await syncSecrets(b.sync)
    await legacySecretState(b, id)
    const local: Record<string, string> = { ...original }
    received[id] = local
    expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
    const writes = gateway.writes('acc', 'secrets')

    if (operation === 'edit') local.first = 'local-first'
    else delete local.first
    const edited = { ...local }
    const upgraded = b.open()
    for (const sync of [upgraded, upgraded, b.open()]) {
      await syncSecrets(sync)
      expect(gateway.writes('acc', 'secrets')).toEqual(writes)
      expect(received[id]).toEqual(edited)
    }
    const other: typeof received = {}
    const c = await pluginComputer(gateway, repos, 'dev-c', a, other)
    expect((await c.host().install(REVIEW_KIT)).id).toBe(id)
    await syncSecrets(c.sync)
    expect(other).toEqual({})

    // Once every remaining field was replaced here, the new source can own the record.
    received[id] = { ...edited, second: 'local-second' }
    await syncSecrets(b.open())
    await syncSecrets(c.open())
    expect(other).toEqual(received)
    expect(gateway.writes('acc', 'secrets')).toHaveLength(writes.length + 1)
  },
)

it.each(['live', 'restarted', 'upgraded'])(
  'keeps a confirmed credential through undo and reinstall (%s)',
  async (session) => {
    const { a, b, tokens, received, gateway } = await credentialPair()
    const { id } = await a.host().install(BETA)
    tokens[id] = { token: 'beta-only' }
    await syncSecrets(a.sync)
    const writes = gateway.writes('acc', 'secrets')
    if (session === 'upgraded') await legacySecretState(a, id)
    await a.host().plugins.uninstall(id, { undoable: true })
    await syncSecrets(session === 'live' ? a.sync : a.open())
    expect(gateway.writes('acc', 'secrets')).toEqual(writes)
    expect((await b.host().install(BETA)).id).toBe(id)
    await syncSecrets(b.sync)
    expect(received).toEqual(tokens)
    await a.host().plugins.restore(id)
    await syncSecrets(a.open())
    expect(gateway.writes('acc', 'secrets')).toEqual(writes)

    // Restart ends the undo period. Model the host's cleanup of the in-memory vault too.
    await a.host().plugins.uninstall(id, { undoable: true })
    await a.restart()
    await a.host().plugins.cleanupPendingRemovals()
    delete tokens[id]
    expect((await a.host().install(REVIEW_KIT)).id).toBe(id)
    await syncSecrets(a.open())
    expect(tokens).toEqual({})
    await a.host().plugins.uninstall(id)
    expect((await a.host().install(BETA)).id).toBe(id)
    await syncSecrets(a.open())
    expect(tokens).toEqual(received)
    expect(gateway.writes('acc', 'secrets')).toEqual(writes)
  },
)

it('keeps the confirmed credential source when an id is reused before cleanup', async () => {
  const { a, b, tokens, received, gateway } = await credentialPair()
  const { id } = await a.host().install(BETA)
  tokens[id] = { token: 'beta-only' }
  await syncSecrets(a.sync)
  const writes = gateway.writes('acc', 'secrets')
  await a.host().plugins.uninstall(id)
  expect((await a.host().install(REVIEW_KIT)).id).toBe(id)
  await syncSecrets(a.open())
  expect(gateway.writes('acc', 'secrets')).toEqual(writes)
  expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
  await syncSecrets(b.sync)
  expect(received).toEqual({})
})

it.each([
  { kind: 'kettu', id: 'sample' },
  { kind: 'local', path: '/plugins/sample' },
  { kind: 'local', path: '/downloads/sample.zip', zip: 'sample' },
] as const)('restores a legacy credential by id for %o', async (source) => {
  const { a, b, tokens, received, gateway } = await credentialPair()
  const id = pluginId(source)
  tokens[id] = { token: 'fixture-token' }
  const { plugins } = (await marketplacePluginHost(id).readSnapshot())!
  a.reads.as = (snapshot) => ({ ...snapshot, plugins: [{ ...plugins[0]!, source }] })
  b.reads.as = a.reads.as
  await syncSecrets(a.sync)
  const writes = gateway.writes('acc', 'secrets')
  await syncSecrets(b.sync)
  expect(received).toEqual(tokens)
  await syncSecrets(b.open())
  expect(gateway.writes('acc', 'secrets')).toEqual(writes)
})

it('never assigns a legacy credential to another GitHub branch with the same id', async () => {
  const { b, id, received, gateway } = await legacyCredential(BETA)
  expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
  const writes = gateway.writes('acc', 'secrets')
  for (const sync of [b.sync, b.open()]) {
    expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    expect(received).toEqual({})
    expect(gateway.writes('acc', 'secrets')).toEqual(writes)
  }
})

it('waits for a matching GitHub source before applying a legacy credential', async () => {
  const { a, b, id, received } = await legacyCredential(MIXED)
  expect(await b.sync.sync()).toMatchObject({ status: 'ok' })
  expect(received).toEqual({})
  expect((await b.host().install(REVIEW_KIT)).id).toBe(id)
  expect(await b.sync.sync()).toMatchObject({ status: 'ok' })
  expect(received).toEqual({})
  a.reads.as = (snapshot) => snapshot
  b.sync = b.open()
  for (const each of [a, b, a, b]) {
    expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  }
  expect(received).toEqual({ [id]: { token: 'fixture-token' } })
})

it('keeps the 0.2.13 folder credential and quota source on a new computer', async () => {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  const files = pluginPackage(
    'foo',
    { 'sh.kettu/main.js': 'export {}' },
    {
      'sh.kettu': {
        format: 1,
        script: './sh.kettu/main.js',
        api: 1,
        settings: [{ key: 'token', title: 'Token', type: 'secret' }],
        quotaSource: { id: 'usage', title: 'Usage' },
      },
    },
  )
  repos.files[KITS] = Object.fromEntries(
    Object.entries(files).map(([name, data]) => [`plugins/Foo/${name}`, data]),
  )
  // 0.2.13 hashed github:example/kits/plugins/foo, without the branch.
  const legacy = 'pb6b3d2f283b7'
  const credential = { token: 'fixture-token' }
  const a = await pluginComputer(gateway, repos, 'dev-a', undefined, { [legacy]: credential })
  await a.host().install(`${KITS}/tree/beta/plugins/Foo`)
  expect(await a.sync.sync()).toMatchObject({ status: 'ok' })
  expect(gateway.live('acc', 'secrets')).toEqual([encodeSyncItemId(`plugin-secret:${legacy}`)])

  const received: Record<string, Record<string, string>> = {}
  const b = await pluginComputer(gateway, repos, 'dev-b', a, received)
  expect(await b.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  // Credentials tagged with a source wait for the installation to be visible.
  expect(await b.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  const [plugin] = await b.host().plugins.list()
  expect(received[plugin!.id]).toEqual(credential)
  const [quota] = b.host().plugins.quotaSources('en')
  expect(pluginQuotaSourceKey(quota!.pluginId, quota!.decl.id)).toBe(`plugin:${legacy}:usage`)
  const writes = gateway.writes('acc', 'secrets')
  for (const each of [a, b, a, b]) expect((await each.sync.sync()).conflicts).toEqual([])
  expect(gateway.writes('acc', 'secrets')).toEqual(writes)
})

it.each([
  [BETA, REVIEW_KIT],
  [REVIEW_KIT, BETA],
])('keeps credentials for %s off a different branch installed first', async (first, other) => {
  const { a, b, tokens, received, gateway } = await credentialPair()
  const { id } = await a.host().install(first)
  await a.host().install(other)
  expect((await b.host().install(other)).id).toBe(id)
  await b.host().install(first)
  tokens[id] = { token: 'first-only' }
  for (const each of [a, b, b, a, b]) {
    expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    expect(received[id]).toBeUndefined()
  }
  expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
})

/** An older app used the URL as entered, both in its sync state and in the vault. */
async function legacyPair(url: string, other?: string) {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  repos.files[KITS] = Object.fromEntries(
    Object.entries(pluginPackage('foo')).map(([name, data]) => [`plugins/foo/${name}`, data]),
  )
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  const { masterKey } = (await a.keys.loadKey('acc'))!
  const { generation: vaultGeneration } = gateway.vault('acc')
  const old = other ? [a, b] : [a]
  for (const each of old) await each.sync.sync()
  const entries = []
  for (const each of old) {
    const address = each === a ? url : other!
    const deviceId = each === a ? 'dev-a' : 'dev-b'
    await each.host().install(address)
    const [installed] = await each.host().plugins.listForSync()
    const itemId = `github:${address}`
    const value = {
      ...sanitizePluginItem(installed!),
      id: itemId,
      source: { kind: 'github', url: address },
    }
    const info = { domain: 'plugins', itemId, deviceId, lamport: 1, updatedAt: Date.now() } as const
    const params = {
      domain: 'plugins' as const,
      itemId: encodeSyncItemId(itemId),
      schemaVersion: CONFIG_SYNC_SCHEMA_VERSION,
      vaultGeneration,
      keyId: syncKeyId(masterKey),
    }
    const { ciphertext } = encryptSyncJson({
      ...params,
      masterKey,
      accountId: 'acc',
      payload: { kind: 'collection_item', ...info, ...sentItem(value), baseChecksum: null },
    })
    const backend = gatewayBackend(gateway, 'acc', deviceId)
    const put = await backend.put({ ...params, ciphertext, ifNoneMatch: '*' })
    if (!put.ok) throw new Error('Could not store the old entry')
    const record = createActiveRecord({ ...info, value })
    entries.push({ record, etag: put.etag, revision: put.revision, remoteItemId: params.itemId })
  }
  for (const each of old) {
    const path = join(each.list, '..', '..', 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(path, 'utf8'))
    for (const entry of entries) {
      // The other spelling was installed, but the old app could not find it under that id.
      const pending = entry.record.deviceId !== (each === a ? 'dev-a' : 'dev-b')
      state.items[`plugins\0${entry.record.itemId}`] = pending
        ? {
            ...entry,
            pendingApply: 'deferred',
            pendingApplyReason: 'not_visible',
            pendingLocalChecksum: null,
          }
        : entry
    }
    state.cursor = gateway.vault('acc').revision
    await writeFile(path, JSON.stringify(state))
    each.sync = each.open()
  }
  const live = () => gateway.live('acc', 'plugins')
  const settle = async (first = a, second = b) => {
    for (const each of [first, second, first, second]) {
      expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
  }
  return { a, b, gateway, live, settle, repos }
}

it.each([
  [FOLDER, FOLDER.replace('/main/', '/beta/')],
  [FOLDER, FOLDER.replace('/main/', '/Main/')],
  [FOLDER, FOLDER.replace('/foo', '/Foo')],
  [REVIEW_KIT, `${REVIEW_KIT}/tree/main`],
])('keeps %s and its data after trying and removing %s offline', async (original, trial) => {
  const { a, b, repos, settle, live } = await legacyPair(original)
  await settle()
  const [first] = await b.host().plugins.list()
  const notes = await keepNotes(b, first!.id)
  if (trial.endsWith('/Foo')) {
    repos.files[KITS] = Object.fromEntries(
      Object.entries(pluginPackage('foo')).map(([name, data]) => [`plugins/Foo/${name}`, data]),
    )
  }
  const { id } = await a.host().install(trial)
  await a.host().plugins.setSetting(id, 'team', 'test')
  await a.host().plugins.uninstall(id)
  await settle()
  expect(b.removed).toEqual([])
  expect(await readFile(notes, 'utf8')).toBe(NOTES)
  expect(live()).toEqual([encodeSyncItemId(`github:${original}`)])
  expect(id).not.toBe(first!.id)
  for (const each of [a, b]) {
    expect(await each.host().plugins.list()).toMatchObject([{ id: first!.id, values: {} }])
  }
})

it('keeps settings separate when both GitHub branches are installed', async () => {
  const { a, b, settle, live } = await legacyPair(FOLDER)
  const [main] = await a.host().plugins.list()
  await a.host().plugins.setSetting(main!.id, 'team', 'red')
  const beta = await a.host().install(FOLDER.replace('/main/', '/beta/'))
  await a.host().plugins.setSetting(beta.id, 'team', 'blue')
  await settle()
  expect(live()).toHaveLength(2)
  const installed = await b.host().plugins.list()
  expect(installed.find(({ id }) => id === main!.id)?.values).toEqual({ team: 'red' })
  expect(installed.find(({ id }) => id === beta.id)?.values).toEqual({ team: 'blue' })
  await b.host().plugins.uninstall(beta.id)
  await settle(b, a)
  expect(await a.host().plugins.list()).toMatchObject([{ id: main!.id, values: { team: 'red' } }])
})

it.each([MIXED, FOLDER])('keeps a remote uninstall under its old id for %s', async (url) => {
  const { a, b, live, settle } = await legacyPair(url)
  expect(await b.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  expect(await b.names()).toEqual(await a.names())
  expect(live()).toEqual([encodeSyncItemId(`github:${url}`)])
  const [plugin] = await a.host().plugins.list()
  await a.host().plugins.uninstall(plugin!.id)
  await settle()
  expect(await b.names()).toEqual([])
  expect(await a.names()).toEqual([])
  expect(live()).toEqual([])
})

it.each([MIXED, FOLDER])(
  'joins with %s already installed without writing a second id',
  async (url) => {
    const { a, b, gateway, live, settle } = await legacyPair(url)
    await b.host().install(url)
    const writes = gateway.writes('acc', 'plugins')
    await settle(b, a)
    expect(live()).toEqual([encodeSyncItemId(`github:${url}`)])
    expect(gateway.writes('acc', 'plugins')).toEqual(writes)
  },
)

it('keeps the old id and download URL together after a settings edit', async () => {
  const { a, gateway, live } = await legacyPair(MIXED)
  const [plugin] = await a.host().plugins.list()
  await a.host().plugins.setSetting(plugin!.id, 'team', 'blue')
  expect(await a.sync.sync()).toMatchObject({ status: 'ok', pushed: 1, conflicts: [] })
  const itemId = encodeSyncItemId(`github:${MIXED}`)
  expect(live()).toEqual([itemId])
  const { masterKey } = (await a.keys.loadKey('acc'))!
  const { schemaVersion, blob } = gateway.item('acc', itemId)
  const sent = decryptSyncJson({
    masterKey,
    accountId: 'acc',
    domain: 'plugins',
    itemId,
    schemaVersion,
    ciphertext: blob,
  })
  expect(sent).toMatchObject({
    value: { id: `github:${MIXED}`, source: { url: MIXED }, values: { team: 'blue' } },
  })
})

// Run against the released sync engine with "node tools/testing/plugin-peer.mjs" before Vitest.
// Shallow checkouts can still exercise the same lifecycle from a saved 0.2.13 item.
const release = join(process.cwd(), 'out/plugin-0.2.13/src/main/sync')
const withRelease = existsSync(join(release, 'test-plugins.ts'))

it(`settles three computers with a 0.2.13 ${withRelease ? 'peer' : 'snapshot'}`, async () => {
  const { a, b, gateway, repos, live } = await legacyPair(MIXED)
  const peer: typeof import('./test-plugins') = withRelease
    ? await import(/* @vite-ignore */ join(release, 'test-plugins.ts'))
    : { pluginComputer }
  if (withRelease) {
    const devices: typeof import('./test-devices') = await import(
      /* @vite-ignore */ join(release, 'test-devices.ts')
    )
    onTestFinished(devices.removeDevices)
  }
  const c = await peer.pluginComputer(gateway, repos, 'dev-c', a)
  const computers = [a, b, c]
  const round = async (first: Computer) => {
    for (const each of [first, ...computers.filter((item) => item !== first)]) {
      expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
  }
  const settled = async (first: Computer, expected: { team: string; enabled: boolean } | null) => {
    await round(first)
    const writes = gateway.writes('acc', 'plugins')
    const downloads = repos.downloads
    for (let i = 0; i < 3; i++) {
      await round(first)
      expect(gateway.writes('acc', 'plugins')).toEqual(writes)
      expect(repos.downloads).toBe(downloads)
      expect(live()).toHaveLength(expected ? 1 : 0)
      for (const each of computers) {
        const plugins = await each.host().plugins.list()
        expect(plugins).toHaveLength(expected ? 1 : 0)
        if (expected) {
          expect(plugins[0]!.contents.name).toBe('review-kit')
          expect(plugins[0]!.enabled).toBe(expected.enabled)
          expect(plugins[0]!.values).toEqual({ team: expected.team })
        }
      }
    }
  }
  await round(a)
  const id = async (each: Computer) => (await each.host().plugins.list())[0]!.id
  const notes = await keepNotes(c, await id(c))
  await b.host().plugins.setSetting(await id(b), 'team', 'blue')
  await settled(b, { team: 'blue', enabled: true })
  await c.host().plugins.setEnabled(await id(c), false)
  await settled(c, { team: 'blue', enabled: false })
  expect(await readFile(notes, 'utf8')).toBe(NOTES)
  expect(live()).toEqual([encodeSyncItemId(`github:${MIXED}`)])
  await a.host().plugins.uninstall(await id(a))
  await settled(a, null)
  await c.host().install(MIXED)
  await settled(c, { team: '', enabled: true })
  await c.host().plugins.uninstall(await id(c))
  await settled(c, null)
})

it('keeps both old ids for a third computer that removes plugins by their exact id', async () => {
  const { a, b, gateway, live, repos, settle } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const c = await pluginComputer(gateway, repos, 'dev-c', a)
  const { id } = await c.host().install(MIXED)
  const notes = await keepNotes(c, id)
  const writes = gateway.writes('acc', 'plugins')
  const downloads = repos.downloads
  await settle()
  // An older computer treats the loss of its exact key as an uninstall.
  if (!live().includes(encodeSyncItemId(`github:${MIXED}`))) await c.host().plugins.uninstall(id)
  expect(await readFile(notes, 'utf8')).toBe(NOTES)
  expect(live()).toHaveLength(2)
  expect(gateway.writes('acc', 'plugins')).toEqual(writes)
  expect(repos.downloads).toBe(downloads)
  for (const each of [a, b]) {
    const path = join(each.list, '..', '..', 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(path, 'utf8'))
    for (const url of [MIXED, `${REVIEW_KIT}.git`]) {
      expect(state.items[`plugins\0github:${url}`].pendingApply).toBeUndefined()
    }
  }
  for (const each of [a, b, c]) {
    expect(each.removed).toEqual([])
    expect(await each.names()).toEqual(['review-kit'])
  }
})

it('downloads a plugin behind two old ids once per attempt and shows one issue', async () => {
  const { a, gateway, repos, live } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const c = await pluginComputer(gateway, repos, 'dev-c', a)
  // Earlier hosts omitted the uninstall list. Both keys still refer to the visible plugin.
  c.reads.as = (snapshot) => {
    delete snapshot.uninstalledPlugins
    return snapshot
  }
  const { downloads } = repos
  delete repos.files[REVIEW_KIT]
  await c.sync.sync()
  expect(repos.downloads).toBe(downloads + 1)
  expect((await c.sync.getStatus()).issues).toMatchObject([{ reason: 'plugin_download_failed' }])
  await c.sync.sync({ automatic: true })
  expect(repos.downloads).toBe(downloads + 1)
  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  await c.sync.sync()
  expect(repos.downloads).toBe(downloads + 2)
  expect(await c.names()).toEqual(['review-kit'])
  expect((await c.sync.getStatus()).issues).toEqual([])
  expect(live()).toHaveLength(2)
})

it('settles edits to two old ids and deletes both only on uninstall', async () => {
  const { a, b, gateway, live, repos, settle } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const [plugin] = await a.host().plugins.list()
  const id = plugin!.id
  const downloads = repos.downloads
  for (const [writer, reader, team] of [
    [a, b, 'blue'],
    [b, a, 'red'],
  ] as const) {
    await writer.host().plugins.setSetting(id, 'team', team)
    await settle(writer, reader)
    expect(await reader.host().plugins.list()).toMatchObject([{ values: { team } }])
    expect(live()).toHaveLength(2)
    const writes = gateway.writes('acc', 'plugins')
    for (let round = 0; round < 3; round++) await settle()
    expect(gateway.writes('acc', 'plugins')).toEqual(writes)
    for (const each of [a, b]) {
      expect(await each.sync.getStatus()).toMatchObject({ issues: [], unresolvedConflicts: 0 })
    }
  }
  expect(repos.downloads).toBe(downloads)
  const c = await pluginComputer(gateway, repos, 'dev-c', a)
  await settle(c, a)
  expect(await c.host().plugins.list()).toMatchObject([{ values: { team: 'red' } }])
  expect(repos.downloads).toBe(downloads + 1)
  await a.host().plugins.uninstall(id)
  await settle()
  await settle(c, a)
  for (const each of [a, b, c]) expect(await each.names()).toEqual([])
  expect(live()).toEqual([])
})

it('removes both old ids when uninstalled before the first sync after upgrade', async () => {
  const { a, b, live, settle } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const [plugin] = await b.host().plugins.list()
  await b.host().plugins.uninstall(plugin!.id)
  await settle(b, a)
  expect(live()).toEqual([])
  expect(await a.names()).toEqual([])
  expect(await b.names()).toEqual([])
})

it('keeps an offline edit and data when both old keys are deleted', async () => {
  const { a, b, live, settle } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const [plugin] = await a.host().plugins.list()
  const id = plugin!.id
  // Make the first key the latest, so it holds the edit and its deletion arrives first.
  await a.host().plugins.setSetting(id, 'team', 'blue')
  await settle()
  const notes = await keepNotes(b, id)
  await b.host().plugins.setSetting(id, 'team', 'red')
  await a.host().plugins.uninstall(id)
  await a.sync.sync()
  expect(live()).toEqual([])
  const result = await b.sync.sync()
  expect(result.conflicts).toMatchObject([
    { domain: 'plugins', localValue: { values: { team: 'red' } }, remoteValue: null },
  ])
  await b.sync.sync()
  expect((await b.sync.getStatus()).unresolvedConflicts).toBe(1)
  expect(b.removed).toEqual([])
  expect(await b.host().plugins.list()).toMatchObject([{ id, values: { team: 'red' } }])
  expect(await readFile(notes, 'utf8')).toBe(NOTES)
  expect(live()).toEqual([])
})

it('keeps the plugin when only one of two old ids disappears', async () => {
  const { a, gateway, live } = await legacyPair(MIXED, `${REVIEW_KIT}.git`)
  const backend = gatewayBackend(gateway, 'acc', 'dev-b')
  const itemId = encodeSyncItemId(`github:${MIXED}`)
  const { generation, keyId } = gateway.vault('acc')
  const removed = await backend.delete({
    domain: 'plugins',
    itemId,
    vaultGeneration: generation,
    keyId: keyId!,
    ifMatch: gateway.item('acc', itemId).etag,
  })
  expect(removed.ok).toBe(true)
  expect(await a.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  expect(await a.names()).toEqual(['review-kit'])
  expect(a.removed).toEqual([])
  expect(live()).toHaveLength(1)
})

it('remembers an unsynced uninstall when the rest of the list is lost', async () => {
  const { a, b, id, settle } = await pair()
  await a.host().install(SHIP_KIT)
  await settle()
  await a.host().plugins.uninstall(id)
  await a.restart()
  await writeFile(a.list, '{"version":1,"plugins":{')
  await settle()
  for (const each of [a, b]) expect(await each.names()).toEqual(['ship-kit'])
  expect(b.removed).toEqual([id])
})
