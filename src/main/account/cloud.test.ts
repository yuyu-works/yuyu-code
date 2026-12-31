import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Logger } from '../log'
import type { IdentityCipher } from '../remote-identity'
import { RelayToken } from '../relay-token'
import { Account, NotSignedIn } from './index'
import { AccountApi, type AccountFetch } from './service'
import { accountFile, readAccount, writeAccount } from './store'

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} }

const plainCipher: IdentityCipher = {
  available: async () => false,
  encrypt: async (text) => Buffer.from(text),
  decrypt: async (encrypted) => ({ result: encrypted.toString(), shouldReEncrypt: false }),
  plainText: () => true,
}

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

/** The account service as far as these tests reach it. */
function service() {
  return vi.fn<AccountFetch>(async (url) => {
    switch (new URL(url).pathname) {
      case '/api/oauth/token':
        return json({ access_token: 'access-1', refresh_token: 'refresh-2', expires_in: 3600 })
      case '/api/v1/me':
        return json({
          account: { id: 'acct-1', email: 'me@example.com', name: null, avatarUrl: null },
          subscription: { status: 'active' },
        })
      case '/api/v1/reports':
        return json({ id: 'KR-7F3K2Q' })
      default:
        return new Response(null, { status: 200 })
    }
  })
}

describe("the Kettu account with Kettu's services off", () => {
  let dir: string
  let file: string
  const rejected = vi.fn()
  let cloud: boolean
  let fetch: ReturnType<typeof service>
  let openBrowser: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>
  let avatar: ReturnType<typeof vi.fn<(url: string) => Promise<string | null>>>

  const load = (): Promise<Account> =>
    Account.load({
      file,
      api: new AccountApi('https://www.kettu.sh', fetch),
      cipher: plainCipher,
      clientInfo: async () => ({
        kind: 'desktop',
        name: 'Test',
        os: 'test',
        arch: 'x64',
        version: '1.0.0',
      }),
      locale: () => 'en',
      openBrowser,
      bringToFront: () => {},
      avatar,
      failureText: () => 'Failed',
      cloud: () => cloud,
      changed: () => {},
      relayAccessRejected: rejected,
      refreshRetryDelaysMs: [],
      log: silent,
    })

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kettu-account-'))
    file = accountFile(dir)
    cloud = true
    fetch = service()
    openBrowser = vi.fn(async () => {})
    avatar = vi.fn(async () => null)
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function signedIn(): Promise<Account> {
    await writeAccount(file, {
      profile: {
        id: 'acct-1',
        email: 'me@example.com',
        name: null,
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      },
      subscription: 'active',
      token: 'refresh-1',
      encrypted: false,
      plainText: true,
    })
    const account = await load()
    // An access token held from while the services were on.
    expect((await account.currentToken())?.token).toBe('access-1')
    expect(fetch).toHaveBeenCalledTimes(1)
    fetch.mockClear()
    return account
  }

  it('reports an access refusal to relay renewal without clearing the stored sign-in', async () => {
    const account = await signedIn()
    fetch.mockResolvedValueOnce(Response.json({ error: 'invalid_token' }, { status: 401 }))
    await expect(account.currentToken('access-1', 'relay')).rejects.toMatchObject({ status: 401 })
    expect(account.status().state).toBe('signed-in')
  })

  it.each([401, 408, 429, 503])('applies final /me refusals to relays (%s)', async (status) => {
    const account = await signedIn()
    rejected.mockClear()
    fetch.mockResolvedValueOnce(Response.json({ error: 'signed_out' }, { status }))
    await account.check()
    if (status === 401) {
      expect(rejected).toHaveBeenCalledWith('access-1')
      fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
      await expect(account.currentToken(null, 'relay')).resolves.toBeNull()
    } else {
      expect(rejected).not.toHaveBeenCalled()
      expect((await account.currentToken(null, 'relay'))?.token).toBe('access-1')
    }
  })

  it('blocks offline relay access after a truncated /me 401 but not a network failure', async () => {
    const account = await signedIn()
    rejected.mockClear()
    fetch.mockRejectedValueOnce(new Error('offline'))
    await account.check()
    expect((await account.currentToken(null, 'relay'))?.token).toBe('access-1')
    expect(rejected).not.toHaveBeenCalled()
    const response = new Response(null, { status: 401 })
    vi.spyOn(response, 'text').mockRejectedValue(new Error('interrupted'))
    fetch.mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('offline'))
    await account.check()
    expect(rejected).toHaveBeenCalledWith('access-1')
    await expect(account.currentToken(null, 'relay')).resolves.toBeNull()
  })

  it('never retries a late relay refusal with another account', async () => {
    const account = await signedIn()
    const pending = Promise.withResolvers<Response>()
    fetch.mockReturnValueOnce(pending.promise)
    const relay = account.relayToken()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await writeAccount(file, {
      profile: { id: 'acct-2', email: 'second@example.com', name: null, avatarUrl: null },
      subscription: 'active',
      token: 'second',
      encrypted: false,
      plainText: true,
    })
    await account.reload()
    expect(account.signedIn()?.id).toBe('acct-2')
    fetch.mockClear()
    pending.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }))
    await expect(relay).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('withdraws the relay grant before retrying a refused account token', async () => {
    const account = await signedIn()
    const refresh = Promise.withResolvers<Response>()
    const expiresAt = Date.now() + 3_600_000
    fetch
      .mockResolvedValueOnce(json({ token: 'first', expiresAt, validUntil: expiresAt + 60_000 }))
      .mockResolvedValueOnce(Response.json({ error: 'invalid_token' }, { status: 401 }))
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(json({ token: 'replacement', expiresAt }))
    const send = vi.fn()
    const tokens = new RelayToken({
      current: (refused) => account.currentToken(refused, 'relay'),
      exchange: (_, _current, invalidate) => account.relayToken(invalidate),
      signedIn: () => 'acct-1',
      needed: () => true,
      send,
    })
    try {
      await tokens.ready()
      expect(send.mock.calls.at(-1)?.slice(0, 2)).toEqual(['access-1', 'first'])
      tokens.nodeTokensMissing()
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
      const during = send.mock.calls.at(-1)
      refresh.resolve(
        json({ access_token: 'access-2', refresh_token: 'refresh-3', expires_in: 3600 }),
      )
      await tokens.ready()
      expect(during?.slice(0, 2)).toEqual([null, null])
      expect(during?.[6]).toBe(true)
      expect(send.mock.calls.at(-1)?.slice(0, 2)).toEqual(['access-2', 'replacement'])
      expect(fetch).toHaveBeenCalledTimes(4)
    } finally {
      tokens.stop()
    }
  })

  it('sends no request and hands out no token it holds', async () => {
    const account = await signedIn()
    cloud = false

    expect(await account.currentToken()).toBeNull()
    const call = vi.fn(async (token: string) => token)
    await expect(account.withAccessToken(call, () => true)).rejects.toBeInstanceOf(NotSignedIn)
    expect(call).not.toHaveBeenCalled()
    await account.check()
    const upload = { bundle: new Uint8Array(4), description: 'x', version: '1.0.0', platform: 'x' }
    expect(await account.submitReport(upload)).toEqual({ ok: false, reason: 'signed_out' })

    expect(fetch).not.toHaveBeenCalled()
    expect(avatar).not.toHaveBeenCalled()
  })

  it('signs out here alone, without asking the service', async () => {
    const account = await signedIn()
    cloud = false

    expect((await account.signOut()).state).toBe('signed-out')
    expect(fetch).not.toHaveBeenCalled()
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('opens no browser to sign in', async () => {
    const account = await load()
    cloud = false

    expect((await account.signIn()).state).toBe('signed-out')
    expect(openBrowser).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
