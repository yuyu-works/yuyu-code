import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createInstanceEgressFetch,
  OFFICIAL_INSTANCE_ID,
  type ManagedDevicePolicy,
} from '@shared/instances'
import { ACCOUNT_URL, DOWNLOADS_URL, RELAY_URL } from '@shared/yuyu/brand'
import { guardYuyuFetch } from '@shared/yuyu-hosts'
import { Avatars, accountAvatarRequestUrl, avatarRequestUrl } from '../avatars'
import { BrowserExtensionUpdater } from '../browser/extension-updates'
import { SiteIcons } from '../browser/site-icons'
import { guardedMarketCall } from '../yuyu/market'
import { InstanceManager } from './manager'
import { readInstanceCache, writeInstanceCache } from './storage'

interface MockCompanyServer {
  instanceId: string
  origin: string
  certSha256: string
  policy?: Record<string, unknown>
  minimumClientVersion: string
  tokenStatus: number
  meInstanceIdOverride: string | null
  meAccountDisabled: boolean
  revokedTokens: string[]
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

      if (req.method === 'GET' && url.pathname === '/api/v1/instance') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            instanceId: state.instanceId,
            mode: 'self-hosted',
            name: options.name,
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
            recovery: 'company-optional',
            ...(state.policy ? { policy: state.policy } : {}),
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
        const parsed = new URL(url)
        const redirectUri = parsed.searchParams.get('redirect_uri')!
        const stateParam = parsed.searchParams.get('state')!
        void fetch(
          `${redirectUri}?state=${encodeURIComponent(stateParam)}&code=one-time-code`,
        ).catch(() => undefined)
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
          },
          cloud: { enabled: true },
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
})
