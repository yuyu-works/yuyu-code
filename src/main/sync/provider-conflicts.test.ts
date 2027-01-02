// What two computers may disagree on about a model provider, and what they settle on their own.

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncConflictItem, ConfigSyncDomain } from '@shared/config-sync'
import { needsHeldKey, type ProviderDiscoveredModel, type ProviderModel } from '@shared/providers'
import { mergeUpstreamModels } from '../../agent-host/providers/upstream-models'
import * as probe from '../../agent-host/providers/probe'
import { FakeSyncGateway, type GatewayRequest } from './fake-gateway'
import { sanitizeModelProviderStructure } from './provider'
import * as pairs from './provider-pairs'
import { conflictPreview } from './provider-pairs'
import { manager, removeDevices, service } from './test-devices'
import { host, hostPair, type TestHost } from './test-hosts'

afterEach(removeDevices)

const ID = 'deepseek'
const PRO = 'deepseek-v4-pro'
const OFFICIAL = { chat: 'https://api.deepseek.com/v1' }

async function addProvider(of: TestHost, models?: ProviderModel[]): Promise<void> {
  const provider = { id: ID, name: 'DeepSeek', presetId: ID, endpoints: OFFICIAL, models }
  await of.providers().create(provider)
}

/** Changes a stored model as a start or a listing does, or as its user does with `userModified`. */
async function changeModel(of: TestHost, change: Partial<ProviderModel>): Promise<void> {
  const { models } = of.providers().get(ID)!
  const next = models.map((model) => (model.id === PRO ? { ...model, ...change } : model))
  await of.providers().update(ID, { models: next })
}

/** Adds models as a listing does, which turns them on. */
async function find(of: TestHost, ...ids: string[]): Promise<void> {
  const found = ids.map((id) => ({ id, contextWindow: null }))
  const options = { isLocal: true, presetId: null, complete: false, now: Date.now() }
  const { models } = mergeUpstreamModels(of.providers().get(ID)!.models, found, options)
  await of.providers().update(ID, { models })
}

const proOf = (of: TestHost): ProviderModel | undefined =>
  of
    .providers()
    .get(ID)
    ?.models.find(({ id }) => id === PRO)

describe('a model missing from a listing', () => {
  const listed: ProviderModel = {
    id: 'listed',
    source: 'synced',
    enabled: true,
    price: null,
    contextWindow: null,
  }

  async function computers(enabled = true) {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await a.providers().create({
      id: ID,
      name: 'Example',
      endpoints: { chat: 'https://example.com/v1' },
      models: [
        { ...listed, enabled },
        { ...listed, id: PRO },
      ],
    })
    await a.sync.sync()
    await b.sync.sync()
    expect(
      b
        .providers()
        .get(ID)
        ?.models.some((m) => m.id === listed.id),
    ).toBe(true)
    return { a, b }
  }

  const listedOn = (of: TestHost) =>
    of
      .providers()
      .get(ID)
      ?.models.find((m) => m.id === listed.id)

  /** A listing of the vendor's that lacks the model. */
  async function listWithout(b: TestHost) {
    const listing = vi.spyOn(probe, 'fetchProviderModels').mockResolvedValueOnce({
      outcome: 'ok',
      isLocal: false,
      latencyMs: 1,
      message: null,
      models: [{ id: PRO, contextWindow: null }],
    })
    try {
      await b.providers().refreshModels({ providerIds: [ID], force: true })
    } finally {
      listing.mockRestore()
    }
  }

  /** The model goes with a listing that comes 14 days after the first that lacks it. */
  async function dropUpstream(b: TestHost) {
    await listWithout(b)
    const file = join(b.device.dir, 'state', 'providers.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as {
      providers: { models: ProviderModel[] }[]
    }
    const missing = stored.providers[0]!.models.find((m) => m.id === listed.id)
    missing!.missingSince! -= 14 * 24 * 60 * 60_000
    await writeFile(file, JSON.stringify(stored))
    await b.restart()
    await listWithout(b)
    expect(
      b
        .providers()
        .get(ID)
        ?.models.some((m) => m.id === listed.id),
    ).toBe(false)
  }

  it('stays on both computers until it was missing for long', async () => {
    const { a, b } = await computers()
    await listWithout(b)
    expect(listedOn(b)).toMatchObject({ enabled: true, missingUpstream: true })
    expect((await b.sync.sync()).pushed).toBe(0)
    await a.providers().update(ID, { name: 'Renamed' })
    for (const computer of [a, b, a]) {
      expect((await computer.sync.sync()).conflicts).toEqual([])
    }
    expect(b.providers().get(ID)?.name).toBe('Renamed')
    expect(listedOn(b)?.enabled).toBe(true)
    // Only the computer that got the listing says so, also in what it uploads.
    await listWithout(b)
    await b.providers().update(ID, { name: 'Renamed again' })
    expect(listedOn(b)?.missingUpstream).toBe(true)
    const sent = sanitizeModelProviderStructure(b.providers().get(ID)!)
    expect(JSON.stringify(sent.models)).not.toContain('missing')
    expect((await b.sync.sync()).pushed).toBe(1)
    expect((await a.sync.sync()).conflicts).toEqual([])
    expect(a.providers().get(ID)?.name).toBe('Renamed again')
    expect(listedOn(a)).toMatchObject({ enabled: true })
    expect(listedOn(a)).not.toHaveProperty('missingUpstream')
    expect(listedOn(a)).not.toHaveProperty('missingSince')
  })

  it('takes a rename over a model the vendor dropped', async () => {
    const { a, b } = await computers()
    await dropUpstream(b)
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    const { conflicts, pushed } = await b.sync.sync()
    expect(conflicts).toHaveLength(0)
    expect(pushed).toBe(0)
    expect(b.providers().get(ID)?.name).toBe('Renamed')
  })

  it('does not upload a vendor drop after a restart', async () => {
    const { b } = await computers()
    await dropUpstream(b)
    await b.restart()
    expect((await b.sync.sync()).pushed).toBe(0)
  })

  it('retries a rename even if a listing dropped a model while it waited', async () => {
    const { a, b } = await computers()
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    vi.spyOn(b.providers(), 'syncUpsertStructure').mockRejectedValueOnce(new Error('full'))
    await b.sync.sync()
    await dropUpstream(b)
    expect((await b.sync.sync()).conflicts).toHaveLength(0)
    expect(b.providers().get(ID)?.name).toBe('Renamed')
  })

  it('keeps the deletion of a disabled model while a rename waits', async () => {
    const { a, b } = await computers(false)
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    vi.spyOn(b.providers(), 'syncUpsertStructure').mockRejectedValueOnce(new Error('full'))
    await b.sync.sync()
    await b.providers().applyModelSync({ providerId: ID, remove: [listed.id] })
    expect((await b.sync.sync()).conflicts).toHaveLength(1)
  })

  it.each(['edit', 'listing'])('keeps a user deletion through %s and a restart', async (via) => {
    const { a, b } = await computers()
    if (via === 'edit') {
      const models = b
        .providers()
        .get(ID)!
        .models.filter((m) => m.id !== listed.id)
      await b.providers().update(ID, { models })
    } else {
      await b.providers().applyModelSync({ providerId: ID, remove: [listed.id] })
    }
    await b.restart()
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toHaveLength(1)
  })

  it('forgets a deletion when the user adds the model back', async () => {
    const { b } = await computers()
    await b.providers().applyModelSync({ providerId: ID, remove: [listed.id] })
    await b.providers().applyModelSync({ providerId: ID, add: [listed] })
    await dropUpstream(b)
    expect((await b.sync.sync()).pushed).toBe(0)
  })
})

describe('a model that its user changed, once a listing refreshes the rest of it', () => {
  const NEWS: Partial<ProviderDiscoveredModel> = {
    contextWindow: 64_000,
    maxOutputTokens: 8_000,
    price: { input: 1, output: 2, currency: 'USD' },
    protocols: ['chat'],
  }
  const CHANGES = {
    'took its tick': { enabled: false, userModified: true },
    'gave it a name': { name: 'Mine', userModified: true },
  } satisfies Record<string, Partial<ProviderModel>>
  const names = Object.keys(CHANGES) as (keyof typeof CHANGES)[]

  /** Two computers in sync, on one of which the user made the change. */
  async function computers(change: Partial<ProviderModel>) {
    const { a, b } = await hostPair(new FakeSyncGateway())
    const models: ProviderModel[] = [
      { id: PRO, source: 'synced', enabled: true, price: null, contextWindow: 1_000 },
    ]
    const endpoints = { chat: 'https://example.com/v1' }
    await a.providers().create({ id: ID, name: 'Example', endpoints, models })
    await a.sync.sync()
    await b.sync.sync()
    await changeModel(b, change)
    for (const computer of [b, a, b]) await computer.sync.sync()
    return { a, b }
  }

  async function list(of: TestHost, news: Partial<ProviderDiscoveredModel>) {
    const listing = vi.spyOn(probe, 'fetchProviderModels').mockResolvedValueOnce({
      outcome: 'ok',
      isLocal: false,
      latencyMs: 1,
      message: null,
      models: [{ id: PRO, contextWindow: null, ...news }],
    })
    try {
      await of.providers().refreshModels({ providerIds: [ID], force: true })
    } finally {
      listing.mockRestore()
    }
  }

  it.each(names)('uploads nothing and takes a rename after its user %s', async (name) => {
    const { a, b } = await computers(CHANGES[name])
    await list(b, NEWS)
    expect(proOf(b)).toMatchObject({ ...NEWS, ...CHANGES[name] })
    expect((await b.sync.sync()).pushed).toBe(0)
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    const { conflicts, pushed } = await b.sync.sync()
    expect([conflicts, pushed]).toEqual([[], 0])
    expect(b.providers().get(ID)?.name).toBe('Renamed')
    expect(proOf(b)).toMatchObject(CHANGES[name])
  })

  it.each(names)('does not go back and forth after its user %s', async (name) => {
    const { a, b } = await computers(CHANGES[name])
    const pushes: number[] = []
    for (const contextWindow of [2_000, 3_000, 4_000]) {
      await list(a, { ...NEWS, contextWindow })
      pushes.push((await a.sync.sync()).pushed)
      await list(b, { ...NEWS, contextWindow: contextWindow * 10 })
      pushes.push((await b.sync.sync()).pushed)
    }
    expect(pushes).toEqual([0, 0, 0, 0, 0, 0])
  })

  // Each has to go out, also where the cloud has the same value for want of any.
  it.each<[string, Partial<ProviderModel>]>([
    ['another length', { contextWindow: 9_000, edits: { contextWindow: true } }],
    ['the length as listed, now fixed', { contextWindow: 64_000, edits: { contextWindow: true } }],
    ['another price', { price: { input: 7, output: 8, currency: 'USD' } }],
    ['no price', { price: null, priceCleared: true }],
    ['reasoning', { reasoning: true, reasoningLevels: ['low', 'high'] }],
    ['another name', { name: 'Other' }],
    ['its tick again', { enabled: true }],
  ])('sends %s that its user sets then', async (_what, change) => {
    const { a, b } = await computers(CHANGES['took its tick'])
    // The cloud has it from the other computer, so nothing here goes out just to complete it.
    await a.providers().update(ID, { name: 'Renamed' })
    for (const computer of [a, b]) await computer.sync.sync()
    await list(b, NEWS)
    expect((await b.sync.sync()).pushed).toBe(0)
    await changeModel(b, { ...change, userModified: true })
    expect((await b.sync.sync()).pushed).toBe(1)
    expect((await a.sync.sync()).conflicts).toEqual([])
    expect(proOf(a)).toMatchObject(change)
    for (const computer of [b, a]) expect((await computer.sync.sync()).pushed).toBe(0)
  })

  it('sends that a length set on the other computer is given back', async () => {
    const { a, b } = await computers(CHANGES['took its tick'])
    await changeModel(a, { contextWindow: 9_000, userModified: true })
    await a.sync.sync()
    await b.sync.sync()
    expect(proOf(b)).toMatchObject({ contextWindow: 9_000, edits: { contextWindow: true } })
    const edits = { contextWindow: false }
    await changeModel(b, { contextWindow: null, userModified: true, edits })
    expect((await b.sync.sync()).pushed).toBe(1)
    await a.sync.sync()
    // Public data has a length for the model, which it goes back to.
    expect(proOf(a)).toMatchObject({ contextWindow: 1_048_576, edits })
  })
})

describe('a provider that nobody changed', () => {
  it('stays in sync while each computer fills in details of its own', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await hostPair(gateway)
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()

    for (const tokens of [1_000_000, 900_000]) {
      await changeModel(a, { contextWindow: tokens })
      await changeModel(b, { contextWindow: tokens / 2, name: 'Listed', price: null })
      for (const computer of [a, b, a]) {
        const { conflicts, pushed } = await computer.sync.sync()
        expect(conflicts).toEqual([])
        expect(pushed).toBe(0)
      }
    }
  })

  it('joins with different details on each computer', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await addProvider(b)
    await changeModel(b, { contextWindow: 1_000_000 })
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
    expect(await b.sync.listConflicts()).toEqual([])
  })

  it('stays in sync while each computer finds and turns on models of its own', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    const isOn = (of: TestHost, id: string) =>
      of
        .providers()
        .get(ID)
        ?.models.find((model) => model.id === id)?.enabled
    await find(a, 'both', 'only-a')
    await find(b, 'both', 'only-b')
    for (const computer of [a, b, a]) {
      const { conflicts, pushed } = await computer.sync.sync()
      expect([conflicts, pushed]).toEqual([[], 0])
    }

    await changeModel(a, { enabled: false, userModified: true })
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
    expect(proOf(b)?.enabled).toBe(false)
    expect(['both', 'only-a', 'only-b'].map((id) => isOn(b, id))).toEqual([true, true, true])
  })

  it('gets the models that its user picked from a listing on the other computer', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    const picked = { id: 'picked', name: 'Picked', enabled: true, isNew: true } as ProviderModel
    await a.providers().applyModelSync({ providerId: ID, add: [picked] })
    await a.sync.sync()
    await b.sync.sync()
    expect(
      b
        .providers()
        .get(ID)
        ?.models.some(({ id }) => id === 'picked'),
    ).toBe(true)
  })

  it('takes a change from the other computer over details filled in here', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    await changeModel(a, { enabled: false, userModified: true })
    await a.sync.sync()
    await changeModel(b, { contextWindow: 1_000_000 })
    expect((await b.sync.sync()).conflicts).toEqual([])
    expect(proOf(b)?.enabled).toBe(false)
  })
})

it('does not ask about details filled in while a change could not be written', async () => {
  const { a, b } = await hostPair(new FakeSyncGateway())
  await addProvider(a)
  await a.sync.sync()
  await b.sync.sync()
  await a.providers().update(ID, { name: 'Renamed' })
  await a.sync.sync()
  vi.spyOn(b.providers(), 'syncUpsertStructure').mockRejectedValueOnce(new Error('full'))
  await b.sync.sync()
  await changeModel(b, { contextWindow: 900_000 })
  await find(b, 'only-b')
  expect((await b.sync.sync()).conflicts).toEqual([])
  expect(b.providers().get(ID)?.name).toBe('Renamed')
})

describe('a model its user edited', () => {
  it('is still a conflict when both computers changed it', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    await changeModel(a, { contextWindow: 200_000, userModified: true })
    await changeModel(b, { contextWindow: 400_000, userModified: true })
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toHaveLength(1)
  })

  it('counts as edited still after a change from the other computer', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await changeModel(a, { contextWindow: 200_000, userModified: true })
    await a.sync.sync()
    await b.sync.sync()
    await b.providers().update(ID, { name: 'Renamed' })
    await b.sync.sync()
    await a.sync.sync()
    await a.restart()
    expect(a.providers().get(ID)?.name).toBe('Renamed')
    expect(proOf(a)?.contextWindow).toBe(200_000)
  })

  it('stays edited on the other computer too', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await changeModel(a, { contextWindow: 200_000, userModified: true })
    await a.sync.sync()
    await b.sync.sync()
    await b.restart()
    expect(proOf(b)?.contextWindow).toBe(200_000)
    await b.providers().update(ID, { name: 'Renamed' })
    await b.sync.sync()
    await a.sync.sync()
    expect(proOf(a)?.contextWindow).toBe(200_000)
  })

  it('does not conflict over the two lengths that 0.2.1 had for one model', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    await addProvider(a)
    await addProvider(b)
    await changeModel(a, { contextWindow: 1_000_000, userModified: true })
    await changeModel(b, { contextWindow: 1_048_576, userModified: true })
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
  })
})

it('ends a kept conflict once only filled-in details differ', async () => {
  const { a, b } = await hostPair(new FakeSyncGateway())
  await addProvider(a)
  await a.sync.sync()
  await b.sync.sync()
  await changeModel(a, { contextWindow: 300_000, userModified: true })
  await a.sync.sync()
  await changeModel(b, { contextWindow: 900_000, userModified: true })
  expect((await b.sync.sync()).conflicts).toHaveLength(1)

  // Taking an edit back says so by its field; without, an update keeps it.
  await changeModel(b, { userModified: undefined, edits: { contextWindow: false } })
  await b.sync.sync()
  expect(await b.sync.listConflicts()).toEqual([])
  expect(proOf(b)?.contextWindow).toBe(300_000)
  await b.providers().update(ID, { name: 'Renamed' })
  await b.sync.sync()
  await a.sync.sync()
  expect(a.providers().get(ID)?.name).toBe('Renamed')
  expect(proOf(a)?.contextWindow).toBe(300_000)
})

describe('the addresses and the key of one provider', () => {
  const DOMAINS: ConfigSyncDomain[] = ['optional', 'secrets']
  const OPTIONAL = { modelProviders: true, botPersonas: true, routines: true, sshBookmarks: true }
  const KEY = { old: 'sk-fake-official-0000', a: 'sk-fake-relay-a-1111', b: 'sk-fake-relay-b-2222' }
  const AT = { old: OFFICIAL.chat, a: 'https://a.example/v1', b: 'https://b.example/v1' }

  /** Two computers that have the official service in common. */
  async function pair(domains = DOMAINS, expectedKey: string | null = KEY.old) {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, domains)
    const b = await host(gateway, 'dev-b', a, domains)
    await addProvider(a)
    await a.providers().setKey(ID, KEY.old)
    await a.sync.sync()
    await b.sync.sync()
    if (domains === DOMAINS) expect(inUse(b)).toEqual([AT.old, expectedKey])
    return { gateway, a, b }
  }

  const isPutOf = ({ step, path }: GatewayRequest, domain: ConfigSyncDomain) =>
    step === 'put' && path.includes(`/${domain}/`)

  /** What one more sync uploads, in order. */
  async function uploadsOf(gateway: FakeSyncGateway, of: TestHost): Promise<ConfigSyncDomain[]> {
    const from = gateway.requests.length
    await of.sync.sync()
    return gateway.requests
      .slice(from)
      .flatMap((request) => DOMAINS.filter((domain) => isPutOf(request, domain)))
  }

  const point = (of: TestHost, chat: string) => of.providers().update(ID, { endpoints: { chat } })

  async function reenterOldKeyAt(of: TestHost, chat: string) {
    await point(of, chat)
    await of.providers().setKey(ID, KEY.old)
  }

  /** The address with the key that goes there. */
  const inUse = (of: TestHost) => [
    of.providers().get(ID)?.endpoints.chat,
    of.providers().getSecretKey(ID),
  ]

  /** Each has moved with a key of its own, and `b` has the conflict. */
  async function conflictPair() {
    const { gateway, a, b } = await pair()
    for (const [of, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await point(of, AT[name])
      await of.providers().setKey(ID, KEY[name])
    }
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.sync.listConflicts()).toHaveLength(2)
    return { gateway, a, b }
  }

  it('are settled together when both were changed on both computers', async () => {
    for (const [choice, address, key] of [
      ['remote', AT.a, KEY.a],
      ['local', AT.b, KEY.b],
    ] as const) {
      const { a, b } = await conflictPair()
      // Whichever of the two is asked for, the other one follows.
      const asked = (await b.sync.listConflicts()).find(({ domain }) => domain === 'secrets')!
      await b.sync.resolveConflict(asked.id, choice)
      expect(await b.sync.listConflicts()).toEqual([])
      expect(inUse(b)).toEqual([address, key])
      await b.sync.sync()
      await a.sync.sync()
      expect(inUse(a)).toEqual([address, key])
    }
  })

  it.each([
    ['the key', async (of: TestHost) => of.providers().setKey(ID, KEY.b), [AT.old, KEY.b]],
    ['the address', (of: TestHost) => reenterOldKeyAt(of, AT.b), [AT.b, KEY.old]],
  ] as const)('wait for the user when only %s was changed here', async (_name, change, mine) => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await change(b)
    for (let round = 0; round < 2; round++) {
      expect((await b.sync.sync()).pushed).toBe(0)
      expect(inUse(b)).toEqual(mine)
      expect(await b.sync.listConflicts()).toHaveLength(2)
    }
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.a, KEY.a])

    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it.each([
    ['an address', 'a key', false],
    ['a key', 'an address', true],
  ])('wait for the user when %s changed there and %s here', async (_there, _here, isKeyThere) => {
    const { a, b } = await pair()
    const [addressOn, keyOn] = isKeyThere ? [b, a] : [a, b]
    await reenterOldKeyAt(addressOn, AT.a)
    await keyOn.providers().setKey(ID, KEY.b)
    await a.sync.sync()
    const mine = inUse(b)
    await b.sync.sync()
    expect(inUse(b)).toEqual(mine)
    expect(await b.sync.listConflicts()).toHaveLength(2)
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    expect(inUse(a)).toEqual(mine)
  })

  it('sync apart while the key stays with the same hosts', async () => {
    const { a, b } = await pair()
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    await b.providers().setKey(ID, KEY.b)
    expect((await b.sync.sync()).conflicts).toEqual([])
    await a.sync.sync()
    for (const computer of [a, b]) {
      expect(inUse(computer)).toEqual([AT.old, KEY.b])
      expect(computer.providers().get(ID)?.name).toBe('Renamed')
    }
  })

  it('are taken over together or not at all', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    const providers = b.providers()
    const write = vi
      .spyOn(providers, 'syncUpsertStructure')
      .mockRejectedValueOnce(new Error('full'))
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    write.mockRestore()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it('need the key again where keys do not sync', async () => {
    const { a, b } = await pair(['optional'])
    await b.providers().setKey(ID, KEY.old)
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    await b.restart()
    expect(inUse(b)).toEqual([AT.a, null])
    // It was kept for the addresses it was given for, and a new one counts at once.
    await point(b, AT.old)
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    await point(b, AT.b)
    expect(inUse(b)).toEqual([AT.b, null])
    await b.sync.sync()
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, null])
    await a.providers().setKey(ID, KEY.a)
    expect(inUse(a)).toEqual([AT.b, KEY.a])
  })

  /** B takes only the address while key sync is off, leaving its old key out of use. */
  async function heldPair() {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    b.sync.updateDomainConfig(['optional'], OPTIONAL)
    await a.sync.sync()
    await b.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    expect(inUse(b)).toEqual([AT.a, null])
    return { gateway, a, b }
  }

  it.each(['local', 'remote'] as const)(
    'are settled with the %s side while the key here is not in use',
    async (choice) => {
      const { a, b } = await heldPair()
      await point(b, AT.b)
      await point(a, 'https://c.example/v1')
      await a.providers().setKey(ID, KEY.a)
      await a.sync.sync()
      await b.sync.sync()
      expect(inUse(b)).toEqual([AT.b, null])
      const [conflict] = await b.sync.listConflicts()
      await b.sync.resolveConflict(conflict!.id, choice)
      for (const computer of [b, a, b]) {
        await computer.sync.sync()
        expect(await computer.sync.listConflicts()).toEqual([])
      }
      const settled = choice === 'local' ? [AT.b, null] : ['https://c.example/v1', KEY.a]
      expect([inUse(a), inUse(b)]).toEqual([settled, settled])
    },
  )

  it('keep a key out of use when its provider is kept against a removal', async () => {
    const { a, b } = await heldPair()
    await point(b, AT.b)
    await a.providers().remove(ID)
    await a.sync.sync()
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    expect([inUse(a), inUse(b)]).toEqual([
      [AT.b, null],
      [AT.b, null],
    ])
  })

  it('leave a key alone that never synced when another one is cleared', async () => {
    const { a, b } = await pair()
    b.sync.updateDomainConfig(['optional'], OPTIONAL)
    await b.providers().setKey(ID, KEY.b)
    await a.providers().clearKey(ID)
    await point(a, AT.a)
    await a.sync.sync()
    await a.sync.sync()
    await b.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await b.sync.sync()
    expect(await b.sync.listConflicts()).toEqual([])
    expect(inUse(b)).toEqual([AT.a, null])
    await point(b, AT.old)
    expect(inUse(b)).toEqual([AT.old, KEY.b])
  })

  it('keep the key in use when one that waits for other addresses is cleared', async () => {
    const { a, b } = await pair()
    b.sync.updateDomainConfig(DOMAINS, { ...OPTIONAL, modelProviders: false })
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    await a.providers().clearKey(ID)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
  })

  it('ask nothing when the user goes back to the addresses of the key here', async () => {
    const { a, b } = await pair()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await point(b, AT.b)
    await b.sync.sync()
    await a.sync.sync()
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    await point(b, AT.old)
    for (let round = 0; round < 2; round++) {
      await b.sync.sync()
      expect(await b.sync.listConflicts()).toEqual([])
      expect(inUse(b)).toEqual([AT.old, KEY.old])
    }
  })

  it('do not bring back a key that was cleared while they were in conflict', async () => {
    for (const keysSync of [true, false]) {
      const { a, b } = await conflictPair()
      if (!keysSync) b.sync.updateDomainConfig(['optional'], OPTIONAL)
      await b.providers().clearKey(ID)
      await point(b, 'https://c.example/v1')
      const [conflict] = await b.sync.listConflicts()
      await b.sync.resolveConflict(conflict!.id, 'local')
      expect(await b.sync.listConflicts()).toEqual([])
      await b.sync.sync()
      await a.sync.sync()
      expect(inUse(b)).toEqual(['https://c.example/v1', null])
      expect(inUse(a)).toEqual(['https://c.example/v1', null])
    }
  })

  it.each([
    [
      'its provider was lost',
      async (of: TestHost): Promise<void> => {
        await of.providers().flushWritten()
        await rm(join(of.device.dir, 'state', 'providers.json'))
        await of.restart()
      },
    ],
    ['its provider was removed', (of: TestHost): Promise<void> => of.providers().remove(ID)],
    [
      'its key is gone',
      async (of: TestHost): Promise<void> => {
        await of.providers().clearKey(ID)
      },
    ],
  ] as const)('stay on the other computer when %s here', async (_name, lose) => {
    const { a, b } = await conflictPair()
    await lose(b)
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    for (const computer of [b, a, b]) await computer.sync.sync()
    expect(inUse(a)[0]).toBe(AT.b)
    expect(inUse(b)[0]).toBe(AT.b)
    await point(a, AT.a)
    expect(inUse(a)).toEqual([AT.a, KEY.a])
  })

  it('keep a key that is out of use here when the other one was cleared', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    for (const [of, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await point(of, `https://${name}.moved.example/v1`)
      await of.providers().setKey(ID, KEY[name])
      await of.sync.sync()
    }
    const [backup] = await b.sync.listBackups()
    await expect(b.sync.rollback(backup!.id)).rejects.toMatchObject({
      failed: [{ operation: 'upsert', itemId: 'model-provider:' + ID }],
    })
    expect(inUse(b)).toEqual(['https://b.moved.example/v1', KEY.b])
    // Move the address explicitly to exercise the held key after the restore left it alone.
    await point(b, AT.old)
    expect(inUse(b)).toEqual([AT.old, null])
    await a.providers().clearKey(ID)
    await a.sync.sync()
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    for (const computer of [b, a, b]) await computer.sync.sync()
    expect(await b.sync.listConflicts()).toEqual([])
    expect(b.keys.contentsForHost().providerKeys).toEqual({ [ID]: KEY.b })
    expect(inUse(b)).toEqual([AT.old, null])
    await point(b, 'https://b.moved.example/v1')
    for (const computer of [b, a]) await computer.sync.sync()
    expect([inUse(a), inUse(b)]).toEqual([
      ['https://b.moved.example/v1', KEY.b],
      ['https://b.moved.example/v1', KEY.b],
    ])
  })

  it('keep a key from 0.2.1 for its computer where there never was one', async () => {
    const { a, b } = await pair(['optional'])
    await point(b, AT.b)
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    const beside = vi.spyOn(pairs, 'besideItem').mockReturnValue({})
    await b.sync.sync()
    beside.mockRestore()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    for (const computer of [b, a, b, a]) await computer.sync.sync()
    expect(inUse(b)).toEqual([AT.b, null])
    await point(a, AT.a)
    expect(inUse(a)).toEqual([AT.a, KEY.a])
  })

  it('do not take the addresses of the key here for those of one from 0.2.1', async () => {
    const real = pairs.besideItem
    let isOld = true
    const beside = vi
      .spyOn(pairs, 'besideItem')
      .mockImplementation((payload) => (isOld && 'kind' in payload ? {} : real(payload)))
    const { a, b } = await pair(DOMAINS, null)
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await point(a, AT.a)
    await a.sync.sync()
    await point(b, AT.b)
    await b.providers().setKey(ID, KEY.b)
    await b.sync.sync()
    isOld = false
    beside.mockRestore()
    const [conflict] = await b.sync.listConflicts()
    await b.providers().clearKey(ID)
    await b.sync.resolveConflict(conflict!.id, 'local')
    for (const computer of [b, b]) await computer.sync.sync()
    expect(inUse(b)).toEqual([AT.b, null])
  })

  it('keep a key from 0.2.1, which says no addresses, to those of its provider', async () => {
    const { a, b } = await pair()
    b.sync.updateDomainConfig(['optional'], OPTIONAL)
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await point(a, 'https://c.example/v1')
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await point(b, AT.b)
    const beside = vi.spyOn(pairs, 'besideItem').mockReturnValue({})
    await b.sync.sync()
    beside.mockRestore()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.b, null])
  })

  describe('where the key is from 0.2.1 and every computer has this version now', () => {
    /** `a` as after its update: neither its state nor the cloud says where its key goes. */
    async function updated() {
      const { gateway, a, b } = await pair(['optional'])
      a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
      type Upload = (round: object, limits: object, options: { payload: () => object }) => unknown
      const old = a.sync as unknown as {
        upload: Upload
        state: { items: Record<string, pairs.BesideItem> }
      }
      const { upload } = old
      const bare = vi.spyOn(old, 'upload').mockImplementation((round, limits, options) => {
        const payload = () => ({ ...options.payload(), keyOrigins: undefined })
        return upload.call(a.sync, round, limits, { ...options, payload })
      })
      await a.sync.sync()
      bare.mockRestore()
      for (const item of Object.values(old.state.items)) delete item.keyOrigins
      return { gateway, a, b }
    }

    it('does not publish a binding based on the old writer IDs', async () => {
      const { gateway, a, b } = await updated()
      expect(await uploadsOf(gateway, a)).toEqual([])
      expect(await uploadsOf(gateway, a)).toEqual([])
      await point(b, AT.b)
      for (const computer of [b, a]) await computer.sync.sync()
      expect(inUse(a)).toEqual([AT.b, null])
      b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
      await b.sync.sync()
      expect(inUse(b)).toEqual([AT.b, null])
    }, 30_000)

    it('is not said to be for an address of another computer', async () => {
      const { gateway, a, b } = await updated()
      await point(b, AT.b)
      await b.sync.sync()
      a.sync.updateDomainConfig(['optional'], OPTIONAL)
      await a.sync.sync()
      // 0.2.1 took the key along.
      await a.providers().setKey(ID, KEY.old)
      a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
      expect(inUse(a)).toEqual([AT.b, KEY.old])
      expect(await uploadsOf(gateway, a)).toEqual([])
    }, 30_000)
  })

  it('does not infer consent for a legacy address change from the same device', async () => {
    const { a, b } = await pair(['optional'])
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    const old = vi.spyOn(pairs, 'besideItem').mockReturnValue({})
    try {
      await b.sync.sync()
      expect(b.providers().getSecretKey(ID)).toBeNull()
      expect(b.providers().get(ID)?.key.held).toBe(true)
      await b.providers().setKey(ID, KEY.old)
      a.sync.updateDomainConfig(['optional'], OPTIONAL)
      await point(a, AT.a)
      await a.sync.sync()
      await b.sync.sync()
      expect(b.providers().getSecretKey(ID)).toBeNull()
    } finally {
      old.mockRestore()
    }
  })

  it('keeps a legacy address change separate from a waiting key during a conflict', async () => {
    const { a, b } = await pair(['optional'])
    await point(b, AT.b)
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    const old = vi.spyOn(pairs, 'besideItem').mockReturnValue({})
    try {
      await b.sync.sync()
      const [conflict] = await b.sync.listConflicts()
      expect(conflict?.domain).toBe('optional')
      a.sync.updateDomainConfig(['optional'], OPTIONAL)
      await point(a, AT.old)
      await a.sync.sync()
      await b.sync.sync()
      await b.sync.resolveConflict(conflict!.id, 'remote')
      await b.sync.sync()
      expect(b.providers().get(ID)?.endpoints.chat).toBe(AT.old)
      expect(b.providers().getSecretKey(ID) === null).toBe(true)
    } finally {
      old.mockRestore()
    }
  })

  it('keeps an unbound key out of use when a legacy provider returns', async () => {
    const { a, b } = await pair(['optional'])
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await a.providers().remove(ID)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    const old = vi.spyOn(pairs, 'besideItem').mockReturnValue({})
    try {
      await b.sync.sync()
      expect(b.keys.contentsForHost().providerKeys?.[ID] === undefined).toBe(true)
      await addProvider(a)
      await a.sync.sync()
      await b.sync.sync()
      expect(b.providers().getSecretKey(ID) === null).toBe(true)
      await b.providers().setKey(ID, KEY.b)
      await b.sync.sync()
      expect(b.providers().getSecretKey(ID) === KEY.b).toBe(true)
    } finally {
      old.mockRestore()
    }
  })

  it('waits outside the key store until the provider returns at an authorized address', async () => {
    const { a, b } = await pair(['optional'])
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await a.providers().remove(ID)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await b.sync.sync()
    await b.sync.sync()
    expect(b.providers().get(ID)).toBeNull()
    expect(b.keys.contentsForHost().providerKeys?.[ID] === undefined).toBe(true)
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    expect(b.providers().getSecretKey(ID) === KEY.old).toBe(true)
  })

  it('keeps a waiting key when a provider returns after a separate removal', async () => {
    const { a, b } = await pair()
    b.sync.updateDomainConfig(DOMAINS, { ...OPTIONAL, modelProviders: false })
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.sync.sync()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await a.providers().remove(ID)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await b.sync.sync()
    await b.sync.sync()
    expect(b.keys.contentsForHost().providerKeys?.[ID] === undefined).toBe(true)
    await addProvider(a)
    await a.sync.sync()
    await b.sync.sync()
    expect(b.providers().getSecretKey(ID) === null).toBe(true)
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(b.providers().getSecretKey(ID) === KEY.a).toBe(true)
  })

  it('do not give others a key that has no provider here', async () => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, DOMAINS)
    const b = await host(gateway, 'dev-b', a, DOMAINS)
    b.sync.updateDomainConfig(DOMAINS, { ...OPTIONAL, modelProviders: false })
    await addProvider(a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.keys.setProviderKey(ID, KEY.b)
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    expect(b.keys.contentsForHost().providerKeys).toEqual({ [ID]: KEY.a })
  })

  it.each([
    ['providers', ['secrets'], { ...OPTIONAL, modelProviders: false }],
    ['keys', ['optional'], OPTIONAL],
  ] as const)('stay here as they are when %s no longer sync', async (_name, domains, optional) => {
    const { b } = await conflictPair()
    b.sync.updateDomainConfig(domains, optional)
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    expect(await b.sync.listConflicts()).toEqual([])
    expect(inUse(b)).toEqual([AT.b, KEY.b])
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.b, KEY.b])
  })

  it('do not bring a key into use that a change of address put out of use', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    for (const [of, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await point(of, `https://${name}.moved.example/v1`)
      await of.providers().setKey(ID, KEY[name])
      await of.sync.sync()
    }
    const [backup] = await b.sync.listBackups()
    await expect(b.sync.rollback(backup!.id)).rejects.toMatchObject({
      failed: [{ operation: 'upsert', itemId: 'model-provider:' + ID }],
    })
    expect(inUse(b)).toEqual(['https://b.moved.example/v1', KEY.b])
    // Move the address explicitly to exercise the held key after the restore left it alone.
    await point(b, AT.old)
    expect(inUse(b)).toEqual([AT.old, null])
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    expect([inUse(a), inUse(b)]).toEqual([
      [AT.old, null],
      [AT.old, null],
    ])
  })

  it('can be taken from a computer that does not sync its key', async () => {
    const { gateway, a, b } = await pair()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.providers().setKey(ID, KEY.b)
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'remote')
    await b.sync.sync()
    expect(await b.sync.listConflicts()).toEqual([])
    expect(inUse(b)).toEqual([AT.a, null])
    await b.providers().setKey(ID, KEY.a)
    expect(await uploadsOf(gateway, b)).toEqual(['secrets'])
  })

  it('do not delete the key elsewhere for a computer that has none', async () => {
    const { a, b } = await pair(['optional'])
    await point(b, AT.b)
    await point(a, AT.a)
    a.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await a.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, null])
    await point(a, AT.old)
    expect(inUse(a)).toEqual([AT.old, KEY.old])
  })

  it('leave an address behind that was typed for the balance of another relay', async () => {
    const { a, b } = await pair()
    const url = 'https://panel.example/balance'
    await b.providers().update(ID, { balanceSpec: { reader: 'custom', url, jsonPath: 'left' } })
    await point(a, 'https://api.deepseek.com/v2')
    await a.sync.sync()
    await b.sync.sync()
    expect(b.providers().get(ID)?.balanceSpec?.url).toBe(url)
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    expect(b.providers().get(ID)?.balanceSpec ?? null).toBeNull()
  })

  it('requires local confirmation when a peer moves the same key to a new address', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    expect(inUse(a)).toEqual([AT.a, null])
    await a.providers().setKey(ID, KEY.old)
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
    expect(inUse(a)).toEqual([AT.a, KEY.old])
    expect(inUse(b)).toEqual([AT.a, null])
    expect((await a.sync.sync()).pushed + (await b.sync.sync()).pushed).toBe(0)
    await b.providers().setKey(ID, KEY.old)
    expect(inUse(b)).toEqual([AT.a, KEY.old])
  })

  it.each([
    ['the key', 'secrets'],
    ['the address', 'optional'],
  ] as const)('keep the working pair when the upload of %s fails', async (_what, domain) => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    gateway.fault = (request) => (isPutOf(request, domain) ? { status: 503 } : null)
    const before = gateway.vault('acc').revision
    const failed = await a.sync.sync()
    gateway.fault = null
    expect(failed.status).toBe('error')
    expect(gateway.vault('acc').revision - before).toBe(domain === 'secrets' ? 1 : 0)
    for (let round = 0; round < 3; round++) {
      expect(await b.sync.sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
      expect(inUse(b)).toEqual([AT.old, KEY.old])
    }
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  async function failKeyUpload(gateway: FakeSyncGateway, a: TestHost) {
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    gateway.fault = (request) => (isPutOf(request, 'secrets') ? { status: 503 } : null)
    expect((await a.sync.sync()).status).toBe('error')
    gateway.fault = null
  }

  it('reports a missing provider key once through repeated failures until the pair arrives', async () => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    gateway.fault = (request) => (isPutOf(request, 'secrets') ? { status: 503 } : null)
    for (let round = 0; round < 4; round++) {
      expect((await a.sync.sync()).status).toBe('error')
      expect((await b.sync.sync()).status).toBe('ok')
      expect(inUse(b)).toEqual([AT.old, KEY.old])
      const summary = await b.sync.getStatus()
      expect(summary.unresolvedConflicts).toBe(0)
      expect(summary.issues).toEqual([
        expect.objectContaining({
          domain: 'optional',
          itemId: 'model-provider:deepseek',
          reason: 'awaiting_provider_key',
        }),
      ])
      expect(JSON.stringify(summary.issues)).not.toContain(KEY.old)
    }
    gateway.fault = null
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
    expect((await b.sync.getStatus()).issues).toEqual([])
  })

  it('keeps the working pair across a restart without delaying another provider', async () => {
    const { gateway, a, b } = await pair()
    // Let the preset fill in its other protocols before testing an unchanged restart.
    await b.restart()
    await b.sync.sync()
    await a.sync.sync()
    await a.providers().create({ id: 'second', name: 'Second', endpoints: { chat: AT.b } })
    await failKeyUpload(gateway, a)
    await b.sync.sync()
    expect(b.providers().get('second')?.name).toBe('Second')
    await b.providers().flushWritten()
    await b.restart()
    const again = manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
      enabledDomains: DOMAINS,
      optionalDomains: { ...OPTIONAL, sshBookmarks: false },
    })
    expect((await again.getStatus()).issues).toContainEqual(
      expect.objectContaining({ reason: 'awaiting_provider_key' }),
    )
    expect(await again.sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    expect(await uploadsOf(gateway, a)).toEqual(['secrets'])
    expect((await again.sync()).conflicts).toEqual([])
    expect(inUse(b)).toEqual([AT.a, KEY.a])
    expect((await again.sync()).pushed).toBe(0)
  })

  it('keeps the working pair while authorization for a new host is still uploading', async () => {
    const { gateway, a, b } = await pair()
    await reenterOldKeyAt(a, AT.a)
    let between: ReturnType<typeof inUse> | undefined
    gateway.before = async (request) => {
      if (!isPutOf(request, 'secrets')) return
      gateway.before = null
      await b.sync.sync()
      between = inUse(b)
    }
    await a.sync.sync()
    expect(between).toEqual([AT.old, KEY.old])
    await b.sync.sync()
    // The peer cannot authorize this computer's existing key at the new host.
    expect(inUse(b)).toEqual([AT.a, null])
    expect((await b.sync.getStatus()).issues).toEqual([])
    await b.providers().setKey(ID, KEY.old)
    expect(inUse(b)).toEqual([AT.a, KEY.old])
  })

  it('does not install the new address with a stale key on a computer joining mid-upload', async () => {
    const { gateway, a } = await pair()
    await failKeyUpload(gateway, a)
    const c = await host(gateway, 'dev-c', a, DOMAINS)
    await c.sync.sync()
    expect(c.providers().get(ID)).toBeNull()
    expect(c.providers().getSecretKey(ID)).toBeNull()
    await a.sync.sync()
    await c.sync.sync()
    expect(inUse(c)).toEqual([AT.a, KEY.a])
  })

  it('stops waiting for the new key when its owner clears it', async () => {
    const { gateway, a, b } = await pair()
    await failKeyUpload(gateway, a)
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    expect((await b.sync.getStatus()).issues).toContainEqual(
      expect.objectContaining({ reason: 'awaiting_provider_key' }),
    )
    await a.providers().clearKey(ID)
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    expect((await b.sync.getStatus()).issues).toEqual([])
  })

  // The previous release does not look at where a key may go, so the order matters to it.
  it('upload the key last, and only once its addresses are there', async () => {
    const { gateway, a, b } = await pair()
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    // Met in this order, the key is the first of the two that this computer knows.
    const c = await host(gateway, 'dev-c', b, DOMAINS)
    await c.sync.sync()
    await point(c, AT.a)
    await c.providers().setKey(ID, KEY.a)

    gateway.fault = (request) =>
      isPutOf(request, 'optional') ? { status: 413, error: 'item_too_large' } : null
    expect(await uploadsOf(gateway, c)).toEqual(['optional'])
    gateway.fault = null
    const read = vi.spyOn(c.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    expect(await uploadsOf(gateway, c)).not.toContain('secrets')
    read.mockRestore()
    expect(await uploadsOf(gateway, c)).toEqual(['optional', 'secrets'])
    await c.providers().remove(ID)
    expect((await c.sync.sync()).deleted).toBe(2)
  })

  it('wait for each other on a third computer', async () => {
    const { gateway, a, b } = await pair()
    const c = await host(gateway, 'dev-c', a, DOMAINS)
    await c.sync.sync()
    await b.providers().setKey(ID, KEY.b)
    let isArmed = true
    gateway.before = async ({ step, headers }) => {
      if (!isArmed || step !== 'put' || headers['x-sync-device-id'] !== 'dev-b') return
      isArmed = false
      await reenterOldKeyAt(a, AT.a)
      gateway.fault = (request) =>
        isPutOf(request, 'secrets') && request.headers['x-sync-device-id'] === 'dev-a'
          ? { status: 500 }
          : null
      await a.sync.sync()
      gateway.fault = null
    }
    await b.sync.sync()
    gateway.before = null
    await c.sync.sync()
    expect(inUse(c)).toEqual([AT.a, null])
    // Whoever has it in front of them settles it with a key of their own, and is not asked again.
    await c.providers().setKey(ID, KEY.a)
    expect((await c.sync.sync()).conflicts).toEqual([])
    expect(inUse(c)).toEqual([AT.a, KEY.a])
  })

  it('keeps local restrictions when the same key was given for other addresses elsewhere', async () => {
    const { gateway, a, b } = await pair()
    for (const computer of [a, b]) await computer.providers().setKey(ID, KEY.a)
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    let isArmed = true
    gateway.before = async ({ step, headers }) => {
      if (!isArmed || step !== 'put' || headers['x-sync-device-id'] !== 'dev-a') return
      isArmed = false
      await b.sync.sync()
    }
    await a.sync.sync()
    gateway.before = null
    for (const computer of [b, a, b]) await computer.sync.sync()
    expect(inUse(a)).toEqual([AT.a, KEY.a])
    expect(inUse(b)).toEqual([AT.a, null])
  })

  it('move on without a question while only the hosts of the key are left to upload', async () => {
    const { gateway, a, b } = await pair()
    await reenterOldKeyAt(a, AT.a)
    gateway.fault = (request) => (isPutOf(request, 'secrets') ? { status: 500 } : null)
    await a.sync.sync()
    gateway.fault = null
    b.sync.updateDomainConfig(['optional'], OPTIONAL)
    await b.sync.sync()
    await point(b, AT.b)
    await b.sync.sync()
    expect((await a.sync.sync()).conflicts).toEqual([])
    expect(inUse(a)).toEqual([AT.b, null])
  })

  it('take the key in use elsewhere once keys sync again', async () => {
    const { gateway, a, b } = await pair()
    await b.providers().setKey(ID, KEY.b)
    gateway.fault = (request) => (isPutOf(request, 'secrets') ? { status: 500 } : null)
    await b.sync.sync()
    b.sync.updateDomainConfig(['optional'], OPTIONAL)
    await reenterOldKeyAt(a, AT.a)
    await a.sync.sync()
    gateway.fault = null
    await b.sync.sync()
    b.sync.updateDomainConfig(DOMAINS, OPTIONAL)
    expect(await uploadsOf(gateway, b)).not.toContain('secrets')
    expect(inUse(b)).toEqual([AT.a, null])
    await a.sync.sync()
    for (const computer of [b, a, b]) {
      expect((await computer.sync.sync()).conflicts).toEqual([])
      expect(inUse(computer)).toEqual([AT.a, KEY.old])
    }
  })

  it('do not mix when both computers upload at once', async () => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await b.providers().setKey(ID, KEY.b)
    let isArmed = true
    gateway.before = async ({ step, headers }) => {
      if (!isArmed || step !== 'put' || headers['x-sync-device-id'] !== 'dev-b') return
      isArmed = false
      await a.sync.sync()
    }
    await b.sync.sync()
    gateway.before = null
    expect(isArmed).toBe(false)
    for (const computer of [a, b, a]) {
      await computer.sync.sync()
      expect(inUse(computer)).not.toEqual([AT.a, KEY.b])
    }
  })

  it('wait while one of the stores cannot be read', async () => {
    const { gateway, a, b } = await pair()
    await point(b, AT.b)
    await b.providers().setKey(ID, KEY.b)
    const providers = vi.spyOn(b.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    await b.sync.sync()
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.old, KEY.old])
    providers.mockRestore()
    await b.sync.sync()
    const keys = vi.spyOn(a.keys, 'isReadOnly').mockReturnValue(true)
    await a.sync.sync()
    keys.mockRestore()
    expect(inUse(a)).toEqual([AT.b, null])
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, KEY.b])

    await b.providers().setKey(ID, KEY.a)
    await b.sync.sync()
    const again = vi.spyOn(a.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, KEY.b])
    again.mockRestore()
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, KEY.a])

    // Where a key typed meanwhile may go is unknown until the provider can be read.
    const last = vi.spyOn(a.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    await a.providers().setKey(ID, KEY.old)
    expect(await uploadsOf(gateway, a)).toEqual([])
    last.mockRestore()
    expect(await uploadsOf(gateway, a)).toEqual(['secrets'])
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.b, KEY.old])
  })

  it('wait while the addresses here are unknown, also where only keys sync', async () => {
    const { a, b } = await pair()
    b.sync.updateDomainConfig(DOMAINS, { ...OPTIONAL, modelProviders: false })
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    const read = vi.spyOn(b.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    read.mockRestore()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.old, KEY.old])
    await point(b, AT.a)
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it('leave the old key out of use when the new one cannot be written', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    const write = vi.spyOn(b.keys, 'applySyncSecrets')
    write.mockRejectedValueOnce(new Error('full'))
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    // It also says nothing when the file became read-only.
    write.mockResolvedValueOnce()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, null])
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it('come back after the file was lost here, with the key only if it belongs to them', async () => {
    for (const [isKeyNew, domains, key] of [
      [false, DOMAINS, KEY.old],
      [true, DOMAINS, null],
      [false, ['optional'], null],
    ] as const) {
      const { b } = await pair()
      b.sync.updateDomainConfig([...domains], OPTIONAL)
      if (isKeyNew) {
        await point(b, AT.b)
        await b.providers().setKey(ID, KEY.b)
      }
      await b.providers().flushWritten()
      await rm(join(b.device.dir, 'state', 'providers.json'))
      await b.restart()
      await b.sync.sync()
      expect(inUse(b)).toEqual([AT.old, key])
    }
  })

  it('do not meet when the provider is added again and its key was still here', async () => {
    const { b } = await pair()
    await point(b, AT.b)
    await b.providers().flushWritten()
    await rm(join(b.device.dir, 'state', 'providers.json'))
    await b.restart()
    await addProvider(b)
    expect(inUse(b)).toEqual([AT.old, null])
  })

  it('both outlast a removal on one computer that the other one disagrees with', async () => {
    for (const remover of ['a', 'b'] as const) {
      const { a, b } = await pair()
      const [gone, kept] = remover === 'a' ? [a, b] : [b, a]
      await gone.providers().remove(ID)
      await reenterOldKeyAt(kept, AT.b)
      await a.sync.sync()
      await b.sync.sync()
      expect(await b.sync.listConflicts()).toHaveLength(2)
      await a.sync.sync()
      expect(inUse(kept)).toEqual([AT.b, KEY.old])
      const [conflict] = await b.sync.listConflicts()
      await b.sync.resolveConflict(conflict!.id, remover === 'a' ? 'local' : 'remote')
      for (const computer of [b, a, b]) await computer.sync.sync()
      for (const computer of [a, b]) expect(inUse(computer)).toEqual([AT.b, KEY.old])
    }
  })

  it('go together when the removal is chosen', async () => {
    const { a, b } = await pair()
    await a.providers().remove(ID)
    await point(b, AT.b)
    await a.sync.sync()
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(b)).toEqual([undefined, null])
  })

  it('are settled once, with a key that was typed after they were found', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await point(b, AT.b)
    await a.sync.sync()
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    await b.providers().setKey(ID, KEY.b)
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(b)).toEqual([AT.a, null])
    await expect(b.sync.resolveConflict(conflict!.id, 'local')).rejects.toThrow('settled')
    expect(inUse(b)).toEqual([AT.a, null])
  })

  it('cannot be settled while one half is unreadable', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.providers().setKey(ID, KEY.b)
    const read = vi.spyOn(b.providers(), 'listForSync').mockImplementation(() => {
      throw new Error('down')
    })
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    for (const side of ['remote', 'local'] as const) {
      await expect(b.sync.resolveConflict(conflict!.id, side)).rejects.toThrow('cannot be read')
    }
    read.mockRestore()
    // Its addresses were not read yet, so the chosen key waits for them.
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(b)).toEqual([AT.old, KEY.b])
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it('get the key in use elsewhere after the addresses alone were settled', async () => {
    const { a, b } = await pair()
    await b.providers().update(ID, { name: 'Renamed' })
    await b.sync.sync()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    const unreadable = vi.spyOn(a.keys, 'isReadOnly').mockReturnValue(true)
    await a.sync.sync()
    unreadable.mockRestore()
    const [conflict] = await a.sync.listConflicts()
    await a.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(a)).toEqual([AT.old, null])
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.old, KEY.old])
  })

  async function keyConflict() {
    const { gateway, a, b } = await pair()
    await a.providers().setKey(ID, KEY.a)
    await b.providers().setKey(ID, KEY.b)
    await a.sync.sync()
    await b.sync.sync()
    const conflicts = await b.sync.listConflicts()
    expect(conflicts.map((c) => c.domain)).toEqual(['secrets'])
    return { gateway, a, b, id: conflicts[0]!.id }
  }

  it('leaves no orphan from a key conflict after removing the provider', async () => {
    const { a, b, id } = await keyConflict()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await b.providers().remove(ID)
    await b.sync.resolveConflict(id, 'local')
    for (const computer of [b, a, b]) await computer.sync.sync()
    expect(b.providers().get(ID)).toBeNull()
    expect(b.keys.contentsForHost().providerKeys?.[ID] === undefined).toBe(true)
  })

  it('keeps a removed provider without a key after a cursor reset', async () => {
    const { a, b, id } = await keyConflict()
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await b.providers().remove(ID)
    await b.sync.resolveConflict(id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    b.sync.updateDomainConfig([...DOMAINS, 'memory'], OPTIONAL)
    await b.sync.sync()
    expect(b.keys.contentsForHost().providerKeys?.[ID] === undefined).toBe(true)
  })

  it('explains the key conflict after clearing the local key', async () => {
    const { gateway, b, id } = await keyConflict()
    await b.providers().clearKey(ID)
    const sync = service({ ...b.device, adapter: b.adapter }, gateway, { id: 'acc' })
    try {
      const { conflicts } = await sync.getState()
      expect(conflicts[0]?.mayUseRemoteKey).toBe(true)
    } finally {
      sync.stop()
    }
    await b.sync.resolveConflict(id, 'local')
    expect(b.providers().getSecretKey(ID) === KEY.a).toBe(true)
  })

  async function restartAfterLockedSave(b: TestHost, gateway: FakeSyncGateway) {
    const locked = vi.spyOn(b.device.keys, 'loadKey').mockRejectedValue(new Error('locked'))
    // Enabling another domain to trigger a save would also reset the cursor.
    const store = b.sync as unknown as { saveState(): Promise<void> }
    await store.saveState()
    const state = await readFile(join(b.device.dir, 'sync', 'acc', 'state.json'), 'utf8')
    expect(state.includes('encryptedValues')).toBe(false)
    locked.mockRestore()
    return manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
      enabledDomains: DOMAINS,
      optionalDomains: { ...OPTIONAL, sshBookmarks: false },
    })
  }

  it('reads the key again after a locked save and a local clear', async () => {
    const { gateway, b, id } = await keyConflict()
    const again = await restartAfterLockedSave(b, gateway)
    await b.providers().clearKey(ID)
    await again.resolveConflict(id, 'local')
    await again.sync()
    expect(b.providers().getSecretKey(ID) === KEY.a).toBe(true)
    expect(await again.listConflicts()).toHaveLength(0)
  })

  it('recovers the remote environment after a locked save and local removal', async () => {
    const { gateway, a, b } = await pair()
    await a.keys.setAgentEnv('codex', 'EXAMPLE', KEY.a)
    await b.keys.setAgentEnv('codex', 'EXAMPLE', KEY.b)
    await a.sync.sync()
    await b.sync.sync()
    const [conflict] = await b.sync.listConflicts()
    expect(conflict?.itemId).toBe('agent-env:codex')
    const again = await restartAfterLockedSave(b, gateway)
    await b.keys.setAgentEnv('codex', 'EXAMPLE', null)
    await again.sync()
    await again.resolveConflict(conflict!.id, 'remote')
    expect(b.keys.contentsForHost().agentEnv.codex?.EXAMPLE === KEY.a).toBe(true)
  })

  it('do not lose the key to a conflict that was saved while the keychain was locked', async () => {
    const { gateway, a, b } = await pair()
    await a.providers().setKey(ID, KEY.a)
    await b.providers().setKey(ID, KEY.b)
    await a.sync.sync()
    await b.sync.sync()
    const again = await restartAfterLockedSave(b, gateway)
    const [conflict] = await again.listConflicts()
    await expect(again.resolveConflict(conflict!.id, 'remote')).rejects.toThrow('cannot be read')
    expect(inUse(b)).toEqual([AT.old, KEY.b])
    await again.resolveConflict(conflict!.id, 'local')
    await again.sync()
    await a.sync.sync()
    expect([inUse(a), inUse(b)]).toEqual([
      [AT.old, KEY.b],
      [AT.old, KEY.b],
    ])
  })

  it('part when a backup brings back the address alone', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await b.sync.sync()
    const [backup] = await b.sync.listBackups()
    await b.sync.rollback(backup!.id)
    expect(inUse(b)).toEqual([AT.old, null])
  })

  it('distinguishes unused credentials from keys needed by a local server', async () => {
    const { a, b } = await pair()
    await a.providers().update(ID, {
      endpoints: { chat: 'http://127.0.0.1:1234/v1' },
      authKind: 'none',
    })
    a.sync.updateDomainConfig(['optional'], OPTIONAL)
    await a.sync.sync()
    await b.sync.sync()
    const local = b.providers().get(ID)!
    expect(local.key.held).toBe(true)
    expect(needsHeldKey(local)).toBe(false)
    expect(needsHeldKey({ ...local, authKind: 'bearer' })).toBe(true)
  })

  it('keeps held query credentials local across synced moves and restarts', async () => {
    const { a, b } = await pair()
    const move = async (chat: string) => {
      await point(a, chat)
      await a.sync.sync()
      await b.sync.sync()
      expect(b.providers().get(ID)?.endpoints.chat === chat).toBe(true)
    }
    const original = AT.old + '?key=fixture-local-old'
    const second = AT.a + '?key=fixture-local-a'
    await point(b, original)
    await move(AT.a)
    await point(b, second)
    await move(AT.b)
    await b.restart()
    expect(JSON.stringify(await b.adapter.readLocalInput()).includes('fixture-local-')).toBe(false)
    expect(b.keys.contentsForHost().providerKeys?.[ID] === KEY.old).toBe(true)
    for (const [chat, expected] of [
      [AT.old, original],
      [AT.a, second],
    ] as const) {
      await move(chat)
      expect(b.providers().getForHost(ID)?.endpoints.chat === expected).toBe(true)
      expect(a.providers().getForHost(ID)?.endpoints.chat === chat).toBe(true)
    }
  })

  it('reports unused credentials in headers without sharing their values', async () => {
    const { a, b } = await pair(['optional'])
    await b.providers().update(ID, { headers: { 'X-Api-Key': KEY.b } })
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    await b.restart()
    const provider = b.providers().get(ID)!
    expect(provider.key.headersHeld).toBe(true)
    expect(provider.key.held).toBeUndefined()
    expect(JSON.stringify(provider).includes(KEY.b)).toBe(false)
    await b.providers().update(ID, { headers: { 'x-api-key': KEY.a } })
    expect(b.providers().get(ID)?.key.headersHeld).toBeUndefined()
  })

  it('leave a key in a header behind as well', async () => {
    const { a, b } = await pair()
    const headers = { 'X-Api-Key': KEY.old, 'X-Team': 'blue', Accept: 'application/json' }
    await b.providers().update(ID, { headers })
    await b.sync.sync()
    await a.sync.sync()
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    await b.restart()
    expect(b.providers().get(ID)?.headers).toEqual({ Accept: 'application/json' })
    for (const [of, from] of [
      [a, AT.old],
      [a, AT.a],
      [b, AT.old],
    ] as const) {
      await point(of, from)
      await of.sync.sync()
      await b.sync.sync()
      const isBack = from === AT.old
      expect(b.providers().getForHost(ID)?.headers).toEqual(
        isBack ? headers : { Accept: 'application/json' },
      )
    }
  })

  it.each(['both', 'key'] as const)(
    'masks provider names in the title and preview of an older conflict (%s)',
    async (half) => {
      const { gateway, b } = await (half === 'both' ? conflictPair() : keyConflict())
      // An earlier version saved the original name even when the key was stored separately.
      const file = join(b.device.dir, 'sync', 'acc', 'state.json')
      const state = JSON.parse(await readFile(file, 'utf8'))
      const name = 'Relay ' + KEY.b
      state.issues = [
        { domain: 'optional', itemId: 'model-provider:' + ID, title: name, reason: 'invalid' },
      ]
      for (const conflict of state.conflicts) {
        if (conflict.domain === 'optional') conflict.localValue.name = name
      }
      for (const entry of Object.values(state.items) as {
        record: { itemId: string; value: { name: string } }
      }[]) {
        if (entry.record.itemId === 'model-provider:' + ID) entry.record.value.name = name
      }
      await writeFile(file, JSON.stringify(state))
      const sync = service({ ...b.device, adapter: b.adapter }, gateway, { id: 'acc' })
      try {
        const { conflicts, issues } = await sync.getState()
        expect(conflicts).toHaveLength(1)
        const { title, localPreview } = conflicts[0]!
        expect(JSON.parse(localPreview).name).toBe('Relay ••••2222')
        expect(title).toBe(JSON.parse(localPreview).name)
        expect(issues?.[0]?.title).toBe(title)
        expect(JSON.stringify(conflicts)).not.toContain(KEY.b)
      } finally {
        sync.stop()
      }
    },
  )

  it('masks an opaque key in older provider names after restart without a key conflict', async () => {
    const { gateway, a, b } = await pair()
    await a.providers().setKey(ID, 'opaque-key')
    await a.sync.sync()
    await b.sync.sync()
    await a.providers().update(ID, { name: 'Other' })
    await b.providers().update(ID, { name: 'Relay' })
    await a.sync.sync()
    await b.sync.sync()
    const file = join(b.device.dir, 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(file, 'utf8'))
    state.conflicts[0].localValue.name = 'Relay opaque-key'
    const remote = state.conflicts[0].remoteValue
    remote.headers = { 'X-Team': 'private-team' }
    remote.endpoints.chat = 'https://relay.example/v1?key=private-query'
    remote.name = 'Other private-team private-query'
    await writeFile(file, JSON.stringify(state))

    const sync = service({ ...b.device, adapter: b.adapter }, gateway, { id: 'acc' })
    try {
      const { conflicts } = await sync.getState()
      expect(conflicts[0]?.title).toBe('Relay ••••')
      expect(JSON.parse(conflicts[0]!.localPreview).name).toBe('Relay ••••')
      expect(JSON.parse(conflicts[0]!.remotePreview).name).toBe('Other •••• ••••')
      expect(JSON.stringify(conflicts)).not.toContain('private-')
      expect(JSON.stringify(conflicts)).not.toContain('opaque-key')
    } finally {
      sync.stop()
    }
  })

  it('are one conflict without any key in plain text', async () => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await point(b, AT.b)
    await b.providers().setKey(ID, KEY.b)
    await b.sync.sync()

    const session = { id: 'acc' }
    const sync = service({ ...b.device, adapter: b.adapter }, gateway, session)
    const { conflicts } = await sync.getState()
    expect(conflicts).toHaveLength(1)
    const [{ title, localPreview, remotePreview }] = conflicts as [ConfigSyncConflictItem]
    expect(title).toBe('DeepSeek')
    expect(JSON.parse(localPreview)).toMatchObject({
      endpoints: { chat: AT.b },
      apiKey: '••••2222',
    })
    expect(JSON.parse(remotePreview)).toMatchObject({
      endpoints: { chat: AT.a },
      apiKey: '••••1111',
    })
    expect(JSON.stringify(conflicts)).not.toContain('sk-fake')
    sync.stop()
  })
})

it('shows no kept secret in a preview', () => {
  const secret = 'fake-secret-value-9876'
  for (const value of [
    { kind: 'provider_key', providerId: 'x', apiKey: secret },
    { kind: 'mcp_values', serverId: 'x', values: { Authorization: secret } },
    { kind: 'mcp_oauth', serverId: 'x', state: JSON.stringify({ token: secret }) },
    { kind: 'agent_env', agentId: 'x', env: { ANYTHING: secret } },
    { kind: 'bot_webhook_secret', entryId: 'x', secret },
    { kind: 'ssh_secret', credentialId: 'x', secret: { type: 'password', password: secret } },
    { kind: 'ssh_secret', credentialId: 'x', secret: { privateKey: `-----\n${secret}\n-----` } },
    { kind: 'cloudflare_token', apiToken: secret },
  ]) {
    const preview = conflictPreview('secrets', value)
    expect(preview).toContain('••••')
    expect(preview).not.toContain('secret-value')
  }
  const server = { name: 'Files', env: { API_KEY: secret }, url: 'https://files.example' }
  expect(conflictPreview('mcp', server)).not.toContain('secret-value')
  expect(conflictPreview('mcp', server)).toContain('https://files.example')
  expect(conflictPreview('memory', { content: 'Notes' })).toBe('Notes')
  for (const value of [
    { kind: 'agent_env', agentId: 'x', env: { kind: secret, relayId: secret } },
    { kind: 'ssh_secret', credentialId: 'x', secret: { password: 'a-long-enough-password' } },
    { kind: 'provider_key', providerId: 'x', apiKey: 'short-key' },
  ]) {
    expect(conflictPreview('secrets', value)).not.toMatch(/value|enough|short/)
  }
})

it('shows no key inside a text in a preview', () => {
  const shown = (content: string) => conflictPreview('optional', { content })
  const key = 'sk-fake-relay-key-0123456789'
  for (const [text, masked] of [
    [`Bearer authentication is used, with ${key} as the key.`, '••••6789'],
    [`OPENAI_API_KEY=${key} codex`, '••••6789'],
    [`Use "${key}" or (${key}).`, '••••6789'],
    [`{"apiKey":"0123456789"}`, '••••'],
    [`https://relay.example/v1?key=0123456789&page=2`, '••••'],
    [`https://me:0123456789@relay.example/v1`, '••••'],
    [`Authorization: Bearer 0123456789`, '••••'],
    [`--token=0123456789 --password '0123456789' password: 0123456789`, '••••'],
    [`x\n-----BEGIN PRIVATE KEY-----\n0123456789\n-----END PRIVATE KEY-----\ny`, '••••'],
  ] as const) {
    const left = text.replace(/-----BEGIN[^]*KEY-----/, '0123456789')
    expect(shown(text)).toBe(left.replaceAll(key, masked).replaceAll('0123456789', masked))
  }
  const token = 'Zx9Qw8Er7Ty6Ui5Oa'
  for (const text of [
    `Authorization: Bearer 12|${token}`,
    `curl -H "Authorization: BEARER ${token}"`,
    `Authorization: Token ${token}`,
    `Bearer team:${token}`,
    `SECRET_KEY=${token}`,
    `STRIPE_KEY: ${token}`,
    `https://me:p@ss${token}@relay.example/v1`,
    `x-api-key ${token}`,
    `(--token ${token})`,
    `password: true-${token}`,
  ]) {
    expect(shown(text)).not.toContain(token)
  }
  expect(shown('Authorization: QwErTyUiOpAsDfGhJkLz used here')).toBe('Authorization: •••• here')
  for (const ordinary of [
    'A basic 3-step plan for bearer authentication; max tokens: 4000.',
    'Basic JavaScript, public-key cryptography and per-token pricing.',
    'const token = await next(); if (token === undefined) return',
    'hf_hub_download and npm_config_registry',
  ]) {
    expect(shown(ordinary)).toBe(ordinary)
  }
})

it.each(['LongAuthScheme ', 'Bearer\n', 'Bearer\r\n  ', 'Custom-Auth.v2 '])(
  'hides the value after a long authorization scheme or line break (%s)',
  (scheme) => {
    const token = 'example1234567890'
    const content = 'Authorization: ' + scheme + token
    expect(conflictPreview('optional', { content }).includes(token)).toBe(false)
  },
)

it.each(['LongAuthScheme', 'SAML', 'Bearer'])('masks short credentials with %s', (scheme) => {
  const value = 'fake'
  const content = 'Authorization: ' + scheme + ' ' + value
  expect(conflictPreview('optional', { content }).includes(value)).toBe(false)
})

it('masks a long text of blanks without a wait', () => {
  for (const start of ['', 'Bearer ', '--key ', 'token=', 'Authorization: ']) {
    for (const blank of [' ', '\n']) {
      const from = performance.now()
      conflictPreview('optional', { content: start + blank.repeat(50_000) })
      expect(performance.now() - from).toBeLessThan(1_000)
    }
  }
})
