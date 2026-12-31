import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../testing/block-write'
import { DAEMON_GRANT_TIMEOUT_MS, type DaemonTarget } from '@shared/host-control'
import { reportSubmitResult } from '@shared/report'
import { createReportFormController } from '@shared/report-dialog'
import type { ProxySettings } from '@shared/settings'
import type { Logger } from '../log'
import { detectUnsupportedSocksProxyAuth } from '../proxy'
import type { IdentityCipher } from '../remote-identity'
import { desktopCipher } from '../secret-storage'
import { beginDaemonPairing } from '../daemon-retry'
import { Account, DEFAULT_FLUSH_TIMEOUT_MS, AVATAR_RETRY_COOLDOWN_MS, NotSignedIn } from './index'
import { ACCOUNT_URL, AccountApi, REFRESH_TIMEOUT_MS, type AccountFetch } from './service'
import {
  accountFile,
  openToken,
  readAccount,
  sealToken,
  withAccountRefreshLock,
  writeAccount,
  type StoredAccount,
} from './store'

const flags = vi.hoisted(() => ({ points: false }))
vi.mock(import('@shared/yuyu/features'), async (original) => ({
  ...(await original()),
  get ACCOUNT_POINTS() {
    return flags.points
  },
}))

let writeHook: ((path: string, stored: StoredAccount) => Promise<void>) | null = null

vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>()
  return {
    ...actual,
    writeAccount: async (path: string, stored: StoredAccount) => {
      if (writeHook) await writeHook(path, stored)
      return actual.writeAccount(path, stored)
    },
  }
})

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} }

const plainCipher: IdentityCipher = {
  available: async () => false,
  encrypt: async (text) => Buffer.from(text),
  decrypt: async (encrypted) => ({ result: encrypted.toString(), shouldReEncrypt: false }),
  plainText: () => true,
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Account refresh locking, retry, persistence, and error handling', () => {
  let dir: string
  let file: string
  let now: number
  let statuses: ReturnType<Account['status']>[]
  let accounts: Account[]

  const seedStored = async (refreshToken = 'refresh-1'): Promise<void> => {
    await writeAccount(file, {
      profile: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
      subscription: 'active',
      token: refreshToken,
      encrypted: false,
      plainText: true,
    })
  }

  const loadAccount = async (
    fetchMock: AccountFetch,
    overrides: Partial<Parameters<typeof Account.load>[0]> = {},
  ): Promise<Account> => {
    const account = await Account.load({
      file,
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => now),
      cipher: plainCipher,
      clientInfo: async () => ({
        kind: 'desktop',
        name: 'Test',
        os: 'test',
        arch: 'x64',
        version: '1.0.0',
      }),
      locale: () => 'en',
      openBrowser: async () => {},
      bringToFront: () => {},
      avatar: async () => null,
      failureText: () => 'Failed',
      cloud: () => true,
      changed: (status) => {
        statuses.push(status)
      },
      log: silent,
      now: () => now,
      ...overrides,
    })
    accounts.push(account)
    return account
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kettu-refresh-'))
    file = accountFile(dir)
    now = 1_700_000_000_000
    statuses = []
    accounts = []
    await seedStored('refresh-1')
  })

  afterEach(clearBlockedFileWrites)

  afterEach(async () => {
    writeHook = null
    flags.points = false
    vi.useRealTimers()
    for (const account of accounts) account.stop()
    await rm(dir, { recursive: true, force: true })
  })

  const avatarUrl = 'https://www.gravatar.com/avatar/' + 'a'.repeat(64)

  async function changeProfile(id: string, url: string | null, token: string): Promise<void> {
    await writeAccount(file, {
      profile: { id, email: 'me@example.com', name: null, avatarUrl: url },
      subscription: 'active',
      token,
      encrypted: false,
      plainText: true,
    })
  }

  it('distinguishes a pending account picture from no source and reports a failed read', async () => {
    const first = deferred<string | null>()
    const avatar = vi.fn(() => first.promise)
    const account = await loadAccount(async () => json({}), { avatar })
    expect(account.status()).toMatchObject({ account: { avatar: null } })
    await changeProfile('acct-1', avatarUrl, 'refresh-2')
    await account.reload()
    expect(statuses.at(-1)).toMatchObject({ account: { avatar: null, avatarPending: true } })
    first.resolve(null)
    await first.promise
    expect(statuses.at(-1)).toMatchObject({ account: { avatar: null, avatarPending: false } })
    await changeProfile('acct-1', null, 'refresh-3')
    await account.reload()
    expect(account.status()).toMatchObject({ account: { avatar: null, avatarPending: false } })
    expect(avatar).toHaveBeenCalledTimes(1)
  })

  it('retries a transient account avatar failure once without another status read', async () => {
    vi.useFakeTimers()
    const avatar = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue('picture')
    const account = await loadAccount(async () => json({}), { avatar })
    await changeProfile('acct-1', avatarUrl, 'refresh-2')
    await account.reload()
    now += AVATAR_RETRY_COOLDOWN_MS
    await vi.advanceTimersByTimeAsync(AVATAR_RETRY_COOLDOWN_MS)
    expect(statuses.at(-1)).toMatchObject({ account: { avatar: 'picture' } })
    await vi.advanceTimersByTimeAsync(10 * AVATAR_RETRY_COOLDOWN_MS)
    expect(avatar).toHaveBeenCalledTimes(2)
  })

  it('keeps the same source while a background account picture is being replaced', async () => {
    const refresh = deferred<string | null>()
    const avatar = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('first')
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce('third')
    const account = await loadAccount(async () => json({}), { avatar })
    await changeProfile('acct-1', avatarUrl, 'refresh-2')
    await account.reload()
    const initial = account.status()
    if (initial.state !== 'signed-in') throw new Error('Expected a stored account')
    const source = initial.account.avatarSource
    expect(source).toEqual(expect.any(Number))
    account.retryAvatar()
    expect(account.status()).toMatchObject({ account: { avatar: 'first', avatarSource: source } })
    refresh.resolve('second')
    await refresh.promise
    expect(account.status()).toMatchObject({ account: { avatar: 'second', avatarSource: source } })
    await changeProfile('acct-1', avatarUrl + '?v=2', 'refresh-2')
    await account.reload()
    expect(account.status()).toMatchObject({
      account: { avatar: 'third', avatarSource: expect.any(Number) },
    })
    expect(account.status()).not.toMatchObject({ account: { avatarSource: source } })
  })

  it('isolates a reused avatar URL across sign-ins and drops late answers', async () => {
    const late = deferred<string | null>()
    const avatar = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('first')
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce('third')
    const account = await loadAccount(async () => json({}), { avatar })
    await changeProfile('acct-1', avatarUrl, 'refresh-2')
    await account.reload()
    expect(account.status()).toMatchObject({ account: { avatar: 'first' } })
    await changeProfile('acct-2', avatarUrl, 'refresh-3')
    await account.reload()
    expect(account.status()).toMatchObject({ account: { id: 'acct-2', avatar: null } })
    await changeProfile('acct-2', avatarUrl + '?v=2', 'refresh-4')
    await account.reload()
    late.resolve('second')
    await late.promise
    expect(account.status()).toMatchObject({ account: { avatar: 'third' } })
    expect(avatar).toHaveBeenCalledTimes(3)
  })

  const upload = {
    bundle: new Uint8Array(4),
    description: 'test',
    version: '1',
    platform: 'test',
  }

  it.each(['lost', 'invalid', 'timeout', 'gateway'])(
    'checks feedback before retrying a consented report (%s receipt)',
    async (receipt) => {
      const accepted: FormData[] = []
      let refused = false
      const fetch: AccountFetch = async (url, init) => {
        const path = new URL(url).pathname
        if (path === '/api/oauth/token') {
          return json({ access_token: 'access', refresh_token: 'next', expires_in: 3600 })
        }
        if (path === '/api/v1/reports/capabilities') return json({ assistantConsent: 'v1' })
        expect(path).toBe('/api/v1/reports')
        if (!refused) {
          refused = true
          return json({ error: 'invalid_request' }, 400)
        }
        accepted.push(init.body as FormData)
        if (accepted.length === 1) {
          if (receipt === 'lost') throw new Error('Connection closed after acceptance')
          if (receipt === 'invalid') return json({ id: 'invalid' }, 201)
          return json({}, receipt === 'timeout' ? 408 : 504)
        }
        return json({ id: 'KR-7F3K2Q' }, 201)
      }
      const account = await loadAccount(fetch, {
        api: new AccountApi(ACCOUNT_URL, fetch, () => now),
      })
      const offer = (await account.reportAssistantOffer('acct-1'))!
      expect(offer).toBeTruthy()
      const form = createReportFormController({
        dialogKey: 1,
        initialDescription: upload.description,
        initialRange: { kind: 'hour' },
        initialExtras: [],
        offeredExtras: [],
        context: null,
        isDialogActive: () => true,
        closeDialog: () => true,
        prepare: async () => ({ ok: true, report: { id: 'local', files: [], size: 4 }, ref: null }),
        submit: async (bundle) => {
          const result = await account.submitReport(upload, bundle.offer)
          return result.ok ? { ...result, version: '1', system: 'test' } : result
        },
        save: async () => null,
        discard: () => {},
      })
      await form.run('submit', offer)
      expect(accepted).toHaveLength(0)
      await form.run('submit', offer)
      expect(accepted).toHaveLength(1)
      await form.run('submit', offer)
      await form.run('submit')
      expect(accepted.map((body) => body.get('assistantConsent'))).toEqual(['v1'])
      expect(form.getSnapshot().submitted).toBeNull()
      expect(form.getSnapshot().checkFeedback).toBe(true)
    },
  )

  it('scopes report assistant consent to the selected upload and sign-in', async () => {
    const forms: FormData[] = []
    const fetch: AccountFetch = async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        return json({ access_token: 'access', refresh_token: 'next', expires_in: 3600 })
      }
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer access')
      if (path === '/api/v1/reports/capabilities') {
        expect(init.method).toBe('GET')
        expect(init.body).toBeUndefined()
        expect(init.redirect).toBe('error')
        return json({ assistantConsent: 'v1' })
      }
      expect(path).toBe('/api/v1/reports')
      forms.push(init.body as FormData)
      return forms.length === 2 ? json({}, 503) : json({ id: 'KR-7F3K2Q' })
    }
    const account = await loadAccount(fetch, { api: new AccountApi(ACCOUNT_URL, fetch, () => now) })
    const offer = await account.reportAssistantOffer('acct-1')
    expect(offer).toBeTruthy()
    await account.submitReport(upload)
    expect((await account.submitReport(upload, offer)).ok).toBe(false)
    expect(forms).toHaveLength(2)
    await account.submitReport(upload, offer)
    await account.submitReport(upload)
    expect(forms.map((form) => form.get('assistantConsent'))).toEqual([null, 'v1', 'v1', null])
    const ids = forms.map((form) => form.get('submissionId'))
    expect(new Set(ids).size).toBe(4)
    for (const form of forms) {
      expect(form.get('submissionId')).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
      expect(form.get('description')).toBe(upload.description)
      expect(new Uint8Array(await (form.get('bundle') as Blob).arrayBuffer())).toEqual(
        upload.bundle,
      )
    }
    await seedStored('replacement')
    await account.reload()
    expect((await account.submitReport(upload, offer)).ok).toBe(false)
    expect(forms).toHaveLength(4)
  })

  it('drops both a selected report offer and a late probe when the profile changes', async () => {
    const forms: FormData[] = []
    let profileId = 'acct-2'
    let probes = 0
    const fetch: AccountFetch = async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          return json({ access_token: 'access', refresh_token: 'next', expires_in: 3600 })
        case '/api/v1/reports/capabilities':
          if (++probes === 2) {
            // Ordinary submission and a profile refresh both finish before the probe returns.
            await account.submitReport(upload)
            await account.check()
          }
          return json({ assistantConsent: 'v1' })
        case '/api/v1/me':
          return json({
            account: { id: profileId, email: 'other@example.com', name: null, avatarUrl: null },
            subscription: { status: 'active' },
          })
        case '/api/v1/reports':
          forms.push(init.body as FormData)
          return json({ id: 'KR-7F3K2Q' })
        default:
          throw new Error('Unexpected request')
      }
    }
    const account = await loadAccount(fetch, { api: new AccountApi(ACCOUNT_URL, fetch, () => now) })
    const selected = await account.reportAssistantOffer('acct-1')
    expect(selected).toBeTruthy()
    const late = await account.reportAssistantOffer('acct-1')
    expect(account.status()).toMatchObject({ account: { id: 'acct-2' } })
    const result = await account.submitReport(upload, selected)
    expect(forms.map((form) => form.get('assistantConsent'))).toEqual([null])
    expect(result).toEqual({ ok: false, reason: 'signed_out' })
    expect(late).toBeNull()
    const fresh = await account.reportAssistantOffer('acct-2')
    expect(fresh).toBeTruthy()
    expect(fresh).not.toBe(selected)
    profileId = 'acct-1'
    await account.check()
    expect(account.status()).toMatchObject({ account: { id: 'acct-1' } })
    const back = await account.submitReport(upload, selected)
    expect(back).toEqual({ ok: false, reason: 'signed_out' })
    expect((await account.submitReport(upload)).ok).toBe(true)
    expect(forms.map((form) => form.get('assistantConsent'))).toEqual([null, null])
  })

  it('hides report assistance on older, unavailable and non-official services', async () => {
    const fetch = vi.fn<AccountFetch>()
    const api = new AccountApi(ACCOUNT_URL, fetch)
    fetch
      .mockResolvedValueOnce(json({ assistantConsent: 'v1' }, 404))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ assistantConsent: true }))
      .mockRejectedValueOnce(new Error('timeout'))
    for (let i = 0; i < 4; i++) expect(await api.supportsReportAssistant('access')).toBe(false)
    const other = new AccountApi('https://example.org', fetch)
    expect(await other.supportsReportAssistant('access')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it.each(['invalid_token', 'unauthorized'])('retries a report once after %s', async (code) => {
    let refreshes = 0
    const attempts: (string | null)[] = []
    const account = await loadAccount(async (url, init) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        refreshes++
        return json({
          access_token: 'access-' + refreshes,
          refresh_token: 'next-' + refreshes,
          expires_in: 3600,
        })
      }
      attempts.push(new Headers(init.headers).get('authorization'))
      return attempts.length === 1 ? json({ error: code }, 401) : json({ id: 'KR-7F3K2Q' })
    })
    expect(await account.submitReport(upload)).toEqual({ ok: true, id: 'KR-7F3K2Q' })
    expect(attempts).toEqual(['Bearer access-1', 'Bearer access-2'])
    expect(refreshes).toBe(2)
  })

  it('reuses a submission id only for the token retry and omits it without support', async () => {
    const ids: unknown[] = []
    const fetch: AccountFetch = async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token')
        return json({ access_token: 'access', refresh_token: 'next', expires_in: 3600 })
      if (path.endsWith('/capabilities')) return json({ assistantConsent: 'v1' })
      ids.push((init.body as FormData).get('submissionId'))
      return ids.length === 2 ? json({ error: 'invalid_token' }, 401) : json({ id: 'KR-7F3K2Q' })
    }
    const account = await loadAccount(fetch, { api: new AccountApi(ACCOUNT_URL, fetch, () => now) })
    await account.submitReport(upload)
    const offer = await account.reportAssistantOffer('acct-1')
    expect((await account.submitReport(upload, offer)).ok).toBe(true)
    expect(ids).toEqual([null, expect.any(String), ids[1]])
  })

  it.each(['invalid_request', 'Invalid: private text'])(
    'logs only a safe report code and status for %s',
    async (error) => {
      const warn = vi.fn()
      const account = await loadAccount(
        async (url) =>
          new URL(url).pathname === '/api/oauth/token'
            ? json({ access_token: 'access', refresh_token: 'next', expires_in: 3600 })
            : json({ error, error_description: 'private text', message: 'private text' }, 400),
        { log: { ...silent, warn } },
      )
      await account.submitReport(upload)
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private text')
      expect(JSON.stringify(warn.mock.calls)).toContain('400')
      if (error === 'invalid_request') expect(JSON.stringify(warn.mock.calls)).toContain(error)
    },
  )

  it.each([true, false])(
    'discards a late report result after replacement (success %s)',
    async (success) => {
      const refused = deferred<Response>()
      const uploading = deferred()
      let reports = 0
      const account = await loadAccount(async (url) => {
        if (new URL(url).pathname === '/api/oauth/token') {
          return json({ access_token: 'access-1', refresh_token: 'next', expires_in: 3600 })
        }
        reports++
        uploading.resolve()
        return refused.promise
      })
      const pending = account.submitReport(upload)
      await uploading.promise
      await seedStored('replacement')
      await account.reload()
      refused.resolve(success ? json({ id: 'KR-7F3K2Q' }) : json({ error: 'invalid_token' }, 401))
      expect(await pending).toEqual({ ok: false, reason: 'signed_out' })
      expect(reports).toBe(1)
    },
  )

  it('keeps report quota errors distinct from daily limits, including across hosts', async () => {
    const reason = 'report_quota_exceeded'
    const message = 'Remove old reports and try again.'
    const fetch = vi.fn<AccountFetch>(async (url) =>
      new URL(url).pathname === '/api/oauth/token'
        ? json({ access_token: 'access-1', refresh_token: 'next', expires_in: 3600 })
        : json({ error: reason, error_description: 'report quota exceeded', message }, 403),
    )
    const account = await loadAccount(fetch)
    const result = await account.submitReport(upload)
    expect(result).toEqual({ ok: false, reason, message })
    expect(reportSubmitResult(result)).toEqual(result)
    expect(reportSubmitResult({ ok: false, reason, message: '  ' })).toEqual({ ok: false, reason })
    expect(reportSubmitResult({ ok: false, reason: 'unknown', message })).toEqual({
      ok: false,
      reason: 'failed',
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    fetch.mockResolvedValueOnce(
      json({ error: reason, error_description: 'report quota exceeded' }, 403),
    )
    expect(await account.submitReport(upload)).toEqual({ ok: false, reason })
  })

  it('does not retry a rate-limited report', async () => {
    const fetch = vi.fn<AccountFetch>(async (url) =>
      new URL(url).pathname === '/api/oauth/token'
        ? json({ access_token: 'access-1', refresh_token: 'next', expires_in: 3600 })
        : json({ error: 'rate_limited' }, 429),
    )
    const account = await loadAccount(fetch)
    expect(await account.submitReport(upload)).toEqual({ ok: false, reason: 'rate_limited' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('exposes the balance and redemption link only with points, without extra requests', async () => {
    const requests: string[] = []
    const account = await loadAccount(async (url) => {
      const path = new URL(url).pathname
      requests.push(path)
      if (path === '/api/oauth/token') {
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
      }
      return json({
        account: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
        subscription: { status: 'active' },
        points: { balance: 45 },
      })
    })
    expect(await account.check()).toMatchObject({ points: null, pointsUrl: '' })
    flags.points = true
    expect(account.status()).toMatchObject({
      points: 45,
      pointsUrl: expect.stringContaining('/account/points/'),
    })
    expect(requests).toEqual(['/api/oauth/token', '/api/v1/me'])
  })

  it('deduplicates concurrent refresh callers across check, relayToken, currentToken, clients, and withAccessToken', async () => {
    const refreshGate = deferred<Response>()
    const refreshTokensSent: string[] = []

    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        const params = new URLSearchParams(String(init.body))
        expect(params.get('grant_type')).toBe('refresh_token')
        refreshTokensSent.push(params.get('refresh_token') ?? '')
        return refreshGate.promise
      }
      if (path === '/api/v1/me') {
        return json({
          account: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
          subscription: { status: 'active' },
        })
      }
      if (path === '/api/v1/relay/token') {
        return json({ token: 'relay-tok-1', expiresAt: now + 3_600_000 })
      }
      if (path === '/api/v1/me/clients') {
        return json({ clients: [] })
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)

    const pCheck = account.check()
    const pCurrent = account.currentToken()
    const pRelay = account.relayToken()
    const pClients = account.clients()
    const pCustom = account.withAccessToken(
      async (token) => `ok:${token}`,
      () => false,
    )

    await vi.waitFor(
      () => {
        expect(refreshTokensSent).toHaveLength(1)
      },
      { timeout: 10_000 },
    )

    refreshGate.resolve(
      json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }),
    )

    const [checked, current, relay, clients, custom] = await Promise.all([
      pCheck,
      pCurrent,
      pRelay,
      pClients,
      pCustom,
    ])

    expect(refreshTokensSent).toEqual(['refresh-1'])
    expect(checked.state).toBe('signed-in')
    expect(current?.token).toBe('access-2')
    expect(relay.token).toBe('relay-tok-1')
    expect(clients).toEqual([])
    expect(custom).toBe('ok:access-2')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('persists the rotated refresh token to disk before releasing the single-flight lock or serving other callers', async () => {
    const writeGate = deferred<void>()
    let writeStarted = false
    writeHook = async (_path, stored) => {
      if (stored.token === 'refresh-2') {
        writeStarted = true
        await writeGate.promise
      }
    }

    let refreshCalls = 0
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        refreshCalls++
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)
    const first = account.currentToken()
    await vi.waitFor(
      () => {
        expect(writeStarted).toBe(true)
      },
      { timeout: 10_000 },
    )

    // While writeAccount is still persisting the rotated refresh token to disk, neither the
    // first caller nor a second concurrent caller may resolve or read the new access token yet,
    // and the disk file still holds the previous token until persistence finishes.
    let secondSettled = false
    const second = account.currentToken().then((value) => {
      secondSettled = true
      return value
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(secondSettled).toBe(false)
    expect(refreshCalls).toBe(1)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    writeGate.resolve()
    const [r1, r2] = await Promise.all([first, second])
    expect(r1?.token).toBe('access-2')
    expect(r2?.token).toBe('access-2')
    expect(refreshCalls).toBe(1)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('preserves saved credentials on timeout, AbortError, DNS/proxy failure, and 5xx responses', async () => {
    const transientFailures: Array<() => Promise<Response>> = [
      async () => {
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      },
      async () => {
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      },
      async () => {
        throw new TypeError('fetch failed: ENOTFOUND www.kettu.sh')
      },
      async () => json({ error: 'server_error', error_description: 'upstream down' }, 502),
      async () => new Response('Bad Gateway', { status: 503 }),
      async () => new Response('Gateway Timeout', { status: 504 }),
    ]

    for (const fail of transientFailures) {
      await seedStored('refresh-1')
      statuses = []
      const fetchMock = vi.fn<AccountFetch>(async () => fail())
      const account = await loadAccount(fetchMock, {
        refreshRetryDelaysMs: [],
        refreshCooldownMs: [],
      })

      expect(await account.currentToken()).toBeNull()
      expect(account.status().state).toBe('signed-in')
      expect(statuses).toEqual([])
      expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

      await expect(
        account.withAccessToken(
          async () => 'never',
          () => false,
        ),
      ).rejects.toThrow()
      expect(account.status().state).toBe('signed-in')
      expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')
    }
  })

  function rotatingSignIn() {
    const items = new Map<string, string>()
    const state = { backend: 'ready' }
    const cipher = desktopCipher(
      {
        isAsyncEncryptionAvailable: async () => state.backend !== 'unavailable',
        getSelectedStorageBackend: () =>
          state.backend === 'basic_text' ? 'basic_text' : 'gnome_libsecret',
        encryptStringAsync: async (text) => {
          if (state.backend === 'locked') throw new Error('Keyring locked')
          // A locked GNOME keyring can still report libsecret and round-trip fallback data.
          const id = (state.backend === 'fallback' ? 'v10' : 'v11') + items.size
          items.set(id, text)
          return Buffer.from(id)
        },
        decryptStringAsync: async (bytes) => {
          const result = items.get(bytes.toString())
          if (
            !result ||
            state.backend === 'locked' ||
            state.backend === 'unreadable' ||
            (state.backend === 'fallback' && bytes.toString().startsWith('v11'))
          ) {
            throw new Error('Keyring locked')
          }
          return { result, shouldReEncrypt: false }
        },
      },
      'linux',
    )
    const sent: string[] = []
    let rotatedAt: number | undefined
    const fetch: AccountFetch = async (_, init) => {
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      sent.push(token)
      if (token === 'refresh-1') {
        rotatedAt ??= now
        if (now - rotatedAt <= 120_000) {
          return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        }
      } else if (token === 'refresh-2' && rotatedAt !== undefined) {
        return json({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600 })
      }
      return json({ error: 'invalid_grant', reason: 'refresh_token_reused' }, 400)
    }
    return { cipher, fetch, sent, state }
  }

  it.each(['unavailable', 'basic_text', 'locked', 'unreadable', 'fallback'])(
    'defers legacy token rotation while storage is %s',
    async (backend) => {
      const { cipher, fetch, sent, state } = rotatingSignIn()
      const before = await readFile(file, 'utf8')
      state.backend = backend
      const account = await loadAccount(fetch, { cipher })
      expect.soft(await account.currentToken()).toBeNull()
      expect.soft(sent).toEqual([])
      expect(account.status().state).toBe('signed-in')
      expect(await readFile(file, 'utf8')).toBe(before)
      account.stop()

      now += 121_000
      state.backend = 'ready'
      const restarted = await loadAccount(fetch, { cipher })
      expect((await restarted.currentToken())?.token).toBe('access-2')
      expect(restarted.status().state).toBe('signed-in')
      const saved = (await readAccount(file, () => {}))!
      expect(saved).toMatchObject({ encrypted: true, plainText: false })
      expect(Buffer.from(saved.token, 'base64').toString('utf8', 0, 3)).toBe('v11')
    },
  )

  it.each([
    { backend: 'unavailable', encrypted: false },
    { backend: 'basic_text', encrypted: false },
    { backend: 'locked', encrypted: false },
    { backend: 'locked', encrypted: true },
    { backend: 'fallback', encrypted: false },
    { backend: 'fallback', encrypted: true },
  ])(
    'recovers the rotated token after $backend during refresh (encrypted: $encrypted)',
    async ({ backend, encrypted }) => {
      const { cipher, fetch, sent, state } = rotatingSignIn()
      if (encrypted) {
        const original = (await readAccount(file, () => {}))!
        await writeAccount(file, { ...original, ...(await sealToken(original.token, cipher)) })
      }
      const account = await loadAccount(
        async (url, init) => {
          const response = await fetch(url, init)
          state.backend = backend
          return response
        },
        { cipher },
      )
      await account.currentToken()
      account.stop()
      expect(sent).toEqual(['refresh-1'])
      const saved = await readFile(file, 'utf8')
      expect(saved).not.toContain('refresh-2')
      expect(saved).not.toContain('access-2')
      expect.soft(JSON.parse(saved)).toMatchObject({
        token: expect.stringMatching(/^rotation-v1:/),
        encrypted: true,
        plainText: false,
      })

      now += 121_000
      const stillLocked = await loadAccount(fetch, { cipher })
      expect.soft(await stillLocked.currentToken()).toBeNull()
      expect.soft(sent).toEqual(['refresh-1'])
      expect.soft(await readFile(file, 'utf8')).toBe(saved)
      stillLocked.stop()
      state.backend = 'ready'
      const restarted = await loadAccount(fetch, { cipher })
      expect((await restarted.currentToken())?.token).toBe('access-3')
      expect(sent).toEqual(['refresh-1', 'refresh-2'])
      expect(restarted.status().state).toBe('signed-in')
    },
  )

  it('retries a transient rotated token write without spending the old token again', async () => {
    const { cipher, fetch, sent } = rotatingSignIn()
    writeHook = async () => {
      writeHook = null
      throw new Error('Temporary write failure')
    }
    const account = await loadAccount(fetch, { cipher })
    await account.currentToken()
    account.stop()
    now += 121_000
    const restarted = await loadAccount(fetch, { cipher })
    expect((await restarted.currentToken())?.token).toBe('access-3')
    expect(sent).toEqual(['refresh-1', 'refresh-2'])
  })

  it('keeps an encrypted sign-in through a locked keyring and retries after unlock', async () => {
    const stored = (await readAccount(file, () => {}))!
    await writeAccount(file, {
      ...stored,
      encrypted: true,
      plainText: false,
      token: Buffer.from('refresh-1').toString('base64'),
    })
    const before = await readFile(file, 'utf8')
    let locked = true
    const fetchMock = vi.fn<AccountFetch>(async () =>
      json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }),
    )
    const account = await loadAccount(fetchMock, {
      cipher: {
        ...plainCipher,
        available: async () => true,
        plainText: () => false,
        decrypt: async (encrypted) => {
          if (locked) throw new Error('Keyring unavailable')
          return plainCipher.decrypt(encrypted)
        },
      },
    })
    expect(await account.currentToken()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.status().state).toBe('signed-in')
    expect(await readFile(file, 'utf8')).toBe(before)
    locked = false
    expect((await account.currentToken())?.token).toBe('access-2')
  })

  it('signs out cleanly and clears saved credentials on explicit invalid_grant and account_disabled', async () => {
    const fetchMock = vi.fn<AccountFetch>(async () =>
      json(
        {
          error: 'invalid_grant',
          error_description: 'This computer was signed out from the account page.',
          reason: 'signed_out_from_account_page',
        },
        400,
      ),
    )

    const account = await loadAccount(fetchMock)
    expect(await account.currentToken()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(account.status()).toMatchObject({ state: 'signed-out', reason: 'account-page' })
    expect(statuses.at(-1)).toMatchObject({ state: 'signed-out', reason: 'account-page' })
    expect(await readAccount(file, () => {})).toBeNull()

    await expect(
      account.withAccessToken(
        async () => 'never',
        () => false,
      ),
    ).rejects.toBeInstanceOf(NotSignedIn)

    // Also verify account_disabled signs out immediately with reason 'disabled'.
    await seedStored('refresh-1')
    const disabledFetch = vi.fn<AccountFetch>(async () =>
      json({ error: 'account_disabled', error_description: 'Account disabled.' }, 403),
    )
    const disabledAccount = await loadAccount(disabledFetch)
    expect(await disabledAccount.currentToken()).toBeNull()
    expect(disabledFetch).toHaveBeenCalledTimes(1)
    expect(disabledAccount.status()).toMatchObject({ state: 'signed-out', reason: 'disabled' })
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('recovers via prompt in-window retry after an initial refresh timeout without losing sign-in', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const firstStarted = deferred<void>()
    const attemptTimes: number[] = []
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const params = new URLSearchParams(String(init.body))
      expect(params.get('refresh_token')).toBe('refresh-1')
      attemptTimes.push(Date.now())
      if (attemptTimes.length === 1) {
        firstStarted.resolve()
        // First request times out after 30s (server already rotated within its 120s grace window).
        await new Promise((resolve) => setTimeout(resolve, 30_000))
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      }
      // Second attempt arrives 2s later (at 32s, well inside 120s grace window) and receives the
      // rotated token idempotently.
      return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
    })

    const account = await loadAccount(fetchMock, { now: () => Date.now() })
    const promise = account.currentToken()

    await firstStarted.promise
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.advanceTimersByTimeAsync(2_000)

    const token = await promise
    expect(token?.token).toBe('access-2')
    expect(attemptTimes.map((t) => t - 1_700_000_000_000)).toEqual([0, 32_000])
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('prevents tight offline retry storms via cooldown and recovers once network returns', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    let offline = true
    const attemptGates = [deferred<void>(), deferred<void>(), deferred<void>(), deferred<void>()]
    const fetchMock = vi.fn<AccountFetch>(async () => {
      attemptGates[fetchMock.mock.calls.length - 1]?.resolve()
      if (offline) throw new TypeError('fetch failed: ENETUNREACH')
      return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
    })

    const account = await loadAccount(fetchMock, { now: () => Date.now() })

    // First round exhausts 1 initial + 3 retries (0s, 2s, 7s, 17s).
    const first = account.currentToken()
    await attemptGates[0]!.promise
    await vi.advanceTimersByTimeAsync(2_000)
    await attemptGates[1]!.promise
    await vi.advanceTimersByTimeAsync(5_000)
    await attemptGates[2]!.promise
    await vi.advanceTimersByTimeAsync(10_000)
    await attemptGates[3]!.promise
    expect(await first).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // Subsequent calls during the 15s cooldown do not hammer the network.
    expect(await account.currentToken()).toBeNull()
    expect(await account.currentToken()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(4)

    // After cooldown expires and connectivity returns, refresh succeeds and persists the new token.
    offline = false
    await vi.advanceTimersByTimeAsync(15_000)
    const recovered = await account.currentToken()
    expect(recovered?.token).toBe('access-2')
    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('cancels retry backoff immediately on signOut without sending another refresh request', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const paths: string[] = []
    const firstAttempt = deferred<void>()
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      const path = new URL(url).pathname
      paths.push(path)
      if (path === '/api/oauth/token') {
        firstAttempt.resolve()
        throw new TypeError('fetch failed')
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock, { now: () => Date.now() })
    const refreshing = account.currentToken()
    await firstAttempt.promise
    await Promise.resolve()

    // While waiting in the 2s backoff before retry #2, signOut aborts the backoff immediately.
    const signedOut = await account.signOut()
    expect(signedOut.state).toBe('signed-out')
    expect(await refreshing).toBeNull()
    expect(paths).toEqual(['/api/oauth/token', '/api/oauth/revoke'])
    expect(await readAccount(file, () => {})).toBeNull()
  })

  describe('signing out while the account service fails', () => {
    /** Signs out, with one of `answers` per request, until it is done or waits to ask again. */
    async function leave(...answers: (number | 'offline')[]) {
      vi.useFakeTimers()
      const asked: string[] = []
      const cloud = { on: true }
      const warn = vi.fn()
      const account = await loadAccount(
        async (url, init) => {
          const token = new URLSearchParams(String(init.body)).get('token')
          const answer = answers[asked.push(`${new URL(url).pathname} ${token}`) - 1]
          if (typeof answer !== 'number') throw new TypeError('fetch failed')
          return new Response(null, { status: answer })
        },
        { cloud: () => cloud.on, log: { ...silent, warn } },
      )
      let done = false
      const leaving = account.signOut().finally(() => (done = true))
      while (!done && vi.getTimerCount() === 0) await readAccount(file, () => {})
      return { account, asked, cloud, warn, leaving, waits: !done }
    }

    it.each([500, 503, 'offline'] as const)(
      'signs out here at once and asks once more after %s',
      async (failure) => {
        const { account, asked, leaving, waits } = await leave(failure, 200)
        expect(waits).toBe(true)
        expect(account.status().state).toBe('signed-out')
        expect(await readAccount(file, () => {})).toBeNull()

        await vi.advanceTimersByTimeAsync(999)
        expect(asked).toEqual(['/api/oauth/revoke refresh-1'])
        await vi.advanceTimersByTimeAsync(1_001)
        expect((await leaving).state).toBe('signed-out')
        expect(asked).toEqual(['/api/oauth/revoke refresh-1', '/api/oauth/revoke refresh-1'])
      },
    )

    it('stays signed out and logs that the sign-in was not ended after a second failure', async () => {
      const { asked, warn, leaving } = await leave(500, 502, 200)
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await leaving).state).toBe('signed-out')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asked).toHaveLength(2)
      expect(await readAccount(file, () => {})).toBeNull()
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/could not sign out at the account service: .*502$/),
      )
    })

    it.each([400, 401, 408, 429])('does not ask again after %i', async (status) => {
      const { asked, warn, leaving, waits } = await leave(status, 200)
      expect(waits).toBe(false)
      expect((await leaving).state).toBe('signed-out')
      expect(asked).toHaveLength(1)
      expect(warn).toHaveBeenCalledOnce()
    })

    it.each(['the app quits', 'cloud services are turned off'])(
      'does not ask again once %s',
      async (what) => {
        const { account, asked, cloud, leaving } = await leave(500, 200)
        if (what === 'the app quits') account.stop()
        else cloud.on = false
        await vi.advanceTimersByTimeAsync(2_000)
        await leaving
        expect(asked).toHaveLength(1)
      },
    )
  })

  it('does not overwrite a newly rotated refresh token when a profile update persists concurrently', async () => {
    const meGate = deferred<Response>()
    let meRequested = false
    let refreshCount = 0

    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        refreshCount++
        return json({
          access_token: `access-${refreshCount + 1}`,
          refresh_token: `refresh-${refreshCount + 1}`,
          expires_in: 3600,
        })
      }
      if (path === '/api/v1/me') {
        meRequested = true
        return meGate.promise
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)
    // Start check() which refreshes to access-2 / refresh-2 and then waits on /api/v1/me.
    const checkPromise = account.check()
    await vi.waitFor(
      () => {
        expect(refreshCount).toBe(1)
        expect(meRequested).toBe(true)
      },
      { timeout: 10_000 },
    )

    // Expire access-2 and force another refresh to refresh-3 while /api/v1/me is still in flight.
    now += 3_700_000
    expect((await account.currentToken())?.token).toBe('access-3')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')

    // Now /api/v1/me resolves with a changed name, triggering update() to write account.json.
    meGate.resolve(
      json({
        account: { id: 'acct-1', email: 'me@example.com', name: 'Updated Name', avatarUrl: null },
        subscription: { status: 'active' },
      }),
    )
    await checkPromise

    const persisted = await readAccount(file, () => {})
    expect(persisted?.profile.name).toBe('Updated Name')
    expect(persisted?.token).toBe('refresh-3')
  })

  it('forces a token refresh in currentToken(refused) only when refused matches the cached access token', async () => {
    let refreshCount = 0
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        refreshCount++
        return json({
          access_token: `access-${refreshCount + 1}`,
          refresh_token: `refresh-${refreshCount + 1}`,
          expires_in: 3600,
        })
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)
    expect((await account.currentToken())?.token).toBe('access-2')
    expect(refreshCount).toBe(1)

    // Unrelated refused value still returns the valid cached token without refreshing.
    expect((await account.currentToken('access-1'))?.token).toBe('access-2')
    expect(refreshCount).toBe(1)

    // Matching refused value forces an immediate refresh even before local expiry.
    expect((await account.currentToken('access-2'))?.token).toBe('access-3')
    expect(refreshCount).toBe(2)
  })

  it('向界面透出带账密 SOCKS/代理刷新故障，并在代理切换修复后立即清零冷却恢复 (#4587)', async () => {
    let proxyBroken: 'socks-proxy-auth' | 'proxy' | null = 'socks-proxy-auth'
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (proxyBroken === 'socks-proxy-auth') {
        throw new Error('net::ERR_SOCKS_CONNECTION_FAILED')
      }
      if (proxyBroken === 'proxy') {
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
      }
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        return json({
          access_token: 'access-recovered',
          refresh_token: 'refresh-recovered',
          expires_in: 3600,
        })
      }
      return json({
        account: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
        subscription: { status: 'active' },
      })
    })

    const account = await loadAccount(fetchMock, {
      refreshRetryDelaysMs: [],
      refreshCooldownMs: [60_000],
      proxyWarning: () => (proxyBroken === 'socks-proxy-auth' ? 'socks-proxy-auth' : null),
    })

    // 1. 带账密 SOCKS5 代理导致刷新失败：保留账号并向界面透出 socks-proxy-auth 故障。
    expect(await account.currentToken()).toBeNull()
    expect(account.status()).toMatchObject({
      state: 'signed-in',
      refreshProblem: 'socks-proxy-auth',
    })
    expect(statuses.at(-1)).toMatchObject({
      state: 'signed-in',
      refreshProblem: 'socks-proxy-auth',
    })

    // 2. 普通代理连接失败（无 SOCKS 账密告警）透出 proxy 故障。
    proxyBroken = 'proxy'
    account.onProxyChanged()
    await vi.waitFor(
      () => {
        expect(account.status()).toMatchObject({
          state: 'signed-in',
          refreshProblem: 'proxy',
        })
      },
      { timeout: 10_000 },
    )

    // 3. 切回正常代理后，onProxyChanged 立即跳过冷却并重刷成功，清除 refreshProblem。
    proxyBroken = null
    account.onProxyChanged()
    await vi.waitFor(
      () => {
        const current = account.status()
        expect(current.state).toBe('signed-in')
        if (current.state === 'signed-in') {
          expect(current.refreshProblem).toBeUndefined()
        }
      },
      { timeout: 10_000 },
    )
    expect((await account.currentToken())?.token).toBe('access-recovered')
  })

  it('关闭全局代理（mode=off）时忽略环境变量带账密 SOCKS，不劫持断网/超时/5xx 账号刷新归因 (#7690)', async () => {
    const envWithSocksCreds: NodeJS.ProcessEnv = {
      ALL_PROXY: 'socks5://user:pass@127.0.0.1:1080',
      HTTPS_PROXY: 'socks5h://user:pass@127.0.0.1:1081',
    }
    let proxy: ProxySettings = { mode: 'off' }
    let failureMode: 'offline' | 'timeout' | 'http-503' | 'proxy-error' = 'offline'

    const fetchMock = vi.fn<AccountFetch>(async () => {
      if (failureMode === 'offline') {
        throw new Error('net::ERR_INTERNET_DISCONNECTED')
      }
      if (failureMode === 'timeout') {
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      }
      if (failureMode === 'http-503') {
        return json({ error: 'temporarily_unavailable' }, 503)
      }
      throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    })

    const account = await loadAccount(fetchMock, {
      refreshRetryDelaysMs: [],
      refreshCooldownMs: [10_000],
      proxyWarning: () =>
        detectUnsupportedSocksProxyAuth(proxy, envWithSocksCreds, 'linux')
          ? 'socks-proxy-auth'
          : null,
    })

    // In direct mode a network failure must not be attributed to environment SOCKS settings.
    for (const mode of ['offline', 'timeout', 'http-503'] as const) {
      failureMode = mode
      now += 20_000
      expect(await account.currentToken()).toBeNull()
      const current = account.status()
      expect(current.state).toBe('signed-in')
      if (current.state === 'signed-in') {
        expect(current.refreshProblem).toBeUndefined()
      }
    }

    // Explicit connection errors in direct mode are classified as proxy errors.
    failureMode = 'proxy-error'
    now += 20_000
    expect(await account.currentToken()).toBeNull()
    expect(account.status()).toMatchObject({
      state: 'signed-in',
      refreshProblem: 'proxy',
    })

    // Environment mode detects SOCKS authentication again.
    proxy = { mode: 'environment' }
    failureMode = 'offline'
    account.onProxyChanged()
    await vi.waitFor(
      () => {
        expect(account.status()).toMatchObject({
          state: 'signed-in',
          refreshProblem: 'socks-proxy-auth',
        })
      },
      { timeout: 10_000 },
    )

    // Switching to direct mode clears stale SOCKS errors.
    proxy = { mode: 'off' }
    failureMode = 'offline'
    account.onProxyChanged()
    await vi.waitFor(
      () => {
        const current = account.status()
        expect(current.state).toBe('signed-in')
        if (current.state === 'signed-in') {
          expect(current.refreshProblem).toBeUndefined()
        }
      },
      { timeout: 10_000 },
    )

    // Custom SOCKS credentials still trigger the authentication warning.
    proxy = { mode: 'custom', url: 'socks5://user:pass@127.0.0.1:1080', noProxy: '' }
    failureMode = 'offline'
    account.onProxyChanged()
    await vi.waitFor(
      () => {
        expect(account.status()).toMatchObject({
          state: 'signed-in',
          refreshProblem: 'socks-proxy-auth',
        })
      },
      { timeout: 10_000 },
    )
  })

  it('re-reads a refresh token rotated on disk before refreshing or retrying after a timeout (#6041)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const sentTokens: string[] = []
    const firstAttempt = deferred<void>()
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const refreshToken = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      sentTokens.push(refreshToken)
      if (sentTokens.length === 1) {
        firstAttempt.resolve()
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      }
      return json({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600 })
    })

    const account = await loadAccount(fetchMock, { now: () => Date.now() })
    const pending = account.currentToken()
    await firstAttempt.promise

    // While waiting in the 2s retry backoff, another local process rotated refresh-1 -> refresh-2
    // on disk; the retry must pick up refresh-2 instead of reusing refresh-1.
    await seedStored('refresh-2')
    await vi.advanceTimersByTimeAsync(2_000)

    const result = await pending
    expect(result?.token).toBe('access-3')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-2'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')
  })

  it('serializes concurrent refreshes across two Account instances sharing the same file without reusing a token (#6041)', async () => {
    const used = new Set<string>()
    let seq = 1
    const firstGate = deferred<void>()
    const firstStarted = deferred<void>()

    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      if (used.has(token)) {
        return json(
          {
            error: 'invalid_grant',
            error_description:
              'A refresh token was used twice, so this client was signed out to protect the account.',
            reason: 'refresh_token_reused',
          },
          400,
        )
      }
      used.add(token)
      if (token === 'refresh-1') {
        firstStarted.resolve()
        await firstGate.promise
      }
      seq++
      return json({
        access_token: `access-${seq}`,
        refresh_token: `refresh-${seq}`,
        expires_in: 3600,
      })
    })

    const accountA = await loadAccount(fetchMock)
    const accountB = await loadAccount(fetchMock)

    const pA = accountA.currentToken()
    await firstStarted.promise
    const pB = accountB.currentToken()

    firstGate.resolve()
    const [resA, resB] = await Promise.all([pA, pB])

    expect(resA?.token).toBe('access-2')
    expect(resB?.token).toBe('access-3')
    expect([...used]).toEqual(['refresh-1', 'refresh-2'])
    expect(accountA.status().state).toBe('signed-in')
    expect(accountB.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')
  })

  it('aborts stale retry backoff across a wall-clock jump without re-sending the timed-out token (#6041)', async () => {
    vi.useFakeTimers()
    let wallNow = 1_700_000_000_000
    vi.setSystemTime(wallNow)

    const firstAttempt = deferred<void>()
    let calls = 0
    const fetchMock = vi.fn<AccountFetch>(async () => {
      calls++
      if (calls === 1) {
        firstAttempt.resolve()
        throw Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        })
      }
      return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
    })

    const account = await loadAccount(fetchMock, { now: () => wallNow })
    const pending = account.currentToken()
    await firstAttempt.promise
    await Promise.resolve()

    // Simulate macOS sleeping 257s during the 2s backoff and notifying onResume() on wake.
    wallNow += 257_000
    account.onResume(257_000)

    expect(await pending).toBeNull()
    expect(calls).toBe(1)
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')
  })

  it('joins an active forced refresh instead of returning the refused access token to concurrent callers (#6041)', async () => {
    const secondRefreshGate = deferred<Response>()
    let refreshCalls = 0
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        refreshCalls++
        if (refreshCalls === 1) {
          return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        }
        return secondRefreshGate.promise
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)
    expect((await account.currentToken())?.token).toBe('access-2')
    expect(refreshCalls).toBe(1)

    // Caller 1 reports access-2 refused, starting a forced refresh.
    const forced = account.currentToken('access-2')
    await vi.waitFor(
      () => {
        expect(refreshCalls).toBe(2)
      },
      { timeout: 10_000 },
    )

    // Caller 2 arrives while the forced refresh is still in flight; it must share the refresh
    // instead of receiving the refused access-2 token.
    let concurrentSettled = false
    const concurrent = account.currentToken().then((value) => {
      concurrentSettled = true
      return value
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(concurrentSettled).toBe(false)

    secondRefreshGate.resolve(
      json({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600 }),
    )
    const [r1, r2] = await Promise.all([forced, concurrent])
    expect(r1?.token).toBe('access-3')
    expect(r2?.token).toBe('access-3')
    expect(refreshCalls).toBe(2)
  })
  describe('desktop daemon handoff', () => {
    const target: DaemonTarget = {
      hostId: 'host',
      publicKey: Buffer.alloc(32, 7).toString('base64'),
      epoch: 1,
      clientInfo: { kind: 'daemon', name: 'box', os: 'test', arch: 'arm64', version: '1' },
    }
    const reservation = {
      familyId: '00000000-0000-7000-8000-000000000001',
      ticket: 'a'.repeat(43),
      account: { id: 'acct-1', email: 'test@example.invalid' },
      subscription: { status: 'none' },
    }
    const delivered = { refresh_token: 'ycr_' + 'b'.repeat(43) }
    const ready = async () => true
    const paired = { ...target, pairId: 1 }
    const retry = () => beginDaemonPairing(paired.epoch)
    const folder = () => join(dir, 'remote', 'daemon-requests')
    function service(
      reply?: (op: string, n: number) => Response | undefined | Promise<Response | undefined>,
      offered = reservation,
    ) {
      const ops: string[] = []
      const ids: string[] = []
      let valid = true
      let rotations = 0
      const fetch: AccountFetch = async (url, init) => {
        const path = new URL(url).pathname
        if (path === '/api/oauth/token') {
          rotations++
          return json({
            access_token: 'access-' + rotations,
            refresh_token: 'rotation-' + rotations,
            expires_in: 3600,
          })
        }
        if (path === '/api/oauth/revoke') {
          ops.push('revoke')
          return new Response(null, { status: 204 })
        }
        const body = JSON.parse(String(init.body))
        const op =
          path === '/api/v1/me/clients/daemon/prepare'
            ? 'prepare'
            : path === '/api/v1/me/clients/daemon/handoff'
              ? body.action
              : 'unexpected'
        ops.push(op)
        valid &&=
          init.method === 'POST' &&
          init.redirect === 'error' &&
          new Headers(init.headers).get('authorization') === 'Bearer access-' + rotations
        if (op === 'prepare') {
          ids.push(body.client_info.device_id)
          valid &&=
            /^d1_[A-Za-z0-9_-]{43}$/.test(body.client_info.device_id) &&
            Object.keys(body).length === 2 &&
            body.client_info.kind === 'daemon' &&
            !JSON.stringify(body).includes(target.publicKey)
        } else {
          valid &&=
            body.familyId === offered.familyId &&
            body.ticket === offered.ticket &&
            Object.keys(body).length === 3
        }
        const response = await reply?.(op, ops.filter((v) => v === op).length)
        if (response) return response
        if (op === 'prepare') return json(offered)
        if (op === 'deliver') return json(delivered)
        return new Response(null, { status: 204 })
      }
      return { fetch, ops, ids, valid: () => valid }
    }

    it('prepares and delivers on the original login, with at most one 401 retry per step', async () => {
      const s = service((_, n) => (n === 1 ? json({ error: 'invalid_token' }, 401) : undefined))
      const account = await loadAccount(s.fetch)
      const result = await account.grantDaemon(paired, 'new', ready, retry())
      expect(
        result.ok && result.account.id === reservation.account.id && !('ticket' in result),
      ).toBe(true)
      expect(s.ops).toEqual(['prepare', 'prepare', 'deliver', 'deliver'])
      expect(s.valid()).toBe(true)
      expect(new Set(s.ids).size).toBe(1)
      const files = await readdir(folder())
      expect(files.length).toBe(1)
      const text = await readFile(join(folder(), files[0]!), 'utf8')
      expect(
        [target.publicKey, reservation.ticket, delivered.refresh_token, 'acct-1'].some((v) =>
          text.includes(v),
        ),
      ).toBe(false)
    })

    it('only discards the original undelivered reservation on connection loss, without inferring release from 204', async () => {
      const s = service()
      const account = await loadAccount(s.fetch)
      expect(
        (await account.grantDaemon(paired, 'existing', async () => !s.ops.length, retry())).ok,
      ).toBe(false)
      expect(s.ops).toEqual(['prepare', 'discard'])
      expect(s.valid()).toBe(true)
      expect((await account.grantDaemon(target, 'new', ready)).ok).toBe(false)
      expect(s.ops).toHaveLength(2)
    })

    it.each(['prepare', 'deliver'])('stops after a second refused token on %s', async (step) => {
      const s = service((op) => (op === step ? json({ error: 'invalid_token' }, 401) : undefined))
      const account = await loadAccount(s.fetch)
      expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(false)
      expect(s.ops).toEqual(
        step === 'prepare' ? ['prepare', 'prepare'] : ['prepare', 'deliver', 'deliver'],
      )
    })

    it.each(['lost', 'malformed', 'invalid_grant', 'conflict', 'old'])(
      'holds the pending id after %s delivery, even across restart',
      async (cause) => {
        const s = service((op) => {
          if (op !== 'deliver') return
          if (cause === 'lost') throw new Error('connection dropped')
          if (cause === 'malformed') return json({ ...delivered, ...reservation })
          if (cause === 'old') return new Response(null, { status: 404 })
          if (cause === 'conflict') return json({ error: 'device_conflict' }, 409)
          return json({ error: 'invalid_grant' }, 400)
        })
        const account = await loadAccount(s.fetch)
        expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(false)
        const restarted = await loadAccount(s.fetch)
        expect((await restarted.grantDaemon(target, 'existing', ready)).ok).toBe(false)
        expect(s.ops).toEqual(['prepare', 'deliver'])
      },
    )

    it.each([
      ['device_conflict', 'request_revoked', 'request_revoked'],
      ['device_conflict', undefined, 'conflict'],
      ['invalid_token', 'request_revoked', 'conflict'],
      ['device_limit', undefined, 'device_limit'],
    ] as const)('holds 409 %s with optional reason %s', async (error, reason, expected) => {
      const s = service(() => json({ error, reason }, 409))
      const account = await loadAccount(s.fetch)
      const answer = await account.grantDaemon(paired, 'existing', ready, retry())
      expect(!answer.ok && answer.reason).toBe(expected)
      const restarted = await loadAccount(s.fetch)
      for (const mode of ['new', 'existing'] as const) {
        expect((await restarted.grantDaemon(target, mode, ready)).ok).toBe(false)
      }
      expect(s.ops).toEqual(['prepare'])
    })

    it.each(['other account', 'old replica', 'mixed', 'bad ticket', 'wrong status'])(
      'does not deliver, downgrade or reissue on %s',
      async (cause) => {
        const s = service(() => {
          if (cause === 'other account')
            return json({ ...reservation, account: { ...reservation.account, id: 'acct-2' } })
          if (cause === 'mixed') return json({ ...reservation, ...delivered })
          if (cause === 'bad ticket') return json({ ...reservation, ticket: 'bad' })
          if (cause === 'wrong status') return json(reservation, 201)
          return new Response(null, { status: 404 })
        })
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'new', ready, retry())
        await account.grantDaemon(target, 'existing', ready)
        expect(s.ops).toEqual(['prepare'])
      },
    )

    it('blocks automatic prepare retries, isolates targets and services and fails closed on damaged storage', async () => {
      const s = service(() => {
        throw new Error('offline')
      })
      const account = await loadAccount(s.fetch)
      for (let i = 0; i < 5; i++) await account.grantDaemon(target, 'new', ready)
      expect(s.ops).toHaveLength(0)
      await account.grantDaemon(paired, 'new', ready, retry())
      expect(s.ops.length).toBe(1)
      expect(new Set(s.ids).size).toBe(1)
      const [file] = await readdir(folder())
      await writeFile(join(folder(), file!), '{')
      await account.grantDaemon(paired, 'existing', ready, retry())
      expect(s.ops.length).toBe(1)
      await account.grantDaemon(
        { ...paired, publicKey: Buffer.alloc(32, 8).toString('base64') },
        'new',
        ready,
        retry(),
      )
      const alternate = await loadAccount(s.fetch, {
        api: new AccountApi('https://other.invalid', s.fetch, () => now),
      })
      await alternate.grantDaemon(paired, 'new', ready, retry())
      expect(new Set(s.ids).size).toBe(3)
      expect(s.valid()).toBe(true)
    })

    it.each(['prepare', 'deliver'])(
      'rejects a same-user replacement login during %s without spending its access token',
      async (step) => {
        const s = service(async (op) => {
          if (op !== step) return
          await seedStored('replacement')
          await account.reload()
        })
        const account = await loadAccount(s.fetch)
        expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(false)
        expect(s.ops).toEqual(step === 'prepare' ? ['prepare'] : ['prepare', 'deliver'])
      },
    )

    it('rechecks the authenticated channel after a forced refresh', async () => {
      const s = service((op) =>
        op === 'deliver' ? json({ error: 'invalid_token' }, 401) : undefined,
      )
      let rotations = 0
      const account = await loadAccount(async (url, init) => {
        if (url.endsWith('/api/oauth/token')) rotations++
        return s.fetch(url, init)
      })
      expect(
        (await account.grantDaemon(paired, 'existing', async () => rotations < 2, retry())).ok,
      ).toBe(false)
      expect(s.ops).toEqual(['prepare', 'deliver'])
    })

    it('keeps explicit desktop logout while invalidating a prepared grant immediately', async () => {
      const s = service(async (op) => {
        if (op === 'prepare') await account.signOut()
      })
      const account = await loadAccount(s.fetch)
      expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(false)
      expect(s.ops).toEqual(['prepare', 'revoke'])
      expect(account.signedIn()).toBeNull()
    })

    it('retains a lost prepare id across restart and freezes the optional revocation reason', async () => {
      const s = service((_, n) => {
        if (n === 1) throw new Error('truncated prepare')
        return json({ error: 'device_conflict', reason: 'request_revoked' }, 409)
      })
      const first = await loadAccount(s.fetch)
      await first.grantDaemon(paired, 'new', ready, retry())
      const restarted = await loadAccount(s.fetch)
      await restarted.grantDaemon(target, 'existing', ready)
      expect(s.ops).toEqual(['prepare'])
      for (const mode of ['existing', 'new'] as const) {
        const result = await restarted.grantDaemon(
          { ...target, pairId: 1 },
          mode,
          ready,
          beginDaemonPairing(target.epoch),
        )
        expect(!result.ok && result.reason).toBe('request_revoked')
      }
      expect(s.ops).toEqual(['prepare', 'prepare'])
      expect(new Set(s.ids).size).toBe(1)
    })

    it('keeps a truncated 409 terminal', async () => {
      const s = service(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error('response lost'))
              },
            }),
            { status: 409 },
          ),
      )
      const account = await loadAccount(s.fetch)
      await account.grantDaemon(paired, 'new', ready, retry())
      await account.grantDaemon(target, 'existing', ready)
      expect(s.ops).toEqual(['prepare'])
    })

    it('isolates pending ids across accounts and rejects a switched account before delivery', async () => {
      const s = service(async (_, n) => {
        if (n === 1) {
          await writeAccount(file, {
            profile: { ...reservation.account, id: 'acct-2', name: null, avatarUrl: null },
            subscription: 'none',
            token: 'second',
            encrypted: false,
            plainText: true,
          })
          await account.reload()
        }
      })
      const account = await loadAccount(s.fetch)
      await account.grantDaemon(paired, 'new', ready, retry())
      expect(s.ops).toEqual(['prepare'])
      const next = { ...paired, epoch: paired.epoch + 1 }
      await account.grantDaemon({ ...target, epoch: next.epoch }, 'existing', ready)
      expect(s.ops).toEqual(['prepare'])
      expect(await readdir(folder())).toHaveLength(1)
      await account.grantDaemon(next, 'existing', ready, beginDaemonPairing(next.epoch))
      expect(s.ops).toEqual(['prepare', 'prepare'])
      expect(new Set(s.ids).size).toBe(2)
    })

    it('never treats a desktop refresh conflict as a temporary pairing to remove', async () => {
      const account = await loadAccount(async () => json({ error: 'device_limit' }, 409))
      const result = await account.grantDaemon(paired, 'new', ready, retry())
      expect(!result.ok && result.reason).toBe('failed')
    })

    it('never prepares without a writable pending store', async () => {
      const s = service()
      const account = await loadAccount(s.fetch)
      await writeFile(folder(), 'unavailable')
      expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(false)
      expect(s.ops).toHaveLength(0)
    })

    it('does not return a credential when the connection is lost during delivery', async () => {
      const s = service()
      const account = await loadAccount(s.fetch)
      const result = await account.grantDaemon(
        paired,
        'new',
        async () => !s.ops.includes('deliver'),
        retry(),
      )
      expect(result.ok).toBe(false)
      expect(s.ops).toEqual(['prepare', 'deliver'])
    })

    describe('pair retry', () => {
      const revoked = () => json({ error: 'device_conflict', reason: 'request_revoked' }, 409)

      describe('grant recovery', () => {
        const oneWeek = 7 * 24 * 60 * 60 * 1000
        const record = async () =>
          join(
            folder(),
            (await readdir(folder())).find((n) => n.endsWith('.json'))!,
          )
        const options = (
          confirm: (reason: 'request_revoked' | 'request_expired') => Promise<boolean>,
        ) => ({
          deadline: Date.now() + 100_000,
          confirm,
        })

        const replacement = {
          ...reservation,
          familyId: '00000000-0000-7000-8000-000000000002',
          ticket: 'c'.repeat(43),
        }

        it('keeps a lost delivery on the same id until a live revocation is confirmed', async () => {
          const first = service((op) => {
            if (op === 'deliver') throw new Error('lost reply')
          })
          const account = await loadAccount(first.fetch)
          expect(await account.grantDaemon(paired, 'new', ready, retry())).toEqual({
            ok: false,
            reason: 'unconfirmed',
          })
          account.stop()
          expect(first.ops).toEqual(['prepare', 'deliver'])
          expect(first.valid()).toBe(true)

          const next = service((op, n) => {
            if (op !== 'prepare') return
            if (n === 1) return json({ error: 'device_conflict' }, 409)
            if (n <= 3) return revoked()
          }, replacement)
          const reopened = await loadAccount(next.fetch)
          const confirm = vi.fn(async () => true)
          const attempt = () =>
            reopened.grantDaemon(paired, 'existing', ready, retry(), options(confirm))
          const [id] = first.ids
          const answers = await Promise.all([attempt(), attempt()])
          expect(answers).toContainEqual({ ok: false, reason: 'conflict' })
          expect(answers).toContainEqual({ ok: false, reason: 'failed' })
          expect(next.ops).toEqual(['prepare'])
          expect(next.ids).toEqual([id])
          expect(confirm).not.toHaveBeenCalled()

          confirm.mockResolvedValueOnce(false)
          expect(await attempt()).toEqual({ ok: false, reason: 'request_revoked' })
          expect(confirm).toHaveBeenCalledExactlyOnceWith('request_revoked')
          expect(next.ids).toEqual([id, id])
          expect(await attempt()).toMatchObject({ ok: true, familyId: replacement.familyId })
          expect(confirm).toHaveBeenCalledTimes(2)
          expect(next.ids.slice(0, 3)).toEqual([id, id, id])
          expect(next.ids[3]).not.toBe(id)
          expect(next.ops).toEqual(['prepare', 'prepare', 'prepare', 'prepare', 'deliver'])
          expect(next.valid()).toBe(true)
        })

        it.each(['discarded', 'still reserved'])(
          'retries a lost discard reply with the original id when %s',
          async (state) => {
            const first = service((op) => {
              if (op === 'discard') throw new Error('lost reply')
            })
            const account = await loadAccount(first.fetch)
            const connected = async () => !first.ops.length
            expect((await account.grantDaemon(paired, 'new', connected, retry())).ok).toBe(false)
            account.stop()
            expect(first.ops).toEqual(['prepare', 'discard'])
            expect(first.valid()).toBe(true)

            const expires = now + 5 * 60_000
            const next = service((op) => {
              if (op === 'prepare' && state === 'still reserved' && now < expires)
                return json({ error: 'device_conflict' }, 409)
            }, replacement)
            const reopened = await loadAccount(next.fetch)
            const confirm = vi.fn(async () => true)
            const attempt = () =>
              reopened.grantDaemon(paired, 'existing', ready, retry(), options(confirm))
            await reopened.grantDaemon(target, 'existing', ready)
            expect(next.ops).toEqual([])
            if (state === 'still reserved') {
              expect(await attempt()).toEqual({ ok: false, reason: 'conflict' })
              expect(next.ops).toEqual(['prepare'])
              now = expires + 1
            }
            const answers = await Promise.all([attempt(), attempt()])
            expect(answers.filter((answer) => answer.ok)).toMatchObject([
              { familyId: replacement.familyId },
            ])
            expect(next.ops).toEqual(
              state === 'discarded' ? ['prepare', 'deliver'] : ['prepare', 'prepare', 'deliver'],
            )
            expect(new Set([...first.ids, ...next.ids]).size).toBe(1)
            expect(confirm).not.toHaveBeenCalled()
            expect(next.valid()).toBe(true)
          },
        )

        it('accepts a single new request after a live prepare refusal and a separate confirmation', async () => {
          const s = service((op, n) => (op === 'prepare' && n === 1 ? revoked() : undefined))
          const account = await loadAccount(s.fetch)
          const reasons: string[] = []
          let unlocked = false
          let blocked = false
          const answer = await account.grantDaemon(
            paired,
            'new',
            ready,
            retry(),
            options(async (reason) => {
              reasons.push(reason)
              const path = await record()
              unlocked = !(await readdir(folder())).some((name) => name.endsWith('.lock'))
              blocked = JSON.parse(await readFile(path, 'utf8')).state === 'request_revoked'
              return true
            }),
          )
          expect(reasons).toEqual(['request_revoked'])
          expect(unlocked && blocked && answer.ok).toBe(true)
          expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
          expect(new Set(s.ids).size).toBe(2)
          expect(s.valid()).toBe(true)
        })

        it('requires a live same-id prepare before reconfirming a persisted refusal', async () => {
          const s = service((op, n) => (op === 'prepare' && n < 3 ? revoked() : undefined))
          const account = await loadAccount(s.fetch)
          await account.grantDaemon(paired, 'new', ready, retry())
          const reopened = await loadAccount(s.fetch)
          const confirm = vi.fn(async () => true)
          await reopened.grantDaemon(target, 'existing', ready, undefined, options(confirm))
          expect(confirm).not.toHaveBeenCalled()
          expect(s.ops).toEqual(['prepare'])
          const result = await reopened.grantDaemon(paired, 'new', ready, retry(), options(confirm))
          expect(result.ok).toBe(true)
          expect(confirm).toHaveBeenCalledExactlyOnceWith('request_revoked')
          expect(s.ops).toEqual(['prepare', 'prepare', 'prepare', 'deliver'])
          expect(s.ids[0] === s.ids[1] && s.ids[1] !== s.ids[2]).toBe(true)
        })

        it.each(['reject', 'disconnect', 'login', 'record', 'version', 'write', 'expiry'] as const)(
          'does not rotate when confirmation loses its binding through %s',
          async (cause) => {
            let connected = true
            const s = service((op, n) => (op === 'prepare' && n === 1 ? revoked() : undefined))
            const account = await loadAccount(s.fetch)
            const confirm = vi.fn(async () => {
              if (cause === 'disconnect') connected = false
              if (cause === 'login') {
                await seedStored('replacement')
                await account.reload()
              }
              const path = await record()
              if (cause === 'record' || cause === 'version') {
                const old = JSON.parse(await readFile(path, 'utf8'))
                if (cause === 'record') old.id = 'd1_' + 'x'.repeat(43)
                else old.revision++
                await writeFile(path, JSON.stringify(old))
              }
              if (cause === 'write') blockFileWrites(path)
              if (cause === 'expiry') now += oneWeek
              return cause !== 'reject'
            })
            const result = await account.grantDaemon(
              paired,
              'new',
              async () => connected,
              retry(),
              options(confirm),
            )
            expect(confirm).toHaveBeenCalledExactlyOnceWith('request_revoked')
            expect(result.ok).toBe(false)
            expect(s.ops).toEqual(['prepare'])
            expect(new Set(s.ids).size).toBe(1)
          },
        )

        it('does not prompt twice if the replacement is also revoked', async () => {
          const s = service(() => revoked())
          const account = await loadAccount(s.fetch)
          const confirm = vi.fn(async () => true)
          const result = await account.grantDaemon(paired, 'new', ready, retry(), options(confirm))
          expect(!result.ok && result.reason).toBe('request_revoked')
          expect(confirm).toHaveBeenCalledTimes(1)
          expect(s.ops).toEqual(['prepare', 'prepare'])
          expect(new Set(s.ids).size).toBe(2)
        })

        it.each(['handoff', 'limit', 'generic', 'unknown', 'stale'])(
          'does not treat %s as reapproval evidence',
          async (cause) => {
            const s = service((op) => {
              if (cause === 'handoff') return op === 'deliver' ? revoked() : undefined
              if (cause === 'limit')
                return json({ error: 'device_limit', reason: 'request_revoked' }, 409)
              if (cause === 'generic') return json({ error: 'device_conflict' }, 409)
              if (cause === 'unknown') throw new Error('unknown')
              return revoked()
            })
            const account = await loadAccount(s.fetch)
            const confirm = vi.fn(async () => true)
            const result = await account.grantDaemon(
              paired,
              'new',
              async () => cause !== 'stale' || s.ops.length === 0,
              retry(),
              options(confirm),
            )
            expect(confirm).not.toHaveBeenCalled()
            expect(result.ok).toBe(false)
            if (cause === 'handoff') expect(!result.ok && result.reason).toBe('conflict')
            expect(s.ops).toEqual(cause === 'handoff' ? ['prepare', 'deliver'] : ['prepare'])
            expect(new Set(s.ids).size).toBe(1)
          },
        )

        it.each(['missing', 'invalid', 'future', 'week', 'older'] as const)(
          'requires confirmation before replacing a request with creation time classified as %s',
          async (kind) => {
            const s = service((op, n) =>
              op === 'prepare' && n === 1 ? json({ error: 'device_limit' }, 409) : undefined,
            )
            const account = await loadAccount(s.fetch)
            await account.grantDaemon(paired, 'new', ready, retry())
            const path = await record()
            const original = JSON.parse(await readFile(path, 'utf8'))
            expect(original.createdAt).toBe(now)
            if (kind === 'missing') delete original.createdAt
            if (kind === 'invalid') original.createdAt = 'unknown'
            if (kind === 'future') original.createdAt = now + 1
            if (kind === 'week') now += oneWeek
            if (kind === 'older') now += oneWeek * 5
            await writeFile(path, JSON.stringify(original))
            const decline = vi.fn(async () => false)
            await account.grantDaemon(target, 'existing', ready, undefined, options(decline))
            expect(decline).not.toHaveBeenCalled()
            await account.grantDaemon(paired, 'new', ready, retry(), options(decline))
            expect(decline).toHaveBeenCalledExactlyOnceWith('request_expired')
            expect(s.ops).toEqual(['prepare'])
            expect((await readFile(path, 'utf8')) === JSON.stringify(original)).toBe(true)
            const accept = vi.fn(async () => true)
            expect(
              (await account.grantDaemon(paired, 'new', ready, retry(), options(accept))).ok,
            ).toBe(true)
            expect(accept).toHaveBeenCalledExactlyOnceWith('request_expired')
            expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
            expect(new Set(s.ids).size).toBe(2)
            expect(JSON.parse(await readFile(path, 'utf8')).createdAt).toBe(now)
          },
        )

        it('does not extend the creation time on a retry or reuse it across the seven-day boundary during refresh', async () => {
          const s = service((op, n) => {
            if (op === 'prepare' && n === 1) return json({ error: 'device_limit' }, 409)
            if (op === 'prepare' && n === 2) return json({ error: 'invalid_token' }, 401)
          })
          const createdAt = now
          const account = await loadAccount(async (url, init) => {
            if (url.endsWith('/api/oauth/token') && s.ids.length === 2) now++
            return s.fetch(url, init)
          })
          await account.grantDaemon(paired, 'new', ready, retry())
          now += oneWeek - 1
          await account.grantDaemon(paired, 'new', ready, retry())
          expect(s.ops).toEqual(['prepare', 'prepare'])
          expect(new Set(s.ids).size).toBe(1)
          expect(JSON.parse(await readFile(await record(), 'utf8')).createdAt).toBe(createdAt)
        })

        it('checks an abandoned in-flight record once on a live manual retry, never from background', async () => {
          const s = service((op, n) =>
            op === 'prepare' && n === 1 ? json({ error: 'device_limit' }, 409) : undefined,
          )
          const account = await loadAccount(s.fetch)
          await account.grantDaemon(paired, 'new', ready, retry())
          const path = await record()
          const old = JSON.parse(await readFile(path, 'utf8'))
          await writeFile(path, JSON.stringify({ ...old, state: 'in_flight', createdAt: now }))
          const reopened = await loadAccount(s.fetch)
          const background = await reopened.grantDaemon(target, 'existing', ready)
          expect(!background.ok && background.reason).toBe('unconfirmed')
          await reopened.grantDaemon(paired, 'new', async () => false, retry())
          expect(s.ops).toEqual(['prepare'])
          const action = retry()
          expect((await reopened.grantDaemon(paired, 'new', ready, action)).ok).toBe(true)
          await reopened.grantDaemon(paired, 'new', ready, action)
          expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
          expect(new Set(s.ids).size).toBe(1)
        })

        it('allows a 12s refresh and two 10s requests within the shared grant deadline', async () => {
          vi.useFakeTimers({ toFake: ['Date'] })
          const start = Date.now()
          const deadline = start + DAEMON_GRANT_TIMEOUT_MS
          const s = service(() => {
            vi.setSystemTime(Date.now() + 10_000)
          })
          const account = await loadAccount(async (url, init) => {
            if (url.endsWith('/api/oauth/token')) vi.setSystemTime(Date.now() + 12_000)
            return s.fetch(url, init)
          })
          const result = await account.grantDaemon(paired, 'new', ready, retry(), { deadline })
          expect(result.ok).toBe(true)
          expect(s.ops).toEqual(['prepare', 'deliver'])
          expect(Date.now() - start).toBe(32_000)
        })

        it('does not start delivery after a slow refresh and prepare consume the reply budget', async () => {
          vi.useFakeTimers({ toFake: ['Date'] })
          const deadline = Date.now() + 30_000
          const s = service((op) => {
            if (op === 'prepare') vi.setSystemTime(Date.now() + 10_000)
          })
          const account = await loadAccount(async (url, init) => {
            if (url.endsWith('/api/oauth/token')) vi.setSystemTime(Date.now() + 12_000)
            return s.fetch(url, init)
          })
          const result = await account.grantDaemon(paired, 'new', ready, retry(), { deadline })
          expect(result.ok).toBe(false)
          expect(s.ops).toEqual(['prepare', 'discard'])
        })

        it('keeps unknown delivery after a late reply and never reissues or revokes', async () => {
          vi.useFakeTimers({ toFake: ['Date'] })
          const deadline = Date.now() + 40_000
          const s = service((op) => {
            if (op === 'deliver') vi.setSystemTime(deadline + 1)
          })
          const account = await loadAccount(s.fetch)
          const result = await account.grantDaemon(paired, 'new', ready, retry(), { deadline })
          expect(!result.ok && result.reason).toBe('unconfirmed')
          await account.grantDaemon(target, 'existing', ready)
          expect(s.ops).toEqual(['prepare', 'deliver'])
        })

        it('excludes competing pairs during confirmation, then rejects their queued retries', async () => {
          const s = service((op, n) => (op === 'prepare' && n === 1 ? revoked() : undefined))
          const account = await loadAccount(s.fetch)
          let blocked = false
          let queued = retry()
          const confirm = vi.fn(async () => {
            blocked = !(await account.grantDaemon(paired, 'new', ready, retry())).ok
            queued = retry()
            return true
          })
          const result = await account.grantDaemon(paired, 'new', ready, retry(), options(confirm))
          expect(blocked && result.ok).toBe(true)
          await account.grantDaemon(paired, 'new', ready, queued)
          expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
          expect(new Set(s.ids).size).toBe(2)
        })

        it('keeps a live owner exclusive even when the lock age exceeds three minutes', async () => {
          const lock = file + '.refresh.lock'
          const owner = JSON.stringify({
            pid: process.pid,
            createdAt: Date.now() - 300_000,
            owner: 'active',
          })
          await writeFile(lock, owner)
          vi.useFakeTimers({ toFake: ['Date'] })
          const work = vi.fn(async () => true)
          const pending = withAccountRefreshLock(file, work, true).catch(() => false)
          await new Promise((resolve) => setTimeout(resolve, 20))
          vi.setSystemTime(Date.now() + 300_000)
          expect(await pending).toBe(false)
          expect(work).not.toHaveBeenCalled()
          expect((await readFile(lock, 'utf8')) === owner).toBe(true)
        })

        it('releases a failed initial claim without issuing anything before storage recovery', async () => {
          const s = service()
          const account = await loadAccount(s.fetch)
          await writeFile(folder(), 'blocked')
          const result = await account.grantDaemon(paired, 'new', ready, retry())
          expect(!result.ok && s.ops.length === 0).toBe(true)
          await rm(folder())
          expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(true)
          expect(s.ops).toEqual(['prepare', 'deliver'])
        })

        it('bounds strict lock acquisition even when a stale lock cannot be deleted', async () => {
          const lock = file + '.refresh.lock'
          await mkdir(lock)
          await utimes(lock, 1, 1)
          vi.useFakeTimers({ toFake: ['Date'] })
          const work = vi.fn(async () => true)
          const pending = withAccountRefreshLock(file, work, true).catch(() => false)
          await new Promise((resolve) => setTimeout(resolve, 20))
          vi.setSystemTime(Date.now() + 300_000)
          await new Promise((resolve) => setTimeout(resolve, 120))
          await rm(lock, { recursive: true, force: true })
          expect(await pending).toBe(false)
          expect(work).not.toHaveBeenCalled()
          expect(await withAccountRefreshLock(file, work, true)).toBe(true)
        })
      })

      it('keeps the stored revocation unchanged across reopen, login and time changes', async () => {
        const s = service((op, n) => (op === 'prepare' && n === 1 ? revoked() : undefined))
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'new', ready, retry())
        const path = join(folder(), (await readdir(folder()))[0]!)
        const original = await readFile(path, 'utf8')
        expect(JSON.parse(original).state).toBe('request_revoked')
        now += 86400000
        await seedStored('replacement')
        const opened = await loadAccount(s.fetch)
        const next = { ...paired, pairId: 2, epoch: 2 }
        await opened.grantDaemon(next, 'existing', ready, beginDaemonPairing(2))
        await opened.grantDaemon(target, 'new', ready)
        expect(s.ops).toEqual(['prepare'])
        expect(new Set(s.ids).size).toBe(1)
        expect((await readFile(path, 'utf8')) === original).toBe(true)
      })

      it('never replays a failed prepare from backfill, a duplicate or a queued task', async () => {
        const s = service((op, n) => {
          if (op === 'prepare' && n === 1) throw new Error('offline')
        })
        const account = await loadAccount(s.fetch)
        const queued = retry()
        const operation = retry()
        await account.grantDaemon(paired, 'new', ready, operation)
        await account.grantDaemon(target, 'existing', ready)
        await account.grantDaemon(paired, 'new', ready, operation)
        await account.grantDaemon(paired, 'new', ready, queued)
        expect(s.ops).toEqual(['prepare'])
        expect(
          (await account.grantDaemon({ ...paired, pairId: 2 }, 'new', ready, retry())).ok,
        ).toBe(true)
        expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
        expect(new Set(s.ids).size).toBe(1)
      })

      it.each(['device_limit', 'device_conflict', 'other'])(
        'stops at %s and lets a new operation check capacity under the same request',
        async (error) => {
          const s = service((op, n) =>
            op === 'prepare' && n === 1
              ? json({ error, reason: error === 'other' ? 'request_revoked' : undefined }, 409)
              : undefined,
          )
          const account = await loadAccount(s.fetch)
          const original = retry()
          const result = await account.grantDaemon(paired, 'new', ready, original)
          expect(!result.ok && result.reason).toBe(error === 'device_limit' ? error : 'conflict')
          now += 86400000
          const restarted = await loadAccount(s.fetch)
          const renamed = { ...paired, clientInfo: { ...paired.clientInfo, name: 'renamed' } }
          await restarted.grantDaemon(renamed, 'existing', ready)
          await restarted.grantDaemon(paired, 'new', ready, original)
          expect(s.ops).toEqual(['prepare'])
          const fresh = retry()
          expect((await restarted.grantDaemon(renamed, 'existing', ready, fresh)).ok).toBe(true)
          await restarted.grantDaemon(paired, 'new', ready, fresh)
          expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
          expect(new Set(s.ids).size).toBe(1)
          expect(s.valid()).toBe(true)
        },
      )

      it.each(['conflict', 'revoked'] as const)(
        'preserves the original id after a lost prepare and %s',
        async (reason) => {
          const s = service((op, n) => {
            if (op !== 'prepare') return
            if (n === 1) throw new Error('reply lost')
            if (n === 2)
              return reason === 'revoked' ? revoked() : json({ error: 'device_conflict' }, 409)
          })
          const account = await loadAccount(s.fetch)
          const first = await account.grantDaemon(paired, 'new', ready, retry())
          expect(!first.ok && first.reason).toBe('network')
          expect(s.ops).toEqual(['prepare'])
          const second = await account.grantDaemon(paired, 'existing', ready, retry())
          expect(!second.ok && second.reason).toBe(
            reason === 'revoked' ? 'request_revoked' : 'conflict',
          )
          expect(new Set(s.ids).size).toBe(1)
          now += 301000
          await account.grantDaemon(paired, 'new', ready)
          expect(s.ops).toEqual(['prepare', 'prepare'])
          const last = await account.grantDaemon(paired, 'new', ready, retry())
          expect(last.ok).toBe(reason !== 'revoked')
          expect(s.ops).toEqual(
            reason === 'revoked'
              ? ['prepare', 'prepare']
              : ['prepare', 'prepare', 'prepare', 'deliver'],
          )
          expect(new Set(s.ids).size).toBe(1)
          expect(s.valid()).toBe(true)
        },
      )

      it('keeps an uncertain delivery on its original id through repeated post-expiry conflicts', async () => {
        const s = service((op, n) => {
          if (op === 'deliver') throw new Error('reply lost')
          if (n > 1) return json({ error: 'device_conflict' }, 409)
        })
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'new', ready, retry())
        for (let i = 0; i < 4; i++) {
          now += 600000
          await account.grantDaemon(paired, 'existing', ready)
          expect(s.ids.length).toBe(i + 1)
          await account.grantDaemon(paired, 'new', ready, retry())
        }
        expect(s.ops).toEqual(['prepare', 'deliver', 'prepare', 'prepare', 'prepare', 'prepare'])
        expect(new Set(s.ids).size).toBe(1)
      })

      it('refuses a copied retry and cannot spend the original on backfill', async () => {
        const s = service((op, n) =>
          op === 'prepare' && n === 1 ? json({ error: 'device_limit' }, 409) : undefined,
        )
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(target, 'existing', ready)
        const input = retry()
        await account.grantDaemon(paired, 'new', ready, { ...input })
        await account.grantDaemon(target, 'existing', ready, input)
        await account.grantDaemon(paired, 'new', ready, input)
        expect(s.ops).toEqual([])
        await account.grantDaemon(paired, 'new', ready, retry())
        expect(s.ops).toEqual(['prepare'])
      })

      it('does not promote a pairing already queued when the authenticated refusal arrives', async () => {
        const started = deferred()
        const response = deferred<Response>()
        const s = service((op, n) => {
          if (op === 'prepare' && n === 1) {
            started.resolve()
            return response.promise
          }
        })
        const account = await loadAccount(s.fetch)
        const old = retry()
        const running = account.grantDaemon(paired, 'existing', ready, old)
        await started.promise
        const queued = retry()
        response.resolve(json({ error: 'device_conflict' }, 409))
        const result = await running
        expect(!result.ok && result.reason).toBe('conflict')
        await account.grantDaemon(paired, 'new', ready, old)
        await account.grantDaemon(paired, 'new', ready, queued)
        await account.grantDaemon(paired, 'new', ready)
        expect(s.ops).toEqual(['prepare'])
        const fresh = retry()
        expect((await account.grantDaemon(paired, 'existing', ready, fresh)).ok).toBe(true)
        await account.grantDaemon(paired, 'new', ready, fresh)
        expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
        expect(new Set(s.ids).size).toBe(1)
        expect(s.valid()).toBe(true)
      })

      it.each(['lost', 'rejected', 'unconfirmed', 'discarded'])(
        'holds a %s handoff until a new action with the original id',
        async (cause) => {
          const s = service((op, n) => {
            if (op !== 'deliver' || n !== 1 || cause === 'discarded') return
            if (cause === 'lost') throw new Error('lost response')
            if (cause === 'rejected') return revoked()
            return json({})
          })
          const account = await loadAccount(s.fetch)
          const live = async () => cause !== 'discarded' || !s.ops.length
          expect((await account.grantDaemon(paired, 'new', live, retry())).ok).toBe(false)
          now += 86400000
          await account.grantDaemon(paired, 'existing', ready)
          expect(s.ops).toEqual(['prepare', cause === 'discarded' ? 'discard' : 'deliver'])
          const next = await account.grantDaemon(paired, 'new', ready, retry())
          expect(new Set(s.ids).size).toBe(1)
          expect(next.ok).toBe(true)
          expect(s.ops).toEqual([
            'prepare',
            cause === 'discarded' ? 'discard' : 'deliver',
            'prepare',
            'deliver',
          ])
        },
      )

      it('does not rearm background retries if a manual quota check loses its response', async () => {
        const s = service((op, n) => {
          if (op !== 'prepare') return
          if (n === 1) return json({ error: 'device_limit' }, 409)
          if (n === 2) throw new Error('lost response')
        })
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'existing', ready, retry())
        await account.grantDaemon(paired, 'new', ready, retry())
        await account.grantDaemon(paired, 'existing', ready)
        expect(s.ops).toEqual(['prepare', 'prepare'])
        expect((await account.grantDaemon(paired, 'existing', ready, retry())).ok).toBe(true)
        expect(new Set(s.ids).size).toBe(1)
      })

      it('requires a live probe and consumes cancelled retries', async () => {
        const s = service((op, n) =>
          op === 'prepare' && n === 1 ? json({ error: 'device_conflict' }, 409) : undefined,
        )
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'new', async () => !s.ops.length, retry())
        const cancelled = retry()
        await account.grantDaemon(paired, 'existing', async () => false, cancelled)
        await account.grantDaemon(paired, 'new', ready, cancelled)
        await account.grantDaemon(paired, 'existing', ready, beginDaemonPairing(paired.epoch + 1))
        expect(s.ops).toEqual(['prepare'])
        expect((await account.grantDaemon(paired, 'new', ready, retry())).ok).toBe(true)
        expect(new Set(s.ids).size).toBe(1)
      })

      it('isolates the refusal by site, account and verified key across a switch', async () => {
        const s = service((op) => (op === 'prepare' ? revoked() : undefined))
        const first = await loadAccount(s.fetch)
        await first.grantDaemon(paired, 'new', ready, retry())
        const key = { ...paired, publicKey: Buffer.alloc(32, 9).toString('base64') }
        await first.grantDaemon(key, 'existing', ready, retry())
        const second = await loadAccount(s.fetch, {
          api: new AccountApi('https://other.invalid', s.fetch, () => now),
        })
        await second.grantDaemon(paired, 'new', ready, retry())
        await writeAccount(file, {
          profile: { ...reservation.account, id: 'acct-2', name: null, avatarUrl: null },
          subscription: 'none',
          token: 'other',
          encrypted: false,
          plainText: true,
        })
        await first.reload()
        await first.grantDaemon(paired, 'new', ready, retry())
        expect(s.ops).toEqual(['prepare', 'prepare', 'prepare', 'prepare'])
        expect(new Set(s.ids).size).toBe(4)
        await seedStored()
        await first.reload()
        await first.grantDaemon({ ...paired, epoch: paired.epoch + 1 }, 'existing', ready)
        expect(s.ops).toHaveLength(4)
      })

      it('retains a revocation received during a login change', async () => {
        const s = service(async (op, n) => {
          if (op === 'prepare' && n === 1) {
            await seedStored('replacement')
            await account.reload()
            return revoked()
          }
        })
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'new', ready, retry())
        await account.grantDaemon(paired, 'existing', ready)
        expect(s.ops).toEqual(['prepare'])
        const next = { ...paired, epoch: paired.epoch + 1 }
        expect(
          (await account.grantDaemon(next, 'new', ready, beginDaemonPairing(next.epoch))).ok,
        ).toBe(false)
        expect(s.ops).toEqual(['prepare'])
        expect(new Set(s.ids).size).toBe(1)
      })

      it.each(['held', 'conflict', 'request_revoked', 'retry'])(
        'never reuses undated legacy %s records at the retry limit',
        async (state) => {
          const s = service((op, n) =>
            op === 'prepare' && n === 1 ? json({ error: 'device_limit' }, 409) : undefined,
          )
          const account = await loadAccount(s.fetch)
          await account.grantDaemon(paired, 'new', ready, retry())
          const path = join(folder(), (await readdir(folder()))[0]!)
          await writeFile(path, JSON.stringify({ id: s.ids[0], attempts: 3, state }))
          await account.grantDaemon(paired, 'new', ready)
          expect(s.ops).toEqual(['prepare'])
          expect((await account.grantDaemon(paired, 'existing', ready, retry())).ok).toBe(false)
          expect(s.ops).toEqual(['prepare'])
          expect(new Set(s.ids).size).toBe(1)
        },
      )

      it.each(['hold', 'refusal'])(
        'requires a fresh same-id check when persisting the %s fails',
        async (phase) => {
          let target = ''
          let unblock: () => void = () => {}
          const s = service(async (op, n) => {
            if (op !== 'prepare' || n !== 1) return
            const name = (await readdir(folder())).find((entry) => entry.endsWith('.json'))!
            target = join(folder(), name)
            if (phase === 'refusal') unblock = blockFileWrites(target)
            return phase === 'refusal' ? revoked() : json({ error: 'device_limit' }, 409)
          })
          const account = await loadAccount(s.fetch)
          await account.grantDaemon(paired, 'new', ready, retry())
          if (phase === 'hold') unblock = blockFileWrites(target)
          const failed = retry()
          await account.grantDaemon(paired, 'new', ready, failed)
          unblock()
          await account.grantDaemon(paired, 'existing', ready, failed)
          await account.grantDaemon(paired, 'existing', ready)
          expect(s.ops).toEqual(['prepare'])
          const restarted = await loadAccount(s.fetch)
          expect((await restarted.grantDaemon(paired, 'existing', ready, retry())).ok).toBe(true)
          expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
          expect(new Set(s.ids).size).toBe(1)
        },
      )

      it('serializes competing retries and rejects malformed pending data', async () => {
        const s = service((op, n) =>
          op === 'prepare' && n === 1 ? json({ error: 'device_conflict' }, 409) : undefined,
        )
        const account = await loadAccount(s.fetch)
        await account.grantDaemon(paired, 'existing', ready, retry())
        const answers = await Promise.all(
          [retry(), retry()].map((proof) => account.grantDaemon(paired, 'new', ready, proof)),
        )
        expect(answers.filter((answer) => answer.ok)).toHaveLength(1)
        const path = join(folder(), (await readdir(folder()))[0]!)
        await writeFile(path, JSON.stringify({ id: s.ids[1], attempts: 1, state: 'unexpected' }))
        await account.grantDaemon(paired, 'new', ready, retry())
        expect(s.ops).toEqual(['prepare', 'prepare', 'deliver'])
        expect(new Set(s.ids).size).toBe(1)
      })
    })

    it('permits only one concurrent attempt per target', async () => {
      const s = service()
      const account = await loadAccount(s.fetch)
      const replies = await Promise.all([
        account.grantDaemon(paired, 'new', ready, retry()),
        account.grantDaemon(paired, 'existing', ready, retry()),
      ])
      expect(replies.filter((reply) => reply.ok)).toHaveLength(1)
      expect(s.ops).toEqual(['prepare', 'deliver'])
    })
  })

  it('keeps saved credentials intact and surfaces keychain refreshProblem on transient decryption failure', async () => {
    let locked = true
    const flakyCipher: IdentityCipher = {
      available: async () => true,
      encrypt: async (text) => Buffer.from(`enc:${text}`, 'utf8'),
      decrypt: async (encrypted) => {
        if (locked) throw new Error('Keychain is locked')
        const decoded = encrypted.toString('utf8')
        if (!decoded.startsWith('enc:')) throw new Error('Invalid ciphertext')
        return { result: decoded.slice(4), shouldReEncrypt: false }
      },
      plainText: () => false,
    }

    await writeAccount(file, {
      profile: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
      subscription: 'active',
      token: Buffer.from('enc:refresh-1', 'utf8').toString('base64'),
      encrypted: true,
      plainText: false,
    })

    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 43_200 })
      }
      return json({
        account: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
        subscription: { status: 'active' },
      })
    })

    const account = await loadAccount(fetchMock, { cipher: flakyCipher })

    // 1. Keychain locked: must NOT delete account.json or flip to signed-out.
    expect(await account.currentToken()).toBeNull()
    expect(account.status()).toMatchObject({
      state: 'signed-in',
      refreshProblem: 'keychain',
    })
    expect(await readAccount(file, () => {})).not.toBeNull()

    // 2. Once keychain unlocks, refresh recovers cleanly and clears refreshProblem.
    locked = false
    const recovered = await account.currentToken()
    expect(recovered?.token).toBe('access-2')
    const status = account.status()
    expect(status.state).toBe('signed-in')
    if (status.state === 'signed-in') {
      expect(status.refreshProblem).toBeUndefined()
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not delete saved credentials when /api/v1/me returns 401 invalid_token', async () => {
    let refreshCalls = 0
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/oauth/token') {
        refreshCalls++
        return json({
          access_token: `access-${refreshCalls + 1}`,
          refresh_token: `refresh-${refreshCalls + 1}`,
          expires_in: 43_200,
        })
      }
      return json({ error: 'invalid_token', message: 'Access token rejected' }, 401)
    })

    const account = await loadAccount(fetchMock)
    const status = await account.check()

    expect(status.state).toBe('signed-in')
    expect(await readAccount(file, () => {})).not.toBeNull()
    expect(refreshCalls).toBe(2)
  })

  it('retains the rotated token pair in memory on write failure and never reuses the consumed token past the grace window (#8095)', async () => {
    let writeAttempts = 0
    let failWrites = true
    const sentTokens: string[] = []
    const usedTokens = new Set<string>()
    let seq = 1

    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      sentTokens.push(token)
      if (usedTokens.has(token)) {
        return json(
          {
            error: 'invalid_grant',
            error_description:
              'A refresh token was used twice, so this client was signed out to protect the account.',
            reason: 'refresh_token_reused',
          },
          400,
        )
      }
      usedTokens.add(token)
      seq++
      return json({
        access_token: `access-${seq}`,
        refresh_token: `refresh-${seq}`,
        expires_in: 300,
      })
    })

    const account = await loadAccount(fetchMock, {
      refreshCooldownMs: [],
      persistRetryDelaysMs: [0, 0],
      pendingPersistRetryDelaysMs: [],
      writeAccount: async (path, stored) => {
        writeAttempts++
        if (failWrites) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        await writeAccount(path, stored)
      },
    })

    // First refresh rotates refresh-1 -> refresh-2 on the server, then fails all 3 local writes.
    // The rotated token pair must stay active in memory so API calls succeed and refresh-1 is
    // never sent again.
    const first = await account.currentToken()
    expect(first?.token).toBe('access-2')
    expect(writeAttempts).toBe(3)
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // Advance past both the 120s server reuse grace window and access-2 expiry while writes are
    // still failing, then trigger a second refresh: it must send refresh-2 (not refresh-1).
    now += 400_000
    const second = await account.currentToken()
    expect(second?.token).toBe('access-3')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-2'])
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // Once disk writes recover, a cached currentToken() call flushes refresh-3 to account.json
    // without issuing an extra refresh request.
    failWrites = false
    const third = await account.currentToken()
    expect(third?.token).toBe('access-3')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-2'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')

    // Advance past access-3 expiry and verify subsequent rotation continues smoothly from refresh-3.
    now += 400_000
    const fourth = await account.currentToken()
    expect(fourth?.token).toBe('access-4')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-2', 'refresh-3'])
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-4')
  })

  it('retries flushing an unpersisted rotated token in the background and on shutdown flush() (#8095)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    let failWrites = true
    let writeAttempts = 0
    const firstBackgroundRetry = deferred<void>()
    const secondBackgroundWriteDone = deferred<void>()
    const usedTokens = new Set<string>()
    let seq = 1
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      if (usedTokens.has(token)) {
        return json({ error: 'invalid_grant', reason: 'refresh_token_reused' }, 400)
      }
      usedTokens.add(token)
      seq++
      return json({
        access_token: `access-${seq}`,
        refresh_token: `refresh-${seq}`,
        expires_in: 43_200,
      })
    })

    // 1. Background retry timer flushes refresh-2 once transient write errors clear.
    const apiWithFakeClock = new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now())
    const account = await loadAccount(fetchMock, {
      api: apiWithFakeClock,
      now: () => Date.now(),
      persistRetryDelaysMs: [0, 0],
      pendingPersistRetryDelaysMs: [1_000, 5_000],
      writeAccount: async (path, stored) => {
        writeAttempts++
        if (failWrites) {
          if (writeAttempts === 4) firstBackgroundRetry.resolve()
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        }
        await writeAccount(path, stored)
        if (stored.token === 'refresh-2') secondBackgroundWriteDone.resolve()
      },
    })

    expect((await account.currentToken())?.token).toBe('access-2')
    expect(writeAttempts).toBe(3)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // First background retry at +1s still fails and schedules the next retry at +5s.
    vi.advanceTimersByTime(1_000)
    await firstBackgroundRetry.promise
    // The live lock also owns a heartbeat timer. Wait for its release before counting retry timers.
    await account['flushingPendingPersist']
    // Wait until the failed background flush releases the lock and schedules the +5s timer.
    while (vi.getTimerCount() === 0) {
      await readAccount(file, () => {})
    }
    expect(vi.getTimerCount()).toBe(1)
    expect(writeAttempts).toBe(4)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // Second retry at +5s succeeds after writes recover, without issuing another refresh request.
    failWrites = false
    vi.advanceTimersByTime(5_000)
    await secondBackgroundWriteDone.promise
    await account['flushingPendingPersist']
    expect(writeAttempts).toBe(5)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 2. Shutdown stop() + flush() persists a pending rotated token so restart past 120s stays signed in.
    failWrites = true
    vi.advanceTimersByTime(44_000_000)
    expect((await account.currentToken())?.token).toBe('access-3')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')

    failWrites = false
    account.stop()
    await account.flush(5_000)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')

    // Simulate restarting the app after the 120s reuse grace window.
    vi.advanceTimersByTime(200_000)
    const restarted = await loadAccount(fetchMock, {
      api: apiWithFakeClock,
      now: () => Date.now(),
    })
    expect((await restarted.currentToken())?.token).toBe('access-4')
    expect(restarted.status().state).toBe('signed-in')
    expect([...usedTokens]).toEqual(['refresh-1', 'refresh-2', 'refresh-3'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-4')
  })

  it('respects cross-process disk updates, external sign-outs, and reload() while a rotated token is pending (#8095)', async () => {
    let failWrites = true
    const sentTokens: string[] = []
    let seq = 1
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      sentTokens.push(token)
      seq++
      return json({
        access_token: `access-${seq}`,
        refresh_token: `refresh-${seq}`,
        expires_in: 300,
      })
    })

    // 1. reload() must not revert to pre-rotation refresh-1 when disk still holds refresh-1.
    const account = await loadAccount(fetchMock, {
      persistRetryDelaysMs: [0],
      pendingPersistRetryDelaysMs: [],
      writeAccount: async (path, stored) => {
        if (failWrites) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        await writeAccount(path, stored)
      },
    })
    expect((await account.currentToken())?.token).toBe('access-2')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    await account.reload()
    expect(account.status().state).toBe('signed-in')
    expect((await account.currentToken())?.token).toBe('access-2')
    expect(sentTokens).toEqual(['refresh-1'])

    // 2. Another process writes a newer token (refresh-9) for the same account while writes were
    // failing: flushing must NOT overwrite refresh-9 with older refresh-2, and the next refresh
    // must use refresh-9.
    await seedStored('refresh-9')
    failWrites = false
    expect((await account.currentToken())?.token).toBe('access-2')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-9')

    now += 400_000
    expect((await account.currentToken())?.token).toBe('access-3')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-9'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')

    // 3. Another process signs out (deletes account.json) while a rotated token is pending:
    // flush() must NOT resurrect the removed file.
    failWrites = true
    now += 400_000
    expect((await account.currentToken())?.token).toBe('access-4')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')

    await rm(file, { force: true })
    failWrites = false
    await account.flush(5_000)
    expect(await readAccount(file, () => {})).toBeNull()

    // 4. Another process signs in as a different account while a rotated token is pending:
    // flush() must NOT clobber the other account on disk.
    await seedStored('refresh-10')
    failWrites = true
    const accountOther = await loadAccount(fetchMock, {
      persistRetryDelaysMs: [0],
      pendingPersistRetryDelaysMs: [],
      writeAccount: async (path, stored) => {
        if (failWrites) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        await writeAccount(path, stored)
      },
    })
    expect((await accountOther.currentToken())?.token).toBe('access-5')
    await writeAccount(file, {
      profile: { id: 'acct-2', email: 'other@example.com', name: 'Other', avatarUrl: null },
      subscription: 'active',
      token: 'refresh-other',
      encrypted: false,
      plainText: true,
    })
    failWrites = false
    await accountOther.flush(5_000)
    const onDisk = await readAccount(file, () => {})
    expect(onDisk?.profile.id).toBe('acct-2')
    expect(onDisk?.token).toBe('refresh-other')
  })

  it('protects rotations across a transient keyring failure and revokes the latest token (#8095)', async () => {
    let failEncrypt = true
    const sentTokens: string[] = []
    const revokedTokens: string[] = []
    let seq = 1

    const flakyCipher: IdentityCipher = {
      available: async () => true,
      encrypt: async (text) => {
        if (failEncrypt) throw new Error('Keychain locked')
        return Buffer.from(`enc:${text}`, 'utf8')
      },
      decrypt: async (encrypted) => {
        const decoded = encrypted.toString('utf8')
        if (!decoded.startsWith('enc:')) throw new Error('Invalid ciphertext')
        return { result: decoded.slice(4), shouldReEncrypt: false }
      },
      plainText: () => false,
    }

    await writeAccount(file, {
      profile: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
      subscription: 'active',
      token: Buffer.from('enc:refresh-1', 'utf8').toString('base64'),
      encrypted: true,
      plainText: false,
    })

    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      const path = new URL(url).pathname
      const params = new URLSearchParams(String(init.body))
      if (path === '/api/oauth/token') {
        sentTokens.push(params.get('refresh_token') ?? '')
        seq++
        failEncrypt = seq !== 3
        return json({
          access_token: `access-${seq}`,
          refresh_token: `refresh-${seq}`,
          expires_in: 300,
        })
      }
      if (path === '/api/oauth/revoke') {
        revokedTokens.push(params.get('token') ?? '')
        return new Response(null, { status: 200 })
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock, {
      cipher: flakyCipher,
      persistRetryDelaysMs: [0],
      pendingPersistRetryDelaysMs: [],
    })

    // A locked keyring blocks rotation before the old token is spent.
    expect(await account.currentToken()).toBeNull()
    expect(sentTokens).toEqual([])
    failEncrypt = false
    // If the keyring locks during the request, the prepared envelope still protects the new token.
    expect((await account.currentToken())?.token).toBe('access-2')
    const diskAfterFail = await readAccount(file, () => {})
    expect(diskAfterFail?.encrypted).toBe(true)
    expect(diskAfterFail?.plainText).toBe(false)
    failEncrypt = false
    expect(await openToken(diskAfterFail!, flakyCipher)).toBe('refresh-2')
    now += 400_000
    expect((await account.currentToken())?.token).toBe('access-3')
    expect(sentTokens).toEqual(['refresh-1', 'refresh-2'])

    // Once encryption recovers, flush() seals and writes encrypted refresh-3 to disk.
    failEncrypt = false
    await account.flush(5_000)
    const diskAfterFlush = await readAccount(file, () => {})
    expect(diskAfterFlush?.encrypted).toBe(true)
    expect(diskAfterFlush?.token).toBe(Buffer.from('enc:refresh-3', 'utf8').toString('base64'))

    // A later mid-request lock must still allow revoking the newest token.
    now += 400_000
    expect((await account.currentToken())?.token).toBe('access-4')
    await account.signOut()
    expect(revokedTokens).toEqual(['refresh-4'])
  })

  it('waits for an in-flight refresh and disk write in flush() even after stop()', async () => {
    const refreshGate = deferred<Response>()
    const refreshStarted = deferred<void>()
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        refreshStarted.resolve()
        return refreshGate.promise
      }
      return new Response(null, { status: 200 })
    })

    const account = await loadAccount(fetchMock)
    const pendingRefresh = account.currentToken()
    await refreshStarted.promise

    account.stop()
    let flushed = false
    const flushPromise = account.flush(5_000).then(() => {
      flushed = true
    })
    await Promise.resolve()
    expect(flushed).toBe(false)

    refreshGate.resolve(
      json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 43_200 }),
    )
    await flushPromise
    await pendingRefresh
    expect(flushed).toBe(true)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('waits past 3s in default flush() for an in-flight refresh and persists the rotated token before relaunch (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const usedTokens = new Set<string>()
    let seq = 1
    let delayFirstResponse = true
    const firstRefreshStarted = deferred<void>()
    const firstRefreshGate = deferred<Response>()

    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      const token = new URLSearchParams(String(init.body)).get('refresh_token') ?? ''
      if (usedTokens.has(token)) {
        return json({ error: 'invalid_grant', reason: 'refresh_token_reused' }, 400)
      }
      // Server records rotation immediately, even if the proxy delays the HTTP response.
      usedTokens.add(token)
      seq++
      const response = json({
        access_token: `access-${seq}`,
        refresh_token: `refresh-${seq}`,
        expires_in: 43_200,
      })
      if (delayFirstResponse) {
        delayFirstResponse = false
        firstRefreshStarted.resolve()
        // Deliver the response 8s later (well past the 3s local flush bound, within 30s refresh timeout).
        setTimeout(() => firstRefreshGate.resolve(response), 8_000)
        return firstRefreshGate.promise
      }
      return response
    })

    const api = new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now())
    let writeAttempts = 0
    const account = await loadAccount(fetchMock, {
      api,
      now: () => Date.now(),
      persistRetryDelaysMs: [0],
      pendingPersistRetryDelaysMs: [],
      writeAccount: async (path, stored) => {
        writeAttempts++
        // Fail the in-refresh write retries once so flush() also proves it drains pendingPersist.
        if (writeAttempts <= 2) {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        }
        await writeAccount(path, stored)
      },
    })

    const pendingRefresh = account.currentToken()
    await firstRefreshStarted.promise

    // User quits 1s into the slow refresh exchange.
    await vi.advanceTimersByTimeAsync(1_000)
    account.stop()
    let flushed = false
    const flushPromise = account.flush().then(() => {
      flushed = true
    })

    // Passing the old 3s shutdown timeout must NOT abandon the active refresh.
    await vi.advanceTimersByTimeAsync(DEFAULT_FLUSH_TIMEOUT_MS + 1_000)
    expect(flushed).toBe(false)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')

    // At 8s total (3s more), the response arrives and flush() persists refresh-2 before resolving.
    await vi.advanceTimersByTimeAsync(3_000)
    await flushPromise
    expect((await pendingRefresh)?.token).toBe('access-2')
    expect(flushed).toBe(true)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')

    // Relaunching after the server's 120s reuse grace window presents refresh-2 and stays signed in.
    await vi.advanceTimersByTimeAsync(200_000)
    const restarted = await loadAccount(fetchMock, {
      api,
      now: () => Date.now(),
    })
    expect((await restarted.currentToken())?.token).toBe('access-3')
    expect(restarted.status().state).toBe('signed-in')
    expect([...usedTokens]).toEqual(['refresh-1', 'refresh-2'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')
  })

  it('resolves idle shutdown flush() immediately without waiting and refuses new refreshes after stop() (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const fetchMock = vi.fn<AccountFetch>(async () => {
      throw new Error('Unexpected network call during idle shutdown')
    })

    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now()),
      now: () => Date.now(),
    })

    account.stop()
    await account.flush()

    expect(Date.now()).toBe(1_700_000_000_000)
    expect(vi.getTimerCount()).toBe(0)
    expect(await account.currentToken()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.status().state).toBe('signed-in')
  })

  it('keeps the short default flush() bound for stuck persistence when no refresh is in flight (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    let hangWrites = false
    const writeGate = deferred<void>()
    const writeStarted = deferred<void>()
    const fetchMock = vi.fn<AccountFetch>(async () =>
      json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 43_200 }),
    )

    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now()),
      now: () => Date.now(),
      persistRetryDelaysMs: [0],
      pendingPersistRetryDelaysMs: [],
      writeAccount: async (path, stored) => {
        if (hangWrites) {
          writeStarted.resolve()
          await writeGate.promise
          return
        }
        if (stored.token === 'refresh-2') {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        }
        await writeAccount(path, stored)
      },
    })

    // Finish the refresh first with a failed write so pendingPersist exists while no refresh runs.
    expect((await account.currentToken())?.token).toBe('access-2')
    hangWrites = true

    account.stop()
    let flushed = false
    const flushPromise = account.flush().then(() => {
      flushed = true
    })
    await writeStarted.promise

    await vi.advanceTimersByTimeAsync(DEFAULT_FLUSH_TIMEOUT_MS - 1)
    expect(flushed).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await flushPromise
    expect(flushed).toBe(true)

    // Release the hung write cleanly before afterEach removes the temp directory.
    writeGate.resolve()
    await account.flush(0)
  })

  it('bounds a hanging in-flight refresh in default flush() to its remaining refresh timeout plus persist margin (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const refreshStarted = deferred<void>()
    const refreshGate = deferred<Response>()
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      refreshStarted.resolve()
      return refreshGate.promise
    })

    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now()),
      now: () => Date.now(),
    })

    const pendingRefresh = account.currentToken()
    await refreshStarted.promise

    // 5s elapse before shutdown; remaining refresh budget is (30s - 5s) + 3s persist margin = 28s.
    await vi.advanceTimersByTimeAsync(5_000)
    account.stop()
    let flushed = false
    const flushPromise = account.flush().then(() => {
      flushed = true
    })

    const expectedBudgetMs = REFRESH_TIMEOUT_MS - 5_000 + DEFAULT_FLUSH_TIMEOUT_MS
    await vi.advanceTimersByTimeAsync(expectedBudgetMs - 1)
    expect(flushed).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await flushPromise
    expect(flushed).toBe(true)

    // Cleanly reject the still-pending mock fetch before afterEach tears down the temp folder.
    refreshGate.reject(new Error('test cleanup'))
    expect(await pendingRefresh).toBeNull()
  })

  it('computes default flush() remaining budget from the active retry attempt rather than the first failed attempt (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    let attempts = 0
    const firstAttemptStarted = deferred<void>()
    const secondAttemptStarted = deferred<void>()
    const secondAttemptGate = deferred<Response>()
    const fetchMock = vi.fn<AccountFetch>(async (url) => {
      expect(new URL(url).pathname).toBe('/api/oauth/token')
      attempts++
      if (attempts === 1) {
        firstAttemptStarted.resolve()
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(json({ error: 'temporarily_unavailable' }, 503)), 10_000)
        })
      }
      secondAttemptStarted.resolve()
      return secondAttemptGate.promise
    })

    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now()),
      now: () => Date.now(),
      refreshRetryDelaysMs: [2_000],
    })

    const pendingRefresh = account.currentToken()
    await firstAttemptStarted.promise
    // Attempt 1 fails at 10s; backoff waits 2s; attempt 2 starts at 12s.
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(2_000)
    await secondAttemptStarted.promise

    // Quit at 15s (3s into attempt 2): budget must cover attempt 2's full 30s timeout (until 42s + 3s).
    await vi.advanceTimersByTimeAsync(3_000)
    account.stop()
    let flushed = false
    const flushPromise = account.flush().then(() => {
      flushed = true
    })

    // At 35s total (20s into attempt 2, past 33s from attempt 1), flush() must still be waiting.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(flushed).toBe(false)

    secondAttemptGate.resolve(
      json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 43_200 }),
    )
    await flushPromise
    expect((await pendingRefresh)?.token).toBe('access-2')
    expect(flushed).toBe(true)
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('does not dispatch a new HTTP refresh when stop() arrives before the network request starts (#8137)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const decryptStarted = deferred<void>()
    const decryptGate = deferred<string>()
    const slowCipher: IdentityCipher = {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text, 'utf8'),
      decrypt: async () => {
        decryptStarted.resolve()
        return { result: await decryptGate.promise, shouldReEncrypt: false }
      },
      plainText: () => false,
    }
    await writeAccount(file, {
      profile: { id: 'acct-1', email: 'me@example.com', name: 'Me', avatarUrl: null },
      subscription: 'active',
      token: Buffer.from('refresh-1', 'utf8').toString('base64'),
      encrypted: true,
      plainText: false,
    })

    const fetchMock = vi.fn<AccountFetch>(async () => {
      throw new Error('Refresh HTTP call must not start after stop()')
    })

    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => Date.now()),
      cipher: slowCipher,
      now: () => Date.now(),
    })

    const pendingRefresh = account.currentToken()
    await decryptStarted.promise

    // Stop while decrypting the local token, before /api/oauth/token is ever sent.
    account.stop()
    let flushed = false
    const flushPromise = account.flush().then(() => {
      flushed = true
    })

    // Since no HTTP refresh started, a hung decrypt still honors the short 3s default bound.
    await vi.advanceTimersByTimeAsync(DEFAULT_FLUSH_TIMEOUT_MS - 1)
    expect(flushed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await flushPromise
    expect(flushed).toBe(true)

    // Once decrypt eventually resolves, refresh aborts cleanly without sending an HTTP request.
    decryptGate.resolve('refresh-1')
    expect(await pendingRefresh).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.status().state).toBe('signed-in')
  })

  it('persists and restores the last passive sign-out reason across restarts and clears it on sign-in or manual sign-out', async () => {
    const reasonChanges: Array<string | null> = []
    const fetchMock = vi.fn<AccountFetch>(async () =>
      json(
        {
          error: 'invalid_grant',
          error_description: 'Used twice.',
          reason: 'refresh_token_reused',
        },
        400,
      ),
    )

    const account = await loadAccount(fetchMock, {
      onSignedOutReasonChanged: (reason) => reasonChanges.push(reason),
    })

    expect(await account.currentToken()).toBeNull()
    expect(account.status()).toMatchObject({ state: 'signed-out', reason: 'reused' })
    expect(reasonChanges).toEqual(['reused'])

    // Simulate restarting the app with the persisted reason and no account.json on disk.
    const restarted = await Account.load({
      file,
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => now),
      cipher: plainCipher,
      clientInfo: async () => ({
        kind: 'desktop',
        name: 'MacBook',
        os: 'macOS',
        arch: 'arm64',
        version: '0.1.0',
      }),
      locale: () => 'en',
      openBrowser: async () => {},
      bringToFront: () => {},
      avatar: async () => null,
      failureText: () => 'Sign-in failed',
      cloud: () => true,
      changed: () => {},
      log: silent,
      now: () => now,
      initialSignedOutReason: 'reused',
      onSignedOutReasonChanged: (reason) => reasonChanges.push(reason),
    })

    expect(restarted.status()).toMatchObject({ state: 'signed-out', reason: 'reused' })

    // Reloading a fresh sign-in clears the persisted sign-out reason.
    await seedStored('refresh-new')
    await restarted.reload()
    expect(restarted.status().state).toBe('signed-in')
    expect(reasonChanges).toEqual(['reused', null])
  })

  /** Signs in to a second account, `acct-2`, through a loopback that already has its code. */
  const secondSignIn = () => {
    const done = deferred<void>()
    const overrides: Partial<Parameters<typeof Account.load>[0]> = {
      bringToFront: () => done.resolve(),
      listenLoopback: async () => ({
        redirectUri: 'http://127.0.0.1:1/callback',
        result: Promise.resolve({ kind: 'code' as const, code: 'code-b' }),
        listening: false,
        closed: Promise.resolve(),
        answer: () => {},
        close: () => {},
      }),
    }
    const signIn = async (account: Account): Promise<void> => {
      await account.signIn()
      await done.promise
      expect(account.signedIn()?.id).toBe('acct-2')
    }
    return { overrides, signIn }
  }

  const meOf = (id: string, name: string): Response =>
    json({
      account: { id, email: `${id}@example.com`, name, avatarUrl: null },
      subscription: { status: 'active' },
    })

  it('signs out at once and drops a profile read that comes back meanwhile (#9009)', async () => {
    const me = deferred<Response>()
    const meSent = deferred<void>()
    const revoke = deferred<Response>()
    const revokeSent = deferred<void>()
    const account = await loadAccount(async (url) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        case '/api/v1/me':
          meSent.resolve()
          return me.promise
        case '/api/oauth/revoke':
          revokeSent.resolve()
          return revoke.promise
        default:
          return new Response(null, { status: 200 })
      }
    })

    const checking = account.check()
    await meSent.promise
    const signingOut = account.signOut()
    await revokeSent.promise
    me.resolve(meOf('acct-1', 'Renamed'))
    expect((await checking).state).toBe('signed-out')

    revoke.resolve(new Response(null, { status: 200 }))
    expect((await signingOut).state).toBe('signed-out')
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('keeps an account signed in while the sign-out of the previous one was still out (#9009)', async () => {
    const me = deferred<Response>()
    const meSent = deferred<void>()
    const revoke = deferred<Response>()
    const revokeSent = deferred<void>()
    const { overrides, signIn } = secondSignIn()
    const account = await loadAccount(async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          return String(init.body).includes('code-b')
            ? json({ access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600 })
            : json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        case '/api/v1/me':
          if (new Headers(init.headers).get('authorization') === 'Bearer access-b') {
            return meOf('acct-2', 'Second')
          }
          meSent.resolve()
          return me.promise
        case '/api/oauth/revoke':
          revokeSent.resolve()
          return revoke.promise
        default:
          return new Response(null, { status: 200 })
      }
    }, overrides)

    const checking = account.check()
    await meSent.promise
    const signingOut = account.signOut()
    await revokeSent.promise
    me.resolve(json({ error: 'account_disabled' }, 403))
    expect((await checking).state).toBe('signed-out')
    await signIn(account)

    revoke.resolve(new Response(null, { status: 200 }))
    expect(await signingOut).toMatchObject({ state: 'signed-in', account: { id: 'acct-2' } })
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-b')
  })

  it.each([
    ['success', () => meOf('acct-1', 'Late')],
    ['account_disabled', () => json({ error: 'account_disabled' }, 403)],
    ['proxy failure', () => new Error('net::ERR_PROXY_CONNECTION_FAILED')],
  ])('drops a late %s of the previous account check (#9010)', async (_name, late) => {
    const me = deferred<Response>()
    const meSent = deferred<void>()
    const { overrides, signIn } = secondSignIn()
    const account = await loadAccount(async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          return String(init.body).includes('code-b')
            ? json({ access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600 })
            : json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        case '/api/v1/me':
          if (new Headers(init.headers).get('authorization') === 'Bearer access-b') {
            return meOf('acct-2', 'Second')
          }
          meSent.resolve()
          return me.promise
        default:
          return new Response(null, { status: 200 })
      }
    }, overrides)

    const checking = account.check()
    await meSent.promise
    expect((await account.signOut()).state).toBe('signed-out')
    await signIn(account)
    const before = account.status()

    const answer = late()
    if (answer instanceof Error) me.reject(answer)
    else me.resolve(answer)
    expect(await checking).toEqual(before)
    expect(account.status()).toEqual(before)
    expect(before).not.toHaveProperty('refreshProblem')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-b')
  })

  it('drops a late refresh refusal of the previous account in every caller (#9010)', async () => {
    const me = deferred<Response>()
    const meSent = deferred<void>()
    const refresh = deferred<Response>()
    const refreshSent = deferred<void>()
    let refreshes = 0
    const { overrides, signIn } = secondSignIn()
    const account = await loadAccount(async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          if (String(init.body).includes('code-b')) {
            return json({ access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600 })
          }
          if (++refreshes === 1) {
            return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
          }
          refreshSent.resolve()
          return refresh.promise
        case '/api/v1/me':
          if (new Headers(init.headers).get('authorization') === 'Bearer access-b') {
            return meOf('acct-2', 'Second')
          }
          meSent.resolve()
          return me.promise
        default:
          return new Response(null, { status: 200 })
      }
    }, overrides)

    // The check ends the first sign-in while a refresh of its token is still out.
    const checking = account.check()
    await meSent.promise
    const token = account.currentToken('access-2')
    await refreshSent.promise
    const clients = account.clients().catch((error: unknown) => error)
    const report = account.submitReport({} as Parameters<Account['submitReport']>[0])
    me.resolve(json({ error: 'account_disabled' }, 403))
    expect((await checking).state).toBe('signed-out')
    await signIn(account)
    // The new account's own request does not wait for that refresh.
    const joined = account.currentToken()
    const before = account.status()

    expect((await joined)?.token).toBe('access-b')
    refresh.resolve(json({ error: 'invalid_grant' }, 400))
    expect(await token).toBeNull()
    expect(await clients).toBeInstanceOf(Error)
    expect((await report).ok).toBe(false)
    expect(account.status()).toEqual(before)
    expect((await account.currentToken())?.token).toBe('access-b')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-b')
  })

  const revokedGrant = (): Response =>
    json({ error: 'invalid_grant', reason: 'signed_out_from_account_page' }, 400)

  it('shows only signed out when the revocation makes requests still out fail (#9102)', async () => {
    const refresh = deferred<Response>()
    const refreshSent = deferred<void>()
    const revoke = deferred<Response>()
    const revoked: (string | null)[] = []
    const reasons: unknown[] = []
    const account = await loadAccount(
      async (url, init) => {
        switch (new URL(url).pathname) {
          case '/api/oauth/token':
            refreshSent.resolve()
            return refresh.promise
          case '/api/oauth/revoke':
            revoked.push(new URLSearchParams(String(init.body)).get('token'))
            return revoke.promise
          default:
            return new Response(null, { status: 200 })
        }
      },
      { onSignedOutReasonChanged: (reason) => reasons.push(reason) },
    )

    const requests = [account.check(), account.currentToken(), account.clients()].map((request) =>
      request.catch((error: unknown) => error),
    )
    await refreshSent.promise
    const signingOut = account.signOut()
    const signedOut = { state: 'signed-out', reason: null, failure: null }
    expect(account.status()).toEqual(signedOut)
    await vi.waitFor(() => expect(revoked).toEqual(['refresh-1']))

    refresh.resolve(revokedGrant())
    const [checked, token, clients] = await Promise.all(requests)
    expect(checked).toEqual(signedOut)
    expect(token).toBeNull()
    expect(clients).toBeInstanceOf(NotSignedIn)
    expect(await account.currentToken()).toBeNull()

    revoke.resolve(new Response(null, { status: 200 }))
    expect(await signingOut).toEqual(signedOut)
    expect(statuses).toEqual([signedOut])
    expect(reasons).toEqual([null])
    expect(await readAccount(file, () => {})).toBeNull()
  })

  it('is signed out, on disk too, while the revocation never answers (#9102)', async () => {
    const warnings: string[] = []
    const revoke = deferred<Response>()
    const revokeSent = deferred<void>()
    const account = await loadAccount(
      async (url) => {
        if (new URL(url).pathname !== '/api/oauth/revoke') throw new Error(`unexpected ${url}`)
        revokeSent.resolve()
        return revoke.promise
      },
      { log: { ...silent, warn: (message: string) => void warnings.push(message) } },
    )

    const signingOut = account.signOut()
    await revokeSent.promise
    await account.flush()
    expect(await readAccount(file, () => {})).toBeNull()
    await account.reload()
    expect(account.status()).toEqual({ state: 'signed-out', reason: null, failure: null })

    revoke.reject(new TypeError('fetch failed'))
    expect((await signingOut).state).toBe('signed-out')
    // It is asked once more, which fails too.
    expect(warnings).toHaveLength(2)
    for (const warning of warnings) {
      expect(warning).toContain('could not sign out at the account service')
      expect(warning).not.toContain('refresh-1')
    }
  })

  it.each([
    ['refused', revokedGrant],
    [
      'successful',
      () => json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }),
    ],
  ])('keeps a new sign-in from a late %s refresh of the last one (#9102)', async (kind, late) => {
    const refresh = deferred<Response>()
    const refreshSent = deferred<void>()
    const revoke = deferred<Response>()
    const revoked: (string | null)[] = []
    const { overrides, signIn } = secondSignIn()
    const account = await loadAccount(async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/oauth/token':
          if (String(init.body).includes('code-b')) {
            return json({ access_token: 'access-b', refresh_token: 'refresh-b', expires_in: 3600 })
          }
          refreshSent.resolve()
          return refresh.promise
        case '/api/v1/me':
          return meOf('acct-2', 'Second')
        case '/api/oauth/revoke':
          revoked.push(new URLSearchParams(String(init.body)).get('token'))
          return revoke.promise
        default:
          return new Response(null, { status: 200 })
      }
    }, overrides)

    const call = vi.fn(async (token: string) => token)
    const request = account.withAccessToken(call, () => false).catch((error: unknown) => error)
    await refreshSent.promise
    const signingOut = account.signOut()
    await signIn(account)
    expect((await account.currentToken())?.token).toBe('access-b')
    const before = account.status()

    refresh.resolve(late())
    expect(await request).toBeInstanceOf(NotSignedIn)
    expect(call).not.toHaveBeenCalled()
    revoke.resolve(new Response(null, { status: 200 }))
    expect(await signingOut).toEqual(before)
    expect(account.status()).toEqual(before)
    expect((await account.currentToken())?.token).toBe('access-b')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-b')
    // The token that refresh brought back is of an ended sign-in, so it is ended too.
    expect(revoked).toEqual(kind === 'successful' ? ['refresh-1', 'refresh-2'] : ['refresh-1'])
  })

  it('does not spend a token or replace an unreadable account file', async () => {
    const fetchMock = vi.fn<AccountFetch>()
    const account = await loadAccount(fetchMock)
    await writeFile(file, '{')
    expect(await account.currentToken()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe('{')
    expect(account.status().state).toBe('signed-in')
  })

  it('retains a rotation until the account file can be checked again', async () => {
    const previous = await readFile(file, 'utf8')
    const account = await loadAccount(
      async () => {
        await writeFile(file, '{')
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
      },
      { pendingPersistRetryDelaysMs: [] },
    )
    expect((await account.currentToken())?.token).toBe('access-2')
    await account.reload()
    expect(account.status().state).toBe('signed-in')
    await account.flush()
    expect(await readFile(file, 'utf8')).toBe('{')
    await writeFile(file, previous)
    await account.flush()
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-2')
  })

  it('waits past 35s for a live cross-process refresh lock and reloads rotated credentials after release (#12287)', async () => {
    const lockPath = `${file}.refresh.lock`
    const otherPid = process.pid + 40_000
    await mkdir(join(dir, 'remote'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: otherPid,
        owner: 'daemon-process',
        createdAt: now,
        updatedAt: now,
      }),
      'utf8',
    )

    const tokensSent: string[] = []
    const fetchMock = vi.fn<AccountFetch>(async (url, init) => {
      if (new URL(url).pathname === '/api/oauth/token') {
        const params = new URLSearchParams(String(init.body))
        tokensSent.push(params.get('refresh_token') ?? '')
        return json({ access_token: 'access-3', refresh_token: 'refresh-3', expires_in: 3600 })
      }
      return new Response(null, { status: 200 })
    })

    const isPidRunning = vi.fn((pid: number) => pid === otherPid)
    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => now),
      now: () => now,
      refreshLock: {
        retryMs: 10,
        isPidRunning,
      },
    })

    const pending = account.currentToken()
    await vi.waitFor(() => expect(isPidRunning).toHaveBeenCalledWith(otherPid))

    // Past the old 35s timeout: desktop must still be waiting and must not spend refresh-1.
    now += 45_000
    isPidRunning.mockClear()
    await vi.waitFor(() => expect(isPidRunning).toHaveBeenCalledWith(otherPid))
    expect(tokensSent).toEqual([])

    // The other process finishes rotating refresh-1 -> refresh-2 on disk and releases the lock.
    await seedStored('refresh-2')
    await rm(lockPath, { force: true })

    const token = await pending
    expect(token?.token).toBe('access-3')
    expect(tokensSent).toEqual(['refresh-2'])
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-3')
  })

  it('fails closed without double-spending or signing out when a live cross-process lock times out (#12287)', async () => {
    const lockPath = `${file}.refresh.lock`
    const otherPid = process.pid + 40_001
    await mkdir(join(dir, 'remote'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: otherPid,
        owner: 'slow-daemon',
        createdAt: now,
        updatedAt: now,
      }),
      'utf8',
    )

    const fetchMock = vi.fn<AccountFetch>(async () => {
      throw new Error('Refresh HTTP call must never run without acquiring the refresh lock')
    })

    const isPidRunning = vi.fn((pid: number) => pid === otherPid)
    const account = await loadAccount(fetchMock, {
      api: new AccountApi('https://www.kettu.sh', fetchMock, () => now),
      now: () => now,
      refreshLock: {
        waitMs: 5_000,
        retryMs: 10,
        isPidRunning,
      },
    })

    const pending = account.currentToken()
    await vi.waitFor(() => expect(isPidRunning).toHaveBeenCalledWith(otherPid))
    now += 6_000

    expect(await pending).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(account.status().state).toBe('signed-in')
    expect((await readAccount(file, () => {}))?.token).toBe('refresh-1')
  })
})
