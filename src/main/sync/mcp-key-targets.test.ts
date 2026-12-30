// The keys of an MCP server are for the address their user gave them for. A server that arrives
// with another address, or with another command, keeps them here and waits for its user.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigSyncDomain } from '@shared/config-sync'
import type { MarketServer, McpSpec, McpValue } from '@shared/marketplace'
import { heldKeys, withoutTargets, type KeyTargets } from '@shared/yuyu/mcp-key-targets'
import {
  heldKeyState,
  parseMarketKeys,
  serverCommand,
  serverHeaders,
} from '../../agent-host/marketplace/servers'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager, PersistedSyncState } from './manager'
import { manager, removeDevices, gatewayBackend } from './test-devices'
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

const serverOf = (on: TestHost): MarketServer =>
  on.device.settings.get().marketplace.mcp.find((item) => item.id === ID)!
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
  for (const on of [a, b]) {
    on.device.settings.onChange((_, changed, uninstalled) => {
      if (changed.has('marketplace')) on.keys.prune(uninstalled)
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

  it.each([false, true])(
    'carries a clear across another edit until the input is refilled (%s)',
    async (refill) => {
      const { a, b, gateway, round, settle } = await computers()
      put(a, command(['same'], [input('ALT', true)]))
      await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, ALT: OTHER_KEY } })
      await round()
      await a.keys.set({ serverId: ID, values: { ALT: null } })
      await settle(a.sync)
      expect(a.keys.mcpClears()).toEqual([])
      const again = manager({ ...a.device, adapter: a.adapter }, gateway, 'dev-a', {
        enabledDomains: ALL,
      })
      await type(a, OTHER_KEY, 'NOTES_KEY')
      if (refill) await type(a, 'fixture-new', 'ALT')
      await settle(again, b.sync, again, b.sync)
      expect(b.keys.values()[ID]?.NOTES_KEY).toBe(OTHER_KEY)
      expect(b.keys.values()[ID]?.ALT).toBe(refill ? 'fixture-new' : undefined)
      const { itemId, schemaVersion, blob } = gateway.item('acc', 'mcp-values')
      const { masterKey } = (await a.device.keys.loadKey('acc'))!
      const data = decryptSyncJson<{ mcpClears: string[] }>({
        domain: 'secrets',
        itemId,
        schemaVersion,
        masterKey,
        accountId: 'acc',
        ciphertext: blob,
      })
      expect(data.mcpClears).toEqual(refill ? [] : ['ALT'])
    },
  )

  it.each(['local', 'remote'] as const)(
    'asks once about a declared input missing after a legacy clear (%s)',
    async (choice) => {
      const { a, b, gateway, round, settle } = await computers()
      put(a, command(['same'], [input('ALT', true)]))
      await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, ALT: OTHER_KEY } })
      await round()
      if (choice === 'local') await legacy(b)
      await b.keys.set({ serverId: ID, values: { ALT: null } })
      await b.keys.flush()
      // 0.2.17 did not record clears. A downgrade may have left newer sync metadata.
      const file = marketKeysFile(b.device.dir)
      const saved = JSON.parse(await readFile(file, 'utf8'))
      delete saved.contents.mcpClears
      await writeFile(file, JSON.stringify(saved))
      const again = await restart(b, gateway)
      const { conflicts } = await again.sync.sync()
      expect(again.keys.values()[ID]).toEqual({ NOTES_KEY: KEY })
      expect(conflicts).toMatchObject([{ domain: 'secrets' }])
      expect(a.keys.values()[ID]?.ALT).toBe(OTHER_KEY)
      await again.sync.resolveConflict(conflicts[0]!.id, choice)
      const next = await restart(b, gateway)
      await settle(next.sync, a.sync, next.sync, a.sync)
      expect(await next.sync.listConflicts()).toEqual([])
      for (const on of [a, next]) {
        expect(on.keys.values()[ID]?.ALT).toBe(choice === 'remote' ? OTHER_KEY : undefined)
        expect(on.keys.values()[ID]?.NOTES_KEY).toBe(KEY)
      }
    },
  )

  it.each(['reject', 'restart', 'upgrade'])(
    'sends an edited key after rejecting the command (%s)',
    async (mode) => {
      const { gateway, a, b, settle } = await computers()
      const { sync: first, approve } = approving(b, gateway, 'dev-b')
      let sync = first
      put(a, command(['initial']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync)
      await approve()
      put(a, command(['remote']))
      await settle(a.sync, sync)
      const [card] = await sync.listPendingApprovals()
      await sync.rejectExecutables([card!.id])
      if (mode === 'upgrade') await legacy(b)
      if (mode !== 'reject') {
        const again = await restart(b, gateway)
        sync =
          mode === 'upgrade'
            ? again.sync
            : manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
                enabledDomains: ['secrets'],
              })
      }
      await type(b, OTHER_KEY, 'NOTES_KEY')
      expect(await sync.pendingLocalChanges()).not.toBeNull()
      gateway.requests.length = 0
      await settle(sync, a.sync, sync, a.sync)
      expect(a.keys.values()[ID]?.NOTES_KEY).toBe(OTHER_KEY)
      expect(sentBy(a)).toBeNull()
      expect(sentBy(b)).toEqual(['initial', OTHER_KEY])
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
      expect(await sync.pendingLocalChanges()).toBeNull()
      await settle(sync, a.sync)
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
    },
  )

  it('keeps a losing command input local without blocking another key', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['initial']))
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    await approve()
    put(a, command(['remote']))
    put(b, command(['local'], [input('ALT', true)]))
    await type(b, 'fixture-local', 'ALT')
    await settle(a.sync)
    const { conflicts } = await sync.sync()
    const clash = conflicts.find((c) => c.domain === 'mcp')
    expect(clash).toBeDefined()
    await sync.resolveConflict(clash!.id, 'remote')
    await approve()
    expect(argsOf(b)).toEqual(['remote'])
    await type(b, OTHER_KEY, 'NOTES_KEY')
    expect(await sync.pendingLocalChanges()).not.toBeNull()
    gateway.requests.length = 0
    await settle(sync, a.sync, sync, a.sync)
    expect(a.keys.values()[ID]).toEqual({ NOTES_KEY: OTHER_KEY })
    expect(b.keys.values()[ID]).toEqual({ NOTES_KEY: OTHER_KEY, ALT: 'fixture-local' })
    expect(await sync.pendingLocalChanges()).toBeNull()
    await settle(sync, a.sync)
    expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
    const { itemId, schemaVersion, blob } = gateway.item('acc', 'mcp-values')
    const { masterKey } = (await a.device.keys.loadKey('acc'))!
    const data = decryptSyncJson<{ keyTargets: KeyTargets }>({
      domain: 'secrets',
      itemId,
      schemaVersion,
      masterKey,
      accountId: 'acc',
      ciphertext: blob,
    })
    expect(data.keyTargets).not.toHaveProperty('ALT')
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync, a.sync, sync)
    expect(b.keys.values()[ID]).toEqual({ NOTES_KEY: KEY, ALT: 'fixture-local' })
    expect(a.keys.values()[ID]).toEqual({ NOTES_KEY: KEY })
  })

  it('does not turn a synced server removal into a local input clear', async () => {
    const { a } = await computers()
    put(a, at(ONE))
    await type(a, KEY)
    a.device.settings.update({ marketplace: { mcp: [] } }, { synced: true })
    await a.keys.flush()
    expect(a.keys.values()[ID]?.Authorization).toBe(KEY)
    expect(a.keys.mcpClears()).toEqual([])
  })

  it('asks before restoring a value cleared offline before the very first pull', async () => {
    const { a, b, settle } = await computers(['secrets'])
    put(a, at(ONE))
    put(b, at(ONE))
    await type(a, KEY)
    await settle(a.sync)
    await type(b, OTHER_KEY)
    await b.keys.set({ serverId: ID, values: { Authorization: null } })
    const result = await b.sync.sync()
    expect(b.keys.values()[ID]).toBeUndefined()
    expect(result.conflicts).toHaveLength(1)
    await b.sync.resolveConflict(result.conflicts[0]!.id, 'remote')
    await settle(b.sync, a.sync)
    expect(b.keys.values()[ID]?.Authorization).toBe(KEY)
    expect(b.keys.mcpClears()).toEqual([])
  })

  it('keeps ordinary sync request and write counts stable', async () => {
    const { gateway, a, b, settle, round } = await computers()
    gateway.requests.length = 0
    const count = (which: 'settings' | 'keys' | 'sync') =>
      [a, b].map((on) => {
        const key = which === 'sync' ? 'saveState' : 'save'
        const obj = which === 'settings' ? on.device.settings : on[which]
        return vi.spyOn(obj as unknown as Record<string, () => void>, key)
      })
    const counters = [count('settings'), count('keys'), count('sync')]
    const sample = () => {
      const writes = counters.map((group) =>
        group.reduce((value, spy) => {
          const n = spy.mock.calls.length
          spy.mockClear()
          return value + n
        }, 0),
      )
      return [gateway.requests.splice(0).length, ...writes]
    }
    put(a, at(ONE))
    await type(a, KEY)
    await round()
    expect(sample()).toEqual([14, 2, 2, 5])
    await settle(a.sync, b.sync)
    expect(sample()).toEqual([4, 0, 0, 2])
    await type(a, OTHER_KEY)
    await round()
    expect(sample()).toEqual([10, 0, 2, 4])
  })

  async function legacy(on: TestHost) {
    const file = join(on.device.dir, 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(file, 'utf8')) as PersistedSyncState
    for (const pending of Object.values(state.stagedExecutables)) delete pending.localMcp
    for (const entry of Object.values(state.items)) {
      delete entry.mcpNames
      delete entry.mcpAdded
    }
    await writeFile(file, JSON.stringify(state))
  }

  it('sends the new input with the local command after rejecting a pending update', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['initial']))
    await settle(a.sync, sync)
    await approve()
    put(a, command(['incoming']))
    await settle(a.sync, sync)
    const [card] = await sync.listPendingApprovals()
    put(b, command(['local'], [input('EXTRA', true)]))
    await type(b, KEY, 'EXTRA')
    gateway.requests.length = 0
    await settle(sync)
    expect(gateway.writes('acc', 'secrets')).toEqual([])
    await sync.rejectExecutables([card!.id])
    await settle(sync, a.sync)
    expect(argsOf(a)).toEqual(['local'])
    expect(a.keys.values()[ID]?.EXTRA).toBe(KEY)
  })

  it('holds inputs added to a competing command until that command is settled', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    const install = (on: TestHost, args: string, env: McpValue[] = []) =>
      on.device.settings.update({
        marketplace: {
          mcp: [other, server({ type: 'stdio', command: 'notes', args: [args], env })],
        },
      })
    install(a, 'initial')
    await settle(a.sync, sync)
    await approve()
    install(a, 'remote')
    await settle(a.sync, sync)
    install(b, 'local', [input('LOCAL', true)])
    await type(b, KEY, 'LOCAL')
    gateway.requests.length = 0
    await sync.sync({ automatic: true })
    expect(gateway.writes('acc', 'secrets')).toEqual([])
    await settle(a.sync)
    await save(a, OTHER_KEY)
    await settle(a.sync)
    await sync.sync()
    expect(b.keys.values()[ID]?.LOCAL).toBe(KEY)
    expect(a.keys.values()[ID]).toBeUndefined()
  })

  it('keeps values on upgrade after two pending first installs', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync } = approving(b, gateway, 'dev-b')
    put(a, command(['first']))
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    put(a, command(['second']))
    await settle(a.sync, sync)
    await legacy(b)
    const again = await restart(b, gateway)
    await again.approve()
    await settle(a.sync, again.sync)
    for (const on of [a, again]) {
      expect(argsOf(on)).toEqual(['second'])
      expect(on.keys.values()[ID]?.NOTES_KEY).toBe(KEY)
      // Approving a different command must not transfer the key to that command.
      expect(sentBy(on)).toBeNull()
    }
  })

  it.each([true, false])(
    'recovers a single field pruned by an older vault before upgrade (secret %s)',
    async (secret) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      a.device.settings.update({ marketplace: { mcp: [other, server(command(['old']))] } })
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync)
      await approve()
      a.device.settings.update({
        marketplace: { mcp: [other, server(command(['new'], [input('EXTRA', secret)]))] },
      })
      await type(a, OTHER_KEY, 'EXTRA')
      await settle(a.sync, sync)
      await save(b, KEY)
      await legacy(b)
      await b.keys.flush()
      const file = marketKeysFile(b.device.dir)
      const saved = JSON.parse(await readFile(file, 'utf8')) as {
        contents: {
          values: Record<string, Record<string, string>>
          keyTargets: Record<string, KeyTargets>
        }
      }
      delete saved.contents.values[ID]!.EXTRA
      delete saved.contents.keyTargets[ID]!.EXTRA
      await writeFile(file, JSON.stringify(saved))
      const again = await restart(b, gateway)
      await again.approve()
      await settle(a.sync, again.sync)
      for (const on of [a, again])
        expect(on.keys.values()[ID]).toEqual({ NOTES_KEY: KEY, EXTRA: OTHER_KEY })
    },
  )

  it('keeps the uninstall across an upgrade and a restart before the first sync', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['initial']))
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    await approve()
    put(a, command(['first']))
    await settle(a.sync, sync)
    await legacy(b)
    const upgraded = await restart(b, gateway)
    upgraded.device.settings.update({ marketplace: { mcp: [] } })
    await upgraded.keys.flush()
    const again = await restart(b, gateway)
    expect(again.keys.mcpClears()).toHaveLength(1)
    put(a, command(['second']))
    await settle(a.sync, again.sync, a.sync, again.sync)
    for (const on of [a, again]) expect(on.keys.values()[ID]).toBeUndefined()
    expect(gateway.writes('acc', 'secrets').filter((w) => w.startsWith('DELETE'))).toHaveLength(1)
  })

  it('persists a secrets-only uninstall immediately after the first upload', async () => {
    const { gateway, a, b, settle } = await computers(['secrets'])
    put(a, at(ONE))
    put(b, at(ONE))
    await type(a, KEY)
    await settle(a.sync, b.sync)
    a.device.settings.update({ marketplace: { mcp: [] } })
    await a.keys.flush()
    const again = await restart(a, gateway)
    expect(again.keys.mcpClears()).toContainEqual(
      expect.objectContaining({ serverId: ID, name: INPUT.name }),
    )
    const sync = manager({ ...again.device, adapter: again.adapter }, gateway, 'dev-a', {
      enabledDomains: ['secrets'],
    })
    await settle(sync, b.sync, sync)
    expect(b.keys.values()[ID]).toBeUndefined()
    expect(await sync.pendingLocalChanges()).toBeNull()
  })

  it.each(['declared', 'added', 'added twice', 'removed'])(
    'checks a legacy missing field against the command (%s)',
    async (caseName) => {
      const { a, b, gateway, settle } = await computers()
      const extra = input('EXTRA', true)
      const added = caseName.startsWith('added')
      put(a, command(['first'], added ? [] : [extra]))
      await type(a, KEY, 'NOTES_KEY')
      if (!added) await type(a, OTHER_KEY, 'EXTRA')
      await settle(a.sync, b.sync)
      put(a, command(['second'], caseName === 'removed' ? [] : [extra]))
      if (added) await type(a, OTHER_KEY, 'EXTRA')
      await settle(a.sync)
      if (caseName === 'added twice') {
        put(a, command(['third'], [extra]))
        await settle(a.sync)
      }
      const vault = gateway.vault('acc')
      const { itemId, schemaVersion, blob, etag } = gateway.item('acc', 'mcp-values')
      const { masterKey } = (await a.device.keys.loadKey('acc'))!
      const params = {
        domain: 'secrets' as const,
        itemId,
        schemaVersion,
        vaultGeneration: vault.generation,
      }
      const from = { ...params, masterKey, accountId: 'acc' }
      const payload = decryptSyncJson<{
        value: { values: Record<string, string> }
        deviceId: string
        mcpClears?: string[]
      }>({ ...from, ciphertext: blob })
      delete payload.mcpClears
      delete payload.value.values.EXTRA
      payload.deviceId = 'dev-b'
      const { ciphertext } = encryptSyncJson({ ...from, payload })
      const written = await gatewayBackend(gateway, 'acc', 'dev-b').put({
        ...params,
        deviceId: 'dev-b',
        ifMatch: etag,
        keyId: vault.keyId!,
        ciphertext,
      })
      expect(written.ok).toBe(true)
      const { conflicts } = await a.sync.sync()
      expect(a.keys.values()[ID]?.NOTES_KEY).toBe(KEY)
      expect(a.keys.values()[ID]?.EXTRA).toBe(caseName === 'declared' ? undefined : OTHER_KEY)
      expect(conflicts).toHaveLength(caseName === 'declared' ? 0 : 1)
    },
  )

  it('sends a partial clear and settles only the cleared input', async () => {
    const { a, b, gateway, round } = await computers()
    put(a, command(['serve'], [input('EXTRA', true)]))
    await a.keys.set({ serverId: ID, values: { NOTES_KEY: KEY, EXTRA: OTHER_KEY } })
    await round()
    await a.keys.set({ serverId: ID, values: { EXTRA: null } })
    await round()
    expect(a.keys.mcpClears()).toEqual([])
    expect(b.keys.values()[ID]).toEqual({ NOTES_KEY: KEY })
    const { itemId, schemaVersion, blob } = gateway.item('acc', 'mcp-values')
    const { masterKey } = (await a.device.keys.loadKey('acc'))!
    const item = decryptSyncJson<{ mcpClears: string[] }>({
      domain: 'secrets',
      itemId,
      schemaVersion,
      masterKey,
      accountId: 'acc',
      ciphertext: blob,
    })
    expect(item.mcpClears).toEqual(['EXTRA'])
  })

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

  it.each([false, true])(
    'keeps new inputs and their targets through an unrelated save and restart (old input: %s)',
    async (existing) => {
      const { gateway, a, b, settle } = await computers()
      const c = await host(gateway, 'dev-c', a, ALL)
      const { sync, approve } = approving(b, gateway, 'dev-b')
      const old = existing ? [input('OLD_KEY', true)] : []
      const before: McpSpec = { type: 'stdio', command: 'notes', args: ['old'], env: old }
      const install = (spec: McpSpec) =>
        a.device.settings.update({ marketplace: { mcp: [other, server(spec)] } })
      install(before)
      if (existing) await type(a, OTHER_KEY, 'OLD_KEY')
      await settle(a.sync, sync)
      await approve()
      install(command(['new'], old))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync, c.sync)
      expect(argsOf(b)).toEqual(['old'])
      expect(await sync.listPendingApprovals()).toHaveLength(1)
      const targets = a.keys.contentsForHost().keyTargets?.[ID]?.NOTES_KEY
      await save(b, OTHER_KEY)
      const again = await restart(b, gateway)
      await settle(again.sync, a.sync, c.sync)
      for (const on of [a, c, again]) {
        const { values, keyTargets } = on.keys.contentsForHost()
        expect(values[ID]).toEqual({
          NOTES_KEY: KEY,
          ...(existing ? { OLD_KEY: OTHER_KEY } : {}),
        })
        expect(keyTargets?.[ID]?.NOTES_KEY).toEqual(targets)
      }
      expect(argsOf(again)).toEqual(['old'])
      await again.approve()
      expect(again.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      if (!existing) expect(sentBy(again)).toEqual(['new', KEY])
    },
  )

  it.each(['rejection', 'upgrade'])(
    'keeps inputs unknown to the installed command after %s',
    async (event) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      const c = await host(gateway, 'dev-c', a, ALL)
      const install = (spec: McpSpec) =>
        a.device.settings.update({ marketplace: { mcp: [other, server(spec)] } })
      install({ type: 'stdio', command: 'notes', args: ['old'], env: [] })
      await settle(a.sync, sync)
      await approve()
      install(command(['new']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync, c.sync)
      const [pending] = await sync.listPendingApprovals()
      if (event === 'rejection') {
        await sync.rejectExecutables([pending!.id])
        await type(a, OTHER_KEY, 'NOTES_KEY')
        await settle(a.sync, sync, c.sync)
        await save(b, KEY)
      } else {
        // Earlier vaults saved undeclared inputs without a destination or a waiting list.
        await b.keys.flush()
        const file = marketKeysFile(b.device.dir)
        const saved = JSON.parse(await readFile(file, 'utf8')) as {
          contents: { waitingInputs?: unknown; keyTargets: Record<string, KeyTargets> }
        }
        delete saved.contents.waitingInputs
        const targets = saved.contents.keyTargets[ID]!
        targets.NOTES_KEY = withoutTargets(targets.NOTES_KEY!)
        await writeFile(file, JSON.stringify(saved))
      }
      const again = await restart(b, gateway)
      await save(again, OTHER_KEY)
      await settle(again.sync, a.sync, c.sync)
      expect(argsOf(again)).toEqual(['old'])
      const expected = event === 'rejection' ? OTHER_KEY : KEY
      expect(again.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(expected)
      expect(sentBy(a)).toEqual(['new', expected])
      expect(sentBy(c)).toEqual(['new', expected])
    },
  )

  it('does not delete keys for a rejected server on a cold start', async () => {
    const { gateway, a, b, settle } = await computers()
    const c = await host(gateway, 'dev-c', a, ALL)
    const { sync } = approving(b, gateway, 'dev-b')
    a.device.settings.update({ marketplace: { mcp: [other, server(command(['serve']))] } })
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync, c.sync)
    const [pending] = await sync.listPendingApprovals()
    await sync.rejectExecutables([pending!.id])
    const again = await restart(b, gateway)
    expect(serverOf(again)).toBeUndefined()
    expect(again.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
    await save(again, OTHER_KEY)
    await settle(again.sync, a.sync, c.sync, again.sync)
    expect(sentBy(a)).toEqual(['serve', KEY])
    expect(sentBy(c)).toEqual(['serve', KEY])
  })

  it.each(['disable', 'uninstall'])(
    'keeps a local %s after upgrading with a pending command and no snapshot',
    async (edit) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      put(a, command(['serve']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync)
      await approve()
      put(a, command(['update']))
      await settle(a.sync, sync)
      const file = join(b.device.dir, 'sync', 'acc', 'state.json')
      const state = JSON.parse(await readFile(file, 'utf8')) as PersistedSyncState
      for (const pending of Object.values(state.stagedExecutables)) delete pending.localMcp
      await writeFile(file, JSON.stringify(state))
      const again = await restart(b, gateway)
      expect(await again.sync.listPendingApprovals()).toHaveLength(1)
      if (edit === 'uninstall') {
        again.device.settings.update({ marketplace: { mcp: [] } })
        await again.keys.flush()
        await settle(again.sync, a.sync)
        expect(again.keys.contentsForHost().values[ID]).toBeUndefined()
        expect(a.keys.contentsForHost().values[ID]).toBeUndefined()
      } else {
        put(again, serverOf(again).spec, { on: false })
        await again.approve()
        expect(serverOf(again)).toMatchObject({ on: false, spec: { args: ['update'] } })
        await settle(a.sync)
        expect(serverOf(a).on).toBe(false)
      }
    },
  )

  it('survive saving another server key while the command awaits approval', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    a.device.settings.update({ marketplace: { mcp: [other] } })
    await save(a, KEY)
    await settle(a.sync, sync)
    a.device.settings.update({ marketplace: { mcp: [other, server(command(['serve']))] } })
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    expect(await sync.listPendingApprovals()).toHaveLength(1)
    expect(serverOf(b)).toBeUndefined()

    await save(b, OTHER_KEY)
    const saved = b.keys.contentsForHost().values[ID]
    await settle(sync, a.sync)
    expect(a.keys.contentsForHost().values[other.id]?.Authorization).toBe(OTHER_KEY)
    expect(sentBy(a)).toEqual(['serve', KEY])
    expect(saved?.NOTES_KEY).toBe(KEY)
    await approve()
    expect(sentBy(b)).toEqual(['serve', KEY])
  })

  it.each(['before', 'after'])(
    'recovers pruned values when the next sync is %s approval',
    async (when) => {
      const { gateway, a, b, settle } = await computers()
      put(a, command(['serve']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, approving(b, gateway, 'dev-b').sync)
      expect(b.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      // An earlier version could have pruned the values locally.
      await b.keys.applySyncSecrets({ mcpValues: { [ID]: null } })
      const { sync, approve } = approving(b, gateway, 'dev-b')
      if (when === 'before') await settle(sync, a.sync)
      await approve()
      await settle(a.sync)
      expect(sentBy(a)).toEqual(['serve', KEY])
      expect(sentBy(b)).toEqual(['serve', KEY])
    },
  )

  it.each(['clear', 'uninstall'])('syncs an explicit %s during a pending update', async (how) => {
    const { gateway, a, b, settle } = await computers()
    const c = await host(gateway, 'dev-c', a, ALL)
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['serve']))
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    await approve()
    expect(sentBy(b)).toEqual(['serve', KEY])
    put(a, command(['update']))
    await settle(a.sync, sync, c.sync)
    expect(c.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
    expect(await sync.listPendingApprovals()).toHaveLength(1)
    if (how === 'clear') await b.keys.set({ serverId: ID, values: { NOTES_KEY: null } })
    else b.device.settings.update({ marketplace: { mcp: [] } })
    await b.keys.flush()
    await settle(sync, a.sync, c.sync)
    expect(a.keys.contentsForHost().values[ID]).toBeUndefined()
    expect(c.keys.contentsForHost().values[ID]).toBeUndefined()
  })

  it.each(['before', 'after'])(
    'restores a first install staged by 0.2.17 with a sync %s approval',
    async (when) => {
      const { gateway, a, b, settle } = await computers()
      put(a, command(['serve']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, approving(b, gateway, 'dev-b').sync)
      expect(b.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      const file = join(b.device.dir, 'sync', 'acc', 'state.json')
      const state = JSON.parse(await readFile(file, 'utf8')) as PersistedSyncState
      for (const pending of Object.values(state.stagedExecutables)) delete pending.localMcp
      await writeFile(file, JSON.stringify(state))
      const again = await restart(b, gateway)
      expect(serverOf(again)).toBeUndefined()
      gateway.requests.length = 0
      if (when === 'before') await settle(again.sync, a.sync)
      await again.approve()
      await settle(a.sync, again.sync)
      expect(gateway.writes('acc', 'secrets').filter((r) => r.startsWith('DELETE'))).toEqual([])
      expect(sentBy(a)).toEqual(['serve', KEY])
      expect(sentBy(again)).toEqual(['serve', KEY])
    },
  )

  it.each(['unresolved command', 'remote command', 'remote key'])(
    'preserves a new input through a conflict and an unrelated save (%s)',
    async (choice) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      const install = (on: TestHost, spec: McpSpec) =>
        on.device.settings.update({ marketplace: { mcp: [other, server(spec)] } })
      const keyConflict = choice === 'remote key'
      const env = keyConflict ? [input('OLD_KEY', true)] : []
      const old: McpSpec = { type: 'stdio', command: 'notes', args: ['old'], env }
      install(a, old)
      if (keyConflict) await type(a, OTHER_KEY, 'OLD_KEY')
      await settle(a.sync, sync)
      await approve()
      install(a, command(['new'], env))
      await type(a, KEY, 'NOTES_KEY')
      if (keyConflict) await type(b, 'local-value', 'OLD_KEY')
      else install(b, { ...old, args: ['local'] })
      await settle(a.sync)
      const { conflicts } = await sync.sync()
      const clash = conflicts.find((c) => c.domain === (keyConflict ? 'secrets' : 'mcp'))
      expect(clash).toBeDefined()
      if (choice !== 'unresolved command') {
        await sync.resolveConflict(clash!.id, 'remote')
        expect(await sync.listPendingApprovals()).toHaveLength(1)
      }
      expect(b.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      const targets = b.keys.contentsForHost().keyTargets?.[ID]?.NOTES_KEY
      await save(b, OTHER_KEY)
      expect(b.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      const again = await restart(b, gateway)
      await again.sync.sync()
      await a.sync.sync()
      expect(argsOf(again)).toEqual([keyConflict ? 'old' : 'local'])
      expect(again.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
      expect(again.keys.contentsForHost().keyTargets?.[ID]?.NOTES_KEY).toEqual(targets)
      expect(a.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(KEY)
    },
  )

  it.each(['same key', 'changed key'])(
    'keeps an offline uninstall through a second pending command (%s)',
    async (change) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      put(a, command(['initial']))
      await type(a, KEY, 'NOTES_KEY')
      await settle(a.sync, sync)
      await approve()
      put(a, command(['first']))
      await settle(a.sync, sync)
      expect(await sync.listPendingApprovals()).toHaveLength(1)
      b.device.settings.update({ marketplace: { mcp: [] } })
      await b.keys.flush()
      expect(b.keys.contentsForHost().values[ID]).toBeUndefined()
      expect(b.keys.mcpClears()).toHaveLength(1)
      gateway.offline = true
      expect((await sync.sync({ automatic: true })).status).not.toBe('ok')
      gateway.offline = false
      put(a, command(['second']))
      if (change === 'changed key') await type(a, OTHER_KEY, 'NOTES_KEY')
      await settle(a.sync)
      gateway.requests.length = 0
      for (let i = 0; i < 3; i++) {
        await sync.sync({ automatic: true })
        await a.sync.sync({ automatic: true })
      }
      const deleted = gateway.writes('acc', 'secrets').filter((r) => r.startsWith('DELETE'))
      expect(serverOf(b)).toBeUndefined()
      expect(b.keys.contentsForHost().values[ID]).toBeUndefined()
      if (change === 'same key') {
        expect(deleted).toHaveLength(1)
        expect(a.keys.contentsForHost().values[ID]).toBeUndefined()
      } else {
        expect(deleted).toHaveLength(0)
        expect(a.keys.contentsForHost().values[ID]?.NOTES_KEY).toBe(OTHER_KEY)
        expect(await sync.listConflicts()).toContainEqual(
          expect.objectContaining({ domain: 'secrets' }),
        )
      }
    },
  )

  it.each(['readable', 'unreadable'])(
    'settles a chosen key clear with only secrets enabled (%s vault)',
    async (vault) => {
      const { gateway, a, b, settle } = await computers(['secrets'])
      put(a, at(ONE))
      put(b, at(ONE))
      await type(a, KEY)
      await settle(a.sync, b.sync)
      expect(sentBy(b)).toEqual([ONE, KEY])
      await type(a, OTHER_KEY)
      await b.keys.set({ serverId: ID, values: { Authorization: null } })
      await settle(a.sync)
      const { conflicts } = await b.sync.sync()
      const clash = conflicts.find((c) => c.domain === 'secrets')
      expect(clash).toBeDefined()
      if (vault === 'unreadable') {
        const readOnly = b.keys.isReadOnly.bind(b.keys)
        b.keys.isReadOnly = () => true
        await expect(b.sync.resolveConflict(clash!.id, 'local')).rejects.toThrow(/cannot be read/)
        expect(await b.sync.listConflicts()).toHaveLength(1)
        b.keys.isReadOnly = readOnly
      }
      await b.sync.resolveConflict(clash!.id, 'local')
      expect(b.keys.mcpClears()).toHaveLength(1)
      const again = manager({ ...b.device, adapter: b.adapter }, gateway, 'dev-b', {
        enabledDomains: ['secrets'],
      })
      gateway.requests.length = 0
      await settle(again, a.sync, again, a.sync)
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
      expect(a.keys.contentsForHost().values[ID]).toBeUndefined()
      expect(b.keys.contentsForHost().values[ID]).toBeUndefined()
      expect(await again.pendingLocalChanges()).toBeNull()
      expect(b.keys.mcpClears()).toEqual([])
    },
  )

  it('keeps a remote disable when approving an update staged by 0.2.17', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['serve']))
    await settle(a.sync, sync)
    await approve()
    put(a, command(['next']), { on: false })
    await settle(a.sync, sync)
    expect(serverOf(b).on).toBe(true)
    const file = join(b.device.dir, 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(file, 'utf8')) as PersistedSyncState
    for (const pending of Object.values(state.stagedExecutables)) delete pending.localMcp
    await writeFile(file, JSON.stringify(state))
    const again = await restart(b, gateway)
    expect(await again.sync.listPendingApprovals()).toHaveLength(1)
    expect((await again.sync.listPendingApprovals())[0]!.id).not.toBe('mcp:server:' + ID)
    await again.approve()
    await settle(a.sync, again.sync)
    for (const on of [a, again]) {
      expect(serverOf(on)).toMatchObject({ on: false, spec: { args: ['next'] } })
    }
  })

  it('does not approve a different command after an interrupted pull', async () => {
    const { gateway, a, b, settle } = await computers()
    const { sync, approve } = approving(b, gateway, 'dev-b')
    put(a, command(['original']))
    await type(a, KEY, 'NOTES_KEY')
    await settle(a.sync, sync)
    await approve()
    put(a, command(['first']))
    await settle(a.sync, sync)
    expect(await sync.listPendingApprovals()).toMatchObject([{ args: ['first'] }])

    put(a, command(['replacement']))
    await type(a, OTHER_KEY, 'NOTES_KEY')
    await settle(a.sync)
    gateway.before = ({ step, path }) => {
      if (step === 'get' && path.includes('/items/secrets/')) gateway.offline = true
    }
    expect((await sync.sync()).status).not.toBe('ok')
    gateway.before = null
    gateway.offline = false
    const shown = await sync.listPendingApprovals()
    expect(shown).toMatchObject([{ args: ['replacement'] }])
    expect(await sync.approveExecutables([shown[0]!.id])).toEqual([])
    expect(argsOf(b)).toEqual(['original'])
    await settle(sync)
    expect(await sync.listPendingApprovals()).toMatchObject([{ args: ['replacement'] }])
    await approve()
    expect(argsOf(b)).toEqual(['replacement'])
  })

  it.each(['switch', 'command', 'reject'])(
    'withholds an automatic upload while approval is pending (%s)',
    async (edit) => {
      const { gateway, a, b, settle } = await computers()
      const { sync, approve } = approving(b, gateway, 'dev-b')
      a.sync.setRequireExecutableGate(true)
      put(a, command(['initial']))
      await settle(a.sync, sync)
      await approve()
      put(a, command(['remote']))
      await settle(a.sync, sync)
      const [pending] = await sync.listPendingApprovals()
      expect(pending?.args).toEqual(['remote'])
      if (edit === 'reject') await sync.rejectExecutables([pending!.id])
      if (edit === 'switch') put(b, serverOf(b).spec, { on: false })
      else put(b, command(['local']))
      gateway.requests.length = 0
      expect((await sync.sync({ automatic: true })).status).toBe('ok')
      const writes = gateway.writes('acc', 'mcp')
      const reader = await host(gateway, 'dev-c', a, ALL)
      await settle(reader.sync)
      if (edit === 'reject') {
        expect(writes).toHaveLength(1)
        expect(argsOf(reader)).toEqual(['local'])
        return
      }
      expect(writes).toHaveLength(0)
      expect(argsOf(reader)).toEqual(['remote'])
      expect((await a.sync.sync()).pendingApprovals).toEqual([])
      await approve()
      if (edit === 'switch') {
        await settle(reader.sync, a.sync)
        expect(serverOf(reader)).toMatchObject({ on: false, spec: { args: ['remote'] } })
        // A also requires approval of commands received from another computer.
        const waiting = await a.sync.listPendingApprovals()
        expect(waiting).toMatchObject([{ args: ['remote'] }])
        await a.sync.approveExecutables([waiting[0]!.id])
        for (const on of [a, b]) {
          expect(serverOf(on)).toMatchObject({ on: false, spec: { args: ['remote'] } })
        }
      } else {
        expect(await sync.listConflicts()).toMatchObject([{ domain: 'mcp' }])
        expect(argsOf(b)).toEqual(['local'])
        expect(gateway.writes('acc', 'mcp')).toHaveLength(0)
      }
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

  it.each(['second', 'first'])(
    'keeps a replacement pending when approval queues behind its download (%s)',
    async (next) => {
      const { a, b, gateway, sync, change } = await approving()
      const ids = await change(command(['first']))
      // A title-only update has the same executable checksum but a new staged version.
      put(b, command([next]), { title: 'Revised notes' })
      await b.sync.sync()
      let clicked: ReturnType<ConfigSyncManager['approveExecutables']> | undefined
      gateway.before = ({ step, path }) => {
        if (step !== 'get' || !path.includes('/items/mcp/')) return
        gateway.before = null
        clicked = sync.approveExecutables(ids)
      }
      await sync.sync()
      expect(await clicked).toEqual([])
      expect(sentBy(a)).toEqual(['serve', KEY])
      const waiting = await sync.listPendingApprovals()
      expect(waiting).toMatchObject([{ args: [next] }])
      await sync.approveExecutables([waiting[0]!.id])
      expect(sentBy(a)).toEqual([next, KEY])
    },
  )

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
