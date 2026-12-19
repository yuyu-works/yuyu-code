// A vendor with several addresses: moving between them on one computer asks for no key on another.

import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { ProviderEndpoints, ProviderPreset } from '@shared/providers'
import { loadBundledProviderManifest } from '../../agent-host/providers/manifest'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
import { host, type TestHost } from './test-hosts'

afterEach(removeDevices)

const KEY = 'sk-fake-vendor-0000'
const WITH_KEYS: ConfigSyncDomain[] = ['optional', 'secrets']
const WITHOUT_KEYS: ConfigSyncDomain[] = ['optional']
const presetOf = (id: string): ProviderPreset =>
  loadBundledProviderManifest().presets.find((preset) => preset.id === id)!
const trimmed = (endpoints: ProviderEndpoints = {}): Record<string, string> =>
  Object.fromEntries(
    Object.entries(endpoints).map(([name, url]) => [name, String(url).replace(/\/$/, '')]),
  )
const inUse = (of: TestHost, id: string): unknown[] => [
  trimmed(of.providers().get(id)?.endpoints),
  of.providers().getSecretKey(id),
]

/** Two computers with the provider and its key, also where keys do not sync. */
async function pair(id: string, endpoints: ProviderEndpoints, domains: ConfigSyncDomain[]) {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a', undefined, domains)
  const b = await host(gateway, 'dev-b', a, domains)
  const presetId = loadBundledProviderManifest().presets.some((preset) => preset.id === id)
  await a.providers().create({ name: id, id, ...(presetId ? { presetId: id } : {}), endpoints })
  await a.sync.sync()
  await b.sync.sync()
  for (const of of [a, b]) await of.providers().setKey(id, KEY)
  for (const of of [a, b, a]) await of.sync.sync()
  expect(inUse(b, id)).toEqual([endpoints, KEY])
  return { gateway, a, b }
}

/** Gives a computer a newer list of presets, as an update or a refresh does. */
async function updatePreset(of: TestHost, id: string, endpoints: ProviderEndpoints): Promise<void> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const bundled = loadBundledProviderManifest()
  const presets = bundled.presets.map((preset) =>
    preset.id === id ? { ...preset, endpoints } : preset,
  )
  const manifest = { ...bundled, sequence: bundled.sequence + 1, presets }
  const payload = Buffer.from(JSON.stringify(manifest))
  const signed = {
    payload: payload.toString('base64url'),
    signature: sign(null, payload, privateKey).toString('base64url'),
  }
  const rawKey = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')
  Object.assign(of.providers(), {
    manifestKeys: [rawKey.toString('base64')],
    fetchFn: async () => new Response(JSON.stringify(signed)),
  })
  expect(await of.providers().refreshManifest()).toBe(true)
}

describe.each([
  ['sync', WITH_KEYS],
  ['do not sync', WITHOUT_KEYS],
] as const)('where keys %s, a key stays in use', (_name, domains) => {
  it('when the route of a preset is switched on another computer', async () => {
    const { routes } = presetOf('yuyu')
    const { gateway, a, b } = await pair('yuyu', routes![0]!.endpoints, [...domains])
    for (const { id: routeId, endpoints } of [routes![1]!, routes![0]!, routes![1]!]) {
      await a.providers().update('yuyu', { endpoints, routeId })
      for (const of of [a, b, a]) await of.sync.sync()
      for (const of of [a, b]) expect(inUse(of, 'yuyu')).toEqual([endpoints, KEY])
    }
    await b.restart()
    expect(inUse(b, 'yuyu')).toEqual([routes![1]!.endpoints, KEY])

    const c = await host(gateway, 'dev-c', a, [...domains])
    await c.sync.sync()
    if (domains.includes('secrets')) {
      expect(inUse(c, 'yuyu')).toEqual([routes![1]!.endpoints, KEY])
    }
  })

  it('when an update moves the addresses of a preset, whichever computer has it first', async () => {
    const old = presetOf('deepseek').endpoints
    const moved = {
      chat: 'https://api.moved.example/v1',
      anthropic: 'https://claude.moved.example/anthropic',
    }
    for (const isFirst of [true, false]) {
      const { gateway, a, b } = await pair('deepseek', old, [...domains])
      const [first, second] = isFirst ? [a, b] : [b, a]
      await updatePreset(first, 'deepseek', moved)
      for (const of of [first, second, first]) await of.sync.sync()
      for (const of of [a, b]) expect(inUse(of, 'deepseek')).toEqual([moved, KEY])
      if (domains.includes('secrets')) {
        const c = await host(gateway, 'dev-c', a, [...domains])
        await c.sync.sync()
        expect(inUse(c, 'deepseek')).toEqual([moved, KEY])
      }
      await second.restart()
      expect(inUse(second, 'deepseek')).toEqual([moved, KEY])
      await updatePreset(second, 'deepseek', moved)
      for (const of of [second, first]) await of.sync.sync()
      for (const of of [a, b]) expect(inUse(of, 'deepseek')).toEqual([moved, KEY])
    }
  })

  it('when the protocols of a provider change places among its hosts', async () => {
    const chat = 'https://chat.relay.example/v1'
    const anthropic = 'https://claude.relay.example'
    const { a, b } = await pair('relay', { chat, anthropic }, [...domains])
    for (const endpoints of [
      { chat, anthropic, responses: chat },
      { chat: `${anthropic}/v1`, anthropic: 'https://chat.relay.example' },
      { anthropic },
    ]) {
      await a.providers().update('relay', { endpoints })
      for (const of of [a, b, a]) await of.sync.sync()
      for (const of of [a, b]) expect(inUse(of, 'relay')).toEqual([endpoints, KEY])
    }
  })
})
