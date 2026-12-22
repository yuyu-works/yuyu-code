// A default nobody chose, such as that of a preference a newer version added, is not a change.

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import type { ProjectSortMode } from '@shared/project-sort'
import { SettingsStore } from '../settings'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager, LocalSyncAdapter } from './manager'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

const KEY = 'appearance.projectSort'
const DAY_MS = 24 * 60 * 60 * 1000
const sortOf = (of: TestDevice): ProjectSortMode => of.settings.get().appearance.projectSort
const setSort = (of: TestDevice, projectSort: ProjectSortMode): unknown =>
  of.settings.update({ appearance: { projectSort } })

const SERVER: MarketServer = {
  id: 'manual:1f0c6a52-3c1e-4d7a-9b52-0d7f6f0a4c11',
  name: 'notes',
  title: 'Notes',
  source: 'manual',
  version: null,
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'https://mcp.example.com/v1',
    headers: [],
  },
  agents: 'all',
  on: true,
}
const SKILL: MarketSkill = {
  id: 'github:ann/skills/notes',
  name: 'notes',
  description: 'Notes',
  source: 'github',
  origin: 'https://github.com/ann/skills',
  version: null,
  agents: 'all',
  on: true,
}

const settingsFile = (of: TestDevice): string => join(of.dir, 'settings.json')
const stored = async (of: TestDevice) =>
  JSON.parse(await readFile(settingsFile(of), 'utf8')) as { appearance: Record<string, unknown> }

const sync = (of: TestDevice, gateway: FakeSyncGateway, id: string): ConfigSyncManager =>
  manager(of, gateway, id, { enabledDomains: ['settings', 'client-prefs'] })

/** The adapter of the version before `KEY` was added, which neither reads nor writes it. */
function before(adapter: DesktopLocalSyncAdapter): LocalSyncAdapter {
  return {
    readLocalInput: async () => {
      const input = structuredClone(await adapter.readLocalInput())
      delete (input.settings as { appearance: Record<string, unknown> }).appearance.projectSort
      delete input.unsetSettings
      return input
    },
    applyRemoteChanges: ({ settings, ...batch }) => {
      const known = Object.entries(settings).filter(([key]) => key !== KEY)
      return adapter.applyRemoteChanges({ ...batch, settings: Object.fromEntries(known) })
    },
    restoreBackupState: (state, context) => adapter.restoreBackupState(state, context),
  }
}

/** The same computer after its app started again. */
async function restarted(of: TestDevice): Promise<TestDevice> {
  await of.settings.flush()
  const settings = await SettingsStore.load(of.dir)
  return {
    ...of,
    settings,
    adapter: new DesktopLocalSyncAdapter({ userDataPath: of.dir, settings }),
  }
}

/** The computer on the version that knows `KEY`, whose file the older one wrote without it. */
async function updated(of: TestDevice): Promise<TestDevice> {
  of.settings.update({ appearance: { alwaysOnTop: true } })
  await of.settings.flush()
  const file = await stored(of)
  delete file.appearance.projectSort
  await writeFile(settingsFile(of), JSON.stringify(file))
  return restarted(of)
}

/** A has the new version and chose `activity`; B synced that on the version before it. */
async function olderPeer() {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const old = await device()
  const syncA = sync(a, gateway, 'dev-a')
  await syncA.initializeNewKey()
  await old.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  await syncA.sync()
  const oldB = { ...old, adapter: before(old.adapter) as DesktopLocalSyncAdapter }
  await sync(oldB, gateway, 'dev-b').sync()
  setSort(a, 'activity')
  await syncA.sync()
  await sync(oldB, gateway, 'dev-b').sync()
  expect(sortOf(old)).toBe('manual')
  return { gateway, a, syncA, b: await updated(old) }
}

describe('a preference added by an update', () => {
  it('takes the value the cloud has instead of uploading the default', async () => {
    const { gateway, a, syncA, b } = await olderPeer()
    expect(sortOf(b)).toBe('manual')
    const syncB = sync(b, gateway, 'dev-b')
    expect((await syncB.sync()).status).toBe('ok')
    expect(sortOf(b)).toBe('activity')
    await syncA.sync()
    await syncB.sync()
    expect([sortOf(a), sortOf(b)]).toEqual(['activity', 'activity'])
  })

  it('still does after other changes and a restart before the first sync', async () => {
    const { gateway, a, syncA, b } = await olderPeer()
    b.settings.update({ appearance: { alwaysOnTop: false } })
    const later = await restarted(b)
    await sync(later, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([sortOf(a), sortOf(later)]).toEqual(['activity', 'activity'])
    expect(a.settings.get().appearance.alwaysOnTop).toBe(false)
  })

  it('uploads a value the user then chose there, also one equal to the default', async () => {
    const { gateway, a, syncA, b } = await olderPeer()
    setSort(b, 'manual')
    const later = await restarted(b)
    const syncB = sync(later, gateway, 'dev-b')
    await syncB.sync()
    await syncA.sync()
    expect([sortOf(a), sortOf(later)]).toEqual(['manual', 'manual'])

    setSort(later, 'activity')
    await syncB.sync()
    await syncA.sync()
    expect([sortOf(a), sortOf(later)]).toEqual(['activity', 'activity'])
    setSort(later, 'manual')
    await syncB.sync()
    await syncA.sync()
    expect([sortOf(a), sortOf(later)]).toEqual(['manual', 'manual'])
  })

  it('uploads a change made there before the first sync', async () => {
    const { gateway, a, syncA, b } = await olderPeer()
    setSort(a, 'manual')
    await syncA.sync()
    await sync(
      { ...b, adapter: before(b.adapter) as DesktopLocalSyncAdapter },
      gateway,
      'dev-b',
    ).sync()
    setSort(b, 'activity')
    await sync(b, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([sortOf(a), sortOf(b)]).toEqual(['activity', 'activity'])
  })

  it('keeps the default while neither side has a value, and syncs the first choice', async () => {
    const gateway = new FakeSyncGateway()
    const a = await updated(await device())
    const syncA = sync(
      { ...a, adapter: before(a.adapter) as DesktopLocalSyncAdapter },
      gateway,
      'dev-a',
    )
    await syncA.initializeNewKey()
    const b = await updated(await device())
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await syncA.sync()
    const syncB = sync(b, gateway, 'dev-b')
    expect((await syncB.sync()).status).toBe('ok')
    const newA = sync(a, gateway, 'dev-a')
    await newA.sync()
    expect([sortOf(a), sortOf(b)]).toEqual(['manual', 'manual'])
    setSort(a, 'activity')
    await newA.sync()
    await syncB.sync()
    expect([sortOf(a), sortOf(b)]).toEqual(['activity', 'activity'])
  })
})

describe('a default nobody chose', () => {
  it('does not reach the cloud before the choice of a computer that syncs later', async () => {
    const gateway = new FakeSyncGateway()
    const [oldA, oldB] = [await device(), await device()]
    const older = (of: TestDevice, id: string) =>
      sync({ ...of, adapter: before(of.adapter) as DesktopLocalSyncAdapter }, gateway, id)
    await older(oldA, 'dev-a').initializeNewKey()
    await oldB.keys.saveKey('acc', (await oldA.keys.loadKey('acc'))!.masterKey)
    await older(oldA, 'dev-a').sync()
    await older(oldB, 'dev-b').sync()

    const a = await updated(oldA)
    const syncA = sync(a, gateway, 'dev-a')
    await syncA.sync()
    const b = await updated(oldB)
    setSort(b, 'activity')
    expect((await sync(b, gateway, 'dev-b').sync()).status).toBe('ok')
    await syncA.sync()
    expect([sortOf(a), sortOf(b)]).toEqual(['activity', 'activity'])
  })

  it('gives way in every domain to a choice made before the first sync', async () => {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await device(), await device()]
    a.settings.update({ general: { sendKey: 'mod-enter' } })
    b.settings.update({ appearance: { theme: 'dark' } })
    const syncA = sync(a, gateway, 'dev-a')
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await syncA.sync()
    const result = await sync(b, gateway, 'dev-b').sync()
    expect([result.status, result.conflicts]).toEqual(['ok', []])
    await syncA.sync()
    for (const { settings } of [a, b]) {
      expect(settings.get().appearance.theme).toBe('dark')
      expect(settings.get().general.sendKey).toBe('mod-enter')
    }
  })

  it('leaves nothing to upload, however often it syncs', async () => {
    const gateway = new FakeSyncGateway()
    const syncA = sync(await device(), gateway, 'dev-a')
    await syncA.initializeNewKey()
    for (let round = 0; round < 3; round++) {
      expect(await syncA.sync()).toMatchObject({ status: 'ok', pushed: 0 })
    }
    expect(gateway.writes('acc', 'settings')).toEqual([])
  })

  it('is missing from the cloud without harm to an older version', async () => {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await device(), await device()]
    a.settings.update({ appearance: { alwaysOnTop: true } })
    b.settings.update({ appearance: { theme: 'dark' } })
    const syncA = sync(a, gateway, 'dev-a')
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await syncA.sync()
    const syncB = sync(
      { ...b, adapter: before(b.adapter) as DesktopLocalSyncAdapter },
      gateway,
      'dev-b',
    )
    const chosen = { theme: 'dark', alwaysOnTop: true }
    expect(await syncB.sync()).toMatchObject({ status: 'ok', deleted: 0, conflicts: [] })
    expect(b.settings.get().appearance).toMatchObject(chosen)
    await syncA.sync()
    expect(a.settings.get().appearance).toMatchObject(chosen)
    await syncB.sync()
    expect([(await syncA.sync()).pushed, (await syncB.sync()).pushed]).toEqual([0, 0])
  })
})

describe('after the settings file is gone', () => {
  const syncOf = (
    of: TestDevice,
    gateway: FakeSyncGateway,
    id: string,
    now?: () => number,
  ): ConfigSyncManager =>
    manager(of, gateway, id, { enabledDomains: ['skills', 'mcp', 'hosts-network'], now })
  const held = ({ settings }: TestDevice): number[] => {
    const { marketplace, remote } = settings.get()
    return [marketplace.mcp, marketplace.skills, remote.ownRelays].map((of) => of.length)
  }

  /** A and B hold a server, a skill and an own relay, which B took from the cloud by its clock. */
  async function holders(now?: () => number) {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await device(), await device()]
    a.settings.update({ marketplace: { mcp: [SERVER], skills: [SKILL] } })
    a.settings.addOwnRelay({ url: 'https://relay.example.com', pin: null })
    const syncA = syncOf(a, gateway, 'dev-a')
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await syncA.sync()
    await syncOf(b, gateway, 'dev-b', now).sync()
    expect(held(b)).toEqual([1, 1, 1])
    await b.settings.flush()
    return { gateway, a, syncA, b }
  }

  const lose = {
    missing: (of: TestDevice) => rm(settingsFile(of)),
    corrupt: (of: TestDevice) => writeFile(settingsFile(of), '{'),
  }

  it.each([false, true])('deletes nothing on the others, also restarted: %s', async (again) => {
    const { gateway, a, syncA, b } = await holders()
    await lose.missing(b)
    let fresh = await restarted(b)
    expect(held(fresh)).toEqual([0, 0, 0])
    if (again) {
      fresh.settings.update({ appearance: { alwaysOnTop: true } })
      fresh = await restarted(fresh)
    }
    const result = await syncOf(fresh, gateway, 'dev-b').sync()
    expect(result).toMatchObject({ status: 'ok', deleted: 0, conflicts: [] })
    await syncA.sync()
    expect([held(a), held(fresh)]).toEqual([
      [1, 1, 1],
      [1, 1, 1],
    ])
  })

  it.each(['missing', 'corrupt'] as const)(
    'deletes nothing when the clock is behind the last sync: %s',
    async (how) => {
      const { gateway, a, syncA, b } = await holders(() => Date.now() + DAY_MS)
      await lose[how](b)
      const fresh = await restarted(b)
      expect(await syncOf(fresh, gateway, 'dev-b').sync()).toMatchObject({ deleted: 0 })
      await syncA.sync()
      expect([held(a), held(fresh)]).toEqual([
        [1, 1, 1],
        [1, 1, 1],
      ])
    },
  )

  it.each(['missing', 'corrupt'] as const)(
    'syncs later changes when the clock was ahead at that time: %s',
    async (how) => {
      const { gateway, a, syncA, b } = await holders()
      await lose[how](b)
      const behind = (): number => Date.now() - DAY_MS
      let fresh = await restarted(b)
      await syncOf(fresh, gateway, 'dev-b', behind).sync()
      expect(held(fresh)).toEqual([1, 1, 1])
      fresh.settings.update({ marketplace: { mcp: [] } })
      for (let round = 0; round < 2; round++) {
        fresh = await restarted(fresh)
        await syncOf(fresh, gateway, 'dev-b', behind).sync()
        await syncA.sync()
        expect([held(a), held(fresh)]).toEqual([
          [0, 1, 1],
          [0, 1, 1],
        ])
      }
    },
  )

  it.each([true, false])('clears no font on the others, with saved choices: %s', async (saved) => {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await device(), await device()]
    const fontOf = (of: TestDevice) => of.settings.get().terminal.fontFamily
    a.settings.update({ terminal: { fontFamily: 'Fira Code' } })
    const syncA = sync(a, gateway, 'dev-a')
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    await syncA.sync()
    await sync(b, gateway, 'dev-b').sync()
    expect(fontOf(b)).toBe('Fira Code')
    await b.settings.flush()
    await lose.missing(b)
    if (!saved) {
      const path = join(b.dir, 'sync', 'files.json')
      const ledger = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      expect(ledger.settings).toBeDefined()
      delete ledger.settings
      await writeFile(path, JSON.stringify(ledger))
    }
    const fresh = await restarted(b)
    await sync(fresh, gateway, 'dev-b').sync()
    await syncA.sync()
    expect([fontOf(a), fontOf(fresh)]).toEqual(['Fira Code', 'Fira Code'])
  })

  it('syncs a deletion on a new computer whose clock was ahead', async () => {
    const { gateway, a, syncA, b } = await holders(() => Date.now() - DAY_MS)
    b.settings.update({ marketplace: { mcp: [] } })
    await syncOf(b, gateway, 'dev-b', () => Date.now() - DAY_MS).sync()
    await syncA.sync()
    expect([held(a), held(b)]).toEqual([
      [0, 1, 1],
      [0, 1, 1],
    ])
  })

  it.each([false, true])('takes every value from the cloud, also restarted: %s', async (again) => {
    const { gateway, a, syncA, b } = await olderPeer()
    await sync(b, gateway, 'dev-b').sync()
    await b.settings.flush()
    await rm(settingsFile(b))
    let fresh = await restarted(b)
    expect(fresh.settings.get().appearance.alwaysOnTop).toBe(false)
    if (again) {
      fresh.settings.update({ privacy: { hideAccount: false }, remote: { name: 'Desk' } })
      fresh = await restarted(fresh)
    }
    await sync(fresh, gateway, 'dev-b').sync()
    await syncA.sync()
    for (const of of [a, fresh]) {
      expect(sortOf(of)).toBe('activity')
      expect(of.settings.get().appearance.alwaysOnTop).toBe(true)
    }
  })
})
