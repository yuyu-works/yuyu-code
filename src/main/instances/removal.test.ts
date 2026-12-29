import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { teamConnections, TeamTaskDesk } from '../team-tasks'
import { TeamManager } from '../teams/manager'
import { InstanceManager } from './manager'
import * as storage from './storage'
import { fakeKeychain, FakeCompanyServer, leaveSignedIn, quietLog } from './testing'

let server: FakeCompanyServer
let other: FakeCompanyServer
let userDataPath: string
let app: InstanceManager
let opened: string
let signedIn: boolean

/** Stop a real registry change between the local decision and its atomic write. */
function holdRegistry(fail = false) {
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const write = storage.writeInstanceRegistry
  vi.spyOn(storage, 'writeInstanceRegistry').mockImplementationOnce(async (...args) => {
    writing.resolve()
    await release.promise
    if (fail) throw new Error('Registry busy')
    await write(...args)
  })
  return { writing: writing.promise, release: release.resolve }
}

beforeEach(async () => {
  signedIn = false
  userDataPath = mkdtempSync(join(tmpdir(), 'yuyu-remove-'))
  server = new FakeCompanyServer()
  server.accountId = '0190f3a4-5b6c-7d8e-9fa0-222222222222'
  other = new FakeCompanyServer(
    'https://other.corp.example',
    '0190f3a4-5b6c-7d8e-9fa0-111111111111',
  )
  const { cipher } = fakeKeychain()
  await leaveSignedIn(server, userDataPath, cipher)
  await storage.writeInstanceRegistry(userDataPath, {
    version: 1,
    activeInstanceId: server.instanceId,
    instances: [server.saved, other.saved],
  })
  app = await InstanceManager.load({
    userDataPath,
    cipher,
    clientVersion: '1.4.0',
    officialAccountOrigin: 'https://account.example.com',
    openBrowser: async (url) => {
      opened = url
    },
    bringToFront: () => {
      signedIn = true
    },
    failureText: () => 'Failed',
    changed: () => {},
    log: quietLog,
    managedPolicyPath: join(userDataPath, 'no-policy.json'),
    createFetch: (origin) => (origin === server.origin ? server : other).fetch,
  })
  await app.flush()
  expect(app.snapshot().accounts[server.instanceId]?.state).toBe('signed-in')
})

afterEach(async () => {
  vi.restoreAllMocks()
  app.stop()
  await app.flush()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('removing a company server', () => {
  it('rejects an earlier confirmation if the account changed before the request arrived', async () => {
    for (const accountId of [null, 'account-2']) {
      expect(await app.removeInstance(server.instanceId, accountId)).toMatchObject({
        ok: false,
        code: 'account-changed',
      })
    }
    expect(app.snapshot().accounts[server.instanceId]?.state).toBe('signed-in')
    expect(server.to('/api/oauth/revoke')).toEqual([])
  })

  it('keeps the new sign-in when a different account takes over during the queue', async () => {
    const { instanceId, accountId } = server
    await app.signIn(instanceId)
    const { writing, release } = holdRegistry()
    const first = app.removeInstance(other.instanceId, null)
    await writing
    const queued = app.removeInstance(instanceId, accountId)
    try {
      server.accountId = 'account-2'
      expect((await fetch(server.signIn(opened))).status).toBe(200)
      expect(app.snapshot().accounts[instanceId]?.account?.id).toBe(server.accountId)
    } finally {
      release()
    }
    expect((await first).ok).toBe(true)
    expect(await queued).toMatchObject({ ok: false, code: 'account-changed' })
    await app.flush()
    const saved = await storage.readInstanceRegistry(userDataPath)
    expect(saved.instances.map((instance) => instance.id)).toEqual([instanceId])
    expect(await storage.readInstanceAccountMeta(userDataPath, server.saved)).toMatchObject({
      accountId: server.accountId,
    })
    expect(app.snapshot().accounts[instanceId]?.state).toBe('signed-in')
  })

  it.each([false, true])(
    'settles a sign-in that arrives while its server is being removed (write fails: %s)',
    async (fail) => {
      const { instanceId, accountId } = server
      await app.signIn(instanceId)
      const { writing, release } = holdRegistry(fail)
      const removing = app.removeInstance(instanceId, accountId)
      await writing
      server.accountId = 'account-2'
      const seen = server.to('/api/v1/me').length
      const callback = fetch(server.signIn(opened)).then(
        (response) => response.status,
        () => null,
      )
      let answered: boolean
      try {
        await vi.waitFor(() => expect(server.to('/api/v1/me')).toHaveLength(seen + 1))
        answered = signedIn
      } finally {
        release()
      }
      if (fail) {
        await expect(removing).rejects.toThrow('Registry busy')
        expect(await callback).toBe(200)
        await app.flush()
        expect(await storage.readInstanceAccountMeta(userDataPath, server.saved)).toMatchObject({
          accountId: server.accountId,
        })
      } else {
        expect((await removing).ok).toBe(true)
        expect(await callback).not.toBe(200)
        expect(await storage.readInstanceAccountMeta(userDataPath, server.saved)).toBeNull()
      }
      expect(answered).toBe(false)
    },
  )

  it('reports an outdated preview to the original and reopened windows', async () => {
    const connections = teamConnections(app)
    const teams = new TeamManager({
      ...connections,
      userDataPath,
      cipher: fakeKeychain().cipher,
      readReceiptKeys: async () => null,
      changed: () => {},
      log: quietLog,
    })
    const removeServer = vi.fn(async () => ({ ok: false, code: 'account-changed' as const }))
    const desk = new TeamTaskDesk({
      ...connections,
      enabled: true,
      teams,
      userDataPath,
      removeServer,
      connectHost: () => null,
      tell: () => {},
      log: quietLog,
    })
    try {
      const { instanceId, accountId: myAccountId } = server
      const preview = await desk.call('previewRemoval', { of: 'server', instanceId, myAccountId })
      if (!preview.ok) throw new Error(preview.code)
      const { previewId } = preview.data
      const confirmation = { previewId, deletes: false, acceptsLoss: false }
      const result = await desk.call('finishRemoval', confirmation)
      expect(removeServer).toHaveBeenCalledWith(instanceId, myAccountId)
      expect(result).toEqual({ ok: true, data: { failure: 'changed' } })
      expect(await desk.call('removalResults', undefined)).toMatchObject({
        data: [{ previewId, of: 'server', status: 'changed' }],
      })
    } finally {
      await desk.quit()
    }
  })

  it('can switch to another server while the removed one is still answering revocation', async () => {
    const sent = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    server.wayBack = ({ path }) => {
      if (path === '/api/oauth/revoke') {
        sent.resolve()
        return answer.promise
      }
    }
    const removing = app.removeInstance(server.instanceId, server.accountId)
    await sent.promise
    const switched = vi.fn()
    const switching = app.switchInstance(other.instanceId).then(switched)
    try {
      await vi.waitFor(() => expect(switched).toHaveBeenCalledOnce(), { timeout: 1_500 })
      expect(switched).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
      expect((await storage.readInstanceRegistry(userDataPath)).activeInstanceId).toBe(
        other.instanceId,
      )
    } finally {
      answer.resolve()
      await switching
      await removing
    }
    expect(app.snapshot().activeInstanceId).toBe(other.instanceId)
  })
})
