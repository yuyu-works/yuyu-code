// How many runs a routine keeps, on its way between computers: more applies at once, fewer waits for
// the user of each, and a version that knows only numbers neither loses the routine nor "all".

import { afterEach, describe, expect, it } from 'vitest'
import type { RoutinesDeps } from '../../agent-host/routines/manager'
import type { Routine, RoutineDraft } from '@shared/routines'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import type { SentItem } from './merge'
import { gatewayBackend, removeDevices } from './test-devices'
import { host, type TestHost } from './test-hosts'

afterEach(removeDevices)

const DRAFT: RoutineDraft = {
  name: 'Daily',
  prompt: 'Look around',
  agentId: 'claude-code',
  projectPath: null,
  options: [],
  trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
  scope: { level: 'read', web: false },
  timeLimitMinutes: 60,
  keptRunSessions: 100,
}
const ALL = { keptRunSessions: 200, keepAllRunSessions: true } as const
const NO_RUNS = { unseenFailed: 0, unseenEnded: 0, last: null, active: null, recent: [] }

/** Two computers that have the same routine, each with sessions of its runs by now. */
async function computers() {
  const gateway = new FakeSyncGateway()
  const runs = { sessions: 0, trims: 0 }
  const threads = {
    routine: async (call: string) => {
      if (call === 'beyond') runs.trims += 1
      if (call !== 'stats') return []
      return { ...NO_RUNS, runs: runs.sessions, sessions: runs.sessions }
    },
  } as unknown as RoutinesDeps['threads']
  const a = await host(gateway, 'dev-a', undefined, ['optional'], threads)
  const b = await host(gateway, 'dev-b', a, ['optional'], threads)
  const { id } = await a.routines().create(DRAFT)
  await sync(a, b)
  expect(await routineOf(b)).toMatchObject({ id, keptRunSessions: 100 })
  runs.sessions = 150

  /** Changes what the cloud has of the routine as a version without "Keep all" sends it back. */
  const changeOnOldVersion = async (changes: Partial<Routine>) => {
    const { masterKey } = (await a.device.keys.loadKey('acc'))!
    const { schemaVersion, itemId, blob, etag } = gateway.item('acc', 'routine')
    const { generation: vaultGeneration, keyId } = gateway.vault('acc')
    const at = { masterKey, accountId: 'acc', domain: 'optional', schemaVersion, itemId } as const
    const { laterFields, value, ...rest } = decryptSyncJson<
      SentItem & { value: object; lamport: number }
    >({ ...at, ciphertext: blob })
    const lamport = rest.lamport + 1
    const payload = { ...rest, value: { ...value, ...changes }, lamport, deviceId: 'dev-old' }
    const { ciphertext } = encryptSyncJson({ ...at, vaultGeneration, payload })
    const put = await gatewayBackend(gateway, 'acc', 'dev-old').put({
      ...{ domain: 'optional', itemId, schemaVersion, vaultGeneration, ciphertext },
      ...{ ifMatch: etag, keyId: keyId! },
    })
    expect(put.ok).toBe(true)
    return { value, laterFields }
  }
  /** Nothing is left to say, so the computers do not send each other the routine forever. */
  const settled = async () => {
    for (const each of [a, b, a, b]) {
      expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [], pushed: 0 })
    }
  }
  return { id, a, b, runs, changeOnOldVersion, settled }
}

async function sync(...hosts: TestHost[]): Promise<void> {
  for (const each of hosts) {
    expect(await each.sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
  }
}

const routineOf = async (of: TestHost): Promise<Routine | undefined> =>
  (await of.routines().list()).routines[0]

describe('the kept runs of a synced routine', () => {
  it('are all kept on the other computer too, until the user picks a number on each', async () => {
    const { id, a, b, runs, settled } = await computers()
    await a.routines().update(id, ALL)
    await sync(a, b)
    expect(await routineOf(b)).toMatchObject(ALL)
    expect(await routineOf(b)).not.toHaveProperty('syncedKeptRunSessions')
    await settled()

    // The highest number differs from all only in the field that earlier versions do not know.
    await b.routines().update(id, { keptRunSessions: 200, keepAllRunSessions: false })
    await sync(b, a)
    expect(await routineOf(a)).toMatchObject({ ...ALL, syncedKeptRunSessions: 200 })
    await settled()
    expect(runs.trims).toBe(1) // on the one it was picked on
  })

  it('stay on a computer until its user agrees to fewer, over a restart too', async () => {
    const { id, a, b, runs, settled } = await computers()
    await a.routines().update(id, { keptRunSessions: 10 })
    await sync(a, b)
    expect(runs.trims).toBe(1) // on the one it was picked on
    const asks = { keptRunSessions: 100, syncedKeptRunSessions: 10 }
    expect(await routineOf(b)).toMatchObject(asks)

    await b.routines().shutdown()
    await b.restart()
    await settled()
    await a.routines().update(id, { name: 'Renamed' })
    await sync(a, b)
    expect(await routineOf(b)).toMatchObject({ ...asks, name: 'Renamed' })
    await settled()
    expect(runs.trims).toBe(1)

    // Keeping the number it has is an answer too, which the other computers go by from then on.
    await b.routines().update(id, { keptRunSessions: 100 })
    await sync(b, a)
    for (const each of [a, b]) {
      expect(await routineOf(each)).toMatchObject({ keptRunSessions: 100 })
      expect(await routineOf(each)).not.toHaveProperty('syncedKeptRunSessions')
    }
    await settled()
    expect(runs.trims).toBe(1)
  })

  it('are 200 to a version that knows only numbers, whose changes leave all as it is', async () => {
    const { id, a, b, runs, changeOnOldVersion, settled } = await computers()
    await a.routines().update(id, ALL)
    await sync(a, b)
    const { value, laterFields } = await changeOnOldVersion({ name: 'Renamed' })
    // It skips a routine with a number it does not know, and sends one with other fields back.
    expect(value).toHaveProperty('keptRunSessions', 200)
    expect(value).not.toHaveProperty('keepAllRunSessions')
    // The hold, which limits what a routine may do, goes along the same way. Null says that there is
    // none, so a version that leaves it out is told apart from a user who took it back.
    expect(laterFields).toEqual({ keepAllRunSessions: true, hold: null })

    await sync(a, b)
    for (const each of [a, b]) {
      expect(await routineOf(each)).toMatchObject({ ...ALL, name: 'Renamed' })
      expect(await routineOf(each)).not.toHaveProperty('syncedKeptRunSessions')
    }
    await settled()

    // A number its user picks is asked about here like any other.
    await changeOnOldVersion({ keptRunSessions: 50 })
    await sync(a, b)
    for (const each of [a, b]) {
      expect(await routineOf(each)).toMatchObject({ ...ALL, syncedKeptRunSessions: 50 })
    }
    await settled()
    expect(runs.trims).toBe(0)
  })
})

it('leaves the runs still needed here when the routine is deleted on another computer', async () => {
  const gateway = new FakeSyncGateway()
  const runs = ['untouched', 'pinned']
  const present = new Set(runs)
  const kept = new Set<string>()
  let saves = false
  const threads = {
    routine: async (call: string) => {
      if (call === 'page') return { runs: runs.map((sessionId) => ({ sessionId })), older: null }
      return call === 'stats' ? { ...NO_RUNS, runs: runs.length, sessions: runs.length } : []
    },
  } as unknown as RoutinesDeps['threads']
  const a = await host(gateway, 'dev-a', undefined, ['optional'])
  const b = await host(gateway, 'dev-b', a, ['optional'], threads, {
    has: (sessionId) => present.has(sessionId) && !kept.has(sessionId),
    mustStay: async (sessionId) => sessionId === 'pinned',
    settledRunHold: async () => null,
    delete: async (sessionId) => void present.delete(sessionId),
    keep: async (sessionId) => void kept.add(sessionId),
    flush: async () => saves,
  })
  const { id } = await a.routines().create(DRAFT)
  await sync(a, b)
  expect(await routineOf(b)).toMatchObject({ id })

  // It stays until what it leaves is saved, and does not go back to where it was deleted meanwhile.
  await a.routines().syncDeleteTemplate(id)
  await a.sync.sync()
  await b.sync.sync()
  expect(await routineOf(b)).toMatchObject({ id })
  saves = true
  for (const each of [a, b, a, b]) await each.sync.sync()
  expect([await routineOf(a), await routineOf(b)]).toEqual([undefined, undefined])
  expect([[...present], [...kept]]).toEqual([['pinned'], ['pinned']])
})
