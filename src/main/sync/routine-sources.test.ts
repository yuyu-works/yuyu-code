// A routine that sync makes on another computer says there which one it came from (#1085).

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AccountClient } from '@shared/account-api'
import type { Routine, RoutineDraft } from '@shared/routines'
import { FakeSyncGateway } from './fake-gateway'
import { gatewayBackend, removeDevices, service } from './test-devices'
import { host, type TestHost } from './test-hosts'

const stops: Array<() => void> = []

afterEach(async () => {
  for (const stop of stops.splice(0)) stop()
  await removeDevices()
})

const DRAFT: RoutineDraft = {
  name: 'Daily',
  prompt: 'Look around',
  agentId: 'claude-code',
  projectPath: null,
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'edit', web: true },
  timeLimitMinutes: 60,
  keptRunSessions: 10,
}

const STUDIO = { deviceId: 'dev-a', name: 'Studio' }

function client(deviceId: string, name: string): AccountClient {
  const id = `session-${deviceId}`
  return { id, deviceId, kind: 'desktop', name, os: '', lastUsedAt: 1, current: false }
}

/** Two computers of one account, each with its own routines and the sync service of the app. */
async function computers() {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a')
  const b = await host(gateway, 'dev-b', a)
  const account = {
    now: Date.now(),
    lookups: 0,
    clients: async () => [client('dev-a', 'Studio'), client('dev-b', 'Laptop')],
  }
  const syncOf = async (of: TestHost, deviceId: string) => {
    const sync = service(
      { ...of.device, adapter: of.adapter },
      gateway,
      { id: 'acc' },
      {
        getDeviceId: () => deviceId,
        now: () => account.now,
        getAccountClients: () => {
          account.lookups += 1
          return account.clients()
        },
        createBackend: (_backend, id, token) => gatewayBackend(gateway, id, deviceId, token),
      },
    )
    stops.push(() => sync.stop())
    await sync.start()
    await sync.setEnabled(true)
    return sync
  }
  const syncA = await syncOf(a, 'dev-a')
  const syncB = await syncOf(b, 'dev-b')
  return { gateway, a, b, account, syncA, syncB }
}

async function routineOf(of: TestHost): Promise<Routine | undefined> {
  return (await of.routines().list()).routines[0]
}

describe('where a synced routine came from', () => {
  it('is noted with the copy, by the name the computer had then, and stays', async () => {
    const { gateway, a, b, account, syncA, syncB } = await computers()
    const { id } = await a.routines().create(DRAFT)
    await syncA.syncNow()
    await syncB.syncNow()
    expect(await routineOf(b)).toMatchObject({ id, enabled: false, syncedFrom: STUDIO })
    expect(await routineOf(a)).not.toHaveProperty('syncedFrom')

    // Neither a change from there, a new name of the computer nor a restart takes it away.
    account.clients = async () => [client('dev-a', 'Office'), client('dev-b', 'Laptop')]
    account.now += 60 * 60_000
    await a.routines().update(id, { prompt: 'Changed there' })
    await syncA.syncNow()
    await syncB.syncNow()
    expect(await routineOf(b)).toMatchObject({ prompt: 'Changed there', syncedFrom: STUDIO })
    await b.routines().update(id, { enabled: true })
    await b.routines().shutdown()
    await b.restart()
    expect(await routineOf(b)).toMatchObject({ enabled: true, syncedFrom: STUDIO })
    // The account is asked once, for the copy.
    expect(account.lookups).toBe(1)

    // It stays out of the cloud and is no change to upload.
    gateway.requests.length = 0
    await syncB.syncNow()
    await syncA.syncNow()
    expect(gateway.writes('acc', 'optional')).toEqual([])
  })

  it('is not added to a routine of this computer that another one changed', async () => {
    const { a, b, syncA, syncB } = await computers()
    const { id } = await a.routines().create(DRAFT)
    await syncA.syncNow()
    await syncB.syncNow()
    await b.routines().update(id, { prompt: 'Changed on the laptop' })
    await syncB.syncNow()
    await syncA.syncNow()
    const own = await routineOf(a)
    expect(own).toMatchObject({ prompt: 'Changed on the laptop', enabled: true })
    expect(own).not.toHaveProperty('syncedFrom')
    await a.routines().shutdown()
    expect(await readFile(join(a.device.dir, 'state', 'routines.json'), 'utf8')).not.toContain(
      'syncedFrom',
    )
    expect(await routineOf(b)).toMatchObject({ syncedFrom: STUDIO })
  })

  it('is not added to a routine of this computer that its cloud copy brings back', async () => {
    const { a, syncA } = await computers()
    const { id } = await a.routines().create(DRAFT)
    await syncA.syncNow()
    await a.routines().shutdown()
    await writeFile(join(a.device.dir, 'state', 'routines.json'), '{"version":1,"rout')
    await a.restart()
    expect(await routineOf(a)).toBeUndefined()
    await syncA.syncNow()
    expect(await routineOf(a)).toMatchObject({ id, enabled: false })
    expect(await routineOf(a)).not.toHaveProperty('syncedFrom')
  })

  it.each([
    ['cannot be asked', async (): Promise<AccountClient[]> => Promise.reject(new Error('offline'))],
    ['does not list it', async (): Promise<AccountClient[]> => [client('dev-b', 'Laptop')]],
    ['has no name for it', async (): Promise<AccountClient[]> => [client('dev-a', ' ')]],
  ])('has no name when the account %s', async (_name, clients) => {
    const { a, b, account, syncA, syncB } = await computers()
    account.clients = clients
    await a.routines().create(DRAFT)
    await syncA.syncNow()
    await syncB.syncNow()
    expect(await routineOf(b)).toMatchObject({ syncedFrom: { deviceId: 'dev-a', name: null } })
  })

  it('is noted when the copy is made on a later try', async () => {
    const { a, b, syncA, syncB } = await computers()
    await a.routines().create(DRAFT)
    await syncA.syncNow()
    const routines = b.routines()
    const upsert = routines.syncUpsertTemplate
    routines.syncUpsertTemplate = async () => {
      throw new Error('The disk is full')
    }
    await syncB.syncNow()
    expect(await routineOf(b)).toBeUndefined()
    routines.syncUpsertTemplate = upsert
    await syncB.syncNow()
    expect(await routineOf(b)).toMatchObject({ syncedFrom: STUDIO })
  })

  it('is noted when a deleted copy comes back from a conflict', async () => {
    const { a, b, syncA, syncB } = await computers()
    const { id } = await a.routines().create(DRAFT)
    await syncA.syncNow()
    await syncB.syncNow()
    await b.routines().syncDeleteTemplate(id)
    await a.routines().update(id, { prompt: 'Changed there' })
    await syncA.syncNow()
    const { conflicts } = await syncB.syncNow()
    expect(conflicts).toHaveLength(1)
    await syncB.resolveConflict({ id: conflicts[0]!.id, strategy: 'remote' })
    expect(await routineOf(b)).toMatchObject({
      prompt: 'Changed there',
      enabled: false,
      syncedFrom: STUDIO,
    })
  })
})
