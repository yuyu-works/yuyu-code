// What two computers may disagree on about a model provider, and what they settle on their own.

import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncConflictItem, ConfigSyncDomain } from '@shared/config-sync'
import type { ProviderModel } from '@shared/providers'
import { FakeSyncGateway, type GatewayRequest } from './fake-gateway'
import { conflictPreview } from './provider-pairs'
import { manager, removeDevices, service } from './test-devices'
import { host, hostPair, type TestHost } from './test-hosts'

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

  await changeModel(b, { userModified: undefined })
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
  async function pair(domains = DOMAINS) {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, domains)
    const b = await host(gateway, 'dev-b', a, domains)
    await addProvider(a)
    await a.providers().setKey(ID, KEY.old)
    await a.sync.sync()
    await b.sync.sync()
    if (domains === DOMAINS) expect(inUse(b)).toEqual([AT.old, KEY.old])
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

  /** The address with the key that goes there. */
  const inUse = (of: TestHost) => [
    of.providers().get(ID)?.endpoints.chat,
    of.providers().getSecretKey(ID),
  ]

  it('are settled together when both were changed on both computers', async () => {
    for (const [choice, address, key] of [
      ['remote', AT.a, KEY.a],
      ['local', AT.b, KEY.b],
    ] as const) {
      const { a, b } = await pair()
      for (const [of, name] of [
        [a, 'a'],
        [b, 'b'],
      ] as const) {
        await point(of, AT[name])
        await of.providers().setKey(ID, KEY[name])
      }
      await a.sync.sync()
      await b.sync.sync()
      const conflicts = await b.sync.listConflicts()
      expect(conflicts).toHaveLength(2)

      // Whichever of the two is asked for, the other one follows.
      const asked = conflicts.find(({ domain }) => domain === 'secrets')!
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
    ['the address', async (of: TestHost) => point(of, AT.b), [AT.b, KEY.old]],
  ] as const)('wait for the user when only %s was changed here', async (_name, change, mine) => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    await a.sync.sync()
    await change(b)
    const uploads = gateway.live('acc').length
    for (let round = 0; round < 2; round++) {
      await b.sync.sync()
      expect(inUse(b)).toEqual(mine)
      expect(await b.sync.listConflicts()).toHaveLength(2)
    }
    expect(gateway.live('acc')).toHaveLength(uploads)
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
    await point(addressOn, AT.a)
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
    expect(inUse(b)).toEqual([AT.b, KEY.old])
    await b.sync.sync()
    await a.sync.sync()
    expect(inUse(a)).toEqual([AT.b, null])
    await a.providers().setKey(ID, KEY.a)
    expect(inUse(a)).toEqual([AT.b, KEY.a])
  })

  it('both move when the user of one computer takes the key to a new address', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
    expect(inUse(b)).toEqual([AT.a, KEY.old])
    expect((await a.sync.sync()).pushed + (await b.sync.sync()).pushed).toBe(0)
  })

  it.each([
    ['the key', 'secrets'],
    ['the address', 'optional'],
  ] as const)('reach the other computer together though %s was refused', async (_what, domain) => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.providers().setKey(ID, KEY.a)
    gateway.fault = (request) => (isPutOf(request, domain) ? { status: 500 } : null)
    await a.sync.sync()
    gateway.fault = null
    for (let round = 0; round < 3; round++) {
      await b.sync.sync()
      expect(inUse(b)).not.toContain(KEY.a)
      expect(inUse(b)).not.toEqual([AT.a, KEY.old])
    }
    await a.sync.sync()
    await b.sync.sync()
    expect(inUse(b)).toEqual([AT.a, KEY.a])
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
      await point(a, AT.a)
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

  it('agree after the same key was given for other addresses elsewhere', async () => {
    const { gateway, a, b } = await pair()
    for (const computer of [a, b]) await computer.providers().setKey(ID, KEY.a)
    await point(a, AT.a)
    let isArmed = true
    gateway.before = async ({ step, headers }) => {
      if (!isArmed || step !== 'put' || headers['x-sync-device-id'] !== 'dev-a') return
      isArmed = false
      await b.sync.sync()
    }
    await a.sync.sync()
    gateway.before = null
    for (const computer of [b, a, b]) await computer.sync.sync()
    for (const computer of [a, b]) expect(inUse(computer)).toEqual([AT.a, KEY.a])
  })

  it('move on without a question while only the hosts of the key are left to upload', async () => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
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
    await point(a, AT.a)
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
      await point(kept, AT.b)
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
    for (const readable of [false, true]) {
      if (readable) read.mockRestore()
      await expect(b.sync.resolveConflict(conflict!.id, 'remote')).rejects.toThrow()
      expect(inUse(b)).toEqual([AT.old, KEY.b])
    }
    await b.sync.sync()
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(inUse(b)).toEqual([AT.a, KEY.a])
  })

  it('do not lose the key to a conflict that was saved while the keychain was locked', async () => {
    const { gateway, a, b } = await pair()
    await a.providers().setKey(ID, KEY.a)
    await b.providers().setKey(ID, KEY.b)
    await a.sync.sync()
    await b.sync.sync()
    const locked = vi.spyOn(b.device.keys, 'loadKey').mockRejectedValue(new Error('locked'))
    b.sync.updateDomainConfig([...DOMAINS, 'memory'], OPTIONAL)
    await vi.waitFor(async () => {
      const state = await readFile(join(b.device.dir, 'sync', 'acc', 'state.json'), 'utf8')
      expect(state).not.toContain('encryptedValues')
    })
    locked.mockRestore()
    const again = manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
      enabledDomains: DOMAINS,
      optionalDomains: OPTIONAL,
    })
    const [conflict] = await again.listConflicts()
    await expect(again.resolveConflict(conflict!.id, 'remote')).rejects.toThrow('cannot be read')
    expect(inUse(b)).toEqual([AT.old, KEY.b])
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

  it('leave a key in a header behind as well', async () => {
    const { a, b } = await pair()
    const headers = { 'X-Api-Key': KEY.old, 'X-Team': 'blue' }
    await b.providers().update(ID, { headers })
    await b.sync.sync()
    await a.sync.sync()
    await point(a, AT.a)
    await a.sync.sync()
    await b.sync.sync()
    await b.restart()
    expect(b.providers().get(ID)?.headers).toEqual({ 'X-Team': 'blue' })
    await point(a, AT.old)
    await a.sync.sync()
    await b.sync.sync()
    expect(b.providers().get(ID)?.headers).toEqual(headers)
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
  const text = 'Bearer authentication is used, with sk-fake-relay-key-0123456789 as the key.'
  expect(conflictPreview('memory', { content: text })).toBe(
    'Bearer authentication is used, with ••••6789 as the key.',
  )
})
