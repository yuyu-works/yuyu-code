// A default nobody chose, such as that of a preference a newer version added, is not a change.

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectSortMode } from '@shared/project-sort'
import { SettingsStore } from '../settings'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager, LocalSyncAdapter } from './manager'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

const KEY = 'appearance.projectSort'
const sortOf = (of: TestDevice): ProjectSortMode => of.settings.get().appearance.projectSort
const setSort = (of: TestDevice, projectSort: ProjectSortMode): unknown =>
  of.settings.update({ appearance: { projectSort } })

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

it('takes every value from the cloud after the settings file is gone', async () => {
  const { gateway, a, syncA, b } = await olderPeer()
  await sync(b, gateway, 'dev-b').sync()
  await b.settings.flush()
  await rm(settingsFile(b))
  const fresh = await restarted(b)
  expect(fresh.settings.get().appearance.alwaysOnTop).toBe(false)
  await sync(fresh, gateway, 'dev-b').sync()
  await syncA.sync()
  for (const of of [a, fresh]) {
    expect(sortOf(of)).toBe('activity')
    expect(of.settings.get().appearance.alwaysOnTop).toBe(true)
  }
})
