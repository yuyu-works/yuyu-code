import { afterEach, expect, it } from 'vitest'
import type { ProviderModel } from '@shared/providers'
import { ProviderLibrary, type StoredProvider } from '../../agent-host/providers/library'
import {
  sanitizeModelProviderStructure,
  type PortableModelProviderItem,
  type PortableProviderModel,
} from './provider'
import { device, removeDevices } from './test-devices'

afterEach(removeDevices)

// Every stored field needs a decision, including optional fields that no fixture sets.
type SyncPolicy<Stored, Portable> = {
  [K in keyof Stored]-?: (K extends keyof Portable ? 'sync' : never) | 'derive' | 'reset' | 'local'
}

const providerFields = {
  id: 'sync',
  name: 'sync',
  icon: 'sync',
  kind: 'derive', // providerKind and loopback endpoints.
  presetId: 'sync',
  routeId: 'derive', // Use the sent route or infer it from the preset and endpoints.
  endpointsModified: 'derive', // Earlier clients omit the mark on a user's addresses.
  presetEndpoints: 'derive',
  followPresetUpdates: 'sync',
  endpoints: 'sync',
  authKind: 'sync',
  headers: 'sync', // Only portable headers travel with the structure.
  held: 'derive',
  hasHeldQueries: 'derive',
  waitingForKey: 'local', // Only this key store knows whether it is waiting.
  vendorOrigins: 'derive',
  currency: 'sync',
  balanceSpec: 'derive',
  balance: 'reset',
  quotaSpec: 'reset', // Drop a custom URL only if the new endpoints no longer allow it.
  budget: 'sync',
  status: 'reset',
  models: 'derive', // Merge the portable rows below with this computer's edit marks.
  removedModels: 'reset',
  foundModels: 'derive',
  modelsPicked: 'sync', // Once picked, an older client omitting the mark cannot undo it.
  disabled: 'local', // This computer decides whether to offer the provider.
  newModels: 'local', // This computer chooses how to offer later discoveries.
  createdAt: 'local', // Each installation records when it first stored the provider.
  updatedAt: 'derive',
} satisfies SyncPolicy<StoredProvider, PortableModelProviderItem>

const modelFields = {
  id: 'sync',
  name: 'sync',
  contextWindow: 'sync',
  contextFilled: 'derive',
  codexKeepsWindow: 'derive',
  maxOutputTokens: 'sync',
  reasoning: 'sync',
  reasoningLevels: 'sync',
  protocols: 'sync',
  price: 'sync',
  priceCleared: 'sync',
  enabled: 'sync',
  recommended: 'sync',
  source: 'sync',
  isNew: 'reset',
  newSince: 'reset',
  missingUpstream: 'reset',
  missingSince: 'reset',
  userModified: 'derive',
  onlyTicked: 'derive',
  edits: 'derive',
  makerFacts: 'derive', // Added to the host view from public data.
  reported: 'reset',
} satisfies SyncPolicy<StoredProvider['models'][number], PortableProviderModel>

function synced(fields: Record<string, string>, value: object) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields[key] === 'sync'))
}

const id = 'relay'
const old = { chat: 'https://first.example/v1' }
const next = { chat: 'https://second.example/v1' }
const chosen: ProviderModel = {
  id: 'chosen',
  name: 'Mine',
  contextWindow: 4096,
  maxOutputTokens: 512,
  reasoning: true,
  protocols: ['chat'],
  recommended: true,
  enabled: true,
  price: null,
  source: 'synced',
  userModified: true,
  edits: { name: true },
}

async function open(dir: string) {
  const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {} })
  await library.load()
  return library
}

it('round trips the fields marked for sync at both levels', async () => {
  const source = await open((await device()).dir)
  const target = await open((await device()).dir)
  const provider = await source.create({
    id,
    name: 'Relay',
    endpoints: next,
    headers: { Accept: 'application/json' },
    currency: 'USD',
    budget: { monthlyAmount: 10, currency: 'USD' },
    modelsPicked: true,
    models: [chosen],
  })
  const sent = sanitizeModelProviderStructure(provider)
  await target.syncUpsertStructure(sent)
  const received = target.get(id)
  if (!received?.models[0]) throw new Error('Missing synced model')
  expect(synced(providerFields, received)).toEqual(synced(providerFields, provider))
  expect(synced(modelFields, received.models[0])).toEqual(synced(modelFields, chosen))
})

async function changeAddress() {
  const a = await open((await device()).dir)
  const { dir } = await device()
  const b = await open(dir)
  const initial = { id, name: 'Relay', endpoints: old }
  await a.create({ ...initial, models: [chosen] })
  const quotaSpec = { mode: 'kettu-v1' as const, url: 'https://first.example/quotas' }
  const here = await b.create({
    ...initial,
    quotaSpec,
    balanceSpec: { reader: 'custom', url: 'https://first.example/balance', jsonPath: 'amount' },
    newModels: 'none',
    models: [
      { ...chosen, reported: { name: 'First' } },
      {
        id: 'found',
        source: 'synced',
        enabled: true,
        contextWindow: null,
        price: null,
        isNew: true,
      },
    ],
  })
  await b.update(id, { disabled: true })
  const send = async (endpoints: typeof old) => {
    const provider = await a.update(id, { endpoints })
    const item = sanitizeModelProviderStructure(provider)
    expect((await b.syncUpsertStructure(item)).status).toBe('updated')
  }
  await send(old)
  expect(b.get(id)?.quotaSpec).toEqual(quotaSpec)
  expect(b.get(id)?.models.map((model) => model.id)).toContain('found')
  expect(b.get(id)?.models.find((model) => model.id === chosen.id)?.reported).toEqual({
    name: 'First',
  })
  await send(next)
  const reopened = await open(dir)
  const result = reopened.get(id)
  if (!result) throw new Error('Missing synced provider')
  expect(result).toMatchObject({
    endpoints: next,
    balanceSpec: null,
    createdAt: here.createdAt,
    disabled: true,
    newModels: 'none',
  })
  return result
}

it('keeps a custom quota URL when sync adds a same-origin endpoint', async () => {
  const { dir } = await device()
  const library = await open(dir)
  const quotaSpec = { mode: 'kettu-v1' as const, url: 'https://first.example/quotas' }
  const provider = await library.create({ id, name: 'Relay', endpoints: old, quotaSpec })
  const item = sanitizeModelProviderStructure(provider)
  const endpoints = { ...old, responses: old.chat }
  await library.syncUpsertStructure({ ...item, endpoints })
  const received = (await open(dir)).get(id)
  expect(received?.endpoints).toEqual(endpoints)
  expect(received?.quotaSpec).toEqual(quotaSpec)
})

it('resets the quota URL when another computer changes the provider address', async () => {
  expect((await changeAddress()).quotaSpec).toBeNull()
})

it.each(['off', 'auto'] as const)('keeps quota mode %s on address change', async (mode) => {
  const library = await open((await device()).dir)
  const provider = await library.create({ name: 'Relay', endpoints: old, quotaSpec: { mode } })
  const item = sanitizeModelProviderStructure(provider)
  await library.syncUpsertStructure({ ...item, endpoints: next })
  expect(library.get(provider.id)?.quotaSpec).toEqual({ mode })
})

it('leaves discoveries from the old address out of the new catalog', async () => {
  expect((await changeAddress()).models.map((model) => model.id)).toEqual(['chosen'])
})

it('derives the edit marks without keeping what the previous address reported', async () => {
  const model = (await changeAddress()).models.find((item) => item.id === chosen.id)
  expect(model).toMatchObject({ name: 'Mine', userModified: true, edits: { name: true } })
  expect(model?.reported).toBeUndefined()
})

it('keeps a model an older peer omitted without the old listing flags', async () => {
  const library = await open((await device()).dir)
  const provider = await library.create({
    name: 'Relay',
    endpoints: old,
    models: [{ ...chosen, isNew: true, newSince: 1, missingUpstream: true, missingSince: 2 }],
  })
  const item = sanitizeModelProviderStructure(provider)
  delete item.modelEdits
  await library.syncUpsertStructure({ ...item, endpoints: next, models: [] })
  expect(library.get(provider.id)?.models).toEqual([chosen])
})
