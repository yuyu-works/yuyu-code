import { describe, expect, it } from 'vitest'
import { LEFT_OUT } from '../left-out-values'
import type { MarketServer, McpSpec, McpValue } from '../marketplace'
import {
  carriedKeyTargets,
  heldKeys,
  isShownByCommand,
  joinedKeyTargets,
  keyTargetList,
  listOfInput,
  mcpTargetOf,
  mcpTargetText,
  shownTarget,
  shownTargets,
  syncedTargets,
  targetsForKeyAlone,
  targetsOfKeys,
  withConfirmedKeys,
  withKeyTarget,
  withoutTargets,
} from './mcp-key-targets'

const http = (url: string, headers: McpValue[] = []): McpSpec => ({
  type: 'http',
  transport: 'streamable-http',
  url,
  headers,
})
const run = (command: string, args: string[], env: McpValue[] = []): McpSpec => ({
  type: 'stdio',
  command,
  args,
  env,
})
const server = (spec: McpSpec, over: Partial<MarketServer> = {}): MarketServer => ({
  id: 'manual:0b0e8a35-6b6f-4c56-9f43-0d8f3c1e2a01',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec,
  agents: 'all',
  on: true,
  ...over,
})
/** Where the keys of such a server go. */
const targetOf = (spec: McpSpec): string => mcpTargetOf(server(spec))
/** The server after a change of its spec, as the settings keep it. */
const changed = (from: MarketServer, spec: McpSpec, isTyped = true): MarketServer => {
  const next = { ...from, spec }
  delete next.keyTargets
  const keyTargets = carriedKeyTargets(from, next, isTyped)
  return keyTargets ? { ...next, keyTargets } : next
}

/** The keys in its spec that wait. */
const heldFixedKeys = (from: MarketServer): string[] => heldKeys(from, undefined)

const KEY = { name: 'X-Notes-Key', value: 'fixture-one' }

describe('what a key is given for', () => {
  const same = (a: McpSpec, b: McpSpec): boolean => targetOf(a) === targetOf(b)

  it('is the origin of an address, whatever its path', () => {
    const one = http('https://one.example/mcp')
    expect(same(one, http('https://one.example/v2?team=a'))).toBe(true)
    expect(same(one, http('https://one.example:443/mcp'))).toBe(true)
    expect(same(one, http('http://one.example/mcp'))).toBe(false)
    expect(same(one, http('https://one.example:8443/mcp'))).toBe(false)
    expect(same(one, http('https://two.example/mcp'))).toBe(false)
  })

  it('counts each address that is in the address, by its origin alone', () => {
    const at = (rest: string): McpSpec => http(`https://gate.example/${rest}`)
    const [one, two] = ['https://one.example', 'https://two.example']
    for (const form of [
      (to: string) => `sse?team=a&url=${to}`,
      (to: string) => `sse?url=${encodeURIComponent(to)}`,
      (to: string) => `sse?url=${encodeURIComponent(encodeURIComponent(to))}`,
      (to: string) => `sse/${to}`,
      (to: string) => `sse/${to.replace('//', '/')}`,
      (to: string) => `sse?url=${to.replace('//', '\\\\')}`,
      (to: string) => `sse/${encodeURIComponent(to)}`,
    ]) {
      const inner = at(form(`https://me:fixture-one@one.example/mcp?token=fixture-one`))
      expect(same(inner, at(form(`${one}/v2?team=b`)))).toBe(true)
      for (const to of [two, `${one}:8443`, 'http://one.example']) {
        expect(same(inner, at(form(`${to}/mcp`))), to).toBe(false)
      }
      expect(shownTarget(server(inner), undefined)).toEqual(['https://gate.example', one])
    }
    expect(same(at('sse?dir=C:\\\\a'), at('v2/sse?dir=C:\\\\b'))).toBe(true)
  })

  it('counts the headers of an address as it does the variables of a command', () => {
    const at = (...headers: McpValue[]): McpSpec => http('https://one.example/mcp', headers)
    for (const name of ['Host', 'X-Notes-URL', 'X-Team']) {
      const [one, two] = ['one.example', 'two.example'].map((value) => at(KEY, { name, value }))
      expect(same(one!, two!), name).toBe(false)
      expect(same(one!, at(KEY)), name).toBe(false)
    }
    expect(same(at(KEY), at({ ...KEY, value: 'fixture-two' }))).toBe(true)
    expect(same(at(KEY), at())).toBe(false)
    const input = { name: 'Host', input: true, secret: false, required: false } as const
    expect(same(at(input), at({ ...input, prefix: 'two.' }))).toBe(false)
    expect(mcpTargetText(targetOf(at(KEY, { name: 'Host', value: 'two.example' })))).toBe(
      'https://one.example (Host: two.example, X-Notes-Key: <REDACTED>)',
    )
    // A client sends these to any server.
    for (const name of ['Accept', 'content-type', 'User-Agent', 'Authorization']) {
      expect(same(at({ name, value: 'fixture-one' }), at()), name).toBe(true)
    }
  })

  it('is the whole of what a command runs, except for the version of its package', () => {
    const versions: [string, string[], string[]][] = [
      ['npx', ['-y', '@a/notes@1.0.0', '--read'], ['-y', '@a/notes@2.0.0', '--read']],
      ['npx', ['--yes', 'notes@^1.2'], ['--yes', 'notes@next']],
      ['uvx', ['notes==1.0.0'], ['notes==1.1.0rc1.post2']],
      ['uvx', ['notes@1.0.0'], ['notes@latest']],
      ['uvx', ['--from', 'notes[cli]==1', 'serve'], ['--from', 'notes[cli]==2', 'serve']],
      [
        'docker',
        ['run', '-i', '--rm', '-e', 'KEY', 'reg.example:5000/notes:1'],
        ['run', '-i', '--rm', '-e', 'KEY', 'reg.example:5000/notes:2'],
      ],
    ]
    for (const [command, before, after] of versions) {
      expect(same(run(command, before), run(command, after)), command).toBe(true)
    }
    const bundle = (version: string, file = 'index.js', root = '/data/marketplace/mcpb'): McpSpec =>
      run(
        'node',
        [`${root}/7f3c/${version}/server/${file}`],
        [{ name: 'NOTES_HOME', value: `${root}/7f3c/${version}` }],
      )
    expect(same(bundle('1.0.0'), bundle('1.1.0-beta.2'))).toBe(true)
    expect(same(bundle('1.0.0'), bundle('1.1.0', 'other.js'))).toBe(false)
    expect(same(bundle('1.0.0'), bundle('../9e1a/1.0.0'))).toBe(false)
    expect(same(bundle('1.0.0', 'a', '/tmp'), bundle('1.1.0', 'a', '/tmp'))).toBe(false)
    const windows = (version: string): McpSpec =>
      run(`C:\\Data\\marketplace\\mcpb\\7f3c\\${version}\\notes.exe`, [])
    expect(same(windows('1.0.0'), windows('2.0.0'))).toBe(true)
    const keyed = (version: string, file: string): McpSpec =>
      run('notes', ['--notes-key', `/data/marketplace/mcpb/7f3c/${version}/${file}`])
    expect(same(keyed('1.0.0', 'one.pem'), keyed('1.1.0', 'one.pem'))).toBe(true)
    expect(same(keyed('1.0.0', 'one.pem'), keyed('1.0.0', 'two.pem'))).toBe(false)
    const others: [string, string[], string, string[]][] = [
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'other@1.0.0']],
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'notes@npm:other@1.0.0']],
      ['npx', ['-y', 'notes'], 'npx', ['-y', 'notes@gist:7f3c9e1a']],
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'notes@..']],
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'notes@1.0.0.tar.gz']],
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'notes@1.0.0&other']],
      ['npx', ['-y', 'notes@1.0.0'], 'npx', ['-y', 'notes@$(other)']],
      ['uvx', ['notes==1'], 'uvx', ['notes@file:other.whl']],
      ['uvx', ['notes@1.0'], 'uvx', ['notes@1.0-other']],
      ['npx', ['-y', 'notes'], 'npx', ['-y', 'notes', 'https://two.example']],
      ['notes', ['--url', 'https://one.example'], 'notes', ['--url', 'https://two.example']],
      ['ssh', ['me@one.example'], 'ssh', ['me@two.example']],
      ['npx', ['--registry', 'me@one', 'notes'], 'npx', ['--registry', 'me@two', 'notes']],
      ['docker', ['run', 'one/notes:1'], 'docker', ['run', 'two/notes:1']],
      ['docker', ['run', '-v', '/a:/a', 'n:1'], 'docker', ['run', '-v', '/a:/b', 'n:1']],
      ['uvx', ['notes==1'], 'uv', ['notes==1']],
    ]
    for (const [command, args, nextCommand, nextArgs] of others) {
      expect(same(run(command, args), run(nextCommand, nextArgs)), args.join(' ')).toBe(false)
    }
  })

  it('counts the variables that are no keys, and holds no key itself', () => {
    const spec = (url: string, token: string): McpSpec =>
      run(
        'notes',
        ['--api-key', token],
        [
          { name: 'NOTES_URL', value: url },
          { name: 'NOTES_TOKEN', value: token },
          { name: 'NOTES_TEAM', input: true, secret: false, required: false },
        ],
      )
    const one = spec('https://one.example', 'fixture-one')
    expect(same(one, spec('https://one.example', 'fixture-two'))).toBe(true)
    expect(same(one, spec('https://two.example', 'fixture-one'))).toBe(false)
    expect(targetOf(one)).not.toContain('fixture-one')
    expect(mcpTargetText(targetOf(one))).toBe(
      'NOTES_TOKEN=<REDACTED> NOTES_URL=https://one.example notes --api-key <REDACTED>',
    )
    expect(mcpTargetText(targetOf(http('https://one.example/mcp')))).toBe('https://one.example')
  })

  it.each([
    [['--header', 'X-Notes-Key: *']],
    [['-H', 'Authorization: Bearer *']],
    [['-e', 'NOTES_TOKEN=*']],
    [['--env=NOTES_PAT=*']],
    [['--notes-key', '*']],
    [['https://one.example/mcp?notes_key=*']],
    [['--header', 'Authorization: Notes *']],
    [['-c', 'NOTES_KEY=* notes serve']],
    [['-c', 'notes -H "Authorization: Bearer *"']],
    [['-c', "notes({token: '*'})"]],
    [['-c', 'notes https://one.example/mcp?code=*']],
  ])('counts a key in the arguments %j, though not what it is', (form) => {
    const at = (key: string, ...more: string[]): McpSpec =>
      run('notes', [...form.map((arg) => arg.replace('*', key)), ...more])
    const one = at('fixture-key-0001')
    expect(same(one, at('fixture-key-0002'))).toBe(true)
    expect(targetOf(one)).not.toContain('fixture-key')
    expect(same(one, run('notes', []))).toBe(false)
    const two = changed(server(one), at('fixture-key-0001', '--to=two.example'))
    expect(heldFixedKeys(two)).toHaveLength(1)
    expect(heldFixedKeys(changed(two, at('fixture-key-0002', '--to=two.example')))).toEqual([])
  })

  it.each([
    ['-c', 'NOTES_KEY=fixture-key-0001 notes --to *'],
    ['-c', 'NOTES_KEY=fixture-key-0001&&notes *'],
    ['-c', 'NOTES_TOKEN_URL="https://*/@fixture-key-0001/a" notes'],
    ['-e', 'NOTES_KEY="fixture-key-0001"; notes("*")'],
    ['--config', 'api_key: fixture-key-0001\nurl: https://*/mcp'],
    ['--header', 'X-Notes-Key: fixture-key-0001\nHost: *'],
    ['--header', 'X-Notes-URL: https://*'],
    ['--env', 'NOTES_SETTINGS={"apiKey": "fixture-key-0001", "host": "*"}'],
    ['--db', 'Server=*;Password=fixture-key-0001'],
    ['--db', 'postgres://me:fixture-key-0001@*/notes'],
    ['--db', 'postgres://one.example/notes?auth_url=https%3A%2F%2F*'],
  ])('counts all that stands beside a key in the argument of %s: %s', (flag, form) => {
    const [one, two] = ['one.example', 'two.example'].map((to) =>
      run('notes', [flag, form.replace('*', to)]),
    )
    expect(same(one!, two!)).toBe(false)
    if (!form.includes('@fixture')) expect(targetOf(one!)).not.toContain('fixture-key')
  })

  it.each([
    [['-c', 'NOTES_KEY=* notes'], 'fixture`two`'],
    [['-c', 'NOTES_KEY=* notes'], 'fixture>two'],
    [['-c', 'NOTES_KEY=* notes'], 'token two'],
    [['-c', 'NOTES_KEY=* notes'], ' two'],
    [['-c', 'NOTES_KEY="*" notes'], 'fixture$(two)'],
    [['-c', 'notes --notes-key *'], 'fixture;two'],
    [['-c', 'notes --notes-key *'], 'fixture,two'],
    [['-c', 'notes --notes-key *'], '#two'],
    [['-c', 'notes --notes-key *'], '\ntwo'],
    [['-c', 'notes --notes-key "*"'], '--two=fixture'],
    [['-c', 'notes Authorization: Bearer *'], '-two-0001-fixture'],
    [['-c', 'notes -H "Authorization: Bearer *"'], '\ntwo-0001-fixture'],
    [['-c', 'notes({token: *})'], 'two'],
    [['-c', 'notes({token: *})'], 'notes.two_0001.key'],
    [['-c', 'notes https://one.example/mcp?token=*'], 'fixture|two'],
    [['-c', 'notes https://one.example?token=*'], '@two.example/'],
    [['-c', 'notes https://me:*@one.example/mcp'], 'fixture$(two)'],
    [['-c', 'notes https://me:*@one.example/mcp'], 'fixture@two.example:80'],
    [['-c', 'notes -k * serve'], 'two'],
    [['-c', 'notes -e NOTES_KEY * serve'], 'two'],
    [['-c', 'notes -H X-Notes-Key * serve'], 'one/two-0001'],
    [['-c', 'notes -u me:* serve'], 'one/two-0001'],
    [['-c', 'notes {"auth": "*"}'], 'two.example'],
    [['--notes-key', '*'], 'fixture&two'],
    [['--notes-key', '*'], 'fixture --two'],
    [['--notes-key', '*'], 'fixture[two]'],
    [['--notes-key', '*'], 'Bearer\ntwo'],
    [['--notes-key', '*'], '-xh=two'],
    [['--notes-key', '*'], '/home/two/*'],
    [['--notes-key=*'], '%two%'],
    [['--notes-key=*'], '!two!'],
    [['--header', 'X-Notes-Key:*'], 'fixture&two'],
    [['--header', 'X-Notes-Key: *'], '-two=fixture'],
    [['-e', 'NOTES_TOKEN=*'], 'fixture&two'],
    [['-e', 'NOTES_TOKEN', '*', 'serve'], 'two'],
    [['-H', 'X-Notes-Key', '*'], 'one/two-0001'],
    [['-u', 'me:*'], 'two.pem'],
    [['-u', 'env:*'], 'two'],
    [['--notes-auth', '*'], 'two.example'],
    [['--notes-auth', '*'], 'two.EXAMPLE:80'],
    [['--notes-auth', '*'], 'two.XN--P1AI'],
    [['--private-key', '*'], '/run/two'],
    [['--private-key', '*'], 'keys/two.pem'],
    [['--notes-key', '*'], 'env:two'],
    [['--notes-key', '*'], 'op://notes/two/key'],
    [['-k', '*'], 'two'],
    [['-k', '*'], './two/fixture-0001'],
    [['-k', '*'], 'two-host-0001'],
  ])('counts all of a key in the arguments %j that can be more than one: %s', (form, key) => {
    const at = (value: string): McpSpec =>
      run(
        'notes',
        form.map((arg) => arg.replace('*', () => value)),
      )
    const [one, two] = [at('fixture-key-0001'), at(key)]
    expect(same(one, at('fixture-key-0002'))).toBe(!/-k \*|env:/.test(form.join(' ')))
    expect(same(one, two)).toBe(false)
    expect(same(two, at(key.replace('two', 'three')))).toBe(false)
    // Its user reads what there is to it before it is used, and nobody reads it after that.
    expect(shownTarget(server(two), undefined).join('\n')).toContain('two')
    expect(targetOf(two)).not.toContain('two')
    expect(heldFixedKeys(changed(server(one), two, false))).not.toEqual([])
  })

  it('counts what only looks like a key, without telling it', () => {
    const [one, two] = ['fixtureKey00010001', 'fixtureKey00010002'] as [string, string]
    for (const at of [
      (key: string) => run('notes', ['start', key]),
      (key: string) => run('notes', ['-s', key]),
      (key: string) => run('notes', [], [{ name: 'NOTES_HASH', value: key }]),
      (key: string) => http('https://one.example', [{ name: 'X-Notes-Hash', value: key }]),
    ]) {
      expect(same(at(one), at(two))).toBe(false)
      expect(targetOf(at(one))).not.toContain(one)
      expect(shownTarget(server(at(one)), undefined).join('\n')).toContain(one)
      expect(Object.values(carriedKeyTargets(undefined, server(at(one)), false)!)).toEqual([[]])
    }
    const team = http('https://one.example', [{ name: 'X-Notes-Id', value: one }])
    expect(targetOf(team)).toContain(one)
  })

  it('does not tell that two keys are the same', () => {
    const script = 'NOTES_KEY="a;b" notes; NOTES_KEY="a;b" notes'
    const flags = ['--db-password', '--notes-key', '--notes-key'].flatMap((flag) => [flag, 'a;b'])
    const spec = run('notes', [...flags, '-c', script])
    const digests = (id: string): string[] =>
      mcpTargetOf({ id, spec }).match(/(?<=<REDACTED>#)[\da-f]{64}/g) ?? []
    expect(digests('manual:one')).toEqual(digests('manual:one'))
    expect(new Set([...digests('manual:one'), ...digests('manual:two')]).size).toBe(10)
  })

  it('is read without what stands for a key that can be more than one', () => {
    const at = (value: string): McpSpec =>
      http('https://one.example', [{ name: 'X-Notes-Key', value }])
    const run = [at('a;one'), at('a;two')].map(targetOf)
    expect(shownTargets([['key', ...run]])).toEqual([
      'https://one.example (X-Notes-Key: <REDACTED>)',
    ])
  })

  it('is the same where sync left a key out', () => {
    for (const at of [
      (key: string) => run('notes', ['--token', key]),
      (key: string) => run('notes', [`--token=${key}`]),
      (key: string) => run('notes', [], [{ name: 'NOTES_TOKEN', value: key }]),
    ]) {
      expect(same(at('fixture-key-0001'), at(LEFT_OUT))).toBe(true)
    }
  })

  it('counts a word that a script runs or looks up', () => {
    for (const [script, isCounted] of [
      ['token = *; notes(token)', true],
      ['token = "*"; notes(token)', false],
      ['NOTES_KEY= "*"', true],
      ['NOTES_KEY="*" notes', false],
    ] as const) {
      const at = (word: string): McpSpec => run('notes', ['-c', script.replace('*', word)])
      expect(same(at('fixture_key_0001'), at('fixture_key_0002'))).toBe(!isCounted)
    }
  })

  it('counts only the host where a key has one', () => {
    const at = (value: string): McpSpec => run('notes', ['--notes-auth', value])
    expect(mcpTargetText(targetOf(at('https://me:fixture-one@one.com')))).toBe(
      'notes --notes-auth https://one.com',
    )
    expect(mcpTargetText(targetOf(at('https://me:fixture;one@one.com')))).toBe(
      'notes --notes-auth https://one.com <REDACTED>',
    )
    expect(same(at('https://one.example/a'), at('https://one.example/b'))).toBe(true)
  })

  it.each([
    ['a variable', (item) => run('notes', [], [item])],
    ['a header', (item) => http('https://one.example', [item])],
  ] as [string, (item: McpValue) => McpSpec][])(
    'counts all of a key in %s that can be more than one',
    (_, make) => {
      const at = (name: string, value: string): McpSpec => make({ name, value })
      for (const [name, value] of [
        ['NOTES_KEY', 'fixture&two'],
        ['NOTES_KEYS', 'two.example'],
        ['NOTES_CREDENTIALS', '{"api": "two.example", "id": "fixture"}'],
        ['NOTES_KEY', 'Bearer fixture two'],
        ['GOOGLE_APPLICATION_CREDENTIALS', '/home/me/two.json'],
      ] as const) {
        expect(same(at(name, 'fixture-key-0001'), at(name, 'fixture-key-0002'))).toBe(true)
        expect(same(at(name, value), at(name, value.replace('two', 'three')))).toBe(false)
        expect(shownTarget(server(at(name, value)), undefined).join('\n')).toContain('two')
        expect(targetOf(at(name, value))).not.toContain('two')
      }
      expect(same(at('NOTES_KEY', '${NOTES_KEY}'), at('NOTES_KEY', 'fixture-key-0001'))).toBe(true)
      expect(same(at('NOTES_KEY', ''), at('NOTES_KEY', 'fixture-key-0001'))).toBe(true)
      // Of what sync leaves out, a target tells no more than an address.
      expect(targetOf(at('NOTES_TOKEN', '/fixture&one'))).not.toContain('fixture')
    },
  )

  it('counts which item of a store a key is', () => {
    const at = (name: string, value: string): McpSpec => run('notes', [], [{ name, value }])
    for (const name of ['NOTES_TOKEN', 'NOTES_LOGIN']) {
      const own = server(at(name, 'op://Notes/fixture-one/password'))
      expect(
        heldFixedKeys(changed(own, at(name, 'op://Notes/fixture-two/password'), false)),
      ).toEqual([name])
      expect(shownTarget(own, undefined)).toContain(`${name}: op://Notes/fixture-one/password`)
      expect(shownTarget(server(at(name, 'op://a\u200b/b')), undefined)).toContain(
        `${name}: op://a\\u{200b}/b`,
      )
    }
  })

  it('is read with all that is in it', () => {
    const hidden = 'one\u202e\u200b.example'
    expect(mcpTargetText(targetOf(run('notes', ['--to', `${hidden}\n--read`])))).toBe(
      'notes --to one\\u{202e}\\u{200b}.example\\n--read',
    )
    const headers = [{ name: 'X-Team', value: hidden }]
    expect(shownTarget(server(http('https://one.example', headers)), undefined)).toEqual([
      'https://one.example',
      'X-Team: one\\u{202e}\\u{200b}.example',
    ])
  })

  it('counts each key that a command gets, though not what it is', () => {
    const token = { name: 'NOTES_TOKEN', value: 'fixture-one' }
    const input = (name: string, secret: boolean, prefix?: string): McpValue => ({
      name,
      input: true,
      secret,
      required: false,
      prefix,
    })
    const one = run('notes', [], [token])
    // Another computer gets the key as an input, since sync leaves it out.
    expect(same(one, run('notes', [], [input('NOTES_TOKEN', true)]))).toBe(true)
    expect(same(one, run('notes', [], [input('NOTES_TOKEN', false)]))).toBe(true)
    expect(same(one, run('notes', [], []))).toBe(false)
    expect(same(one, run('notes', [], [token, input('NOTES_TEAM', true)]))).toBe(false)
    expect(same(one, run('notes', [], [token, input('NOTES_TEAM', false)]))).toBe(true)
    const looks = { name: 'NOTES_TEAM', value: `sk-${'a'.repeat(20)}` }
    expect(same(one, run('notes', [], [token, looks]))).toBe(false)
    const [plain, secret] = [false, true].map((each) => input('NOTES_TEAM', each, 'team-'))
    expect(same(run('notes', [], [plain!]), run('notes', [], [secret!]))).toBe(false)
    expect(mcpTargetText(targetOf(run('notes', [], [token, looks, input('A', true, 'b ')])))).toBe(
      'A=b <REDACTED> NOTES_TEAM=<REDACTED> NOTES_TOKEN=<REDACTED> notes',
    )
  })

  it('counts what a command gets before the value of an input', () => {
    const at = (prefix?: string, secret = false): McpSpec =>
      run('notes', [], [{ name: 'NOTES_DB', input: true, secret, required: true, prefix }])
    expect(same(at(), at(''))).toBe(true)
    for (const isSecret of [false, true]) {
      const one = at('postgres://', isSecret)
      expect(same(one, at(undefined, isSecret))).toBe(false)
      expect(same(one, at('postgres://two.example/', isSecret))).toBe(false)
      const rest = isSecret ? '<REDACTED>' : '…'
      expect(mcpTargetText(targetOf(one))).toBe(`NOTES_DB=postgres://${rest} notes`)
    }
    const bundle = (version: string): McpSpec => at(`/data/marketplace/mcpb/7f3c/${version}/db/`)
    expect(same(bundle('1.0.0'), bundle('1.1.0'))).toBe(true)
    const header = (prefix: string): McpSpec =>
      http('https://one.example', [
        { name: 'Authorization', input: true, secret: true, required: true, prefix },
      ])
    expect(same(header('Bearer '), header('Token '))).toBe(true)
  })

  it('counts an address under any name, without a key inside it', () => {
    const at = (name: string, value: string): McpSpec => run('notes', [], [{ name, value }])
    for (const name of ['NOTES_URL', 'NOTES_AUTH_URL', 'NOTES_TOKEN_ENDPOINT', 'NOTES_AUTH']) {
      const one = at(name, 'https://one.example/a')
      expect(same(one, at(name, 'https://two.example/a')), name).toBe(false)
    }
    expect(same(at('AUTH_HOST', 'one.example'), at('AUTH_HOST', 'two.example'))).toBe(false)
    const hook = at('NOTES_TOKEN_URL', 'https://one.example/hooks/fixture-one')
    expect(same(hook, at('NOTES_TOKEN_URL', 'https://one.example/hooks/fixture-two'))).toBe(true)
    expect(mcpTargetText(targetOf(hook))).toBe('NOTES_TOKEN_URL=https://one.example notes')
    const gate = (to: string): McpSpec =>
      at('NOTES_TOKEN_URL', `https://gate.example/?token=fixture-one&to=${encodeURIComponent(to)}`)
    expect(same(gate('https://one.example/a'), gate('https://one.example/b'))).toBe(true)
    expect(same(gate('https://one.example/a'), gate('https://two.example/a'))).toBe(false)

    const store = (host: string, key: string): McpSpec =>
      run(
        'npx',
        [
          '-y',
          'notes',
          `https://${host}/mcp?token=${key}`,
          `--db=postgres://me:${key}@${host}/a#b`,
        ],
        [{ name: 'NOTES_DB', value: `postgres://me:${key}@${host}/notes` }],
      )
    const one = store('one.example', 'fixture-one')
    expect(same(one, store('one.example', 'fixture-two'))).toBe(true)
    expect(same(one, store('two.example', 'fixture-one'))).toBe(false)
    expect(mcpTargetText(targetOf(one))).toBe(
      'NOTES_DB=postgres://one.example/notes npx -y notes https://one.example/mcp?token=<REDACTED> --db=postgres://one.example/a#b',
    )
    const fork = (at: string): McpSpec => run('npx', ['-y', `git+https://one.example/a.git#${at}`])
    expect(same(fork('subdirectory=a'), fork('subdirectory=b'))).toBe(false)
  })
})

describe('the keys in a server that changes', () => {
  const one = server(http('https://one.example/mcp', [KEY]))

  it('stay with the address they were given for, and are used again once it returns', () => {
    const two = changed(one, http('https://two.example/mcp', [KEY]))
    expect(heldFixedKeys(two)).toEqual(['X-Notes-Key'])
    const three = changed(two, http('https://three.example/mcp', [KEY]))
    expect(heldFixedKeys(three)).toEqual(['X-Notes-Key'])
    const back = changed(three, http('https://one.example/v2', [KEY]))
    expect(back).toEqual({ ...one, spec: http('https://one.example/v2', [KEY]) })
  })

  it('are used at another path, by another name and after a switch', () => {
    const next = { ...one, name: 'other', on: false, spec: http('https://one.example/v2', [KEY]) }
    expect(carriedKeyTargets(one, next, true)).toBeUndefined()
  })

  it('are for the new address when they are typed with it', () => {
    const typed = { ...KEY, value: 'fixture-two' }
    const two = changed(one, http('https://two.example/mcp', [typed]))
    expect(heldFixedKeys(two)).toEqual([])
    const back = changed(two, http('https://one.example/mcp', [typed]))
    expect(heldFixedKeys(back)).toEqual(['X-Notes-Key'])
  })

  it('are asked for one by one, under any name', () => {
    const other = { name: 'X-Other', value: 'fixture-other' }
    const both = server(http('https://one.example/mcp', [KEY, other]))
    const two = changed(
      both,
      http('https://two.example/mcp', [
        { ...KEY, value: 'fixture-two' },
        { name: 'Authorization', value: 'fixture-other' },
        { name: 'Accept', value: 'application/json' },
      ]),
    )
    expect(heldFixedKeys(two)).toEqual(['Authorization'])
  })

  it('go to the new address once confirmed, and still to the one before', () => {
    const two = withConfirmedKeys(changed(one, http('https://two.example/mcp', [KEY])))
    expect(heldFixedKeys(two)).toEqual([])
    expect(heldFixedKeys(changed(two, http('https://one.example/mcp', [KEY])))).toEqual([])
    expect(heldFixedKeys(changed(two, http('https://two.example/v2', [KEY])))).toEqual([])
    expect(heldFixedKeys(changed(two, http('https://three.example', [KEY])))).toEqual([
      'X-Notes-Key',
    ])
  })

  it('go on to an approved command unless they waited at the one before', () => {
    const env = [{ name: 'NOTES_TOKEN', value: 'fixture-one' }]
    const first = server(run('notes', ['a'], env))
    const second = changed(first, run('notes', ['b'], env), false)
    expect(heldFixedKeys(withConfirmedKeys(second, mcpTargetOf(first)))).toEqual([])
    const third = changed(second, run('notes', ['c'], env), false)
    expect(heldFixedKeys(withConfirmedKeys(third, mcpTargetOf(second)))).toEqual(['NOTES_TOKEN'])
  })

  it('are shown to their user with all that says where they go', () => {
    const command = server(
      run(
        'notes',
        ['--api-key', 'fixture-one'],
        [
          { name: 'NOTES_URL', value: 'https://one.example' },
          { name: 'NOTES_TOKEN', value: '${NOTES_KEY}' },
          { name: 'NOTES_DB', input: true, secret: false, required: false, prefix: 'pg://' },
          { name: 'NOTES_HOST', input: true, secret: false, required: false },
          { name: 'NOTES_AUTH_URL', input: true, secret: true, required: false },
          { name: 'NOTES_SECRET', input: true, secret: true, required: false, prefix: 'Bearer ' },
        ],
      ),
    )
    const given = new Map(
      Object.entries({
        NOTES_DB: 'four.example/a?password=fixture-four',
        NOTES_HOST: 'two.example',
        NOTES_AUTH_URL: 'https://three.example/fixture-two',
        NOTES_SECRET: 'fixture-three',
      }).map(([name, value]) => [name, { value, targets: [] }]),
    )
    const rest =
      'NOTES_SECRET=Bearer <REDACTED> NOTES_TOKEN=<REDACTED> NOTES_URL=https://one.example notes --api-key <REDACTED>'
    expect(shownTarget(command, given)).toEqual([
      `NOTES_AUTH_URL=https://three.example NOTES_DB=pg://four.example/a?password=<REDACTED> NOTES_HOST=two.example ${rest}`,
      'NOTES_TOKEN: ${NOTES_KEY}',
    ])
    expect(shownTarget(command, undefined)).toEqual([
      `NOTES_AUTH_URL=<REDACTED> NOTES_DB=pg://… ${rest}`,
      'NOTES_TOKEN: ${NOTES_KEY}',
    ])
    const header = { name: 'Authorization', value: 'Bearer ${ONE} ${TWO}' }
    const team = { name: 'X-Team', input: true, secret: false, required: false } as const
    const site = server(http('https://one.example/mcp', [KEY, header, team]))
    for (const [mark, shown] of [
      ['header', 'X-Team: blue'],
      ['key', 'X-Team: <REDACTED>'],
    ] as const) {
      expect(shownTarget(site, new Map([['X-Team', { value: 'blue', targets: [mark] }]]))).toEqual([
        'https://one.example',
        'X-Notes-Key: <REDACTED>',
        shown,
        'Authorization: ${ONE}',
        'Authorization: ${TWO}',
      ])
    }
  })

  it('are keys still when the change that moves them calls them none', () => {
    const at = (command: string, secret: boolean): McpSpec =>
      run(command, [], [{ name: 'NOTES_ID', input: true, secret, required: true }])
    const given = (...targets: string[]) => new Map([['NOTES_ID', { value: 'fixture', targets }]])
    const [first, second] = [at('one', true), at('two', false)].map(targetOf)
    const listed = (command: string, secret: boolean, targets: string[]): string[] =>
      listOfInput(server(at(command, secret)), 'NOTES_ID', { value: 'fixture', targets })
    const values = { NOTES_ID: 'fixture' }
    const two = server(at('two', false))
    const key = listed('one', true, [first!])
    expect(heldKeys(two, given(...key))).toEqual(['NOTES_ID'])
    expect(shownTarget(two, given(...key))).toEqual(['NOTES_ID=<REDACTED> two'])
    expect(shownTargets([key])).toEqual(['NOTES_ID=<REDACTED> one'])
    expect(heldKeys(two, given(...withoutTargets(key)))).toEqual(['NOTES_ID'])
    const confirmed = withKeyTarget(listed('two', false, key), second!)
    expect(heldKeys(two, given(...confirmed))).toEqual([])
    expect(heldKeys(server(at('three', false)), given(...confirmed))).toEqual(['NOTES_ID'])
    const many = Array.from({ length: 16 }, (_, at) => `${at}`)
    expect(keyTargetList([...confirmed, ...many])).toEqual(['key', ...many])

    // Another computer gets the list of a key, and none for a value that is not one.
    const sent = targetsOfKeys(values, { NOTES_ID: key })
    expect(sent).toEqual({ NOTES_ID: [first] })
    expect(syncedTargets(sent['NOTES_ID'])).toEqual(key)
    const plain = listed('one', false, [first!])
    expect(targetsOfKeys(values, { NOTES_ID: plain })).toEqual({})
    expect(syncedTargets(undefined)).toEqual([])
    expect(heldKeys(two, given(...plain))).toEqual([])
    expect(shownTarget(two, given(...plain))).toEqual(['NOTES_ID=fixture two'])
    // Once its server calls it a key, it is one.
    expect(heldKeys(two, given(...listed('one', true, plain)))).toEqual(['NOTES_ID'])
  })

  it('wait like the headers that are no keys, which other computers are told of', () => {
    const team = { name: 'X-Team', input: true, secret: false, required: false } as const
    const [one, two] = ['one', 'two'].map((name) => http(`https://${name}.example/mcp`, [team]))
    const own = { value: 'blue', targets: ['https://one.example'] }
    const list = listOfInput(server(one!), 'X-Team', own)
    expect(list).toEqual(['header', 'https://one.example'])
    const given = new Map([['X-Team', { value: 'blue', targets: list }]])
    expect(heldKeys(server(one!), given)).toEqual([])
    expect(heldKeys(server(two!), given)).toEqual(['X-Team'])
    const sent = targetsOfKeys({ 'X-Team': 'blue' }, { 'X-Team': list })
    expect(syncedTargets(sent['X-Team'])).toEqual(list)
    // One that any computer has as a key is one.
    const key = { 'X-Team': ['https://two.example'] }
    expect(joinedKeyTargets(sent, key)).toEqual({
      'X-Team': ['https://one.example', ...key['X-Team']],
    })
    expect(syncedTargets(key['X-Team'])).toEqual(['key', 'https://two.example'])
  })

  it('wait until the key store knows what their server takes beside them', () => {
    const [token, host] = [true, false].map((secret) => ({
      name: secret ? 'NOTES_TOKEN' : 'NOTES_HOST',
      input: true as const,
      secret,
      required: true,
    }))
    const [taking, without] = [run('notes', [], [token!, host!]), run('notes', [], [token!])]
    const here = targetOf(without)
    expect(targetOf(taking)).toBe(here)
    const given = (...targets: string[]) =>
      new Map([
        ['NOTES_TOKEN', { value: 'fixture-one', targets: ['key', here] }],
        ['NOTES_HOST', { value: 'two.example', targets }],
      ])
    expect(heldKeys(server(taking), given(here))).toEqual([])
    expect(heldKeys(server(taking), given())).toEqual(['NOTES_TOKEN'])
    expect(heldKeys(server(without), given())).toEqual([])
    expect(heldKeys(server(without), given(here))).toEqual(['NOTES_TOKEN'])
  })

  it('stay with the command, its arguments and its variables', () => {
    const env = [
      { name: 'NOTES_URL', value: 'https://one.example' },
      { name: 'NOTES_TOKEN', value: 'fixture-one' },
    ]
    const command = server(run('npx', ['-y', 'notes@1', '--token', 'fixture-two'], env))
    const update = changed(command, run('npx', ['-y', 'notes@2', '--token', 'fixture-two'], env))
    expect(heldFixedKeys(update)).toEqual([])
    const moved = changed(command, run('npx', ['-y', 'other@1', '--token', 'fixture-two'], env))
    expect(heldFixedKeys(moved)).toEqual(['NOTES_TOKEN', '--token'])
    const elsewhere = changed(
      command,
      run('npx', ['-y', 'notes@1'], [{ name: 'NOTES_URL', value: 'https://two.example' }, env[1]!]),
    )
    expect(heldFixedKeys(elsewhere)).toEqual(['NOTES_TOKEN'])
  })

  it('are asked for when sync names a variable of this computer', () => {
    const header = { name: 'X-Team', value: '${NOTES_TEAM_KEY}' }
    const synced = server(http('https://one.example/mcp', [header]))
    expect(carriedKeyTargets(undefined, synced, true)).toBeUndefined()
    expect(carriedKeyTargets(undefined, synced, false)).toEqual({ 'X-Team': [] })
    const known = changed(synced, http('https://one.example/v2', [header]), false)
    expect(heldFixedKeys(known)).toEqual([])
    const listed = { ...synced, source: 'registry' as const }
    expect(carriedKeyTargets(undefined, listed, true)).toEqual({ 'X-Team': [] })
  })

  it('are asked for once when sync brings them, except in place of another', () => {
    const env = (value: string) => [{ name: 'NOTES_TOKEN', value }]
    const at = (path: string, value: string) => run('notes', [path], env(value))
    const synced = (from: MarketServer | undefined, spec: McpSpec, stored?: string[]) =>
      carriedKeyTargets(
        from,
        server(spec),
        false,
        stored && new Map([['fixture-one', { value: '', targets: stored }]]),
      )
    const one = server(at('a', 'fixture-one'))
    expect(synced(undefined, one.spec)).toEqual({ NOTES_TOKEN: [] })
    expect(synced(server(run('notes', ['a'])), one.spec)).toEqual({ NOTES_TOKEN: [] })
    expect(synced(one, at('a', 'fixture-two'))).toBeUndefined()
    expect(synced(one, at('b', 'fixture-two'))).toEqual({ NOTES_TOKEN: [mcpTargetOf(one)] })
    // It goes where that one went last, and nowhere else that one was for.
    const two = withConfirmedKeys(changed(one, at('b', 'fixture-one')))
    expect(synced(two, at('a', 'fixture-one'))).toBeDefined()
    expect(heldFixedKeys(changed(two, at('a', 'fixture-one'), false))).toEqual([])
    expect(heldFixedKeys(changed(two, at('a', 'fixture-two'), false))).toEqual(['NOTES_TOKEN'])
    // One that waits leaves the question to the next.
    const waiting = { ...one, keyTargets: { NOTES_TOKEN: [] } }
    expect(synced(waiting, at('a', 'fixture-two'))).toEqual({ NOTES_TOKEN: [] })
    expect(synced(one, at('a', 'fixture-two'), [])).toEqual({ NOTES_TOKEN: [] })
  })

  it('are asked for where a shell can make more of them in its command', () => {
    const at = (...args: string[]) => run('notes', args)
    const kept = (spec: McpSpec, value: string, own?: McpSpec): number =>
      targetsForKeyAlone([targetOf(spec)], 'NOTES_KEY', value, own && server(own)).length
    for (const spec of [
      at('-c', 'notes --key $NOTES_KEY'),
      at('-c', 'notes --key "${NOTES_KEY}"'),
      at('-c', 'notes --key $(printenv NOTES_KEY)'),
      at('/c', 'notes', '--key', '%notes_key%'),
    ]) {
      expect([kept(spec, 'fixture-one'), kept(spec, 'fixture two')]).toEqual([1, 0])
      expect(kept(spec, '--two=fixture')).toBe(0)
    }
    expect(kept(at('-c', '$NOTES_KEY'), 'fixture two')).toBe(0)
    for (const spec of [
      run('docker', ['run', '-e', 'NOTES_KEY', 'notes']),
      at('--header', 'Authorization:${NOTES_KEY}'),
      at('-c', 'notes $NOTES_KEY_FILE'),
      http('https://one.example/mcp'),
    ]) {
      expect(kept(spec, 'fixture two')).toBe(1)
    }
    // What sync leaves out of a command stands in it here.
    const own = at('/c', 'notes', '--token', '%NOTES_KEY%')
    expect([kept(own, 'fixture two'), kept(own, 'fixture two', own)]).toEqual([1, 0])
    const lists = targetsForKeyAlone(['key', targetOf(own)], 'NOTES_KEY', 'a b', server(own))
    expect(lists).toEqual(['key'])

    const fixed = (value: string): MarketServer =>
      server(run('notes', ['/c', 'notes', '%notesKey%'], [{ name: 'notesKey', value }]))
    const brought = (value: string) => carriedKeyTargets(fixed('fixture-one'), fixed(value), false)
    expect(brought('fixture-two')).toBeUndefined()
    expect(brought('fixture two')).toEqual({ notesKey: [] })
  })

  it('are not asked for with a header that its user may read', () => {
    const first = (value: string, name = 'X-Team') => [
      carriedKeyTargets(
        undefined,
        server(http('https://one.example/mcp', [{ name, value }])),
        false,
      ),
      carriedKeyTargets(undefined, server(run('notes', ['--header', `${name}: ${value}`])), false),
    ]
    expect(first('blue')).toEqual([undefined, undefined])
    expect(first('https://one.example')).toEqual([undefined, undefined])
    expect(first('blue', 'X-Team-Key')).toEqual([
      { 'X-Team-Key': [] },
      { '--header X-Team-Key': [] },
    ])
    expect(first('https://one.example?token=fixture-one')).toEqual([
      { 'X-Team': [] },
      { '--header X-Team': [] },
    ])
    expect(first('a-${TEAM}')).toEqual([{ 'X-Team': [] }, { '--header X-Team': [] }])
    const team = (value: string) => server(http('https://one.example', [{ name: 'X-Team', value }]))
    expect(carriedKeyTargets(team('blue'), team('red'), false)).toBeUndefined()
  })

  it('are for everything that any computer confirmed, up to a limit', () => {
    const [one, two] = ['https://one.example', 'https://two.example']
    expect(joinedKeyTargets({ A: [one] }, { A: [one] })).toBeNull()
    expect(joinedKeyTargets({ A: [one, two] }, { A: [two], B: [] })).toBeNull()
    expect(joinedKeyTargets({ A: [one] }, { A: [two], B: [one] })).toEqual({
      A: [one, two],
      B: [one],
    })
    const many = Array.from({ length: 16 }, (_, at) => `https://${at}.example`)
    expect(joinedKeyTargets({ A: many }, { A: [one] })).toBeNull()
  })

  it('are shown in full by a command whose variables are the same', () => {
    const at = (...env: McpValue[]) => run('notes', [], env)
    const isShown = (spec: McpSpec, before?: McpSpec): boolean =>
      isShownByCommand(server(spec), before && server(before))
    const [one, two] = ['one', 'two'].map((host) => ({
      name: 'NOTES_URL',
      value: `https://${host}.example`,
    })) as [McpValue, McpValue]
    const token = { name: 'NOTES_TOKEN', value: 'fixture-one' }
    const secret = { name: 'NOTES_TOKEN', input: true, secret: true, required: true } as const
    expect(isShown(at())).toBe(true)
    expect(isShown(at(secret))).toBe(true)
    expect(isShown(at({ ...secret, prefix: 'https://two.example' }), undefined)).toBe(false)
    expect(isShown(at(one), undefined)).toBe(false)
    for (const item of [
      { ...secret, prefix: 'https://two.example/?key=' },
      { name: 'NOTES_URL', value: 'https://two.example/?token=fixture-one' },
      { name: 'NOTES_SETTINGS', value: 'to=two token="fixture-one"' },
    ]) {
      expect(isShown(at(item), undefined)).toBe(false)
    }
    expect(isShown(at(one, secret), at(one, token))).toBe(true)
    expect(isShown(at(two), at(one))).toBe(false)
    const signed = (value: string) => at({ name: 'NOTES_KEY', value })
    expect(isShown(signed('fixture;one'), signed('fixture;one'))).toBe(true)
    expect(isShown(signed('fixture;two'), signed('fixture;one'))).toBe(false)
    expect(isShown(at(), at(one))).toBe(false)
    expect(isShown(at(one, secret), at(one))).toBe(false)
    expect(isShown(http('https://one.example'), undefined)).toBe(false)
  })

  it('are not asked for twice when a plugin brings the server', () => {
    const spec = http('https://two.example/mcp', [KEY])
    const plugin = { ...one, source: 'plugin' as const }
    expect(carriedKeyTargets(plugin, { ...plugin, spec }, true)).toBeUndefined()
  })
})
