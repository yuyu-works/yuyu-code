import { describe, expect, it } from 'vitest'
import {
  addressIn,
  argKeys,
  keysIn,
  toldText,
  urlHost,
  urlKeys,
  urlParts,
  withoutKeysIn,
} from './mcp-keys'

const KEY = 'fixture-key-0001'
/** One that looks like a key without a name. */
const ROW = 'fixtureKey00010002'
/** How many milliseconds it takes. */
const timeOf = (read: () => unknown): number => {
  const start = performance.now()
  read()
  return performance.now() - start
}

describe('the keys among the arguments of a command', () => {
  it.each([
    [['--api-key', KEY], '--api-key'],
    [['--notes-key', KEY], '--notes-key'],
    [[`--notes-token=${KEY}`], '--notes-token'],
    [['--pat', KEY], '--pat'],
    [['-k', KEY], '-k'],
    [['--notes-auth', KEY], '--notes-auth'],
    [['--header', `Authorization: Bearer ${KEY}`], '--header Authorization'],
    [['--header', `Authorization:${KEY}`], '--header Authorization'],
    [['-H', `X-Notes: ${KEY}`], '-H X-Notes'],
    [[`-HX-Notes: ${KEY}`], '-H X-Notes'],
    [[`--header=X-Notes: ${KEY}`], '--header X-Notes'],
    [['-e', `NOTES_TOKEN=${KEY}`], '-e NOTES_TOKEN'],
    [[`-eNOTES_KEY=${KEY}`], '-e NOTES_KEY'],
    [['--env', `notesPat=${KEY}`], '--env notesPat'],
    [[`--env=NOTES_PAT=${KEY}`], '--env NOTES_PAT'],
    [['run', `NOTES_KEY=${KEY}`], 'args[1]'],
    [['sh', '-c', `NOTES_KEY=${KEY} notes serve`], 'args[2]'],
    [['-e', `NOTES_KEY="${KEY}";serve()`], 'args[1]'],
    [['--config', `{"apiKey": "${KEY}", "to": "\${HOST}"}`], 'args[1]'],
    [['--config', `api_key: ${KEY}\nto: one.example`], 'args[1]'],
    [['--header', `X-Notes-Key: ${KEY}\nHost: one.example`], 'args[1]'],
    [['--db', `Server=one.example;Password=${KEY}`], 'args[1]'],
    [['-c', `notes --notes-key ${KEY} serve`], 'args[1]'],
    [[`https://one.example/mcp?token=${KEY}`], 'args[0]'],
    [['--headers', 'X-Notes', KEY, 'https://one.example/sse'], '--headers X-Notes'],
    [['-H', 'Authorization', `Bearer ${KEY}`], '-H Authorization'],
    [['-e', 'NOTES_KEY', KEY, '--', 'npx'], '-e NOTES_KEY'],
    [['--env', 'NOTES_PAT', KEY], '--env NOTES_PAT'],
    [['--auth-header', KEY, 'https://one.example/sse'], '--auth-header'],
    [['--auth-header', `X-Notes-Key: ${KEY}`], '--auth-header X-Notes-Key'],
    [['-u', `me:${KEY}`], '-u'],
    [['--proxy-user', `me:${KEY}`], '--proxy-user'],
    [['--user', `${KEY}:`], '--user'],
    [['-c', `notes -u me:${KEY}`], 'args[1]'],
    [['-c', `notes --headers X-Notes-Key ${KEY}`], 'args[1]'],
    [['-c', `notes -H "Authorization: Notes ${KEY}"`], 'args[1]'],
    [['-c', `notes -H Authorization: Notes ${KEY}`], 'args[1]'],
    [[`https://one.example/s/${KEY}/mcp`], 'args[0]'],
    [[`https://one.example/mcp?ak=${KEY}`], 'args[0]'],
  ])('are found in %j', (args, name) => {
    expect(argKeys(args)).toMatchObject([{ name, value: KEY }])
  })

  it('are found side by side, each under a name of its own', () => {
    const headers = ['--header', 'X-One: fixture-one', '--header', 'X-One: fixture-two']
    const keys = argKeys([...headers, `postgres://me:${KEY}@one.example/notes?password=other`])
    expect(keys.map(({ name, value }) => [name, value])).toEqual([
      ['--header X-One', 'fixture-one'],
      ['args[3]', 'fixture-two'],
      ['args[4]', `me:${KEY}`],
      ['args[4] 2', 'other'],
    ])
  })

  it.each([
    ['--api-key', '--fixture-key'],
    ['--api_key', '--fixture=key'],
    ['-token', '-efixture=key'],
    ['-token', '-HX-Notes:fixture'],
    ['--notes-key', '-efixture='],
    ['--notes', `sk-${'a'.repeat(20)}=`],
  ])('are found after %s even if they look like something else: %s', (flag, key) => {
    const name = flag === '--notes' ? 'args[1]' : flag
    expect(argKeys([flag, key])).toMatchObject([{ name, value: key }])
  })

  it('are found after a flag for one that comes after a switch', () => {
    for (const flag of ['--api-key', '--api_key', '--NOTES_KEY', '-token']) {
      expect(argKeys(['-k', flag, KEY])).toMatchObject([{ name: flag, value: KEY }])
      expect(argKeys(['-k', `${flag}=${KEY}`])).toMatchObject([{ name: flag, value: KEY }])
    }
    expect(argKeys(['--bearer', '--token', KEY])).toContainEqual({ name: '--token', value: KEY })
    expect(argKeys(['--bearer', `--token=${KEY}`])).toMatchObject([{ name: '--token', value: KEY }])
  })

  it.each([
    [['--token-file', '/run/notes']],
    [['--max-tokens', '100']],
    [['--no-auth', 'serve']],
    [['--use-api-key', 'serve']],
    [['--compat', 'v1']],
    [['-e', 'NOTES_KEY']],
    [['-e', 'NOTES_URL=https://one.example']],
    [['--header', 'Accept: application/json']],
    [['--header', 'Authorization: Bearer ${NOTES_KEY}']],
    [['--api-key', '${NOTES_KEY}']],
    [['--api-key', '<REDACTED>']],
    [['--keyboard', 'one.example:443']],
    [['https://one.example/mcp', '--read']],
    [['-e', 'production', 'serve']],
    [['-e', 'NOTES_KEY', '--read']],
    [['-u', 'me', 'one.example']],
    [['-u', '1000:1000']],
    [['--user', '10001:10002']],
    [['-u', 'https://one.example/mcp']],
    [['-u', 'me:${NOTES_KEY}']],
    [['-k', 'https://one.example/mcp']],
    [['https://one.example/notes-server/v2024/notes-2024/mcp?team=notes-team']],
    [['https://one.example/${NOTES_KEY_0001}/mcp?token=${NOTES_KEY_0001}']],
    [['git+https://one.example/notes.git@0123456789abcdef']],
  ])('are not what %j has', (args) => {
    expect(argKeys(args)).toEqual([])
  })

  it.each([
    [['start', ROW], 1],
    [['-a', 'notes', '-s', ROW], 3],
    [['--config', `${ROW}.fixture.${ROW}`], 1],
    [[`fixture/${ROW}:${ROW}`], 0],
    [['-y', 'notes', `${ROW}==`], 2],
    [['--header', ROW, 'https://one.example/sse'], 1],
    [['--settings', `team:notes,notes-key:${ROW}`], 1],
    [['--settings', `team:notes,${ROW}`], 1],
  ])('are found by their looks in %j', (args, at) => {
    expect(argKeys(args)).toMatchObject([{ name: `args[${at}]` }])
    expect(JSON.stringify(argKeys(args))).toContain(ROW)
  })

  it.each([
    [['--notes-id', ROW]],
    [['--host', ROW]],
    [['-s', `${ROW}.one.example:443`]],
    [[`--${ROW}`]],
    [[`/run/${ROW}/notes`]],
    [[`dist/${ROW}.js`]],
    [[`notes@sha256:${ROW}`]],
    [[`postgres://one.example/${ROW}`]],
    [['-c', `notes start ${ROW}`]],
    [['notesServer2024', 'notesServerWithoutDigits']],
    [['0123456789012345', 'notes-server-with-a-long-name-2024']],
  ])('are not what looks like %j', (args) => {
    expect(argKeys(args)).toEqual([])
  })

  it.each([
    ['docker', ['run', '-i', '-e', 'NOTES_KEY', 'notes-image-2024']],
    ['podman', ['run', '--env', 'NOTES_KEY', 'notes/mcp:1.0']],
    ['sudo', ['docker', 'run', '-e', 'NOTES_KEY', 'notes/mcp:1.0']],
    ['docker', ['run', '-u', 'node:node', 'notes/mcp:1.0']],
    ['docker', ['run', `notes/mcp:${ROW}`]],
    ['sh', ['-c', 'docker run -e NOTES_KEY notes-image-2024']],
    ['sh', ['-c', 'docker run -u node:node notes/mcp:1.0']],
  ])('are not what a container of %s takes: %j', (command, args) => {
    expect(argKeys(args, command)).toEqual([])
  })
})

describe('the keys in an address', () => {
  it.each([
    [`https://one.example/mcp?team=a&api_key=${KEY}`, [['?api_key', KEY]]],
    [`https://one.example/mcp?notes_key=${KEY}%3D#top`, [['?notes_key', `${KEY}=`]]],
    [`https://me:${KEY}@one.example/mcp`, [['user:password', `me:${KEY}`]]],
    [`https://${KEY}@one.example/mcp`, [['user:password', KEY]]],
    [`https://one.example/s/${KEY}/mcp`, [['path[2]', KEY]]],
    [`https://one.example/mcp?k=${KEY}`, [['?k', KEY]]],
    [`https://gate.example/https://me:${KEY}@one.example/mcp`, [['path[3]', `me:${KEY}`]]],
    [
      `https://gate.example/?to=https:/me:${KEY}@one.example/mcp`,
      [['?to user:password', `me:${KEY}`]],
    ],
    [
      `https://gate.example/?to=https:\\\\me:${KEY}@one.example\\mcp`,
      [['?to user:password', `me:${KEY}`]],
    ],
    [
      `https://gate.example/?to=https%3A%2F%2Fone.example%2F%3Ftoken%3D${KEY}`,
      [['?to ?token', KEY]],
    ],
    ['https://me@one.example/v2/mcp?team=a&token=', []],
    ['https://gate.example/?to=https://notes-server-0001.example/mcp', []],
    ['https://gate.example/?to=https:\\\\one.example\\mcp&dir=C:\\\\notes', []],
    [`postgres://one.example/${KEY}`, []],
  ])('are named after the part of it that holds them: %s', (address, keys) => {
    expect(urlKeys(address).map(({ name, value }) => [name, value])).toEqual(keys)
  })

  it('are found in less than a second in one of 200 KB', () => {
    const address = `https://one.example/mcp${'?'.repeat(200_000)}`
    expect(timeOf(() => urlKeys(address))).toBeLessThan(1000)
    expect(urlKeys(`${address}token=${KEY}`)).toMatchObject([{ name: '?token', value: KEY }])
  })
})

describe('a text with a key in it', () => {
  it('is told without it', () => {
    for (const [text, without] of [
      [`postgres://me:${KEY}@one.example/notes`, 'postgres://one.example/notes'],
      [`https://one.example/mcp?token=${KEY}&team=a#b`, 'https://one.example/mcp?team=a#b'],
      [`NOTES_KEY=${KEY} notes serve`, 'NOTES_KEY=<REDACTED> notes serve'],
      [`notes --api-key '${KEY} two' serve`, "notes --api-key '<REDACTED>' serve"],
      [`curl "one.example?notes_key=${KEY}&a=b"`, 'curl "one.example?notes_key=<REDACTED>&a=b"'],
      [`{\\"token\\": \\"${KEY}\\"}`, '{\\"token\\": \\"<REDACTED>\\"}'],
      [`notes -H "Authorization: Key ${KEY}" to`, 'notes -H "Authorization: <REDACTED>" to'],
      [`notes -H Authorization: Key ${KEY}\nto`, 'notes -H Authorization: <REDACTED>\nto'],
      [`notes -H Authorization:${KEY} to`, 'notes -H Authorization:<REDACTED> to'],
      [`notes -H 'Cookie: a=${KEY}; b=${KEY}' to`, "notes -H 'Cookie: <REDACTED>' to"],
      [`notes --headers X-Notes-Key ${KEY} to`, 'notes --headers X-Notes-Key <REDACTED> to'],
      [`notes -u me:${KEY} to`, 'notes -u me:<REDACTED> to'],
      [`team:notes,notes-key:${KEY}`, 'team:notes,notes-key:<REDACTED>'],
      ['NOTES_KEY=$OTHER_KEY notes', 'NOTES_KEY=$OTHER_KEY notes'],
      ['example/notes-key:1.0', 'example/notes-key:1.0'],
      [
        `{"apiKey": "${KEY}", "host": "one.example"}`,
        '{"apiKey": "<REDACTED>", "host": "one.example"}',
      ],
      ['notes serve --host one.example', 'notes serve --host one.example'],
    ] as const) {
      expect(withoutKeysIn(text)).toBe(without)
    }
  })

  it('is told with one that can be more than a key, which a log leaves out', () => {
    const asItIs = (_: string, part: string): string => part
    for (const [text, logged] of [
      [`NOTES_KEY="${KEY}$(two)" notes`, 'NOTES_KEY="<REDACTED>" notes'],
      [`NOTES_KEY= ${KEY}`, 'NOTES_KEY= <REDACTED>'],
      [`notes --api-key '${KEY} two' serve`, "notes --api-key '<REDACTED>' serve"],
      [`notes --api-key ${KEY};two`, 'notes --api-key <REDACTED>'],
      [`notes https://me:${KEY}$@one.example/`, 'notes https://one.example/'],
      [`notes https:///${KEY}$@one.example/`, 'notes https://one.example/'],
      [`notes https://${KEY}@two.example:80@one.example/`, 'notes https://one.example/'],
      ['notes --notes-key two.example', 'notes --notes-key <REDACTED>'],
      [`notes --notes-key /run/${KEY}`, 'notes --notes-key <REDACTED>'],
      [`notes --notes-key "-${KEY}"`, 'notes --notes-key "<REDACTED>"'],
      [`NOTES_AUTH="me:${KEY}@one.example" notes`, 'NOTES_AUTH="<REDACTED>" notes'],
      [`AUTH_HOST=me:${KEY}@one.example notes`, 'AUTH_HOST=<REDACTED> notes'],
      ['notes({token: notes.key_0001})', 'notes({token: <REDACTED>})'],
      ['notes -k two', 'notes -k <REDACTED>'],
      [`notes -k ${KEY}`, 'notes -k <REDACTED>'],
      [
        `notes -H 'Authorization: Notes key=${KEY}, to=https://one.example' to`,
        "notes -H 'Authorization: <REDACTED>' to",
      ],
    ] as const) {
      expect([toldText(text, asItIs), withoutKeysIn(text)]).toEqual([text, logged])
    }
    for (const text of [
      `NOTES_KEY='${KEY}' notes`,
      `NOTES_KEY=${KEY}&& notes`,
      `notes -H "Authorization: Bearer ${KEY}=="`,
      `{"token": "${KEY}"}`,
      `notes https://one.example/mcp?token=${KEY}& two`,
      `https://one.example/?a=(b)&to%6ben=${KEY}#c`,
    ]) {
      expect(toldText(text, asItIs)).toBe(
        text.replace(/(?:Bearer )?fixture-key-0001(?:==)?/, '<REDACTED>'),
      )
    }
    expect(toldText('https://me@one.example/mcp', asItIs)).toBe('https://one.example/mcp')
    const address = `postgres://me:${KEY}%40@one.example/notes?notes_key=${KEY}%3D&a=(b)`
    expect(toldText(address, asItIs)).toBe(
      'postgres://one.example/notes?notes_key=<REDACTED>&a=(b)',
    )
  })

  it('is read in less than a second when it has 200 KB', () => {
    const text = `notes ${'a='.repeat(100_000)}`
    expect(timeOf(() => withoutKeysIn(text))).toBeLessThan(1000)
    expect(withoutKeysIn(`${text}; NOTES_KEY=${KEY}`)).toBe(`${text}; NOTES_KEY=<REDACTED>`)
  })

  it('has only the key taken for one', () => {
    expect(keysIn(`Bearer ${KEY}`, true)).toEqual([KEY])
    expect(keysIn(`https://one.example/mcp?token=${KEY}`, true)).toEqual([KEY])
    expect(keysIn('https://one.example/mcp', true)).toEqual(['https://one.example/mcp'])
    expect(keysIn('${NOTES_KEY}', true)).toEqual(['${NOTES_KEY}'])
    for (const value of ['', '<REDACTED>', '${NOTES_KEY}', 'one.example']) {
      expect(keysIn(value, false)).toEqual([])
    }
  })
})

describe('the address in a key', () => {
  it.each([
    ['NOTES_TOKEN_URL', `https://one.example/hooks/${KEY}`, 'https://one.example'],
    [
      'DATABASE_URI',
      `postgres://me:${KEY}@one.example,two.example/notes`,
      'postgres://one.example,two.example',
    ],
    ['PG_DSN', `host=one.example user=me password=${KEY}`, 'host=one.example'],
    ['CONNECTION', `Server=one.example;Password=${KEY}`, 'Server=one.example'],
    ['CONNECTION', `Server=me:${KEY}@one.example`, 'Server=one.example'],
    ['CONNECTION', `API_HOST=one.example API_KEY=${KEY}`, 'API_HOST=one.example'],
    ['JDBC', `jdbc:sqlserver://one.example;password=${KEY}`, 'sqlserver://one.example'],
    ['NOTES_CONFIG', `{"host": "one.example", "key": "${KEY}"}`, 'host=one.example'],
    ['NOTES_CONFIG', `{\\"dbHost\\": \\"one\\", \\"key\\": \\"${KEY}\\"}`, 'dbHost=one'],
    [
      'NOTES_CONFIG',
      `{"proxy": "http://me:${KEY}@one.example/"}`,
      'http://one.example proxy=http://one.example',
    ],
    ['HOST', 'notes', 'notes'],
    ['PGHOST', 'one.example', 'one.example'],
    ['BASEURL', 'one.example/v1', 'one.example'],
    ['NOTES_AUTH_URL', `one.example/v1?token=${KEY}`, 'one.example'],
    ['NOTES_AUTH_URL', `one.example:6379,password=${KEY}`, 'one.example:6379'],
    ['NOTES_AUTH_HOST', `notes:${KEY}`, 'notes'],
    ['NOTES_AUTH_HOST', 'tcp:notes,1433', 'tcp:notes 1433'],
    ['PROXY', `me:${KEY}@one.example:8080`, 'one.example:8080'],
    ['NOTES_REGISTRY', 'one.example:5000', 'one.example:5000'],
    [
      'DATABASE_URI',
      `postgres://me:${KEY}@one.example/notes?host=two.example&a=b`,
      'postgres://one.example host=two.example',
    ],
    ['NOTES_CACHE', `one.example:6379,password=${KEY},ssl=true`, 'one.example:6379'],
    ['NOTES_CACHE', `ONE.EXAMPLE.:6379,password=${KEY}`, 'ONE.EXAMPLE.:6379'],
    ['NOTES_CACHE', `[2001:db8::1]:6379,password=${KEY}`, '[2001:db8::1]:6379'],
    ['NOTES_DB', `jdbc:oracle:thin:me/${KEY}@one.example:1521:a`, 'one.example:1521'],
    ['NOTES_DB', `me:${KEY}@tcp(one.example:3306)/notes`, 'one.example:3306'],
    ['NOTES_DB', `(ADDRESS=(HOST=one.example)(PORT=1))(ID=${KEY})`, 'HOST=one.example'],
  ])('is told of %s', (name, value, address) => {
    expect(addressIn(name, value)).toBe(address)
  })

  it('is told of none that names no address', () => {
    for (const [name, value] of [
      ['NOTES_KEY', KEY],
      ['NOTES_PASSWORD', 'two.words'],
      ['NOTES_PASSWORD', `a@(${KEY})b`],
      ['NOTES_LOGIN', `my-server:${KEY}`],
      ['NOTES_AUTH_URL', `/${KEY}`],
      ['NOTES_ID', 'two words'],
      ['NOTES_HOST', `sk-${'a'.repeat(20)}`],
      ['NOTES_HOST', '<REDACTED>'],
      ['NOTES_HOST', ''],
    ] as const) {
      expect(addressIn(name, value)).toBeNull()
    }
  })

  it('is the host alone, whatever else can be a key', () => {
    expect(urlHost(`https://me:${KEY}@one.example:8443/${KEY}?a=${KEY}#${KEY}`)).toBe(
      'https://one.example:8443',
    )
    expect(urlHost(`mongodb://me:${KEY}@one.example:1,two.example:2/${KEY}`)).toBe(
      'mongodb://one.example:1,two.example:2',
    )
    const parts = urlParts(`see https://me:fixture-pw@one.example/s/${KEY}/mcp?k=fixture-key-0002`)
    expect(parts).toEqual(expect.arrayContaining(['fixture-pw', KEY, 'fixture-key-0002']))
    expect(parts).not.toContain('mcp')
  })
})
