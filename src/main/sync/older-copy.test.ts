// Real files in temporary profiles, with an in-memory gateway and no live accounts.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostSyncBotPersonaSnapshot } from '@shared/config-sync-bridge'
import { BUILTIN_THEME_ID, THEME_FORMAT } from '@shared/themes'
import { SettingsStore } from '../settings'
import {
  readPluginThemes,
  readThemeFolder,
  readThemeSources,
  readThemeTweaksFolder,
  ThemeStore,
} from '../themes'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { lossesOf, noteLostFiles, rememberFiles } from './synced-files'
import { manager, pair, removeDevices, type TestDevice } from './test-devices'
import { host } from './test-hosts'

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
    expect(await lossesOf(a.dir)).toMatchObject([{ files: { replaced: ['bots'] } }])
    await noteLostFiles(a.dir)
    await rememberFiles(a.dir)
    await noteLostFiles(a.dir)
    expect((await lossesOf(a.dir)).length).toBeLessThanOrEqual(2)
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
    appearance: { theme: 'system', alwaysOnTop: false, textSize: 'large' },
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
        expect(of.settings.get().appearance.textSize).toBe('large')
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
  after.settings.update({ appearance: { textSize: 'small' }, remote: { allowUserForwards: false } })
  await after.settings.flush()
  const again = await restart(after)
  await sync(again)
  await sync(a)
  for (const dev of [a, again]) {
    expect(dev.settings.get()).toMatchObject(choices)
    expect(dev.settings.get().appearance.textSize).toBe('small')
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

it('rechecks a previously synced folder with no stamp when upgrading', async () => {
  const { a } = await pair(new FakeSyncGateway())
  await mkdir(join(a.dir, 'bots'))
  await mkdir(join(a.dir, 'sync'), { recursive: true })
  await writeFile(
    join(a.dir, 'sync', 'files.json'),
    JSON.stringify({ version: 1, present: ['bots'], losses: [] }),
  )
  await noteLostFiles(a.dir)
  await rememberFiles(a.dir)
  await noteLostFiles(a.dir)
  expect(await lossesOf(a.dir)).toMatchObject([{ files: { replaced: ['bots'] } }])
})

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
