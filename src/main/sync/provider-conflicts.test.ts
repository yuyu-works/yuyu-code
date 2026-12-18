// What two computers may disagree on about a model provider, and what they settle on their own.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncConflictItem, ConfigSyncDomain } from '@shared/config-sync'
import type { ProviderModel } from '@shared/providers'
import { FakeSyncGateway } from './fake-gateway'
import { conflictPreview } from './provider-pairs'
import { removeDevices, service } from './test-devices'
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

describe('the addresses and the key of one provider', () => {
  const DOMAINS: ConfigSyncDomain[] = ['optional', 'secrets']
  const KEY = { old: 'sk-fake-official-0000', a: 'sk-fake-relay-a-1111', b: 'sk-fake-relay-b-2222' }
  const AT = { old: OFFICIAL.chat, a: 'https://a.example/v1', b: 'https://b.example/v1' }

  /** Two computers that have the official service in common. */
  async function pair() {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, DOMAINS)
    const b = await host(gateway, 'dev-b', a, DOMAINS)
    await addProvider(a)
    await a.keys.setProviderKey(ID, KEY.old)
    await a.sync.sync()
    await b.sync.sync()
    expect(await stored(b)).toEqual([AT.old, KEY.old])
    return { gateway, a, b }
  }

  const point = (of: TestHost, chat: string) => of.providers().update(ID, { endpoints: { chat } })

  const stored = async (of: TestHost) => [
    of.providers().get(ID)?.endpoints.chat,
    of.keys.contentsForHost().providerKeys?.[ID],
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
        await of.keys.setProviderKey(ID, KEY[name])
      }
      await a.sync.sync()
      await b.sync.sync()
      const conflicts = await b.sync.listConflicts()
      expect(conflicts).toHaveLength(2)

      // Whichever of the two is asked for, the other one follows.
      const asked = conflicts.find(({ domain }) => domain === 'secrets')!
      await b.sync.resolveConflict(asked.id, choice)
      expect(await b.sync.listConflicts()).toEqual([])
      expect(await stored(b)).toEqual([address, key])
      await b.sync.sync()
      await a.sync.sync()
      expect(await stored(a)).toEqual([address, key])
    }
  })

  it.each([
    ['the key', async (of: TestHost) => of.keys.setProviderKey(ID, KEY.b), [AT.old, KEY.b]],
    ['the address', async (of: TestHost) => point(of, AT.b), [AT.b, KEY.old]],
  ] as const)('wait for the user when only %s was changed here', async (_name, change, mine) => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.keys.setProviderKey(ID, KEY.a)
    await a.sync.sync()
    await change(b)
    const uploads = gateway.live('acc').length
    for (let round = 0; round < 2; round++) {
      await b.sync.sync()
      expect(await stored(b)).toEqual(mine)
      expect(await b.sync.listConflicts()).toHaveLength(2)
    }
    expect(gateway.live('acc')).toHaveLength(uploads)
    await a.sync.sync()
    expect(await stored(a)).toEqual([AT.a, KEY.a])

    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'remote')
    expect(await stored(b)).toEqual([AT.a, KEY.a])
  })

  it.each([
    ['an address', 'a key', false],
    ['a key', 'an address', true],
  ])('wait for the user when %s changed there and %s here', async (_there, _here, isKeyThere) => {
    const { a, b } = await pair()
    const [addressOn, keyOn] = isKeyThere ? [b, a] : [a, b]
    await point(addressOn, AT.a)
    await keyOn.keys.setProviderKey(ID, KEY.b)
    await a.sync.sync()
    const mine = await stored(b)
    await b.sync.sync()
    expect(await stored(b)).toEqual(mine)
    expect(await b.sync.listConflicts()).toHaveLength(2)
    const [conflict] = await b.sync.listConflicts()
    await b.sync.resolveConflict(conflict!.id, 'local')
    await b.sync.sync()
    await a.sync.sync()
    expect(await stored(a)).toEqual(mine)
  })

  it('sync apart while the key stays with the same hosts', async () => {
    const { a, b } = await pair()
    await a.providers().update(ID, { name: 'Renamed' })
    await a.sync.sync()
    await b.keys.setProviderKey(ID, KEY.b)
    expect((await b.sync.sync()).conflicts).toEqual([])
    await a.sync.sync()
    for (const computer of [a, b]) {
      expect(await stored(computer)).toEqual([AT.old, KEY.b])
      expect(computer.providers().get(ID)?.name).toBe('Renamed')
    }
  })

  it('are taken over together or not at all', async () => {
    const { a, b } = await pair()
    await point(a, AT.a)
    await a.keys.setProviderKey(ID, KEY.a)
    await a.sync.sync()
    const providers = b.providers()
    const write = vi
      .spyOn(providers, 'syncUpsertStructure')
      .mockRejectedValueOnce(new Error('full'))
    await b.sync.sync()
    expect(await stored(b)).toEqual([AT.old, KEY.old])
    write.mockRestore()
    await b.sync.sync()
    expect(await stored(b)).toEqual([AT.a, KEY.a])
  })

  it('are one conflict without any key in plain text', async () => {
    const { gateway, a, b } = await pair()
    await point(a, AT.a)
    await a.keys.setProviderKey(ID, KEY.a)
    await a.sync.sync()
    await point(b, AT.b)
    await b.keys.setProviderKey(ID, KEY.b)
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
})
