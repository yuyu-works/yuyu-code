import { describe, expect, it } from 'vitest'
import { createRedactor, REDACTED } from './redact'

describe('createRedactor', () => {
  const redact = createRedactor({ home: '/Users/ann', platform: 'darwin' })

  it('masks API keys, GitHub tokens, AWS keys and JWTs', () => {
    const text = [
      'key sk-ant-api03-abcdefghijklmnopqrstuv',
      'gh ghp_abcdefghijklmnopqrstuvwxyz0123',
      'pat github_pat_11ABCDEFG0123456789_abcdefghij',
      'aws AKIAABCDEFGHIJKLMNOP',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmnop',
    ].join('\n')
    const out = redact(text)
    expect(out).not.toMatch(/sk-ant|ghp_|github_pat_|AKIA|eyJ/)
    expect(out.split(REDACTED)).toHaveLength(6)
  })

  it('masks Yuyu access and refresh tokens, and the proof that goes with them', () => {
    const token = 'Zm9vYmFyLWJhel9xdXV4LTAxMjM0NTY3ODkwMTIzNDU'
    for (const secret of [`yca_${token}`, `ycr_${token}`]) {
      expect(redact(`sent ${secret} twice`)).toBe(`sent ${REDACTED} twice`)
      expect(redact(`grant_type=refresh_token&refresh_token=${secret}`)).not.toContain(token)
    }
    expect(redact('Yuyu-Session-Proof: pgBQAZ+/8A==.XmgSwlyO+/M=')).toBe(
      `Yuyu-Session-Proof: ${REDACTED}`,
    )
  })

  it('masks authorization headers and bearer tokens', () => {
    expect(redact('Authorization: Bearer abc.def.ghi123')).toBe(`Authorization: Bearer ${REDACTED}`)
    expect(redact('authorization=token-value-123')).toBe(`authorization=${REDACTED}`)
    expect(redact('{"Authorization":"Basic dXNlcjpwYXNz"}')).toBe(
      `{"Authorization":"Basic ${REDACTED}"}`,
    )
  })

  it('masks short tokens and numeric API key headers, including in JSON diagnostics', () => {
    const headers = { authorization: 'bEaReR z9x', 'X-Goog-Api-Key': '31415926' }
    const masked = JSON.parse(redact(JSON.stringify(headers)))
    expect(masked.authorization).not.toContain('z9x')
    expect(masked['X-Goog-Api-Key']).toBe(REDACTED)
    expect(redact('x-goog-api-key: key&rest')).not.toMatch(/key&|rest/)
  })

  it('keeps diagnostics parseable when masking non-string authorization headers', () => {
    const headers = {
      'Proxy-Authorization': null,
      'X-Goog-Api-Key': 31415926,
      authorization: ['private-value ]', { other: 'hidden' }],
    }
    const record = { headers, status: 403, details: { Authorization: false } }
    const lines = [JSON.stringify(record), '{"status":200}'].join('\n')
    const masked = {
      headers: {
        'Proxy-Authorization': REDACTED,
        'X-Goog-Api-Key': REDACTED,
        authorization: REDACTED,
      },
      status: 403,
      details: { Authorization: REDACTED },
    }
    expect(
      redact(lines)
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([masked, { status: 200 }])
    expect(JSON.parse(redact(JSON.stringify(record, null, 2)))).toEqual(masked)
  })

  it('preserves Chinese text immediately after a signed URL', () => {
    const url = 'https://images.example.test/\u56fe?scope=hidden&sig=private-signature'
    for (const suffix of ['\u4e0b\u8f7d\u5931\u8d25', '\uff0c\u9519\u8bef 403']) {
      expect(redact(url + suffix)).toBe(REDACTED + suffix)
    }
    expect(redact(url + '&object=private\u56fe/hidden')).toBe(REDACTED)
  })

  it.each(['sig', 'Signature', 'X-Amz-Signature', 'X-Goog-Signature'])(
    'removes the entire signed URL for %s from diagnostics',
    (name) => {
      const url = `https://images.example.test/private-item?scope=hidden&${name}=private-signature`
      const out = JSON.parse(redact(JSON.stringify({ error: `download failed for ${url}` })))
      expect(out.error).toContain('download failed')
      expect(out.error).not.toMatch(/private-item|hidden|private-signature/)
    },
  )

  it('masks values of secret-like names but keeps counts', () => {
    expect(redact('OPENAI_API_KEY=abc123xyz')).toBe(`OPENAI_API_KEY=${REDACTED}`)
    expect(redact('{"password":"hunter22"}')).toBe(`{"password":"${REDACTED}"}`)
    expect(redact('client_secret: s3cr3t')).toBe(`client_secret: ${REDACTED}`)
    expect(redact('{"inputTokens":1234,"maxTokens":null}')).toBe(
      '{"inputTokens":1234,"maxTokens":null}',
    )
  })

  const PASSWORDS = ['hunter2hunter2', 'one two, three', 'a&b;c{d}e[f]', "it's", 'a"b"c', 'a\\b\\']

  it.each(PASSWORDS)('masks the whole of %j under its name in JSON, however deep', (password) => {
    let text = JSON.stringify({ user: 'ann', password, port: 22 })
    for (let depth = 0; depth < 4; depth++) {
      const parts = redact(text).split(REDACTED)
      expect(parts).toHaveLength(2)
      let masked: unknown = redact(text)
      while (typeof masked === 'string') masked = Object.values(JSON.parse(masked)).at(-1)
      expect(masked).toBe(22)
      expect(parts[0]).toMatch(/password\\*":\\*"$/)
      expect(parts[1]).toMatch(/^\\*",\\*"port/)
      text = JSON.stringify({ level: 'info', message: text })
    }
  })

  it.each([
    ['token=abc\\def failed', `token=${REDACTED} failed`],
    ['token="abc def" failed', `token="${REDACTED}" failed`],
    ["--token='abc' --next", `--token='${REDACTED}' --next`],
    ['sent "token=abc" to it', `sent "token=${REDACTED}" to it`],
    ['token="abc def', `token="${REDACTED}`],
    ["token='abc def", `token='${REDACTED}`],
    ['token="abc... password="def" failed', `token="${REDACTED}"${REDACTED}" failed`],
    ['{"token":"","name":"ann"}', '{"token":"","name":"ann"}'],
    ['there is no token:', 'there is no token:'],
  ])('keeps a record JSON when its message is %s', (message, masked) => {
    const record = { message, data: { name: 'x' } }
    expect(JSON.parse(redact(JSON.stringify(record)))).toEqual({ ...record, message: masked })
  })

  it.each([
    ['api_key=abc123', `api_key=${REDACTED}`],
    ['"accessToken": "xyz"', `"accessToken": "${REDACTED}"`],
    ['MY_APP_SECRET: hunter2', `MY_APP_SECRET: ${REDACTED}`],
    ['x-goog-api-key: k', `x-goog-api-key: ${REDACTED}`],
    ['password = p', `password = ${REDACTED}`],
    ['inputTokens: 12', 'inputTokens: 12'],
    [`${'x'.repeat(100)}_token: abcdef123456`, `${'x'.repeat(100)}_token: ${REDACTED}`],
  ])('reads the name in %s', (text, masked) => {
    expect(redact(text)).toBe(masked)
  })

  /** Masks `text` within a limit far above the time it takes, so that a busy machine passes. */
  function quickly(text: string): string {
    const start = performance.now()
    const masked = redact(text)
    expect(performance.now() - start).toBeLessThan(3_000)
    return masked
  }

  it.each([
    ['a-', 128 * 1024],
    ['token-', 8 * 1024],
    ['eyJ-', 128 * 1024],
    ['pwd-', 2 * 1024 * 1024],
  ])('is quick on a long run of %s', (part, length) => {
    const text = part.repeat(length / part.length)
    expect(quickly(text)).toBe(text)
  })

  it.each([
    ['pwd="', ''],
    ["pwd='", '"'],
    ['pwd:\\"', ''],
    ['pwd=\\\\', '"'],
    ['\\', '"'],
    ['"\\', '"'],
  ])('is quick on a long value of %s', (part, end) => {
    const text = `token="x${part.repeat((512 * 1024) / part.length)}${end}`
    expect(quickly(text)).toMatch(/^token="<redacted>/)
  })

  it('masks a header value cut off inside a string to the end, and is quick', () => {
    const value = '\\"'.repeat(64 * 1024)
    expect(quickly(`{"authorization":["${value}`)).toBe(`{"authorization":"${REDACTED}"`)
  })

  it('leaves an object or array under a secret-like name to the names inside it', () => {
    const json = JSON.stringify(
      {
        output_tokens_details: { thinking_tokens: 1379 },
        apiKey: { set: false, providers: true },
        tokens: [1, 2],
        credentials: { api_key: 'abc123xyz' },
      },
      null,
      2,
    )
    for (const text of [json, JSON.stringify(JSON.parse(json))]) {
      const parsed = JSON.parse(redact(text)) as Record<string, unknown>
      expect(parsed).toEqual({
        output_tokens_details: { thinking_tokens: 1379 },
        apiKey: { set: false, providers: true },
        tokens: [1, 2],
        credentials: { api_key: REDACTED },
      })
    }
  })

  it('masks sign-in query parameters without masking ordinary status fields', () => {
    const text =
      'https://auth.openai.com/oauth/authorize?client_id=test&state=private&code_challenge=value http://localhost:1455/auth/callback?code=once&state=private'
    expect(redact(text)).not.toMatch(/private|once|challenge=value/)
    expect(redact('state=ready code=200')).toBe('state=ready code=200')
  })

  it('masks the password in a URL', () => {
    expect(redact('git clone https://ann:pa55word@example.com/repo.git')).toBe(
      `git clone https://ann:${REDACTED}@example.com/repo.git`,
    )
  })

  it('masks a private key block, even cut off', () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n'
    expect(redact(`before ${key}`)).toBe(`before ${REDACTED}`)
  })

  it('masks known secrets by value', () => {
    const own = createRedactor({ secrets: () => ['pairing-code-42', 'short'] })
    expect(own('code pairing-code-42 and short')).toBe(`code ${REDACTED} and short`)
  })

  it('masks a known secret as JSON and a URL write it', () => {
    const secret = 'p"q\\r s/t+u='
    const own = createRedactor({ secrets: () => [secret] })
    const url = `https://example.com/?q=${encodeURIComponent(secret)}&page=2`
    const message = `sent ${secret} as ${JSON.stringify({ q: secret })} to ${url}`
    expect(JSON.parse(own(JSON.stringify({ message })))).toEqual({
      message: `sent ${REDACTED} as {"q":"${REDACTED}"} to https://example.com/?q=${REDACTED}&page=2`,
    })
  })

  it('leaves nothing of a known secret that holds another', () => {
    const own = createRedactor({ secrets: () => ['password', 'password-2026'] })
    expect(own('with password-2026 or password')).toBe(`with ${REDACTED} or ${REDACTED}`)
  })

  it('masks a known secret without the space around it, and never a blank one', () => {
    const own = createRedactor({ secrets: () => ['pairing-code-42\n', ' '.repeat(12), ' short  '] })
    expect(own(`pairing-code-42${' '.repeat(20)}and short`)).toBe(
      `${REDACTED}${' '.repeat(20)}and short`,
    )
  })

  it('writes the home folder as ~ only as a whole segment', () => {
    expect(redact('/Users/ann/project and /Users/anna/x')).toBe('~/project and /Users/anna/x')
    expect(redact('"/Users/ann"')).toBe('"~"')
  })

  it('keeps the literal {{secret:key}} syntax example while masking other secret names', () => {
    expect(redact('Write {{secret:key}}, not {{secret:token}} or secret:key')).toBe(
      `Write {{secret:key}}, not {{secret:${REDACTED}}} or secret:${REDACTED}`,
    )
  })

  it('writes the home folder as ~ where a URL or an id encodes it', () => {
    expect(redact('p/notes/%2FUsers%2Fann%2Fwork')).toBe('p/notes/~%2Fwork')
    expect(redact('item=%2fUsers%2fann&x=1 and %2FUsers%2Fanna')).toBe(
      'item=~&x=1 and %2FUsers%2Fanna',
    )
  })

  it('handles Windows homes in plain and JSON-escaped text', () => {
    const win = createRedactor({ home: 'C:\\Users\\Ann', platform: 'win32' })
    expect(win('c:\\users\\ann\\code')).toBe('~\\code')
    expect(win('{"cwd":"C:\\\\Users\\\\Ann\\\\code"}')).toBe('{"cwd":"~\\\\code"}')
    expect(win('file:///C:/Users/Ann/code and C%3A%5CUsers%5CAnn%5Ccode')).toBe(
      'file:///~/code and ~%5Ccode',
    )
  })
})
