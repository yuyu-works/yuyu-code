import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { profileTargets, type ProfilePrompt, type ProfileOwner } from '@shared/plugin-profiles'
import type { PlatformProfile, PlatformSecret } from '@shared/plugin-platform'
import { profileBindings } from '../agent-host/plugins/profile-policy'
import { MarketKeys, marketKeysFile } from './market-keys'
import { FakeSyncGateway } from './sync/fake-gateway'
import { DesktopLocalSyncAdapter } from './sync/local-adapter'
import { manager, pair, removeDevices, type TestDevice } from './sync/test-devices'
import { PluginProfiles } from './plugin-profiles'
import type { IdentityCipher } from './remote-identity'

const pluginId = 'paaaaaaaaaaaa'
const secret: PlatformSecret = {
  type: 'secret',
  key: 'token',
  title: { en: 'Key' },
  access: 'inject',
  sync: false,
  required: true,
}
const template: PlatformProfile = {
  id: 'images',
  kind: 'endpoint',
  auth: 'bearer',
  secret,
  downloadDomains: [],
  operations: [
    {
      id: 'draw',
      method: 'POST',
      path: 'v1/{model}:draw',
      body: 'json',
      parameters: {},
      result: { kind: 'binary' },
    },
  ],
}
const owner: ProfileOwner = {
  pluginId,
  source: { kind: 'kettu', id: 'sample' },
  epoch: 'first',
  bindings: { templates: { images: 'images-1' }, settings: { token: 'token-1', local: 'local-1' } },
  revision: 'a',
  title: 'Sample',
  templates: [template],
  settings: [secret, { ...secret, key: 'local', access: 'read' }],
}
function updatePolicy(current: ProfileOwner, change: Partial<ProfileOwner>) {
  const next = { ...current, ...change }
  const policy = (o: ProfileOwner) => ({ profiles: o.templates, settings: o.settings })
  next.bindings = profileBindings(policy(next), current.bindings, policy(current))
  return next
}
const value = 'fixture-private-marker'
const add = {
  action: 'add',
  template: 'images',
  address: 'https://images.example.com/root/',
  label: 'Studio',
  model: 'm1',
  enabled: true,
  value,
} as const
const destination = 'https://images.example.com/root/v1/m1:draw'
const roots: string[] = []
afterEach(removeDevices)
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'profiles-'))
  roots.push(dir)
  const fake = new Map<string, string>()
  const opened: string[] = []
  const cipher: IdentityCipher = {
    available: async () => true,
    plainText: () => false,
    async encrypt(text) {
      const handle = String(fake.size + 1)
      fake.set(handle, text)
      return Buffer.from(handle)
    },
    async decrypt(bytes) {
      const result = fake.get(bytes.toString())
      if (!result) throw new Error(value)
      opened.push(result)
      return { result, shouldReEncrypt: false }
    },
  }
  const synced: Record<string, string> = {}
  const sync = {
    values: () => synced,
    write: vi.fn(async (_id: string, key: string, text: string) => {
      synced[key] = text
    }),
  }
  const prompt = vi.fn<(event: ProfilePrompt) => boolean>(() => true)
  const create = (host = 'host') =>
    new PluginProfiles({ dir, host: async () => host, cipher, sync, prompt })
  const store = create()
  store.activate([owner])
  const read = () => store.read(pluginId)
  const save = async (change: unknown = add) => store.save(pluginId, (await read()).version, change)
  const use = (key: string) => store.request(pluginId, { type: 'secret', key })
  const file = async () => join(dir, (await readdir(dir))[0]!)
  return { dir, file, create, read, save, use, store, opened, secret, sync, synced, cipher, prompt }
}

const readableOwner: ProfileOwner = {
  ...owner,
  templates: [],
  settings: [{ ...secret, key: 'local', access: 'read', sync: true }],
}
const change = (value: string) => ({ action: 'secret', key: 'local', consent: true, value })

async function syncedStore(dir: string, cipher: IdentityCipher) {
  const keys = await MarketKeys.load({
    file: marketKeysFile(dir),
    cipher,
    plainTextAllowed: false,
    servers: () => [],
    changed: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  })
  const store = new PluginProfiles({
    dir: join(dir, 'profiles'),
    cipher,
    host: async () => dir,
    prompt: () => false,
    sync: {
      values: (id) => keys.pluginSecretsForSync()[id] ?? {},
      write: (...args) => keys.setPluginSecret(...args),
    },
  })
  store.activate([readableOwner])
  const read = () => store.read(pluginId)
  const save = async (text: string) => store.save(pluginId, (await read()).version, change(text))
  const use = () => store.request(pluginId, { type: 'secret', key: 'local' })
  const snapshot = () => keys.pluginSecretsForSync()
  const apply = (pluginSecrets: ReturnType<typeof snapshot>) =>
    keys.applySyncSecrets({ pluginSecrets })
  return { keys, store, read, save, use, snapshot, apply, restart: () => syncedStore(dir, cipher) }
}

describe('synced profile fields', () => {
  it.each(['open', 'publishing'] as const)(
    'rejects a stale form when another device updates while %s',
    async (phase) => {
      const { dir, cipher } = await setup()
      const local = await syncedStore(dir, cipher)
      await local.save('first')
      const remote = await syncedStore(join(dir, 'peer'), cipher)
      await remote.apply(local.snapshot())
      await remote.save('peer')
      const form = await local.read()
      const incoming = () => local.apply(remote.snapshot())
      if (phase === 'open') await incoming()
      else {
        const encrypt = cipher.encrypt
        cipher.encrypt = async (text) => {
          cipher.encrypt = encrypt
          await incoming()
          return encrypt(text)
        }
      }
      await expect(local.store.save(pluginId, form.version, change('stale'))).rejects.toThrow(
        'Profiles unavailable',
      )
      expect(await (await local.restart()).use()).toBe('peer')
    },
  )

  it('keeps the newest unread field through an older snapshot and restart', async () => {
    const { dir, cipher } = await setup()
    const local = await syncedStore(dir, cipher)
    await local.save('first')
    const peer = await syncedStore(join(dir, 'peer'), cipher)
    await peer.apply(local.snapshot())
    await peer.save('older')
    const older = peer.snapshot()
    await peer.save('newer')
    await local.apply(peer.snapshot())
    const reopened = await local.restart()
    await reopened.apply(older)
    expect(await (await reopened.restart()).use()).toBe('newer')
  })

  it.each(['older', 'newer'])(
    'only resolves a remote profile conflict with a newer value, remote is %s',
    async (age) => {
      const gateway = new FakeSyncGateway()
      const { a, b } = await pair(gateway)
      const open = async (device: TestDevice, id: string) => {
        const { cipher } = await setup()
        const local = await syncedStore(device.dir, cipher)
        const adapter = new DesktopLocalSyncAdapter({
          userDataPath: device.dir,
          settings: device.settings,
          marketKeys: local.keys,
        })
        const sync = manager(device, gateway, id, { adapter, enabledDomains: ['secrets'] })
        return { ...local, sync }
      }
      const left = await open(a, 'dev-a')
      const right = await open(b, 'dev-b')
      await left.save('initial')
      await left.sync.sync()
      await right.sync.sync()
      expect(await right.use()).toBeNull()
      // Advance the winning device twice, even when both writes share a clock tick.
      const [first, last] = age === 'newer' ? ([right, left] as const) : ([left, right] as const)
      await first.save('previous')
      await last.save('replacement')
      await last.save('latest')
      await left.sync.sync()
      const { conflicts } = await right.sync.sync()
      expect(conflicts).toHaveLength(1)
      if (age === 'newer') {
        await right.sync.resolveConflict(conflicts[0]!.id, 'remote')
        expect(await (await right.restart()).use()).toBe('latest')
        expect(await right.sync.listConflicts()).toHaveLength(0)
        return
      }
      await expect(right.sync.resolveConflict(conflicts[0]!.id, 'remote')).rejects.toThrow(
        /plugin/i,
      )
      expect(await right.sync.listConflicts()).toHaveLength(1)
      expect(await (await right.restart()).use()).toBe('latest')
      await right.sync.resolveConflict(conflicts[0]!.id, 'local')
      expect(await right.sync.listConflicts()).toHaveLength(0)
    },
  )
})

describe('profile boundaries', () => {
  it('retains unrelated bindings across translation edits, policy changes and rollback', async () => {
    const { save, store, read, use } = await setup()
    const row = (await save()).rows[0]!
    await save({ action: 'secret', key: 'local', value: 'private' })
    const translated = updatePolicy(owner, {
      source: { id: 'sample', kind: 'kettu' },
      settings: owner.settings.map((s) => ({ ...s, title: { 'zh-CN': 'Key', en: 'Label' } })),
    })
    store.activate([translated])
    expect((await read()).rows).toEqual([row])
    expect(await use('local')).toBe('private')
    const send = vi.fn()
    const dispatch = await store.approve(pluginId, row.id, 1, 'draw', destination)
    await dispatch(send)
    expect(send).toHaveBeenCalledWith(destination, 'bearer', value)
    const changed = updatePolicy(translated, { settings: [secret, ...readableOwner.settings] })
    store.activate([changed])
    expect(await use('local')).toBeNull()
    expect((await read()).rows).toEqual([row])
    const rollback = updatePolicy(changed, owner)
    store.activate([rollback])
    expect(await use('local')).toBeNull()
    await save({ action: 'secret', key: 'local', value: 'second' })
    store.activate([
      updatePolicy(rollback, { templates: [{ ...template, auth: 'x-goog-api-key' }] }),
    ])
    expect((await read()).rows).toEqual([])
    expect(await use('local')).toBe('second')
  })

  it('does not accept a form opened before reactivation, including the first save', async () => {
    const { store, read } = await setup()
    const stale = await read()
    store.activate([])
    store.activate([owner])
    await expect(store.save(pluginId, stale.version, add)).rejects.toThrow()
  })

  it('preserves the last accepted value if the credential store refuses a replacement', async () => {
    const { store, save, use, sync } = await setup()
    store.activate([
      { ...owner, templates: [], settings: [{ ...secret, access: 'read', sync: true }] },
    ])
    const change = { action: 'secret', key: 'token', value: 'first', consent: true }
    await save(change)
    sync.write.mockRejectedValueOnce(new Error(value))
    await expect(save({ ...change, value: 'second' })).rejects.toThrow(/^Profiles unavailable$/)
    expect(await use('token')).toBe('first')
  })

  it('requires an actual increase of the accepted sync version and pins its value', async () => {
    const { store, save, use, synced, read } = await setup()
    store.activate([
      { ...owner, templates: [], settings: [{ ...secret, access: 'read', sync: true }] },
    ])
    await save({ action: 'secret', key: 'token', value: 'opt-in', consent: true })
    const [name] = Object.keys(synced)
    expect(await use('token')).toBe('opt-in')
    synced[name!] = 'replaced'
    expect(await use('token')).toBeNull()
    delete synced[name!]
    synced[name!.slice(0, -36) + 'f'.repeat(36)] = 'same-version'
    expect(await use('token')).toBeNull()
    expect((await read()).settings[0]?.secretState).toBe('missing')
  })

  it('never publishes a fresh syncable value if preparing the local index fails', async () => {
    const { store, save, cipher, sync } = await setup()
    store.activate([
      { ...owner, templates: [], settings: [{ ...secret, access: 'read', sync: true }] },
    ])
    const encrypt = cipher.encrypt
    cipher.encrypt = async (text) => {
      if (text.startsWith('{')) throw new Error(value)
      return encrypt(text)
    }
    await expect(save({ action: 'secret', key: 'token', value, consent: true })).rejects.toThrow(
      /^Profiles unavailable$/,
    )
    expect(sync.write).not.toHaveBeenCalled()
  })

  it('stops a previously approved dispatch after the secret is replaced on the same endpoint', async () => {
    const { store, save } = await setup()
    const { id } = (await save()).rows[0]!
    const job = await store.approve(pluginId, id, 1, 'draw', destination)
    await save({ ...add, action: 'edit', id, value: 'fresh' })
    const send = vi.fn()
    await expect(job(send)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps inject values sealed outside the script, manager and sync payloads until one approved dispatch', async () => {
    const { save, read, opened, store, sync, file, use } = await setup()
    const view = await save()
    const row = view.rows[0]!
    const list = await store.request(pluginId, { type: 'list' })
    expect(list).toEqual([
      {
        id: row.id,
        kind: 'endpoint',
        enabled: true,
        isDefault: false,
        label: 'Studio',
        model: 'm1',
        secretState: 'set',
        revision: 1,
      },
    ])
    expect(
      JSON.stringify([list, view, await read(), await readFile(await file(), 'utf8')]),
    ).not.toContain(value)
    expect(await readFile(await file(), 'utf8')).not.toMatch(/Studio|example\.com/)
    await expect(use('token')).rejects.toThrow()
    expect(sync.write).not.toHaveBeenCalled()
    const send = vi.fn()
    const job = await store.approve(pluginId, row.id, 1, 'draw', destination)
    expect(opened.join('')).not.toContain(value)
    await Promise.allSettled([job(send), job(send)])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(destination, 'bearer', value)
    expect(opened.filter((text) => text.includes(value))).toHaveLength(1)
  })

  it('rejects cross-owner records, including a copied envelope and a reused plugin id', async () => {
    const { store, create, save, read, dir, file } = await setup()
    await save()
    const bytes = await readFile(await file())
    for (const change of [
      { epoch: 'second' },
      { source: { kind: 'kettu' as const, id: 'other' } },
      { templates: [{ ...template, auth: 'x-goog-api-key' as const }] },
      { templates: [{ ...template, secret: { ...secret, key: 'changed' } }] },
    ]) {
      store.activate([updatePolicy(owner, change)])
      expect((await read()).rows).toEqual([])
    }
    const other = create('other')
    other.activate([owner])
    const empty = await other.read(pluginId)
    expect(empty.rows).toEqual([])
    const first = await file()
    await other.save(pluginId, empty.version, add)
    const next = (await readdir(dir)).map((name) => join(dir, name)).find((path) => path !== first)!
    await writeFile(next, bytes)
    expect((await other.read(pluginId)).locked).toBe(true)
  })

  it.each(['locked', 'plaintext', 'invalid', 'failed'] as const)(
    'stops reads and writes when storage is %s',
    async (mode) => {
      const { store, cipher, save, read, file, use } = await setup()
      const row = (await save()).rows[0]!
      const current = await save({ action: 'secret', key: 'local', value })
      const job = await store.approve(pluginId, row.id, 1, 'draw', destination)
      if (mode === 'locked') cipher.available = async () => false
      if (mode === 'plaintext') cipher.plainText = () => true
      if (mode === 'invalid') await writeFile(await file(), '{}')
      if (mode === 'failed')
        cipher.decrypt = async () => {
          throw new Error(value)
        }
      const before = await readFile(await file())
      expect(await read()).toMatchObject({ locked: true, settings: [{ secretState: 'locked' }] })
      const send = vi.fn()
      await expect(job(send)).rejects.toThrow(/^Profiles unavailable$/)
      await expect(use('local')).rejects.toThrow(/^Profiles unavailable$/)
      await expect(store.save(pluginId, current.version, add)).rejects.toThrow(
        /^Profiles unavailable$/,
      )
      expect(send).not.toHaveBeenCalled()
      expect(await readFile(await file())).toEqual(before)
    },
  )

  it('rejects another target, stale forms and queued work after revocation or an edit', async () => {
    const { store, save, read } = await setup()
    const { rows, version } = await save()
    const { id } = rows[0]!
    for (const target of [
      destination + '?x',
      destination + '/other',
      'https://other.example.com/',
    ]) {
      await expect(store.approve(pluginId, id, 1, 'draw', target)).rejects.toThrow()
    }
    const job = await store.approve(pluginId, id, 1, 'draw', destination)
    const edit = { ...add, id, action: 'edit', address: 'https://other.example.com' }
    await expect(save({ ...edit, value: undefined })).rejects.toThrow()
    await save({ ...edit, value: 'replacement' })
    await expect(store.save(pluginId, version, add)).rejects.toThrow()
    const send = vi.fn()
    await expect(job(send)).rejects.toThrow()
    const updated = (await read()).rows[0]!
    const second = await store.approve(
      pluginId,
      id,
      updated.revision,
      'draw',
      'https://other.example.com/v1/m1:draw',
    )
    store.activate([])
    store.activate([owner])
    await expect(second(send)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })

  it('rechecks authority after decrypt and never propagates a send error', async () => {
    const { store, save, cipher } = await setup()
    const row = (await save()).rows[0]!
    const job = () => store.approve(pluginId, row.id, 1, 'draw', destination)
    await expect(
      (await job())(() => {
        throw new Error(value)
      }),
    ).rejects.toThrow(/^Profiles unavailable$/)
    const decrypt = cipher.decrypt
    cipher.decrypt = async (bytes) => {
      const opened = await decrypt(bytes)
      if (opened.result.includes(value)) store.activate([])
      return opened
    }
    const send = vi.fn()
    await expect((await job())(send)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })

  it('never copies a binding, shares a referenced field or selects a fallback', async () => {
    const { save, store } = await setup()
    const first = (await save()).rows[0]!
    const copy = { ...add, action: 'copy', id: first.id }
    await expect(save({ ...copy, value: undefined })).rejects.toThrow()
    await save({ ...copy, value: 'other' })
    await save({ action: 'setDefault', id: first.id })
    const view = await save({ action: 'disable', id: first.id })
    expect(view.rows.some((row) => row.isDefault)).toBe(false)
    await expect(
      store.approve(pluginId, first.id, view.rows[0]!.revision, 'draw', destination),
    ).rejects.toThrow()
    store.activate([
      updatePolicy(owner, { templates: [{ ...template, secret: undefined, secretKey: 'token' }] }),
    ])
    await save()
    await expect(save()).rejects.toThrow()
  })

  it('requires consent and fresh input before resuming sync', async () => {
    const { save, read, use, sync, store } = await setup()
    const change = { action: 'secret', key: 'local', value }
    await save(change)
    expect(await use('local')).toBe(value)
    expect(sync.write).not.toHaveBeenCalled()
    const readable = { ...secret, key: 'local', access: 'read' as const, sync: true }
    const update = { ...owner, epoch: 'next', settings: [readable], templates: [] }
    store.activate([update])
    expect(await use('local')).toBeNull()
    await expect(save(change)).rejects.toThrow()
    await expect(save({ ...change, value: '', consent: true })).rejects.toThrow()
    expect(sync.write).not.toHaveBeenCalled()
    await save({ ...change, value: 'fresh', consent: true })
    expect(JSON.stringify(sync.values())).not.toContain(value)
    expect(await use('local')).toBe('fresh')

    store.activate([owner])
    store.activate([{ ...update, epoch: 'third' }])
    expect((await read()).settings[0]?.secretState).toBe('missing')
    await save({ ...change, value: 'new', consent: true })
    expect(await use('local')).toBe('new')
  })

  it('keeps a fresh credential usable when an earlier copy arrives after a read', async () => {
    const { dir, cipher } = await setup()
    const local = await syncedStore(dir, cipher)
    await local.save('earlier')
    const earlier = local.snapshot()
    await local.save('new')
    expect(await local.use()).toBe('new')
    await local.apply(earlier)
    expect(await local.use()).toBe('new')
  })

  it('keeps a formerly referenced field missing after a readable redeclaration', async () => {
    const { store, save, use, read } = await setup()
    store.activate([
      updatePolicy(owner, { templates: [{ ...template, secret: undefined, secretKey: 'token' }] }),
    ])
    await save()
    store.activate([{ ...owner, templates: [], settings: [{ ...secret, access: 'read' }] }])
    expect(await use('token')).toBeNull()
    expect((await read()).settings[0]?.secretState).toBe('missing')
    await expect(
      save({ action: 'secret', key: 'token', value: 'é'.repeat(4097) }),
    ).rejects.toThrow()
  })

  it('returns busy unless the renderer accepts the management prompt', async () => {
    const { store, prompt } = await setup()
    const manage = () =>
      store.request(pluginId, { type: 'manage', action: 'add', template: 'images' })
    let editing = false
    prompt.mockImplementation(({ requestId }) => {
      store.acknowledge(requestId, !editing)
      editing = true
      return true
    })
    await expect(manage()).resolves.toMatchObject({ pending: expect.any(String) })
    await expect(manage()).resolves.toEqual({ busy: true })
  })

  it('rejects untrusted or stale management actions without invoking a prompt or writing', async () => {
    const { store, save, read, prompt } = await setup()
    const { version } = await save()
    await expect(store.save(pluginId, version, add, () => false)).rejects.toThrow()
    await expect(
      store.request(pluginId, {
        type: 'manage',
        template: 'images',
        action: 'edit',
        id: 'foreign',
      }),
    ).rejects.toThrow()
    expect(prompt).not.toHaveBeenCalled()
    expect((await read()).rows).toHaveLength(1)
  })
})

it.each([
  'http://images.example.com',
  'https://user@images.example.com',
  'https://127.1',
  'https://[::1]',
  'https://foo.lan',
  'https://10.2.1.1',
  'https://images.example.com/?',
  'https://images.example.com/#x',
  'https://images.example.com/%2e%2e/x',
  'https://images.example.com/root/../x',
  'https://images.example.com/root\\x',
])('rejects a restricted root %s', (address) => {
  expect(profileTargets(template, address, 'm1')).toBeNull()
})
it('only substitutes a single model segment and preserves the root', () => {
  expect(profileTargets(template, add.address, 'm1')).toEqual([destination])
  expect(profileTargets(template, add.address, '../other')).toBeNull()
  expect(
    profileTargets(
      {
        ...template,
        operations: [{ ...template.operations[0]!, path: 'https://bad.example.com/' }],
      },
      add.address,
      'm1',
    ),
  ).toBeNull()
})
