// What config sync may never do: delete content it only failed to read, or overwrite content the
// user has not been asked about.

import { chmod, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { carriesTool } from '@shared/bot-tools'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import { mcpProjectsEdit } from '@shared/mcp-server-edit'
import { SettingsStore } from '../settings'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace } from './provider'
import { device, manager, pair, removeDevices, service } from './test-devices'

afterEach(removeDevices)

const TOO_LARGE = 'x'.repeat(128 * 1024 + 1)
const FROM_A = 'manual:11111111-1111-4111-8111-111111111111'
const FROM_B = 'manual:22222222-2222-4222-8222-222222222222'
const DAY = 24 * 60 * 60 * 1000
const skill: MarketSkill = {
  id: 'kettu:abcdefgh23',
  name: 'notes',
  description: 'Notes',
  source: 'kettu',
  origin: '@kettu/notes',
  version: '1.0.0',
  agents: 'all',
  on: true,
}

it('keeps a send choice made after the final read of an incoming batch', async () => {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const options = { enabledDomains: ['settings'] as const }
  const syncA = manager(a, gateway, 'dev-a', options)
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  const syncB = manager(b, gateway, 'dev-b', options)
  a.settings.update({ general: { runningSend: 'queue' } })
  await syncA.sync()
  await syncB.sync()
  a.settings.update({ general: { runningSend: 'steer' }, appearance: { zoom: 1.25 } })
  await syncA.sync()
  const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
  b.adapter.applyRemoteChanges = (batch) => {
    b.adapter.applyRemoteChanges = apply
    b.settings.update({ general: { runningSend: 'quickReply' } })
    return apply(batch)
  }
  await syncB.sync()
  expect(b.settings.get().general.runningSend).toBe('quickReply')
  expect(b.settings.get().appearance.zoom).toBe(1.25)
  await syncA.sync()
  expect(a.settings.get().general.runningSend).toBe('quickReply')
})

describe('content that cannot be read', () => {
  it('keeps a command that grew too large on both sides, and syncs it once it shrinks', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('big', 'small')
    await syncA.sync()
    await syncB.sync()

    await a.write('big', TOO_LARGE)
    gateway.requests.length = 0
    for (let round = 0; round < 3; round++) {
      expect((await syncA.sync()).status).toBe('ok')
      await syncB.sync()
    }
    expect(gateway.writes('acc')).toEqual([])
    expect(await a.read('big')).toBe(TOO_LARGE)
    expect(await b.read('big')).toBe('small')
    expect((await syncA.getStatus()).issues).toEqual([
      { domain: 'commands-roles', itemId: 'command:big', title: 'big', reason: 'too_large' },
    ])

    await a.write('big', 'small again')
    await syncA.sync()
    await syncB.sync()
    expect(await b.read('big')).toBe('small again')
    expect((await syncA.getStatus()).issues).toEqual([])
  })

  it('holds back an update and a deletion from the cloud until the content can be read', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('one', 'v1')
    await a.write('two', 'v1')
    await syncA.sync()
    await syncB.sync()

    await a.write('one', TOO_LARGE)
    await a.write('two', TOO_LARGE)
    await b.write('one', 'v2 from b')
    await b.remove('two')
    await b.write('three', 'new')
    await syncB.sync()
    for (let round = 0; round < 3; round++) await syncA.sync()
    expect(await a.read('one')).toBe(TOO_LARGE)
    expect(await a.read('two')).toBe(TOO_LARGE)
    expect(await a.read('three')).toBe('new')

    await a.write('one', 'v1')
    await a.write('two', 'v1 edited')
    const result = await syncA.sync()
    expect(await a.read('one')).toBe('v2 from b')
    expect(await a.read('two')).toBe('v1 edited')
    expect(result.conflicts.map((conflict) => conflict.itemId)).toEqual(['command:two'])
  })

  it.skipIf(process.platform === 'win32')(
    'takes a folder without permission for unreadable, not for empty',
    async () => {
      const gateway = new FakeSyncGateway()
      const { a, b, syncA, syncB } = await pair(gateway)
      await a.write('c', 'v1')
      await syncA.sync()
      await syncB.sync()
      gateway.requests.length = 0
      await chmod(a.commands, 0o000)
      try {
        for (let round = 0; round < 3; round++) await syncA.sync()
        expect((await syncA.getStatus()).issues).toEqual([
          { domain: 'commands-roles', itemId: '', title: '', reason: 'read_failed' },
        ])
      } finally {
        await chmod(a.commands, 0o700)
      }
      expect(gateway.writes('acc')).toEqual([])
      await syncA.sync()
      await syncB.sync()
      expect(await a.read('c')).toBe('v1')
      expect(await b.read('c')).toBe('v1')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'keeps one unreadable file while the others go on syncing',
    async () => {
      const gateway = new FakeSyncGateway()
      const { a, b, syncA, syncB } = await pair(gateway)
      await a.write('broken', 'v1')
      await a.write('fine', 'v1')
      await syncA.sync()
      await syncB.sync()
      gateway.requests.length = 0

      await a.remove('broken')
      await symlink(join(a.dir, 'nowhere.md'), a.path('broken'))
      await a.write('fine', 'v2')
      for (let round = 0; round < 3; round++) await syncA.sync()
      await syncB.sync()
      expect(gateway.writes('acc')).toHaveLength(1)
      expect(await b.read('broken')).toBe('v1')
      expect(await b.read('fine')).toBe('v2')
      expect((await syncA.getStatus()).issues.map((issue) => issue.reason)).toEqual(['read_failed'])
    },
  )

  it('does not delete what was in a folder that is gone', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    gateway.requests.length = 0

    await rename(a.commands, `${a.commands}-away`)
    for (let round = 0; round < 3; round++) await syncA.sync()
    expect(gateway.writes('acc')).toEqual([])

    // An empty folder is a user who removed the last one.
    await mkdir(a.commands)
    await syncA.sync()
    await syncB.sync()
    expect(await b.read('c')).toBeNull()
  })

  it('does not delete own relay keys it could not read', async () => {
    const gateway = new FakeSyncGateway()
    const { a } = await pair(gateway)
    const keys: Record<string, string> = { home: 'relay-key' }
    let unreadable = false
    const adapter = new DesktopLocalSyncAdapter({
      userDataPath: a.dir,
      settings: a.settings,
      ownRelayKeys: {
        read: async () => {
          if (unreadable) throw new Error('locked')
          return { ...keys }
        },
        set: async (id, key) => void (keys[id] = key),
        delete: async (id) => void delete keys[id],
      },
    })
    const sync = manager(a, gateway, 'dev-a', { adapter, enabledDomains: ['secrets'] })
    await sync.sync()
    expect(gateway.live('acc', 'secrets')).toHaveLength(1)
    unreadable = true
    for (let round = 0; round < 3; round++) await sync.sync()
    expect(gateway.live('acc', 'secrets')).toHaveLength(1)
  })

  it('joins again after the settings were moved aside as corrupt, instead of deleting', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const domains = { enabledDomains: ['settings', 'mcp', 'commands-roles'] as const }
    a.settings.update({
      appearance: { theme: 'dark' },
      marketplace: {
        mcp: [
          {
            id: FROM_A,
            name: 'docs',
            title: 'Docs',
            source: 'manual',
            version: null,
            spec: {
              type: 'http',
              transport: 'streamable-http',
              url: 'https://docs.example.com/mcp',
              headers: [],
            },
            agents: 'all',
            on: true,
          } as never,
        ],
      },
    })
    await a.settings.flush()
    const first = manager(a, gateway, 'dev-a', domains)
    expect((await first.sync()).status).toBe('ok')
    expect(gateway.live('acc', 'mcp')).toHaveLength(2)
    await first.dispose()

    await new Promise((resolve) => setTimeout(resolve, 5))
    await writeFile(join(a.dir, 'settings.json'), '{ broken')
    const settings = await SettingsStore.load(a.dir)
    expect(settings.get().marketplace.mcp).toEqual([])
    const adapter = new DesktopLocalSyncAdapter({ userDataPath: a.dir, settings })
    const second = manager(a, gateway, 'dev-a', { ...domains, adapter })
    expect((await second.sync()).status).toBe('ok')
    expect(gateway.live('acc', 'mcp')).toHaveLength(2)
    expect(settings.get().marketplace.mcp.map((server) => server.name)).toEqual(['docs'])
    expect(settings.get().appearance.theme).toBe('dark')

    const other = manager(b, gateway, 'dev-b', domains)
    await other.sync()
    expect(b.settings.get().appearance.theme).toBe('dark')
  })

  it('does not delete what it left out when a backup is restored', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('from-a', 'v1')
    await syncA.sync()
    await b.write('big', TOO_LARGE)
    const { backupCreated } = await syncB.sync()
    expect(backupCreated).not.toBeNull()
    await b.write('big', 'small by now')
    await syncB.rollback(backupCreated!.id)
    expect(await b.read('big')).toBe('small by now')
    expect(await b.read('from-a')).toBeNull()
  })
})

describe('content that differs', () => {
  it('asks about a same-named command on the first connection and keeps the local one', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'from a')
    await a.write('same', 'equal')
    await syncA.sync()
    await b.write('c', 'from b')
    await b.write('same', 'equal')
    const result = await syncB.sync()
    expect(await b.read('c')).toBe('from b')
    expect(result.conflicts.map((conflict) => conflict.itemId)).toEqual(['command:c'])
    expect(gateway.writes('acc')).toHaveLength(2)

    await syncB.resolveConflict(result.conflicts[0]!.id, 'local')
    await syncB.sync()
    await syncA.sync()
    expect(await a.read('c')).toBe('from b')
  })

  it('takes the cloud for settings and the singletons on the first connection', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const domains = {
      enabledDomains: ['settings', 'skills', 'mcp', 'client-prefs', 'hosts-network'] as const,
    }
    a.settings.update({
      appearance: { theme: 'dark' },
      remote: { allowLanForwards: !a.settings.get().remote.allowLanForwards },
      marketplace: { disabledBuiltinSkills: ['one'] },
      mcp: { kettu: { disabledTools: ['tool-a'] } },
    } as never)
    b.settings.update({
      appearance: { theme: 'light' },
      marketplace: { disabledBuiltinSkills: ['two'] },
      mcp: { kettu: { disabledTools: ['tool-b'] } },
    } as never)
    await manager(a, gateway, 'dev-a', domains).sync()
    const result = await manager(b, gateway, 'dev-b', domains).sync()
    expect(result.conflicts).toEqual([])
    const settings = b.settings.get()
    expect(settings.appearance.theme).toBe('dark')
    expect(settings.remote.allowLanForwards).toBe(a.settings.get().remote.allowLanForwards)
    expect(settings.marketplace.disabledBuiltinSkills).toEqual(['one'])
    expect(settings.mcp.kettu.disabledTools).toEqual(['tool-a'])
  })

  it('turns an edit made while the round runs into a conflict', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.write('c', 'v2')
    await syncA.sync()
    gateway.before = async ({ step }) => {
      if (step !== 'get') return
      gateway.before = null
      await b.write('c', 'typed during the sync')
    }
    const result = await syncB.sync()
    expect(await b.read('c')).toBe('typed during the sync')
    expect(result.conflicts).toHaveLength(1)
    await syncB.resolveConflict(result.conflicts[0]!.id, 'remote')
    expect(await b.read('c')).toBe('v2')
  })

  it('keeps an edit made after the conflict was shown', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'from a')
    await syncA.sync()
    await b.write('c', 'from b')
    const { conflicts } = await syncB.sync()
    await b.write('c', 'from b, edited since')
    await syncB.resolveConflict(conflicts[0]!.id, 'local')
    expect(await b.read('c')).toBe('from b, edited since')
    await syncB.sync()
    await syncA.sync()
    expect(await a.read('c')).toBe('from b, edited since')
  })

  it('does not delete an item while its conflict waits for the user', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.remove('c')
    await b.write('c', 'v2 from b')
    await syncB.sync()
    gateway.requests.length = 0
    expect((await syncA.sync()).conflicts).toHaveLength(1)
    await syncA.sync()
    await syncA.sync()
    await syncB.sync()
    expect(gateway.writes('acc')).toEqual([])
    expect(await b.read('c')).toBe('v2 from b')
  })

  it('keeps both contents when two computers write the same item at once', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.write('c', 'from a')
    await b.write('c', 'from b')
    gateway.before = async ({ step }) => {
      if (step !== 'put') return
      gateway.before = null
      await syncA.sync()
    }
    const result = await syncB.sync()
    expect(result.status).toBe('ok')
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]).toMatchObject({
      localValue: { content: 'from b' },
      remoteValue: { content: 'from a' },
    })
    expect(await a.read('c')).toBe('from a')
    expect(await b.read('c')).toBe('from b')
  })

  it('runs again at once, with a backup, when a write finds a newer setting', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const domains = { enabledDomains: ['settings'] as const }
    const syncA = manager(a, gateway, 'dev-a', domains)
    const syncB = manager(b, gateway, 'dev-b', domains)
    await syncA.sync()
    await syncB.sync()
    b.settings.update({ general: { language: 'zh-CN' } } as never)
    gateway.before = async ({ step }) => {
      if (step !== 'put') return
      gateway.before = null
      a.settings.update({ general: { confirmQuitWhileRunning: false } } as never)
      await syncA.sync()
    }
    const result = await syncB.sync()
    expect(result.status).toBe('ok')
    expect(result.backupCreated).not.toBeNull()
    expect(b.settings.get().general.confirmQuitWhileRunning).toBe(false)
    await syncA.sync()
    expect(a.settings.get().general.language).toBe('zh-CN')
  })

  it('does not restore a skill removed during an update, even on retry', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const domains = { enabledDomains: ['skills'] as const }
    const syncA = manager(a, gateway, 'dev-a', domains)
    const syncB = manager(b, gateway, 'dev-b', domains)
    a.settings.update({ marketplace: { skills: [skill] } })
    await syncA.sync()
    await syncB.sync()
    expect(b.settings.get().marketplace.skills).toEqual([skill])
    const projects = { mode: 'only', paths: [join(b.dir, 'work')] }
    b.settings.update({ marketplace: { skills: [{ ...skill, projects }] } })
    a.settings.update({ marketplace: { skills: [{ ...skill, version: '2.0.0' }] } })
    await syncA.sync()

    const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
    b.adapter.applyRemoteChanges = (batch) => {
      const applying = apply(batch)
      if (batch.upserts.some(({ itemId }) => itemId === `ref:${skill.id}`)) {
        b.adapter.applyRemoteChanges = apply
        b.settings.update({ marketplace: { skillsEdit: { remove: [skill.id] } } })
      }
      return applying
    }
    for (let round = 0; round < 2; round++) {
      expect(await syncB.sync()).toMatchObject({ status: 'ok', deleted: 0 })
      expect(b.settings.get().marketplace.skills).toEqual([])
    }
  })

  it('does not delete an item that could not be added because of its name', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b } = await pair(gateway)
    const server = (id: string) =>
      ({
        id,
        name: 'docs',
        title: 'Docs',
        source: 'manual',
        version: null,
        spec: {
          type: 'http',
          transport: 'streamable-http',
          url: 'https://docs.example.com/mcp',
          headers: [],
        },
        agents: 'all',
        on: true,
      }) as never
    a.settings.update({ marketplace: { mcp: [server(FROM_A)] } })
    b.settings.update({ marketplace: { mcp: [server(FROM_B)] } })
    const domains = { enabledDomains: ['mcp'] as const }
    const syncA = manager(a, gateway, 'dev-a', domains)
    const syncB = manager(b, gateway, 'dev-b', domains)
    await syncA.sync()
    for (let round = 0; round < 3; round++) {
      await syncB.sync()
      await syncA.sync()
    }
    // Both servers and the built-in one.
    expect(gateway.live('acc', 'mcp')).toHaveLength(3)
    expect(a.settings.get().marketplace.mcp.map((entry) => entry.id)).toEqual([FROM_A])
    expect(b.settings.get().marketplace.mcp.map((entry) => entry.id)).toEqual([FROM_B])
  })

  it('brings back what was deleted while its domain was switched off', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    const optional = {
      botPersonas: false,
      routines: false,
      sshBookmarks: false,
      modelProviders: false,
    }
    syncA.updateDomainConfig(['settings'], optional)
    await syncA.sync()
    await a.remove('c')
    syncA.updateDomainConfig(['settings', 'commands-roles'], optional)
    await syncA.sync()
    await syncB.sync()
    expect(await a.read('c')).toBe('v1')
    expect(await b.read('c')).toBe('v1')
  })
})

describe('deletions', () => {
  it.each(['before deletion', 'during backup'])(
    'keeps local project choices when another computer deletes and restores a skill and HTTP MCP server (%s)',
    async (when) => {
      const gateway = new FakeSyncGateway()
      const { a, b } = await pair(gateway)
      const options = { enabledDomains: ['skills', 'mcp'] as const, requireExecutableGate: true }
      const syncA = manager(a, gateway, 'dev-a', options)
      const syncB = manager(b, gateway, 'dev-b', options)
      const server: MarketServer = {
        id: FROM_A,
        name: 'docs',
        title: 'Docs',
        source: 'manual',
        version: null,
        spec: {
          type: 'http',
          transport: 'streamable-http',
          url: 'https://docs.example.com/mcp',
          headers: [],
        },
        agents: 'all',
        on: true,
      }
      // Both paths have the same portable MCP target. Only the local choice changes.
      const paths = { p: join(b.dir, 'p', 'repo'), q: join(b.dir, 'q', 'repo') }
      const only = (key: 'p' | 'q') => ({ mode: 'only' as const, paths: [paths[key]] })
      const choose = async (key: 'p' | 'q') => {
        const projects = only(key)
        b.settings.update({ marketplace: { skillsEdit: { put: [{ ...skill, projects }] } } })
        const installed = b.settings.get().marketplace.mcp[0]!
        await b.settings.saveMcpProjects(
          { marketplace: { mcpProjects: mcpProjectsEdit(installed, projects) } },
          (apply) => apply(),
        )
      }
      const changeDuringBackup = async () => {
        const { createBackup } = SyncBackupStore.prototype
        const backup = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
        backup.mockImplementationOnce(async function (this: SyncBackupStore, params) {
          const snapshot = await createBackup.call(this, params)
          await choose('q')
          return snapshot
        })
        try {
          const result = await syncB.sync()
          expect(backup).toHaveBeenCalledOnce()
          expect(result.backupCreated).toMatchObject({ hasDeletions: true })
          return result
        } finally {
          backup.mockRestore()
        }
      }
      const round = async (scope: 'all' | 'p' | 'q' | 'removed') => {
        expect(await syncA.sync()).toMatchObject({ status: 'ok', conflicts: [] })
        const change = scope === 'removed' && when === 'during backup'
        const result = change ? await changeDuringBackup() : await syncB.sync()
        expect(result).toMatchObject({ status: 'ok', conflicts: [] })
        await b.settings.flush()
        const { skills, mcp } = (await SettingsStore.load(b.dir)).get().marketplace
        const portable = JSON.stringify(exportPortableWorkspace(await b.adapter.readLocalInput()))
        for (const path of Object.values(paths)) {
          expect(portable).not.toContain(JSON.stringify(path))
        }
        if (scope === 'removed') {
          expect(skills).toEqual([])
          expect(mcp).toEqual([])
          return
        }
        expect(skills.map((item) => item.id)).toEqual([skill.id])
        expect(mcp.map((item) => item.id)).toEqual([server.id])
        const expected = scope === 'all' ? undefined : only(scope)
        expect([skills[0]!.projects, mcp[0]!.projects]).toEqual([expected, expected])
        for (const [key, project] of Object.entries(paths)) {
          const allowed = scope === 'all' || scope === key
          expect(carriesTool('skill', skills[0]!, null, 'codex', project)).toBe(allowed)
          expect(carriesTool('mcp', mcp[0]!, null, 'codex', project)).toBe(allowed)
        }
      }

      a.settings.update({ marketplace: { skills: [skill], mcp: [server] } })
      await round('all')
      await choose('p')
      await round('p')
      await round('p')
      a.settings.update({ marketplace: { skills: [], mcp: [] } })
      await round('removed')
      a.settings.update({ marketplace: { skills: [skill], mcp: [server] } })
      const latest = when === 'during backup' ? 'q' : 'p'
      await round(latest)
      await round(latest)
    },
  )

  it('follows a deletion of 100 days ago, and asks when the item was edited', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('same', 'v1')
    await a.write('edited', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.remove('same')
    await a.remove('edited')
    await syncA.sync()
    for (const item of gateway.vault('acc').items.values()) item.updatedAt -= 100 * DAY
    await b.write('edited', 'v1 and more')
    gateway.requests.length = 0

    const result = await syncB.sync()
    expect(await b.read('same')).toBeNull()
    expect(await b.read('edited')).toBe('v1 and more')
    expect(result.conflicts.map((conflict) => conflict.itemId)).toEqual(['command:edited'])
    await syncA.sync()
    expect(gateway.writes('acc')).toEqual([])
    expect(await a.names()).toEqual([])
  })

  it('retries a failed local deletion after restart and protects a later edit', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('locked', 'original')
    await a.write('edited', 'original')
    await syncA.sync()
    await syncB.sync()
    await a.remove('locked')
    await a.remove('edited')
    await syncA.sync()
    gateway.requests.length = 0
    const apply = vi
      .spyOn(b.adapter, 'applyRemoteChanges')
      .mockImplementationOnce(async (batch) => ({
        upserts: [],
        deletes: batch.deletes.map((item) => ({ ...item, status: 'failed' as const })),
      }))
    await syncB.sync()
    expect(apply).toHaveBeenCalledOnce()
    apply.mockRestore()
    expect(await b.read('locked')).toBe('original')
    await syncB.dispose()
    await b.write('edited', 'new work')
    const resumed = manager(b, gateway, 'dev-b')
    const result = await resumed.sync()
    expect(await b.read('locked')).toBeNull()
    expect(await b.read('edited')).toBe('new work')
    expect(result.conflicts.map((conflict) => conflict.itemId)).toEqual(['command:edited'])
    expect(gateway.writes('acc')).toEqual([])
    await resumed.dispose()
  })

  it('lets a deleted item be created again on either computer', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.remove('c')
    await syncA.sync()
    await syncB.sync()

    await a.write('c', 'v1')
    await syncA.sync()
    await syncA.sync()
    expect(await a.read('c')).toBe('v1')
    const result = await syncB.sync()
    expect(result.conflicts).toEqual([])
    expect(await b.read('c')).toBe('v1')

    await b.remove('c')
    await syncB.sync()
    await syncA.sync()
    await b.write('c', 'v2')
    await syncB.sync()
    await syncA.sync()
    expect(await a.read('c')).toBe('v2')
  })

  it('does not delete a file that only shares its name with a deleted item', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await a.remove('c')
    await syncA.sync()
    await b.write('c', 'always been here')
    const result = await syncB.sync()
    expect(await b.read('c')).toBe('always been here')
    expect(result.conflicts).toHaveLength(1)
  })

  it('never deletes in the cloud what it has not uploaded', async () => {
    const gateway = new FakeSyncGateway()
    const { a, syncA } = await pair(gateway)
    await a.write('keep', 'v1')
    await syncA.sync()
    await a.write('c', 'v1')
    gateway.fault = ({ step }) => (step === 'put' ? { status: 500, error: 'internal' } : null)
    expect((await syncA.sync()).status).toBe('error')
    gateway.fault = null
    await a.remove('c')
    gateway.requests.length = 0
    await syncA.sync()
    expect(gateway.writes('acc')).toEqual([])
  })

  it('does not repeat a write whose reply was lost', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    await a.write('c', 'v1')
    await syncA.sync()
    await syncB.sync()
    await a.write('c', 'v2')
    let lost = true
    gateway.fault = ({ step }) => {
      if (step !== 'put' || !lost) return null
      lost = false
      return { status: 504, error: 'sync_timeout', afterApplying: true }
    }
    const result = await syncA.sync()
    expect(result.status).toBe('ok')
    expect(result.conflicts).toEqual([])
    const { revision } = gateway.item('acc', 'command')
    gateway.requests.length = 0
    await syncA.sync()
    expect(gateway.writes('acc')).toEqual([])
    expect(gateway.item('acc', 'command').revision).toBe(revision)
    await syncB.sync()
    expect(await b.read('c')).toBe('v2')
  })
})

describe('round trip', () => {
  it('carries a command byte for byte', async () => {
    const gateway = new FakeSyncGateway()
    const { a, b, syncA, syncB } = await pair(gateway)
    const content = '# 部署\r\n\t`$ARGUMENTS` \u{1F98A}\n\n'
    await a.write('ship', content)
    await syncA.sync()
    await syncB.sync()
    expect(await b.read('ship')).toBe(content)
    await rm(b.path('ship'))
    await syncB.sync()
    await syncA.sync()
    expect(await a.read('ship')).toBeNull()
  })
})

describe('logs', () => {
  it('name no item, content, device or token', async () => {
    const gateway = new FakeSyncGateway()
    const lines: string[] = []
    const line = (message: string, error?: unknown): void => {
      lines.push(`${message} ${error === undefined ? '' : String(error)}`)
    }
    const log = { info: line, warn: line, error: line }
    const readSnapshot = async (): Promise<never> => {
      throw new Error('secret-name at /secret-path')
    }
    const computer = await device({
      log,
      agentHost: { readSnapshot, applyChanges: readSnapshot },
    })
    const other = await device()
    await other.write('secret-name', 'secret-body')
    await manager(other, gateway, 'dev-b').initializeNewKey()
    const syncOther = manager(other, gateway, 'dev-b', {
      enabledDomains: ['commands-roles', 'mcp'],
    })
    await syncOther.sync()
    await computer.keys.saveKey('acc', (await other.keys.loadKey('acc'))!.masterKey)

    const sync = service(computer, gateway, { id: 'acc' }, { log })
    await sync.start()
    sync.onChange(() => {
      throw new Error('secret-name')
    })
    await rm(computer.commands, { recursive: true })
    await writeFile(computer.commands, 'not a folder')
    await sync.setEnabled(true)
    gateway.fault = () => ({ status: 500, error: 'secret-name' })
    await sync.syncNow()
    sync.stop()

    expect(lines.length).toBeGreaterThan(0)
    const text = lines.join('\n')
    expect(text).not.toMatch(/secret|token-acc|command:|\/.*yuyu-sync-|Test computer|dev-[ab]/)
  })
})

describe('keys and tokens', () => {
  it('stay on this computer until the user turns them on', async () => {
    const gateway = new FakeSyncGateway()
    const computer = await device({
      ownRelayKeys: {
        read: async () => ({ mine: 'access-key' }),
        set: async () => {},
        delete: async () => {},
      },
    })
    const sync = service(computer, gateway, { id: 'acc' })
    const { state } = await sync.enableFresh()
    expect(state.coreDomains.secrets).toBe(false)
    expect(gateway.live('acc', 'secrets')).toEqual([])
    await sync.setDomainEnabled('secrets', true)
    await sync.syncNow()
    expect(gateway.live('acc', 'secrets')).toHaveLength(1)
    sync.stop()
  })
})
