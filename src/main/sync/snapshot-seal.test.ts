import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SYNC_OPTIONAL_DOMAINS, type ConfigSyncDomain } from '@shared/config-sync'
import type { MarketServer, McpSpec } from '@shared/marketplace'
import type { IdentityCipher } from '../remote-identity'
import { InMemorySyncKeyStore, SafeStorageSyncKeyStore } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { SyncRollbackError, type SyncRollbackItemRef } from './manager'
import { SyncBackupStore, type StoredBackupPayload } from './merge'
import { exportPortableWorkspace, localOriginals, type ExportedSyncItems } from './provider'
import { backupStateOf } from './rollback-backup'
import { device, manager, removeDevices, sealWith, service, type TestDevice } from './test-devices'
import { host, type TestHost } from './test-hosts'

afterEach(removeDevices)

const DOMAINS: ConfigSyncDomain[] = ['mcp', 'optional']
const optionalDomains = { ...DEFAULT_SYNC_OPTIONAL_DOMAINS, modelProviders: true }

/** The text of every file under this folder. */
async function textIn(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  const files = entries.filter((entry) => entry.isFile())
  const texts = files.map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8'))
  return (await Promise.all(texts)).join('\n')
}

/** A system keychain that can be locked, missing, or another one than before. */
function keychain() {
  const state = { locked: false, missing: false, name: 'A' }
  const turned = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  const cipher: IdentityCipher = {
    available: async () => !state.missing,
    plainText: () => false,
    encrypt: async (text) => {
      if (state.locked || state.missing) throw new Error('The keychain is locked')
      return turned(Buffer.from(state.name + text))
    },
    decrypt: async (bytes) => {
      const text = turned(bytes).toString()
      if (state.locked || state.missing || text[0] !== state.name) throw new Error('Refused')
      return { result: text.slice(1), shouldReEncrypt: false }
    },
  }
  return { state, cipher }
}

describe('the snapshots of a computer whose tools hold values of their own', () => {
  const ARGS = 'manual:00000000-0000-4000-8000-000000000001'
  const HEADERS = 'manual:00000000-0000-4000-8000-000000000002'
  const valuesOf = (from: string) => ({
    address: `${from}-in-the-address`,
    argument: `${from}-in-an-argument`,
    header: `${from}-in-a-header`,
    other: `${from}-in-another-header`,
    provider: `${from}-of-the-provider`,
  })
  type Values = ReturnType<typeof valuesOf>
  const server = (id: string, name: string, spec: McpSpec): MarketServer => ({
    id,
    name,
    title: name,
    source: 'manual',
    version: null,
    agents: 'all',
    on: true,
    spec,
  })
  const servers = (values: Values): MarketServer[] => [
    server(ARGS, 'bridge', {
      type: 'stdio',
      command: 'npx',
      args: [
        'mcp-remote',
        `https://bridge.example/sse?token=${values.address}`,
        '--header',
        `Authorization: Bearer ${values.argument}`,
      ],
      env: [],
    }),
    server(HEADERS, 'notes', {
      type: 'http',
      transport: 'streamable-http',
      url: 'https://notes.example/mcp',
      headers: [
        { name: 'Ocp-Apim-Subscription-Key', value: values.header },
        { name: 'X-Notes-Key', value: values.other },
      ],
    }),
  ]
  const MORE: McpSpec = { type: 'stdio', command: 'more', args: [], env: [] }
  const PROVIDER = 'own-models'
  const addProvider = (on: TestHost, values: Values) =>
    on.providers().create({
      id: PROVIDER,
      name: 'Own models',
      endpoints: { chat: 'https://models.example/v1' },
      headers: { 'X-Team-Route': values.provider },
      models: [],
    })
  const put = (on: TestHost, mcp: MarketServer[]) =>
    on.device.settings.update({ marketplace: { mcp } })
  /** What is really kept: the library itself shows no header's value. */
  const contents = async (on: TestHost) => {
    const { mcp, optional } = await on.adapter.readLocalInput()
    const provider = optional?.modelProviders?.find(({ id }) => id === PROVIDER)
    return {
      servers: (mcp?.servers ?? [])
        .filter(({ id }) => id === ARGS || id === HEADERS)
        .map(({ id, name, spec }) => ({ id, name, spec }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      provider: provider && {
        name: provider.name,
        endpoints: provider.endpoints,
        headers: provider.headers,
      },
    }
  }
  /** What a restore could not finish is told apart from one that stopped. */
  const restore = async (on: TestHost, id: string, retryItems?: SyncRollbackItemRef[]) => {
    await on.sync.rollback(id, retryItems && { retryItems }).catch((error: unknown) => {
      if (!(error instanceof SyncRollbackError)) throw error
    })
  }

  it.each(['a sync', 'a restore', 'a retry'])('are encrypted before %s', async (moment) => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, DOMAINS)
    const dir = join(a.device.dir, 'sync/acc/backups')
    const backups = new SyncBackupStore<ExportedSyncItems>(dir, sealWith(a.device.keys))
    const take = async () => {
      const input = await a.adapter.readLocalInput()
      const state = exportPortableWorkspace(input, { optionalDomains })
      return backups.createBackup({
        reason: 'pre-approval-apply',
        domains: DOMAINS,
        optionalDomains,
        itemCount: 0,
        state: backupStateOf(state, localOriginals(input)),
      })
    }
    const values = valuesOf('fixture-now')
    const earlier = valuesOf('fixture-earlier')
    const fill = async (with_: Values) => {
      put(a, servers(with_))
      await addProvider(a, with_)
    }
    if (moment === 'a sync') {
      await fill(values)
      const b = await host(gateway, 'dev-b', a, DOMAINS)
      put(b, [server('manual:00000000-0000-4000-8000-000000000003', 'more', MORE)])
      await b.providers().create({
        name: 'More models',
        endpoints: { chat: 'https://more.example/v1' },
        models: [],
      })
      expect((await b.sync.sync()).status).toBe('ok')
      expect((await a.sync.sync()).backupCreated).not.toBeNull()
    } else if (moment === 'a restore') {
      const target = await take()
      await fill(values)
      await restore(a, target.id)
    } else {
      await fill(earlier)
      const target = await take()
      await a.providers().remove(PROVIDER)
      await fill(values)
      await restore(a, target.id, [
        { operation: 'upsert', domain: 'mcp', itemId: `server:${ARGS}` },
        { operation: 'upsert', domain: 'mcp', itemId: `server:${HEADERS}` },
        { operation: 'upsert', domain: 'optional', itemId: `model-provider:${PROVIDER}` },
      ])
    }
    const [copy] = await backups.listBackups()
    expect(copy!.reason).toBe(moment === 'a sync' ? 'pre-sync-apply' : 'pre-rollback')

    const onDisk = await textIn(dir)
    for (const value of [...Object.values(values), ...Object.values(earlier)]) {
      expect(onDisk).not.toContain(value)
    }
    // They are inside, or the search above would prove nothing.
    const held = JSON.stringify((await backups.readBackup(copy!.id))!.state)
    expect(held).toContain(values.address)
    expect(held).toContain(values.argument)
    if (moment === 'a sync') {
      for (const value of Object.values(values)) expect(held).toContain(value)
      await a.providers().remove(PROVIDER)
      put(a, [])
    }
    const all = {
      servers: servers(values).map(({ id, name, spec }) => ({ id, name, spec })),
      provider: {
        name: 'Own models',
        endpoints: { chat: 'https://models.example/v1' },
        headers: { 'X-Team-Route': values.provider },
      },
    }
    expect(await contents(a)).not.toEqual(all)
    await restore(a, copy!.id)
    expect(await contents(a)).toEqual(all)
  })
})

/** How versions before the encrypted snapshots read one. */
async function readAsBefore(dir: string, id: string): Promise<unknown> {
  const text = await readFile(join(dir, `${id}.json`), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 'null'
      throw error
    },
  )
  const parsed = JSON.parse(text) as StoredBackupPayload | null
  return parsed?.snapshot?.id === id ? parsed : null
}

/** Commands with a snapshot of them, kept as the app does, and an edit since. */
async function edited(keychainOf = keychain()) {
  const local = await device()
  const keyStore = new SafeStorageSyncKeyStore(join(local.dir, 'sync'), keychainOf.cipher)
  const dir = join(local.dir, 'sync/acc/backups')
  const backups = new SyncBackupStore<ExportedSyncItems>(dir, sealWith(keyStore))
  await local.write('ship', 'original')
  const state = exportPortableWorkspace(await local.adapter.readLocalInput())
  const params = {
    reason: 'pre-approval-apply',
    domains: ['commands-roles'] satisfies ConfigSyncDomain[],
    itemCount: 1,
    state,
  }
  const take = (now?: number) => backups.createBackup({ ...params, now })
  /** A snapshot as versions before this one wrote it. */
  const takeAsBefore = async (createdAt: number) => {
    const { reason, domains, itemCount } = params
    const id = `snap_${createdAt}_before00`
    const snapshot = { id, createdAt, reason, domains, itemCount, sizeBytes: 1 }
    const text = `${JSON.stringify({ snapshot, state }, null, 2)}\n`
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${id}.json`), text)
    return { id, text }
  }
  /** The files with a key, the one in use last. */
  const keyFiles = async () => {
    const names = await readdir(join(local.dir, 'sync'))
    return names.filter((name) => name.startsWith('snapshot-key-')).sort()
  }
  const keyFile = async () => join(local.dir, 'sync', (await keyFiles()).at(-1)!)
  await local.write('ship', 'edited')
  const gateway = new FakeSyncGateway()
  return { local, gateway, keyStore, dir, backups, take, takeAsBefore, keyFile, keyFiles }
}

/** Every file of a computer by its path, apart from what starting the service writes. */
async function filesOf({ dir }: TestDevice): Promise<Record<string, string>> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  const files: Record<string, string> = {}
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name)
    if (entry.isFile()) files[path] = await readFile(path, 'base64')
  }
  return files
}

describe('an encrypted snapshot', () => {
  it('is missing, not empty, to versions that only know the earlier files', async () => {
    const { dir, take, takeAsBefore } = await edited()
    const { id } = await take()
    expect(await readdir(dir)).toContain(`${id}.sealed.json`)
    expect(await readAsBefore(dir, id)).toBeNull()
    const before = await takeAsBefore(1000)
    expect(await readAsBefore(dir, before.id)).not.toBeNull()
  })

  it('leaves earlier snapshots as they are, which still restore', async () => {
    const { local, gateway, keyStore, dir, backups, take, takeAsBefore } = await edited()
    const before = await takeAsBefore(1000)
    await take()
    expect((await backups.listBackups()).map(({ id }) => id)).toContain(before.id)
    await manager(local, gateway, 'a', { keyStore }).rollback(before.id)
    expect(await local.read('ship')).toBe('original')
    expect(await readFile(join(dir, `${before.id}.json`), 'utf8')).toBe(before.text)
  })

  it('opens after another recovery code and after signing out and in again', async () => {
    const { local, gateway, keyStore, take, keyFile } = await edited()
    const sync = manager(local, gateway, 'a', { keyStore })
    const first = await sync.initializeNewKey()
    const { id } = await take()
    const key = await readFile(await keyFile())
    const { recoveryCode } = await sync.resetVault({ rotateKey: true })
    expect(recoveryCode).not.toBe(first.recoveryCode)
    await keyStore.deleteKey('acc')
    await sync.dispose()

    const session: { id: string | null } = { id: 'acc' }
    const open = () => service(local, gateway, session, { keyStore })
    let host = open()
    try {
      for (const account of [null, 'other', 'acc']) {
        session.id = account
        await host.getState()
      }
      host.stop()
      host = open()
      await host.restoreSnapshot(id)
      expect(await local.read('ship')).toBe('original')
      expect(await readFile(await keyFile())).toEqual(key)
    } finally {
      host.stop()
    }
  })

  it.each(['missing', 'locked', 'no keychain', 'not readable', 'damaged snapshot'])(
    'changes nothing when it cannot be opened (%s)',
    async (state) => {
      const chain = keychain()
      const { local, gateway, keyStore, dir, backups, take, keyFile, keyFiles } =
        await edited(chain)
      const { id } = await take()
      const key = await keyFile()
      const host = service(local, gateway, { id: 'acc' }, { keyStore })
      try {
        await host.getState()
        if (state === 'missing') await rm(key)
        if (state === 'locked') chain.state.locked = true
        if (state === 'no keychain') chain.state.missing = true
        const isLocked = state === 'locked' || state === 'no keychain'
        if (state === 'not readable') {
          await rm(key)
          await mkdir(key)
        }
        if (state === 'damaged snapshot') {
          const path = join(dir, `${id}.sealed.json`)
          const file = JSON.parse(await readFile(path, 'utf8')) as { sealed: { data: string } }
          const { data } = file.sealed
          file.sealed.data = (data.startsWith('A') ? 'B' : 'A') + data.slice(1)
          await writeFile(path, JSON.stringify(file))
        }
        const before = await filesOf(local)
        await expect(host.restoreSnapshot(id)).rejects.toThrow(
          isLocked ? /\[keyring_unavailable\]$/ : /\[sync_snapshot_unreadable\]$/,
        )
        expect(await filesOf(local)).toEqual(before)
        expect((await backups.listBackups()).map((item) => item.id)).toEqual([id])

        if (isLocked || state === 'not readable') {
          // This says nothing about the key, so it stays and no snapshot can be taken until then.
          const code = isLocked ? 'keyring_unavailable' : 'write_failed'
          await expect(take()).rejects.toMatchObject({ code })
          expect(await filesOf(local)).toEqual(before)
        }
        if (state === 'not readable') expect((await stat(key)).isDirectory()).toBe(true)
        if (isLocked) {
          Object.assign(chain.state, { locked: false, missing: false })
          const before = await readFile(key)
          const next = await take()
          expect((await backups.readBackup(next.id))?.snapshot).toEqual(next)
          expect(await readFile(key)).toEqual(before)
          expect(await keyFiles()).toHaveLength(1)
          await host.restoreSnapshot(id)
          expect(await local.read('ship')).toBe('original')
        }
        if (state === 'missing') {
          const next = await take()
          expect((await backups.listBackups()).map((item) => item.id)).toEqual([next.id, id])
          expect((await backups.readBackup(next.id))?.snapshot).toEqual(next)
          await expect(backups.readBackup(id)).rejects.toThrow(/sync_snapshot_unreadable/)
        }
      } finally {
        host.stop()
      }
    },
  )

  it('goes on with a new key under another keychain, and opens again under its own', async () => {
    const chain = keychain()
    const { local, gateway, keyStore, backups, take, takeAsBefore, keyFiles } = await edited(chain)
    const before = await takeAsBefore(1000)
    const under: { name: string; id: string }[] = []
    const use = async (name: string, now: number) => {
      chain.state.name = name
      under.push({ name, id: (await take(now)).id })
    }
    const sync = manager(local, gateway, 'a', { keyStore })
    /** What opens under each keychain; the rest is refused and changes nothing. */
    const check = async (name: string) => {
      chain.state.name = name
      for (const snapshot of under) {
        await local.write('ship', 'edited')
        const files = await filesOf(local)
        if (snapshot.name === name) {
          expect((await backups.readBackup(snapshot.id))?.snapshot.id).toBe(snapshot.id)
        } else {
          const restore = sync.rollback(snapshot.id)
          await expect(restore).rejects.toThrow(/\[sync_snapshot_unreadable\]$/)
        }
        expect(await filesOf(local)).toEqual(files)
      }
    }
    await use('A', 2000)
    const [first] = await keyFiles()
    const text = await readFile(join(local.dir, 'sync', first!))
    for (const [at, name] of ['B', 'C', 'D'].entries()) {
      await use(name, 3000 + at)
      expect(await keyFiles()).toHaveLength(at + 2)
      await check(name)
    }
    const kept = (await keyFiles()).map((name) => readFile(join(local.dir, 'sync', name)))
    expect(await Promise.all(kept)).toContainEqual(text)
    for (const name of ['A', 'B', 'C', 'D']) await check(name)

    await sync.rollback(before.id)
    expect(await local.read('ship')).toBe('original')
    await use('A', 5000)
    await check('A')
    for (const { id } of under.filter(({ name }) => name === 'A')) {
      await local.write('ship', 'edited')
      await sync.rollback(id)
      expect(await local.read('ship')).toBe('original')
    }
  })

  it('sets a damaged key file aside', async () => {
    const { backups, take, keyFile, keyFiles } = await edited()
    await take()
    await writeFile(await keyFile(), '{')
    const { id } = await take()
    expect(await keyFiles()).toHaveLength(2)
    expect((await backups.readBackup(id))?.snapshot.id).toBe(id)
  })

  it('opens as it was or not at all, whichever byte changes', async () => {
    const dir = (await device()).dir
    const store = new SyncBackupStore<{ text: string }>(dir, sealWith())
    const { id } = await store.createBackup({
      reason: 'pre-sync-apply',
      domains: ['mcp'],
      itemCount: 1,
      state: { text: 'kept' },
      hasReplacements: true,
    })
    const path = join(dir, `${id}.sealed.json`)
    const bytes = await readFile(path)
    const whole = await store.readBackup(id)
    let refused = 0
    for (let at = 0; at < bytes.length; at++) {
      const changed = Buffer.from(bytes)
      changed[at]! ^= 1
      await writeFile(path, changed)
      const read = await store.readBackup(id).catch((error: unknown) => {
        expect(String(error)).toMatch(/\[sync_snapshot_unreadable\]$/)
        refused++
        return whole
      })
      expect(read).toEqual(whole)
    }
    expect(refused).toBeGreaterThan(bytes.length / 2)
  })

  it('is removed when it expires, as the earlier ones are', async () => {
    const { local, dir, take, takeAsBefore } = await edited()
    const before = await takeAsBefore(1000)
    const first = await take(2000)
    expect(await readdir(dir)).toEqual(
      expect.arrayContaining([`${before.id}.json`, `${first.id}.sealed.json`]),
    )
    for (let n = 1; n <= 10; n++) await take(3000 + n)
    const names = await readdir(dir)
    expect(names).not.toContain(`${before.id}.json`)
    expect(names).not.toContain(`${first.id}.sealed.json`)
    expect(names).toHaveLength(11)
    expect(await local.read('ship')).toBe('edited')
  })

  it('is listed again in order with the earlier ones, without a key', async () => {
    const chain = keychain()
    const { dir, backups, take, takeAsBefore } = await edited(chain)
    const ids = [
      (await takeAsBefore(1000)).id,
      (await take(2000)).id,
      (await takeAsBefore(3000)).id,
      (await take(4000)).id,
    ]
    await rm(join(dir, 'index.json'))
    chain.state.locked = true
    expect((await backups.listBackups()).map(({ id }) => id)).toEqual(ids.toReversed())
  })
})

it.each(['locked', 'another keychain'])('syncs as far as the keychain allows (%s)', async (now) => {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const syncA = manager(a, gateway, 'dev-a')
  const { recoveryCode } = await syncA.initializeNewKey()
  await a.write('ship', 'v1')
  await syncA.sync()
  const chain = keychain()
  const { local: b, backups, take, keyFiles } = await edited(chain)
  await b.remove('ship')
  const earlier = await take()
  const keys = new InMemorySyncKeyStore()
  const { snapshotKeys } = new SafeStorageSyncKeyStore(join(b.dir, 'sync'), chain.cipher)
  const keyStore = Object.assign(keys, { snapshotKeys })
  const syncB = manager(b, gateway, 'dev-b', { keyStore })
  await syncB.importRecoveryCode(recoveryCode)
  const before = await keyFiles()
  if (now === 'locked') {
    chain.state.locked = true
    expect(await syncB.sync()).toMatchObject({ status: 'error' })
    expect((await syncB.getStatus()).errorCode).toBe('keyring_unavailable')
    expect(await b.read('ship')).toBeNull()
    expect(await keyFiles()).toEqual(before)
    chain.state.locked = false
  } else {
    chain.state.name = 'B'
  }
  const { status, backupCreated } = await syncB.sync()
  expect([status, await b.read('ship')]).toEqual(['ok', 'v1'])
  expect((await backups.readBackup(backupCreated!.id))?.snapshot).toEqual(backupCreated)
  expect(await keyFiles()).toHaveLength(now === 'locked' ? 1 : 2)
  const old = backups.readBackup(earlier.id)
  if (now === 'locked') expect((await old)?.snapshot).toEqual(earlier)
  else await expect(old).rejects.toThrow(/sync_snapshot_unreadable/)
  await syncB.rollback(backupCreated!.id)
  expect(await b.read('ship')).toBeNull()
})
