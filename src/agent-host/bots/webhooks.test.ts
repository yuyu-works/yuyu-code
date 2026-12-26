import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const compared = vi.hoisted(() => ({ calls: 0 }))
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return {
    ...actual,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      compared.calls++
      return actual.timingSafeEqual(a, b)
    },
  }
})

import {
  WebhookConnector,
  checkWebhookAuth,
  checkWebhookSignature,
  parseConnectorFrame,
  signWebhookBody,
  webhookAckFrame,
  webhookData,
  webhookHostId,
  webhookWorkTitle,
  webhooksFrame,
  type ConnectorSocket,
  type WebhookAnswer,
  type WebhookCall,
} from './webhooks'

const SECRET = 'whsec_test-secret'
const BODY = Buffer.from('{"status":"failed","run":42}')
const NOW = 1_800_000_000_000
const SECONDS = Math.floor(NOW / 1000)

function forwarded(headers: Record<string, string>, query?: string): WebhookCall {
  const frame = parseConnectorFrame(
    JSON.stringify({
      type: 'webhook',
      deliveryId: 'wh_1',
      entryId: 'Abcdefghijklmnop1234',
      method: 'POST',
      headers,
      query,
      bodyBase64: BODY.toString('base64'),
      receivedAt: NOW,
    }),
  )
  if (frame?.type !== 'webhook') throw new Error('Expected a forwarded webhook')
  return frame.call
}

function signedHeaders(timestamp: number, brand = 'kettu'): Record<string, string> {
  return {
    [`x-${brand}-timestamp`]: String(timestamp),
    [`x-${brand}-signature`]: signWebhookBody(SECRET, timestamp, BODY),
  }
}

function githubSignature(body: Buffer, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

describe.each(['yuyu', 'kettu'])('%s webhook calls', (brand) => {
  const signed = (timestamp: number) => forwarded(signedHeaders(timestamp, brand)).headers
  const withToken = (headers: Record<string, string>, query?: string) =>
    checkWebhookAuth(forwarded(headers, query), SECRET, NOW, { authMode: 'token' })

  it('takes a signature over the timestamp and the raw body', () => {
    const headers = signed(SECONDS)
    expect(headers['x-kettu-signature']).toBe(
      `sha256=${createHmac('sha256', SECRET).update(`${SECONDS}.`).update(BODY).digest('hex')}`,
    )
    expect(checkWebhookSignature(headers, BODY, SECRET, NOW)).toBe('kettu')
  })

  it('refuses a wrong secret, a changed body and a malformed signature', () => {
    expect(checkWebhookSignature(signed(SECONDS), BODY, 'whsec_other', NOW)).toBeNull()
    expect(
      checkWebhookSignature(signed(SECONDS), Buffer.from('{"status":"ok"}'), SECRET, NOW),
    ).toBeNull()
    const headers = { ...signedHeaders(SECONDS, brand), [`x-${brand}-signature`]: 'sha256=abc' }
    expect(withToken({ ...headers, 'x-codeup-token': SECRET })).toBeNull()
  })

  it('does not fall back to a valid token when half the signature is missing', () => {
    const token = { 'x-codeup-token': SECRET }
    expect(withToken({ ...token, [`x-${brand}-timestamp`]: String(SECONDS) })).toBeNull()
    expect(
      withToken({ ...token, [`x-${brand}-signature`]: signWebhookBody(SECRET, SECONDS, BODY) }),
    ).toBeNull()
  })

  it('refuses a timestamp more than five minutes from now, either way', () => {
    expect(checkWebhookSignature(signed(SECONDS - 299), BODY, SECRET, NOW)).toBe('kettu')
    expect(checkWebhookSignature(signed(SECONDS - 301), BODY, SECRET, NOW)).toBeNull()
    expect(checkWebhookSignature(signed(SECONDS + 301), BODY, SECRET, NOW)).toBeNull()
    expect(
      checkWebhookSignature(
        forwarded({ ...signedHeaders(SECONDS, brand), [`x-${brand}-timestamp`]: `${SECONDS}.5` })
          .headers,
        BODY,
        SECRET,
        NOW,
      ),
    ).toBeNull()
  })

  it('takes a static token in a header or query parameter', () => {
    expect(withToken({ [`X-${brand}-Token`]: SECRET })).toMatchObject({
      kind: 'token',
      source: 'header',
    })
    expect(withToken({}, `${brand}_token=${SECRET}`)).toMatchObject({
      kind: 'token',
      source: 'query',
    })
  })

  it('keeps signatures, timestamps and credentials out of the Bot data', () => {
    const call = forwarded(
      { ...signedHeaders(SECONDS, brand), [`x-${brand}-token`]: SECRET, 'x-event': 'deploy' },
      `${brand}_token=${SECRET}&${brand}_key=private&stage=build`,
    )
    const data = webhookData(call, null)
    expect(data).toContain('deploy')
    expect(data).toContain('build')
    expect(data).not.toMatch(/token|timestamp|signature|sha256|private/i)
    expect(data).not.toContain(SECRET)
    expect(data).not.toContain(String(SECONDS))
  })
})

describe('webhook signatures', () => {
  const auth = (headers: Record<string, string>) =>
    checkWebhookAuth(forwarded(headers), SECRET, NOW, { authMode: 'signature' })

  it('accepts a valid new signature even when the old one is wrong', () => {
    const headers = { ...signedHeaders(SECONDS, 'yuyu'), ...signedHeaders(SECONDS - 600) }
    expect(auth(headers)).toEqual({ kind: 'kettu' })
  })

  it.each<Record<string, string>>([
    { 'x-yuyu-signature': 'invalid', 'x-yuyu-timestamp': String(SECONDS) },
    { 'x-yuyu-timestamp': String(SECONDS) },
    { 'x-yuyu-signature': signWebhookBody(SECRET, SECONDS, BODY) },
  ])('never completes or replaces invalid new headers %j with a valid old pair', (headers) => {
    expect(auth({ ...signedHeaders(SECONDS), ...headers })).toBeNull()
  })

  it("takes GitHub's X-Hub-Signature-256 over the body", () => {
    expect(
      checkWebhookSignature({ 'x-hub-signature-256': githubSignature(BODY) }, BODY, SECRET, NOW),
    ).toBe('github')
    expect(
      checkWebhookSignature(
        { 'x-hub-signature-256': githubSignature(BODY, 'whsec_other') },
        BODY,
        SECRET,
        NOW,
      ),
    ).toBeNull()
  })

  it("holds a call carrying Kettu's headers to them, whatever GitHub's says", () => {
    const headers = {
      ...signedHeaders(SECONDS - 600),
      'x-hub-signature-256': githubSignature(BODY),
    }
    expect(checkWebhookSignature(headers, BODY, SECRET, NOW)).toBeNull()
  })

  it('refuses a call without a signature', () => {
    expect(
      checkWebhookSignature({ 'content-type': 'application/json' }, BODY, SECRET, NOW),
    ).toBeNull()
  })

  it('compares signatures in constant time, never comparing ones of another length', () => {
    compared.calls = 0
    expect(checkWebhookSignature(signedHeaders(SECONDS), BODY, SECRET, NOW)).toBe('kettu')
    expect(compared.calls).toBe(1)
    compared.calls = 0
    expect(
      checkWebhookSignature({ 'x-hub-signature-256': 'sha256=00' }, BODY, SECRET, NOW),
    ).toBeNull()
    expect(compared.calls).toBe(0)
  })

  it('accepts Gitee signed headers within five minutes and refuses stale or wrong ones', () => {
    const stamp = String(NOW)
    const token = createHmac('sha256', SECRET).update(`${stamp}\n${SECRET}`).digest('base64')
    expect(
      checkWebhookSignature(
        { 'x-gitee-timestamp': stamp, 'x-gitee-token': token },
        BODY,
        SECRET,
        NOW,
      ),
    ).toBe('gitee')
    const stale = String(NOW - 301_000)
    const staleToken = createHmac('sha256', SECRET).update(`${stale}\n${SECRET}`).digest('base64')
    expect(
      checkWebhookSignature(
        { 'x-gitee-timestamp': stale, 'x-gitee-token': staleToken },
        BODY,
        SECRET,
        NOW,
      ),
    ).toBeNull()
  })
})

describe('webhook auth modes and parameter passthrough', () => {
  it('enforces HMAC in signature mode and accepts platform/custom/query tokens in token mode', () => {
    const codeupCall = { headers: { 'x-codeup-token': SECRET }, body: BODY }
    expect(checkWebhookAuth(codeupCall, SECRET, NOW, { authMode: 'signature' })).toBeNull()
    expect(checkWebhookAuth(codeupCall, SECRET, NOW, { authMode: 'token' })).toEqual({
      kind: 'token',
      source: 'header',
      name: 'x-codeup-token',
    })

    expect(
      checkWebhookAuth({ headers: { 'x-projex-signature': SECRET }, body: BODY }, SECRET, NOW, {
        authMode: 'token',
      }),
    ).toEqual({ kind: 'token', source: 'header', name: 'x-projex-signature' })

    expect(
      checkWebhookAuth(
        { headers: { authorization: `Bearer ${SECRET}` }, body: BODY },
        SECRET,
        NOW,
        { authMode: 'token' },
      ),
    ).toEqual({ kind: 'token', source: 'header', name: 'authorization' })

    expect(
      checkWebhookAuth({ headers: { 'x-my-custom-auth': SECRET }, body: BODY }, SECRET, NOW, {
        authMode: 'token',
        authHeader: 'x-my-custom-auth',
      }),
    ).toEqual({ kind: 'token', source: 'header', name: 'x-my-custom-auth' })

    expect(
      checkWebhookAuth(
        { headers: {}, query: `env=prod&token=${encodeURIComponent(SECRET)}`, body: BODY },
        SECRET,
        NOW,
        { authMode: 'token' },
      ),
    ).toEqual({ kind: 'token', source: 'query', name: 'token' })

    // Tampered Kettu signature headers cannot fall back to a static token in token mode.
    expect(
      checkWebhookAuth(
        {
          headers: { ...signedHeaders(SECONDS - 600), 'x-codeup-token': SECRET },
          body: BODY,
        },
        SECRET,
        NOW,
        { authMode: 'token' },
      ),
    ).toBeNull()

    // Token mode still accepts valid HMAC signatures.
    expect(
      checkWebhookAuth({ headers: signedHeaders(SECONDS), body: BODY }, SECRET, NOW, {
        authMode: 'token',
      }),
    ).toEqual({ kind: 'kettu' })

    // None mode skips secret verification even when no secret is present.
    expect(checkWebhookAuth({ headers: {}, body: BODY }, null, NOW, { authMode: 'none' })).toEqual({
      kind: 'none',
    })
  })

  it('passes non-sensitive query params and headers to the Bot while redacting secrets', () => {
    const call: WebhookCall = {
      deliveryId: 'wh_params_1',
      entryId: 'Abcdefghijklmnop1234',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'codeup-event': 'Merge Request Hook',
        'x-env': 'prod',
        'x-codeup-token': SECRET,
        'x-my-custom-gate': SECRET,
        authorization: `Bearer ${SECRET}`,
      },
      query: `env=prod&tag=a&tag=b&token=${encodeURIComponent(SECRET)}&kettu_key=mr-9&leaked=${encodeURIComponent(SECRET)}`,
      body: BODY,
      receivedAt: NOW,
    }
    const text = webhookData(call, 'mr-9', {
      authHeader: 'x-my-custom-gate',
      redactSecret: SECRET,
    })
    expect(text).toContain('key="mr-9"')
    expect(text).toContain('Query parameters:')
    expect(text).toContain('"env": "prod"')
    expect(text).toContain('"tag": [\n    "a",\n    "b"\n  ]')
    expect(text).toContain('Headers:')
    expect(text).toContain('"codeup-event": "Merge Request Hook"')
    expect(text).toContain('"x-env": "prod"')
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('x-codeup-token')
    expect(text).not.toContain('x-my-custom-gate')
    expect(text).not.toContain('authorization')
    expect(text).not.toContain('"token"')
    expect(text).not.toContain('"leaked"')
  })
})

describe('connector frames', () => {
  const ENTRY = 'Abcdefghijklmnop1234'

  it('prefers each new name, preserving repeated values and unrelated headers', () => {
    const call = forwarded(
      {
        'X-Yuyu-Key': 'current',
        'x-kettu-key': 'old',
        'x-kettu-delivery': 'old-id',
        'X-YuYu-Delivery': 'current-id',
        'X-Yuyu-Token': 'wrong',
        'X-Kettu-Token': SECRET,
        'X-Yuyu-Other': 'extra',
      },
      `?yuyu_key=a&kettu_key=b&yuyu_key=c&kettu_token=${SECRET}&%79uyu_token=bad&tag=one&tag=two`,
    )
    expect(call.headers).toEqual({
      'x-kettu-key': 'current',
      'x-kettu-delivery': 'current-id',
      'x-kettu-token': 'wrong',
      'x-yuyu-other': 'extra',
    })
    const params = new URLSearchParams(call.query)
    expect(params.getAll('kettu_key')).toEqual(['a', 'c'])
    expect(params.getAll('kettu_token')).toEqual(['bad'])
    expect(params.getAll('tag')).toEqual(['one', 'two'])
    expect(checkWebhookAuth(call, SECRET, NOW, { authMode: 'token' })).toBeNull()
  })

  it('uses the configured header alias for redaction even if another header authenticated', () => {
    const call = forwarded({ 'X-Yuyu-Delivery': 'hidden', 'x-codeup-token': SECRET })
    expect(webhookData(call, null, { authHeader: 'x-yuyu-delivery' })).not.toContain('hidden')
  })

  it('leaves the raw query alone when no new parameter is present', () => {
    const query = 'kettu_key=a%20b&&flag&x=%2f&tag=~&tag=yuyu_key'
    expect(forwarded({}, query).query).toBe(query)
  })

  it('reads a forwarded call with its raw body and optional query string', () => {
    const frame = parseConnectorFrame(
      JSON.stringify({
        type: 'webhook',
        deliveryId: 'wh_0d5c3c6a-3c1e-4d5e-9f00-1a2b3c4d5e6f',
        entryId: ENTRY,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-kettu-key': 'deploy-7' },
        query: '?env=prod&branch=main',
        bodyBase64: BODY.toString('base64'),
        receivedAt: NOW,
      }),
    )
    expect(frame?.type).toBe('webhook')
    if (frame?.type !== 'webhook') return
    expect(frame.call.body.equals(BODY)).toBe(true)
    expect(frame.call.query).toBe('env=prod&branch=main')
    expect(frame.call.headers).toEqual({
      'content-type': 'application/json',
      'x-kettu-key': 'deploy-7',
    })
  })

  it.each([
    ['a delivery id of another shape', { deliveryId: 'nope' }],
    ['an entry id of another shape', { entryId: 'short' }],
    ['a method the connector never forwards', { method: 'GET' }],
    ['a body past what the connector forwards', { bodyBase64: 'A'.repeat(100 * 1024) }],
    ['a query string past what the connector forwards', { query: 'a'.repeat(5 * 1024) }],
    ['a non-string query', { query: 123 }],
    [
      'too many headers before folding aliases',
      {
        headers: {
          ...Object.fromEntries(Array.from({ length: 63 }, (_, i) => [`h${i}`, ''])),
          'x-yuyu-key': 'a',
          'x-kettu-key': 'b',
        },
      },
    ],
    [
      'too many header characters before folding aliases',
      {
        headers: { 'x-yuyu-key': 'a', 'x-kettu-key': 'b'.repeat(8180) },
      },
    ],
    [
      'too many query characters before folding aliases',
      { query: `yuyu_key=a&kettu_key=${'b'.repeat(4090)}` },
    ],
    ['headers that are not text', { headers: { a: 1 } }],
  ])('drops a call with %s', (_, change) => {
    const frame = {
      type: 'webhook',
      deliveryId: 'wh_1',
      entryId: ENTRY,
      method: 'POST',
      headers: {},
      bodyBase64: '',
      receivedAt: NOW,
      ...change,
    }
    expect(parseConnectorFrame(JSON.stringify(frame))).toBeNull()
  })

  it('writes the registration and the answers as the connector reads them', () => {
    expect(JSON.parse(webhooksFrame([ENTRY]))).toEqual({ type: 'webhooks', entryIds: [ENTRY] })
    expect(JSON.parse(webhooksFrame([]))).toEqual({ type: 'webhooks', entryIds: [] })
    const answers: WebhookAnswer[] = [
      { status: 'accepted' },
      { status: 'invalid_signature' },
      { status: 'rate_limited' },
    ]
    for (const answer of answers) {
      expect(JSON.parse(webhookAckFrame('wh_1', answer))).toEqual({
        type: 'webhook_ack',
        deliveryId: 'wh_1',
        status: answer.status,
      })
    }
    const rejected = JSON.parse(
      webhookAckFrame('wh_1', { status: 'rejected', reason: `Paused\n${'x'.repeat(300)}` }),
    ) as { reason: string; status: string }
    expect(rejected.status).toBe('rejected')
    expect(rejected.reason.length).toBe(200)
    expect(rejected.reason.startsWith('Paused x')).toBe(true)
  })

  it('reads the registration result', () => {
    expect(
      parseConnectorFrame(
        JSON.stringify({ type: 'webhooks_result', entryIds: [ENTRY], taken: [] }),
      ),
    ).toEqual({ type: 'webhooks_result', entryIds: [ENTRY], taken: [] })
  })
})

describe("the connector's id for this computer", () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  it('is made once, kept, and never the computer name', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-webhook-host-'))
    const file = path.join(dir, 'bot-webhooks.json')
    const first = await webhookHostId(file)
    expect(first).toMatch(/^wh-[a-f0-9]{32}$/)
    expect(await webhookHostId(file)).toBe(first)
    await writeFile(file, JSON.stringify({ hostId: 'my-laptop' }))
    expect(await webhookHostId(file)).not.toBe('my-laptop')
  })
})

class FakeSocket extends EventEmitter implements ConnectorSocket {
  readyState = 1
  readonly sent: unknown[] = []
  closed: number | null = null
  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }
  close(code?: number): void {
    this.closed = code ?? 1000
    this.readyState = 3
  }
  receive(frame: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)))
  }
  drop(code: number): void {
    this.readyState = 3
    this.emit('close', code)
  }
}

describe('the webhook connector socket', () => {
  const A = 'Aaaaaaaaaaaaaaaaaaaa1'
  const B = 'Bbbbbbbbbbbbbbbbbbbb2'

  function setup(ids: string[]) {
    const sockets: FakeSocket[] = []
    const opened: { url: string; headers: Record<string, string> }[] = []
    const calls: WebhookCall[] = []
    const state = { ids, answer: { status: 'accepted' } as WebhookAnswer }
    const connector = new WebhookConnector({
      url: () => 'https://connectors.example.test',
      hostId: async () => 'wh-0123456789abcdef0123456789abcdef',
      token: async () => 'access-token',
      entryIds: () => state.ids,
      onCall: async (call) => {
        calls.push(call)
        return state.answer
      },
      open: async (url, headers) => {
        opened.push({ url, headers })
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      log: () => {},
    })
    return { connector, sockets, opened, calls, state }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens only while signed in with entries, under its own id, then says hello and registers', async () => {
    const { connector, sockets, opened } = setup([A])
    connector.sync()
    expect(opened).toHaveLength(0)
    connector.setAccount('acct-1')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    expect(opened[0]).toEqual({
      url: 'wss://connectors.example.test/v1/host?hostId=wh-0123456789abcdef0123456789abcdef',
      headers: { authorization: 'Bearer access-token' },
    })
    sockets[0]!.receive({ type: 'welcome', hostId: 'wh-x', connectedAt: NOW })
    expect(sockets[0]!.sent).toEqual([
      { type: 'hello', hostId: 'wh-0123456789abcdef0123456789abcdef', bots: [] },
      { type: 'webhooks', entryIds: [A] },
    ])
    connector.dispose()
  })

  it('registers the whole set again when it changes, and only then', async () => {
    const { connector, sockets, state } = setup([A])
    connector.setAccount('acct-1')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.receive({ type: 'welcome' })
    connector.sync()
    expect(socket.sent).toHaveLength(2)
    state.ids = [A, B]
    connector.sync()
    expect(socket.sent.at(-1)).toEqual({ type: 'webhooks', entryIds: [A, B] })
    state.ids = []
    connector.sync()
    expect(socket.sent.at(-1)).toEqual({ type: 'webhooks', entryIds: [] })
    expect(socket.closed).toBe(1000)
    connector.dispose()
  })

  it('answers each forwarded call with its delivery id', async () => {
    const { connector, sockets, calls, state } = setup([A])
    connector.setAccount('acct-1')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.receive({ type: 'welcome' })
    state.answer = { status: 'rejected', reason: 'Dev is paused.' }
    socket.receive({
      type: 'webhook',
      deliveryId: 'wh_abc',
      entryId: A,
      method: 'POST',
      headers: {},
      bodyBase64: BODY.toString('base64'),
      receivedAt: NOW,
    })
    await vi.waitFor(() =>
      expect(socket.sent.at(-1)).toEqual({
        type: 'webhook_ack',
        deliveryId: 'wh_abc',
        status: 'rejected',
        reason: 'Dev is paused.',
      }),
    )
    expect(calls[0]?.body.equals(BODY)).toBe(true)
    connector.dispose()
  })

  it('closes on sign-out without unregistering, and opens again under a new account', async () => {
    const { connector, sockets } = setup([A])
    connector.setAccount('acct-1')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0]!.receive({ type: 'welcome' })
    connector.setAccount(null)
    expect(sockets[0]!.closed).toBe(1000)
    expect(sockets[0]!.sent).toHaveLength(2)
    connector.setAccount('acct-2')
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    connector.dispose()
  })

  it('opens again after the socket drops and registers after the new welcome', async () => {
    vi.useFakeTimers()
    const { connector, sockets } = setup([A])
    connector.setAccount('acct-1')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0]!.receive({ type: 'welcome' })
    sockets[0]!.drop(1006)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    sockets[1]!.receive({ type: 'welcome' })
    expect(sockets[1]!.sent.at(-1)).toEqual({ type: 'webhooks', entryIds: [A] })
    connector.dispose()
  })

  it('connects to a self-hosted relay via setRoute and target() with TLS pin even when signed out', async () => {
    const sockets: FakeSocket[] = []
    const opened: { url: string; headers: Record<string, string>; pin?: string | null }[] = []
    const connector = new WebhookConnector({
      url: () => 'https://connectors.example.test',
      hostId: async () => 'wh-selfhosted',
      token: async () => null,
      target: async () => ({
        url: 'https://relay.selfhosted.test',
        token: 'krk_selfhosted_key',
        pin: 'spki-pin-sha256',
      }),
      entryIds: () => [A],
      onCall: async () => ({ status: 'accepted' }),
      open: async (url, headers, pin) => {
        opened.push({ url, headers, pin })
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      log: () => {},
    })
    connector.setRoute('own:https://relay.selfhosted.test/hooks/')
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    expect(opened[0]).toEqual({
      url: 'wss://relay.selfhosted.test/v1/host?hostId=wh-selfhosted',
      headers: { authorization: 'Bearer krk_selfhosted_key' },
      pin: 'spki-pin-sha256',
    })
    sockets[0]!.receive({ type: 'welcome' })
    expect(sockets[0]!.sent).toEqual([
      { type: 'hello', hostId: 'wh-selfhosted', bots: [] },
      { type: 'webhooks', entryIds: [A] },
    ])
    connector.dispose()
  })
})

describe('webhookWorkTitle', () => {
  const titled = (body: unknown, headers: Record<string, string> = {}, deliveryId = 'wh_1') =>
    webhookWorkTitle('Repo events', {
      deliveryId,
      entryId: 'entry',
      method: 'POST',
      headers,
      body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      receivedAt: NOW,
    })

  it('starts with the number of the issue or pull request', () => {
    expect(titled({ issue: { number: 12 } })).toBe('#12 Repo events')
    expect(titled({ number: 7, pull_request: { number: 7 } })).toBe('#7 Repo events')
    expect(titled({ object_kind: 'merge_request', object_attributes: { iid: 5 } })).toBe(
      '#5 Repo events',
    )
    expect(titled({ object_kind: 'note', issue: { iid: 9 } })).toBe('#9 Repo events')
    expect(
      titled(new URLSearchParams({ payload: '{"issue":{"number":3}}' }).toString(), {
        'content-type': 'application/x-www-form-urlencoded',
      }),
    ).toBe('#3 Repo events')
  })

  it('takes nothing but bounded digits from the call, and a short id otherwise', () => {
    const values = ['../../etc', '1/../2', '12 x', '\uFF11', '12345678901', -1, 0, 1.5, 1e21, [4]]
    for (const number of values) {
      expect(titled({ issue: { number } })).toMatch(/^\[[0-9a-f]{6}\] Repo events$/)
    }
    expect(titled({ object_kind: 'pipeline', object_attributes: { iid: 5 } })).toMatch(/^\[/)
    expect(titled('not json')).toMatch(/^\[/)
    expect(titled({}, {}, 'wh_1')).not.toBe(titled({}, {}, 'wh_2'))
  })
})
