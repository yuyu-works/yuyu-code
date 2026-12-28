import { describe, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { MarketConnectionsService } from './connections'
import type { SignIn } from './oauth'
import { SignInInputError, signInError } from './sign-in-error'

const AS = 'https://auth.example'

const at = (url: string): MarketServer => ({
  id: 'manual:notes',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url,
    headers: [],
    oauth: { flow: 'browser' },
  },
  agents: 'all',
  on: true,
})

const signIn = (url: string, access: string, expiresAt: number, savedAt = 1): string =>
  JSON.stringify({
    v: 1,
    url,
    savedAt,
    kind: 'browser',
    account: null,
    issuer: AS,
    client: { client_id: 'client' },
    tokens: { access, refresh: `${access}-refresh`, type: 'Bearer', expiresAt },
  } satisfies SignIn)

function service(server: () => MarketServer, renewal?: () => Promise<Response>) {
  return new MarketConnectionsService({
    log: () => {},
    servers: () => [server()],
    headers: () => ({}),
    keep: () => {},
    changed: () => {},
    now: () => 0,
    fetch: (async (_, init) => {
      if ((init?.method ?? 'GET') === 'POST') return renewal!()
      return Response.json({
        issuer: AS,
        authorization_endpoint: `${AS}/authorize`,
        token_endpoint: `${AS}/token`,
        response_types_supported: ['code'],
      })
    }) as typeof fetch,
  })
}

const HOUR = 3_600_000
const one = at('https://one.example/mcp')
const two = at('https://two.example/mcp')

describe('the sign-in of a server whose address changed', () => {
  it('serves its own address alone', async () => {
    let now = one
    const signs = service(() => now)
    signs.load({ [one.id]: signIn('https://one.example/mcp', 'token-1', HOUR) })
    expect(signs.access(one)).toBe('proxy')
    expect(await signs.token(one)).toBe('token-1')

    for (const url of [
      'https://two.example/mcp',
      'https://one.example/v2/mcp',
      'https://one.example:8443/mcp',
      'http://one.example/mcp',
    ]) {
      now = at(url)
      expect(signs.access(now)).toBeNull()
      expect(await signs.token(now)).toBeNull()
      expect(await signs.refused(now, 'another')).toBeNull()
      expect(signs.view()).toEqual({ [one.id]: { state: 'disconnected' } })
    }
  })

  it('gives a request on its way to the old address nothing of a sign-in at the new one', async () => {
    let now = one
    let renewed!: () => void
    const started = Promise.withResolvers<void>()
    const signs = service(
      () => now,
      () => {
        started.resolve()
        return new Promise((resolve) => {
          renewed = () =>
            resolve(
              Response.json({ access_token: 'token-1b', token_type: 'Bearer', expires_in: 3600 }),
            )
        })
      },
    )
    signs.load({ [one.id]: signIn('https://one.example/mcp', 'token-1', 1_000) })
    const early = signs.token(one)
    const refused = signs.refused(one, 'token-1')
    await started.promise
    now = two
    signs.load({ [one.id]: signIn('https://two.example/mcp', 'token-2', HOUR, 2) })
    renewed()
    expect(await early).toBeNull()
    expect(await refused).toBeNull()
    expect(await signs.refused(one, 'token-1')).toBeNull()
    expect(await signs.token(two)).toBe('token-2')
  })
})

it.each([
  ['bad address', /not a valid URL/i],
  ['file:///sample', /http or https/i],
  ['https://one.example/mcp', /redirect.*302/i],
] as const)('reports the sign-in endpoint failure kind for %s', async (url, reason) => {
  const server = at(url)
  const signs = service(
    () => server,
    async () => new Response(null, { status: 302 }),
  )
  await expect(signs.connect(server.id)).rejects.toThrow(reason)
})

it('reports the inactive sign-in failure kind', async () => {
  const signs = service(() => one)
  await expect(signs.openConnect('inactive')).rejects.toThrow(/no longer active/)
  await expect(signs.connect('other')).rejects.toThrow(/no server/)
})

it('reports the private address failure kind', async () => {
  const signs = service(
    () => one,
    async () => {
      throw Object.assign(new Error('sample-value'), { code: 'EACCES' })
    },
  )
  const request = signs.connect(one.id)
  await expect(request).rejects.toThrow(/private network/i)
  await expect(request).rejects.not.toThrow('sample-value')
})

it('logs the input failure kind for sign-in settings', () => {
  const input = new SignInInputError('hostError.mcpLoginRequired', {
    server: 'sample-server',
    field: 'sample-field',
  })
  expect(signInError(input).log).not.toContain('sample-')
  const failure = signInError(new Error('sample-value'))
  expect(failure.log).toBe('failed')
  expect(failure.message).not.toContain('sample-value')
})
