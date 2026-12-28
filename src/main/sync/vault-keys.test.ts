// Which vault and which key a computer may write with: after a reset, a lost or an older store, and
// when several computers set sync up.

import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeSyncItemId, resolveSyncPageMode } from '@shared/config-sync'
import type { SyncPeerChangeNotification, SyncPeerNotifier } from '@shared/config-sync'
import * as atomic from '../atomic-write'
import { FIRST_SYNC_MS } from './auto-sync'
import { YuyuCloudSyncBackend } from './cloud-backend'
import { encodeRecoveryCode, generateMasterKey } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import type { ConfigSyncService } from './service'
import { device, gatewayBackend, manager, pair, removeDevices, service } from './test-devices'
import { SyncClock } from './testing/clock'

afterEach(async () => {
  vi.restoreAllMocks()
  await removeDevices()
})

/** Gives a service that just started three times the wait after which it syncs by itself. */
async function passFirstMinutes(sync: ConfigSyncService): Promise<void> {
  const clock = new SyncClock([
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'performance',
  ])
  try {
    sync.startAutomatic({ hostReady: () => true, online: () => true, handOver: async () => {} })
    await clock.pass(3 * FIRST_SYNC_MS)
  } finally {
    await clock.end()
  }
}

/** Makes every write of these files fail, as on a full disk, until the answer is called. */
function blockWrites(...files: string[]): () => void {
  const { replaceFile } = atomic
  const spy = vi
    .spyOn(atomic, 'replaceFile')
    .mockImplementation((file, ...rest) =>
      files.includes(file)
        ? Promise.reject(Object.assign(new Error('The disk is full'), { code: 'ENOSPC' }))
        : replaceFile(file, ...rest),
    )
  return () => spy.mockRestore()
}

describe('setting up a key', () => {
  it('keeps sync running across a failed save and merges the next edit with disk', async () => {
    const computer = await device()
    const sync = service(computer, new FakeSyncGateway(), { id: 'acc' })
    await sync.enableFresh()
    const path = join(computer.dir, 'sync', 'acc', 'config.json')
    const unblock = blockWrites(path)
    try {
      await expect(sync.setDomainEnabled('skills', false)).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(await sync.getState()).toMatchObject({ enabled: true, coreDomains: { skills: true } })
    } finally {
      unblock()
    }
    const external = JSON.parse(await readFile(path, 'utf8'))
    external.coreDomains.memory = false
    external.requireExecutableGate = true
    await writeFile(path, JSON.stringify(external))
    const expected = {
      enabled: true,
      requireExecutableGate: true,
      coreDomains: { skills: false, memory: false },
    }
    expect(await sync.setDomainEnabled('skills', false)).toMatchObject(expected)
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject(expected)
    sync.stop()
  })

  it('pauses and preserves damaged preferences found during a save', async () => {
    const computer = await device()
    const sync = service(computer, new FakeSyncGateway(), { id: 'acc' })
    await sync.enableFresh()
    const path = join(computer.dir, 'sync', 'acc', 'config.json')
    await writeFile(path, '{invalid')
    await expect(sync.setAutoTrustKeyHandoff(true)).rejects.toThrow()
    expect(await sync.getState()).toMatchObject({
      enabled: false,
      autoTrustPairedKeyHandoff: false,
      requireExecutableGate: true,
    })
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
    sync.stop()
  })

  it('refuses a recovery code of another vault and keeps the key it has', async () => {
    const gateway = new FakeSyncGateway()
    const first = await device()
    await first.write('a', 'v1')
    const sync = service(first, gateway, { id: 'acc' })
    const { recovery } = await sync.enableFresh()
    sync.stop()

    const second = await device()
    const other = service(second, gateway, { id: 'acc' })
    gateway.requests.length = 0
    const wrong = encodeRecoveryCode(generateMasterKey())
    await expect(other.restoreWithRecoveryCode(wrong)).rejects.toMatchObject({
      code: 'recovery_code_mismatch',
    })
    expect(await second.keys.hasKey('acc')).toBe(false)
    expect((await other.getState()).enabled).toBe(false)
    expect(gateway.writes('acc')).toEqual([])

    await other.restoreWithRecoveryCode(recovery.recoveryCode)
    expect(await second.read('a')).toBe('v1')
    other.stop()
  })

  it('stops at key_mismatch, changes nothing in the vault and asks for the code', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA, recoveryCode } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()

    const stranger = await device()
    await stranger.write('b', 'mine')
    const sync = manager(stranger, gateway, 'dev-c')
    await sync.initializeNewKey()
    const before = gateway.snapshot('acc')
    expect((await sync.sync()).status).toBe('locked')
    expect(await sync.getStatus()).toMatchObject({ state: 'locked', errorCode: 'key_mismatch' })
    expect(gateway.snapshot('acc')).toEqual(before)

    await sync.importRecoveryCode(recoveryCode)
    expect((await sync.sync()).status).toBe('ok')
    expect(await stranger.read('a')).toBe('v1')
    expect(gateway.live('acc')).toHaveLength(2)
  })

  it('makes no new key for a vault that already holds content', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()

    const second = await device()
    const sync = service(second, gateway, { id: 'acc' })
    await expect(sync.enableFresh()).rejects.toMatchObject({ code: 'vault_has_key' })
    expect(await second.keys.hasKey('acc')).toBe(false)
    expect((await sync.getState()).enabled).toBe(false)
    sync.stop()
  })

  async function simultaneousSetup() {
    const gateway = new FakeSyncGateway()
    const computers = [await device(), await device()]
    for (const [index, computer] of computers.entries()) {
      await computer.write(`from-${index}`, `text ${index}`)
    }
    // Both have checked the empty vault before either writes to it.
    let waiting = 0
    let release = (): void => {}
    const both = new Promise<void>((resolve) => (release = resolve))
    gateway.before = async (request) => {
      if (request.step !== 'put') return
      if (++waiting === 2) release()
      if (waiting <= 2) await both
    }
    const services = computers.map((computer) => service(computer, gateway, { id: 'acc' }))
    const results = await Promise.allSettled(services.map((sync) => sync.enableFresh()))
    const loser = results.findIndex((result) => result.status === 'rejected')
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    expect(loser).toBeGreaterThanOrEqual(0)
    expect(winner).toBeGreaterThanOrEqual(0)
    expect((results[loser] as PromiseRejectedResult).reason).toMatchObject({
      code: 'vault_has_key',
    })
    expect(await computers[loser]!.keys.hasKey('acc')).toBe(false)

    return { gateway, services, computers, winner, loser }
  }

  it('keeps the confirmed generation after losing a setup race drops the new key', async () => {
    const { gateway, services, loser } = await simultaneousSetup()
    const original = gateway.vault('acc').generation
    gateway.before = ({ step }) => {
      if (step !== 'reset' && step !== 'status') return
      gateway.before = null
      gateway.renew('acc', original + 1)
    }
    await expect(services[loser]!.resetCloudVault()).rejects.toMatchObject({
      code: 'vault_generation_mismatch',
    })
    expect(gateway.vault('acc').generation).toBe(original + 1)
    for (const sync of services) sync.stop()
  })

  it('lets one of two computers win when both set up a key at once', async () => {
    const { services, computers, winner, loser } = await simultaneousSetup()
    const { recoveryCode } = await services[winner]!.getRecoveryCode()
    await services[loser]!.restoreWithRecoveryCode(recoveryCode)
    await services[winner]!.syncNow()
    for (const computer of computers) {
      expect(await computer.names()).toEqual(['from-0.md', 'from-1.md'])
    }
    for (const sync of services) sync.stop()
  })
})

describe('a self-hosted relay without a status cursor', () => {
  async function setup() {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    const start = () =>
      service(
        computer,
        gateway,
        { id: 'acc' },
        {
          createBackend: undefined,
          getOwnRelaySyncConfig: () => ({
            url: gateway.baseUrl + '/api',
            pin: null,
            supportsSync: true,
            getAccessKey: async () => gateway.tokenOf('acc'),
            fetch: async (url, init) => {
              const headers = new Headers(init?.headers)
              headers.set('X-Sync-Account', 'acc')
              const response = await gateway.fetch(url, { ...init, headers })
              if (!String(url).endsWith('/status')) return response
              const status = (await response.json()) as { cursor?: number }
              delete status.cursor
              return Response.json(status)
            },
          }),
        },
      )
    const sync = start()
    await sync.setBackend('own-relay')
    await computer.write('kept', 'original')
    const { state } = await sync.enableFresh()
    expect(state.status).toBe('idle')
    return { gateway, computer, start, sync, state }
  }

  it.each(['turning sync off', 'an interrupted reset'])(
    'resumes with the original key after %s',
    async (reason) => {
      const { gateway, computer, start, sync, state } = await setup()
      let resumed = sync
      if (reason === 'turning sync off') {
        await sync.setEnabled(false)
      } else {
        gateway.offline = true
        await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'reset_unconfirmed' })
        sync.stop()
        gateway.offline = false
        gateway.requests.length = 0
        resumed = start()
        await resumed.start()
        expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
      }
      try {
        expect((await resumed.getState()).enabled).toBe(false)
        await computer.write('kept', 'edited')
        gateway.requests.length = 0
        expect(await resumed.setEnabled(true)).toMatchObject({
          status: 'idle',
          keyFingerprint: state.keyFingerprint,
          vaultGeneration: state.vaultGeneration,
          conflicts: [],
        })
        expect(gateway.writes('acc')).toEqual([`PUT ${encodeSyncItemId('command:kept')}`])
        expect(gateway.requests.filter(({ step }) => step === 'list')).toHaveLength(1)
        expect((await resumed.syncNow()).status).toBe('idle')
        expect(await computer.read('kept')).toBe('edited')
      } finally {
        resumed.stop()
      }
    },
  )

  it('does not write if neither response gives the relay cursor', async () => {
    const { gateway, computer, sync, state } = await setup()
    try {
      await computer.write('kept', 'edited')
      gateway.requests.length = 0
      gateway.fault = ({ step }) =>
        step === 'list'
          ? { status: 200, extra: { vaultGeneration: state.vaultGeneration, items: [] } }
          : null
      expect((await sync.syncNow()).status).toBe('error')
      expect(gateway.writes('acc')).toEqual([])
    } finally {
      sync.stop()
    }
  })

  it('still stops when the relay loses revisions in the same generation', async () => {
    const { gateway, computer, sync } = await setup()
    try {
      const older = gateway.snapshot('acc')
      await computer.write('kept', 'edited')
      expect((await sync.syncNow()).status).toBe('idle')
      gateway.restore('acc', older)
      gateway.requests.length = 0
      expect((await sync.syncNow()).status).toBe('generation_mismatch')
      expect(gateway.writes('acc')).toEqual([])
      expect(await computer.read('kept')).toBe('edited')

      // Confirmation rewinds the local cursor. The earlier incremental list no longer covers it.
      gateway.requests.length = 0
      expect((await sync.confirmSync('generation')).status).toBe('idle')
      expect(gateway.requests.some(({ step }) => step === 'get')).toBe(true)
    } finally {
      sync.stop()
    }
  })
})

describe('an interrupted cloud reset', () => {
  it('control: without one, a start uploads by itself in the same minutes', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    const account = { id: 'acc' }
    await computer.write('kept', 'original')
    const sync = service(computer, gateway, account)
    await sync.enableFresh()
    sync.stop()
    await computer.write('kept', 'pending edit')
    gateway.requests.length = 0

    const restarted = service(computer, gateway, account)
    await restarted.start()
    await passFirstMinutes(restarted)
    restarted.stop()
    expect(gateway.writes('acc')).toEqual([expect.stringMatching(/^PUT /)])
  })

  it('never uploads after a restart when deleting the old key fails', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    const account = { id: 'acc' }
    await computer.write('kept', 'local')
    const first = service(computer, gateway, account)
    await first.enableFresh()
    expect(gateway.live('acc')).toHaveLength(1)
    const remove = computer.keys.deleteKey.bind(computer.keys)
    let recorded = false
    gateway.before = async ({ step }) => {
      if (step === 'reset') {
        recorded = await access(join(computer.dir, 'sync', 'acc', 'reset.json')).then(
          () => true,
          () => false,
        )
      }
    }
    let attempts = 0
    computer.keys.deleteKey = async () => {
      attempts++
      throw new Error('Key store unavailable')
    }
    const failure = await first.resetCloudVault().catch((error: unknown) => error)
    const failed = await first.getState()
    expect(gateway.live('acc')).toEqual([])
    expect(await computer.keys.hasKey('acc')).toBe(true)
    first.stop()

    gateway.requests.length = 0
    const restarted = service(computer, gateway, account)
    await restarted.start()
    await passFirstMinutes(restarted)
    await restarted.syncNow()
    expect(gateway.requests.map(({ step }) => step)).toEqual([])
    expect(recorded).toBe(true)
    expect(failure).toMatchObject({ code: 'reset_cleanup_pending' })
    expect(failed).toMatchObject({
      enabled: false,
      status: 'error',
      errorCode: 'reset_cleanup_pending',
    })
    expect(await restarted.getState()).toMatchObject({
      enabled: false,
      status: 'error',
      errorCode: 'reset_cleanup_pending',
    })
    expect((await restarted.getState()).pendingResetId).toBeUndefined()
    await expect(restarted.leavePendingReset('stale')).rejects.toMatchObject({
      code: 'reset_cleanup_pending',
    })
    expect(attempts).toBe(2)
    await expect(restarted.setEnabled(true)).rejects.toMatchObject({
      code: 'reset_cleanup_pending',
    })
    await expect(restarted.getRecoveryCode()).rejects.toMatchObject({
      code: 'reset_cleanup_pending',
    })
    await expect(restarted.enableFresh()).rejects.toMatchObject({ code: 'reset_cleanup_pending' })
    expect(gateway.requests.map(({ step }) => step)).toEqual([])
    restarted.stop()

    computer.keys.deleteKey = remove
    const recovered = service(computer, gateway, account)
    await recovered.start()
    expect(await recovered.syncNow()).toMatchObject({
      enabled: false,
      status: 'disabled',
      keyInitialized: false,
      errorCode: null,
    })
    expect(gateway.requests.map(({ step }) => step)).toEqual([])
    expect(gateway.live('acc')).toEqual([])
    expect(await computer.read('kept')).toBe('local')
    await expect(access(join(computer.dir, 'sync', 'acc', 'state.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await recovered.enableFresh()
    expect(gateway.live('acc')).toHaveLength(1)
    recovered.stop()
  })

  it.each([
    { choice: 'resume', configBlocked: false },
    { choice: 'retry reset', configBlocked: false },
    { choice: 'resume', configBlocked: true },
  ])(
    'keeps uploads off after a reset write fails until $choice (config blocked: $configBlocked)',
    async ({ choice, configBlocked }) => {
      const gateway = new FakeSyncGateway()
      const computer = await device()
      const account = { id: 'acc' }
      await computer.write('kept', 'original')
      const sync = service(computer, gateway, account)
      const { state } = await sync.enableFresh()
      const before = gateway.snapshot('acc')
      await computer.write('kept', 'pending edit')
      gateway.requests.length = 0
      const dir = join(computer.dir, 'sync', 'acc')
      const blocked = configBlocked ? ['reset.json', 'config.json'] : ['reset.json']
      const unblock = blockWrites(...blocked.map((name) => join(dir, name)))
      await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'reset_record_failed' })
      const failed = await sync.getState()
      if (choice === 'resume') await sync.syncNow()
      sync.stop()

      unblock()
      const restarted = service(computer, gateway, account)
      await restarted.start()
      try {
        await passFirstMinutes(restarted)
        expect(gateway.requests.map(({ step }) => step)).toEqual([])
        expect(gateway.snapshot('acc')).toEqual(before)
        expect(await computer.read('kept')).toBe('pending edit')
        expect(failed.enabled).toBe(false)
        if (configBlocked) expect(failed.errorCode).toBe('reset_record_failed')
        const current = await restarted.getState()
        expect(current).toMatchObject({ enabled: false, keyFingerprint: state.keyFingerprint })
        expect(resolveSyncPageMode(current)).toBe('resume')
        if (choice === 'resume') {
          expect(await restarted.setEnabled(true)).toMatchObject({
            status: 'idle',
            keyFingerprint: state.keyFingerprint,
            conflicts: [],
          })
          expect(gateway.writes('acc')).toHaveLength(1)
          expect(gateway.writes('acc')[0]).toMatch(/^PUT /)
        } else {
          expect(await restarted.resetCloudVault()).toMatchObject({
            enabled: false,
            keyInitialized: false,
          })
          expect(gateway.writes('acc')).toEqual(['RESET'])
        }
        expect(await computer.read('kept')).toBe('pending edit')
      } finally {
        restarted.stop()
      }
    },
  )

  it.each(['upload', 'deletion'])(
    'pauses on disk and stops a pending %s before writing the reset record',
    async (change) => {
      const gateway = new FakeSyncGateway()
      const computer = await device()
      const sync = service(computer, gateway, { id: 'acc' })
      await computer.write('kept', 'original')
      await sync.enableFresh()
      if (change === 'upload') await computer.write('kept', 'pending edit')
      else await computer.remove('kept')
      const before = gateway.snapshot('acc')
      gateway.requests.length = 0

      // Hold the preceding round open until the reset is queued behind it.
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      gateway.before = async ({ step }) => {
        if (step !== 'status') return
        gateway.before = null
        entered.resolve()
        await resume.promise
      }
      const checking = sync.syncNow()
      await entered.promise
      const dir = join(computer.dir, 'sync', 'acc')
      blockWrites(join(dir, 'reset.json'))
      const reset = sync.resetCloudVault().catch((error: unknown) => error)
      try {
        await vi.waitFor(() => access(join(dir, 'reset-pause')))
        await expect(access(join(dir, 'reset.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      } finally {
        resume.resolve()
        await checking
        await reset
        sync.stop()
      }
      expect(await reset).toMatchObject({ code: 'reset_record_failed' })
      expect(gateway.writes('acc')).toEqual([])
      expect(gateway.snapshot('acc')).toEqual(before)
    },
  )

  it.each(['upload', 'deletion'])('stops a 429 %s retry once reset pauses sync', async (change) => {
    const gateway = new FakeSyncGateway()
    const b = await device()
    const a = await device()
    const account = { id: 'acc' }
    await b.write('kept', 'from b')
    const syncB = service(b, gateway, account, {
      getDeviceId: () => 'dev-b',
      createBackend: (_id, accountId, token) => gatewayBackend(gateway, accountId, 'dev-b', token),
    })
    const { recovery } = await syncB.enableFresh()

    const retryEntered = Promise.withResolvers<void>()
    const retryResume = Promise.withResolvers<void>()
    const syncA = service(a, gateway, account, {
      createBackend: (_id, accountId, getAccessToken) =>
        new YuyuCloudSyncBackend({
          accountUrl: gateway.baseUrl,
          accountId,
          deviceId: 'dev-a',
          getAccessToken,
          fetch: gateway.fetch,
          sleep: async () => {
            retryEntered.resolve()
            await retryResume.promise
          },
        }),
    })
    await syncA.restoreWithRecoveryCode(recovery.recoveryCode)
    if (change === 'upload') await a.write('kept', 'from a')
    else await a.remove('kept')
    const before = gateway.snapshot('acc')
    gateway.requests.length = 0

    gateway.fault = ({ step }) => {
      if (step !== 'put' && step !== 'delete') return null
      gateway.fault = null
      return { status: 429, headers: { 'Retry-After': '1' } }
    }
    const syncing = syncA.syncNow()
    await retryEntered.promise
    const dir = join(a.dir, 'sync', 'acc')
    blockWrites(join(dir, 'reset.json'))
    const reset = syncA.resetCloudVault().catch((error: unknown) => error)
    try {
      await vi.waitFor(async () => expect((await syncA.getState()).enabled).toBe(false))
    } finally {
      retryResume.resolve()
      await syncing
      await reset
      syncA.stop()
    }
    try {
      expect(await reset).toMatchObject({ code: 'reset_record_failed' })
      expect(gateway.writes('acc')).toHaveLength(1)
      expect(gateway.snapshot('acc')).toEqual(before)
      await syncB.syncNow()
      expect(await b.read('kept')).toBe('from b')
    } finally {
      syncB.stop()
    }
  })

  it.each(['upload', 'deletion'])(
    'stops a pending %s waiting on an access token once reset pauses sync',
    async (change) => {
      const gateway = new FakeSyncGateway()
      const b = await device()
      const a = await device()
      const account = { id: 'acc' }
      await b.write('kept', 'from b')
      const syncB = service(b, gateway, account, {
        getDeviceId: () => 'dev-b',
        createBackend: (_id, accountId, token) =>
          gatewayBackend(gateway, accountId, 'dev-b', token),
      })
      const { recovery } = await syncB.enableFresh()

      let holdNextWriteToken = false
      const tokenEntered = Promise.withResolvers<void>()
      const tokenResume = Promise.withResolvers<void>()
      const syncA = service(a, gateway, account, {
        getAccessToken: async () => {
          if (holdNextWriteToken && gateway.requests.some((r) => r.step === 'list')) {
            holdNextWriteToken = false
            tokenEntered.resolve()
            await tokenResume.promise
          }
          return gateway.tokenOf(account.id)
        },
      })
      await syncA.restoreWithRecoveryCode(recovery.recoveryCode)
      if (change === 'upload') await a.write('kept', 'from a')
      else await a.remove('kept')
      const before = gateway.snapshot('acc')
      gateway.requests.length = 0
      holdNextWriteToken = true

      const syncing = syncA.syncNow()
      await tokenEntered.promise
      const dir = join(a.dir, 'sync', 'acc')
      blockWrites(join(dir, 'reset.json'))
      const reset = syncA.resetCloudVault().catch((error: unknown) => error)
      try {
        await vi.waitFor(async () => expect((await syncA.getState()).enabled).toBe(false))
      } finally {
        tokenResume.resolve()
        await syncing
        await reset
        syncA.stop()
      }
      try {
        expect(await reset).toMatchObject({ code: 'reset_record_failed' })
        expect(gateway.writes('acc')).toEqual([])
        expect(gateway.snapshot('acc')).toEqual(before)
        await syncB.syncNow()
        expect(await b.read('kept')).toBe('from b')
      } finally {
        syncB.stop()
      }
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    { change: 'upload', readonlyDir: 'account' },
    { change: 'deletion', readonlyDir: 'account' },
    { change: 'upload', readonlyDir: 'sync' },
  ] as const)(
    'keeps $change paused across restart when the $readonlyDir directory is read-only',
    async ({ change, readonlyDir }) => {
      const gateway = new FakeSyncGateway()
      const b = await device()
      const a = await device()
      const account = { id: 'acc' }
      await b.write('kept', 'from b')
      const syncB = service(b, gateway, account, {
        getDeviceId: () => 'dev-b',
        createBackend: (_id, accountId, token) =>
          gatewayBackend(gateway, accountId, 'dev-b', token),
      })
      const { recovery } = await syncB.enableFresh()

      const syncA = service(a, gateway, account)
      await syncA.restoreWithRecoveryCode(recovery.recoveryCode)
      const stateA = await syncA.getState()
      if (change === 'upload') await a.write('kept', 'from a')
      else await a.remove('kept')
      const before = gateway.snapshot('acc')
      gateway.requests.length = 0

      const syncDir = join(a.dir, 'sync')
      const accountDir = join(syncDir, 'acc')
      await chmod(accountDir, 0o500)
      if (readonlyDir === 'sync') await chmod(syncDir, 0o500)
      try {
        await expect(syncA.resetCloudVault()).rejects.toMatchObject({ code: 'reset_record_failed' })
        expect(await syncA.getState()).toMatchObject({
          enabled: false,
          status: 'error',
          errorCode: 'reset_record_failed',
        })
        syncA.stop()

        const fallbackPause =
          readonlyDir === 'sync'
            ? join(a.dir, '.sync-reset-pause-acc')
            : join(syncDir, '.reset-pause-acc')

        const restarted = service(a, gateway, account)
        await restarted.start()
        try {
          await passFirstMinutes(restarted)
          await restarted.syncNow()
          expect(gateway.requests.map(({ step }) => step)).toEqual([])
          expect(gateway.snapshot('acc')).toEqual(before)
          expect(await restarted.getState()).toMatchObject({
            enabled: false,
            status: 'error',
            errorCode: 'reset_record_failed',
          })
        } finally {
          restarted.stop()
        }

        await syncB.syncNow()
        expect(await b.read('kept')).toBe('from b')
        await access(fallbackPause)
        gateway.requests.length = 0

        if (readonlyDir === 'sync') await chmod(syncDir, 0o700)
        await chmod(accountDir, 0o700)
        const recovered = service(a, gateway, account)
        await recovered.start()
        try {
          await passFirstMinutes(recovered)
          expect(gateway.requests.map(({ step }) => step)).toEqual([])
          await expect(access(fallbackPause)).rejects.toMatchObject({ code: 'ENOENT' })
          const current = await recovered.getState()
          expect(current).toMatchObject({
            enabled: false,
            errorCode: null,
            keyFingerprint: stateA.keyFingerprint,
          })
          expect(resolveSyncPageMode(current)).toBe('resume')
        } finally {
          recovered.stop()
        }
      } finally {
        await chmod(syncDir, 0o700).catch(() => {})
        await chmod(accountDir, 0o700).catch(() => {})
        syncA.stop()
        syncB.stop()
      }
    },
  )

  it('offers to resume with the original key after restarting an unsent reset', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    const account = { id: 'acc' }
    await computer.write('kept', 'local')
    const sync = service(computer, gateway, account)
    const { state } = await sync.enableFresh()
    gateway.offline = true
    await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'reset_unconfirmed' })
    sync.stop()

    gateway.offline = false
    gateway.requests.length = 0
    const restarted = service(computer, gateway, account)
    await restarted.start()
    const off = await restarted.getState()
    expect(off).toMatchObject({ enabled: false, keyFingerprint: state.keyFingerprint })
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    expect(resolveSyncPageMode(off)).toBe('resume')
    expect(await restarted.setEnabled(true)).toMatchObject({
      enabled: true,
      keyFingerprint: state.keyFingerprint,
    })
    expect(gateway.writes('acc')).toEqual([])
    expect(resolveSyncPageMode(await restarted.setEnabled(false))).toBe('active')
    restarted.stop()
  })

  it('reports that an offline reset did not run when the generation is unchanged', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('kept', 'local')
    const sync = service(computer, gateway, { id: 'acc' })
    await sync.enableFresh()
    const before = gateway.snapshot('acc')
    gateway.offline = true
    await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'reset_unconfirmed' })

    gateway.offline = false
    gateway.requests.length = 0
    const retries = await Promise.allSettled([sync.resetCloudVault(), sync.resetCloudVault()])
    for (const retry of retries) {
      expect(retry).toMatchObject({ status: 'rejected', reason: { code: 'reset_not_applied' } })
    }
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    expect(gateway.snapshot('acc')).toEqual(before)
    expect(await sync.getState()).toMatchObject({ enabled: false, keyInitialized: true })
    await sync.resetCloudVault()
    expect(gateway.writes('acc')).toEqual(['RESET'])
    sync.stop()
  })

  it.each(['config', 'state'])(
    'retries %s cleanup locally when the account returns',
    async (step) => {
      const gateway = new FakeSyncGateway()
      const computer = await device()
      const account = { id: 'acc' }
      const first = service(computer, gateway, account)
      await computer.write('kept', 'local')
      await first.enableFresh()
      const dir = join(computer.dir, 'sync', 'acc')
      const folder = join(dir, 'backends', 'other', 'state.json')
      let unblock = (): void => {}
      gateway.before = async (request) => {
        if (request.step !== 'reset') return
        if (step === 'config') unblock = blockWrites(join(dir, 'config.json'))
        else await mkdir(folder, { recursive: true })
      }
      await expect(first.resetCloudVault()).rejects.toMatchObject({ code: 'reset_cleanup_pending' })
      expect(gateway.live('acc')).toEqual([])
      first.stop()

      gateway.requests.length = 0
      if (step === 'config') unblock()
      else await rm(folder, { recursive: true })
      account.id = 'other'
      await computer.keys.saveKey('other', generateMasterKey())
      const next = service(computer, gateway, account)
      await next.start()
      account.id = 'acc'
      await next.onAccountChanged()
      expect(await next.syncNow()).toMatchObject({
        enabled: false,
        keyInitialized: false,
        errorCode: null,
      })
      expect(await computer.keys.hasKey('other')).toBe(true)
      expect(gateway.requests.map(({ step }) => step)).toEqual([])
      expect(await computer.read('kept')).toBe('local')
      await expect(access(join(dir, 'reset.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      next.stop()
    },
  )

  async function loseResetResponse() {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('kept', 'local')
    const account = { id: 'acc' }
    const first = service(computer, gateway, account)
    const { recovery } = await first.enableFresh()
    const generation = gateway.vault('acc').generation
    // A proxy times out after the erase. A second POST would see a different generation.
    gateway.fault = ({ step }) => {
      if (step !== 'reset') return null
      gateway.fault = null
      return { status: 504, afterApplying: true }
    }
    await expect(first.resetCloudVault()).rejects.toMatchObject({ code: 'reset_unconfirmed' })
    expect(gateway.requests.filter(({ step }) => step === 'reset')).toHaveLength(1)
    expect(gateway.live('acc')).toEqual([])
    expect(gateway.vault('acc').generation).toBeGreaterThan(generation)
    expect(await computer.keys.hasKey('acc')).toBe(true)
    first.stop()

    gateway.requests.length = 0
    return { computer, gateway, account, recovery, generation }
  }

  it('checks an uncertain reset without repeating the erase or uploading', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const restarted = service(computer, gateway, account)
    await restarted.start()
    expect(await restarted.syncNow()).toMatchObject({ enabled: false, keyInitialized: false })
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    expect(await computer.read('kept')).toBe('local')
    restarted.stop()
  })

  it('recovers after another device writes to the new generation before restart', async () => {
    const { computer, gateway, account, recovery } = await loseResetResponse()
    const peer = await device()
    await peer.write('from-b', 'new content')
    const other = manager(peer, gateway, 'dev-b')
    const { recoveryCode } = await other.initializeNewKey()
    expect((await other.sync()).status).toBe('ok')
    const before = gateway.snapshot('acc')
    const { revision } = gateway.item('acc', 'from-b')

    gateway.requests.length = 0
    const restarted = service(computer, gateway, account)
    await restarted.start()
    const state = await restarted.syncNow()
    expect(state.enabled).toBe(false)
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    expect(gateway.snapshot('acc')).toEqual(before)
    expect(await computer.read('kept')).toBe('local')
    expect.soft(state).toMatchObject({ status: 'disabled', keyInitialized: false, errorCode: null })
    await expect
      .soft(restarted.restoreWithRecoveryCode(recovery.recoveryCode))
      .rejects.toMatchObject({
        code: 'recovery_code_mismatch',
      })
    expect.soft(await computer.keys.hasKey('acc')).toBe(false)
    expect(gateway.writes('acc')).toEqual([])

    const restored = await restarted.restoreWithRecoveryCode(recoveryCode)
    expect(restored).toMatchObject({ enabled: true, keyInitialized: true, errorCode: null })
    expect(await computer.read('from-b')).toBe('new content')
    expect(gateway.item('acc', 'from-b').revision).toBe(revision)
    for (const { step, headers } of gateway.requests) {
      expect(step).not.toMatch(/reset|delete/)
      if (step === 'put') {
        expect(headers['x-sync-vault-generation']).toBe(String(before.generation))
        expect(headers['x-sync-key-id']).toBe(before.keyId)
      }
    }
    expect((await other.sync()).status).toBe('ok')
    expect(await peer.read('kept')).toBe('local')
    restarted.stop()
  })

  it('keeps the reset pending if the reported generation is invalid', async () => {
    const { computer, gateway, account, generation } = await loseResetResponse()
    gateway.fault = ({ step }) =>
      step === 'status'
        ? { status: 200, extra: { enabled: true, vaultGeneration: generation + 0.5, itemCount: 0 } }
        : null
    const restarted = service(computer, gateway, account)
    await restarted.start()
    expect(await restarted.syncNow()).toMatchObject({
      enabled: false,
      errorCode: 'reset_unconfirmed',
    })
    expect(await computer.keys.hasKey('acc')).toBe(true)
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    restarted.stop()
  })

  it('keeps the reset pending if the account changes during the check', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    gateway.before = ({ step }) => {
      if (step === 'status') account.id = 'other'
    }
    const restarted = service(computer, gateway, account)
    await restarted.start()
    expect(await computer.keys.hasKey('acc')).toBe(true)
    await access(join(computer.dir, 'sync', 'acc', 'reset.json'))
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    restarted.stop()
  })

  it('does not use another endpoint to confirm a reset', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const restarted = service(computer, gateway, account, {
      accountBaseUrl: 'https://different.example.test',
    })
    await restarted.start()
    expect(await restarted.syncNow()).toMatchObject({
      enabled: false,
      errorCode: 'reset_unconfirmed',
    })
    expect(await computer.keys.hasKey('acc')).toBe(true)
    expect(gateway.requests).toEqual([])
    restarted.stop()
  })

  it.each(['damaged marker', 'different endpoint'])(
    'leaves a stuck reset on this computer only (%s)',
    async (reason) => {
      const { computer, gateway, account, recovery } = await loseResetResponse()
      const marker = join(computer.dir, 'sync', 'acc', 'reset.json')
      if (reason === 'damaged marker') await writeFile(marker, '{')
      const sync = service(computer, gateway, account, {
        accountBaseUrl: 'https://different.example.test',
      })
      await sync.start()
      const pending = await sync.getState()
      expect(pending.errorCode).toBe('reset_unconfirmed')
      expect(resolveSyncPageMode(pending)).toBe('reset')
      expect(pending.pendingResetId).toBeTruthy()
      const before = gateway.snapshot('acc')
      const leaving = sync.leavePendingReset(pending.pendingResetId!)
      // A concurrent reset cannot treat stopping the local check as a successful erase.
      await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'reset_unconfirmed' })
      const left = await leaving
      expect(left).toMatchObject({ status: 'disabled', enabled: false, keyInitialized: true })
      expect(left.pendingResetId).toBeUndefined()
      expect(resolveSyncPageMode(left)).toBe('resume')
      await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      sync.stop()

      const restarted = service(computer, gateway, account)
      await restarted.start()
      expect(await restarted.syncNow()).toMatchObject({ enabled: false, errorCode: null })
      expect(resolveSyncPageMode(await restarted.getState())).toBe('resume')
      expect((await restarted.getRecoveryCode()).recoveryCode).toBe(recovery.recoveryCode)
      expect(await computer.read('kept')).toBe('local')
      expect(gateway.requests).toEqual([])
      expect(gateway.snapshot('acc')).toEqual(before)
      restarted.stop()
    },
  )

  it('keeps the reset block if leaving cannot persist sync off', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const dir = join(computer.dir, 'sync', 'acc')
    await writeFile(join(dir, 'reset.json'), '{')
    const sync = service(computer, gateway, account)
    await sync.start()
    const pending = await sync.getState()
    blockWrites(join(dir, 'config.json'))
    await expect(sync.leavePendingReset(pending.pendingResetId!)).rejects.toMatchObject({
      code: 'reset_leave_failed',
    })
    await access(join(dir, 'reset.json'))
    await expect(sync.setEnabled(true)).rejects.toMatchObject({ code: 'reset_unconfirmed' })
    expect(gateway.requests).toEqual([])
    sync.stop()
  })

  it('cannot leave a reset for another account or interrupt an active check', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const sync = service(computer, gateway, account)
    const pending = await sync.getState()
    account.id = 'other'
    await mkdir(join(computer.dir, 'sync', 'other'), { recursive: true })
    await writeFile(join(computer.dir, 'sync', 'other', 'reset.json'), '{')
    const other = await sync.getState()
    await expect(sync.leavePendingReset(pending.pendingResetId!)).rejects.toMatchObject({
      code: 'account_changed',
    })
    expect((await sync.getState()).pendingResetId).toBe(other.pendingResetId)
    account.id = 'acc'
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    gateway.before = async ({ step }) => {
      if (step !== 'status') return
      entered.resolve()
      await resume.promise
    }
    const checking = sync.onAccountChanged()
    await entered.promise
    await expect(sync.leavePendingReset(pending.pendingResetId!)).rejects.toMatchObject({
      code: 'reset_unconfirmed',
    })
    resume.resolve()
    await checking
    expect(await computer.keys.hasKey('acc')).toBe(false)
    expect(gateway.requests.map(({ step }) => step)).toEqual(['status'])
    sync.stop()
  })

  it('does not return the previous account state after leaving a reset', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const sync = service(computer, gateway, account)
    const pending = await sync.getState()
    const load = computer.keys.loadKey.bind(computer.keys)
    computer.keys.loadKey = async (id) => {
      account.id = 'other'
      return load(id)
    }
    await expect(sync.leavePendingReset(pending.pendingResetId!)).rejects.toMatchObject({
      code: 'account_changed',
    })
    expect(gateway.requests).toEqual([])
    sync.stop()
  })

  it('refuses a startup key handoff while a reset is pending on disk', async () => {
    const { computer, gateway, account } = await loseResetResponse()
    const answer = Promise.withResolvers<boolean>()
    const restarted = service(computer, gateway, account, {
      answerRemoteKeyHandoffConfirm: (_id, approved) => {
        answer.resolve(approved)
        return true
      },
    })
    restarted.handleIncomingKeyHandoffConfirm({
      confirmId: 1,
      accountId: account.id,
      targetDeviceId: 'dev-a',
      requestingDeviceId: 'dev-b',
      requestingDeviceName: 'Peer B',
      via: 'direct',
      sasCode: '123 456',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    })
    expect(await answer.promise).toBe(false)
    expect(gateway.requests).toEqual([])
    restarted.stop()
  })

  it('keeps the key and vault when the server refuses the reset', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('kept', 'local')
    const account = { id: 'acc' }
    const sync = service(computer, gateway, account)
    await sync.enableFresh()
    const before = gateway.snapshot('acc')
    gateway.fault = ({ step }) => (step === 'reset' ? { status: 403, error: 'pro_required' } : null)
    await expect(sync.resetCloudVault()).rejects.toMatchObject({ code: 'pro_required' })
    sync.stop()
    const next = service(computer, gateway, account)
    await next.start()
    expect(await next.getState()).toMatchObject({ enabled: true, keyInitialized: true })
    expect(gateway.snapshot('acc')).toEqual(before)
    next.stop()
  })
})

describe('a vault that was replaced', () => {
  async function twoDevices() {
    const gateway = new FakeSyncGateway()
    const a = await device()
    const b = await device()
    const account = { id: 'acc' }
    const sync = service(a, gateway, account)
    await a.write('original', 'local')
    const { recovery } = await sync.enableFresh()
    const other = service(b, gateway, account, {
      getDeviceId: () => 'dev-b',
      createBackend: (_id, accountId, token) => gatewayBackend(gateway, accountId, 'dev-b', token),
      sendPeerNotification: (wire) => {
        sync.handleIncomingPeerNotification(wire)
        return true
      },
    })
    await other.restoreWithRecoveryCode(recovery.recoveryCode)
    const original = gateway.vault('acc').generation
    async function replace() {
      await other.resetCloudVault()
      await b.write('replacement', 'new vault')
      await other.enableFresh()
      other.stop()
      expect(gateway.vault('acc').generation).toBeGreaterThan(original)
      expect(gateway.item('acc', 'replacement').deleted).toBe(false)
      gateway.requests.length = 0
      return gateway.snapshot('acc')
    }
    return { sync, gateway, replace, original }
  }

  it('pins the vault seen during setup before a new computer queues a reset', async () => {
    const { sync, gateway, replace } = await twoDevices()
    sync.stop()
    const fresh = manager(await device(), gateway, 'dev-c')
    expect(await fresh.isVaultInUse()).toBe(true)
    expect((await fresh.getStatus()).vaultGeneration).toBe(0)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    gateway.before = async ({ step }) => {
      if (step !== 'status') return
      gateway.before = null
      entered.resolve()
      await resume.promise
    }
    const checking = fresh.isVaultInUse()
    await entered.promise
    const reset = fresh.eraseVault(async () => {}).catch((error: unknown) => error)
    const replacement = await replace()
    resume.resolve()
    await checking
    const result = await reset
    expect(gateway.snapshot('acc')).toEqual(replacement)
    expect(result).toMatchObject({ code: 'vault_generation_mismatch' })
    await fresh.dispose()
  })

  it('never retargets a queued reset when a background sync finds a replacement', async () => {
    const { sync, gateway, replace, original } = await twoDevices()
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    gateway.before = async ({ step }) => {
      if (step !== 'status') return
      gateway.before = null
      entered.resolve()
      await resume.promise
    }
    const checking = sync.syncNow()
    await entered.promise
    expect((await sync.getState()).vaultGeneration).toBe(original)
    const reset = sync.resetCloudVault().catch((error: unknown) => error)
    await vi.waitFor(async () => expect((await sync.getState()).enabled).toBe(false))
    const replacement = await replace()
    resume.resolve()
    await checking
    const result = await reset
    expect(
      gateway.requests
        .filter((r) => r.step === 'reset')
        .map((r) => Number(r.headers['x-sync-vault-generation'])),
    ).not.toContain(replacement.generation)
    expect(gateway.snapshot('acc')).toEqual(replacement)
    expect(result).toMatchObject({ code: 'vault_generation_mismatch' })
    sync.stop()
  })

  it('never retargets a reset after a peer notification reveals a replacement', async () => {
    const { sync, gateway, replace } = await twoDevices()
    const notified = Promise.withResolvers<void>()
    sync.onChange((state) => {
      if (state.status === 'generation_mismatch') notified.resolve()
    })
    const replacement = await replace()
    await notified.promise
    await expect(sync.resetCloudVault()).rejects.toMatchObject({
      code: 'vault_generation_mismatch',
    })
    expect(gateway.snapshot('acc')).toEqual(replacement)
    // Even a second confirmation cannot authorize a third generation.
    const third = gateway.renew('acc')
    await expect(sync.resetCloudVault()).rejects.toMatchObject({
      code: 'vault_generation_mismatch',
    })
    expect(gateway.vault('acc').generation).toBe(third)
    expect((await sync.resetCloudVault()).vaultGeneration).toBeGreaterThan(third)
    sync.stop()
  })

  it('resets only the vault the user saw', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    const before = gateway.vault('acc').generation
    const replaced = gateway.renew('acc')
    gateway.vault('acc').items = new Map()

    await expect(syncA.resetVault()).rejects.toMatchObject({ code: 'vault_generation_mismatch' })
    expect(gateway.vault('acc').generation).toBe(replaced)
    expect((await syncA.getStatus()).state).toBe('generation_mismatch')
    expect((await syncA.resetVault()).vaultGeneration).toBeGreaterThan(replaced)
    expect(replaced).toBeGreaterThan(before)
  })

  it('a reset drops the key and what sync knows, and keeps the content', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('a', 'v1')
    const sync = service(computer, gateway, { id: 'acc' })
    const first = await sync.enableFresh()
    const state = await sync.resetCloudVault()
    expect(state).toMatchObject({ enabled: false, keyInitialized: false })
    expect(gateway.live('acc')).toEqual([])
    expect(await computer.read('a')).toBe('v1')
    await expect(access(join(computer.dir, 'sync', 'acc', 'state.json'))).rejects.toThrow()

    const second = await sync.enableFresh()
    expect(second.recovery.recoveryCode).not.toBe(first.recovery.recoveryCode)
    expect(gateway.live('acc')).toHaveLength(1)
    sync.stop()
  })

  it('writes nothing until the user confirms, then keeps old deletions out of it', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('kept', 'v1')
    await a.write('gone', 'v1')
    await syncA.sync()
    await syncB.sync()
    await b.remove('gone')
    await syncB.sync()

    gateway.renew('acc')
    await syncA.sync({ acceptGenerationReset: true })
    expect(gateway.live('acc')).toHaveLength(2)
    gateway.requests.length = 0
    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])
    expect(await b.names()).toEqual(['kept.md'])

    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('ok')
    expect(gateway.writes('acc').filter((write) => write.startsWith('DELETE'))).toEqual([])
    expect(await b.read('gone')).toBe('v1')
    expect(gateway.live('acc')).toHaveLength(2)
  })

  it('stops when an older copy of the vault is put back', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    const older = gateway.snapshot('acc')
    await a.write('a', 'v2')
    await a.write('b', 'v1')
    await syncA.sync()
    await syncB.sync()

    gateway.restore('acc', older)
    gateway.requests.length = 0
    expect((await syncA.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])
    await syncA.sync({ acceptGenerationReset: true })
    await syncB.sync({ acceptGenerationReset: true })
    for (const computer of [a, b]) {
      expect(await computer.read('b')).toBe('v1')
    }
    const texts = [await a.read('a'), await b.read('a')]
    const conflicts = [...(await syncA.listConflicts()), ...(await syncB.listConflicts())]
    expect(texts.every((text) => text === 'v2') || conflicts.length > 0).toBe(true)
  })

  it('keeps an old key from filling a vault that lost everything', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    await syncB.sync()
    gateway.renew('acc')
    gateway.requests.length = 0

    expect((await syncB.sync()).status).toBe('generation_mismatch')
    expect(gateway.writes('acc')).toEqual([])

    // The other computer starts over with a key of its own.
    const fresh = await device()
    await fresh.write('a', 'v1')
    const sync = service(fresh, gateway, { id: 'acc' })
    const { recovery } = await sync.enableFresh()
    const before = gateway.snapshot('acc')
    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('locked')
    expect(gateway.snapshot('acc')).toEqual(before)
    expect(await b.read('a')).toBe('v1')

    await syncB.importRecoveryCode(recovery.recoveryCode)
    expect((await syncB.sync({ acceptGenerationReset: true })).status).toBe('ok')
    expect(gateway.live('acc')).toHaveLength(1)
    sync.stop()
  })

  it('shows the wait to the user, and only a confirmation ends it', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device()
    await computer.write('a', 'v1')
    const sync = service(computer, gateway, { id: 'acc' })
    await sync.enableFresh()
    gateway.renew('acc')
    expect((await sync.syncNow()).status).toBe('generation_mismatch')
    expect((await sync.syncNow()).status).toBe('generation_mismatch')
    expect(gateway.live('acc')).toEqual([])
    expect((await sync.confirmSync('generation')).status).toBe('idle')
    expect(gateway.live('acc')).toHaveLength(1)

    gateway.renew('acc')
    expect((await sync.confirmSync('generation')).status).toBe('generation_mismatch')
    expect(gateway.live('acc')).toEqual([])
    sync.stop()
  })

  it('lets no message from another computer end the wait', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    let send: (notification: SyncPeerChangeNotification) => void = () => {}
    const peerNotifier: SyncPeerNotifier = {
      notify: async () => {},
      subscribe: (listener) => {
        send = listener
        return () => {}
      },
    }
    const sync = manager(a, gateway, 'dev-a', { peerNotifier })
    sync.startPeerListening()
    gateway.renew('acc')
    expect((await sync.sync()).status).toBe('generation_mismatch')
    gateway.requests.length = 0
    send({
      accountId: 'acc',
      sourceDeviceId: 'dev-b',
      vaultGeneration: gateway.vault('acc').generation,
      changes: [],
      sentAt: Date.now(),
    })
    await sync.listConflicts()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(gateway.requests).toEqual([])
  })
})
