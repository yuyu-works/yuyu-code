import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncDomain } from '@shared/config-sync'
import * as probe from '../../agent-host/providers/probe'
import { decryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { computeSyncChecksum, withoutLaterFields } from './merge'
import { manager, removeDevices } from './test-devices'
import { host, type TestHost } from './test-hosts'

afterEach(removeDevices)

const ID = 'relay'
const HERE = 'https://here.example/v1'
const OTHER = 'https://other.example/v1'
const KEY = 'fake-key-here'
const DOMAINS: ConfigSyncDomain[] = ['optional', 'secrets']
const LEGACY_HEADERS = { 'X-Channel': 'private-channel', 'X-Region': 'private-region' }

function reopen(
  of: TestHost,
  gateway: FakeSyncGateway,
  deviceId: string,
  enabledDomains = DOMAINS,
) {
  return manager({ ...of.device, adapter: of.adapter }, gateway, deviceId, {
    enabledDomains,
    optionalDomains: { modelProviders: true, botPersonas: true, routines: true },
  })
}

async function setup(domains = DOMAINS) {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a', undefined, domains)
  const b = await host(gateway, 'dev-b', a, domains)
  await a.providers().create({
    id: ID,
    name: 'Relay',
    endpoints: { chat: HERE },
    apiKey: KEY,
    headers: { Accept: 'application/json' },
  })
  return { gateway, a, b }
}

/** Send the shape of a 0.2.1 write through the real encryption and merge paths. */
async function sendLegacy(of: TestHost, withHeaders = false) {
  type Upload = (
    round: object,
    limits: object,
    options: { payload: () => { value: { kind: string; headers?: object } } },
  ) => unknown
  const sender = of.sync as unknown as { upload: Upload }
  const upload = sender.upload
  const spy = vi.spyOn(sender, 'upload').mockImplementation((round, limits, options) => {
    const payload = () => {
      const old = {
        ...options.payload(),
        keyFollows: undefined,
        keyOrigins: undefined,
        editedModels: undefined,
      }
      if (withHeaders && old.value.kind === 'model_provider') {
        old.value = { ...old.value, headers: { ...old.value.headers, ...LEGACY_HEADERS } }
      }
      return old
    }
    return upload.call(sender, round, limits, { ...options, payload })
  })
  try {
    expect((await of.sync.sync()).status).toBe('ok')
  } finally {
    spy.mockRestore()
  }
}

it('never uses a split legacy key at the address chosen by the other computer', async () => {
  const { a, b } = await setup()
  await a.sync.sync()
  await b.sync.sync()
  await a.providers().setKey(ID, 'fake-key-for-another-address')
  await sendLegacy(a)
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBe(KEY)
  await b.restart()
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBe(KEY)
})

it('holds a legacy key without origins until the user supplies it here', async () => {
  const { a, b } = await setup()
  await sendLegacy(a)
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBeNull()
  expect(b.providers().get(ID)?.key.held).toBe(true)
  expect(b.keys.contentsForHost().providerKeys?.[ID]).toBeUndefined()
  await b.restart()
  expect(b.providers().getSecretKey(ID)).toBeNull()
  expect(b.providers().get(ID)?.key.held).toBe(true)
  await b.providers().setKey(ID, KEY)
  expect((await b.sync.sync()).pushed).toBe(1)
  expect(b.providers().getSecretKey(ID)).toBe(KEY)
})

it.each(['removed', 'bound'] as const)(
  'clears the waiting status when a legacy key is %s',
  async (next) => {
    const { a, b, gateway } = await setup()
    await sendLegacy(a)
    await b.sync.sync()
    expect(b.providers().get(ID)?.key.held).toBe(true)
    if (next === 'removed') await a.providers().clearKey(ID)
    else await a.providers().setKey(ID, 'confirmed-key')
    await a.sync.sync()
    const sync = reopen(b, gateway, 'dev-b')
    await sync.sync()
    expect(b.providers().get(ID)?.key.held).toBeUndefined()
    expect(b.providers().getSecretKey(ID)).toBe(next === 'removed' ? null : 'confirmed-key')
  },
)

it('does not infer a binding when settling both halves from a legacy computer', async () => {
  const { a, b } = await setup()
  await a.sync.sync()
  await b.sync.sync()
  await a.providers().update(ID, { endpoints: { chat: OTHER } })
  await a.providers().setKey(ID, 'fake-key-elsewhere')
  await b.providers().update(ID, { endpoints: { chat: 'https://third.example/v1' } })
  await b.providers().setKey(ID, 'fake-key-local')
  await sendLegacy(a)
  await b.sync.sync()
  const [conflict] = await b.sync.listConflicts()
  await b.sync.resolveConflict(conflict!.id, 'remote')
  await b.sync.sync()
  expect(b.providers().get(ID)?.endpoints.chat).toBe(OTHER)
  expect(b.providers().getSecretKey(ID)).toBeNull()
})

async function markLegacyFile(of: TestHost) {
  const providers = join(of.device.dir, 'state', 'providers.json')
  const file = JSON.parse(await readFile(providers, 'utf8'))
  delete file.checkedProviderKeys
  // 0.2.1 never held credentials when a different address arrived.
  delete file.providers[0].held
  await writeFile(providers, JSON.stringify(file))
}

/** Open the same data directory with no 0.2.2 metadata, before the first sync or request. */
async function upgrade(
  of: TestHost,
  deviceId: string,
  change: 'split' | 'moved' | 'address-only' | 'none',
) {
  const root = of.device.dir
  await mkdir(join(root, 'remote'), { recursive: true })
  await writeFile(join(root, 'remote', 'device-id.json'), JSON.stringify({ version: 1, deviceId }))
  await markLegacyFile(of)
  const path = join(root, 'sync', 'acc', 'state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const address = state.items['optional\0model-provider:relay']
  const secret = state.items['secrets\0provider-key:relay']
  delete state.localProviderKeys
  if (secret) delete secret.keyOrigins
  delete address.editedModels
  if (change === 'moved') address.record.deviceId = 'dev-b'
  if (change === 'split' || change === 'address-only') {
    // Choosing opposite sides in 0.2.1 labels both records as written on this device.
    state.conflicts = [
      {
        resolved: true,
        domain: 'optional',
        detectedAt: secret.record.updatedAt + 1,
        itemId: address.record.itemId,
        localValue: { ...address.record.value, endpoints: { chat: OTHER } },
        remoteValue: address.record.value,
      },
      {
        resolved: true,
        domain: 'secrets',
        itemId: secret.record.itemId,
        localChecksum: secret.record.checksum,
        remoteChecksum: 'another-checksum',
      },
    ]
    if (change === 'address-only') state.conflicts.pop()
  }
  await writeFile(path, JSON.stringify(state))
  await of.restart()
}

const listing = {
  outcome: 'ok' as const,
  latencyMs: 1,
  isLocal: true,
  message: null,
  models: [{ id: 'listed', contextWindow: null }],
}

/**
 * 0.2.1 kept neither mark: it asked with the key at whatever address there was, and uploaded a
 * model that only this computer had found.
 */
async function dropLaterMarks(of: TestHost) {
  const providers = join(of.device.dir, 'state', 'providers.json')
  const file = JSON.parse(await readFile(providers, 'utf8'))
  delete file.providers[0].held
  delete file.providers[0].foundModels
  await writeFile(providers, JSON.stringify(file))
  await of.restart()
}

/** Both operations added the listing to the next provider upload in 0.2.1. */
async function discoverLegacyModels(of: TestHost, action: 'refresh' | 'test') {
  await dropLaterMarks(of)
  const method = action === 'test' ? 'testProviderConnection' : 'fetchProviderModels'
  const request = vi.spyOn(probe, method).mockResolvedValue(listing)
  try {
    if (action === 'test') await of.providers().test({ providerId: ID })
    else await of.providers().refreshModels({ providerIds: [ID], force: true })
  } finally {
    request.mockRestore()
  }
  const models = of.providers().get(ID)!.models
  expect(models).toContainEqual(expect.objectContaining({ id: 'listed', enabled: true }))
  // The old writer did not distinguish a new listing from an edit.
  await of
    .providers()
    .update(ID, { models: models.map((model) => ({ ...model, isNew: undefined })) })
  await dropLaterMarks(of)
}

async function testWithoutKey(of: TestHost) {
  const request = vi.spyOn(probe, 'testProviderConnection').mockResolvedValue(listing)
  try {
    await of.providers().test({ providerId: ID })
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ endpoints: { chat: OTHER }, apiKey: null }),
    )
  } finally {
    request.mockRestore()
  }
}

function queueProviderUpload(of: TestHost) {
  const sender = of.sync as unknown as {
    state: { items: Record<string, { pendingUpload: boolean }> }
  }
  sender.state.items['optional\0model-provider:relay']!.pendingUpload = true
}

it.each([
  ['rename', false],
  ['refresh', false],
  ['test', false],
  ['test', true],
] as const)(
  'holds a legacy key after a remote move and a local %s (key sync %s)',
  async (action, keys) => {
    const domains: ConfigSyncDomain[] = keys ? DOMAINS : ['optional']
    const { gateway, a, b } = await setup(domains)
    await sendLegacy(a)
    b.sync.updateDomainConfig(['optional'], {
      modelProviders: true,
      botPersonas: true,
      routines: true,
      sshBookmarks: false,
    })
    await b.sync.sync()
    await b.providers().update(ID, { endpoints: { chat: OTHER } })
    await b.sync.sync()
    await a.sync.sync()
    expect(a.providers().get(ID)?.endpoints.chat).toBe(OTHER)
    if (action === 'rename') await a.providers().update(ID, { name: 'Renamed' })
    else await discoverLegacyModels(a, action)
    await sendLegacy(a)
    await upgrade(a, 'dev-a', 'none')
    await testWithoutKey(a)
    const sync = reopen(a, gateway, 'dev-a', domains)
    const from = gateway.requests.length
    await sync.sync()
    expect(
      gateway.requests.slice(from).some((r) => r.step === 'put' && r.path.includes('/secrets/')),
    ).toBe(false)
    await testWithoutKey(a)
    await a.restart()
    expect(a.providers().get(ID)?.key.held).toBe(true)
    await a.providers().setKey(ID, KEY)
    expect(a.providers().getSecretKey(ID)).toBe(KEY)
  },
)

it.each([true, false])(
  'merges legacy model discovery with a pending rename (key sync %s)',
  async (keys) => {
    const domains: ConfigSyncDomain[] = keys ? DOMAINS : ['optional']
    const { a, b, gateway } = await setup(domains)
    await sendLegacy(a, true)
    await b.sync.sync()
    await b.providers().update(ID, { name: 'Renamed' })
    expect((await b.sync.sync()).pushed).toBe(0)
    await discoverLegacyModels(a, 'test')
    await sendLegacy(a, true)
    const sync = reopen(b, gateway, 'dev-b', domains)
    expect(await sync.sync()).toMatchObject({ conflicts: [], pushed: 0 })
    expect(b.providers().get(ID)).toMatchObject({
      name: 'Renamed',
      models: [{ id: 'listed', enabled: true }],
    })
    expect((await sync.sync()).conflicts).toEqual([])
    // Dropping the private rows on the old computer releases the rename.
    queueProviderUpload(a)
    await sendLegacy(a)
    expect((await sync.sync()).pushed).toBe(1)
    await a.sync.sync()
    expect(a.providers().get(ID)).toMatchObject({
      name: 'Renamed',
      models: [{ id: 'listed', enabled: true }],
    })
  },
)

it.each(['rename', 'custom model'] as const)(
  'keeps a real legacy %s in conflict with a pending rename',
  async (change) => {
    const { a, b } = await setup(['optional'])
    await sendLegacy(a, true)
    await b.sync.sync()
    await b.providers().update(ID, { name: 'Renamed' })
    await b.sync.sync()
    await discoverLegacyModels(a, 'test')
    if (change === 'rename') {
      await a.providers().update(ID, { name: 'Other name' })
    } else {
      await a.providers().update(ID, {
        models: [
          { id: 'manual', source: 'custom', enabled: true, contextWindow: null, price: null },
        ],
      })
    }
    await sendLegacy(a, true)
    expect((await b.sync.sync()).conflicts).toHaveLength(1)
    expect(b.providers().get(ID)?.name).toBe('Renamed')
  },
)

it.each(['split', 'moved', 'address-only'] as const)(
  'holds the legacy pair before the first request and never vouches for it (%s)',
  async (change) => {
    const { a, gateway } = await setup()
    await sendLegacy(a)
    await upgrade(a, 'dev-a', change)
    expect(a.providers().getSecretKey(ID)).toBeNull()
    expect(a.providers().get(ID)?.key.held).toBe(true)
    const sync = reopen(a, gateway, 'dev-a')
    expect((await sync.sync()).pushed).toBe(0)
    expect(a.providers().getSecretKey(ID)).toBeNull()
    await a.restart()
    expect(a.providers().getSecretKey(ID)).toBeNull()
    await a.providers().setKey(ID, KEY)
    expect((await sync.sync()).pushed).toBe(1)
  },
)

it('keeps credentials on a computer that never synced this provider', async () => {
  const { a } = await setup()
  await markLegacyFile(a)
  await a.restart()
  expect(a.providers().getSecretKey(ID)).toBe(KEY)
})

it('does not infer a binding from two local writers even without a recorded conflict', async () => {
  const { a, gateway } = await setup()
  await sendLegacy(a)
  await upgrade(a, 'dev-a', 'none')
  expect(a.providers().getSecretKey(ID)).toBeNull()
  const sync = reopen(a, gateway, 'dev-a')
  expect((await sync.sync()).pushed).toBe(0)
  expect(a.providers().getSecretKey(ID)).toBeNull()
  await a.providers().setKey(ID, KEY)
  expect((await sync.sync()).pushed).toBe(1)
  expect((await sync.sync()).pushed).toBe(0)
})

it('requires local confirmation even when the cloud vouches for the migrated key', async () => {
  const { a, b, gateway } = await setup()
  await a.sync.sync()
  await b.sync.sync()
  await upgrade(b, 'dev-b', 'none')
  expect(b.providers().getSecretKey(ID)).toBeNull()
  const sync = reopen(b, gateway, 'dev-b')
  expect((await sync.sync()).pushed).toBe(0)
  expect(b.providers().getSecretKey(ID)).toBeNull()
  await b.restart()
  expect(b.providers().getSecretKey(ID)).toBeNull()
  await b.providers().setKey(ID, KEY)
  expect(b.providers().getSecretKey(ID)).toBe(KEY)
})

it('does not restore a held key when a peer claims it for a new host', async () => {
  const { a, b } = await setup()
  await a.sync.sync()
  await b.sync.sync()
  b.sync.updateDomainConfig(['optional'], {
    modelProviders: true,
    botPersonas: true,
    routines: true,
    sshBookmarks: false,
  })
  await a.providers().update(ID, { endpoints: { chat: OTHER } })
  await a.sync.sync()
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBeNull()
  b.sync.updateDomainConfig(DOMAINS, {
    modelProviders: true,
    botPersonas: true,
    routines: true,
    sshBookmarks: false,
  })
  await b.sync.sync()
  await testWithoutKey(b)
  await a.providers().update(ID, { endpoints: { chat: HERE } })
  await a.sync.sync()
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBe(KEY)
})

it.each([true, false])(
  'asks nobody for models while the key waits for its address (key sync %s)',
  async (keys) => {
    const { gateway, a, b } = await setup(keys ? DOMAINS : ['optional'])
    await a.sync.sync()
    await b.sync.sync()
    await b.providers().update(ID, { endpoints: { chat: OTHER } })
    await b.sync.sync()
    await a.sync.sync()
    expect(a.providers().get(ID)).toMatchObject({ endpoints: { chat: OTHER }, key: { held: true } })

    const from = gateway.requests.length
    const request = vi.spyOn(probe, 'fetchProviderModels').mockResolvedValue(listing)
    try {
      const refresh = a.providers().refreshModels({ providerIds: [ID], force: true })
      expect(await refresh).toEqual({ updatedIds: [], failedIds: [ID] })
      await expect(a.providers().syncModels(ID)).rejects.toThrow()
      expect(request).not.toHaveBeenCalled()
    } finally {
      request.mockRestore()
    }
    await a.sync.sync()
    await a.restart()
    expect(a.providers().get(ID)?.key.held).toBe(true)
    expect(a.providers().getSecretKey(ID)).toBeNull()
    expect((await a.sync.sync()).pushed).toBe(0)
    const sent = gateway.requests.slice(from).filter(({ step }) => step === 'put')
    expect(sent.filter(({ path }) => path.includes('/secrets/'))).toEqual([])

    // It was only held: with the address back it is in use again.
    await b.providers().update(ID, { endpoints: { chat: HERE } })
    await b.sync.sync()
    await a.sync.sync()
    expect(a.providers().getSecretKey(ID)).toBe(KEY)
  },
)

it('keeps the same unbound key pending even if it is resent with origins', async () => {
  const { a, b } = await setup()
  await sendLegacy(a)
  await b.sync.sync()
  const sender = a.sync as unknown as {
    state: { items: Record<string, { pendingUpload: boolean }> }
  }
  sender.state.items['secrets\0provider-key:relay']!.pendingUpload = true
  await a.sync.sync()
  await b.sync.sync()
  expect(b.providers().getSecretKey(ID)).toBeNull()
  expect(b.providers().get(ID)?.key.held).toBe(true)
})

/** 0.2.1 stored the custom rows in both its local provider and its sync baseline. */
async function upgradeHeaderWriter(firstUploadFailed = false) {
  const { a, b, gateway } = await setup()
  await a.providers().update(ID, { headers: LEGACY_HEADERS })
  if (firstUploadFailed) gateway.quotaBytes = 1
  await sendLegacy(a, true)
  gateway.quotaBytes = 1024 ** 3
  if (!firstUploadFailed) await b.sync.sync()
  const path = join(a.device.dir, 'sync', 'acc', 'state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const item = state.items['optional\0model-provider:relay']
  expect(item.etag === null).toBe(firstUploadFailed)
  item.record.value.headers = LEGACY_HEADERS
  item.record.checksum = computeSyncChecksum(item.record.value)
  if (!firstUploadFailed) item.record.baseChecksum = item.record.checksum
  await writeFile(path, JSON.stringify(state))
  await upgrade(a, 'dev-a', 'none')
  return { a, b, gateway, sync: reopen(a, gateway, 'dev-a') }
}

it('releases a rename after the upgraded writer removes the old headers', async () => {
  const { a, b, sync, gateway } = await upgradeHeaderWriter()
  await sync.sync()
  await a.providers().update(ID, { headers: {}, name: 'After upgrade' })
  expect((await sync.sync()).pushed).toBe(1)
  await b.sync.sync()
  expect(b.providers().get(ID)?.name).toBe('After upgrade')
  expect((await reopen(a, gateway, 'dev-a').sync()).pushed).toBe(0)
})

it('names the provider when custom headers hold back a rename', async () => {
  const { a, b } = await setup(['optional'])
  await sendLegacy(a, true)
  await b.sync.sync()
  await b.providers().update(ID, { name: 'Studio Relay' })
  await b.sync.sync()
  expect((await b.sync.getStatus()).issues).toEqual([
    {
      domain: 'optional',
      itemId: 'model-provider:relay',
      title: 'Studio Relay',
      reason: 'legacy_provider_headers',
    },
  ])
})

it('releases a peer edit after the upgraded writer removes just the old headers', async () => {
  const { a, b, sync } = await upgradeHeaderWriter()
  await sync.sync()
  await b.providers().update(ID, { name: 'Queued' })
  expect((await b.sync.sync()).pushed).toBe(0)
  await a.providers().update(ID, { headers: {} })
  expect((await sync.sync()).pushed).toBe(1)
  expect((await b.sync.sync()).pushed).toBe(1)
  expect((await b.sync.getStatus()).issues).toEqual([])
  await sync.sync()
  expect(a.providers().get(ID)?.name).toBe('Queued')
})

it('clears a key while legacy headers block a pending rename', async () => {
  const { a, sync, gateway } = await upgradeHeaderWriter()
  await sync.sync()
  await a.providers().update(ID, { name: 'Queued' })
  expect((await sync.sync()).pushed).toBe(0)
  await a.providers().clearKey(ID)
  await sync.sync()
  expect(gateway.live('acc', 'secrets')).toHaveLength(0)
})

it('uploads a clean provider after an old first upload failed for lack of quota', async () => {
  const { sync, gateway } = await upgradeHeaderWriter(true)
  expect(gateway.live('acc', 'optional')).toHaveLength(0)
  expect((await sync.sync()).pushed).toBe(1)
  expect(gateway.live('acc', 'optional')).toHaveLength(1)
})

it('recreates a provider after an acknowledged deletion with legacy headers', async () => {
  const { a, b, gateway } = await setup(['optional'])
  await sendLegacy(a, true)
  await b.sync.sync()
  await b.providers().remove(ID)
  expect((await b.sync.sync()).deleted).toBe(1)
  await b.sync.sync()
  await b.providers().create({ id: ID, name: 'New', endpoints: { chat: HERE } })
  await b.sync.sync()
  expect(gateway.live('acc', 'optional')).toHaveLength(1)
})

it.each([true, false])(
  'preserves legacy headers without sending them back (key sync %s)',
  async (keys) => {
    const domains: ConfigSyncDomain[] = keys ? DOMAINS : ['optional']
    const { a, b, gateway } = await setup(domains)
    await sendLegacy(a, true)
    const from = gateway.requests.length
    expect((await b.sync.sync()).pushed).toBe(0)
    expect(b.providers().getForHost(ID)?.headers).toEqual({ Accept: 'application/json' })
    expect((await b.sync.sync()).pushed).toBe(0)
    const sync = reopen(b, gateway, 'dev-b', domains)
    await b.providers().update(ID, { name: 'Renamed' })
    expect((await sync.sync()).pushed).toBe(0)
    expect(gateway.requests.slice(from).some(({ step }) => step === 'put')).toBe(false)
    expect((await sync.getStatus()).issues).toContainEqual(
      expect.objectContaining({ itemId: 'model-provider:relay' }),
    )
    const state = await readFile(join(b.device.dir, 'sync', 'acc', 'state.json'), 'utf8')
    expect(state).not.toMatch(/private-channel|private-region/)

    // A clean revision from the older computer releases the pending edit.
    queueProviderUpload(a)
    expect((await a.sync.sync()).pushed).toBe(1)
    expect((await sync.sync()).pushed).toBe(1)
    await a.sync.sync()
    expect(a.providers().get(ID)?.name).toBe('Renamed')
  },
)

it('does not overwrite legacy headers already present in the upgrade baseline', async () => {
  const { a, gateway } = await setup(['optional'])
  await sendLegacy(a, true)
  const path = join(a.device.dir, 'sync', 'acc', 'state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const { record } = state.items['optional\0model-provider:relay']
  Object.assign(record.value.headers, LEGACY_HEADERS)
  record.checksum = record.baseChecksum = computeSyncChecksum(record.value)
  await writeFile(path, JSON.stringify(state))
  const sync = reopen(a, gateway, 'dev-a', ['optional'])
  expect((await sync.sync()).pushed).toBe(0)
  expect(await readFile(path, 'utf8')).not.toMatch(/private-channel|private-region/)
})

it('keeps legacy headers added on a second computer to a provider created here', async () => {
  const { a, b } = await setup()
  await a.sync.sync()
  await b.sync.sync()
  await b.providers().update(ID, { name: 'From 0.2.1' })
  await sendLegacy(b, true)
  expect((await a.sync.sync()).pushed).toBe(0)
  expect(a.providers().get(ID)?.name).toBe('From 0.2.1')
  expect(a.providers().getForHost(ID)?.headers).toEqual({ Accept: 'application/json' })
  expect((await a.sync.sync()).pushed).toBe(0)
})

describe('a provider of a preset that 0.2.6 synced, without the fields added since', () => {
  const PROVIDER = `model-provider:${ID}`

  /** Makes a computer export its providers as 0.2.6 does; `reopen` is its update. */
  function exportAsBefore(of: TestHost) {
    type Local = { exported: { optional: Record<string, unknown> } }
    const reader = of.sync as unknown as { readLocal: (...args: unknown[]) => Promise<Local> }
    const read = reader.readLocal.bind(reader)
    reader.readLocal = async (...args) => {
      const local = await read(...args)
      const { optional } = local.exported
      for (const [id, item] of Object.entries(optional)) optional[id] = withoutLaterFields(item)
      return local
    }
  }

  /** Both have the provider the first one added, and neither is updated yet. */
  async function synced(apiKey?: string) {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, DOMAINS)
    const b = await host(gateway, 'dev-b', a, DOMAINS)
    for (const each of [a, b]) exportAsBefore(each)
    await a.providers().create({
      id: ID,
      name: 'DeepSeek',
      presetId: 'deepseek',
      endpoints: { chat: 'https://api.deepseek.com/v1' },
      apiKey,
    })
    for (const each of [a, b, a]) {
      expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
    }
    expect(b.providers().getSecretKey(ID)).toBe(apiKey ?? null)
    const path = join(a.device.dir, 'sync', 'acc', 'state.json')
    const { items } = JSON.parse(await readFile(path, 'utf8'))
    expect(items[`optional\0${PROVIDER}`].record.value).not.toHaveProperty('endpointsModified')
    return { gateway, a, b }
  }

  it.each([
    { change: 'renamed', apiKey: undefined },
    { change: 'renamed', apiKey: KEY },
    { change: 'removed', apiKey: undefined },
    { change: 'removed', apiKey: KEY },
  ])(
    'asks nothing after the update when it was $change elsewhere just before (key: $apiKey)',
    async ({ change, apiKey }) => {
      const { gateway, a, b } = await synced(apiKey)
      if (change === 'renamed') await b.providers().update(ID, { name: 'Renamed' })
      else await b.providers().remove(ID)
      await b.sync.sync()

      const sync = reopen(a, gateway, 'dev-a')
      expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
      expect(await sync.listConflicts()).toEqual([])
      const isKept = change === 'renamed'
      expect(a.providers().get(ID)?.name).toBe(isKept ? 'Renamed' : undefined)
      expect(a.providers().getSecretKey(ID)).toBe(isKept && apiKey ? apiKey : null)
      expect(gateway.live('acc', 'optional')).toHaveLength(isKept ? 1 : 0)
      expect(gateway.live('acc', 'secrets')).toHaveLength(isKept && apiKey ? 1 : 0)
      for (const each of [b.sync, sync, b.sync, sync]) {
        expect(await each.sync()).toMatchObject({ conflicts: [], pushed: 0, deleted: 0 })
      }
    },
  )

  it.each(['renamed', 'removed'])(
    'asks when its address was changed here after the update and it was %s elsewhere',
    async (change) => {
      const { gateway, a, b } = await synced()
      if (change === 'renamed') await b.providers().update(ID, { name: 'Renamed' })
      else await b.providers().remove(ID)
      await b.sync.sync()

      await a.providers().update(ID, { endpoints: { chat: OTHER } })
      const { conflicts } = await reopen(a, gateway, 'dev-a').sync()
      expect(conflicts.map(({ itemId }) => itemId)).toEqual([PROVIDER])
      expect(a.providers().get(ID)).toMatchObject({ name: 'DeepSeek', endpoints: { chat: OTHER } })
    },
  )

  it('goes out as 0.2.6 keeps it, with the later fields beside it', async () => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, DOMAINS)
    const b = await host(gateway, 'dev-b', a, DOMAINS)
    await a.providers().create({
      id: ID,
      name: 'DeepSeek',
      presetId: 'deepseek',
      endpoints: { chat: OTHER },
      modelsPicked: true,
    })
    await a.sync.sync()

    // 0.2.6 takes what it leaves out for a change of its user's and sends the item back, which the
    // next change here would then meet as a conflict.
    const { masterKey } = (await a.device.keys.loadKey('acc'))!
    const { schemaVersion, itemId, blob } = gateway.item('acc', 'model-provider')
    const at = { masterKey, accountId: 'acc', domain: 'optional', schemaVersion, itemId } as const
    const { value } = decryptSyncJson<{ value: unknown }>({ ...at, ciphertext: blob })
    expect(value).toMatchObject({ name: 'DeepSeek', presetId: 'deepseek' })
    expect(value).toEqual(withoutLaterFields(value))

    await b.sync.sync()
    expect(b.providers().get(ID)).toMatchObject({ endpointsModified: true, modelsPicked: true })
    for (const each of [b, a]) {
      expect(await each.sync.sync()).toMatchObject({ conflicts: [], pushed: 0 })
    }
  })

  it('is asked about once when the other computer is updated right after the answer', async () => {
    const { gateway, a, b } = await synced()
    const syncB = reopen(b, gateway, 'dev-b')
    await a.providers().update(ID, { name: 'Named on A' })
    await b.providers().update(ID, { name: 'Named on B' })
    await a.sync.sync()
    const { conflicts } = await syncB.sync()
    expect(conflicts.map(({ itemId }) => itemId)).toEqual([PROVIDER])
    await syncB.resolveConflict(conflicts[0]!.id, 'local')

    // The update sends the same provider once more, with what was not known before.
    const syncA = reopen(a, gateway, 'dev-a')
    expect(await syncA.sync()).toMatchObject({ conflicts: [], pushed: 1 })
    expect(await syncB.sync()).toMatchObject({ conflicts: [], pushed: 1 })
    await syncA.sync()
    expect(a.providers().get(ID)?.name).toBe('Named on B')
  })

  it('keeps a change made here after the update when the other computer only updated', async () => {
    const { gateway, a, b } = await synced()
    // The one that added it sends it once more with what it did not know before.
    const syncA = reopen(a, gateway, 'dev-a')
    expect(await syncA.sync()).toMatchObject({ conflicts: [], pushed: 1 })
    await b.providers().update(ID, { name: 'Renamed' })
    const syncB = reopen(b, gateway, 'dev-b')
    expect(await syncB.sync()).toMatchObject({ conflicts: [], pushed: 1 })
    await syncA.sync()
    expect(a.providers().get(ID)?.name).toBe('Renamed')
  })
})
