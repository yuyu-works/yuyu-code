import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SYNC_OPTIONAL_DOMAINS } from '@shared/config-sync'
import { profileTargets, type ProfilePrompt, type ProfileOwner } from '@shared/plugin-profiles'
import type { PlatformProfile, PlatformSecret } from '@shared/plugin-platform'
import { profileBindings } from '../agent-host/plugins/profile-policy'
import { MarketKeys, marketKeysFile } from './market-keys'
import { noteLostFiles } from './sync/synced-files'
import { FakeSyncGateway } from './sync/fake-gateway'
import { DesktopLocalSyncAdapter } from './sync/local-adapter'
import {
  device as newDevice,
  manager,
  pair,
  removeDevices,
  service,
  type TestDevice,
} from './sync/test-devices'
import { marketplacePluginHost } from './sync/test-plugins'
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
  bindings: { ...owner.bindings, settings: { ...owner.bindings.settings, other: 'other-1' } },
  settings: [
    { ...secret, key: 'local', access: 'read', sync: true },
    { ...secret, key: 'other', access: 'read', sync: true },
  ],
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
  const save = async (text: string, key = 'local') =>
    store.save(pluginId, (await read()).version, { ...change(text), key })
  const use = (key = 'local') => store.request(pluginId, { type: 'secret', key })
  const snapshot = () => keys.pluginSecretsForSync()
  const apply = (pluginSecrets: ReturnType<typeof snapshot>) =>
    keys.applySyncSecrets({ pluginSecrets })
  return { keys, store, read, save, use, snapshot, apply, restart: () => syncedStore(dir, cipher) }
}

async function syncedDevices() {
  const gateway = new FakeSyncGateway()
  const { a, b } = await pair(gateway)
  const open = async (device: TestDevice, id: string, savedCipher?: IdentityCipher) => {
    const cipher = savedCipher ?? (await setup()).cipher
    const local = await syncedStore(device.dir, cipher)
    const adapter = new DesktopLocalSyncAdapter({
      userDataPath: device.dir,
      settings: device.settings,
      marketKeys: local.keys,
      agentHost: marketplacePluginHost(pluginId),
    })
    const sync = manager(device, gateway, id, { adapter, enabledDomains: ['secrets'] })
    return {
      ...local,
      file: marketKeysFile(device.dir),
      cipher,
      sync,
      adapter,
      openService: () =>
        service(device, gateway, { id: 'acc' }, { adapter, getDeviceId: () => id }),
      reopenSync: () => manager(device, gateway, id, { adapter, enabledDomains: ['secrets'] }),
    }
  }
  const left = await open(a, 'dev-a')
  const right = await open(b, 'dev-b')

  const third = async () => {
    const c = await newDevice()
    await c.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    return open(c, 'dev-c')
  }
  return { left, right, third, restartRight: () => open(b, 'dev-b', right.cipher) }
}

async function remoteDeletionConflict() {
  const { left, right } = await syncedDevices()
  await left.keys.setPluginSecret(pluginId, 'token', 'classic')
  await left.sync.sync()
  await right.sync.sync()
  await left.keys.setPluginSecret(pluginId, 'token', null)
  await right.save('original')
  await left.sync.sync()
  const { conflicts } = await right.sync.sync()
  expect(conflicts).toHaveLength(1)
  return { right, id: conflicts[0]!.id }
}

function queueEditBeforeSync(keys: MarketKeys, token: string | null = 'just-saved') {
  const apply = keys.applySyncSecrets.bind(keys)
  return vi.spyOn(keys, 'applySyncSecrets').mockImplementationOnce(async (...args) => {
    const pending = keys.setPluginSecret(pluginId, 'token', token)
    await apply(...args)
    await pending
  })
}

type PullPhase = 'first import' | 'update' | 'retry'

async function preparePluginPull(phase: PullPhase) {
  const devices = await syncedDevices()
  const { left, right } = devices
  if (phase !== 'first import') {
    await left.keys.setPluginSecret(pluginId, 'token', 'classic')
    await left.sync.sync()
    await right.sync.sync()
  }
  await left.keys.setPluginSecret(pluginId, 'token', 'cloud')
  await left.sync.sync()
  if (phase === 'retry') {
    const failure = vi
      .spyOn(right.keys, 'applySyncSecrets')
      .mockRejectedValueOnce(new Error('unavailable'))
    try {
      expect((await right.sync.sync()).conflicts).toHaveLength(0)
      expect(failure).toHaveBeenCalledTimes(1)
      expect(right.snapshot()[pluginId]).toEqual({ token: 'classic' })
    } finally {
      failure.mockRestore()
    }
  }
  return devices
}

async function pullWithQueuedEdit(phase: PullPhase, token: string | null) {
  const devices = await preparePluginPull(phase)
  const { right } = devices
  const sync = phase === 'retry' ? right.reopenSync() : right.sync
  const write = queueEditBeforeSync(right.keys, token)
  try {
    await sync.sync()
    expect(write).toHaveBeenCalledTimes(1)
  } finally {
    write.mockRestore()
  }
  return devices
}

async function pluginKeyConflict() {
  const devices = await syncedDevices()
  const { left, right } = devices
  await left.keys.setPluginSecret(pluginId, 'token', 'initial')
  await left.sync.sync()
  await right.sync.sync()
  await left.keys.setPluginSecret(pluginId, 'token', 'remote')
  await right.keys.setPluginSecret(pluginId, 'token', 'local')
  await left.sync.sync()
  const { conflicts } = await right.sync.sync()
  expect(conflicts).toHaveLength(1)
  return { ...devices, id: conflicts[0]!.id }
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

  it.each([
    ['local', false],
    ['remote', false],
    ['local', true],
    ['remote', true],
  ] as const)(
    'unites independent fields on %s choice without granting reads (legacy key: %s)',
    async (choice, legacy) => {
      const { left, right } = await syncedDevices()
      if (legacy) {
        await left.keys.setPluginSecret(pluginId, 'token', 'classic')
        await left.sync.sync()
        await right.sync.sync()
      }
      await left.save('only-left')
      await right.save('only-right', 'other')
      const expected = { ...left.snapshot()[pluginId], ...right.snapshot()[pluginId] }
      await left.sync.sync()
      const { conflicts } = await right.sync.sync()
      expect(conflicts).toHaveLength(1)
      await right.sync.resolveConflict(conflicts[0]!.id, choice)
      // The union may still need uploading even when the user picked the cloud copy.
      const resumed = right.reopenSync()
      for (let i = 0; i < 3; i++) {
        await resumed.sync()
        await left.sync.sync()
      }
      for (const device of [left, right]) {
        expect(await device.reopenSync().listConflicts()).toHaveLength(0)
        const reopened = await device.restart()
        expect(reopened.snapshot()[pluginId]).toEqual(expected)
        expect(reopened.keys.contentsForHost().pluginSecrets[pluginId]).toEqual(
          legacy ? { token: 'classic' } : undefined,
        )
        expect(await reopened.use()).toBe(device === left ? 'only-left' : null)
        expect(await reopened.use('other')).toBe(device === right ? 'only-right' : null)
      }
    },
  )

  it('rejects a changed plugin after choosing remote deletion while the service loads', async () => {
    const { right, id } = await remoteDeletionConflict()
    const sync = right.openService()
    try {
      await sync.setDomainEnabled('secrets', true)
      const [shown] = (await sync.getState()).conflicts
      const choice = sync.resolveConflict({ id: shown!.id, strategy: 'remote' })
      // A clear becomes visible before the service has finished loading the manager.
      const edit = right.keys.setPluginSecret(pluginId, 'token', null)
      await Promise.all([edit, expect(choice).rejects.toThrow(/plugin/i)])
    } finally {
      sync.stop()
    }
    expect(await (await right.restart()).use()).toBe('original')
    expect(await right.reopenSync().listConflicts()).toMatchObject([{ id }])
  })

  it('keeps a field saved after choosing remote deletion but before the local read', async () => {
    const { right, id } = await remoteDeletionConflict()
    const read = right.adapter.readLocalInput.bind(right.adapter)
    const blocked = vi
      .spyOn(right.adapter, 'readLocalInput')
      .mockImplementationOnce(async (...args) => {
        await right.save('just-saved', 'other')
        expect(await (await right.restart()).use('other')).toBe('just-saved')
        return read(...args)
      })
    try {
      await expect(right.sync.resolveConflict(id, 'remote')).rejects.toThrow(/plugin/i)
      expect(blocked).toHaveBeenCalled()
    } finally {
      blocked.mockRestore()
    }
    const reopened = await right.restart()
    expect(await reopened.use()).toBe('original')
    expect(await reopened.use('other')).toBe('just-saved')
    const resumed = right.reopenSync()
    expect(await resumed.listConflicts()).toMatchObject([{ id }])
    await resumed.resolveConflict(id, 'remote')
    expect((await right.restart()).snapshot()[pluginId]).toBeUndefined()
    expect(await right.reopenSync().listConflicts()).toHaveLength(0)
  })

  it.each(['first import', 'update', 'retry'] as const)(
    'keeps a queued local key during plugin sync (%s)',
    async (phase) => {
      const { left, right } = await pullWithQueuedEdit(phase, 'just-saved')
      expect((await right.restart()).snapshot()[pluginId]).toEqual({ token: 'just-saved' })
      const resumed = right.reopenSync()
      const conflicts = await resumed.listConflicts()
      expect(conflicts).toHaveLength(1)
      await resumed.resolveConflict(conflicts[0]!.id, 'local')
      await resumed.sync()
      await left.sync.sync()
      expect(left.snapshot()[pluginId]).toEqual({ token: 'just-saved' })
    },
  )

  it.each([
    ['update', 'local'],
    ['update', 'remote'],
    ['retry', 'local'],
    ['retry', 'remote'],
  ] as const)(
    'holds a concurrent last key clear through restart (%s, %s)',
    async (phase, choice) => {
      const { left, restartRight, third } = await pullWithQueuedEdit(phase, null)
      const right = await restartRight()
      for (let round = 0; round < 3; round++) await right.sync.sync()
      expect.soft((await right.sync.getStatus()).unresolvedConflicts).toBe(1)
      const conflicts = await right.sync.listConflicts()
      expect.soft(conflicts).toMatchObject([{ localValue: null, localChecksum: 'deleted' }])
      expect(right.snapshot()[pluginId]).toBeUndefined()

      const peer = await third()
      await peer.sync.sync()
      expect(peer.snapshot()[pluginId]).toEqual({ token: 'cloud' })
      await left.keys.setPluginSecret(pluginId, 'other', 'added')
      await left.sync.sync()
      await right.sync.sync()
      expect(right.snapshot()[pluginId]).toBeUndefined()
      const resumed = right.reopenSync()
      const id = conflicts[0]!.id
      expect(await resumed.listConflicts()).toMatchObject([
        { id, remoteValue: { values: { token: 'cloud', other: 'added' } } },
      ])
      await resumed.resolveConflict(id, choice)
      await resumed.sync()
      await left.sync.sync()
      await peer.sync.sync()
      const expected = choice === 'local' ? undefined : { token: 'cloud', other: 'added' }
      for (const computer of [left, right, peer]) {
        expect((await computer.restart()).snapshot()[pluginId]).toEqual(expected)
        expect(await computer.reopenSync().listConflicts()).toHaveLength(0)
      }
    },
  )

  it.each([
    'failed clear',
    'failed clear after refill',
    'quarantined vault',
    'missing vault',
  ] as const)('rejects a local deletion without a committed clear (%s)', async (cause) => {
    const { left, right, restartRight, third, id } = await pluginKeyConflict()
    let current = right
    if (cause === 'failed clear' || cause === 'failed clear after refill') {
      if (cause === 'failed clear after refill') {
        await right.keys.setPluginSecret(pluginId, 'token', null)
        await right.apply({ [pluginId]: { token: 'local' } })
      }
      const locked = vi.spyOn(right.cipher, 'available').mockResolvedValue(false)
      try {
        await expect(right.keys.setPluginSecret(pluginId, 'token', null)).rejects.toThrow()
      } finally {
        locked.mockRestore()
      }
      expect((await right.restart()).snapshot()[pluginId]).toEqual({ token: 'local' })
    } else {
      if (cause === 'quarantined vault') await writeFile(right.file, '{')
      else await rm(right.file)
      current = await restartRight()
      await current.sync.sync()
    }
    expect(current.snapshot()[pluginId]).toBeUndefined()
    await expect.soft(current.sync.resolveConflict(id, 'local')).rejects.toThrow()
    await current.sync.sync()
    await left.sync.sync()
    const peer = await third()
    await peer.sync.sync()
    expect.soft(left.snapshot()[pluginId]).toEqual({ token: 'remote' })
    expect.soft(peer.snapshot()[pluginId]).toEqual({ token: 'remote' })
    const resumed = current.reopenSync()
    expect(await resumed.listConflicts()).toMatchObject([{ id }])
    await resumed.resolveConflict(id, 'remote')
    expect((await current.restart()).snapshot()[pluginId]).toEqual({ token: 'remote' })
  })

  it('holds a committed clear before a failed plugin update retries', async () => {
    const { left, right, restartRight, third } = await preparePluginPull('retry')
    await right.keys.setPluginSecret(pluginId, 'token', null)
    const resumed = await restartRight()
    for (let i = 0; i < 3; i++) await resumed.sync.sync()
    expect.soft(resumed.snapshot()[pluginId]).toBeUndefined()
    const conflicts = await resumed.sync.listConflicts()
    expect(conflicts).toMatchObject([{ localValue: null, localChecksum: 'deleted' }])
    const peer = await third()
    await peer.sync.sync()
    expect(peer.snapshot()[pluginId]).toEqual({ token: 'cloud' })
    await resumed.sync.resolveConflict(conflicts[0]!.id, 'local')
    await resumed.sync.sync()
    await left.sync.sync()
    await peer.sync.sync()
    expect(left.snapshot()[pluginId]).toBeUndefined()
    expect(peer.snapshot()[pluginId]).toBeUndefined()
    expect(await resumed.reopenSync().listConflicts()).toHaveLength(0)
  })

  async function pullDuringClear(phase: 'retry' | 'update', finishBetweenReads = false) {
    const { right, restartRight } = await preparePluginPull(phase)
    const writing = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<void>()
    const lock = vi.spyOn(right.cipher, 'available').mockImplementationOnce(async () => {
      writing.resolve()
      await pending.promise
      return true
    })
    const apply = right.keys.applySyncSecrets.bind(right.keys)
    const retry = vi.spyOn(right.keys, 'applySyncSecrets').mockImplementationOnce((...args) => {
      pending.resolve()
      return apply(...args)
    })
    const clear = right.keys.setPluginSecret(pluginId, 'token', null)
    const read = right.adapter.readLocalInput.bind(right.adapter)
    const reads = vi
      .spyOn(right.adapter, 'readLocalInput')
      .mockImplementationOnce(read)
      .mockImplementationOnce(async (...args) => {
        if (finishBetweenReads) {
          pending.resolve()
          await clear
        }
        return read(...args)
      })
    try {
      await writing.promise
      await right.sync.sync()
      if (finishBetweenReads) expect(reads.mock.calls.length).toBeGreaterThan(1)
      expect.soft(retry).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
      pending.resolve()
      await clear
      retry.mockRestore()
      lock.mockRestore()
    }
    return { right, restartRight }
  }

  it('waits for a committed clear when a retry starts during the vault write', async () => {
    const { right } = await pullDuringClear('retry')
    await right.sync.sync()
    expect((await right.restart()).snapshot()[pluginId]).toBeUndefined()
    expect(await right.reopenSync().listConflicts()).toMatchObject([{ localChecksum: 'deleted' }])
  })

  it.each([false, true])(
    'holds an ordinary pull during a clear (finishes between reads: %s)',
    async (between) => {
      const { restartRight } = await pullDuringClear('update', between)
      const resumed = await restartRight()
      for (let i = 0; i < 3; i++) await resumed.sync.sync()
      expect.soft((await resumed.restart()).snapshot()[pluginId]).toBeUndefined()
      expect(await resumed.sync.listConflicts()).toMatchObject([{ localChecksum: 'deleted' }])
    },
  )

  it('invalidates a clear even when the vault was quarantined before a refill', async () => {
    const { left, right, restartRight, id } = await pluginKeyConflict()
    await right.keys.setPluginSecret(pluginId, 'token', null)
    const backup = await readFile(right.file)
    await writeFile(right.file, '{')
    const fresh = await restartRight()
    await fresh.keys.setPluginSecret(pluginId, 'token', 'refilled')
    await writeFile(right.file, backup)
    const restored = await restartRight()
    await expect.soft(restored.sync.resolveConflict(id, 'local')).rejects.toThrow()
    await restored.sync.sync()
    await left.sync.sync()
    expect(left.snapshot()[pluginId]).toEqual({ token: 'remote' })
  })

  it('rejects a stale credential preview after another remote edit', async () => {
    const { left, right } = await pluginKeyConflict()
    const first = right.openService()
    const [shown] = (await first.getState()).conflicts
    first.stop()
    await left.keys.setPluginSecret(pluginId, 'token', 'synthetic-remote-1234')
    await left.sync.sync()
    await right.sync.sync()
    const sync = right.openService()
    try {
      await sync.setDomainEnabled('secrets', true)
      const [latest] = (await sync.getState()).conflicts
      expect(latest!.remotePreview).not.toBe(shown!.remotePreview)
      await expect(sync.resolveConflict({ id: shown!.id, strategy: 'remote' })).rejects.toThrow()
      expect(right.snapshot()[pluginId]).toEqual({ token: 'local' })
      await sync.resolveConflict({ id: latest!.id, strategy: 'remote' })
      expect(right.snapshot()[pluginId]).toEqual({ token: 'synthetic-remote-1234' })
    } finally {
      sync.stop()
    }
  })

  it.each([true, false])(
    'rejects a restored clear across restarts (loss recorded: %s)',
    async (recordLoss) => {
      const { left, right, restartRight, third } = await syncedDevices()
      await left.keys.setPluginSecret(pluginId, 'token', 'first')
      await left.sync.sync()
      await right.sync.sync()
      await right.keys.setPluginSecret(pluginId, 'token', null)
      const backup = await readFile(right.file)
      await right.keys.setPluginSecret(pluginId, 'token', 'refilled')
      await left.keys.setPluginSecret(pluginId, 'token', 'remote')
      await left.sync.sync()
      const { conflicts } = await right.sync.sync()
      expect(conflicts).toHaveLength(1)
      const id = conflicts[0]!.id
      await writeFile(right.file, backup)
      if (recordLoss) await noteLostFiles(dirname(right.file))
      for (let i = 0; i < 2; i++) {
        const resumed = await restartRight()
        await resumed.sync.sync()
        await expect.soft(resumed.sync.resolveConflict(id, 'local')).rejects.toThrow()
        await resumed.sync.sync()
        expect.soft(await resumed.sync.listConflicts()).toMatchObject([{ id }])
      }
      await left.sync.sync()
      const peer = await third()
      await peer.sync.sync()
      expect.soft(left.snapshot()[pluginId]).toEqual({ token: 'remote' })
      expect(peer.snapshot()[pluginId]).toEqual({ token: 'remote' })
    },
  )

  it('previews the saved key after both the pull and the clear failed', async () => {
    const { right, restartRight } = await preparePluginPull('retry')
    const lock = vi.spyOn(right.cipher, 'available').mockResolvedValue(false)
    try {
      await expect(right.keys.setPluginSecret(pluginId, 'token', null)).rejects.toThrow()
    } finally {
      lock.mockRestore()
    }
    await right.sync.sync()
    const resumed = await restartRight()
    const sync = resumed.openService()
    try {
      await sync.setDomainEnabled('secrets', true)
      const [shown] = (await sync.getState()).conflicts
      expect(shown).toBeDefined()
      expect.soft(shown!.localDeleted).toBeFalsy()
      expect(shown!.localPreview).toContain('token')
      expect(shown!.localPreview).not.toContain('classic')
      await sync.resolveConflict({ id: shown!.id, strategy: 'local' })
      expect(resumed.snapshot()[pluginId]).toEqual({ token: 'classic' })
    } finally {
      sync.stop()
    }
  })

  it.each(['clear', 'replace', 'repeat'] as const)(
    'rejects a stale credential preview after %s',
    async (change) => {
      const { right, left, third } = await pluginKeyConflict()
      const sync = right.openService()
      try {
        await sync.setDomainEnabled('secrets', true)
        const [before] = (await sync.getState()).conflicts
        expect(before!.localPreview).toContain('token')
        await right.keys.setPluginSecret(
          pluginId,
          'token',
          change === 'clear' ? null : change === 'repeat' ? 'local' : 'changed',
        )
        const [updated] = (await sync.getState()).conflicts
        expect.soft(Boolean(updated!.localDeleted)).toBe(change === 'clear')
        await expect
          .soft(sync.resolveConflict({ id: before!.id, strategy: 'local' }))
          .rejects.toThrow()
        const [shown] = (await sync.getState()).conflicts
        expect(shown).toBeDefined()
        expect(shown!.id).not.toBe(before!.id)
        expect(Boolean(shown!.localDeleted)).toBe(change === 'clear')
        expect(shown!.localPreview.includes('token')).toBe(change !== 'clear')
        const peer = await third()
        await peer.sync.sync()
        expect(peer.snapshot()[pluginId]).toEqual({ token: 'remote' })
        await sync.resolveConflict({ id: shown!.id, strategy: 'local' })
        await right.reopenSync().sync()
        await left.sync.sync()
        expect(left.snapshot()[pluginId]).toEqual(right.snapshot()[pluginId])
      } finally {
        sync.stop()
      }
    },
  )

  it.each(['token', null])('keeps the cloud key after automatic cleanup of %s', async (key) => {
    const { left, right, third, restartRight } = await syncedDevices()
    await left.keys.setPluginSecret(pluginId, 'token', 'initial')
    await left.sync.sync()
    await right.sync.sync()
    // Migration clears a field. A synced uninstall clears the whole plugin.
    await right.keys.setPluginSecret(pluginId, key, null, undefined, 'cleanup')
    expect((await right.restart()).snapshot()[pluginId]).toBeUndefined()
    await right.sync.sync()
    await (await restartRight()).sync.sync()
    await left.sync.sync()
    const peer = await third()
    await peer.sync.sync()
    expect.soft(left.snapshot()[pluginId]).toEqual({ token: 'initial' })
    expect(peer.snapshot()[pluginId]).toEqual({ token: 'initial' })
  })

  it('requires a committed clear for a deletion outside conflict resolution', async () => {
    const { left, right, third } = await syncedDevices()
    await left.keys.setPluginSecret(pluginId, 'token', 'initial')
    await left.sync.sync()
    await right.sync.sync()
    const locked = vi.spyOn(right.cipher, 'available').mockResolvedValue(false)
    try {
      await expect(right.keys.setPluginSecret(pluginId, 'token', null)).rejects.toThrow()
    } finally {
      locked.mockRestore()
    }
    // A successful write for another plugin cannot authorize the failed deletion.
    await right.keys.setPluginSecret('pbbbbbbbbbbbb', 'token', 'other')
    await right.sync.sync()
    const peer = await third()
    await peer.sync.sync()
    expect(peer.snapshot()[pluginId]).toEqual({ token: 'initial' })
    await right.keys.setPluginSecret(pluginId, 'token', null)
    await right.sync.sync()
    await peer.sync.sync()
    expect(peer.snapshot()[pluginId]).toBeUndefined()
  })

  it('keeps a last key clear made after the plugin conflict opened', async () => {
    const { left, right, restartRight, id } = await pluginKeyConflict()
    await right.keys.setPluginSecret(pluginId, 'token', null)
    expect(right.keys.contentsForHost()).not.toHaveProperty('clearedPlugins')
    expect(right.snapshot()).toEqual({})
    expect(await readFile(right.file, 'utf8')).not.toContain(pluginId)
    right.sync.updateDomainConfig([], DEFAULT_SYNC_OPTIONAL_DOMAINS)
    await expect(right.sync.resolveConflict(id, 'local')).rejects.toThrow(/plugin/i)
    const resumed = await restartRight()
    const locked = vi.spyOn(resumed.keys, 'isReadOnly').mockReturnValue(true)
    try {
      await expect(resumed.sync.resolveConflict(id, 'local')).rejects.toThrow()
    } finally {
      locked.mockRestore()
    }
    expect(await resumed.sync.listConflicts()).toMatchObject([{ id }])
    await resumed.sync.resolveConflict(id, 'local')
    await resumed.sync.sync()
    await left.sync.sync()
    expect((await left.restart()).snapshot()[pluginId]).toBeUndefined()
    expect((await restartRight()).snapshot()[pluginId]).toBeUndefined()
    expect(await resumed.reopenSync().listConflicts()).toHaveLength(0)
  })

  it('preserves an edit queued ahead of an incoming plugin deletion', async () => {
    const { left, right } = await syncedDevices()
    await left.keys.setPluginSecret(pluginId, 'token', 'classic')
    await left.sync.sync()
    await right.sync.sync()
    await left.keys.setPluginSecret(pluginId, 'token', null)
    await left.sync.sync()
    const write = queueEditBeforeSync(right.keys)
    try {
      const result = await right.sync.sync()
      expect(result.conflicts).toHaveLength(1)
    } finally {
      write.mockRestore()
    }
    expect((await right.restart()).snapshot()[pluginId]).toEqual({ token: 'just-saved' })
  })

  it.each(['a concurrent edit', 'a repeated save', 'a vault failure', 'a missing result'] as const)(
    'keeps a remote deletion open after %s',
    async (cause) => {
      const { right, id } = await remoteDeletionConflict()
      const original = right.snapshot()[pluginId]!
      const write =
        cause === 'a missing result'
          ? vi.spyOn(right.adapter, 'applyRemoteChanges').mockResolvedValueOnce({ upserts: [] })
          : cause === 'a vault failure'
            ? vi.spyOn(right.cipher, 'available').mockResolvedValue(false)
            : queueEditBeforeSync(
                right.keys,
                cause === 'a repeated save' ? 'classic' : 'just-saved',
              )
      try {
        await expect(right.sync.resolveConflict(id, 'remote')).rejects.toThrow(/plugin/i)
      } finally {
        write.mockRestore()
      }
      expect((await right.restart()).snapshot()[pluginId]).toEqual({
        ...original,
        token: cause === 'a concurrent edit' ? 'just-saved' : 'classic',
      })
      const resumed = right.reopenSync()
      expect(await resumed.listConflicts()).toMatchObject([{ id }])
      await resumed.resolveConflict(id, 'remote')
      expect((await right.restart()).snapshot()[pluginId]).toBeUndefined()
      expect(await right.reopenSync().listConflicts()).toHaveLength(0)
    },
  )

  it('publishes an older local choice as a new field and converges after restart', async () => {
    const { left, right } = await syncedDevices()
    await left.save('initial')
    await left.sync.sync()
    await right.sync.sync()
    await right.save('chosen')
    await left.save('replaced')
    await left.save('later')
    await left.sync.sync()
    const { conflicts } = await right.sync.sync()
    expect(conflicts).toHaveLength(1)
    await right.sync.resolveConflict(conflicts[0]!.id, 'local')
    for (let i = 0; i < 3; i++) {
      await right.sync.sync()
      await left.sync.sync()
    }
    expect(await (await left.restart()).use()).toBe('chosen')
    expect(await (await right.restart()).use()).toBe('chosen')
    expect(await left.reopenSync().listConflicts()).toHaveLength(0)
    expect(await right.reopenSync().listConflicts()).toHaveLength(0)
    expect(left.snapshot()).toEqual(right.snapshot())
  })

  it('keeps a local edit made while the conflict choice waits for the vault', async () => {
    const { left, right } = await syncedDevices()
    await left.save('initial')
    await left.sync.sync()
    await right.sync.sync()
    await right.save('chosen')
    await left.save('replacement')
    await left.save('latest')
    await left.sync.sync()
    const { conflicts } = await right.sync.sync()
    const write = queueEditBeforeSync(right.keys)
    try {
      await expect(right.sync.resolveConflict(conflicts[0]!.id, 'remote')).rejects.toThrow(
        /plugin/i,
      )
      expect((await right.restart()).snapshot()[pluginId]).toMatchObject({ token: 'just-saved' })
      expect(await right.use()).toBe('chosen')
      expect(await right.reopenSync().listConflicts()).toHaveLength(1)
    } finally {
      write.mockRestore()
    }
  })

  it('leaves every local field untouched when a remote choice mixes newer and older fields', async () => {
    const { left, right } = await syncedDevices()
    await left.save('base')
    await left.save('other-base', 'other')
    await left.sync.sync()
    await right.sync.sync()
    await right.save('right-first')
    await left.save('left-second', 'other')
    await left.save('left-first')
    await left.save('left-latest')
    await right.save('right-second', 'other')
    await right.save('right-latest', 'other')
    const original = right.snapshot()
    const remote = left.snapshot()
    await left.sync.sync()
    const { conflicts } = await right.sync.sync()
    expect(conflicts).toHaveLength(1)
    const id = conflicts[0]!.id
    await expect(right.sync.resolveConflict(id, 'remote')).rejects.toThrow(/plugin/i)
    expect(right.snapshot()).toEqual(original)
    const reopened = await right.restart()
    expect(await reopened.use()).toBe('right-first')
    expect(await reopened.use('other')).toBe('right-latest')
    expect(left.snapshot()).toEqual(remote)
    const again = right.reopenSync()
    expect(await again.listConflicts()).toHaveLength(1)
    await expect(again.resolveConflict(id, 'remote')).rejects.toThrow(/plugin/i)
    expect(right.snapshot()).toEqual(original)
    await again.resolveConflict(id, 'local')
    await again.sync()
    await left.sync.sync()
    expect(await left.use()).toBe('right-first')
    expect(await left.use('other')).toBe('right-latest')
  })

  it('holds an incompatible incoming plugin version as a conflict instead of retrying writes', async () => {
    const { left, right } = await syncedDevices()
    await left.save('initial')
    const earlier = left.snapshot()
    await left.sync.sync()
    await right.sync.sync()
    await right.save('current')
    await right.sync.sync()
    await left.sync.sync()
    expect(await left.use()).toBe('current')
    // A client restored from an earlier backup publishes its old field under a new revision.
    await left.keys.setPluginSecret(pluginId, null, null)
    await left.apply(earlier)
    await left.sync.sync()
    const apply = vi.spyOn(right.adapter, 'applyRemoteChanges')
    try {
      await right.sync.sync()
      expect(await right.sync.listConflicts()).toHaveLength(1)
      apply.mockClear()
      for (let i = 0; i < 3; i++) await right.sync.sync()
      expect(
        apply.mock.calls
          .flatMap(([batch]) => batch.upserts)
          .filter((item) => item.domain === 'secrets'),
      ).toHaveLength(0)
      expect(await right.reopenSync().listConflicts()).toHaveLength(1)
      expect(await (await right.restart()).use()).toBe('current')
    } finally {
      apply.mockRestore()
    }
  })

  it.each(['older', 'newer'])(
    'only resolves a remote profile conflict with a newer value, remote is %s',
    async (age) => {
      const { left, right } = await syncedDevices()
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
  it.each([true, false])(
    'preserves two rows, their keys and the default when required changes from %s',
    async (required) => {
      const { store, create, save, read } = await setup()
      const before = updatePolicy(owner, {
        templates: [{ ...template, secret: { ...secret, required } }],
      })
      store.activate([before])
      const first = (await save()).rows[0]!
      await save({ ...add, label: 'Second', model: 'm2', value: 'second' })
      const original = (await save({ action: 'setDefault', id: first.id })).rows
      const queued = await store.approve(
        pluginId,
        first.id,
        original[0]!.revision,
        'draw',
        destination,
      )
      const changed = updatePolicy(before, {
        templates: [{ ...template, secret: { ...secret, required: !required } }],
      })
      store.activate([changed])
      expect((await read()).rows).toEqual(original)
      await expect(queued(vi.fn())).rejects.toThrow()
      const reopened = create()
      reopened.activate([updatePolicy(changed, before)])
      expect((await reopened.read(pluginId)).rows).toEqual(original)
      for (const row of original) {
        const target = destination.replace('m1', row.model)
        const send = vi.fn()
        const dispatch = await reopened.approve(pluginId, row.id, row.revision, 'draw', target)
        await dispatch(send)
        expect(send).toHaveBeenCalledWith(target, 'bearer', row.id === first.id ? value : 'second')
      }
    },
  )

  it.each([{ auth: 'x-goog-api-key' as const }, { secret: { ...secret, key: 'changed' } }])(
    'retains endpoint details but requires a new key for a changed binding %j',
    async (change) => {
      const { store, create, save, read } = await setup()
      const id = (await save()).rows[0]!.id
      const row = (await save({ action: 'setDefault', id })).rows[0]!
      const updated = updatePolicy(owner, { templates: [{ ...template, ...change }] })
      store.activate([updated])
      const retired = { ...row, revision: row.revision + 1, secretState: 'reenter' }
      expect((await read()).rows).toEqual([retired])
      await expect(
        store.approve(pluginId, id, retired.revision, 'draw', destination),
      ).rejects.toThrow()
      await expect(save({ ...add, action: 'edit', id, value: undefined })).rejects.toThrow()
      await save({ action: 'secret', key: 'local', value: 'keep' })
      const again = create()
      again.activate([updatePolicy(updated, owner)])
      const view = await again.read(pluginId)
      expect(view.rows).toMatchObject([
        {
          id,
          label: row.label,
          model: row.model,
          address: row.address,
          secretState: 'reenter',
          isDefault: true,
        },
      ])
      const replacement = await again.save(pluginId, view.version, {
        ...add,
        action: 'edit',
        id,
        value: 'new-key',
      })
      const dispatch = await again.approve(
        pluginId,
        id,
        replacement.rows[0]!.revision,
        'draw',
        destination,
      )
      const send = vi.fn()
      await dispatch(send)
      expect(send).toHaveBeenCalledWith(destination, 'bearer', 'new-key')
    },
  )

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
    expect((await read()).rows).toEqual([
      { ...row, revision: row.revision + 1, secretState: 'reenter' },
    ])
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

  it('releases the profile queue during approve and approvePoll send and keeps paid in-flight sends across package updates', async () => {
    const pollableTemplate: PlatformProfile = {
      ...template,
      operations: [
        {
          ...template.operations[0]!,
          poll: {
            method: 'GET',
            path: 'tasks/{jobId}',
            idField: 'id',
            statusField: 'status',
            doneValues: ['done'],
            failedValues: ['failed'],
          },
        },
      ],
    }
    const { store, save } = await setup()
    const pollOwner = updatePolicy(owner, { templates: [pollableTemplate] })
    store.activate([pollOwner])
    const row = (await save()).rows[0]!

    // 1. approve(): while send() is pending, list / inspectForJob / read must NOT block on tail
    const sendStarted = Promise.withResolvers<void>()
    const sendGate = Promise.withResolvers<void>()
    const redeemer = await store.approve(pluginId, row.id, row.revision, 'draw', destination)
    let sendFinished = false
    const inFlight = redeemer(async (target, auth, secretValue) => {
      expect(target).toBe(destination)
      expect(auth).toBe('bearer')
      expect(secretValue).toBe(value)
      sendStarted.resolve()
      await sendGate.promise
      sendFinished = true
    })
    await sendStarted.promise

    const raced = await Promise.race([
      Promise.all([
        store.request(pluginId, { type: 'list' }),
        store.inspectForJob(pluginId, row.id, row.revision, 'draw'),
        store.read(pluginId),
      ]).then(([list, inspected, current]) => ({ ok: true as const, list, inspected, current })),
      new Promise<{ ok: false }>((resolve) => setTimeout(() => resolve({ ok: false }), 250)),
    ])
    expect(raced.ok).toBe(true)
    if (raced.ok) {
      expect(raced.list).toHaveLength(1)
      expect(raced.inspected).toMatchObject({ ok: true, target: destination })
      expect(raced.current.rows).toHaveLength(1)
    }

    // Package update while the paid send is already in flight must NOT drop its completion
    store.activate([{ ...pollOwner, title: 'Sample v2' }])
    sendGate.resolve()
    await expect(inFlight).resolves.toBeUndefined()
    expect(sendFinished).toBe(true)

    // 2. approvePoll(): same non-blocking & package-update preservation guarantees
    const pollStarted = Promise.withResolvers<void>()
    const pollGate = Promise.withResolvers<void>()
    const pollRedeemer = await store.approvePoll(pluginId, row.id, row.revision, 'draw', 'srv-123')
    let pollFinished = false
    const inFlightPoll = pollRedeemer(async (pollTarget, auth, secretValue) => {
      expect(pollTarget).toBe('https://images.example.com/root/tasks/srv-123')
      expect(auth).toBe('bearer')
      expect(secretValue).toBe(value)
      pollStarted.resolve()
      await pollGate.promise
      pollFinished = true
    })
    await pollStarted.promise

    const pollRaced = await Promise.race([
      store.inspectForJob(pluginId, row.id, row.revision, 'draw').then((res) => ({
        ok: true as const,
        res,
      })),
      new Promise<{ ok: false }>((resolve) => setTimeout(() => resolve({ ok: false }), 250)),
    ])
    expect(pollRaced.ok).toBe(true)
    if (pollRaced.ok) {
      expect(pollRaced.res).toMatchObject({ ok: true, target: destination })
    }

    store.activate([{ ...pollOwner, title: 'Sample v3' }])
    pollGate.resolve()
    await expect(inFlightPoll).resolves.toBeUndefined()
    expect(pollFinished).toBe(true)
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
    const rows = await store.request(pluginId, { type: 'list' })
    expect(rows).toMatchObject([
      { id: first.id, secretState: 'reenter' },
      { secretState: 'reenter' },
    ])
    await expect(save()).rejects.toThrow()
    const other = view.rows[1]!
    await save({ ...add, action: 'edit', id: first.id })
    await expect(save({ ...add, action: 'edit', id: other.id })).rejects.toThrow()
    await save({ action: 'delete', id: first.id })
    await save({ ...add, action: 'edit', id: other.id })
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
