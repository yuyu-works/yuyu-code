// What a desktop has to get right about sign-ins that a company server renews, from the first
// start after a sign-in to the last secret on the disk.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFICIAL_INSTANCE_ID,
  type InstanceAccountSession,
  type InstancePolicyDocument,
  type InstanceSignInFailure,
} from '@shared/instances'
import { InstanceManager } from './manager'
import { readRenewalAnswer } from './session-renewal'
import { instanceSessionFilePath } from './storage'
import {
  everythingIn,
  fakeKeychain,
  FakeCompanyServer,
  leaveSignedIn,
  reply,
  type SeenRequest,
} from './testing'

const MINUTE = 60_000
const TOKEN_PATH = '/api/oauth/token'
const ME_PATH = '/api/v1/me'
const INFO_PATH = '/api/v1/instance'
const A = 'https://a.corp.example'
const B = 'https://b.corp.example'

let server: FakeCompanyServer
let id: string
let invite: string
let userDataPath: string
let policyFile: string
let file: string
let keychain: ReturnType<typeof fakeKeychain>
let app: InstanceManager
/** Every state the pages were told of. */
let shown: InstanceAccountSession[]
let logged: string[]
let policyChanges: number

/** Waits for work that goes through real files. The clocks the app reads stand still meanwhile. */
async function until(done: () => boolean): Promise<void> {
  const deadline = process.hrtime.bigint() + 5_000_000_000n
  while (!done()) {
    if (process.hrtime.bigint() > deadline) throw new Error(`Never came: ${done.toString()}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** Starts the app, as after a restart, and lets it renew what it kept. */
async function start(now?: () => number): Promise<void> {
  const log = (message: string, data?: unknown): void => {
    logged.push(`${message} ${inspect(data, { depth: 9 })}`)
  }
  app = await InstanceManager.load({
    userDataPath,
    clientVersion: '1.4.0',
    officialAccountOrigin: 'https://account.example.com',
    openBrowser: () => Promise.reject(new Error('Nothing here signs in again')),
    bringToFront: () => {},
    failureText: () => 'Failed',
    cipher: keychain.cipher,
    changed: ({ accounts }) => {
      if (accounts[id]) shown.push(accounts[id])
    },
    onRelayPolicyChanged: () => {
      policyChanges++
    },
    log: { debug: log, info: log, warn: log, error: log },
    managedPolicyPath: policyFile,
    createFetch: () => server.fetch,
    now,
  })
  await app.flush()
}

async function startSignedIn(): Promise<{ seed: Uint8Array; refreshToken: string }> {
  const kept = await leaveSignedIn(server, userDataPath, keychain.cipher)
  await start()
  expect(app.getAccessToken(id)).not.toBeNull()
  return kept
}

function publish(policy: InstancePolicyDocument): void {
  server.answer = ({ path }) =>
    path === INFO_PATH
      ? reply(200, { ...server.saved, schemaVersion: 1, instanceId: id, policy })
      : null
}

async function startWithRelays(expiresAt?: string): Promise<void> {
  server.saved.policy = { policyVersion: 1, allowedRelayOrigins: [A, B], expiresAt }
  server.saved.lastPolicyVersion = 1
  publish(server.saved.policy)
  await startSignedIn()
  expect(app.allowedRelayOrigins()).toEqual([A, B])
}

/** Lets time go by, and what it set off come to its end. */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await app.flush()
}

/** Lets time go by until the next renewal has been sent, and no answer to it has come. */
async function passToNextRenewal(): Promise<void> {
  const sent = server.renewals().length
  for (let second = 0; server.renewals().length === sent; second++) {
    if (second > 15 * 60) throw new Error('Nothing was renewed')
    await vi.advanceTimersByTimeAsync(1000)
  }
}

const session = (): InstanceAccountSession => app.snapshot().accounts[id]!
const tokensSent = (): string[] => server.renewals().map(({ form }) => form.refresh_token!)

function expectOnlySignedInShown(): void {
  expect(shown.filter(({ state, failure }) => state !== 'signed-in' || failure !== null)).toEqual(
    [],
  )
  expect(session()).toMatchObject({ state: 'signed-in', failure: null })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  server = new FakeCompanyServer()
  id = server.instanceId
  invite = `${server.origin}/team/invite#${'t'.repeat(43)}`
  userDataPath = mkdtempSync(path.join(tmpdir(), 'yuyu-session-renewal-'))
  policyFile = path.join(userDataPath, 'policy.json')
  file = instanceSessionFilePath(userDataPath, server.saved.storageKey)
  keychain = fakeKeychain()
  shown = []
  logged = []
  policyChanges = 0
})

afterEach(async () => {
  app.stop()
  // A request nobody answers ends here.
  await vi.advanceTimersByTimeAsync(20_000)
  await app.flush()
  vi.useRealTimers()
  rmSync(userDataPath, { recursive: true, force: true })
  expect(logged.join('\n')).not.toMatch(/yc[ar]_|yuyu-session-proof|seed/i)
})

describe('a company sign-in that its server renews', () => {
  it('picks up a withdrawn relay at renewal even without a policy expiry', async () => {
    await startWithRelays()
    publish({ policyVersion: 2, allowedRelayOrigins: [B] })
    const before = server.to(INFO_PATH).length
    await pass(12 * MINUTE)
    expect(app.allowedRelayOrigins()).toEqual([B])
    expect(server.to(INFO_PATH)).toHaveLength(before + 1)
    expect(server.to(INFO_PATH).at(-1)?.headers).toEqual({ accept: 'application/json' })
  })

  it('refreshes once on repeated wake without waiting for the next renewal', async () => {
    await startWithRelays()
    publish({ policyVersion: 2, allowedRelayOrigins: [] })
    await pass(6 * MINUTE)
    const before = server.to(INFO_PATH).length
    app.wake()
    app.wake()
    await app.flush()
    app.wake()
    await app.flush()
    expect(app.allowedRelayOrigins()).toEqual([])
    expect(server.to(INFO_PATH)).toHaveLength(before + 1)
    expect(server.renewals()).toHaveLength(1)
  })

  it.each(['online', 'retry'])('recovers an expired server policy on %s', async (event) => {
    await startWithRelays(new Date(Date.now() + MINUTE).toISOString())
    server.offline = true
    await pass(13 * MINUTE)
    expect(app.allowedRelayOrigins()).toEqual([])
    publish({
      policyVersion: 2,
      allowedRelayOrigins: [B],
      expiresAt: new Date(Date.now() + 60 * MINUTE).toISOString(),
    })
    server.offline = false
    if (event === 'online') await app.checkSession(id)
    else await pass(6 * MINUTE)
    await app.flush()
    expect(app.allowedRelayOrigins()).toEqual([B])
    expect(app.getAccessToken(id)).not.toBeNull()
  })

  it('drops the old expiry when the next server policy omits it', async () => {
    await startWithRelays(new Date(Date.now() + MINUTE).toISOString())
    publish({ policyVersion: 2, allowedRelayOrigins: [B] })
    await app.readReceiptKeys(id)
    expect(app.allowedRelayOrigins()).toEqual([B])
    await pass(2 * MINUTE)
    expect(app.allowedRelayOrigins()).toEqual([B])
    expect(app.effectivePolicy().blockedReason).toBeNull()
  })

  it('keeps a current grant through a failed read but not a successful withdrawal', async () => {
    await startWithRelays()
    server.answer = ({ path }) => (path === INFO_PATH ? reply(503, {}) : null)
    await pass(MINUTE)
    app.wake()
    await app.flush()
    expect(app.allowedRelayOrigins()).toEqual([A, B])
    // The default reply names this company but has no policy.
    server.answer = null
    await pass(MINUTE)
    app.wake()
    await app.flush()
    expect(app.allowedRelayOrigins()).toEqual([])
  })

  it('ignores discovery that returns after signing out and stops refreshing', async () => {
    await startWithRelays()
    const pending = Promise.withResolvers<void>()
    publish({ policyVersion: 2, allowedRelayOrigins: [B] })
    server.wayBack = ({ path }) => (path === INFO_PATH ? pending.promise : undefined)
    await pass(MINUTE)
    const before = server.to(INFO_PATH).length
    app.wake()
    expect(server.to(INFO_PATH)).toHaveLength(before + 1)
    await app.signOut(id)
    pending.resolve()
    await pass(MINUTE)
    app.wake()
    await app.flush()
    expect(app.activeInstance()?.lastPolicyVersion).toBe(1)
    expect(app.allowedRelayOrigins()).toBeUndefined()
    expect(server.to(INFO_PATH)).toHaveLength(before + 1)
  })

  it.each(['server', 'device'])(
    'revokes relay access when the %s policy expires without a new request',
    async (source) => {
      const origin = 'https://relay.corp.example'
      const expiresAt = new Date(Date.now() + MINUTE).toISOString()
      const policy = { policyVersion: 1, allowedRelayOrigins: [origin] }
      server.saved.policy = source === 'server' ? { ...policy, expiresAt } : policy
      server.saved.lastPolicyVersion = 1
      publish(server.saved.policy)
      if (source === 'device') {
        writeFileSync(policyFile, JSON.stringify({ ...policy, schemaVersion: 1, expiresAt }))
      }
      await startSignedIn()
      expect(app.allowedRelayOrigins()).toEqual([origin])
      const requests = server.seen.length
      const before = policyChanges
      await pass(MINUTE)
      expect(policyChanges).toBe(before + 1)
      expect(app.allowedRelayOrigins()).toEqual([])
      expect(server.seen).toHaveLength(requests)
      if (source === 'device') {
        app.wake()
        await app.flush()
        expect(server.seen).toHaveLength(requests)
      }
    },
  )

  it('goes on after a restart and is renewed before its access runs out', async () => {
    await startSignedIn()
    expect(session()).toMatchObject({ state: 'signed-in', account: { name: 'Lin' } })
    const first = server.renewals()[0]!

    await pass(11 * MINUTE)
    expect(server.renewals()).toHaveLength(1)
    await pass(1 * MINUTE)
    expect(server.renewals()).toHaveLength(2)
    expect(server.renewals()[1]!.at - first.at).toBeGreaterThanOrEqual(11.5 * MINUTE)
    expect(first.form).toMatchObject({ client_id: 'yuyu-desktop', client_version: '1.4.0' })

    await pass(3 * 60 * MINUTE)
    expect(new Set(tokensSent()).size).toBe(server.renewals().length)
    expectOnlySignedInShown()
  })

  it('renews once for ten requests turned away together, and not for one that hears late', async () => {
    await startSignedIn()
    server.dropAccess()
    let hearNow = (): void => {}
    const late = new Promise<void>((resolve) => (hearNow = resolve))
    let turnedAway = 0
    server.wayBack = ({ path }) =>
      path.endsWith('/preview') && ++turnedAway === 11 ? late : undefined

    const requests = Array.from({ length: 11 }, () => app.previewInvite(invite))
    const answers = await Promise.all(requests.slice(0, 10))
    hearNow()
    answers.push(await requests[10]!)

    expect(answers.map(({ ok }) => ok)).toEqual(Array(11).fill(true))
    expect(server.renewals()).toHaveLength(2)
    expectOnlySignedInShown()
  })

  it('takes a second refusal right after a renewal as the end', async () => {
    await startSignedIn()
    server.answer = ({ path }) => (path === ME_PATH ? reply(401, { error: 'invalid_token' }) : null)
    await app.checkSession(id)
    expect(server.renewals()).toHaveLength(2)
    expect(server.to(ME_PATH)).toHaveLength(2)
    expect(session()).toMatchObject({ state: 'expired', failure: null })
    await app.flush()
    expect(existsSync(file)).toBe(false)
  })

  it('sends the same token again when answers get lost, and keeps what the last one brought', async () => {
    await startSignedIn()
    let lost = 0
    server.wayBack = () => {
      if (lost++ < 3) throw new Error('socket hang up')
    }
    await pass(13 * MINUTE)
    const tries = server.renewals().slice(1)
    expect(tries).toHaveLength(4)
    expect(new Set(tries.map(({ form }) => form.refresh_token)).size).toBe(1)
    expect(new Set(tries.map(({ headers }) => headers['yuyu-session-proof'])).size).toBe(4)
    // The server takes a used token again for 30 seconds and no longer.
    expect(tries[3]!.at - tries[0]!.at).toBeLessThan(30_000)

    app.stop()
    await start()
    await pass(12 * MINUTE)
    expectOnlySignedInShown()
  })

  it.each([
    { killedFor: 20_000, state: 'signed-in', failure: null, kept: true },
    { killedFor: 40_000, state: 'expired', failure: 'signed-out-for-safety', kept: false },
  ])(
    'killed before it saved a new token and opened $killedFor ms later, it is $state',
    async ({ killedFor, state, failure, kept }) => {
      await leaveSignedIn(server, userDataPath, keychain.cipher)
      const before = readFileSync(file)
      await start()
      app.stop()
      writeFileSync(file, before)

      await vi.advanceTimersByTimeAsync(killedFor)
      await start()
      expect(session()).toMatchObject({ state, failure })
      expect(existsSync(file)).toBe(kept)
      expect(tokensSent()[1]).toBe(tokensSent()[0])
    },
  )

  it.each([10, -10])(
    'renews with a clock %i minutes off that is then set the other way',
    async (m) => {
      let off = m * MINUTE
      await leaveSignedIn(server, userDataPath, keychain.cipher)
      await start(() => Date.now() + off)
      // Refused for its time once, then signed by the server's clock.
      expect(server.renewals()).toHaveLength(2)
      await pass(12 * MINUTE)
      expect(server.renewals()).toHaveLength(3)

      off = -off
      app.wake()
      await app.flush()
      await pass(16 * MINUTE)
      expect((await app.previewInvite(invite)).ok).toBe(true)
      const times = server.renewals().map(({ at }) => at)
      for (const [index, at] of times.slice(1).entries()) {
        expect(at - times[index]!).toBeLessThanOrEqual(12 * MINUTE)
      }
      expectOnlySignedInShown()
    },
  )

  it.each<[string, () => Promise<unknown>, string]>([
    ['the page checks the sign-in', () => app.checkSession(id), ME_PATH],
    ['a request goes out', () => app.previewInvite(invite), '/api/v1/team-invites/preview'],
  ])('renews before anything else after 20 minutes of sleep, when %s', async (_, act, asked) => {
    await startSignedIn()
    const from = server.seen.length
    // Timers and the clock nobody can set stand still in sleep. The system's time does not.
    vi.setSystemTime(Date.now() + 20 * MINUTE)
    await act()
    expect(server.seen.slice(from).map((request) => request.path)).toEqual([TOKEN_PATH, asked])
    expectOnlySignedInShown()
  })

  it('keeps quiet while the company cannot confirm the sign-in, then says so, then goes on', async () => {
    await startSignedIn()
    server.idpDown = true
    await pass(14 * MINUTE)
    expect(server.renewals().length).toBeGreaterThan(2)
    expectOnlySignedInShown()

    await pass(30 * MINUTE)
    expect(session()).toMatchObject({ state: 'expired', failure: 'sign-in-unconfirmed' })
    const tries = server.renewals().slice(1)
    const pauses = tries.slice(1).map(({ at }, index) => at - tries[index]!.at)
    for (const [index, pause] of pauses.entries()) {
      const least = [30_000, 60_000, 120_000][index] ?? 300_000
      expect(pause).toBeGreaterThanOrEqual(least)
      expect(pause).toBeLessThanOrEqual(least * 1.2)
    }

    server.idpDown = false
    await pass(6 * MINUTE)
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
  })

  it.each<[number, string, string | undefined, InstanceSignInFailure | null]>([
    [400, 'invalid_grant', 'expired', null],
    [400, 'invalid_grant', 'refresh_token_reused', 'signed-out-for-safety'],
    [400, 'invalid_grant', 'authorization_code_reused', 'signed-out-for-safety'],
    [400, 'invalid_grant', 'signed_out_from_account_page', 'signed-out-elsewhere'],
    [400, 'invalid_grant', 'signed_out_by_admin', 'signed-out-by-admin'],
    [400, 'invalid_grant', 'constructor', null],
    [403, 'group_not_allowed', undefined, 'no-access'],
    [403, 'account_disabled', 'account_disabled', 'disabled'],
    [400, 'invalid_session_proof', 'signature', null],
  ])('is over and gone from the disk on %i %s (%s)', async (status, error, reason, failure) => {
    await startSignedIn()
    server.answer = ({ path }) => (path === TOKEN_PATH ? reply(status, { error, reason }) : null)
    await pass(12 * MINUTE)
    const state = failure === 'disabled' ? 'disabled' : 'expired'
    expect(session()).toMatchObject({ state, failure })
    expect(session().sessionEndsAt ?? null).toBeNull()
    expect(app.getAccessToken(id)).toBeNull()
    expect(existsSync(file)).toBe(false)

    const tries = server.renewals().length
    await pass(60 * MINUTE)
    await app.checkSession(id)
    expect(server.renewals()).toHaveLength(tries)
  })

  it.each<[string, () => void, InstanceSignInFailure]>([
    ['503 idp_unavailable', () => refuse(503, 'idp_unavailable'), 'sign-in-unconfirmed'],
    ['500 server_error', () => refuse(500, 'server_error'), 'service'],
    ['503 server_error', () => refuse(503, 'server_error'), 'service'],
    ['403 forbidden', () => refuse(403, 'forbidden'), 'service'],
    ['400 with a word this app does not know', () => refuse(400, 'something_new'), 'service'],
    ['404 with one', () => refuse(404, 'something_new'), 'service'],
    [
      'the page of a gateway',
      () => (server.answer = () => new Response('<h1>Bad gateway</h1>', { status: 502 })),
      'service',
    ],
    ['no network', () => (server.offline = true), 'network'],
    ['no answer in time', () => (server.wayBack = () => new Promise(() => {})), 'network'],
  ])('is kept through %s, which shows only once access has run out', async (_, fail, failure) => {
    await startSignedIn()
    fail()
    await vi.advanceTimersByTimeAsync(14 * MINUTE)
    expectOnlySignedInShown()
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(session()).toMatchObject({ state: 'expired', failure })
    expect(existsSync(file)).toBe(true)

    // The server took that token when it did not answer, and too long ago to take it again.
    if (server.wayBack) return
    server.answer = null
    server.offline = false
    await app.checkSession(id)
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
  })

  it('distinguishes a team invite update from a server sign-in update', async () => {
    await startSignedIn()
    server.answer = ({ path }) =>
      path.startsWith('/api/v1/team-invites/')
        ? reply(426, { error: 'client_upgrade_required' })
        : null
    for (const result of [
      await app.previewInvite(invite),
      await app.claimInvite(invite),
      await app.declineInvite(invite),
    ]) {
      expect(result).toMatchObject({ ok: false, code: 'client_upgrade_required' })
    }
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
  })

  it('is kept for the update a server asks for, which shows at once', async () => {
    await startSignedIn()
    server.answer = ({ path }) =>
      path === TOKEN_PATH
        ? reply(426, { error: 'client_upgrade_required', minimumClientVersion: '2.0.0' })
        : null
    await pass(12 * MINUTE)
    expect(session()).toMatchObject({
      state: 'expired',
      failure: 'upgrade-required',
      minimumClientVersion: '2.0.0',
    })
    app.stop()
    server.answer = null
    await start()
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
  })

  it.each([
    ['2.0.0', '2.0.0'],
    ['2.0.0 or later', null],
    ['the newest one', null],
    ['2.0', null],
    ['', null],
    [2, null],
    [undefined, null],
  ])('is asked for an update with %j, and shows %j as its version', (minimum, shows) => {
    const body = { error: 'client_upgrade_required', minimumClientVersion: minimum }
    expect(readRenewalAnswer({ status: 426, headers: new Headers(), body })).toMatchObject({
      kind: 'trouble',
      trouble: { failure: 'upgrade-required', minimumClientVersion: shows },
    })
  })

  it.each<[number, string, number]>([
    [409, 'refresh_in_progress', 2],
    [429, 'rate_limited', 45],
  ])('waits as told and says nothing on %i %s', async (status, error, seconds) => {
    await startSignedIn()
    let told = false
    server.answer = ({ path }) => {
      if (path !== TOKEN_PATH || told) return null
      told = true
      return reply(status, { error }, { 'retry-after': String(seconds) })
    }
    await passToNextRenewal()
    // Not even a page that asks makes it come back earlier.
    app.wake()
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1000)
    expect(server.renewals()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2000)
    await until(() => server.renewals().length === 3)
    await app.flush()
    expectOnlySignedInShown()
  })

  it('asks nothing of a server that the policy of this computer rules out', async () => {
    const lockedInstanceOrigin = 'https://other.corp.example'
    writeFileSync(
      policyFile,
      JSON.stringify({ schemaVersion: 1, policyVersion: 1, lockedInstanceOrigin }),
    )
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    await pass(60 * MINUTE)
    await app.resolveTeamTransport(id)
    expect(server.seen).toEqual([])
  })

  it('signs again with a new number when the server has seen the last one', async () => {
    await startSignedIn()
    let told = false
    server.answer = ({ path }) => {
      if (path !== TOKEN_PATH || told) return null
      told = true
      return reply(400, { error: 'invalid_session_proof', reason: 'replayed' })
    }
    await pass(12 * MINUTE)
    expect(server.renewals()).toHaveLength(3)
    expectOnlySignedInShown()
  })

  it('uses its access to the end when the server stops renewing', async () => {
    await startSignedIn()
    const from = server.renewals().length
    refuse(400, 'unsupported_grant_type')
    await pass(12 * MINUTE)
    expect(existsSync(file)).toBe(false)
    expect((await app.previewInvite(invite)).ok).toBe(true)
    expectOnlySignedInShown()

    await pass(4 * MINUTE)
    expect(session()).toMatchObject({ state: 'expired', failure: null })
    expect(server.renewals()).toHaveLength(from + 1)
  })

  it('asks for the browser once its time is up, and renews only while that adds time', async () => {
    server.maxAgeSeconds = 20 * 60
    await startSignedIn()
    await pass(19 * MINUTE)
    expect(server.renewals()).toHaveLength(2)
    expectOnlySignedInShown()

    await pass(2 * MINUTE)
    expect(server.renewals()).toHaveLength(3)
    expect(session()).toMatchObject({ state: 'expired', failure: null })
    expect(existsSync(file)).toBe(false)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['switches to another space', () => app.switchInstance(OFFICIAL_INSTANCE_ID)],
    ['signs out', () => app.signOut(id)],
    ['removes the server', () => app.removeInstance(id)],
  ])('leaves no secret on the disk when the user %s, even during a renewal', async (_, leave) => {
    const { seed, refreshToken } = await startSignedIn()
    const secrets = [Buffer.from(seed).toString('base64'), refreshToken]
    expect(await everythingIn(userDataPath, keychain.cipher)).toContain(secrets[0])

    let arrive = (): void => {}
    const underWay = new Promise<void>((resolve) => (arrive = resolve))
    server.wayBack = ({ form }: SeenRequest) =>
      form.grant_type === 'refresh_token' ? underWay : undefined
    await passToNextRenewal()
    await leave()
    arrive()
    await app.flush()

    secrets.push(...server.sessions[0]!.refresh.keys(), ...server.sessions[0]!.access.keys())
    const left = await everythingIn(userDataPath, keychain.cipher)
    for (const secret of secrets) expect(left).not.toContain(secret)
    expect(app.getAccessToken(id)).toBeNull()
    expect(server.sessions[0]!.over).toBe('signed_out')
  })
})

function refuse(status: number, error: string): void {
  server.answer = ({ path }) => (path === TOKEN_PATH ? reply(status, { error }) : null)
}
