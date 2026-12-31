import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createInstanceEgressFetch,
  OFFICIAL_INSTANCE_ID,
  type InstanceCompanyRecoveryKey,
  type ManagedDevicePolicy,
} from '@shared/instances'
import { fingerprint } from '@shared/team-crypto/identity'
import { generateDevice } from '@shared/team-crypto/suite'
import { ACCOUNT_URL, DOWNLOADS_URL, RELAY_URL } from '@shared/yuyu/brand'
import { guardYuyuFetch } from '@shared/yuyu-hosts'
import { Avatars, accountAvatarRequestUrl, avatarRequestUrl } from '../avatars'
import { BrowserExtensionUpdater } from '../browser/extension-updates'
import { SiteIcons } from '../browser/site-icons'
import { ClientNativePluginHost } from '../native-plugins/host'
import { readRelayFeatures } from '../relay-token'
import type { TeamReceiptKeys } from '../teams/manager'
import { guardedMarketCall } from '../yuyu/market'
import { InstanceManager, type InstanceManagerOptions } from './manager'
import * as storage from './storage'
import {
  instanceAccountFilePath,
  instancesRootDir,
  readInstanceCache,
  readInstanceRegistry,
  registryFilePath,
  writeInstanceCache,
} from './storage'

interface MockCompanyServer {
  instanceId: string
  origin: string
  certSha256: string
  policy?: Record<string, unknown>
  receiptKeys?: TeamReceiptKeys
  minimumClientVersion: string
  tokenStatus: number
  meInstanceIdOverride: string | null
  meAccountDisabled: boolean
  revokedTokens: string[]
  /** The sign-ins that came with a request. */
  bearers: string[]
  companyRecoveryKey?: InstanceCompanyRecoveryKey
  invitePreviewHits: Array<{ query: string; body: Record<string, unknown> }>
  rotateCert: () => Promise<string>
  close: () => Promise<void>
}

let rootTmp: string

function makeSelfSigned(cn: string): { key: string; cert: string } {
  const dir = mkdtempSync(join(rootTmp, 'cert-'))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  const confPath = join(dir, 'openssl.cnf')
  writeFileSync(
    confPath,
    [
      '[req]',
      'distinguished_name=dn',
      'x509_extensions=v3_req',
      'prompt=no',
      '[dn]',
      `CN=${cn}`,
      'O=Mock Corp',
      '[v3_req]',
      `subjectAltName=IP:${cn}`,
      'basicConstraints=CA:FALSE',
      'keyUsage=digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
    ].join('\n'),
  )
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '30',
    '-config',
    confPath,
  ])
  return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8') }
}

async function createMockCompanyServer(options: {
  instanceId: string
  name: string
  accountId: string
  minimumClientVersion?: string
  policy?: Record<string, unknown>
}): Promise<MockCompanyServer> {
  let pair = makeSelfSigned('127.0.0.1')
  const state: MockCompanyServer = {
    instanceId: options.instanceId,
    origin: '',
    certSha256: '',
    policy: options.policy,
    minimumClientVersion: options.minimumClientVersion ?? '0.2.0',
    tokenStatus: 200,
    meInstanceIdOverride: null,
    meAccountDisabled: false,
    revokedTokens: [],
    bearers: [],
    invitePreviewHits: [],
    rotateCert: async () => '',
    close: async () => {},
  }

  const server = https.createServer({ key: pair.key, cert: pair.cert }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url ?? '/', state.origin)
      if (req.headers.authorization) state.bearers.push(req.headers.authorization)

      if (req.method === 'GET' && url.pathname === '/api/v1/instance') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            instanceId: state.instanceId,
            mode: 'self-hosted',
            name: options.name,
            companyRecoveryKey: state.companyRecoveryKey,
            identityProviders: [
              {
                type: 'oidc',
                issuer: 'https://sso.mock-corp.example',
                start: '/api/auth/oidc/start',
              },
            ],
            endpoints: {
              account: state.origin,
              token: '/api/oauth/token',
              revoke: '/api/oauth/revoke',
              me: '/api/v1/me',
            },
            minimumClientVersion: state.minimumClientVersion,
            modules: ['account'],
            egress: 'internal',
            recovery: state.companyRecoveryKey ? 'company-optional' : 'members-only',
            ...(state.policy ? { policy: state.policy } : {}),
            ...state.receiptKeys,
          }),
        )
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/oauth/token') {
        if (state.tokenStatus === 426) {
          res.writeHead(426, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'upgrade_required', minimumClientVersion: '9.0.0' }))
          return
        }
        if (state.tokenStatus !== 200) {
          res.writeHead(state.tokenStatus, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'account_disabled' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            access_token: `yca_${options.accountId}_token`,
            token_type: 'Bearer',
            expires_in: 900,
          }),
        )
        return
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/me') {
        if (state.meAccountDisabled) {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'account_disabled' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            instanceId: state.meInstanceIdOverride ?? state.instanceId,
            account: {
              id: options.accountId,
              instanceAdmin: false,
              name: `${options.name} User`,
              email: `${options.accountId}@hidden.invalid`,
            },
          }),
        )
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/oauth/revoke') {
        const params = new URLSearchParams(rawBody)
        const tok = params.get('token')
        if (tok) state.revokedTokens.push(tok)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/team-invites/preview') {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>
        state.invitePreviewHits.push({ query: url.search, body: parsed })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            teamId: '11111111-1111-4111-8111-111111111111',
            teamName: 'Payments Team',
            inviterId: '22222222-2222-4222-8222-222222222222',
            inviterName: 'Lin Xiao',
            projectId: '33333333-3333-4333-8333-333333333333',
            projectCode: 'PAY-01',
            recovery: 'company-optional',
            expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
          }),
        )
        return
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/team-invites/claim') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            teamId: '11111111-1111-4111-8111-111111111111',
            status: 'active',
          }),
        )
        return
      }

      res.writeHead(404)
      res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected IPv4 address')
  state.origin = `https://127.0.0.1:${addr.port}`

  const { inspectServerCertificate } = await import('./tls')
  state.certSha256 = (await inspectServerCertificate(state.origin)).sha256

  state.rotateCert = async () => {
    pair = makeSelfSigned('127.0.0.1')
    server.setSecureContext({ key: pair.key, cert: pair.cert })
    state.certSha256 = (await inspectServerCertificate(state.origin)).sha256
    return state.certSha256
  }
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return state
}

const silentLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
}

/** A manager for the servers `s<n>.corp.example`, whose certificates this computer trusts. */
async function loadWithTrustedServers(
  userDataPath = mkdtempSync(join(rootTmp, 'ud-trusted-')),
  aliases: Record<number, number> = {},
) {
  const originOf = (n: number) => `https://s${n}.corp.example`
  const idOf = (n: number) => `00000000-0000-4000-8000-${String(aliases[n] ?? n).padStart(12, '0')}`
  const inspectCertificate = vi.fn(async (origin: string) => ({
    sha256: '1'.repeat(64),
    spkiSha256: 'spki',
    subject: `CN=${new URL(origin).hostname}`,
    issuer: 'CN=Public CA',
    dnsNames: [new URL(origin).hostname],
    validFrom: '2026-01-01T00:00:00Z',
    validTo: '2036-01-01T00:00:00Z',
    authorized: true,
    authorizationError: null,
    hostnameMatch: true,
    expired: false,
    notYetValid: false,
    selfSigned: false,
  }))
  const manager = await InstanceManager.load({
    userDataPath,
    clientVersion: '0.2.5',
    officialAccountOrigin: ACCOUNT_URL,
    openBrowser: async () => {},
    bringToFront: () => {},
    failureText: () => 'failed',
    changed: () => {},
    log: silentLog as never,
    managedPolicyPath: join(userDataPath, 'no-managed.json'),
    inspectCertificate,
    createProbedFetch: (origin) => async () =>
      Response.json({
        schemaVersion: 1,
        instanceId: idOf(Number(/\d+/.exec(origin)![0])),
        mode: 'self-hosted',
        name: 'Corp',
        identityProviders: [
          { type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' },
        ],
        endpoints: {
          account: origin,
          token: '/api/oauth/token',
          revoke: '/api/oauth/revoke',
          me: '/api/v1/me',
        },
        minimumClientVersion: '0.2.0',
        modules: ['account'],
        egress: 'internal',
        recovery: 'members-only',
      }),
  })
  const probe = (n: number) => manager.probeServer(originOf(n))
  const trust = (n: number, activate = false) =>
    manager.trustAndAddServer({ origin: originOf(n), instanceId: idOf(n), activate })
  return { manager, userDataPath, inspectCertificate, idOf, probe, trust }
}

/** Where the browser goes once the server that `startUrl` is at has signed the user in. */
function wayBack(startUrl: string): string {
  const { origin, searchParams } = new URL(startUrl)
  const state = searchParams.get('state')!
  const answer = new URLSearchParams({ code: 'test-code', iss: origin, state })
  return `${searchParams.get('redirect_uri')!}?${answer}`
}

/** A registry with one company server, which this computer is signed in to. */
async function signedInTo(server: MockCompanyServer, userDataPath: string) {
  const { origin, instanceId, certSha256: expectedSha256 } = server
  const manager = await InstanceManager.load({
    userDataPath,
    clientVersion: '0.2.5',
    officialAccountOrigin: ACCOUNT_URL,
    openBrowser: async (url) => {
      void fetch(wayBack(url)).catch(() => {})
    },
    bringToFront: () => {},
    failureText: () => 'failed',
    changed: () => {},
    log: silentLog as never,
    managedPolicyPath: join(userDataPath, 'no-managed.json'),
  })
  await manager.probeServer(origin)
  await manager.trustAndAddServer({ origin, instanceId, expectedSha256 })
  await manager.signIn(instanceId)
  await vi.waitFor(() => expect(manager.snapshot().accounts[instanceId]?.state).toBe('signed-in'), {
    timeout: 5_000,
  })
  // It is signed in before what it keeps of that is on disk.
  await manager.flush()
  return manager
}

/** Makes every save of the server list fail until the returned function runs. */
function blockSaving(userDataPath: string): () => void {
  const path = registryFilePath(userDataPath)
  rmSync(path)
  mkdirSync(path)
  return () => rmSync(path, { recursive: true })
}

beforeAll(() => {
  rootTmp = mkdtempSync(join(tmpdir(), 'yuyu-inst-mgr-'))
})

afterAll(() => {
  rmSync(rootTmp, { recursive: true, force: true })
})

describe('InstanceManager: cert pinning, per-instance isolation, OIDC, policy, and zero official egress', () => {
  it('isolates accounts, tokens, and caches per instance and enforces cert change confirmation', async () => {
    const serverA = await createMockCompanyServer({
      instanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Corp Alpha',
      accountId: 'acct-alpha',
    })
    const serverB = await createMockCompanyServer({
      instanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Corp Beta',
      accountId: 'acct-beta',
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-iso-'))
    const secrets: string[] = []
    let lastBrowserUrl = ''

    const manager = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async (url) => {
        lastBrowserUrl = url
        // Simulate IdP redirecting back to local loopback callback asynchronously,
        // matching real shell.openExternal() which returns before the browser finishes sign-in.
        void fetch(wayBack(url)).catch(() => undefined)
      },
      bringToFront: () => {},
      failureText: () => 'failed',
      registerSecret: (s) => secrets.push(s),
      changed: () => {},
      log: silentLog as never,
    })

    try {
      // 1. Probe server A -> requires explicit fingerprint for self-signed cert.
      const probeA = await manager.probeServer(serverA.origin)
      expect(probeA.ok).toBe(true)
      expect(probeA.comparison).toBe('untrusted-new')

      const missingFp = await manager.trustAndAddServer({
        origin: serverA.origin,
        instanceId: serverA.instanceId,
      })
      expect(missingFp.ok).toBe(false)
      if (!missingFp.ok) expect(missingFp.code).toBe('fingerprint-required')

      const wrongFp = await manager.trustAndAddServer({
        origin: serverA.origin,
        instanceId: serverA.instanceId,
        expectedSha256: '0'.repeat(64),
      })
      expect(wrongFp.ok).toBe(false)
      if (!wrongFp.ok) expect(wrongFp.code).toBe('fingerprint-mismatch')

      const trustedA = await manager.trustAndAddServer({
        origin: serverA.origin,
        instanceId: serverA.instanceId,
        expectedSha256: serverA.certSha256,
        activate: true,
      })
      expect(trustedA.ok).toBe(true)

      // 2. Complete C1 OIDC sign-in on server A; placeholder .invalid email must stay hidden.
      await manager.signIn(serverA.instanceId)
      await vi.waitFor(() => {
        expect(manager.snapshot().accounts[serverA.instanceId]?.state).toBe('signed-in')
      })
      expect(lastBrowserUrl).toContain(`${serverA.origin}/api/auth/oidc/start`)
      expect(manager.getAccessToken(serverA.instanceId)).toBe('yca_acct-alpha_token')
      expect(manager.snapshot().accounts[serverA.instanceId]?.account?.email).toBeNull()

      // Write isolated cache entry for server A.
      const instA = manager.snapshot().instances.find((i) => i.id === serverA.instanceId)!
      await writeInstanceCache(userDataPath, instA.storageKey, 'teams', { team: 'AlphaOnly' })

      // 3. Invite preview sends fragment token strictly in JSON body, never in query, and redacts it.
      const inviteSecret = 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2H1g0F9e'
      const preview = await manager.previewInvite(`${serverA.origin}/team/invite#${inviteSecret}`)
      expect(preview.ok).toBe(true)
      expect(secrets).toContain(inviteSecret)
      expect(serverA.invitePreviewHits).toHaveLength(1)
      expect(serverA.invitePreviewHits[0]!.query).toBe('')
      expect(serverA.invitePreviewHits[0]!.body).toEqual({ token: inviteSecret })

      // 4. Add and switch to server B -> server A's in-memory token is wiped and caches stay isolated.
      const probeB = await manager.probeServer(serverB.origin)
      expect(probeB.ok).toBe(true)
      const trustedB = await manager.trustAndAddServer({
        origin: serverB.origin,
        instanceId: serverB.instanceId,
        expectedSha256: serverB.certSha256,
        activate: true,
      })
      expect(trustedB.ok).toBe(true)
      expect(manager.getAccessToken(serverA.instanceId)).toBeNull()
      const instB = manager.snapshot().instances.find((i) => i.id === serverB.instanceId)!
      expect(instB.storageKey).not.toBe(instA.storageKey)
      expect(await readInstanceCache(userDataPath, instB.storageKey, 'teams')).toBeNull()

      // 5. Rotate certificate on server A -> probe flags changed-mismatch and requires explicit confirmation.
      const newSha = await serverA.rotateCert()
      const reProbe = await manager.probeServer(serverA.origin)
      expect(reProbe.ok).toBe(true)
      expect(reProbe.comparison).toBe('changed-mismatch')
      expect(reProbe.previousCertificate?.sha256).not.toBe(newSha)

      const noConfirm = await manager.trustAndAddServer({
        origin: serverA.origin,
        instanceId: serverA.instanceId,
        expectedSha256: newSha,
      })
      expect(noConfirm.ok).toBe(false)
      if (!noConfirm.ok) expect(noConfirm.code).toBe('change-confirmation-required')

      const confirmed = await manager.trustAndAddServer({
        origin: serverA.origin,
        instanceId: serverA.instanceId,
        expectedSha256: newSha,
        confirmedCertificateChange: true,
      })
      expect(confirmed.ok).toBe(true)
    } finally {
      manager.stop()
      await serverA.close()
      await serverB.close()
    }
  })

  it('takes no company server or device policy from the disk while the team edition is off', async () => {
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-off-'))
    const managedPolicyPath = join(userDataPath, 'managed-policy.json')
    const policy: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      disallowPersonalSpace: true,
    }
    writeFileSync(managedPolicyPath, JSON.stringify(policy))
    const load = (disabled: boolean) =>
      InstanceManager.load({
        userDataPath,
        clientVersion: '0.2.5',
        officialAccountOrigin: ACCOUNT_URL,
        managedPolicyPath,
        disabled,
        openBrowser: async () => {},
        bringToFront: () => {},
        failureText: () => 'failed',
        changed: () => {},
        log: silentLog as never,
      })

    expect((await load(false)).effectivePolicy().allowPersonalSpace).toBe(false)
    const off = await load(true)
    expect(off.snapshot()).toMatchObject({ activeInstanceId: OFFICIAL_INSTANCE_ID, instances: [] })
    expect(off.effectivePolicy()).toMatchObject({ allowPersonalSpace: true, blockedReason: null })
    expect(off.isPrivateInstanceActive()).toBe(false)
  })

  it('enforces disallowPersonalSpace policy and guarantees ZERO requests to official or public domains', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      name: 'Locked Corp',
      accountId: 'acct-locked',
      policy: {
        policyVersion: 1,
        disallowPersonalSpace: true,
      },
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-egress-'))
    const managedPath = join(userDataPath, 'managed-policy.json')
    const managedPolicy: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      disallowPersonalSpace: true,
      lockedInstanceOrigin: server.origin,
      lockedInstanceId: server.instanceId,
      lockedCertificateSha256: server.certSha256,
    }
    writeFileSync(managedPath, JSON.stringify(managedPolicy))

    const manager = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      managedPolicyPath: managedPath,
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog as never,
    })

    try {
      // Probe & trust locked managed server.
      const probe = await manager.probeServer(server.origin)
      expect(probe.ok).toBe(true)
      const added = await manager.trustAndAddServer({
        origin: server.origin,
        instanceId: server.instanceId,
        expectedSha256: server.certSha256,
        activate: true,
      })
      expect(added.ok).toBe(true)

      // Policy enforcement: switching back to personal/official space is blocked.
      const switchPersonal = await manager.switchInstance(OFFICIAL_INSTANCE_ID)
      expect(switchPersonal.ok).toBe(false)
      if (!switchPersonal.ok) expect(switchPersonal.code).toBe('personal-space-disabled')

      // Managed locked server cannot be removed.
      const removed = await manager.removeInstance(server.instanceId)
      expect(removed.ok).toBe(false)

      // Zero official/public egress proof across all main-process network surfaces:
      const officialSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
        async () => new Response('{}', { status: 200 }),
      )
      const cloudOn = () => manager.allowsOfficialCloud()
      const guardedAccountFetch = createInstanceEgressFetch(
        guardYuyuFetch(officialSpy, cloudOn, [ACCOUNT_URL]),
        () => manager.egressState(),
      )

      // 1. Account / relay / download official endpoints
      await expect(guardedAccountFetch(`${ACCOUNT_URL}/api/v1/me`, {})).rejects.toThrow()
      await expect(guardedAccountFetch(`${RELAY_URL}/v1/regions`, {})).rejects.toThrow()
      await expect(guardedAccountFetch(`${DOWNLOADS_URL}/sources.json`, {})).rejects.toThrow()

      // 2. Marketplace anonymous & authenticated calls
      const marketRes = await guardedMarketCall(
        { kind: 'directory' },
        {
          account: () => null,
          revokePublishing: () => {},
          base: ACCOUNT_URL,
          fetch: guardedAccountFetch,
          withToken: () => Promise.reject(new Error('signed out')),
          signedOut: () => true,
          allowAnonymous: () => cloudOn() && manager.allowsOfficialMarketplace(),
        },
      )
      expect('error' in marketRes).toBe(true)

      // 3. Avatars (GitHub, Gravatar, Google, official)
      const avatars = new Avatars(guardedAccountFetch, (raw) =>
        manager.allowsExternalAvatars() ? avatarRequestUrl(raw) : null,
      )
      const accountAvatars = new Avatars(guardedAccountFetch, (raw) =>
        manager.allowsExternalAvatars() ? accountAvatarRequestUrl(raw, ACCOUNT_URL) : null,
      )
      expect(await avatars.load('https://avatars.githubusercontent.com/u/1')).toBeNull()
      expect(await accountAvatars.load('https://lh3.googleusercontent.com/a/test')).toBeNull()

      // 4. Site icons (favicons & Google favicon fallback)
      const siteIcons = SiteIcons.open(userDataPath, {
        fetch: officialSpy as never,
        changed: () => {},
        allowExternalIcons: () => manager.allowsSiteIcons(),
      })
      await siteIcons.link('https://example.com/article')
      await siteIcons.favicons('https://example.com', ['https://example.com/favicon.ico'])

      // 5. Browser extension updater (mirror & GitHub Releases fallback)
      const extUpdater = new BrowserExtensionUpdater({
        appVersion: '0.2.5',
        platform: 'darwin',
        arch: 'arm64',
        fetch: guardedAccountFetch,
        publicUpdatesAllowed: () => manager.allowsPublicUpdates(),
        settings: () => ({
          updates: {
            automatic: 'download',
            channel: 'stable',
            source: 'auto',
            autoUpdateSafeExtensions: true,
            checkAgents: true,
          },
          cloud: { enabled: true, marketplaceCatalog: false },
        }),
        appState: {
          get: () => ({ dismissedBrowserExtensionUpdate: null }) as never,
          update: () => {},
        },
        listInstances: () => [],
        downloadsDir: () => userDataPath,
        revealPath: () => {},
        onChanged: () => {},
        log: () => {},
      })
      await extUpdater.check({ manual: true })

      // Strict zero-request proof: underlying public transport was NEVER invoked.
      expect(officialSpy).not.toHaveBeenCalled()
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('S1: never returns importedFingerprint for yuyu://server links or rotated certificates (changed-mismatch)', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      name: 'S1 Corp',
      accountId: 'acct-s1',
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-s1-'))
    const manager = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog,
      managedPolicyPath: join(userDataPath, 'no-managed.json'),
      originOptions: { allowLoopbackHttp: true },
    })

    try {
      // Deep link carrying sha256 must NOT prefill importedFingerprint.
      const deepProbe = await manager.probeServer(
        `yuyu://server?origin=${encodeURIComponent(server.origin)}&sha256=${server.certSha256}`,
      )
      expect(deepProbe.ok).toBe(true)
      expect(deepProbe.importedFingerprint).toBeNull()

      // Trust initial certificate normally.
      const added = await manager.trustAndAddServer({
        origin: server.origin,
        instanceId: server.instanceId,
        expectedSha256: server.certSha256,
        activate: true,
      })
      expect(added.ok).toBe(true)

      // Rotate certificate -> even JSON setup text with the new fingerprint must NOT auto-fill on changed-mismatch.
      const rotatedSha = await server.rotateCert()
      const rotatedProbe = await manager.probeServer(
        JSON.stringify({ origin: server.origin, sha256: rotatedSha }),
      )
      expect(rotatedProbe.ok).toBe(true)
      expect(rotatedProbe.comparison).toBe('changed-mismatch')
      expect(rotatedProbe.importedFingerprint).toBeNull()
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('S3: enforces managedPolicy.lockedCertificateSha256 at startup and on every runtime request for saved instances', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
      name: 'S3 Corp',
      accountId: 'acct-s3',
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-s3-'))
    const managedPath = join(userDataPath, 'managed-policy.json')

    // 1. User adds server BEFORE managed policy locks a different certificate.
    const manager1 = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog,
      managedPolicyPath: managedPath,
      originOptions: { allowLoopbackHttp: true },
    })
    try {
      const p = await manager1.probeServer(server.origin)
      expect(p.ok).toBe(true)
      const added = await manager1.trustAndAddServer({
        origin: server.origin,
        instanceId: server.instanceId,
        expectedSha256: server.certSha256,
        activate: true,
      })
      expect(added.ok).toBe(true)
    } finally {
      manager1.stop()
    }

    // 2. IT deploys managed-policy.json locking a different certificate SHA-256.
    const expectedManagedSha = 'f'.repeat(64)
    const managedPolicy: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      disallowPersonalSpace: true,
      lockedInstanceOrigin: server.origin,
      lockedInstanceId: server.instanceId,
      lockedCertificateSha256: expectedManagedSha,
    }
    writeFileSync(managedPath, JSON.stringify(managedPolicy))

    // 3. Reloading must fail closed on the saved instance and reject requests against the old cert.
    const manager2 = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog,
      managedPolicyPath: managedPath,
      originOptions: { allowLoopbackHttp: true },
    })
    try {
      const snap = manager2.snapshot()
      expect(snap.accounts[server.instanceId]?.failure).toBe('certificate-changed')

      // Attempting any runtime fetch (e.g. invite preview after injecting a token or probing via runtime)
      // must fail with certificate-changed rather than trusting the stale saved certificate.
      const signInResult = await manager2.previewInvite(`${server.origin}/team/invite#tok-s3`)
      // Without token it returns needs-sign-in or certificate-changed; force a check via signIn/token or verify instanceFetch rejects old cert:
      expect(signInResult.ok).toBe(false)
      // Directly verify runtime TLS refuses the old certificate even if we sign in or call instanceFetch:
      const startUrls: string[] = []
      const manager3 = await InstanceManager.load({
        userDataPath,
        clientVersion: '0.2.5',
        officialAccountOrigin: ACCOUNT_URL,
        openBrowser: async (url) => {
          startUrls.push(url)
          void fetch(wayBack(url)).catch(() => {})
        },
        bringToFront: () => {},
        failureText: () => 'failed',
        changed: () => {},
        log: silentLog,
        managedPolicyPath: managedPath,
        originOptions: { allowLoopbackHttp: true },
      })
      try {
        await manager3.signIn(server.instanceId)
        await vi.waitFor(
          () => {
            const s = manager3.snapshot().accounts[server.instanceId]
            expect(s?.state).not.toBe('signing-in')
          },
          { timeout: 5_000 },
        )
        const afterSignIn = manager3.snapshot().accounts[server.instanceId]
        expect(afterSignIn?.state).not.toBe('signed-in')
        expect(afterSignIn?.failure).toBe('certificate-changed')
      } finally {
        manager3.stop()
      }
    } finally {
      manager2.stop()
      await server.close()
    }
  })

  it('S4: blocks native plugin downloads and official relay feature reads under private egress', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'cccccccc-3333-4333-8333-cccccccccccc',
      name: 'S4 Corp',
      accountId: 'acct-s4',
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-s4-'))
    const manager = await InstanceManager.load({
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async () => {},
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog,
      managedPolicyPath: join(userDataPath, 'no-managed.json'),
      originOptions: { allowLoopbackHttp: true },
    })

    try {
      const p = await manager.probeServer(server.origin)
      expect(p.ok).toBe(true)
      await manager.trustAndAddServer({
        origin: server.origin,
        instanceId: server.instanceId,
        expectedSha256: server.certSha256,
        activate: true,
      })

      const publicFetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
        async () => new Response('{}', { status: 200 }),
      )
      const guardedFetch = createInstanceEgressFetch(publicFetchSpy, () => manager.egressState())

      // 1. ClientNativePluginHost must not touch network when downloads are disallowed.
      const nativePlugins = new ClientNativePluginHost({
        baseDir: join(userDataPath, 'native-plugins'),
        appVersion: '0.2.5',
        platform: 'darwin',
        arch: 'arm64',
        route: () => ({ downloadSource: 'auto', cloudEnabled: false }),
        fetcher: guardedFetch as never,
        allowDownloads: () => manager.allowsNativePluginDownloads(),
      })
      await nativePlugins.init()
      await nativePlugins.checkForUpdates()
      await expect(nativePlugins.install('dynamic-island')).rejects.toThrow()
      expect(publicFetchSpy).not.toHaveBeenCalled()

      // 2. readRelayFeatures with guarded fetcher must reject before touching network.
      await expect(
        readRelayFeatures(RELAY_URL, guardedFetch as unknown as typeof fetch),
      ).rejects.toThrow()
      expect(publicFetchSpy).not.toHaveBeenCalled()
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('S5 & F3: revokes server token on switch, transitions state to expired, and omits signInUrl unless openBrowser fails', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'dddddddd-4444-4444-8444-dddddddddddd',
      name: 'S5 Corp',
      accountId: 'acct-s5',
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-s5-'))
    let shouldFailOpen = false
    let signInSnapshotDuringOpen: string | null | undefined

    const options: InstanceManagerOptions = {
      userDataPath,
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      openBrowser: async (url) => {
        if (shouldFailOpen) throw new Error('no browser')
        // Capture snapshot right when openBrowser runs (during signing-in)
        signInSnapshotDuringOpen = manager.snapshot().accounts[server.instanceId]?.signInUrl
        void fetch(wayBack(url)).catch(() => {})
      },
      bringToFront: () => {},
      failureText: () => 'failed',
      changed: () => {},
      log: silentLog,
      managedPolicyPath: join(userDataPath, 'no-managed.json'),
      originOptions: { allowLoopbackHttp: true },
    }
    const manager = await InstanceManager.load(options)

    try {
      const p = await manager.probeServer(server.origin)
      expect(p.ok).toBe(true)
      await manager.trustAndAddServer({
        origin: server.origin,
        instanceId: server.instanceId,
        expectedSha256: server.certSha256,
        activate: true,
      })

      await manager.signIn(server.instanceId)
      await vi.waitFor(
        () => expect(manager.snapshot().accounts[server.instanceId]?.state).toBe('signed-in'),
        { timeout: 5_000 },
      )

      // S5: Normal browser sign-in must not broadcast signInUrl in IPC snapshots.
      expect(signInSnapshotDuringOpen ?? null).toBeNull()

      // S5 & F3: Switching away must revoke token on the server AND transition UI state to expired.
      const sw = await manager.switchInstance(OFFICIAL_INSTANCE_ID)
      expect(sw.ok).toBe(true)
      expect(server.revokedTokens).toContain('yca_acct-s5_token')
      expect(manager.snapshot().accounts[server.instanceId]?.state).toBe('expired')
      expect(manager.snapshot().accounts[server.instanceId]?.expiresAt).toBeNull()

      // Its teams stay readable from what was saved, so the account is still known, also after a start.
      const known = (from: InstanceManager) =>
        from.teamAccounts().find((a) => a.instanceId === server.instanceId)
      expect(known(manager)).toMatchObject({ accountId: 'acct-s5', access: 'signed-out' })
      const restarted = await InstanceManager.load(options)
      expect(known(restarted)).toMatchObject({ accountId: 'acct-s5', access: 'signed-out' })
      restarted.stop()

      // Check that openBrowser failure DOES expose signInUrl for manual copy.
      shouldFailOpen = true
      await manager.switchInstance(server.instanceId)
      const { snapshot: failedSnap } = await manager.signIn(server.instanceId)
      expect(failedSnap.accounts[server.instanceId]?.failure).toBe('local')
      expect(failedSnap.accounts[server.instanceId]?.signInUrl).toContain(server.origin)
      manager.cancelSignIn(server.instanceId)
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('gives what signs in to a server to no other address that takes its place', async () => {
    const instanceId = 'ffffffff-7777-4777-8777-ffffffffffff'
    const [before, after] = await Promise.all([
      createMockCompanyServer({ instanceId, name: 'Here Corp', accountId: 'acct-here' }),
      createMockCompanyServer({ instanceId, name: 'There Corp', accountId: 'acct-there' }),
    ])
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-moved-'))
    const manager = await signedInTo(before, userDataPath)
    try {
      const { origin, certSha256: expectedSha256 } = after
      const move = async () => {
        await manager.probeServer(origin)
        const confirmed = { expectedSha256, confirmedCertificateChange: true }
        return manager.trustAndAddServer({ origin, instanceId, ...confirmed })
      }
      const allowSaving = blockSaving(userDataPath)
      await expect(move()).rejects.toThrow()
      expect(manager.getAccessToken(instanceId)).toBe('yca_acct-here_token')
      allowSaving()

      expect(await move()).toMatchObject({ ok: true, instance: { origin } })
      expect(manager.snapshot().accounts[instanceId]?.state).toBe('signed-out')
      expect(await manager.resolveTeamTransport(instanceId)).toBeNull()
      await manager.checkSession(instanceId)
      expect(after.bearers).toEqual([])
      expect(before.revokedTokens).toEqual(['yca_acct-here_token'])
    } finally {
      manager.stop()
      await Promise.all([before.close(), after.close()])
    }
  })

  it.each(['before', 'after'])(
    'signs out of a server that moved to the address of one added %s it, and out of that one',
    async (added) => {
      const [moving, gone] = await Promise.all([
        createMockCompanyServer({
          instanceId: 'cccccccc-7777-4777-8777-ffffffffffff',
          name: 'Moving Corp',
          accountId: 'acct-moving',
        }),
        createMockCompanyServer({
          instanceId: 'dddddddd-7777-4777-8777-ffffffffffff',
          name: 'Gone Corp',
          accountId: 'acct-gone',
        }),
      ])
      const { instanceId } = moving
      const { instanceId: goneId, origin } = gone
      const userDataPath = mkdtempSync(join(rootTmp, 'ud-two-'))
      const [first, second] = added === 'before' ? [gone, moving] : [moving, gone]
      const manager = await signedInTo(first, userDataPath)
      const add = async (server: MockCompanyServer, activate: boolean) => {
        const { origin, instanceId, certSha256: expectedSha256 } = server
        await manager.probeServer(origin)
        return manager.trustAndAddServer({ origin, instanceId, expectedSha256, activate })
      }
      try {
        const saved = () => manager.snapshot().instances.map((item) => [item.id, item.origin])
        const tokens = () => [instanceId, goneId].map((id) => manager.getAccessToken(id))
        const both = ['yca_acct-moving_token', 'yca_acct-gone_token']
        await add(second, false)
        await manager.signIn(second.instanceId)
        await vi.waitFor(() => expect(tokens()).toEqual(both), { timeout: 5_000 })
        const servers = saved()

        gone.instanceId = instanceId
        gone.bearers = []
        const allowSaving = blockSaving(userDataPath)
        await expect(add(gone, true)).rejects.toThrow()
        expect(saved()).toEqual(servers)
        expect(tokens()).toEqual(both)
        allowSaving()

        expect(await add(gone, true)).toMatchObject({ ok: true })
        expect(saved()).toEqual([[instanceId, origin]])
        expect(tokens()).toEqual([null, null])
        expect(manager.snapshot().accounts).toMatchObject({ [instanceId]: { state: 'signed-out' } })
        expect(manager.snapshot().accounts).not.toHaveProperty(goneId)
        await Promise.all([manager.checkSession(instanceId), manager.checkSession(goneId)])
        expect(gone.bearers).toEqual([])
        expect(gone.revokedTokens).toEqual([])
        expect(moving.revokedTokens).toEqual(['yca_acct-moving_token'])
      } finally {
        manager.stop()
        await Promise.all([moving.close(), gone.close()])
      }
    },
  )

  it('learns which company recovery key a server names now, and only from that server', async () => {
    const newKey = () => {
      const { sign, kem } = generateDevice()
      const [signPk, kemPk] = [sign, kem].map((key) => Buffer.from(key).toString('base64'))
      return { signPk: signPk!, kemPk: kemPk!, fingerprint: fingerprint({ sign, kem }) }
    }
    const instanceId = 'aaaaaaaa-7777-4777-8777-ffffffffffff'
    const accountId = 'acct-recovery'
    const server = await createMockCompanyServer({ instanceId, name: 'Recovery Corp', accountId })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-recovery-'))
    const manager = await signedInTo(server, userDataPath)
    const known = async () => (await manager.resolveTeamTransport(instanceId))?.companyRecoveryKey
    try {
      expect(await known()).toBeUndefined()
      const first = (server.companyRecoveryKey = newKey())
      await manager.probeServer(server.origin)
      expect(await known()).toEqual(first)
      // The next start has to find the server in what is saved from now on.
      await manager.switchInstance(instanceId)
      const { instances } = await readInstanceRegistry(userDataPath)
      expect(instances.map((saved) => saved.companyRecoveryKey)).toEqual([first])

      const second = (server.companyRecoveryKey = newKey())
      await manager.probeServer(server.origin)
      expect(await known()).toEqual(second)

      server.companyRecoveryKey = newKey()
      server.instanceId = 'bbbbbbbb-7777-4777-8777-ffffffffffff'
      expect(await manager.probeServer(server.origin)).toMatchObject({ ok: true })
      expect(await known()).toEqual(second)

      server.instanceId = instanceId
      await server.rotateCert()
      expect(await manager.probeServer(server.origin)).toMatchObject({
        comparison: 'changed-mismatch',
      })
      expect(await known()).toEqual(second)
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('refuses a 32nd company server before any request and still updates saved ones', async () => {
    const { manager, userDataPath, inspectCertificate, idOf, probe, trust } =
      await loadWithTrustedServers()
    try {
      for (let n = 1; n <= 30; n++) {
        await probe(n)
        expect(await trust(n)).toMatchObject({ ok: true })
      }

      // Both are checked while there is room for one, so saving has to refuse the second.
      expect(await probe(31)).toMatchObject({ ok: true })
      expect(await probe(32)).toMatchObject({ ok: true })
      expect(await trust(31)).toMatchObject({ ok: true })
      expect(await trust(32)).toMatchObject({ ok: false, code: 'server-limit' })

      // Once full, a new address is refused without contacting it.
      const inspections = inspectCertificate.mock.calls.length
      expect(await probe(32)).toMatchObject({ ok: false, errorCode: 'server-limit' })
      expect(inspectCertificate).toHaveBeenCalledTimes(inspections)

      expect(await probe(1)).toMatchObject({ ok: true })
      expect(await trust(1)).toMatchObject({ ok: true })
      const stored = await readInstanceRegistry(userDataPath)
      expect(stored.instances.map((item) => item.id)).toEqual(
        Array.from({ length: 31 }, (_, n) => idOf(n + 1)),
      )

      await manager.removeInstance(idOf(1))
      expect(await probe(32)).toMatchObject({ ok: true })
      expect(await trust(32)).toMatchObject({ ok: true })
    } finally {
      manager.stop()
    }
  })

  it('says what is wrong with an address without contacting it', async () => {
    const { manager, inspectCertificate } = await loadWithTrustedServers()
    const refused = [
      ['https://s1.corp.example/login', 'has-path'],
      ['it@s1.corp.example', 'has-path'],
      ['http://s1.corp.example', 'http-not-allowed'],
      ['ftp://s1.corp.example', 'invalid-url'],
      ['{"origin":"https://s1.corp.example"', 'invalid-config'],
      ['{"origin":', 'invalid-config'],
      ['"origin":', 'invalid-url'],
      [ACCOUNT_URL, 'official-service'],
      [JSON.stringify({ origin: RELAY_URL }), 'official-service'],
    ] as const
    try {
      for (const [address, errorCode] of refused) {
        expect(await manager.probeServer(address), address).toMatchObject({ ok: false, errorCode })
      }
      expect(inspectCertificate).not.toHaveBeenCalled()
    } finally {
      manager.stop()
    }
  })

  it('keeps nothing of a server it could not save, and saves it on the next try', async () => {
    const { manager, userDataPath, idOf, probe, trust } = await loadWithTrustedServers()
    const folder = instancesRootDir(userDataPath)
    const saved = async () => (await readInstanceRegistry(userDataPath)).instances
    try {
      // A file where the folder belongs makes every write fail.
      rmSync(folder, { recursive: true, force: true })
      writeFileSync(folder, '')
      await probe(1)
      await expect(trust(1, true)).rejects.toThrow()
      expect(manager.snapshot()).toMatchObject({
        activeInstanceId: OFFICIAL_INSTANCE_ID,
        instances: [],
      })
      expect(manager.allowsOfficialCloud()).toBe(true)

      rmSync(folder)
      expect(await trust(1, true)).toMatchObject({ ok: true })
      expect(manager.snapshot().activeInstanceId).toBe(idOf(1))
      expect(await saved()).toEqual(manager.snapshot().instances)

      // Checked again, it stays as it was saved.
      const before = manager.snapshot().instances
      await probe(1)
      rmSync(folder, { recursive: true })
      writeFileSync(folder, '')
      await expect(trust(1)).rejects.toThrow()
      expect(manager.snapshot().instances).toEqual(before)
    } finally {
      manager.stop()
    }
  })

  it('clears all addresses of one installation only on explicit removal, even after restart', async () => {
    const first = await loadWithTrustedServers(undefined, { 2: 1 })
    const { manager, userDataPath, idOf, probe, trust } = first
    let next: InstanceManager | undefined
    try {
      const directories: string[] = []
      for (const n of [1, 2, 3]) {
        await probe(n)
        expect(await trust(n)).toMatchObject({ ok: true })
        const key = manager.snapshot().instances.find((s) => s.id === idOf(n))!.storageKey
        await writeInstanceCache(userDataPath, key, 'sample', n)
        directories.push(storage.instanceDataDir(userDataPath, key))
      }
      manager.stop()
      next = (await loadWithTrustedServers(userDataPath)).manager
      expect(directories.map((path) => existsSync(path))).toEqual([true, true, true])
      expect((await next.removeInstance(idOf(1))).ok).toBe(true)
      expect(directories.map((path) => existsSync(path))).toEqual([false, false, true])
    } finally {
      manager.stop()
      next?.stop()
    }
  })

  it('finishes a pending cleanup before adding the same installation at another address', async () => {
    const { manager, userDataPath, idOf, probe, trust } = await loadWithTrustedServers(undefined, {
      2: 1,
    })
    const remove = vi.spyOn(storage, 'removeInstanceStorage')
    try {
      await probe(1)
      await trust(1)
      const { storageKey } = manager.snapshot().instances[0]!
      await writeInstanceCache(userDataPath, storageKey, 'sample', 'old')
      remove.mockRejectedValue(new Error('busy'))
      await manager.removeInstance(idOf(1))
      await probe(2)
      expect(await trust(2)).toMatchObject({ ok: false, code: 'cleanup-pending' })
      remove.mockRestore()
      expect(await trust(2)).toMatchObject({ ok: true })
      expect(existsSync(storage.instanceDataDir(userDataPath, storageKey))).toBe(false)
      expect((await readInstanceRegistry(userDataPath)).pendingRemovals).toBeUndefined()
    } finally {
      remove.mockRestore()
      manager.stop()
    }
  })

  it.each(['restart', 'add'])('retries unfinished company cleanup before %s', async (when) => {
    const { manager, userDataPath, idOf, probe, trust } = await loadWithTrustedServers()
    const remove = vi.spyOn(storage, 'removeInstanceStorage')
    let next: InstanceManager | undefined
    try {
      await probe(1)
      await trust(1)
      const { storageKey } = manager.snapshot().instances[0]!
      await writeInstanceCache(userDataPath, storageKey, 'old', 'private')
      const worktree = join(userDataPath, 'team-isolation', 'runs', 'kept', 'workspace')
      mkdirSync(worktree, { recursive: true })
      const kept = join(worktree, 'file')
      writeFileSync(kept, 'local work')
      remove.mockRejectedValue(new Error('busy'))
      const result = await manager.removeInstance(idOf(1))
      expect(result.snapshot).toMatchObject({ instances: [], pendingServerCleanups: 1 })
      await probe(1)
      expect(await trust(1)).toMatchObject({ ok: false, code: 'cleanup-pending' })
      expect((await readInstanceRegistry(userDataPath)).instances).toEqual([])
      await probe(2)
      expect(await trust(2)).toMatchObject({ ok: true })
      remove.mockRestore()
      if (when === 'restart') {
        manager.stop()
        next = (await loadWithTrustedServers(userDataPath)).manager
        expect(next.snapshot().instances.map((item) => item.id)).toEqual([idOf(2)])
      } else {
        expect(await trust(1)).toMatchObject({ ok: true })
      }
      expect(await readInstanceCache(userDataPath, storageKey, 'old')).toBeNull()
      expect(readFileSync(kept, 'utf8')).toBe('local work')
      expect((await readInstanceRegistry(userDataPath)).pendingRemovals).toBeUndefined()
    } finally {
      remove.mockRestore()
      next?.stop()
      manager.stop()
    }
  })

  it('serializes removal and adding the same server and never cleans a listed directory', async () => {
    const { manager, userDataPath, idOf, probe, trust } = await loadWithTrustedServers()
    let next: InstanceManager | undefined
    try {
      await probe(1)
      await trust(1)
      const { storageKey } = manager.snapshot().instances[0]!
      await writeInstanceCache(userDataPath, storageKey, 'cache', 'old')
      await probe(1)
      const [, added, repeated] = await Promise.all([
        manager.removeInstance(idOf(1)),
        trust(1),
        manager.removeInstance(idOf(1)),
      ])
      expect(added.ok).toBe(true)
      expect(repeated.ok).toBe(false)
      expect(await readInstanceCache(userDataPath, storageKey, 'cache')).toBeNull()
      await writeInstanceCache(userDataPath, storageKey, 'cache', 'new')
      manager.stop()
      await storage.writeInstanceRegistry(userDataPath, {
        ...(await readInstanceRegistry(userDataPath)),
        pendingRemovals: [storageKey, '..', 'official'],
      })
      next = (await loadWithTrustedServers(userDataPath)).manager
      expect(await readInstanceCache(userDataPath, storageKey, 'cache')).toBe('new')
      expect(next.snapshot().pendingServerCleanups).toBeUndefined()
    } finally {
      next?.stop()
      manager.stop()
    }
  })

  it('keeps the servers and the active space when a switch or removal could not be saved', async () => {
    const { manager, userDataPath, idOf, probe, trust } = await loadWithTrustedServers()
    try {
      for (const n of [1, 2, 3]) {
        await probe(n)
        await trust(n, n === 2)
      }
      const before = manager.snapshot()
      const allowSaving = blockSaving(userDataPath)
      await expect(manager.switchInstance(OFFICIAL_INSTANCE_ID)).rejects.toThrow()
      expect(manager.snapshot()).toEqual(before)
      await expect(manager.switchInstance(idOf(3))).rejects.toThrow()
      expect(manager.snapshot()).toEqual(before)
      await expect(manager.removeInstance(idOf(2))).rejects.toThrow()
      expect(manager.snapshot()).toEqual(before)
      expect(manager.allowsOfficialCloud()).toBe(false)

      allowSaving()
      expect(await manager.switchInstance(idOf(3))).toMatchObject({ ok: true })
      expect(await manager.removeInstance(idOf(2))).toMatchObject({ ok: true })
      const { activeInstanceId, instances } = manager.snapshot()
      expect(instances.map((item) => item.id)).toEqual([idOf(1), idOf(3)])
      expect(await readInstanceRegistry(userDataPath)).toMatchObject({
        activeInstanceId,
        instances,
      })
    } finally {
      manager.stop()
    }
  })

  it('stays signed in, with its data, when a switch or removal could not be saved', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee',
      name: 'Unsaved Corp',
      accountId: 'acct-unsaved',
    })
    const { instanceId } = server
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-unsaved-'))
    const manager = await signedInTo(server, userDataPath)
    try {
      const { storageKey } = manager.snapshot().instances[0]!
      const account = instanceAccountFilePath(userDataPath, storageKey)

      const allowSaving = blockSaving(userDataPath)
      await expect(manager.switchInstance(OFFICIAL_INSTANCE_ID)).rejects.toThrow()
      await expect(manager.removeInstance(instanceId)).rejects.toThrow()
      expect(manager.snapshot().accounts[instanceId]?.state).toBe('signed-in')
      expect(manager.getAccessToken(instanceId)).toBe('yca_acct-unsaved_token')
      expect(server.revokedTokens).toEqual([])
      expect(existsSync(account)).toBe(true)
      allowSaving()

      await manager.removeInstance(instanceId)
      expect(manager.getAccessToken(instanceId)).toBeNull()
      expect(server.revokedTokens).toEqual(['yca_acct-unsaved_token'])
      expect(existsSync(account)).toBe(false)
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('tells a list that is not set from lists that have nothing in common', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'ffffffff-7777-4777-8777-ffffffffffff',
      name: 'Lists Corp',
      accountId: 'acct-lists',
      policy: { policyVersion: 1, allowedGitHosts: ['git.corp.example'] },
    })
    const userDataPath = mkdtempSync(join(rootTmp, 'ud-lists-'))
    const managed: ManagedDevicePolicy = {
      schemaVersion: 1,
      policyVersion: 1,
      allowedGitHosts: ['code.corp.example'],
    }
    writeFileSync(join(userDataPath, 'no-managed.json'), JSON.stringify(managed))
    const manager = await signedInTo(server, userDataPath)
    try {
      const transport = await manager.resolveTeamTransport(server.instanceId)
      expect(transport).toMatchObject({ allowedGitHosts: [] })
      expect(transport).not.toHaveProperty('allowedModelEndpoints')
    } finally {
      manager.stop()
      await server.close()
    }
  })

  it('takes over the receipt keys that a server names now, and nothing else it says', async () => {
    const server = await createMockCompanyServer({
      instanceId: 'ffffffff-6666-4666-8666-ffffffffffff',
      name: 'Receipts Corp',
      accountId: 'acct-receipts',
    })
    const { instanceId } = server
    const newKey = () => Buffer.from(ed25519.getPublicKey(randomBytes(32))).toString('base64')
    const first = { receiptPk: newKey() }
    server.receiptKeys = first
    const manager = await signedInTo(server, mkdtempSync(join(rootTmp, 'ud-receipts-')))
    try {
      expect(await manager.resolveTeamTransport(instanceId)).toMatchObject(first)
      const changed = { receiptPk: newKey(), receiptVerifyKeys: [first.receiptPk] }
      server.receiptKeys = changed
      server.minimumClientVersion = '9.0.0'
      expect(await manager.readReceiptKeys(instanceId)).toEqual(changed)
      expect(await manager.resolveTeamTransport(instanceId)).toMatchObject(changed)

      // Another installation that answers at this address has no say in it.
      server.receiptKeys = { receiptPk: newKey() }
      server.instanceId = 'aaaaaaaa-6666-4666-8666-ffffffffffff'
      expect(await manager.readReceiptKeys(instanceId)).toBeNull()
      expect(await manager.resolveTeamTransport(instanceId)).toMatchObject(changed)
    } finally {
      manager.stop()
      await server.close()
    }
  })
})
