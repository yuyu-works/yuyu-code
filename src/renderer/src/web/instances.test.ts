import { describe, expect, it, vi } from 'vitest'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import { ACCOUNT_URL, DOWNLOADS_URL } from '@shared/yuyu/brand'
import { WebInstanceManager } from './instances'

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

describe('WebInstanceManager: storage isolation, policy enforcement, and egress guard', () => {
  it('isolates per-instance storage and blocks official domains and personal space under company policy', async () => {
    const store = memoryStorage()
    const sess = memoryStorage()
    const networkSpy = vi.fn(async (url: string) => {
      if (url === 'https://yuyu.corp.example/api/v1/instance') {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            instanceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            mode: 'self-hosted',
            name: 'Corp Web',
            identityProviders: [
              { type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' },
            ],
            endpoints: {
              account: 'https://yuyu.corp.example',
              token: '/api/oauth/token',
              revoke: '/api/oauth/revoke',
              me: '/api/v1/me',
            },
            minimumClientVersion: '0.2.0',
            modules: ['account'],
            egress: 'internal',
            recovery: 'members-only',
            policy: {
              policyVersion: 1,
              disallowPersonalSpace: true,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url === 'https://yuyu.other.example/api/v1/instance') {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            instanceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            mode: 'self-hosted',
            name: 'Other Corp',
            identityProviders: [
              { type: 'oidc', issuer: 'https://sso.other.example', start: '/api/auth/oidc/start' },
            ],
            endpoints: {
              account: 'https://yuyu.other.example',
              token: '/api/oauth/token',
              revoke: '/api/oauth/revoke',
              me: '/api/v1/me',
            },
            minimumClientVersion: '0.2.0',
            modules: ['account'],
            egress: 'internal',
            recovery: 'members-only',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    })

    const manager = new WebInstanceManager({
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      storage: store,
      sessionStorage: sess,
      fetcher: networkSpy,
    })

    const p1 = await manager.probeServer('https://yuyu.corp.example')
    expect(p1.ok).toBe(true)
    const add1 = await manager.trustAndAddServer({
      origin: 'https://yuyu.corp.example',
      instanceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      activate: true,
    })
    expect(add1.ok).toBe(true)

    // Policy blocks switching back to official personal space.
    const back = await manager.switchInstance(OFFICIAL_INSTANCE_ID)
    expect(back.ok).toBe(false)
    if (!back.ok) expect(back.code).toBe('personal-space-disabled')

    // Private instance blocks requests to official domains before reaching fetcher.
    const hitsBefore = networkSpy.mock.calls.length
    await expect(manager.guardedFetch(`${ACCOUNT_URL}/api/v1/me`)).rejects.toThrow()
    await expect(manager.guardedFetch(`${DOWNLOADS_URL}/sources.json`)).rejects.toThrow()
    await expect(manager.guardedFetch('https://api.github.com/releases')).rejects.toThrow()
    expect(networkSpy.mock.calls.length).toBe(hitsBefore)

    // Per-instance cache isolation between Corp Web and Other Corp.
    manager.writeCache('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'teams', ['CorpOnly'])
    const p2 = await manager.probeServer('https://yuyu.other.example')
    expect(p2.ok).toBe(true)
    await manager.trustAndAddServer({
      origin: 'https://yuyu.other.example',
      instanceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      activate: true,
    })
    expect(manager.readCache('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'teams')).toBeNull()
    expect(manager.readCache('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'teams')).toEqual(['CorpOnly'])

    // S5: signOut and removeInstance must purge all instance-scoped localStorage cache entries.
    manager.writeCache('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'teams', ['OtherOnly'])
    await manager.signOut('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    expect(manager.readCache('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'teams')).toBeNull()

    manager.writeCache('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'recent', ['Item1'])
    await manager.removeInstance('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    // Re-add and verify no stale cache keys survived removal.
    const p2Again = await manager.probeServer('https://yuyu.other.example')
    expect(p2Again.ok).toBe(true)
    await manager.trustAndAddServer({
      origin: 'https://yuyu.other.example',
      instanceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      activate: false,
    })
    expect(manager.readCache('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'recent')).toBeNull()
  })

  it('refuses a 32nd company server before any request and still updates saved ones', async () => {
    const originOf = (n: number) => `https://s${n}.corp.example`
    const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const fetcher = vi.fn(async (url: string) => {
      const { origin } = new URL(url)
      return Response.json({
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
      })
    })
    const storage = memoryStorage()
    const load = () =>
      new WebInstanceManager({
        clientVersion: '0.2.5',
        officialAccountOrigin: ACCOUNT_URL,
        storage,
        sessionStorage: null,
        fetcher,
      })
    const manager = load()
    const probe = (n: number) => manager.probeServer(originOf(n))
    const trust = (n: number) =>
      manager.trustAndAddServer({ origin: originOf(n), instanceId: idOf(n), activate: false })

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
    const requests = fetcher.mock.calls.length
    expect(await probe(32)).toMatchObject({ ok: false, errorCode: 'server-limit' })
    expect(fetcher).toHaveBeenCalledTimes(requests)

    expect(await probe(1)).toMatchObject({ ok: true })
    expect(await trust(1)).toMatchObject({ ok: true })
    const { instances } = load().snapshot()
    expect(instances.map((item) => item.id)).toEqual(
      Array.from({ length: 31 }, (_, n) => idOf(n + 1)),
    )
  })

  it('says what is wrong with an address without contacting it', async () => {
    const fetcher = vi.fn(async () => Response.json({}))
    const manager = new WebInstanceManager({
      clientVersion: '0.2.5',
      officialAccountOrigin: ACCOUNT_URL,
      storage: null,
      sessionStorage: null,
      fetcher,
    })
    const refused = [
      ['https://yuyu.corp.example/login', 'has-path'],
      ['http://yuyu.corp.example', 'http-not-allowed'],
      ['ftp://yuyu.corp.example', 'invalid-url'],
      ['{"origin":', 'invalid-config'],
      [ACCOUNT_URL, 'official-service'],
    ] as const
    for (const [address, errorCode] of refused) {
      expect(await manager.probeServer(address), address).toMatchObject({ ok: false, errorCode })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
})
