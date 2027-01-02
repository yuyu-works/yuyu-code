// The keys of an MCP server are for the address their user gave them for. A server that arrives
// with another address, or with another command, keeps them here and waits for its user.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { MarketServer, McpSpec, McpValue } from '@shared/marketplace'
import { heldKeys, type KeyTargets } from '@shared/yuyu/mcp-key-targets'
import {
  heldKeyState,
  parseMarketKeys,
  serverCommand,
  serverHeaders,
} from '../../agent-host/marketplace/servers'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { decryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager } from './manager'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace, type ExportedSyncItems } from './provider'
import { manager, removeDevices, sealWith } from './test-devices'
import { host, type TestHost } from './test-hosts'

afterEach(removeDevices)

const ID = 'manual:11111111-3c1e-4d7a-9b52-0d7f6f0a4c11'
const ONE = 'https://one.example/mcp'
const TWO = 'https://two.example/mcp'
const KEY = 'fixture-key-0001'
const OTHER_KEY = 'fixture-key-0002'
const INPUT: McpValue = { name: 'Authorization', input: true, secret: true, required: true }
const ALL: ConfigSyncDomain[] = ['mcp', 'secrets']

const at = (url: string, header: McpValue = INPUT): McpSpec => ({
  type: 'http',
  transport: 'streamable-http',
  url,
  headers: [header],
})
const command = (args: string[], env: McpValue[] = []): McpSpec => ({
  type: 'stdio',
  command: 'notes',
  args,
  env: [{ name: 'NOTES_KEY', input: true, secret: true, required: true }, ...env],
})
const input = (name: string, secret = false, prefix?: string): McpValue => ({
  name,
  input: true,
  secret,
  required: false,
  ...(prefix ? { prefix } : {}),
})
const HOST = input('NOTES_HOST')
const server = (spec: McpSpec): MarketServer => ({
  id: ID,
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec,
  agents: 'all',
  on: true,
})

const serverOf = (on: TestHost): MarketServer => on.device.settings.get().marketplace.mcp[0]!
const argsOf = (on: TestHost): string[] =>
  (serverOf(on).spec as Extract<McpSpec, { type: 'stdio' }>).args
const put = (on: TestHost, spec: McpSpec, more: Partial<MarketServer> = {}): unknown =>
  on.device.settings.update({
    marketplace: { mcp: [{ ...(serverOf(on) ?? server(spec)), spec, ...more }] },
  })
const type = (on: TestHost, value: string, name = INPUT.name): Promise<unknown> =>
  on.keys.set({ serverId: ID, values: { [name]: value } })
const confirm = (on: TestHost): Promise<void> =>
  on.keys.confirm(ID, heldKeyState([serverOf(on)], keysOf(on), true)[ID]!.now, (target) =>
    on.device.settings.confirmMcpKeys(ID, target),
  )
const keysOf = (on: TestHost) => {
  const { values, keyTargets } = on.keys.contentsForHost()
  return parseMarketKeys(values, keyTargets)!
}
/** Where the key goes from here now, and which one; null while it waits for its user. */
const sentBy = (on: TestHost): [string, string | undefined] | null => {
  const now = serverOf(on)
  if (now.spec.type === 'http') {
    const headers = serverHeaders(now, keysOf(on))
    return typeof headers === 'string' ? null : [now.spec.url, headers.Authorization]
  }
  const run = serverCommand(now, keysOf(on), {}, undefined)
  return typeof run === 'string' ? null : [run.args.join(' '), run.env.NOTES_KEY]
}
const heldBy = (on: TestHost): string[] => heldKeys(serverOf(on), keysOf(on).get(ID))

async function computers(domains = ALL) {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a', undefined, domains)
  const b = await host(gateway, 'dev-b', a, domains)
  for (const { device, keys } of [a, b]) {
    device.settings.onChange((_, changed) => {
      if (changed.has('marketplace')) keys.prune()
    })
  }
  const settle = async (...syncs: ConfigSyncManager[]) => {
    for (const sync of syncs) {
      const { status, conflicts } = await sync.sync()
      expect([status, conflicts]).toEqual(['ok', []])
    }
  }
  return { gateway, a, b, settle, round: () => settle(a.sync, b.sync, a.sync, b.sync) }
}

/** The sync of a computer whose user approves the commands that arrive, and what they do then. */
const approving = (on: TestHost, gateway: FakeSyncGateway, id: string) => {
  const sync = manager({ ...on.device, adapter: on.adapter }, gateway, id, {
    enabledDomains: ALL,
    requireExecutableGate: true,
  })
  const approve = async () => {
    const waiting = await sync.listPendingApprovals()
    await sync.approveExecutables(waiting.map((item) => item.id))
    await sync.sync()
  }
  return { sync, approve }
}

/** Uploads as versions did that do not say what a key was given for. */
const asEarlierVersion = (on: TestHost): void => {
  const read = on.adapter.readLocalInput.bind(on.adapter)
  on.adapter.readLocalInput = async (...args) => {
    const raw = await read(...args)
    delete raw.secretsVault?.mcpTargets
    return raw
  }
}

describe('the key of a server that got another address on another computer', () => {
  it('keeps a synced MCP input past the uninstall grace period on restore and undo', async () => {
    const { a, b, round } = await computers()
    const backups = new SyncBackupStore<ExportedSyncItems>(
      join(a.device.dir, 'sync/acc/backups'),
      sealWith(a.device.keys),
    )
    const target = await backups.createBackup({
      reason: 'pre-sync-apply',
      domains: ['mcp'],
      itemCount: 0,
      state: exportPortableWorkspace(await a.adapter.readLocalInput()),
    })
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    expect(sentBy(b)).toEqual([ONE, KEY])
    const failed = [
      { domain: 'mcp' as const, itemId: 'server:' + ID, operation: 'delete' as const },
    ]
    await expect(a.sync.rollback(target.id)).rejects.toMatchObject({ failed })
    await expect(a.sync.rollback(target.id, { retryItems: failed })).rejects.toMatchObject({
      failed,
    })
    const [copy] = await backups.listBackups()
    expect(JSON.stringify(await backups.readBackup(copy!.id))).not.toContain(KEY)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    try {
      await a.keys.prune()
      await a.sync.rollback(copy!.id)
      await a.keys.prune()
      expect(a.keys.contentsForHost().values[ID]?.Authorization).toBe(KEY)
      expect(sentBy(a)).toEqual([ONE, KEY])
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps local bundle inputs on their own computer across sync and snapshot restore', async () => {
    const { a, b, gateway, round } = await computers()
    const id = 'local-mcpb:notes-1234abcd'
    put(a, command(['first']), { id })
    await a.keys.set({ serverId: id, values: { NOTES_KEY: KEY } })
    const before = a.keys.contentsForHost()
    const exported = await a.adapter.readLocalInput()
    expect(exported.secretsVault?.mcpValues?.[id]).toBeUndefined()
    expect(exported.secretsVault?.mcpTargets?.[id]).toBeUndefined()
    await round()
    expect(gateway.writes('acc', 'secrets')).toEqual([])
    const incoming = [
      {
        domain: 'secrets' as const,
        itemId: 'mcp-values:' + id,
        value: {
          kind: 'mcp_values',
          serverId: id,
          values: before.values[id],
          targets: before.keyTargets?.[id],
        },
      },
      {
        domain: 'secrets' as const,
        itemId: 'mcp-oauth:' + id,
        value: { kind: 'mcp_oauth', serverId: id, state: JSON.stringify({ fixture: true }) },
      },
    ]
    for (const installed of [false, true]) {
      if (installed) {
        put(b, command(['second']), { id })
        await b.keys.set({ serverId: id, values: { NOTES_KEY: OTHER_KEY } })
      }
      const own = b.keys.contentsForHost()
      await b.adapter.restoreBackupState(
        {
          ...exportPortableWorkspace({}),
          secrets: {
            ['mcp-values:' + id]: { kind: 'mcp_values', serverId: id, values: before.values[id]! },
          },
        },
        { domains: ['secrets'] },
      )
      expect(b.keys.contentsForHost()).toEqual(own)
      await b.adapter.applyRemoteChanges({ settings: {}, upserts: incoming, deletes: [] })
      expect(b.keys.contentsForHost()).toEqual(own)
      await b.adapter.applyRemoteChanges({ settings: {}, upserts: [], deletes: incoming })
      expect(b.keys.contentsForHost()).toEqual(own)
    }
    await a.keys.set({ serverId: id, values: { NOTES_KEY: null } })
    await round()
    expect(b.keys.contentsForHost().values[id]).toEqual({ NOTES_KEY: OTHER_KEY })
    expect(gateway.writes('acc', 'secrets')).toEqual([])
  })

  it.each([
    ['only the servers sync', ['mcp']],
    ['the keys sync too', ALL],
  ] as [string, ConfigSyncDomain[]][])('waits to be confirmed here: %s', async (_, domains) => {
    const { a, b, round } = await computers(domains)
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    if (domains === ALL) expect(sentBy(b)).toEqual([ONE, KEY])

    put(b, at(TWO))
    await round()
    expect(serverOf(a).spec).toEqual(at(TWO))
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['Authorization']])
    if (domains === ALL) expect(sentBy(b)).toBeNull()

    await confirm(a)
    expect(sentBy(a)).toEqual([TWO, KEY])
    await round()
    // Each computer asks its own user.
    if (domains === ALL) expect(sentBy(b)).toBeNull()
    expect(sentBy(a)).toEqual([TWO, KEY])
  })

  it('waits as well when the header holds it', async () => {
    const { a, b, round } = await computers()
    const typed = { name: 'Authorization', value: `Bearer ${KEY}` }
    put(a, at(ONE, typed))
    await round()
    const [theirs] = (serverOf(b).spec as { headers: McpValue[] }).headers
    expect(JSON.stringify(theirs)).not.toContain(KEY)

    put(b, at(TWO, theirs))
    await round()
    expect(serverOf(a).spec).toEqual(at(TWO, typed))
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['Authorization']])
    await confirm(a)
    await round()
    expect(sentBy(a)).toEqual([TWO, typed.value])
  })

  it('goes there at once when it was typed for it, and nowhere else', async () => {
    const { a, b, round } = await computers()
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    put(b, at(TWO))
    await type(b, OTHER_KEY)
    await round()
    expect([sentBy(a), sentBy(b)]).toEqual([
      [TWO, OTHER_KEY],
      [TWO, OTHER_KEY],
    ])
    put(a, at(ONE))
    await round()
    expect([sentBy(a), sentBy(b)]).toEqual([null, null])
  })

  it('is asked for when an earlier version sent it', async () => {
    const { a, b, round } = await computers()
    asEarlierVersion(b)
    put(b, at(ONE))
    await type(b, KEY)
    await round()
    expect([serverOf(a).spec, heldBy(a), sentBy(a)]).toEqual([at(ONE), ['Authorization'], null])
    await confirm(a)
    await round()
    expect(sentBy(a)).toEqual([ONE, KEY])
    await type(b, OTHER_KEY)
    await round()
    expect([heldBy(a), sentBy(a)]).toEqual([['Authorization'], null])
  })

  it('stays in use after another path, name or switch', async () => {
    const { a, b, round } = await computers()
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    put(b, at('https://one.example/v2/mcp'), { title: 'Renamed', on: false })
    await round()
    expect(serverOf(a)).toMatchObject({ title: 'Renamed', on: false })
    expect(sentBy(a)).toEqual(['https://one.example/v2/mcp', KEY])
  })

  it.each([
    ['a stored key', INPUT],
    ['a key in the header', { name: 'Authorization', value: `Bearer ${KEY}` }],
  ] as [string, McpValue][])('is used again once the change is undone: %s', async (_, header) => {
    const { a, b, round } = await computers(['mcp'])
    put(a, at(ONE, header))
    if ('input' in header) await type(a, `Bearer ${KEY}`)
    await round()
    put(b, at(TWO, (serverOf(b).spec as { headers: McpValue[] }).headers[0]))
    await b.sync.sync()
    await a.sync.sync()
    expect(sentBy(a)).toBeNull()
    await a.sync.rollback((await a.sync.listBackups())[0]!.id)
    expect(sentBy(a)).toEqual([ONE, `Bearer ${KEY}`])
    const [copy] = await a.sync.listBackups()
    const dir = join(a.device.dir, 'sync/acc/backups')
    const backups = new SyncBackupStore<ExportedSyncItems>(dir, sealWith(a.device.keys))
    expect(JSON.stringify(await backups.readBackup(copy!.id))).not.toContain(KEY)
    await a.sync.rollback(copy!.id)
    expect(sentBy(a)).toBeNull()
    expect(serverOf(a).spec).toEqual(at(TWO, header))
    put(a, at(TWO, header))
    expect(sentBy(a)).toBeNull()
  })

  it.each([
    ['port', 'https://one.example:8443/mcp'],
    ['protocol', 'http://one.example/mcp'],
    ['host', TWO],
  ])('is left out of an address with another %s', async (_, url) => {
    const { a, b, round } = await computers()
    const own = `${ONE}?api_key=${KEY}`
    const spec = (to: string): McpSpec => ({ ...at(to), headers: [] }) as McpSpec
    put(a, spec(own))
    await round()
    put(b, spec(url))
    await round()
    expect(serverOf(a).spec).toEqual(spec(url))
    put(b, spec('https://one.example/v2/mcp'))
    await round()
    expect(JSON.stringify(serverOf(a).spec)).not.toContain('8443')
  })

  it('writes nothing more once both computers know what it was given for', async () => {
    const { gateway, a, b, round } = await computers()
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    put(b, at(TWO))
    await round()
    await confirm(b)
    await round()
    await confirm(a)
    await round()
    const written = gateway.writes('acc', 'secrets')
    await round()
    expect(gateway.writes('acc', 'secrets')).toEqual(written)
    // Both addresses have been confirmed for it by now, on either computer.
    const c = await host(gateway, 'dev-c', a, ALL)
    await c.sync.sync()
    expect(sentBy(c)).toEqual([TWO, KEY])
  })

  it('is asked for when it comes from this computer, in a server it does not know', async () => {
    const { a, b, round } = await computers()
    put(a, at(ONE, { name: 'X-Notes', value: '${NOTES_KEY}' }))
    await round()
    expect(heldBy(a)).toEqual([])
    expect(serverOf(b).spec).toEqual(serverOf(a).spec)
    expect(heldBy(b)).toEqual(['X-Notes'])
    await confirm(b)
    await round()
    expect([heldBy(a), heldBy(b)]).toEqual([[], []])
  })
})

describe('a server that was changed on another computer', () => {
  const fixed = (name: string, value: string): McpValue => ({ name, value })
  const run = (command: string, args: string[], env = [input('NOTES_KEY', true)]): McpSpec => ({
    type: 'stdio',
    command,
    args,
    env,
  })
  const site = (url: string, ...headers: McpValue[]): McpSpec => ({
    type: 'http',
    transport: 'streamable-http',
    url,
    headers: [input('NOTES_KEY', true), ...headers],
  })
  const at = (host: string): McpValue => fixed('NOTES_URL', `https://${host}.example`)
  const npx = (name: string, ...env: McpValue[]): McpSpec =>
    run('npx', ['-y', name, '--read'], [input('NOTES_KEY', true), at('one'), ...env])
  const docker = (...args: string[]): McpSpec =>
    run('docker', ['run', '-i', '--rm', '-e', 'NOTES_KEY', ...args])
  const isSent = (on: TestHost, key: string): boolean => {
    const now = serverOf(on)
    const sent =
      now.spec.type === 'http'
        ? serverHeaders(now, keysOf(on))
        : serverCommand(now, keysOf(on), {}, undefined)
    return typeof sent !== 'string' && JSON.stringify([now.spec, sent]).includes(key)
  }

  const COMMAND = npx('notes@1.0.1')
  const IMAGE = docker('notes/mcp:1.0')
  const TOOL = run('uvx', ['--from', 'notes==1.0', 'notes'])
  const SITE = site('https://one.example/mcp')

  it.each([
    ['another package version', COMMAND, npx('notes@2.0.0')],
    ['another image version', IMAGE, docker('notes/mcp:2.0')],
    ['another version of a tool', TOOL, run('uvx', ['--from', 'notes==2.0', 'notes'])],
    ['another path', SITE, site('https://one.example/v2/mcp')],
    ['what a client takes', SITE, site('https://one.example/mcp', fixed('Accept', 'a/b'))],
  ])('goes on with its key after %s', async (_, before, after) => {
    const { a, b, round } = await computers()
    put(a, before)
    await type(a, KEY, 'NOTES_KEY')
    await round()
    put(b, after)
    await round()
    expect([serverOf(a).spec, isSent(a, KEY), isSent(b, KEY)]).toEqual([after, true, true])
  })

  it.each([
    [
      'a variable',
      COMMAND,
      run('npx', ['-y', 'notes@1.0.1', '--read'], [input('NOTES_KEY', true), at('two')]),
    ],
    ['one more variable', COMMAND, npx('notes@1.0.1', fixed('NOTES_PROFILE', 'other'))],
    ['a registry', COMMAND, npx('notes@1.0.1', fixed('npm_config_registry', 'two.example'))],
    [
      'a variable and the name of its key',
      COMMAND,
      run('npx', ['-y', 'notes@1.0.1', '--read'], [input('NOTES_KEY'), at('two')]),
    ],
    [
      'the package and the name of its key',
      COMMAND,
      run('npx', ['-y', 'other@1.0.1', '--read'], [input('NOTES_KEY'), at('one')]),
    ],
    ['an alias', COMMAND, npx('notes@npm:other@1.0.1')],
    ['an archive', COMMAND, npx('https://two.example/notes-1.0.2.tgz')],
    ['a package from an archive', COMMAND, npx('notes@https://two.example/notes.tgz')],
    ['a repository', COMMAND, npx('other/notes')],
    ['a folder', COMMAND, npx('notes@file:/tmp/x')],
    ['an argument', COMMAND, run('npx', ['-y', 'notes@1.0.1', '--host=two.example'], [])],
    ['its runtime', COMMAND, { ...COMMAND, runtime: 'node' }],
    [
      'the start of a value',
      run('notes', [], [input('NOTES_KEY', true), HOST]),
      run('notes', [], [input('NOTES_KEY', true), input('NOTES_HOST', false, 'https://two/?')]),
    ],
    ['the image', IMAGE, docker('other/mcp:1.0')],
    ['the registry of an image', IMAGE, docker('two.example/notes/mcp:1.0')],
    ['what an image runs', IMAGE, docker('--entrypoint', 'sh', 'notes/mcp:1.0')],
    ['what an image gets', IMAGE, docker('-e', 'NOTES_PROFILE', 'notes/mcp:1.0')],
    ['where a tool is from', TOOL, run('uvx', ['--from', 'git+https://two.example/x', 'notes'])],
    ['a tool beside it', TOOL, run('uvx', ['--with', 'x', '--from', 'notes==1.0', 'notes'])],
    ['its host', SITE, site('https://two.example/mcp')],
    ['its port', SITE, site('https://one.example:8443/mcp')],
    ['its protocol', SITE, site('http://one.example/mcp')],
    ['the header Host', SITE, site('https://one.example/mcp', fixed('Host', 'two.example'))],
    [
      'the address in a header',
      site('https://one.example/mcp', fixed('X-Notes-URL', 'https://one.example')),
      site('https://one.example/mcp', fixed('X-Notes-URL', 'https://two.example')),
    ],
    ['its address to a command', SITE, run('notes', [])],
  ] as [string, McpSpec, McpSpec][])(
    'keeps its key here until its user confirms %s',
    async (_, before, after) => {
      const { a, b, round } = await computers()
      put(a, before)
      await type(a, KEY, 'NOTES_KEY')
      await round()
      expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true])
      put(b, after)
      await round()
      expect([serverOf(a).spec, isSent(a, KEY), isSent(b, KEY)]).toEqual([after, false, false])
    },
  )

  /** A server that holds a key itself, by each way to write one: of a version, and for a host. */
  const HOLDING: [string, (key: string, to: string, version: string) => McpSpec][] = [
    ...[
      ['--header', 'X-Notes-Key: *'],
      ['--header', 'X-Notes-Key', '*'],
      ['--headers', 'X-Notes-Key', '*'],
      ['-H', 'Authorization: Bearer *'],
      ['-H', 'Authorization', 'Bearer *'],
      ['--auth-header', '*'],
      ['-e', 'NOTES_KEY=*'],
      ['-e', 'NOTES_KEY', '*', '--'],
      ['--env=NOTES_PAT=*'],
      ['--env', 'NOTES_PAT', '*', '--'],
      ['-u', 'me:*'],
      ['--user', 'me:*'],
      ['--user=me:*'],
      ['--notes-key', '*'],
      ['--token', '*'],
      ['-c', 'NOTES_KEY=* notes'],
      ['-c', 'notes -H "Authorization: Key *"'],
      ['-c', 'notes -H X-Notes-Key *'],
      ['-c', 'notes -u me:*'],
    ].map((args): [string, (key: string, to: string, version: string) => McpSpec] => [
      args.join(' '),
      (key, to, version) => {
        const own = args.map((arg) => arg.replace('*', key))
        return run('uvx', [`notes==${version}`, ...own, `https://${to}/sse`], [])
      },
    ]),
    ...['mcp?k=*', 'mcp?ak=*', 'mcp?notes_key=*', 's/*/mcp'].map(
      (rest): [string, (key: string, to: string, version: string) => McpSpec] => [
        rest,
        (key, to, version) =>
          ({
            ...site(`https://${to}/v${version}/${rest.replace('*', key)}`),
            headers: [],
          }) as McpSpec,
      ],
    ),
  ]

  it.each(HOLDING)('takes the key that it holds to no other host: %s', async (_, at) => {
    const { a, b, round } = await computers()
    const isUsed = (): boolean => isSent(a, 'fixture-key')
    put(a, at(KEY, 'one.example', '1.0'))
    await round()
    put(b, at(OTHER_KEY, 'one.example', '2.0'), { title: 'Renamed', on: false })
    await round()
    expect(serverOf(a)).toMatchObject({ title: 'Renamed', on: false })
    expect([isSent(a, '2.0'), isUsed()]).toEqual([true, true])
    put(b, at(OTHER_KEY, 'two.example', '2.0'), { on: true })
    await round()
    expect(JSON.stringify(serverOf(a).spec)).toContain('two.example')
    expect(isUsed()).toBe(false)
    expect(JSON.stringify(serverOf(a).keyTargets)).not.toContain('fixture-key')
    await confirm(a)
    expect(isUsed()).toBe(true)
  })

  it.each([
    ['after -k', (key, to) => run('notes', ['-k', key, to], [])],
    ['after a short flag', (key, to) => run('notes', ['-s', key, to], [])],
    ['alone', (key, to) => run('notes', ['start', key, to], [])],
    ['with a sign', (key, to) => run('notes', ['--notes-key', `${key};`, to], [])],
    ['in a login', (key, to) => run('notes', ['-u', `me:${key}/`, to], [])],
    ['in a header', (key, to) => run('notes', ['-H', 'X-Notes-Key', `${key}/`, to], [])],
    ['in an address', (key, to) => run('notes', [`https://${to}/s/${key}/mcp`], [])],
    ['in a variable', (key, to) => run('notes', [to], [fixed('NOTES_HASH', key)])],
  ] as [string, (key: string, to: string) => McpSpec][])(
    'asks for the key that it holds here %s, once either is another',
    async (_, at) => {
      const { a, b, round } = await computers()
      const [first, second] = ['fixtureKey00010001', 'fixtureKey00010002'] as [string, string]
      put(a, at(first, 'one.example'))
      await round()
      expect([isSent(a, first), isSent(b, first)]).toEqual([true, false])
      await confirm(b)
      put(b, at(second, 'one.example'))
      await round()
      expect([isSent(a, second), heldBy(a)]).toEqual([false, [expect.any(String)]])
      expect(heldKeyState([serverOf(a)], keysOf(a), true)[ID]!.now.join()).toContain(second)
      for (const on of [a, b]) {
        const kept = [
          on.device.settings.get().marketplace,
          heldKeyState([serverOf(on)], keysOf(on)),
        ]
        expect(JSON.stringify(kept)).not.toContain(first)
      }
      await confirm(a)
      expect(isSent(a, second)).toBe(true)
      put(b, at(second, 'two.example'))
      await round()
      expect([isSent(a, 'two.example'), isSent(a, second)]).toEqual([false, false])
    },
  )

  it.each([
    ['ssh', ['-k', '*', 'notes-mcp']],
    ['curl', ['-k', '*:8080/mcp']],
    ['sh', ['-c', 'ssh -k * notes --token $NOTES_KEY']],
  ])('keeps its key here once %s has another word after -k', async (tool, args) => {
    const { a, b, round } = await computers()
    const at = (to: string): McpSpec =>
      run(
        tool,
        args.map((arg) => arg.replace('*', to)),
      )
    put(a, at('build-host-0001'))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    expect(isSent(a, KEY)).toBe(true)
    put(b, at('other-host-0002'))
    await round()
    expect([serverOf(a).spec, isSent(a, KEY)]).toEqual([at('other-host-0002'), false])
    expect(heldKeyState([serverOf(a)], keysOf(a), true)[ID]!.now.join()).toContain('other-host')
    await confirm(a)
    expect(isSent(a, KEY)).toBe(true)
  })

  it.each([
    ['in a parameter', (to: string) => `sse?team=a&url=${to}`],
    ['in an escaped parameter', (to: string) => `sse?url=${encodeURIComponent(to)}`],
    ['in the path', (to: string) => `sse/${to}`],
    ['in an escaped path', (to: string) => `sse/${encodeURIComponent(to)}`],
  ])('keeps its key here once the address %s of its own is another', async (_, rest) => {
    const { a, b, round } = await computers()
    const at = (to: string): McpSpec => site(`https://gate.example/${rest(to)}`)
    put(a, at(ONE))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    put(b, at('https://one.example/v2/mcp?team=b'))
    await round()
    expect([isSent(a, 'v2'), isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true, true])
    put(b, at(TWO))
    await round()
    expect([serverOf(a).spec, isSent(a, KEY), isSent(b, KEY)]).toEqual([at(TWO), false, false])
    await confirm(a)
    expect(isSent(a, KEY)).toBe(true)
  })

  it.each([
    ['in a script', (key) => run('sh', ['-c', `NOTES_TOKEN=${key} notes`])],
    ['in a quoted part of a script', (key) => run('sh', ['-c', `notes --notes-key "${key}"`])],
    ['after a flag', (key) => run('npx', ['-y', 'notes', '--notes-key', key])],
    ['in a header', (key) => run('npx', ['-y', 'notes', '--header', `X-Notes-Key:${key}`])],
    ['in a variable', (key) => run('docker', ['run', '-e', `NOTES_TOKEN=${key}`, 'notes'])],
    [
      'in a variable of its own',
      (key) => run('notes', [], [input('NOTES_KEY', true), { name: 'NOTES_PASS', value: key }]),
    ],
  ] as [string, (key: string) => McpSpec][])(
    'keeps its key here once one %s can be more than a key',
    async (_, at) => {
      const { a, b, round } = await computers()
      put(a, at('fixture-key-0003'))
      await type(a, KEY, 'NOTES_KEY')
      await round()
      await confirm(b)
      put(b, at('fixture-key-0004'))
      await round()
      expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true])
      put(b, at('fixture-key-0005$(other)'))
      await round()
      expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([false, false])
      expect(heldKeyState([serverOf(a)], keysOf(a), true)[ID]!.now.join()).toContain('$(other)')
      await confirm(a)
      expect(isSent(a, KEY)).toBe(true)
    },
  )

  it('tells nobody what another key was that can be more than one', async () => {
    const { a, b, round } = await computers()
    const at = (password: string): McpSpec => run('notes', ['serve', '--db-password', password])
    put(a, at('fixture;pass-0001'))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    await confirm(b)
    put(a, at('fixture;pass-0002'))
    expect(isSent(a, KEY)).toBe(false)
    const { now, given } = heldKeyState([serverOf(a)], keysOf(a), true)[ID]!
    expect([now, given]).toEqual([
      ['NOTES_KEY=<REDACTED> notes serve --db-password fixture;pass-0002'],
      ['NOTES_KEY=<REDACTED> notes serve --db-password <REDACTED>'],
    ])
    await confirm(a)
    await round()
    expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, false])
    const { secretsVault } = await a.adapter.readLocalInput()
    expect(secretsVault!.mcpTargets![ID]!['NOTES_KEY']).toHaveLength(2)
    expect(JSON.stringify(secretsVault!.mcpTargets)).not.toContain('pass-000')
    for (const on of [a, b]) {
      expect(JSON.stringify(on.device.settings.get().marketplace)).not.toContain('pass-0001')
      expect(JSON.stringify(on.keys.contentsForHost())).not.toContain('pass-0001')
      expect(JSON.stringify(heldKeyState([serverOf(on)], keysOf(on)))).not.toContain('pass-0001')
    }
  })

  /** What the cloud, and so every computer of the account, has of what each key was given for. */
  const uploaded = async (gateway: FakeSyncGateway, on: TestHost): Promise<KeyTargets> => {
    const { masterKey } = (await on.device.keys.loadKey('acc'))!
    const { schemaVersion, itemId, blob } = gateway.item('acc', 'mcp-values')
    const from = { masterKey, accountId: 'acc', domain: 'secrets', schemaVersion, itemId } as const
    return decryptSyncJson<{ keyTargets: KeyTargets }>({ ...from, ciphertext: blob }).keyTargets
  }
  const holding = (password: string): McpSpec => run('notes', ['serve', '--db-password', password])

  it.each([
    ['when only keys sync', ['secrets'], [holding('fixture;pass-0001')]],
    [
      'when it was another one before',
      ALL,
      [holding('fixture;pass-0001'), holding('fixture;pass-0002')],
    ],
    [
      'when its variable goes on after the word for one',
      ALL,
      [run('notes', [], [input('NOTES_KEY', true), fixed('NOTES_PASSWORD_DEV', 'p@ss.word')])],
    ],
  ] as [string, ConfigSyncDomain[], McpSpec[]][])(
    'tells other computers of a password beside a key no digest %s',
    async (_, domains, specs) => {
      const { gateway, a, settle } = await computers(domains)
      for (const spec of specs) {
        put(a, spec)
        if (spec === specs[0]) await type(a, KEY, 'NOTES_KEY')
        else await confirm(a)
        await settle(a.sync)
        expect(await uploaded(gateway, a)).toEqual({ NOTES_KEY: [] })
      }
      const own = a.keys.contentsForHost().keyTargets![ID]!['NOTES_KEY']!
      expect(own).toEqual(['key', ...specs.map(() => expect.stringMatching(/#[\da-f]{64}/))])
      const later = await host(gateway, 'dev-c', a, domains)
      await settle(later.sync)
      expect(later.keys.contentsForHost().keyTargets).toEqual({ [ID]: { NOTES_KEY: ['key'] } })
      expect(isSent(a, KEY)).toBe(true)
    },
  )

  it('has each key beside a password confirmed once on each other computer', async () => {
    const { gateway, a, b, round } = await computers()
    const inputs = [input('NOTES_KEY', true), input('NOTES_TOKEN', true)]
    put(a, run('notes', ['serve', '--db-password', 'fixture;pass-0001'], inputs))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_TOKEN: 'fixture-key-0003' } })
    await round()
    const held = (): string[][] => [heldBy(a), heldBy(b)]
    expect(held()).toEqual([[], ['NOTES_KEY', 'NOTES_TOKEN', '--db-password']])
    await confirm(b)
    await round()
    expect(held()).toEqual([[], []])
    await type(b, 'fixture-key-0004', 'NOTES_TOKEN')
    await round()
    expect(held()).toEqual([['NOTES_TOKEN'], []])
    await confirm(a)
    await round()
    const written = gateway.writes('acc', 'secrets')
    await round()
    expect([held(), gateway.writes('acc', 'secrets')]).toEqual([[[], []], written])
  })

  it('keeps its keys here once a shell can make more of another one', async () => {
    const { a, b, round } = await computers()
    const inputs = [input('NOTES_KEY', true), input('NOTES_ID', true)]
    put(a, run('sh', ['-c', 'notes --id $NOTES_ID'], inputs))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_ID: 'fixture-key-0003' } })
    await round()
    await type(b, 'fixture-key-0004', 'NOTES_ID')
    await round()
    expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true])
    await type(b, 'fixture-key-0005 --other', 'NOTES_ID')
    await round()
    expect([isSent(a, KEY), isSent(b, KEY), heldBy(a)]).toEqual([false, true, ['NOTES_ID']])
    await confirm(a)
    await round()
    expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true])
  })

  it.each([
    ['the header Host', fixed('Host', 'two.example')],
    ['the address in a header', fixed('X-Notes-URL', 'https://two.example')],
    ['the value of an input', null],
  ])('keeps the key in its own address here as well after %s', async (_, header) => {
    const { a, b, round } = await computers()
    const to = (url: string, ...headers: McpValue[]) =>
      ({ ...site(url), headers: [input('X-Team'), ...headers] }) as McpSpec
    put(a, to(`https://one.example/mcp?api_key=${OTHER_KEY}`))
    await round()
    put(b, to('https://one.example/v2/mcp'))
    await round()
    expect([isSent(a, 'example/v2'), isSent(a, OTHER_KEY)]).toEqual([true, true])
    if (header) put(b, to('https://one.example/v2/mcp', header))
    else await type(b, 'other', 'X-Team')
    await round()
    expect([isSent(a, OTHER_KEY), heldBy(a)]).toEqual([false, ['?api_key']])
    await confirm(a)
    expect(isSent(a, OTHER_KEY)).toBe(true)
  })

  it.each([
    ['X-Notes-URL', false],
    ['Host', false],
    ['X-Notes-URL', true],
    ['HOST', true],
    ['PGHOST', true],
    ['BASEURL', true],
    ['PROXY', true],
  ])('keeps its key here once its input %s is another (kept like a key: %s)', async (name, own) => {
    const { a, b, round } = await computers()
    const isHeader = name.startsWith('X-') || name === 'Host'
    const more = input(name, own)
    put(
      a,
      isHeader
        ? site('https://one.example/mcp', more)
        : run('notes', [], [input('NOTES_KEY', true), more]),
    )
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, [name]: 'one.example' } })
    await round()
    expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([true, true])
    await type(b, 'two.example', name)
    await round()
    expect([isSent(a, KEY), isSent(b, KEY)]).toEqual([false, false])
  })
})

describe('the values of a server that is not here yet', () => {
  const other = {
    ...server(at(ONE)),
    id: 'manual:22222222-3c1e-4d7a-9b52-0d7f6f0a4c22',
    name: 'other',
  }
  const save = (on: TestHost, value: string) =>
    on.keys.set({ serverId: other.id, values: { Authorization: value } }, 'phone')

  /** Start with neither the vault's installed server list nor the sync manager in memory. */
  async function restart(on: TestHost, gateway: FakeSyncGateway) {
    const { dir, settings } = on.device
    await on.keys.flush()
    const keys = await MarketKeys.load({
      file: marketKeysFile(dir),
      cipher: NO_SYSTEM_ENCRYPTION,
      plainTextAllowed: true,
      servers: () => settings.get().marketplace.mcp,
      changed: () => {},
      log: createLogger('mcp-key-targets'),
    })
    await keys.flush()
    on.keys = keys
    settings.onChange((_, changed, removed) => {
      if (changed.has('marketplace')) keys.prune(removed)
    })
    on.adapter = new DesktopLocalSyncAdapter({ userDataPath: dir, settings, marketKeys: keys })
    return { ...on, ...approving(on, gateway, 'dev-b') }
  }

  it.each(['backup', 'apply', 'partial', 'exit'])(
    'can retry a command approval after an interruption (%s)',
    async (when) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      put(a, command(['first']))
      await settle(a.sync, sync)
      await approve()
      put(a, command(['next']))
      await settle(a.sync, sync)
      const [card] = await sync.listPendingApprovals()
      const ids = [card!.id]
      if (when === 'exit') {
        const file = join(b.device.dir, 'sync', 'acc', 'approvals.json')
        const gate = JSON.parse(await readFile(file, 'utf8'))
        gate.entries[0].status = 'approved'
        gate.entries[0].decidedAt = Date.now()
        await writeFile(file, JSON.stringify(gate))
      } else {
        if (when === 'backup') {
          const store = (sync as unknown as { backupStore: { readIndex(): Promise<unknown> } })
            .backupStore
          vi.spyOn(store, 'readIndex').mockRejectedValueOnce(Error('busy'))
        } else {
          const write = b.adapter.applyRemoteChanges.bind(b.adapter)
          vi.spyOn(b.adapter, 'applyRemoteChanges').mockImplementationOnce(async (batch) => {
            if (when === 'partial') await write(batch)
            throw Error('busy')
          })
        }
        await expect(sync.approveExecutables(ids)).rejects.toThrow()
        expect((await sync.listPendingApprovals()).map((item) => item.id)).toEqual(ids)
      }
      const again = await restart(b, gateway)
      expect((await again.sync.listPendingApprovals()).map((item) => item.id)).toEqual(ids)
      expect(await again.sync.approveExecutables(ids)).toHaveLength(1)
      await settle(again.sync, a.sync)
      expect(argsOf(again)).toEqual(['next'])
      expect(await again.sync.listPendingApprovals()).toEqual([])
    },
  )

  it.each(['withdraw', 'replace'])('retires a displayed approval on %s', async (change) => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['initial']))
    await settle(a.sync, sync)
    await approve()
    put(a, command(['first']))
    await settle(a.sync, sync)
    const [old] = await sync.listPendingApprovals()
    if (change === 'withdraw') put(b, serverOf(b).spec, { on: false })
    put(a, command([change === 'withdraw' ? 'initial' : 'second']))
    await settle(a.sync, sync)
    expect(await sync.approveExecutables([old!.id])).toEqual([])
    expect(argsOf(b)).toEqual(['initial'])
    if (change === 'withdraw') {
      expect(await sync.listPendingApprovals()).toEqual([])
      expect(serverOf(b).on).toBe(false)
    } else {
      const [next] = await sync.listPendingApprovals()
      expect(next?.id).not.toEqual(old!.id)
      await approve()
      expect(argsOf(b)).toEqual(['second'])
    }
  })

  function approvedCommand(on: TestHost) {
    const current = on.device.settings.get().marketplace.mcp.find((item) => item.id === ID)!
    const run = serverCommand(current, keysOf(on), {}, undefined)
    return typeof run === 'string' ? null : [run.args.join(' '), run.env.NOTES_KEY]
  }

  it.each(['new', 'update', 'restart', 'reject'])(
    'retains a key before the command is approved (%s)',
    async (mode) => {
      const { gateway, a, b, settle } = await computers()
      let client = { ...b, ...approving(b, gateway, 'dev-b') }
      const install = (spec?: McpSpec) =>
        a.device.settings.update({ marketplace: { mcp: spec ? [other, server(spec)] : [other] } })
      install(
        mode === 'update' ? { type: 'stdio', command: 'notes', args: ['old'], env: [] } : undefined,
      )
      await settle(a.sync, client.sync)
      await client.approve()
      install(command(['new']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, client.sync)
      const [card] = await client.sync.listPendingApprovals()
      expect(card).toBeDefined()
      const target = a.keys.contentsForHost().keyTargets?.[ID]
      gateway.requests.length = 0
      if (mode === 'new' || mode === 'update') await save(client, OTHER_KEY)
      if (mode === 'reject') await client.sync.rejectExecutables([card!.id])
      if (mode === 'restart' || mode === 'reject') client = await restart(b, gateway)
      await settle(client.sync, a.sync, client.sync, a.sync)
      expect(approvedCommand(a)).toEqual(['new', KEY])
      expect(client.keys.values()[ID]?.NOTES_KEY).toBe(KEY)
      expect(client.keys.contentsForHost().keyTargets?.[ID]).toEqual(target)
      expect(gateway.writes('acc', 'secrets')).toHaveLength(
        mode === 'new' || mode === 'update' ? 1 : 0,
      )
      if (mode === 'reject') {
        expect(await client.sync.listPendingApprovals()).toEqual([])
        // Offer the original target again after a different revision supersedes the rejection.
        install(command(['revised']))
        await settle(a.sync, client.sync)
        install(command(['new']))
        await settle(a.sync, client.sync)
      }
      await client.approve()
      await settle(a.sync, client.sync)
      expect(approvedCommand(client)).toEqual(['new', KEY])
      expect(gateway.writes('acc', 'secrets')).toHaveLength(
        mode === 'new' || mode === 'update' ? 1 : 0,
      )
    },
  )

  it('stay in the cloud and arrive with it once it is approved', async () => {
    const { gateway, a, b } = await computers()
    put(b, command(['serve']))
    await type(b, KEY, 'NOTES_KEY')
    await b.sync.sync()
    const sync = manager({ ...a.device, adapter: a.adapter }, gateway, 'dev-a', {
      enabledDomains: ALL,
      requireExecutableGate: true,
    })
    const { pendingApprovals } = await sync.sync()
    expect(serverOf(a)).toBeUndefined()
    await sync.sync()
    await b.sync.sync()
    expect(sentBy(b)).toEqual(['serve', KEY])
    await sync.approveExecutables(pendingApprovals.map((item) => item.id))
    await sync.sync()
    expect(sentBy(a)).toEqual(['serve', KEY])
  })

  it.each([
    ['this version', () => {}],
    ['an earlier version', asEarlierVersion],
  ])('wait with it once the host beside a key is another: %s', async (_, from) => {
    const { gateway, a, b } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['serve'], [HOST]))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_HOST: 'one.example' } })
    await a.sync.sync()
    await sync.sync()
    from(a)
    await type(a, 'two.example', HOST.name)
    expect(sentBy(a)).toBeNull()
    await a.sync.sync()
    await sync.sync()
    await approve()
    expect([sentBy(b), heldBy(b)]).toEqual([null, ['NOTES_KEY']])
    await confirm(b)
    expect(sentBy(b)).toEqual(['serve', KEY])
  })
})

describe('a key that comes along with its server', () => {
  const own = (key: string, version: string, ...env: McpValue[]): McpSpec => ({
    type: 'stdio',
    command: 'npx',
    args: ['-y', `notes@${version}`, '--header', `Authorization: Bearer ${key}`],
    env,
  })
  const URL_OF = (host: string): McpValue => ({ name: 'NOTES_URL', value: `https://${host}` })
  const NAME = '--header Authorization'
  /** The key that goes to the command from here now. */
  const keyOf = (on: TestHost): string | undefined => {
    const run = serverCommand(serverOf(on), keysOf(on), {}, undefined)
    return typeof run === 'string' ? 'waits' : run.args.at(-1)?.replace(/^.* /, '')
  }

  it('waits for the user here, and so does the next one until then', async () => {
    const { a, b, round } = await computers()
    put(a, own(KEY, '1.0.1'))
    await round()
    expect([keyOf(a), keyOf(b), heldBy(b)]).toEqual([KEY, 'waits', [NAME]])
    put(a, own('fixture-key-0003', '1.0.1'))
    await round()
    expect([keyOf(a), keyOf(b)]).toEqual(['fixture-key-0003', 'waits'])
    await confirm(b)
    // From then on another one in its place goes there too, with another version as well.
    put(a, own(OTHER_KEY, '1.0.2'))
    await round()
    expect([keyOf(a), keyOf(b)]).toEqual([OTHER_KEY, OTHER_KEY])
    put(a, own(KEY, '1.0.2', URL_OF('two.example')))
    await round()
    expect([keyOf(a), keyOf(b)]).toEqual([KEY, 'waits'])
  })

  it('waits when the server was here without one', async () => {
    const { a, b, round } = await computers()
    const site = (url: string): McpSpec => ({ ...at(url), headers: [] }) as McpSpec
    put(a, site(ONE))
    await round()
    // Sync knows no key in it, so it comes along.
    put(a, site(`${ONE}?notes-key=${KEY}`))
    await round()
    expect([heldBy(a), heldBy(b)]).toEqual([[], ['?notes-key']])
  })

  it('goes on with an approved command that shows all there is', async () => {
    const { gateway, a, b } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, own(KEY, '1.0.1'))
    await a.sync.sync()
    await sync.sync()
    await approve()
    expect(keyOf(b)).toBe(KEY)
  })

  it.each([
    ['a variable', [URL_OF('one.example')], [URL_OF('two.example')]],
    ['the value of an input', [HOST], [HOST]],
  ])('waits after an approval that does not show %s', async (_, before, after) => {
    const { gateway, a, b } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, own(KEY, '1.0.1', ...before))
    put(a, own(KEY, '1.0.1', ...after))
    if (after[0] === HOST) await type(a, 'two.example', HOST.name)
    await a.sync.sync()
    await sync.sync()
    await approve()
    expect([keyOf(a), keyOf(b), heldBy(b)]).toEqual(['waits', 'waits', [NAME]])
  })

  it('waits like the one that it takes the place of', async () => {
    const { a, b, settle, round } = await computers()
    put(a, own(KEY, '1.0.1', HOST))
    await round()
    await confirm(b)
    put(a, own(OTHER_KEY, '1.0.1', HOST))
    await settle(a.sync)
    // The host arrives first, and the key that was typed for the one before it.
    await type(a, 'two.example', HOST.name)
    const { secretsVault } = await a.adapter.readLocalInput()
    const lists = secretsVault!.mcpTargets![ID]
    await b.keys.applySyncSecrets({
      mcpValues: secretsVault!.mcpValues,
      mcpTargets: { [ID]: lists! },
    })
    expect([keyOf(a), keyOf(b)]).toEqual(['waits', 'waits'])
    await settle(b.sync)
    expect([JSON.stringify(serverOf(b)).includes(OTHER_KEY), keyOf(b)]).toEqual([true, 'waits'])
  })
})

describe('the values of a server that is an earlier one here', () => {
  const takes = (version: string, ...more: McpValue[]): McpSpec => ({
    type: 'stdio',
    command: 'npx',
    args: ['-y', `notes@${version}`],
    env: [input('NOTES_KEY', true), ...more],
  })

  it.each([
    ['a key', KEY],
    ['no key', null],
  ])('wait to be confirmed, where it had %s', async (_, had) => {
    const { gateway, a, b } = await computers()
    const sync = manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
      enabledDomains: ALL,
      requireExecutableGate: true,
    })
    const approve = async () => {
      const waiting = await sync.listPendingApprovals()
      await sync.approveExecutables(waiting.map(({ id }) => id))
    }
    put(a, takes('1.0.1'))
    if (had) await type(a, had, 'NOTES_KEY')
    await a.sync.sync()
    await sync.sync()
    await approve()
    await sync.sync()
    const keyOf = (on: TestHost) => {
      const sent = serverCommand(serverOf(on), keysOf(on), {}, undefined)
      return typeof sent === 'string' ? 'waits' : sent.env.NOTES_KEY
    }
    expect(keyOf(b)).toBe(had ?? undefined)

    // The next version takes a host too, and this key is for that host.
    put(a, takes('1.1.0', HOST))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: OTHER_KEY, NOTES_HOST: 'a.example' } })
    await a.sync.sync()
    await sync.sync()
    expect([serverOf(b).spec, keyOf(b)]).toEqual([takes('1.0.1'), 'waits'])
    b.keys.prune()
    await b.keys.flush()
    expect(keyOf(b)).toBe('waits')
    await approve()
    await sync.sync()
    await confirm(b)
    expect([serverOf(b).spec, keyOf(b)]).toEqual([takes('1.1.0', HOST), OTHER_KEY])
  })
})

describe('the key of a command that was changed on another computer', () => {
  async function approving() {
    const all = await computers()
    const { a, b, gateway, round } = all
    put(a, command(['serve']))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    const sync = manager({ ...a.device, adapter: a.adapter }, gateway, 'dev-a', {
      enabledDomains: ALL,
      requireExecutableGate: true,
    })
    const change = async (spec: McpSpec) => {
      put(b, spec)
      await b.sync.sync()
      return (await sync.sync()).pendingApprovals.map((item) => item.id)
    }
    return { ...all, sync, change }
  }

  it('waits to be confirmed here', async () => {
    const { a, b, round } = await computers()
    put(a, command(['serve']))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    put(b, command(['serve', '--other']))
    await round()
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_KEY']])
    await confirm(a)
    expect(sentBy(a)).toEqual(['serve --other', KEY])
  })

  it('waits as well when it is no key there by now, also on a computer that is new', async () => {
    const { gateway, a, b, round } = await computers()
    put(a, command(['serve']))
    await type(a, KEY, 'NOTES_KEY')
    await round()
    const [input] = (command([]) as Extract<McpSpec, { type: 'stdio' }>).env
    const env = [{ ...input, secret: false } as McpValue]
    put(b, { type: 'stdio', command: 'notes', args: ['serve', '--other'], env })
    await round()
    const c = await host(gateway, 'dev-c', a, ALL)
    await c.sync.sync()
    for (const each of [a, b, c]) {
      expect(serverOf(each).spec).toMatchObject({ args: ['serve', '--other'], env })
      expect([sentBy(each), heldBy(each)]).toEqual([null, ['NOTES_KEY']])
    }
    await confirm(a)
    expect(sentBy(a)).toEqual(['serve --other', KEY])
  })

  it('writes nothing more for the values beside it that are no keys', async () => {
    const { gateway, a, b, round } = await computers(['secrets'])
    put(a, command(['serve'], [HOST]))
    put(b, command(['serve', '--other'], [HOST]))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_HOST: 'one.example' } })
    await a.sync.sync()
    const written = gateway.writes('acc', 'secrets')
    expect(written).toHaveLength(1)
    await round()
    expect([heldBy(a), heldBy(b)]).toEqual([[], ['NOTES_KEY']])
    expect(gateway.writes('acc', 'secrets')).toEqual(written)
  })

  it('is no reason to ask about a conflict again where it was let go to that command', async () => {
    const { a, b } = await computers(['secrets'])
    put(a, command(['serve']))
    put(b, command(['serve']))
    await type(a, KEY, 'NOTES_KEY')
    await a.sync.sync()
    await type(b, OTHER_KEY, 'NOTES_KEY')
    const [conflict, ...others] = (await b.sync.sync()).conflicts
    expect(others).toEqual([])
    await b.sync.resolveConflict(conflict!.id, 'local')
    put(a, command(['serve', '--other']))
    await confirm(a)
    await a.sync.sync()
    expect((await b.sync.sync()).conflicts).toEqual([])
    await a.sync.sync()
    expect([sentBy(a), sentBy(b)]).toEqual([null, ['serve', OTHER_KEY]])
  })

  it('is confirmed with the command where that is approved', async () => {
    const { a, sync, change } = await approving()
    const ids = await change(command(['serve', '--other']))
    expect(sentBy(a)).toEqual(['serve', KEY])
    await sync.approveExecutables(ids)
    expect(sentBy(a)).toEqual(['serve --other', KEY])
  })

  it('is still asked for when the approval did not show what changed', async () => {
    const { a, sync, change } = await approving()
    const elsewhere = [{ name: 'NOTES_URL', value: 'https://two.example' }]
    await sync.approveExecutables(await change(command(['serve', '--other'], elsewhere)))
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_KEY']])
    // Nor does a later one, which leaves that as it is.
    await sync.approveExecutables(await change(command(['serve', '--third'], elsewhere)))
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_KEY']])
  })

  it('is still asked for when another value of the command came with the approved one', async () => {
    const { a, b, round, gateway } = await computers()
    put(a, command(['serve'], [HOST]))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_HOST: 'one.example' } })
    await round()
    expect(sentBy(b)).toEqual(['serve', KEY])
    const sync = manager({ ...a.device, adapter: a.adapter }, gateway, 'dev-a', {
      enabledDomains: ALL,
      requireExecutableGate: true,
    })
    put(b, command(['serve', '--other'], [HOST]))
    await b.keys.set({ serverId: ID, values: { NOTES_HOST: 'two.example' } })
    await b.sync.sync()
    const { pendingApprovals } = await sync.sync()
    expect(sentBy(a)).toBeNull()
    await sync.approveExecutables(pendingApprovals.map((item) => item.id))
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_KEY']])
    await confirm(a)
    expect(sentBy(a)).toEqual(['serve --other', KEY])
  })

  it.each([
    ['another value', (b) => type(b, 'two.example', 'NOTES_HOST')],
    ['no value', (b) => b.keys.set({ serverId: ID, values: { NOTES_HOST: null } })],
    [
      'no such variable',
      (b) => {
        const spec = serverOf(b).spec as Extract<McpSpec, { type: 'stdio' }>
        put(b, { ...spec, env: spec.env.filter(({ name }) => name !== HOST.name) })
      },
    ],
    [
      'a value with another start',
      (b) => put(b, command(argsOf(b), [{ ...HOST, prefix: 'https://two.example/' }])),
    ],
    [
      'a value that is called a key',
      (b) => put(b, command(argsOf(b), [{ ...HOST, secret: true }])),
    ],
    [
      'one key more',
      (b) => put(b, command(argsOf(b), [HOST, { ...HOST, name: 'NOTES_TEAM', secret: true }])),
    ],
  ] as [string, (b: TestHost) => unknown][])(
    'waits as well, also when the command itself holds it, once it has %s beside it',
    async (_, change) => {
      const { a, b, round } = await computers()
      put(a, command(['serve'], [HOST]))
      await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, NOTES_HOST: 'one.example' } })
      put(a, command(['serve', '--api-key', OTHER_KEY], [HOST]))
      await confirm(a)
      await round()
      const sent = [`serve --api-key ${OTHER_KEY}`, KEY]
      expect(sentBy(a)).toEqual(sent)

      await change(b)
      await round()
      expect(sentBy(a)).toBeNull()
      expect(heldBy(a)).toEqual(expect.arrayContaining(['NOTES_KEY', '--api-key']))
      const { secretsVault } = await a.adapter.readLocalInput()
      expect(JSON.stringify(secretsVault!.mcpTargets)).not.toContain(OTHER_KEY)
      await confirm(a)
      expect(sentBy(a)).toEqual(sent)
      await round()
      expect(sentBy(a)).toEqual(sent)
    },
  )

  it('waits in the command itself until it is typed anew, whatever its variable is called', async () => {
    const { a } = await computers()
    const holding = (name: string, value: string): unknown =>
      put(a, command(['serve'], [HOST, { name, value }]))
    holding('NOTES_TOKEN', OTHER_KEY)
    await type(a, KEY, 'NOTES_KEY')
    expect(sentBy(a)).toEqual(['serve', KEY])
    await type(a, 'two.example', 'NOTES_HOST')
    await type(a, KEY, 'NOTES_KEY')
    expect(heldBy(a)).toEqual(['NOTES_TOKEN'])
    holding('NOTES_SECRET', OTHER_KEY)
    // What the command gets under another name, it can take for something else.
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_KEY', 'NOTES_SECRET']])
    await type(a, KEY, 'NOTES_KEY')
    expect([sentBy(a), heldBy(a)]).toEqual([null, ['NOTES_SECRET']])
    holding('NOTES_SECRET', 'fixture-key-0003')
    expect(sentBy(a)).toEqual(['serve', KEY])
  })
})
