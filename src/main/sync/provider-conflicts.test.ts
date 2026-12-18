// What two computers may disagree on about a model provider, and what they settle on their own.

import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderModel } from '@shared/providers'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
import { hostPair, type TestHost } from './test-hosts'

afterEach(removeDevices)

const ID = 'deepseek'
const PRO = 'deepseek-v4-pro'
const OFFICIAL = { chat: 'https://api.deepseek.com/v1' }

async function addProvider(of: TestHost, models?: ProviderModel[]): Promise<void> {
  await of.providers().create({ name: 'DeepSeek', presetId: ID, endpoints: OFFICIAL, models })
}

/** Changes a stored model as a start or a listing does, or as its user does with `userModified`. */
async function changeModel(of: TestHost, change: Partial<ProviderModel>): Promise<void> {
  const { models } = of.providers().get(ID)!
  const next = models.map((model) => (model.id === PRO ? { ...model, ...change } : model))
  await of.providers().update(ID, { models: next })
}

const proOf = (of: TestHost): ProviderModel | undefined =>
  of
    .providers()
    .get(ID)
    ?.models.find(({ id }) => id === PRO)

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

  await changeModel(b, { userModified: undefined })
  await b.sync.sync()
  expect(await b.sync.listConflicts()).toEqual([])
  await b.providers().update(ID, { name: 'Renamed' })
  await b.sync.sync()
  await a.sync.sync()
  expect(a.providers().get(ID)?.name).toBe('Renamed')
})
