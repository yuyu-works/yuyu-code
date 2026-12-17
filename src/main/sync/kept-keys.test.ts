import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentId } from '@shared/agents'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { MarketServer, MarketSkill, McpSpec } from '@shared/marketplace'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices, type TestDevice } from './test-devices'
import { hostPair } from './test-hosts'

const KEY = 'sk-test-0123456789abcdefghij'
const OTHER_KEY = 'ghp_0123456789abcdefghijklmn'
const ID = 'manual:00000000-0000-4000-8000-000000000001'

const WORK: AgentId = 'claude-code~0123456789abcdef'

const server = (spec: McpSpec, over: Partial<MarketServer> = {}): MarketServer => ({
  id: ID,
  name: 'tools',
  title: 'Tools',
  source: 'manual',
  version: null,
  spec,
  agents: 'all',
  on: true,
  ...over,
})

const command = (args: string[], env: { name: string; value: string }[] = []): McpSpec => ({
  type: 'stdio',
  command: 'npx',
  args,
  env,
})

const remote = (url: string, headers: { name: string; value: string }[] = []): McpSpec => ({
  type: 'http',
  transport: 'streamable-http',
  url,
  headers,
})

async function computers() {
  const gateway = new FakeSyncGateway()
  const options = { enabledDomains: ['mcp', 'skills'] satisfies ConfigSyncDomain[] }
  const a = await device()
  const b = await device()
  const syncA = manager(a, gateway, 'dev-a', options)
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b', options)
  const round = async () => {
    for (const sync of [syncA, syncB, syncA, syncB]) await sync.sync()
  }
  return { gateway, a, b, syncA, syncB, round }
}

const put = (on: TestDevice, mcp: MarketServer[]) => on.settings.update({ marketplace: { mcp } })
const kept = (on: TestDevice): MarketServer => on.settings.get().marketplace.mcp[0]!
const change = (on: TestDevice, over: Partial<MarketServer>) =>
  put(on, [{ ...kept(on), ...over } as MarketServer])

afterEach(removeDevices)

describe('keys that sync leaves out', () => {
  it.each<[string, McpSpec]>([
    [
      'arguments',
      command(['-y', 'tools', `--api-key=${KEY}`, '--token', 'plain-token', KEY, '--verbose']),
    ],
    ['variables', command(['tools'], [{ name: 'TOOLS_API_KEY', value: KEY }])],
    ['an address', remote(`https://ann:pass@tools.example.com/mcp?region=eu&api_key=${KEY}`)],
    [
      'headers',
      remote('https://tools.example.com/mcp', [{ name: 'Authorization', value: `Bearer ${KEY}` }]),
    ],
  ])('stay in %s when the other computer changes the entry', async (_, spec) => {
    const { gateway, a, b, syncA, round } = await computers()
    await put(a, [server(spec)])
    await round()
    expect(JSON.stringify(kept(b))).not.toMatch(/REDACTED|sk-test|plain-token|pass@/)

    await change(b, { title: 'Renamed', on: false })
    await round()
    expect(kept(a)).toMatchObject({ title: 'Renamed', on: false, spec })
    expect(await syncA.listConflicts()).toEqual([])

    const writes = gateway.writes
    await round()
    expect(gateway.writes).toBe(writes)
  })

  it('go with the arguments and parameters the other computer changed', async () => {
    const { a, b, round } = await computers()
    const url = `https://tools.example.com/mcp?region=eu&api_key=${KEY}`
    await put(a, [
      server(command(['tools', '--first', KEY, '--second', OTHER_KEY])),
      server(remote(url), { id: ID.replace(/1$/, '2'), name: 'remote' }),
    ])
    await round()
    const [local, far] = b.settings.get().marketplace.mcp
    await put(b, [
      { ...local!, spec: command(['tools', '--second', '<REDACTED>', '--port=1']) },
      { ...far!, spec: remote('https://tools.example.com/v2?region=us') },
    ])
    await round()
    expect(a.settings.get().marketplace.mcp.map(({ spec }) => spec)).toEqual([
      command(['tools', '--second', OTHER_KEY, '--port=1']),
      remote(`https://tools.example.com/v2?region=us&api_key=${KEY}`),
    ])
  })

  it('do not follow an address to another host', async () => {
    const { a, b, round } = await computers()
    await put(a, [server(remote(`https://tools.example.com/mcp?api_key=${KEY}`))])
    await round()
    await change(b, { spec: remote('https://elsewhere.example.net/mcp') })
    await round()
    expect(kept(a).spec).toEqual(remote('https://elsewhere.example.net/mcp'))
  })

  it('are empty and marked as missing on a new computer until they are filled in', async () => {
    const { gateway, a, b, round } = await computers()
    await put(a, [
      server(command(['tools', `--api-key=${KEY}`, OTHER_KEY])),
      server(remote(`https://tools.example.com/mcp?api_key=${KEY}`), {
        id: ID.replace(/1$/, '2'),
        name: 'remote',
      }),
    ])
    await round()
    const [local, far] = b.settings.get().marketplace.mcp
    expect(local).toMatchObject({ keyLeftOut: true, spec: command(['tools', '--api-key=', '']) })
    expect(far).toMatchObject({ keyLeftOut: true, spec: remote('https://tools.example.com/mcp') })

    await put(b, [{ ...local!, spec: command(['tools', `--api-key=${OTHER_KEY}`, KEY]) }, far!])
    const writes = gateway.writes
    await round()
    expect(gateway.writes).toBe(writes)
    expect(kept(a).spec).toEqual(command(['tools', `--api-key=${KEY}`, OTHER_KEY]))
    expect(kept(b).spec).toEqual(command(['tools', `--api-key=${OTHER_KEY}`, KEY]))
  })

  it('come back from the snapshot taken before the other computer deleted the entry', async () => {
    const { a, b, syncA, round } = await computers()
    const original = server(command(['tools', `--api-key=${KEY}`]), {
      agents: ['claude-code', WORK],
    })
    const skill: MarketSkill = {
      id: 'github:ann/skills',
      name: 'notes',
      description: 'Notes',
      source: 'github',
      origin: `https://ann:${OTHER_KEY}@github.com/ann/skills`,
      version: null,
      agents: ['claude-code', WORK],
      on: true,
    }
    await put(a, [original])
    await a.settings.update({ marketplace: { skills: [skill] } })
    await round()
    await b.settings.update({ marketplace: { mcp: [], skills: [] } })
    await round()
    expect(a.settings.get().marketplace).toMatchObject({ mcp: [], skills: [] })

    await syncA.rollback((await syncA.listBackups())[0]!.id)
    expect(a.settings.get().marketplace).toMatchObject({ mcp: [original], skills: [skill] })
  })

  it('never reach the cloud, and neither does what a snapshot holds', async () => {
    const { gateway, a, b, syncA, round } = await computers()
    await put(a, [server(command(['tools', `--api-key=${KEY}`]))])
    await round()
    await change(b, { title: 'Renamed' })
    await round()
    expect(JSON.stringify(await syncA.listConflicts())).not.toContain(KEY)
    expect(JSON.stringify(gateway.live('acc', 'mcp'))).not.toContain(KEY)
    const dir = join(b.dir, 'sync')
    for (const name of await readdir(dir, { recursive: true })) {
      const text = await readFile(join(dir, name), 'utf8').catch(() => '')
      expect(text).not.toContain(KEY)
    }
  })

  it('leave the accounts of an agent that only this computer has', async () => {
    const { a, b, round } = await computers()
    await put(a, [server(command(['tools']), { agents: ['claude-code', WORK] })])
    await round()
    expect(kept(b).agents).toEqual(['claude-code'])
    await change(b, { agents: ['claude-code', 'codex'] })
    await round()
    expect(kept(a).agents).toEqual(['claude-code', 'codex', WORK])
  })
})

describe('a model provider with a key in its address or headers', () => {
  it('keeps both when the other computer renames it, and gets them back', async () => {
    const { a, b } = await hostPair(new FakeSyncGateway())
    const endpoints = { chat: `https://ann:pass@models.example.com/v1?key=${KEY}` }
    const headers = { 'X-Api-Key': KEY, 'X-Team': 'blue' }
    const { id } = await a
      .providers()
      .create({ name: 'Own', endpoints, authKind: 'none', headers, models: [] })
    const round = async () => {
      for (const sync of [a.sync, b.sync, a.sync, b.sync]) await sync.sync()
    }
    const of = async (on: typeof a) =>
      (await on.providers().listForSync()).find((provider) => provider.id === id)
    await round()
    expect(JSON.stringify(await of(b))).not.toContain(KEY)

    await b.providers().update(id, { name: 'Renamed' })
    await round()
    expect(await of(a)).toMatchObject({ name: 'Renamed', endpoints, headers })

    await b.providers().syncRemoveStructure(id)
    await round()
    expect(await of(a)).toBeUndefined()
    await a.sync.rollback((await a.sync.listBackups())[0]!.id)
    expect(await of(a)).toMatchObject({ endpoints, headers })
  })
})
