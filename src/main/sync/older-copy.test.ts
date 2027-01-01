// Real files in temporary profiles, with an in-memory gateway and no live accounts.
import { cp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockFileWrites, clearBlockedFileWrites } from '../testing/block-write'
import * as processLog from '@shared/log/process-log'
import type { HostSyncBotPersonaSnapshot } from '@shared/config-sync-bridge'
import { BUILTIN_THEME_ID, THEME_FORMAT } from '@shared/themes'
import { writeTemporary } from '../atomic-write'
import { SettingsStore } from '../settings'
import {
  readPluginThemes,
  readThemeFolder,
  readThemeSources,
  readThemeTweaksFolder,
  ThemeStore,
} from '../themes'
import { FakeSyncGateway } from './fake-gateway'
import * as merge from './merge'
import { DesktopLocalSyncAdapter } from './local-adapter'
import {
  FOLDER_STAMP,
  lossesOf,
  noteLostFiles,
  noteSetAside,
  rememberFiles,
  savedChoices,
} from './synced-files'
import { device, manager, pair, removeDevices, service, type TestDevice } from './test-devices'
import { host } from './test-hosts'

/** What a write that was cut short leaves after the name of its file, up to 0.1.96 and since. */
const ENDINGS = ['.tmp', '.kettu-0123456789ab.tmp']
const CUT_SHORT = ['theme.css', 'tweak.json'].flatMap((file) => ENDINGS.map((end) => file + end))

afterEach(clearBlockedFileWrites)
afterEach(removeDevices)

async function backup(dir: string, name: string) {
  const path = join(dir, name)
  const copy = join(dir, 'backup')
  await cp(path, copy, { recursive: true })
  return async () => {
    await rm(path, { recursive: true })
    await cp(copy, path, { recursive: true })
  }
}

async function restart(of: TestDevice) {
  const settings = await SettingsStore.load(of.dir)
  return {
    ...of,
    settings,
    adapter: new DesktopLocalSyncAdapter({ userDataPath: of.dir, settings }),
  }
}

async function withThemes(of: TestDevice) {
  const dir = join(of.dir, 'themes')
  const sourcesFile = join(of.dir, 'theme-sources.json')
  const pluginFile = join(of.dir, 'plugin-themes.json')
  const themes = new ThemeStore(
    await readThemeFolder(dir),
    await readThemeSources(sourcesFile),
    await readPluginThemes(pluginFile),
    BUILTIN_THEME_ID,
    {
      dir,
      sourcesFile,
      pluginFile,
      initialTweaks: await readThemeTweaksFolder(join(of.dir, 'theme-tweaks')),
      select: () => {},
      changed: () => {},
    },
  )
  return {
    ...of,
    adapter: new DesktopLocalSyncAdapter({ userDataPath: of.dir, settings: of.settings, themes }),
  }
}

describe('an older folder', () => {
  it.each(['themes', 'theme-tweaks'])(
    'restores missing entries in %s and still accepts a real deletion',
    async (name) => {
      const gateway = new FakeSyncGateway()
      const { a, b } = await pair(gateway)
      const sync = async (of: TestDevice) =>
        manager(await withThemes(await restart(of)), gateway, of === a ? 'a' : 'b', {
          enabledDomains: ['themes'],
        }).sync()
      const dir = join(a.dir, name)
      await mkdir(dir)
      await sync(a)
      const restore = await backup(a.dir, name)
      const relative = name === 'themes' ? 'paper.json' : join(BUILTIN_THEME_ID, 'tweak.json')
      const file = join(dir, relative)
      const light = { colors: { 'bg-app': '#eeeedd' } }
      if (name === 'theme-tweaks') await mkdir(join(dir, BUILTIN_THEME_ID))
      await writeFile(
        file,
        JSON.stringify(
          name === 'themes'
            ? {
                kettuTheme: THEME_FORMAT,
                name: 'Paper',
                light,
                dark: { colors: { 'bg-app': '#222222' } },
              }
            : { version: 1, light },
        ),
      )
      expect(await sync(a)).toMatchObject({ status: 'ok', pushed: 1 })
      await sync(b)
      const peer = join(b.dir, name, relative)
      const content = await readFile(peer, 'utf8')
      await restore()
      expect(await sync(a)).toMatchObject({ status: 'ok', deleted: 0 })
      await sync(b)
      expect(await readFile(peer, 'utf8')).toEqual(content)
      expect(await readFile(file, 'utf8')).toEqual(content)
      await rm(name === 'themes' ? file : join(dir, BUILTIN_THEME_ID), { recursive: true })
      expect((await sync(a)).deleted).toBe(1)
    },
  )

  it('does not send a deletion for a Bot missing from the backup', async () => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a')
    await mkdir(join(a.device.dir, 'bots'))
    await a.sync.sync()
    const restore = await backup(a.device.dir, 'bots')
    a.bots.push({
      bot: {
        id: 'b-0123456789ab',
        name: 'Ops',
        handle: 'ops',
        description: '',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        limits: {},
        syncMode: 'replica',
        createdAt: 1,
        updatedAt: 1,
      },
      roleMarkdown: 'role',
    } as unknown as HostSyncBotPersonaSnapshot)
    expect((await a.sync.sync()).pushed).toBeGreaterThan(0)
    await restore()
    a.bots.pop()
    await a.restart()
    gateway.requests.length = 0
    await a.sync.sync()
    await a.sync.sync()
    expect(gateway.requests.filter((r) => r.method === 'DELETE')).toEqual([])
  })

  it('recognizes an unstamped backup from an earlier client, even during a run', async () => {
    const { a } = await pair(new FakeSyncGateway())
    const dir = join(a.dir, 'bots')
    await mkdir(dir)
    const restore = await backup(a.dir, 'bots')
    await rememberFiles(a.dir)
    await restore()
    await rememberFiles(a.dir)
    await noteLostFiles(a.dir)
    await rememberFiles(a.dir)
    await noteLostFiles(a.dir)
    expect(await lossesOf(a.dir)).toMatchObject([{ files: { replaced: ['bots'] } }])
  })
})

const domains = {
  enabledDomains: ['settings', 'client-prefs', 'mcp', 'skills', 'hosts-network'] as const,
}
const choices = {
  appearance: { theme: 'dark', alwaysOnTop: true },
  remote: { allowLanForwards: true },
  marketplace: { disabledBuiltinSkills: ['one'] },
  mcp: { kettu: { disabledTools: ['tool-a'] } },
}

async function computers() {
  const gateway = new FakeSyncGateway()
  const { a, b } = await pair(gateway)
  const sync = (of: TestDevice) =>
    manager(of, gateway, of === a ? 'dev-a' : 'dev-b', domains).sync()
  b.settings.update({ appearance: { theme: 'light', alwaysOnTop: false } })
  await b.settings.flush()
  const restore = await backup(b.dir, 'settings.json')
  a.settings.update({
    appearance: { theme: 'system', alwaysOnTop: false, textSize: 16 },
    remote: { allowLanForwards: false },
  })
  expect((await sync(a)).status).toBe('ok')
  expect((await sync(b)).status).toBe('ok')
  return { a, b, sync, restore, gateway }
}

describe.each(['missing', 'older'])('settings.json is %s', (how) => {
  it.each(['before', 'after'])(
    'keeps edits saved %s the loss, through another restart',
    async (when) => {
      const { a, b, sync, restore } = await computers()
      if (when === 'before') {
        b.settings.update(choices)
        await b.settings.flush()
      }
      if (how === 'missing') await rm(join(b.dir, 'settings.json'))
      else await restore()
      let after = await restart(b)
      if (when === 'after') after.settings.update(choices)
      await after.settings.flush()
      after = await restart(after)
      expect(await sync(after)).toMatchObject({ status: 'ok', conflicts: [], deleted: 0 })
      await sync(a)
      for (const of of [a, after]) {
        expect(of.settings.get()).toMatchObject(choices)
        expect(of.settings.get().appearance.textSize).toBe(16)
      }
      expect((await sync(after)).pushed).toBe(0)
    },
  )

  it('holds concurrent skill edits on both sides across rounds', async () => {
    const { a, b, sync, restore } = await computers()
    b.settings.update(choices)
    await b.settings.flush()
    a.settings.update({ marketplace: { disabledBuiltinSkills: ['two'] } })
    await sync(a)
    if (how === 'missing') await rm(join(b.dir, 'settings.json'))
    else await restore()
    const after = await restart(b)
    expect((await sync(after)).conflicts).toMatchObject([
      {
        itemId: '_builtin-disabled',
        localValue: { disabledBuiltinSkills: ['one'] },
        remoteValue: { disabledBuiltinSkills: ['two'] },
      },
    ])
    await sync(after)
    await sync(a)
    expect(after.settings.get().marketplace.disabledBuiltinSkills).toEqual(['one'])
    expect(a.settings.get().marketplace.disabledBuiltinSkills).toEqual(['two'])
  })
})

it('seeds an empty vault and still takes its singletons on first connection', async () => {
  const gateway = new FakeSyncGateway()
  const { a, b } = await pair(gateway)
  a.settings.update(choices)
  b.settings.update({ marketplace: { disabledBuiltinSkills: ['two'] } })
  expect((await manager(a, gateway, 'a', domains).sync()).pushed).toBeGreaterThan(0)
  expect((await manager(b, gateway, 'b', domains).sync()).conflicts).toEqual([])
  expect(b.settings.get()).toMatchObject(choices)
})

it('takes the cloud after a loss with an older ledger and no saved choices', async () => {
  const { a, b, sync, restore } = await computers()
  a.settings.update(choices)
  await sync(a)
  await sync(b)
  const path = join(b.dir, 'sync', 'files.json')
  const { version, present, losses, stamps } = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ version, present, losses, stamps }))
  await restore()
  const after = await restart(b)
  expect(await sync(after)).toMatchObject({ status: 'ok', deleted: 0, conflicts: [] })
  expect(after.settings.get()).toMatchObject(choices)
})

it('keeps later local edits without reviving the other settings in a backup', async () => {
  const { a, b, sync, restore } = await computers()
  a.settings.update(choices)
  await sync(a)
  await sync(b)
  await restore()
  const after = await restart(b)
  after.settings.update({ appearance: { textSize: 14 }, remote: { allowUserForwards: false } })
  await after.settings.flush()
  const again = await restart(after)
  await sync(again)
  await sync(a)
  for (const dev of [a, again]) {
    expect(dev.settings.get()).toMatchObject(choices)
    expect(dev.settings.get().appearance.textSize).toBe(14)
    expect(dev.settings.get().remote.allowUserForwards).toBe(false)
  }
})

it('does not turn a cleared list back on after restoring an older file', async () => {
  const { a, b, sync } = await computers()
  b.settings.update(choices)
  await sync(b)
  await sync(a)
  const path = join(b.dir, 'settings.json')
  const old = await readFile(path)
  b.settings.update({
    marketplace: { disabledBuiltinSkills: [] },
    mcp: { kettu: { disabledTools: [] } },
  })
  await b.settings.flush()
  await writeFile(path, old)
  const after = await restart(b)
  await sync(after)
  await sync(a)
  for (const of of [a, after]) {
    expect(of.settings.get().marketplace.disabledBuiltinSkills ?? []).toEqual([])
    expect(of.settings.get().mcp.kettu.disabledTools ?? []).toEqual([])
  }
})

it('keeps a choice of the default made after the loss', async () => {
  const { a, b, sync } = await computers()
  a.settings.update(choices)
  await sync(a)
  await sync(b)
  await rm(join(b.dir, 'settings.json'))
  const after = await restart(b)
  after.settings.update({ remote: { allowLanForwards: false } })
  await after.settings.flush()
  await sync(await restart(after))
  await sync(a)
  expect(a.settings.get().remote.allowLanForwards).toBe(false)
})

it('retries the same recovery if the first list fails', async () => {
  const { a, b, sync, gateway, restore } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  await restore()
  const after = await restart(b)
  gateway.fault = (request) => (request.step === 'list' ? { status: 500, error: 'internal' } : null)
  expect((await sync(after)).status).toBe('error')
  gateway.fault = null
  expect((await sync(after)).status).toBe('ok')
  await sync(a)
  expect(a.settings.get()).toMatchObject(choices)
})

it('preserves the order and webhook choice while their relays are coming back', async () => {
  const { a, b, sync } = await computers()
  const relay = a.settings.addOwnRelay({
    id: 'lab',
    name: 'Lab',
    url: 'https://lab.example.com',
    pin: null,
    enabled: true,
  })
  await sync(a)
  await sync(b)
  const order = [`own:${relay.id}`, 'official', 'community']
  b.settings.reorderRelays(order)
  b.settings.update({ remote: { webhookRelayId: relay.id } })
  await b.settings.flush()
  await rm(join(b.dir, 'settings.json'))
  const after = await restart(b)
  expect(await sync(after)).toMatchObject({ status: 'ok', conflicts: [], deleted: 0 })
  await sync(a)
  for (const of of [a, after])
    expect(of.settings.get().remote).toMatchObject({ webhookRelayId: relay.id, relayOrder: order })
})

it.each(['upgrade', 'restore'])(
  'preserves unrelated pending deletions and accepts remote edits after a folder %s',
  async (how) => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('edit', 'v1')
    await a.write('remove', 'original')
    await syncA.sync()
    await syncB.sync()
    const folders = ['themes', 'theme-tweaks', 'bots']
    for (const name of folders) await mkdir(join(b.dir, name))
    if (how === 'upgrade') {
      await writeFile(
        join(b.dir, 'sync', 'files.json'),
        JSON.stringify({ version: 1, present: folders, losses: [] }),
      )
    } else {
      await syncB.sync()
      await rm(join(b.dir, 'themes', FOLDER_STAMP))
    }
    await a.write('edit', 'v2')
    await syncA.sync()
    await b.remove('remove')
    const after = await restart(b)
    expect(await manager(after, gateway, 'dev-b').sync()).toMatchObject({
      status: 'ok',
      conflicts: [],
      deleted: 1,
    })
    await syncA.sync()
    expect(await b.read('edit')).toBe('v2')
    expect([await b.read('remove'), await a.read('remove')]).toEqual([null, null])
    await noteLostFiles(b.dir)
    expect(await lossesOf(b.dir)).toHaveLength(how === 'upgrade' ? 0 : 1)
    for (const folder of folders)
      expect((await stat(join(b.dir, folder, FOLDER_STAMP))).isFile()).toBe(true)
  },
)

it('does not copy unrelated settings into the local sync ledger', async () => {
  const { b } = await computers()
  b.settings.addOwnRelay({
    id: 'private',
    name: 'Other',
    url: 'https://private.example.com',
    pin: null,
    enabled: true,
  })
  b.settings.update(choices)
  await b.settings.flush()
  const ledger = await readFile(join(b.dir, 'sync', 'files.json'), 'utf8')
  expect(ledger).not.toContain('private.example.com')
  expect(ledger).not.toContain('ownRelays')
  expect(ledger).not.toContain('directPort')
})

it('keeps the live settings when their file disappears during a run', async () => {
  const { a, b, sync } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  await rm(join(b.dir, 'settings.json'))
  expect(await sync(b)).toMatchObject({ status: 'ok', conflicts: [], deleted: 0 })
  await sync(a)
  expect(a.settings.get()).toMatchObject(choices)
})

it('does not publish defaults after quarantining settings and restarting offline', async () => {
  const { a, b, sync } = await computers()
  a.settings.update(choices)
  await sync(a)
  await sync(b)
  await writeFile(join(b.dir, 'settings.json'), '{')
  const offline = await restart(b)
  await offline.settings.flush()
  const after = await restart(offline)
  expect(await sync(after)).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
  await sync(a)
  for (const computer of [a, after]) expect(computer.settings.get()).toMatchObject(choices)
})

it('does not replace a saved copy with an unprepared store while waiting for recovery', async () => {
  const { b } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  const ledger = async () =>
    JSON.parse(await readFile(join(b.dir, 'sync', 'files.json'), 'utf8')).settings
  const before = await ledger()
  await noteSetAside(b.dir, 'settings.json')
  b.settings.update({ remote: { allowLanForwards: false } })
  await b.settings.flush()
  expect(await ledger()).toEqual(before)
})

it('keeps offline edits through a failed pull and another restart', async () => {
  const { a, b, sync, restore, gateway } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  await restore()
  const after = await restart(b)
  gateway.fault = (request) => (request.step === 'list' ? { status: 500, error: 'internal' } : null)
  expect((await sync(after)).status).toBe('error')
  gateway.fault = null
  const again = await restart(after)
  expect(await sync(again)).toMatchObject({ status: 'ok', conflicts: [] })
  await sync(a)
  for (const computer of [again, a]) expect(computer.settings.get()).toMatchObject(choices)
})

it('syncs unrelated changes without stamping through folder links', async () => {
  const gateway = new FakeSyncGateway()
  const { a, b, syncA, syncB } = await pair(gateway)
  const target = join(b.dir, 'linked')
  await mkdir(target)
  for (const name of ['themes', 'bots', 'theme-tweaks']) {
    await symlink(target, join(b.dir, name), 'junction')
  }
  await a.write('edit', 'v1')
  await syncA.sync()
  expect((await syncB.sync()).status).toBe('ok')
  expect((await syncB.sync()).status).toBe('ok')
  expect(await b.read('edit')).toBe('v1')
  await expect(stat(join(target, FOLDER_STAMP))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('syncs a cleared terminal font instead of uploading one from a backup', async () => {
  const { a, b, sync } = await computers()
  const file = join(b.dir, 'settings.json')
  b.settings.update({ terminal: { fontFamily: 'Fira Code' } })
  await b.settings.flush()
  const old = await readFile(file)
  b.settings.update({ terminal: { fontFamily: 'Menlo' } })
  await sync(b)
  await sync(a)
  expect(a.settings.get().terminal.fontFamily).toBe('Menlo')
  b.settings.update({ terminal: { fontFamily: null } })
  await b.settings.flush()
  await writeFile(file, old)
  const after = await restart(b)
  expect(await sync(after)).toMatchObject({ status: 'ok', pushed: 1, conflicts: [] })
  await sync(a)
  expect(after.settings.get().terminal.fontFamily).toBeUndefined()
  expect(a.settings.get().terminal.fontFamily).toBeUndefined()
})

it('keeps a manual edit that did not change the settings stamp', async () => {
  const { a, b, sync } = await computers()
  b.settings.update({ appearance: { theme: 'dark' } })
  await sync(b)
  await sync(a)
  const file = join(b.dir, 'settings.json')
  const raw = JSON.parse(await readFile(file, 'utf8'))
  raw.appearance.theme = 'light'
  await writeFile(file, JSON.stringify(raw))
  const edited = await restart(b)
  await sync(edited)
  await sync(a)
  expect(a.settings.get().appearance.theme).toBe('light')
  await rm(file)
  const after = await restart(edited)
  expect(await sync(after)).toMatchObject({ status: 'ok', pushed: 0 })
  await sync(a)
  expect([a, after].map((of) => of.settings.get().appearance.theme)).toEqual(['light', 'light'])
})

it('leaves the markers and ledger untouched on idle rounds', async () => {
  const gateway = new FakeSyncGateway()
  const { a } = await pair(gateway)
  const syncA = manager(await withThemes(a), gateway, 'dev-a', { enabledDomains: ['themes'] })
  const folders = ['themes', 'theme-tweaks', 'bots']
  for (const name of folders) await mkdir(join(a.dir, name))
  const files = [
    ...folders.map((name) => join(a.dir, name, FOLDER_STAMP)),
    join(a.dir, 'sync', 'files.json'),
  ]
  const contents = () => Promise.all(files.map((path) => readFile(path, 'utf8')))
  await syncA.sync()
  const before = await contents()
  await syncA.sync()
  await syncA.sync()
  expect(await contents()).toEqual(before)
})

it.each(['themes', 'theme-tweaks'])(
  'resumes a restored %s folder on the next round without restarting',
  async (name) => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const options = { enabledDomains: ['themes', 'commands-roles'] as const, maxRounds: 1 }
    const open = async (of: TestDevice) =>
      manager(await withThemes(of), gateway, of === a ? 'dev-a' : 'dev-b', options)
    const dir = join(a.dir, name)
    await mkdir(dir)
    await (await open(a)).sync()
    const restore = await backup(a.dir, name)
    const relative = name === 'themes' ? 'paper.json' : join(BUILTIN_THEME_ID, 'tweak.json')
    const file = join(dir, relative)
    if (name === 'theme-tweaks') await mkdir(join(dir, BUILTIN_THEME_ID))
    const light = { colors: { 'bg-app': '#eeeedd' } }
    await writeFile(
      file,
      JSON.stringify(
        name === 'themes'
          ? {
              kettuTheme: THEME_FORMAT,
              name: 'Paper',
              light,
              dark: { colors: { 'bg-app': '#222222' } },
            }
          : { version: 1, light },
      ),
    )
    const live = await open(a)
    expect((await live.sync()).pushed).toBe(1)
    const other = await open(b)
    await other.sync()
    await restore()
    await b.write('edit', 'v1')
    await other.sync()
    gateway.requests.length = 0
    expect(await live.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect(await a.read('edit')).toBe('v1')
    expect((await live.getStatus()).issues).toMatchObject([
      { domain: 'themes', reason: 'folder_restored' },
    ])
    expect(await live.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect((await live.getStatus()).issues).toEqual([])
    expect(await readFile(file, 'utf8')).toBe(await readFile(join(b.dir, name, relative), 'utf8'))
    expect(gateway.requests.filter((request) => request.method === 'DELETE')).toEqual([])
    await noteLostFiles(a.dir)
    expect(await lossesOf(a.dir)).toMatchObject([{ files: { replaced: [name] } }])
  },
)

it('shows a restored Bots folder and resumes it in the running host', async () => {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a')
  const sync = manager({ ...a.device, adapter: a.adapter }, gateway, 'dev-a', {
    enabledDomains: ['optional'],
    optionalDomains: { botPersonas: true },
    maxRounds: 1,
  })
  const dir = join(a.device.dir, 'bots')
  await mkdir(dir)
  await sync.sync()
  await rm(join(dir, FOLDER_STAMP))
  expect((await sync.sync()).status).toBe('ok')
  expect((await sync.getStatus()).issues).toMatchObject([
    { domain: 'optional', reason: 'folder_restored' },
  ])
  expect((await sync.sync()).status).toBe('ok')
  expect((await sync.getStatus()).issues).toEqual([])
  expect(await lossesOf(a.device.dir)).toMatchObject([{ files: { replaced: ['bots'] } }])
  expect((await stat(join(dir, FOLDER_STAMP))).isFile()).toBe(true)
})

it('reports the pause and follows up immediately once a folder is reloaded', async () => {
  const gateway = new FakeSyncGateway()
  const a = await withThemes(await device())
  const dir = join(a.dir, 'themes')
  await mkdir(dir)
  const live = service(a, gateway, { id: 'acc' })
  const notices: string[] = []
  live.onChange((state) => {
    for (const issue of state.issues ?? []) notices.push(issue.reason)
  })
  await live.start()
  try {
    await live.enableFresh()
    await live.setDomainEnabled('themes', true)
    await rm(join(dir, FOLDER_STAMP))
    const done = await live.syncNow()
    expect(notices).toContain('folder_restored')
    expect(done.issues).toEqual([])
    expect((await stat(join(dir, FOLDER_STAMP))).isFile()).toBe(true)
  } finally {
    live.stop()
  }
})

it('retries a Bot stamp without reloading Bots while their sync is off', async () => {
  const gateway = new FakeSyncGateway()
  const { a } = await pair(gateway)
  let restores = 0
  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: a.dir,
    settings: a.settings,
    agentHost: {
      readSnapshot: async () => ({
        plugins: [],
        customSkills: [],
        botPersonas: [],
        routines: [],
        modelProviders: [],
        unavailableScopes: [],
        warnings: [],
      }),
      applyChanges: async (request) => {
        if (request.restoreBotPersonas) restores++
        return { botPersonasRestored: true, appliedCustomSkills: [], warnings: [] }
      },
    },
  })
  await mkdir(join(a.dir, 'bots'), { recursive: true })
  const unblock = blockFileWrites(join(a.dir, 'bots', FOLDER_STAMP))
  const disabled = manager({ ...a, adapter }, gateway, 'dev-a')
  await disabled.sync()
  unblock()
  await disabled.sync()
  expect(restores).toBe(0)
  const enabled = manager({ ...a, adapter }, gateway, 'dev-a', {
    enabledDomains: ['optional'],
    optionalDomains: { botPersonas: true },
  })
  await enabled.sync()
  expect(restores).toBe(1)
})

async function pullWithoutStamp() {
  const gateway = new FakeSyncGateway()
  const { a, b } = await pair(gateway)
  const options = { enabledDomains: ['themes', 'commands-roles'] as const }
  const dir = join(a.dir, 'themes')
  await mkdir(dir)
  const live = manager(await withThemes(a), gateway, 'dev-a', options)
  await live.sync()
  const restoreDir = await backup(a.dir, 'themes')
  const unblock = blockFileWrites(join(dir, FOLDER_STAMP))
  const restore = async (): Promise<void> => {
    unblock()
    await restoreDir()
  }
  const peerDir = join(b.dir, 'themes')
  await mkdir(peerDir)
  await writeFile(
    join(peerDir, 'paper.json'),
    JSON.stringify({
      kettuTheme: THEME_FORMAT,
      name: 'Paper',
      light: { colors: { 'bg-app': '#aaaaaa' } },
      dark: { colors: { 'bg-app': '#111111' } },
    }),
  )
  const peer = manager(await withThemes(b), gateway, 'dev-b', options)
  await peer.sync()
  await a.write('edit', 'v1')
  expect(await live.sync()).toMatchObject({ status: 'ok', pushed: 1 })
  expect((await live.getStatus()).issues).toMatchObject([
    { domain: 'themes', reason: 'write_failed' },
  ])
  const file = join(dir, 'paper.json')
  const pulled = await readFile(file, 'utf8')
  const reopen = async () => manager(await withThemes(await restart(a)), gateway, 'dev-a', options)
  return { b, file, gateway, live, peer, pulled, reopen, restore, unblock }
}

it('does not delete a pulled theme when its stamp failed and the old backup returns', async () => {
  const { b, file, gateway, live, peer, pulled, reopen, restore } = await pullWithoutStamp()
  const cursor = (await live.getStatus()).cursor
  const revision = gateway.item('acc', 'paper').revision
  await restore()
  gateway.requests.length = 0
  const restarted = await reopen()
  expect(await restarted.sync()).toMatchObject({ status: 'ok', deleted: 0 })
  expect(cursor).toBeLessThan(revision)
  await peer.sync()
  expect(await b.read('edit')).toBe('v1')
  expect(gateway.requests.filter((request) => request.method === 'DELETE')).toEqual([])
  expect(await readFile(file, 'utf8')).toBe(pulled)
  const onPeer = await readFile(join(b.dir, 'themes', 'paper.json'), 'utf8')
  expect(JSON.parse(onPeer)).toEqual(JSON.parse(pulled))
})

it('reloads a restored live folder before retrying its failed stamp', async () => {
  const { file, gateway, live, pulled, reopen, restore } = await pullWithoutStamp()
  await restore()
  gateway.requests.length = 0
  expect(await live.sync()).toMatchObject({ status: 'ok', deleted: 0 })
  const restarted = await reopen()
  expect(await restarted.sync()).toMatchObject({ status: 'ok', deleted: 0 })
  expect(gateway.requests.filter((request) => request.method === 'DELETE')).toEqual([])
  expect(await readFile(file, 'utf8')).toBe(pulled)
})

it('keeps an edit made while the pulled theme was waiting for its stamp', async () => {
  const { file, pulled, reopen, unblock } = await pullWithoutStamp()
  const edited = pulled.replace('#aaaaaa', '#abc123')
  expect(edited).not.toBe(pulled)
  await writeFile(file, edited)
  unblock()
  const restarted = await reopen()
  expect(await restarted.sync()).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
  expect(await restarted.listConflicts()).toMatchObject([{ domain: 'themes', itemId: 'paper' }])
  expect(await readFile(file, 'utf8')).toBe(edited)
})

it('confirms a pulled theme on retry and accepts a later deletion', async () => {
  const { file, gateway, live, reopen, unblock } = await pullWithoutStamp()
  unblock()
  expect(await live.sync()).toMatchObject({ status: 'ok', pushed: 0, conflicts: [] })
  const { cursor, issues } = await live.getStatus()
  expect(cursor).toBeGreaterThanOrEqual(gateway.item('acc', 'paper').revision)
  expect(issues).toEqual([])
  await rm(file)
  expect(await (await reopen()).sync()).toMatchObject({ status: 'ok', deleted: 1 })
})

it('isolates a failed stamp write and retries the folder without losing edits', async () => {
  const gateway = new FakeSyncGateway()
  const { a, b, syncB } = await pair(gateway)
  const dir = join(a.dir, 'themes')
  const unblock = blockFileWrites(join(dir, FOLDER_STAMP))
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'paper.json'),
    JSON.stringify({
      kettuTheme: THEME_FORMAT,
      name: 'Paper',
      light: { colors: { 'bg-app': '#aaaaaa' } },
      dark: { colors: { 'bg-app': '#111111' } },
    }),
  )
  const live = manager(await withThemes(a), gateway, 'dev-a', {
    enabledDomains: ['themes', 'commands-roles'],
  })
  await b.write('hello', 'v1')
  await syncB.sync()
  expect(await live.sync()).toMatchObject({ status: 'ok', pushed: 0 })
  expect(await a.read('hello')).toBe('v1')
  expect((await live.getStatus()).issues).toMatchObject([
    { domain: 'themes', reason: 'write_failed' },
  ])
  unblock()
  expect(await live.sync()).toMatchObject({ status: 'ok', pushed: 1 })
  expect((await live.getStatus()).issues).toEqual([])
})

it.each(['startModes', 'sounds', 'atLimit'])(
  'merges just the edited entry of %s into pending recovery',
  async (group) => {
    const { a, b, sync } = await computers()
    const file = join(b.dir, 'settings.json')
    b.settings.update({
      startModes: { codex: 'agent', 'claude-code': 'default' },
      atLimit: { codex: { mode: 'stop' }, 'claude-code': { mode: 'stop' } },
      notifications: { sounds: { approval: 'glass', bot: 'tink' } },
    })
    await b.settings.flush()
    const old = await readFile(file)
    b.settings.update({
      startModes: { codex: 'agent-full-access', 'claude-code': 'acceptEdits' },
      atLimit: { codex: { mode: 'wait' }, 'claude-code': { mode: 'wait' } },
      notifications: { sounds: { approval: 'chime', bot: 'pop' } },
    })
    await sync(b)
    await sync(a)
    await writeFile(file, old)
    const offline = await restart(b)
    const pending = offline.settings.syncChoices()
    if (group === 'startModes') offline.settings.update({ startModes: { codex: null } })
    else if (group === 'atLimit') offline.settings.update({ atLimit: { codex: { mode: 'stop' } } })
    else offline.settings.update({ notifications: { sounds: { approval: 'glass' } } })
    await offline.settings.flush()
    expect(pending.startModes).toMatchObject({ codex: 'agent-full-access' })
    expect(pending.atLimit).toEqual({ codex: { mode: 'wait' }, 'claude-code': { mode: 'wait' } })
    expect(pending['notifications.sounds']).toMatchObject({ approval: 'chime' })
    const after = await restart(offline)
    expect(await sync(after)).toMatchObject({ status: 'ok', conflicts: [] })
    await sync(a)
    for (const computer of [a, after]) {
      expect(computer.settings.get().startModes['claude-code']).toBe('acceptEdits')
      expect(computer.settings.get().atLimit).toEqual({
        codex: { mode: group === 'atLimit' ? 'stop' : 'wait' },
        'claude-code': { mode: 'wait' },
      })
      expect(computer.settings.get().notifications.sounds.bot).toBe('pop')
      if (group === 'sounds')
        expect(computer.settings.get().notifications.sounds.approval).toBe('glass')
    }
    if (group === 'startModes') expect(after.settings.get().startModes.codex).toBeUndefined()
  },
)

it('clears a limit rule found only in the older settings file', async () => {
  const { b } = await computers()
  b.settings.update({ atLimit: { codex: { mode: 'stop' }, 'claude-code': { mode: 'wait' } } })
  await b.settings.flush()
  const file = join(b.dir, 'settings.json')
  const old = await readFile(file)
  b.settings.update({ atLimit: { codex: null } })
  await b.settings.flush()
  await writeFile(file, old)
  const after = await restart(b)
  expect(after.settings.get().atLimit.codex).toEqual({ mode: 'stop' })
  expect(await after.settings.recoverSyncedSettings()).toBe(true)
  await after.settings.flush()
  expect((await restart(after)).settings.get().atLimit).toEqual({ 'claude-code': { mode: 'wait' } })
})

it('does not restore a mode or limit rule for an agent removed during recovery', async () => {
  const { b, sync } = await computers()
  b.settings.firstStart(['codex'])
  await b.settings.flush()
  const file = join(b.dir, 'settings.json')
  const old = await readFile(file)
  b.settings.update({
    startModes: { codex: 'agent' },
    atLimit: { codex: { mode: 'stop' }, 'claude-code': { mode: 'wait' } },
  })
  await b.settings.flush()
  await writeFile(file, old)
  const after = await restart(b)
  after.settings.removeAgent('codex')
  await after.settings.flush()
  const again = await restart(after)
  expect((await sync(again)).status).toBe('ok')
  expect(again.settings.get().startModes.codex).toBeUndefined()
  expect(again.settings.get().atLimit).toEqual({ 'claude-code': { mode: 'wait' } })
})

it('does not revive full access after restoring a backup and editing a different start mode', async () => {
  const { a, b, sync } = await computers()
  b.settings.update({ startModes: { codex: 'agent-full-access', 'claude-code': 'default' } })
  await sync(b)
  await sync(a)
  expect(a.settings.get().startModes.codex).toBe('agent-full-access')
  a.settings.update({ startModes: { 'codex~local': 'agent' } })
  const restore = await backup(b.dir, 'settings.json')
  b.settings.update({ startModes: { codex: null } })
  await b.settings.flush()
  await restore()
  const offline = await restart(b)
  offline.settings.update({ startModes: { 'claude-code': 'acceptEdits' } })
  await offline.settings.flush()
  const after = await restart(offline)
  for (const computer of [after, a, after, a]) {
    expect((await sync(computer)).status).toBe('ok')
    expect(computer.settings.get().startModes.codex).toBeUndefined()
    expect(computer.settings.get().startModes['claude-code']).toBe('acceptEdits')
    if (computer === a) expect(computer.settings.get().startModes['codex~local']).toBe('agent')
  }
})

it('keeps valid unsynced settings when a sibling in the recovery copy is invalid', async () => {
  const { a, b, sync, restore, gateway } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  const ledger = join(b.dir, 'sync', 'files.json')
  const read = async () => JSON.parse(await readFile(ledger, 'utf8'))
  const data = await read()
  data.settings.choices['appearance.textSize'] = 42
  await writeFile(ledger, JSON.stringify(data))
  await restore()
  const after = await restart(b)
  gateway.fault = (request) => (request.step === 'list' ? { status: 500, error: 'internal' } : null)
  expect((await sync(after)).status).toBe('error')
  await after.settings.flush()
  const saved = (await read()).settings?.choices
  expect(saved?.['appearance.textSize']).not.toBe(42)
  expect(saved?.['appearance.theme']).toBe('dark')
  gateway.fault = null
  const again = await restart(after)
  for (const of of [again, a, again]) {
    expect(await sync(of)).toMatchObject({ status: 'ok', conflicts: [] })
    expect(of.settings.get()).toMatchObject(choices)
    expect(of.settings.get().appearance.textSize).toBe(16)
  }
})

it('keeps good choices on disk even when rewriting settings fails after validation', async () => {
  const { b, restore } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  const ledger = join(b.dir, 'sync', 'files.json')
  const data = JSON.parse(await readFile(ledger, 'utf8'))
  data.settings.choices['terminal.fontFamily'] = 42
  await writeFile(ledger, JSON.stringify(data))
  await restore()
  const after = await restart(b)
  blockFileWrites(join(b.dir, 'settings.json'))
  await after.settings.recoverSyncedSettings()
  expect(await after.settings.flushWritten()).toBe(false)
  const saved = await savedChoices(b.dir)
  expect(saved?.['terminal.fontFamily']).toBeUndefined()
  expect(saved?.['appearance.theme']).toBe('dark')
  expect(saved?.['remote.allowLanForwards']).toBe(true)
})

it('discards an invalid recovery copy after falling back to the cloud', async () => {
  const { b, sync, restore, gateway } = await computers()
  const ledger = join(b.dir, 'sync', 'files.json')
  const read = async () => JSON.parse(await readFile(ledger, 'utf8'))
  const data = await read()
  data.settings.choices['terminal.fontFamily'] = 42
  await writeFile(ledger, JSON.stringify(data))
  await restore()
  const after = await restart(b)
  gateway.fault = (request) => (request.step === 'list' ? { status: 500, error: 'internal' } : null)
  expect((await sync(after)).status).toBe('error')
  expect(after.settings.syncChoices()['terminal.fontFamily']).not.toBe(42)
  expect((await read()).settings?.choices['terminal.fontFamily']).not.toBe(42)
  gateway.fault = null
  expect((await sync(after)).status).toBe('ok')
  expect(after.settings.syncChoices()['terminal.fontFamily']).not.toBe(42)
  expect((await read()).settings?.choices['terminal.fontFamily']).not.toBe(42)
  after.settings.update({ appearance: { alwaysOnTop: true } })
  await after.settings.flush()
  expect((await read()).settings.choices['terminal.fontFamily']).not.toBe(42)
})

it('skips hashing unchanged packages and notices a same-length CSS edit', async () => {
  const gateway = new FakeSyncGateway()
  const { a } = await pair(gateway)
  const root = join(a.dir, 'themes')
  for (const name of ['paper', 'ink']) {
    const dir = join(root, name)
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'theme.json'),
      JSON.stringify({ kettuTheme: 2, name, dark: { colors: { 'bg-app': '#101218' } } }),
    )
    await writeFile(join(dir, 'theme.css'), '.surface { color: red; }')
  }
  const live = manager(await withThemes(a), gateway, 'dev-a', { enabledDomains: ['themes'] })
  expect(await live.sync()).toMatchObject({ status: 'ok', pushed: 2 })
  const hash = vi.spyOn(merge, 'computeSyncChecksum')
  const packages = () =>
    hash.mock.calls
      .flatMap(([value]) => (Array.isArray(value) ? value : [value]))
      .filter((item) => item?.packageFiles)
      .map((item) => item.id)
  try {
    expect((await live.sync()).pushed).toBe(0)
    expect(packages()).toEqual([])
    await writeFile(join(root, 'paper', 'theme.css'), '.surface { color: tan; }')
    expect((await live.sync()).pushed).toBe(1)
    expect(packages()).toContain('paper')
    expect(packages()).not.toContain('ink')
  } finally {
    hash.mockRestore()
  }
})

it('reports a ledger failure separately and retries without rewriting settings', async () => {
  const { b } = await computers()
  const unblock = blockFileWrites(join(b.dir, 'sync', 'files.json'))
  b.settings.update(choices)
  const written = await b.settings.flushWritten()
  const read = b.adapter.readLocalInput().catch((error: Error) => error.message)
  const failure = await read
  unblock()
  await b.adapter.readLocalInput()
  expect(written).toBe(true)
  expect(failure).toContain('sync/files.json')
  expect(
    JSON.parse(await readFile(join(b.dir, 'sync', 'files.json'), 'utf8')).settings.choices[
      'remote.allowLanForwards'
    ],
  ).toBe(true)
})

it('does not restore a start mode cleared after a backup', async () => {
  const { a, b, sync } = await computers()
  const file = join(b.dir, 'settings.json')
  b.settings.update({ startModes: { codex: 'agent' } })
  await sync(b)
  await sync(a)
  const old = await readFile(file)
  b.settings.update({ startModes: { codex: null } })
  await b.settings.flush()
  await writeFile(file, old)
  const after = await restart(b)
  expect((await sync(after)).status).toBe('ok')
  expect(after.settings.get().startModes.codex).toBeUndefined()
})

it('respects choices made while sync stays off through multiple restarts', async () => {
  const { a, b, restore, sync } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  await restore()
  const offline = await restart(b)
  offline.settings.update({
    appearance: { theme: 'light' },
    marketplace: { disabledBuiltinSkills: ['later'] },
  })
  await offline.settings.flush()
  const after = await restart(offline)
  expect((await sync(after)).status).toBe('ok')
  await sync(a)
  for (const computer of [after, a]) {
    expect(computer.settings.get().marketplace.disabledBuiltinSkills).toEqual(['later'])
    expect(computer.settings.get().appearance.theme).toBe('light')
    expect(computer.settings.get().remote.allowLanForwards).toBe(true)
  }
})

it('ignores an interrupted marker write in each theme folder', async () => {
  const { a } = await pair(new FakeSyncGateway())
  for (const name of ['themes', 'theme-tweaks']) {
    const path = join(a.dir, name)
    await mkdir(path)
    await writeFile(join(path, `${FOLDER_STAMP}.tmp`), '{')
    await writeTemporary(join(path, FOLDER_STAMP), '{')
  }
  const log = vi.spyOn(processLog, 'writeLog')
  try {
    const input = await (await withThemes(a)).adapter.readLocalInput()
    expect(input.themes).toEqual([])
    expect(input.themeTweaks).toBeUndefined()
    expect(input.failedThemeIds).toBeUndefined()
    expect(
      log.mock.calls.filter(
        ([, source, message]) => source === 'themes' && message.includes(FOLDER_STAMP),
      ),
    ).toEqual([])
  } finally {
    log.mockRestore()
  }
})

it('protects the next pending recovery after an earlier one finished', async () => {
  const { b, sync } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  await rm(join(b.dir, 'settings.json'))
  const after = await restart(b)
  expect((await sync(after)).status).toBe('ok')
  await noteSetAside(b.dir, 'settings.json')
  after.settings.update({ remote: { allowLanForwards: false } })
  await after.settings.flush()
  expect((await savedChoices(b.dir))?.['remote.allowLanForwards']).toBe(true)
})

it('keeps the last saved copy intact while a failed ledger write waits for retry', async () => {
  const { b } = await computers()
  b.settings.update(choices)
  await b.settings.flush()
  const unblock = blockFileWrites(join(b.dir, 'sync', 'files.json'))
  await noteSetAside(b.dir, 'settings.json')
  const after = await restart(b)
  unblock()
  after.settings.update({ remote: { allowLanForwards: false } })
  const before = await savedChoices(b.dir)
  await after.settings.flush()
  expect(before?.['remote.allowLanForwards']).toBe(true)
  expect((await savedChoices(b.dir))?.['remote.allowLanForwards']).toBe(false)
})

it.each(CUT_SHORT)(
  'preserves a restored theme edit beside an interrupted write to %s',
  async (temporary) => {
    const gateway = new FakeSyncGateway()
    const { a } = await pair(gateway)
    const dir = join(a.dir, 'theme-tweaks', BUILTIN_THEME_ID)
    await mkdir(dir, { recursive: true })
    const css = join(dir, 'theme.css')
    const local = '.surface { color: red; }'
    const remote = '.surface { color: tan; }'
    await writeFile(css, local)
    await writeFile(join(dir, temporary), '{')
    const restore = await backup(a.dir, 'theme-tweaks')
    await rm(join(dir, temporary))
    await writeFile(css, remote)
    const live = manager(await withThemes(a), gateway, 'dev-a', {
      enabledDomains: ['themes'],
      maxRounds: 1,
    })
    expect((await live.sync()).pushed).toBe(1)

    await restore()
    gateway.requests.length = 0
    await live.sync()
    await live.sync()
    expect(await readFile(css, 'utf8')).toBe(local)
    expect(await live.listConflicts()).toMatchObject([
      {
        itemId: `tweak:${BUILTIN_THEME_ID}`,
        localValue: { cssText: local },
        remoteValue: { cssText: remote },
      },
    ])
    expect(gateway.writes('acc', 'themes')).toEqual([])
  },
)

it.each(ENDINGS)(
  'rejects unrelated files, directories and links posing as temporary tweak files (%s)',
  async (ending) => {
    const { dir } = await device()
    const root = join(dir, 'theme-tweaks')
    for (const id of ['other', 'another', 'nested', 'folder', 'linked', 'sound']) {
      await mkdir(join(root, id), { recursive: true })
      await writeFile(join(root, id, 'theme.css'), '.surface { color: red; }')
    }
    await writeFile(join(root, 'other', `unrelated${ending}`), '{')
    await writeFile(join(root, 'another', `theme.css.unrelated${ending}`), '{')
    await mkdir(join(root, 'nested', 'assets'))
    await writeFile(join(root, 'nested', 'assets', `theme.css${ending}`), '{')
    await mkdir(join(root, 'folder', `theme.css${ending}`))
    await writeFile(join(root, 'folder', `theme.css${ending}`, 'unrelated'), '{')
    await symlink(join(root, 'other'), join(root, 'linked', `tweak.json${ending}`), 'junction')
    await writeFile(join(root, 'sound', `theme.css${ending}`), '{')
    expect([...(await readThemeTweaksFolder(root)).keys()]).toEqual(['sound'])
  },
)
