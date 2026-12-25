// An upload whose answer never came may be in the cloud all the same, so the next round looks there
// before it says that the cloud never had it.

import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SettingsPatch } from '@shared/settings'
import { FakeSyncGateway } from './fake-gateway'
import type { ConfigSyncManager } from './manager'
import { device, manager, removeDevices, type TestDevice } from './test-devices'
import { host } from './test-hosts'

afterEach(removeDevices)

const DOMAINS = ['settings', 'commands-roles'] as const
const fontOf = (of: TestDevice) => of.settings.get().terminal.fontFamily ?? null
const setFont = (of: TestDevice, fontFamily: string | null) =>
  of.settings.update({ terminal: { fontFamily } })
const modesOf = (of: TestDevice) => of.settings.get().startModes
const setModes = (of: TestDevice, startModes: SettingsPatch['startModes']) =>
  of.settings.update({ startModes })

/** The cloud takes every write from now on, and no answer gets back. */
const loseReplies = (gateway: FakeSyncGateway): void => {
  gateway.fault = ({ step }) => (step === 'put' ? { status: 500, afterApplying: true } : null)
}

async function computers() {
  const gateway = new FakeSyncGateway()
  const [a, b] = [await device(), await device()]
  const start = (of: TestDevice, id: string) =>
    manager(of, gateway, id, { enabledDomains: [...DOMAINS] })
  const syncA = start(a, 'dev-a')
  const syncB = start(b, 'dev-b')
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  /** `act`s on A and uploads it, while the answer gets lost. */
  const unanswered = async (act: () => unknown, sync: ConfigSyncManager = syncA) => {
    await act()
    loseReplies(gateway)
    expect((await sync.sync()).status).toBe('error')
    gateway.fault = null
  }
  const settle = async (...syncs: ConfigSyncManager[]) => {
    for (const sync of syncs) {
      const { status, conflicts } = await sync.sync()
      expect([status, conflicts]).toEqual(['ok', []])
    }
  }
  return { gateway, a, b, syncA, syncB, restartA: () => start(a, 'dev-a'), unanswered, settle }
}

describe('a setting whose first upload went unanswered', () => {
  it('stays cleared once another computer cleared it', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => setFont(a, 'Old Font'))
    await settle(syncB)
    expect(fontOf(b)).toBe('Old Font')
    setFont(b, null)
    await settle(syncB, syncA, syncB)
    expect([fontOf(a), fontOf(b)]).toEqual([null, null])
  })

  it('gives up a start mode that was taken back elsewhere', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => setModes(a, { 'claude-code': 'full-access', codex: 'plan' }))
    await settle(syncB)
    setModes(b, { 'claude-code': null })
    await settle(syncB, syncA, syncB)
    expect([modesOf(a), modesOf(b)]).toEqual([{ codex: 'plan' }, { codex: 'plan' }])
  })

  it('keeps a start mode chosen after that upload', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => setModes(a, { 'claude-code': 'full-access' }))
    setModes(a, { codex: 'plan' })
    await settle(syncB)
    setModes(b, { 'claude-code': null, grok: 'plan' })
    await settle(syncB)
    setModes(b, { grok: 'auto' })
    await settle(syncB, syncA, syncB)
    const modes = { codex: 'plan', grok: 'auto' }
    expect([modesOf(a), modesOf(b)]).toEqual([modes, modes])
  })

  it('stays cleared after the app quit without the answer', async () => {
    const { gateway, a, b, syncA, syncB, restartA, settle } = await computers()
    await settle(syncA)
    setFont(a, 'Old Font')
    setModes(a, { 'claude-code': 'full-access' })
    const file = join(a.dir, 'sync', 'acc', 'state.json')
    let onDisk = ''
    gateway.before = ({ step }) => {
      if (step === 'put') onDisk ||= readFileSync(file, 'utf8')
    }
    await settle(syncA)
    gateway.before = null
    // The disk as it was when the first upload left, with nothing written after it.
    await writeFile(file, onDisk)
    await settle(syncB)
    expect([fontOf(b), modesOf(b)]).toEqual(['Old Font', { 'claude-code': 'full-access' }])
    setFont(b, null)
    setModes(b, { 'claude-code': null })
    await settle(syncB, restartA(), syncB)
    expect([fontOf(a), modesOf(a)]).toEqual([null, {}])
    expect([fontOf(b), modesOf(b)]).toEqual([null, {}])
  })

  it('stays cleared when the upload was tried again right away', async () => {
    const { gateway, a, b, syncA, syncB, settle } = await computers()
    setFont(a, 'Old Font')
    let puts = 0
    gateway.fault = ({ step }) =>
      step === 'put' && ++puts === 1 ? { status: 504, afterApplying: true } : null
    gateway.before = async ({ step }) => {
      if (step !== 'put' || puts !== 1) return
      puts += 1
      await settle(syncB)
      setFont(b, null)
      await settle(syncB)
    }
    await settle(syncA)
    gateway.before = null
    await settle(syncB)
    expect([fontOf(a), fontOf(b)]).toEqual([null, null])
  })

  it('still outranks a clear made before the cloud could have it', async () => {
    const { gateway, a, b, syncA, syncB, settle } = await computers()
    setFont(a, 'Own Font')
    let isFirst = true
    gateway.before = async ({ step }) => {
      if (step !== 'put' || !isFirst) return
      isFirst = false
      for (const font of ['Other Font', 'Third Font', null]) {
        setFont(b, font)
        await settle(syncB)
      }
    }
    await settle(syncA)
    gateway.before = null
    await settle(syncB)
    expect([fontOf(a), fontOf(b)]).toEqual(['Own Font', 'Own Font'])
  })
})

describe('a start mode added by a later upload that went unanswered', () => {
  it('goes once it was taken back elsewhere', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    setModes(a, { codex: 'plan' })
    await settle(syncA, syncB)
    await unanswered(() => setModes(a, { 'claude-code': 'full-access' }))
    await settle(syncB)
    expect(modesOf(b)).toEqual({ codex: 'plan', 'claude-code': 'full-access' })
    setModes(b, { 'claude-code': null })
    await settle(syncB, syncA, syncB)
    expect([modesOf(a), modesOf(b)]).toEqual([{ codex: 'plan' }, { codex: 'plan' }])
  })

  it('stays when another change was simply first', async () => {
    const { gateway, a, b, syncA, syncB, settle } = await computers()
    setModes(a, { codex: 'plan' })
    await settle(syncA, syncB)
    setModes(a, { 'claude-code': 'full-access' })
    let isFirst = true
    gateway.before = async ({ step }) => {
      if (step !== 'put' || !isFirst) return
      isFirst = false
      setModes(b, { codex: 'auto' })
      await settle(syncB)
    }
    await settle(syncA)
    gateway.before = null
    await settle(syncB)
    const modes = { codex: 'auto', 'claude-code': 'full-access' }
    expect([modesOf(a), modesOf(b)]).toEqual([modes, modes])
  })
})

describe('an item whose first upload went unanswered', () => {
  it('is deleted everywhere once it is deleted here', async () => {
    const { gateway, a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => a.write('ship', 'v1'))
    await a.remove('ship')
    await settle(syncB)
    expect(await b.read('ship')).toBe('v1')
    await settle(syncA, syncB)
    expect(gateway.live('acc')).toEqual([])
    expect([await a.read('ship'), await b.read('ship')]).toEqual([null, null])
  })

  it('takes an edit made on top of it without asking', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => a.write('ship', 'v1'))
    await settle(syncB)
    await b.write('ship', 'v2')
    await settle(syncB, syncA)
    expect(await a.read('ship')).toBe('v2')
  })

  it('sends a later edit without asking', async () => {
    const { a, b, syncA, syncB, unanswered, settle } = await computers()
    await unanswered(() => a.write('ship', 'v1'))
    await a.write('ship', 'v2')
    await settle(syncA, syncB)
    expect([await a.read('ship'), await b.read('ship')]).toEqual(['v2', 'v2'])
  })

  it('stays one provider when its address changes', async () => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a', undefined, ['optional'])
    const { id } = await a.providers().create({
      name: 'Relay',
      endpoints: { chat: 'https://one.example/v1' },
    })
    loseReplies(gateway)
    expect((await a.sync.sync()).status).toBe('error')
    gateway.fault = null
    const endpoints = { chat: 'https://two.example/v1' }
    await a.providers().update(id, { endpoints })
    expect((await a.sync.sync()).status).toBe('ok')
    expect(a.providers().list()).toMatchObject([{ id, endpoints }])
    const b = await host(gateway, 'dev-b', a, ['optional'])
    await b.sync.sync()
    expect(b.providers().list()).toMatchObject([{ id, endpoints }])
  })
})
