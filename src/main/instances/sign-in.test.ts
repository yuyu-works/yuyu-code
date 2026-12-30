// Signing in to a company server through the browser: what it is asked, what stays on the
// computer, and that a sign-in the user cancelled never becomes one.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFICIAL_INSTANCE_ID,
  type CertificateSummary,
  type FailedSignIn,
  type InstanceAccountSession,
  type InstanceSignInFailure,
} from '@shared/instances'
import { InstanceManager } from './manager'
import {
  instanceAccountFilePath,
  instanceSessionFilePath,
  registryFilePath,
  writeInstanceRegistry,
} from './storage'
import { everythingIn, fakeKeychain, FakeCompanyServer, leaveSignedIn, reply } from './testing'

const OFFICIAL_ORIGIN = 'https://account.example.com'
const INFO_PATH = '/api/v1/instance'
const TOKEN_PATH = '/api/oauth/token'
const ME_PATH = '/api/v1/me'
const TEAMS_PATH = '/api/v1/teams'

const certificate: CertificateSummary = {
  sha256: 'ab'.repeat(32),
  spkiSha256: 'c'.repeat(43),
  subject: 'CN=moved.corp.example',
  issuer: 'CN=Corp',
  dnsNames: ['moved.corp.example'],
  validFrom: '2026-01-01T00:00:00Z',
  validTo: '2036-01-01T00:00:00Z',
  authorized: true,
  authorizationError: null,
  hostnameMatch: true,
  expired: false,
  notYetValid: false,
  selfSigned: false,
}

let server: FakeCompanyServer
/** Where the same installation answers after a move. */
let moved: FakeCompanyServer
/** Another company's. */
let other: FakeCompanyServer
let id: string
let userDataPath: string
let file: string
let keychain: ReturnType<typeof fakeKeychain>
let app: InstanceManager
/** The addresses the browser was opened with. */
let opened: string[]
let broughtToFront: number
/** The failed sign-ins the window was told of by themselves. */
let told: FailedSignIn[]
/** How long each connection may take, where the app says so. */
let transportWaits: (number | undefined)[]
let logged: string[]

async function start(onRelayPolicyChanged?: () => void): Promise<void> {
  const log = (message: string, data?: unknown): void => {
    logged.push(`${message} ${inspect(data)}`)
  }
  app = await InstanceManager.load({
    userDataPath,
    clientVersion: '1.4.0',
    officialAccountOrigin: OFFICIAL_ORIGIN,
    openBrowser: async (url) => {
      opened.push(url)
    },
    bringToFront: () => {
      broughtToFront++
    },
    failureText: () => 'Failed',
    cipher: keychain.cipher,
    deviceInfo: async () => ({ name: 'Studio', os: 'macOS 27', arch: 'arm64', version: '1.4.0' }),
    changed: () => {},
    onRelayPolicyChanged,
    signInFailed: (failed) => {
      told.push(failed)
    },
    log: { debug: log, info: log, warn: log, error: log },
    managedPolicyPath: path.join(userDataPath, 'no-policy.json'),
    inspectCertificate: async () => certificate,
    createFetch: (origin, _trust, options) => {
      transportWaits.push(options?.timeoutMs)
      return ([moved, other].find((known) => known.origin === origin) ?? server).fetch
    },
    createProbedFetch: (origin) => (origin === server.origin ? server : moved).fetch,
  })
  await app.flush()
}

/** The page the browser ends on, or null when nothing listens there any more. */
const browse = (url: string): Promise<number | null> =>
  fetch(url).then(
    (response) => response.status,
    () => null,
  )

/** Signs in all the way, as whoever `server.accountId` says. */
async function signIn(): Promise<void> {
  await app.signIn(id)
  expect(await browse(server.signIn(opened.at(-1)!))).toBe(200)
}

const session = (): InstanceAccountSession => app.snapshot().accounts[id]!

/** Has the server say this of itself. */
function answerInfo(response: () => Response): void {
  server.answer = ({ path }) => (path === INFO_PATH ? response() : null)
}

beforeEach(async () => {
  server = new FakeCompanyServer()
  moved = new FakeCompanyServer('https://moved.corp.example')
  other = new FakeCompanyServer(
    'https://other.corp.example',
    '0190f3a4-5b6c-7d8e-9fa0-111111111111',
  )
  id = server.instanceId
  userDataPath = mkdtempSync(path.join(tmpdir(), 'yuyu-sign-in-'))
  file = instanceSessionFilePath(userDataPath, server.saved.storageKey)
  keychain = fakeKeychain()
  opened = []
  broughtToFront = 0
  told = []
  transportWaits = []
  logged = []
  await writeInstanceRegistry(userDataPath, {
    version: 1,
    activeInstanceId: id,
    instances: [server.saved],
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  app.stop()
  await app.flush()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('signing in to a company server', () => {
  it('checks an expired server policy on explicit sign-in even after the session is gone', async () => {
    await writeInstanceRegistry(userDataPath, {
      version: 1,
      activeInstanceId: id,
      instances: [
        {
          ...server.saved,
          lastPolicyVersion: 1,
          policy: { policyVersion: 1, expiresAt: new Date(Date.now() - 1000).toISOString() },
        },
      ],
    })
    await start()
    app.wake()
    await app.flush()
    expect(server.to(INFO_PATH)).toHaveLength(0)
    answerInfo(() => reply(503, {}))
    expect((await app.signIn(id)).notStarted).toBe('policy-blocked')
    expect(opened).toHaveLength(0)
    answerInfo(() =>
      reply(200, {
        ...server.saved,
        schemaVersion: 1,
        instanceId: id,
        policy: { policyVersion: 2 },
      }),
    )
    expect((await app.signIn(id)).notStarted).toBeNull()
    expect(opened).toHaveLength(1)
    expect(server.to(INFO_PATH)).toHaveLength(2)
    expect(session().state).toBe('signing-in')
  })

  it('notifies relay guards only while signed in and on sign-out', async () => {
    const changed = vi.fn()
    await start(changed)
    expect(app.allowedRelayOrigins()).toBeUndefined()
    expect(app.effectivePolicy()).not.toHaveProperty('allowedRelayOrigins')
    changed.mockClear()
    await signIn()
    expect(app.allowedRelayOrigins()).toEqual([])
    expect(changed).toHaveBeenCalled()
    changed.mockClear()
    await app.signOut(id)
    expect(app.allowedRelayOrigins()).toBeUndefined()
    expect(changed).toHaveBeenCalled()
    await app.switchInstance(OFFICIAL_INSTANCE_ID)
    expect(app.allowedRelayOrigins()).toBeUndefined()
    expect(app.effectivePolicy()).not.toHaveProperty('allowedRelayOrigins')
  })

  it('withdraws a missing relay grant without clearing other saved restrictions', async () => {
    server.saved.policy = {
      policyVersion: 2,
      allowedGitHosts: ['git.corp.example'],
      allowedRelayOrigins: ['https://relay.corp.example'],
    }
    server.saved.lastPolicyVersion = 2
    await writeInstanceRegistry(userDataPath, {
      version: 1,
      activeInstanceId: id,
      instances: [server.saved],
    })
    await start()
    await signIn()
    expect(app.allowedRelayOrigins()).toEqual([])
    expect(app.effectivePolicy().allowedGitHosts).toEqual(['git.corp.example'])
    expect(app.activeInstance()?.lastPolicyVersion).toBe(2)
  })

  it('keeps the latest relay list across late discovery replies and restarts', async () => {
    const relay = 'https://relay.corp.example'
    const changed = vi.fn()
    let policy: { policyVersion: number; allowedRelayOrigins?: string[] } | undefined = {
      policyVersion: 1,
      allowedRelayOrigins: [relay],
    }
    answerInfo(() =>
      reply(200, {
        ...server.saved,
        schemaVersion: 1,
        instanceId: id,
        session: { renewal: 'idp' },
        policy,
      }),
    )
    await start(changed)
    await signIn()
    expect(app.allowedRelayOrigins()).toEqual([relay])
    async function delayedReply(newer: NonNullable<typeof policy>) {
      const waiting = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      server.wayBack = ({ path }) => {
        if (path !== INFO_PATH) return
        waiting.resolve()
        return release.promise
      }
      const older = app.readReceiptKeys(id)
      await waiting.promise
      server.wayBack = null
      policy = newer
      await app.readReceiptKeys(id)
      release.resolve()
      await older
    }
    policy = { policyVersion: 2, allowedRelayOrigins: [relay] }
    changed.mockClear()
    await delayedReply({ policyVersion: 3, allowedRelayOrigins: [] })
    expect(app.allowedRelayOrigins()).toEqual([])
    expect(changed).toHaveBeenCalled()
    policy = { policyVersion: 3, allowedRelayOrigins: [relay] }
    await app.readReceiptKeys(id)
    expect(app.allowedRelayOrigins()).toEqual([])
    policy = undefined
    await delayedReply({ policyVersion: 4, allowedRelayOrigins: [relay] })
    expect(app.allowedRelayOrigins()).toEqual([relay])
    policy = { policyVersion: 1, allowedRelayOrigins: [] }
    await app.readReceiptKeys(id)
    expect(app.allowedRelayOrigins()).toEqual([relay])
    app.stop()
    await app.flush()
    await start()
    expect(app.allowedRelayOrigins()).toEqual([relay])
    policy = undefined
    expect((await app.probeServer(server.origin)).ok).toBe(true)
    expect((await app.trustAndAddServer({ origin: server.origin, instanceId: id })).ok).toBe(true)
    expect(app.allowedRelayOrigins()).toEqual([])
    policy = { policyVersion: 5, allowedRelayOrigins: [relay] }
    await app.readReceiptKeys(id)
    expect(app.allowedRelayOrigins()).toEqual([relay])
    policy = { policyVersion: 6 }
    await app.readReceiptKeys(id)
    expect(app.allowedRelayOrigins()).toEqual([])
  })

  it('binds a new key to the sign-in, keeps it encrypted and goes on after a restart', async () => {
    await start()
    await signIn()
    expect(session()).toMatchObject({ state: 'signed-in', account: { id: 'account-1' } })
    const hash = new URL(opened[0]!).searchParams.get('bind_pk_sha256')
    expect(hash).toMatch(/^[\w-]{43}$/)
    await vi.waitFor(() => expect(server.sessions[0]!.name).toBe('Studio'))

    await signIn()
    expect(new URL(opened[1]!).searchParams.get('bind_pk_sha256')).not.toBe(hash)

    app.stop()
    await app.flush()
    await start()
    expect(app.getAccessToken(id)).not.toBeNull()
    expect(session()).toMatchObject({ state: 'signed-in', account: { id: 'account-1' } })
    expect(opened).toHaveLength(2)
  })

  it('sends a server that does not renew what it always has, and nothing new', async () => {
    server.renews = false
    await start()
    await signIn()
    await app.checkSession(id)
    await app.previewInvite(`${server.origin}/team/invite#${'t'.repeat(43)}`)
    await app.signOut(id)

    expect([...new URL(opened[0]!).searchParams.keys()]).toEqual([
      'client_id',
      'client_version',
      'redirect_uri',
      'code_challenge_method',
      'code_challenge',
      'state',
    ])
    const sent = server.seen.map(({ method, path, headers, form }) => [
      `${method} ${path}`,
      Object.keys(headers).join(' '),
      headers['content-type'] === 'application/json' ? 'json' : Object.keys(form).join(' '),
    ])
    expect(sent).toEqual([
      [`GET ${INFO_PATH}`, 'accept', ''],
      [
        `POST ${TOKEN_PATH}`,
        'accept content-type',
        'grant_type client_id redirect_uri code code_verifier',
      ],
      [`GET ${ME_PATH}`, 'accept authorization', ''],
      [`GET ${ME_PATH}`, 'accept authorization', ''],
      ['POST /api/v1/team-invites/preview', 'accept authorization content-type', 'json'],
      ['POST /api/oauth/revoke', '', 'client_id token'],
    ])
    expect(existsSync(file)).toBe(false)
  })

  it('keeps nothing without a keychain, and asks for nothing it could not keep', async () => {
    keychain.missing = true
    await start()
    await signIn()
    expect(new URL(opened[0]!).searchParams.has('bind_pk_sha256')).toBe(false)
    expect(server.to(TOKEN_PATH)[0]!.headers).not.toHaveProperty('yuyu-session-proof')
    expect(session()).toMatchObject({ state: 'signed-in', sessionEndsAt: null })
    await app.flush()
    expect(existsSync(file)).toBe(false)
  })

  it.each(['read error', 'invalid JSON', 'incomplete metadata'])(
    'leaves the saved sign-in untouched after a startup %s and renews on the next start',
    async (fault) => {
      await leaveSignedIn(server, userDataPath, keychain.cipher)
      const account = instanceAccountFilePath(userDataPath, server.saved.storageKey)
      const original = readFileSync(account)
      const saved = readFileSync(file)
      if (fault === 'read error') {
        rmSync(account)
        mkdirSync(account)
      } else {
        writeFileSync(account, fault === 'invalid JSON' ? '{' : '{}')
      }
      await start()
      expect(app.getAccessToken(id)).toBeNull()
      expect(server.renewals()).toHaveLength(0)
      app.stop()
      await app.flush()
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file).equals(saved)).toBe(true)

      if (fault === 'read error') rmSync(account, { recursive: true })
      writeFileSync(account, original)
      await start()
      expect(session().state).toBe('signed-in')
      expect(server.renewals()).toHaveLength(1)
    },
  )

  it.each(['missing', 'different'])('drops a saved sign-in for a %s account', async (reason) => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    const account = instanceAccountFilePath(userDataPath, server.saved.storageKey)
    if (reason === 'missing') rmSync(account)
    else {
      const meta = JSON.parse(readFileSync(account, 'utf8'))
      writeFileSync(account, JSON.stringify({ ...meta, accountId: 'account-2' }))
    }
    await start()
    expect(app.getAccessToken(id)).toBeNull()
    expect(server.renewals()).toHaveLength(0)
    expect(existsSync(file)).toBe(false)
  })

  it('drops the key when the company lets nothing be renewed', async () => {
    server.idpDown = true
    await start()
    await signIn()
    expect(session()).toMatchObject({ state: 'signed-in', sessionEndsAt: null })
    expect(session().expiresAt).toBeGreaterThan(Date.now() + 14 * 60_000)
    await app.flush()
    expect(existsSync(file)).toBe(false)
  })

  it.each([
    ['another account ends the one before at once', 'account-2'],
    ['the same account ends the one before once tasks have moved over', 'account-1'],
  ])('signing in as %s', async (_, accountId) => {
    const before = await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    server.accountId = accountId
    await signIn()
    expect(session()).toMatchObject({ state: 'signed-in', account: { id: accountId } })
    if (accountId === 'account-1') expect(server.sessions[0]!.over).toBeNull()
    else await vi.waitFor(() => expect(server.sessions[0]!.over).toBe('signed_out'))

    app.stop()
    await app.flush()
    expect(server.sessions.map(({ over }) => over)).toEqual(['signed_out', null])
    const left = await everythingIn(userDataPath, keychain.cipher)
    const gone = [
      Buffer.from(before.seed).toString('base64'),
      ...server.sessions[0]!.refresh.keys(),
    ]
    for (const secret of gone) expect(left).not.toContain(secret)
    expect(left).toContain([...server.sessions[1]!.refresh.keys()].at(-1))
  })

  it('stays apart from what is still asked as the account before', async () => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    const before = (await app.resolveTeamTransport(id))!
    expect(before.accountId).toBe('account-1')
    let arrive = (): void => {}
    const underWay = new Promise<void>((resolve) => (arrive = resolve))
    server.answer = ({ path }) =>
      path === TEAMS_PATH ? reply(401, { error: 'invalid_token' }) : null
    server.wayBack = () => (server.to(TEAMS_PATH).length === 2 ? underWay : undefined)
    const late = before.fetcher(server.origin + TEAMS_PATH)
    await vi.waitFor(() => expect(server.to(TEAMS_PATH)).toHaveLength(2))

    server.wayBack = null
    server.accountId = 'account-2'
    await signIn()
    arrive()
    expect((await late).status).toBe(401)
    expect(session()).toMatchObject({ state: 'signed-in', account: { id: 'account-2' } })
    expect(app.getAccessToken(id)).not.toBeNull()

    await expect(before.fetcher(server.origin + TEAMS_PATH)).rejects.toThrow('Another account')
    expect(server.to(TEAMS_PATH)).toHaveLength(2)
    expect((await app.resolveTeamTransport(id))!.accountId).toBe('account-2')
  })

  it('never sends what signs in to one address to another', async () => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    const before = (await app.resolveTeamTransport(id))!
    expect(await app.probeServer(moved.origin)).toMatchObject({ ok: true, existingInstanceId: id })
    // A discovery refresh at the original address must not invalidate this move.
    await app.readReceiptKeys(id)
    /** Pages may ask for anything while the new address is being saved. */
    const move = async (): Promise<unknown> => {
      const saved = app.trustAndAddServer({ origin: moved.origin, instanceId: id })
      const [result] = await Promise.allSettled([saved, app.checkSession(id)])
      if (result.status === 'fulfilled') expect(result.value).toMatchObject({ ok: true })
      return result.status
    }

    const registry = registryFilePath(userDataPath)
    rmSync(registry)
    mkdirSync(registry)
    expect(await move()).toBe('rejected')
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
    server.dropAccess()
    expect((await before.fetcher(server.origin + ME_PATH)).status).toBe(200)

    rmSync(registry, { recursive: true })
    expect(await move()).toBe('fulfilled')
    expect(session()).toMatchObject({ state: 'signed-out', failure: null })
    expect(moved.seen.map((request) => request.path)).toEqual([INFO_PATH])
    expect(server.sessions.map(({ over }) => over)).toEqual(['signed_out'])
    expect(existsSync(file)).toBe(false)

    await app.signIn(id)
    expect(await browse(moved.signIn(opened.at(-1)!))).toBe(200)
    const asked = server.seen.length
    await expect(before.fetcher(server.origin + ME_PATH)).rejects.toThrow('Another account')
    expect(server.seen).toHaveLength(asked)
  })

  it('does not trade a sign-in that renews for one that does not over one missing answer', async () => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    const { sessionEndsAt } = session()
    expect(sessionEndsAt).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60_000)

    answerInfo(() => reply(503, { error: 'server_error' }))
    const { notStarted } = await app.signIn(id)
    for (const url of opened) await browse(server.signIn(url))
    await app.flush()
    expect(session()).toMatchObject({ state: 'signed-in', failure: null, sessionEndsAt })
    expect(existsSync(file)).toBe(true)
    expect(server.sessions.map(({ over }) => over)).toEqual([null])
    // The session says nothing of it, so whoever asked has to be told.
    expect(notStarted).toBe('service')
  })

  it.each<[string, () => void, InstanceSignInFailure]>([
    ['is out of reach', () => (server.offline = true), 'network'],
    ['answers 503', () => answerInfo(() => reply(503, { error: 'server_error' })), 'service'],
    ['answers 429', () => answerInfo(() => reply(429, { error: 'rate_limited' })), 'service'],
    ['answers 403', () => answerInfo(() => reply(403, { error: 'forbidden' })), 'service'],
    ['answers 404', () => answerInfo(() => reply(404, { error: 'not_found' })), 'service'],
    ['answers with a web page', () => answerInfo(() => new Response('<h1>Hello</h1>')), 'service'],
  ])('opens no browser when the server %s', async (_, fail, failure) => {
    await start()
    fail()
    const { notStarted } = await app.signIn(id)
    expect(opened).toEqual([])
    expect(session()).toMatchObject({ state: 'signed-out', failure })
    expect(notStarted).toBe(failure)
  })

  it('says why the browser brought nothing where the sign-in from before still shows', async () => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    await app.signIn(id)
    await browse(server.signIn(opened[0]!, { error: 'provider_failed' }))
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
    const providerFailed = { instanceId: id, failure: 'provider-failed' }
    expect(told).toEqual([providerFailed])

    // The user gave this one up, and whoever asked for the next one gets the reason right away.
    await app.signIn(id)
    app.cancelSignIn(id)
    server.offline = true
    expect(await app.signIn(id)).toMatchObject({ notStarted: 'network' })
    server.offline = false

    server.minimumClientVersion = '2.0.0'
    await app.signIn(id)
    await browse(server.signIn(opened.at(-1)!, { error: 'client_upgrade_required' }))
    await app.flush()
    const tooOld = { failure: 'upgrade-required', minimumClientVersion: '2.0.0' }
    expect(told).toEqual([providerFailed, { instanceId: id, ...tooOld }])
  })

  it('gives a slow server 15 seconds to answer that, on the connection too', async () => {
    await start()
    const waits = vi.spyOn(AbortSignal, 'timeout')
    transportWaits = []
    await app.signIn(id)
    expect(server.to(INFO_PATH)).toHaveLength(1)
    expect(waits.mock.calls).toEqual([[15_000]])
    expect(transportWaits).toEqual([15_000])
  })

  it('opens no browser for another installation at the same address', async () => {
    await start()
    server.instanceId = '0190f3a4-5b6c-7d8e-9fa0-000000000000'
    await app.signIn(id)
    expect(opened).toEqual([])
    expect(session()).toMatchObject({ state: 'signed-out', failure: 'instance-mismatch' })
  })
})

describe('which server answered a sign-in', () => {
  /** What the answer to a sign-in that began at `server` says instead of just that. */
  const MISNAMED: [string, () => string[]][] = [
    ['no server', () => []],
    ['another server', () => [other.origin]],
    ['the official one', () => [OFFICIAL_ORIGIN]],
    ['its address with a slash after it', () => [`${server.origin}/`]],
    ['its address with a capital', () => [server.origin.replace('work', 'Work')]],
    ['its address with the port', () => [`${server.origin}:443`]],
    ['an empty address', () => ['']],
    ['its address twice', () => [server.origin, server.origin]],
    ['its address and another', () => [server.origin, other.origin]],
    ['another address and its own', () => [other.origin, server.origin]],
  ]

  beforeEach(async () => {
    await writeInstanceRegistry(userDataPath, {
      version: 1,
      activeInstanceId: OFFICIAL_INSTANCE_ID,
      instances: [server.saved, other.saved],
    })
  })

  it('takes no code that another server gave, and sends it to neither of them', async () => {
    await start()
    await app.signIn(id)
    expect(await browse(other.signIn(opened[0]!))).toBe(400)
    await app.flush()
    expect([...server.to(TOKEN_PATH), ...other.seen]).toEqual([])
    expect(session()).toMatchObject({ state: 'signed-out', failure: 'wrong-server' })
    expect(existsSync(file)).toBe(false)
  })

  describe.each([
    ['self-hosted', 'company-optional'],
    // Whatever it says of itself, a server the user added is a company's.
    ['hosted', 'members-only'],
  ] as const)('that began at a server which calls itself %s', (mode, recovery) => {
    beforeEach(async () => {
      Object.assign(server.saved, { mode, recovery })
      await writeInstanceRegistry(userDataPath, {
        version: 1,
        activeInstanceId: OFFICIAL_INSTANCE_ID,
        instances: [server.saved, other.saved],
      })
    })

    it.each(MISNAMED)('is over when the answer names %s', async (_, iss) => {
      await start()
      for (const error of [undefined, 'group_not_allowed']) {
        await app.signIn(id)
        expect(await browse(server.signIn(opened.at(-1)!, { iss: iss(), error }))).toBe(400)
        expect(session()).toMatchObject({ state: 'signed-out', failure: 'wrong-server' })
        // Not even the right one is waited for any more. The user has to sign in again.
        expect(await browse(server.signIn(opened.at(-1)!))).toBeNull()
      }
      await app.flush()
      expect([...server.to(TOKEN_PATH), ...other.seen]).toEqual([])
      // The address the browser came back to has the code in it.
      expect(logged.join('\n')).not.toMatch(/code-|\/callback/)
    })

    it('signs in as ever when the answer names it', async () => {
      await start()
      await signIn()
      expect(session()).toMatchObject({ state: 'signed-in', failure: null })
      expect(server.to(TOKEN_PATH).map(({ form }) => Object.keys(form))).toEqual([
        ['grant_type', 'client_id', 'redirect_uri', 'code', 'code_verifier', 'bind_pk'],
      ])
    })
  })

  it.each<[string, InstanceSignInFailure]>([
    ['access_denied', 'cancelled'],
    ['account_disabled', 'disabled'],
    ['client_upgrade_required', 'upgrade-required'],
    ['group_not_allowed', 'not-provisioned'],
    ['provider_failed', 'provider-failed'],
    ['server_error', 'service'],
    ['constructor', 'service'],
  ])('is told why the server it began at let nobody in, as for %s', async (error, failure) => {
    server.minimumClientVersion = '2.0.0'
    await start()
    await app.signIn(id)
    expect(await browse(server.signIn(opened[0]!, { error }))).not.toBeNull()
    await app.flush()
    expect(session().failure).toBe(failure)
    if (failure === 'upgrade-required') expect(session().minimumClientVersion).toBe('2.0.0')
    // The session says it.
    expect(told).toEqual([])
    expect(server.to(TOKEN_PATH)).toEqual([])
  })

  it('is settled by where it began, not by which server is open when the answer comes', async () => {
    await start()
    await app.signIn(id)
    await app.switchInstance(other.instanceId)
    expect(await browse(server.signIn(opened[0]!, { iss: [other.origin] }))).toBe(400)
    expect(session()).toMatchObject({ state: 'signed-out', failure: 'wrong-server' })

    await app.signIn(id)
    await app.switchInstance(OFFICIAL_INSTANCE_ID)
    expect(await browse(server.signIn(opened[1]!))).toBe(200)
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
  })

  it('leaves the sign-in from before as it was when it was not the right one', async () => {
    await leaveSignedIn(server, userDataPath, keychain.cipher)
    await start()
    const accessToken = app.getAccessToken(id)
    await app.signIn(id)
    expect(await browse(server.signIn(opened[0]!, { iss: [other.origin] }))).toBe(400)
    await app.flush()
    expect(app.getAccessToken(id)).toBe(accessToken)
    expect(session()).toMatchObject({ state: 'signed-in', failure: null })
    expect(existsSync(file)).toBe(true)
  })
})

describe('a sign-in that is cancelled', () => {
  async function expectSignedOut(): Promise<void> {
    await app.flush()
    expect(app.getAccessToken(id)).toBeNull()
    expect(session()).toMatchObject({ state: 'signed-out', account: null, failure: null })
    expect(existsSync(file)).toBe(false)
    expect(existsSync(instanceAccountFilePath(userDataPath, server.saved.storageKey))).toBe(false)
    expect(broughtToFront).toBe(0)
    expect(server.sessions.filter(({ over }) => over !== 'signed_out')).toEqual([])
  }

  it('does not sign in when the browser comes back after that', async () => {
    await start()
    await app.signIn(id)
    const back = server.signIn(opened[0]!)
    app.cancelSignIn(id)
    expect(await browse(back)).not.toBe(200)
    expect(server.to(TOKEN_PATH)).toEqual([])
    await expectSignedOut()
  })

  it.each([
    ['the server says whether it renews sign-ins', INFO_PATH],
    ['the browser has come back and the code is exchanged', TOKEN_PATH],
    ['the server says who signed in', ME_PATH],
  ])('does not sign in either when that happens while %s', async (_, during) => {
    await start()
    server.wayBack = (request) => {
      if (request.path === during) app.cancelSignIn(id)
    }
    await app.signIn(id)
    for (const url of opened) expect(await browse(server.signIn(url))).not.toBe(200)
    expect(server.to(during)).toHaveLength(1)
    await expectSignedOut()
  })

  it('is given back before the app quits', async () => {
    await start()
    await app.signIn(id)
    let arrive = (): void => {}
    const underWay = new Promise<void>((resolve) => (arrive = resolve))
    server.wayBack = ({ path }) => (path === TOKEN_PATH ? underWay : undefined)
    void browse(server.signIn(opened[0]!))
    await vi.waitFor(() => expect(server.to(TOKEN_PATH)).toHaveLength(1))

    app.stop()
    setImmediate(arrive)
    await app.flush()
    expect(server.sessions.map(({ over }) => over)).toEqual(['signed_out'])
    expect(existsSync(file)).toBe(false)
  })

  it.each([TOKEN_PATH, ME_PATH])(
    'leaves the sign-in from before as it was, at %s',
    async (during) => {
      await leaveSignedIn(server, userDataPath, keychain.cipher)
      await start()
      const accessToken = app.getAccessToken(id)
      server.accountId = 'account-2'
      server.wayBack = (request) => {
        if (request.path === during) app.cancelSignIn(id)
      }
      await app.signIn(id)
      await browse(server.signIn(opened[0]!))
      await app.flush()
      expect(app.getAccessToken(id)).toBe(accessToken)
      expect(session()).toMatchObject({ state: 'signed-in', account: { id: 'account-1' } })
      expect(existsSync(file)).toBe(true)
      expect(server.sessions.map(({ over }) => over)).toEqual([null, 'signed_out'])
    },
  )

  it('cannot take the place of the one started after it', async () => {
    await start()
    await app.signIn(id)
    let arrive = (): void => {}
    const underWay = new Promise<void>((resolve) => (arrive = resolve))
    server.wayBack = ({ path }) => (path === TOKEN_PATH ? underWay : undefined)
    void browse(server.signIn(opened[0]!))
    await vi.waitFor(() => expect(server.to(TOKEN_PATH)).toHaveLength(1))

    server.wayBack = null
    server.accountId = 'account-2'
    await signIn()
    arrive()
    await app.flush()
    expect(session()).toMatchObject({ state: 'signed-in', account: { id: 'account-2' } })
    expect(server.sessions.map(({ over }) => over)).toEqual(['signed_out', null])
  })

  it('is over too when the server turns it down', async () => {
    await start()
    await app.signIn(id)
    server.answer = ({ path }) =>
      path === ME_PATH ? reply(403, { error: 'account_disabled' }) : null
    expect(await browse(server.signIn(opened[0]!))).toBe(403)
    await app.flush()
    expect(app.getAccessToken(id)).toBeNull()
    expect(session()).toMatchObject({ state: 'disabled', failure: 'disabled' })
    expect(server.sessions.map(({ over }) => over)).toEqual(['signed_out'])
  })
})
