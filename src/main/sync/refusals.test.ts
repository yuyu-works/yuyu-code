// What the client makes of every refusal of the cloud: one item's trouble never stops the others,
// and no refusal counts as success.

import { afterEach, describe, expect, it } from 'vitest'
import { FakeSyncGateway, type GatewayFault, type GatewayRequest } from './fake-gateway'
import { gatewayBackend, manager, pair, removeDevices } from './test-devices'

afterEach(removeDevices)

async function refusedUpload(fault: GatewayFault) {
  const gateway = new FakeSyncGateway()
  const { a, b, syncA, syncB } = await pair(gateway)
  await a.write('old', 'v1')
  await a.write('gone', 'v1')
  await syncA.sync()
  await syncB.sync()
  await b.write('from-b', 'v1')
  await syncB.sync()

  await a.write('new', 'v1')
  await a.remove('gone')
  gateway.fault = (request) => (request.step === 'put' ? fault : null)
  const result = await syncA.sync()
  return { gateway, a, b, syncA, syncB, result }
}

describe('limits of the cloud', () => {
  it.each([
    { name: 'a full vault', status: 413, error: 'storage_quota_exceeded', reason: 'quota' },
    { name: 'a full store', status: 507, error: 'store_full', reason: 'store_full' },
    { name: 'too many items', status: 413, error: 'item_limit_exceeded', reason: 'item_limit' },
    { name: 'an item too large', status: 413, error: 'item_too_large', reason: 'too_large' },
    { name: 'a refused item', status: 400, error: 'invalid_request', reason: 'invalid' },
  ])('goes on downloading and deleting with $name', async ({ status, error, reason }) => {
    const { gateway, a, syncA, result } = await refusedUpload({ status, error })
    expect(result.status).toBe('ok')
    expect(await a.read('from-b')).toBe('v1')
    expect(gateway.live('acc')).toHaveLength(2)
    expect((await syncA.getStatus()).issues).toEqual([
      { domain: 'commands-roles', itemId: 'command:new', title: 'new', reason },
    ])

    gateway.fault = null
    await syncA.sync()
    expect(gateway.live('acc')).toHaveLength(3)
    expect((await syncA.getStatus()).issues).toEqual([])
  })

  it('sends nothing more once the vault is full', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    for (const name of ['a', 'b', 'c', 'd']) await a.write(name, 'x'.repeat(2000))
    gateway.quotaBytes = 4000
    await syncA.sync()
    const { issues, usedBytes, quotaBytes } = await syncA.getStatus()
    const puts = gateway.requests.filter((request) => request.step === 'put').length
    expect(puts).toBe(gateway.live('acc').length + 1)
    expect(issues).toHaveLength(4 - gateway.live('acc').length)
    expect(issues.every((issue) => issue.reason === 'quota')).toBe(true)
    expect(quotaBytes).toBe(4000)
    expect(usedBytes).toBeLessThanOrEqual(4000)
  })
})

describe('a busy or failing service', () => {
  it.each([429, 503, 504])('waits as told after %i and writes once', async (status) => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()

    const waits: number[] = []
    const backend = gatewayBackend(gateway, 'acc', 'dev-a')
    Object.assign(backend, { sleep: async (ms: number) => void waits.push(ms) })
    await a.write('a', 'v2')
    let refusals = 2
    gateway.fault = (request) =>
      request.step === 'put' && refusals-- > 0
        ? { status, error: 'busy', headers: { 'Retry-After': '7' } }
        : null
    const before = gateway.vault('acc').revision
    expect((await manager(a, gateway, 'dev-a', { backend }).sync()).status).toBe('ok')
    expect(waits).toEqual([7000, 7000])
    expect(gateway.vault('acc').revision).toBe(before + 1)
  })

  it('takes neither an error nor half a reply for success', async () => {
    const faults: Array<(request: GatewayRequest) => GatewayFault | null> = [
      () => ({ status: 500 }),
      (request) => (request.step === 'get' ? { status: 200, truncate: true } : null),
      (request) => (request.step === 'list' ? { status: 200, truncate: true } : null),
    ]
    for (const fault of faults) {
      const gateway = new FakeSyncGateway()
      const { a, b, syncA, syncB } = await pair(gateway)
      await a.write('a', 'v1')
      await syncA.sync()
      gateway.fault = fault
      expect((await syncB.sync()).status).toBe('error')
      expect(await b.names()).toEqual([])
      expect((await syncB.getStatus()).cursor).toBe(0)
      gateway.fault = null
      expect((await syncB.sync()).status).toBe('ok')
      expect(await b.read('a')).toBe('v1')
    }
  })

  it('stops after one refused renewal when the device was revoked', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    await syncA.sync()
    gateway.revoked.add('acc')
    const renewals: Array<string | undefined> = []
    const backend = gatewayBackend(gateway, 'acc', 'dev-a', async (refused) => {
      renewals.push(refused)
      return refused ? null : gateway.tokenOf('acc')
    })
    gateway.requests.length = 0
    const sync = manager(a, gateway, 'dev-a', { backend })
    expect((await sync.sync()).status).toBe('error')
    expect((await sync.getStatus()).errorCode).toBe('unauthorized')
    expect(renewals).toEqual([undefined, 'token-acc'])
    expect(gateway.requests).toHaveLength(1)
    expect(await a.read('a')).toBe('v1')
  })

  it('tells a switched-off service apart, without retrying', async () => {
    const gateway = new FakeSyncGateway()
    const { syncA } = await pair(gateway)
    gateway.fault = () => ({ status: 503, error: 'sync_disabled' })
    gateway.requests.length = 0
    expect((await syncA.sync()).status).toBe('error')
    expect((await syncA.getStatus()).errorCode).toBe('sync_disabled')
    expect(gateway.requests).toHaveLength(1)
  })

  it('stops for an erased account', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('a', 'v1')
    gateway.fault = () => ({ status: 403, error: 'vault_erased' })
    expect((await syncA.sync()).status).toBe('error')
    expect((await syncA.getStatus()).errorCode).toBe('vault_erased')
    expect(await a.read('a')).toBe('v1')
  })
})

describe('one broken item in the cloud', () => {
  it('syncs the others, names the broken one and lets go of it once it is replaced', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    for (const name of ['broken', 'fine', 'also-fine']) await a.write(name, 'v1')
    await syncA.sync()
    gateway.item('acc', 'broken').blob.reverse()
    expect((await syncB.sync()).status).toBe('ok')
    expect(await b.names()).toEqual(['also-fine.md', 'fine.md'])
    expect((await syncB.getStatus()).issues).toMatchObject([
      { itemId: 'command:broken', reason: 'undecryptable' },
    ])
    await syncB.sync()
    expect((await syncB.getStatus()).issues).toHaveLength(1)

    await a.write('broken', 'v2')
    await syncA.sync()
    await syncB.sync()
    expect(await b.read('broken')).toBe('v2')
    expect((await syncB.getStatus()).issues).toEqual([])
  })

  it('uploads a lost blob again from a computer that has the content', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('lost', 'v1')
    await syncA.sync()
    let missing = true
    gateway.before = (request) => {
      if (request.headers['if-match']) missing = false
    }
    gateway.fault = (request) =>
      request.step === 'get' && missing ? { status: 404, error: 'blob_missing' } : null

    expect((await syncB.sync()).status).toBe('ok')
    expect(await b.names()).toEqual([])
    expect((await syncB.getStatus()).issues).toMatchObject([{ reason: 'blob_missing' }])

    await b.write('lost', 'v1')
    await syncB.sync()
    expect(missing).toBe(false)
    expect((await syncB.getStatus()).issues).toEqual([])
    await syncA.sync()
    expect(await a.read('lost')).toBe('v1')
  })
})
