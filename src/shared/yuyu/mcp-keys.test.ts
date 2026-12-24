import { describe, expect, it } from 'vitest'
import { addressIn, argKeys, keysIn, urlHost, urlKeys, urlParts, withoutKeysIn } from './mcp-keys'

const KEY = 'fixture-key-0001'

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
  ])('are not what %j has', (args) => {
    expect(argKeys(args)).toEqual([])
  })
})

describe('the keys in an address', () => {
  it.each([
    [`https://one.example/mcp?team=a&api_key=${KEY}`, [['?api_key', KEY]]],
    [`https://one.example/mcp?notes_key=${KEY}%3D#top`, [['?notes_key', `${KEY}=`]]],
    [`https://me:${KEY}@one.example/mcp`, [['user:password', `me:${KEY}`]]],
    [`https://${KEY}@one.example/mcp`, [['user:password', KEY]]],
    ['https://me@one.example/v2/mcp?team=a&token=', []],
  ])('are named after the part of it that holds them: %s', (address, keys) => {
    expect(urlKeys(address).map(({ name, value }) => [name, value])).toEqual(keys)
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
    ['JDBC', `jdbc:sqlserver://one.example;password=${KEY}`, 'sqlserver://one.example'],
    ['NOTES_CONFIG', `{"host": "one.example", "key": "${KEY}"}`, 'host=one.example'],
    ['HOST', 'notes', 'notes'],
    ['PGHOST', 'one.example', 'one.example'],
    ['BASEURL', 'one.example/v1', 'one.example/v1'],
    ['PROXY', `me:${KEY}@one.example:8080`, 'one.example:8080'],
    ['NOTES_REGISTRY', 'one.example:5000', 'one.example:5000'],
  ])('is told of %s', (name, value, address) => {
    expect(addressIn(name, value)).toBe(address)
  })

  it('is told of none that names no address', () => {
    for (const [name, value] of [
      ['NOTES_KEY', KEY],
      ['NOTES_PASSWORD', 'two.words'],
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
