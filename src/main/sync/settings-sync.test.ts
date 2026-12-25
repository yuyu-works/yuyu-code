import { closeBehavior, closeBehaviorPatch, type CloseBehavior } from '@shared/close-behavior'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decryptSyncJson, encryptSyncJson, InMemorySyncKeyStore } from './crypto'
import { ConfigSyncManager, type SyncRunOptions } from './manager'
import type { SettingFields } from './settings-merge'
import { FakeVault, SettingsAdapter } from './testing/fakes'

const TITLES = 'general.sessionTitleConstraints'
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

type Settings = Record<string, Record<string, unknown>>

function setup() {
  const vault = new FakeVault()
  let recoveryCode: string | null = null
  const keyStore = new InMemorySyncKeyStore()
  const device = async (deviceId: string, settings: Settings, clockOffset = 0) => {
    let clock = 1_720_000_000_000 + clockOffset
    const dataDir = await mkdtemp(join(tmpdir(), 'kettu-settings-sync-'))
    tempDirs.push(dataDir)
    const adapter = new SettingsAdapter(settings)
    const manager = new ConfigSyncManager({
      accountId: 'acc-8680',
      deviceId,
      dataDir,
      keyStore,
      backend: vault,
      adapter,
      enabledDomains: ['settings', 'commands-roles'],
      now: () => (clock += 100),
    })
    if (recoveryCode === null) recoveryCode = (await manager.initializeNewKey()).recoveryCode
    else await manager.importRecoveryCode(recoveryCode)
    return {
      adapter,
      manager,
      get: (key: string) => {
        const [section, field] = key.split('.') as [string, string]
        return (adapter.settings as Settings)[section]?.[field]
      },
      set: (key: string, value: unknown) => {
        const [section, field] = key.split('.') as [string, string]
        adapter.settings = {
          ...adapter.settings,
          [section]: { ...(adapter.settings as Settings)[section], [field]: value },
        }
      },
      sync: async (options?: SyncRunOptions) => {
        const result = await manager.sync(options)
        expect(result.error).toBeUndefined()
        expect(result.status).toBe('ok')
        return result
      },
    }
  }
  /** The fields of a group in the cloud. `edit` replaces them the way another version would. */
  const cloud = async (
    groupId: string,
    edit?: (fields: SettingFields) => SettingFields,
  ): Promise<SettingFields> => {
    const { masterKey } = (await keyStore.loadKey('acc-8680'))!
    const stored = vault.store.get(groupId)!
    const about = {
      masterKey,
      accountId: 'acc-8680',
      domain: 'settings' as const,
      schemaVersion: stored.schemaVersion,
      itemId: groupId,
    }
    const payload = decryptSyncJson<{ fields: SettingFields }>({
      ...about,
      ciphertext: stored.ciphertext,
    })
    if (!edit) return payload.fields
    const fields = edit(payload.fields)
    const { ciphertext } = encryptSyncJson({
      ...about,
      vaultGeneration: vault.generation,
      payload: { ...payload, fields },
    })
    vault.revision += 1
    vault.store.set(groupId, {
      ...stored,
      ciphertext,
      revision: vault.revision,
      etag: `"${vault.revision}"`,
    })
    return fields
  }
  return { vault, device, cloud }
}

const MODELS = 'workflow.customModels'
const THEME = 'appearance.theme'

function startSettings(): Settings {
  return {
    general: { sessionTitleConstraints: '' },
    appearance: { theme: 'system' },
    workflow: { customModels: { codex: ['base'] }, customModelTiers: {} },
  }
}

async function pair(offsetB = 0) {
  const { vault, device, cloud } = setup()
  const a = await device('dev_a', startSettings())
  await a.sync()
  const b = await device('dev_b', startSettings(), offsetB)
  await b.sync()
  await a.sync()
  return { vault, device, cloud, a, b }
}

type Device = Awaited<ReturnType<typeof pair>>['a']

/** Syncs until the devices agree, then checks that nothing is left to send. */
async function settle(vault: FakeVault, devices: Device[]) {
  for (let round = 0; round < 3; round++) for (const each of devices) await each.sync()
  const puts = vault.puts
  for (const each of devices) await each.sync()
  expect(vault.puts).toBe(puts)
  for (const each of devices) expect(each.adapter.settings).toEqual(devices[0]!.adapter.settings)
}

describe('settings sync between devices (#8680)', () => {
  it('takes a snapshot when an upload that met a newer one replaces a local value', async () => {
    const { vault, a, b } = await pair(86_400_000)
    a.set(THEME, 'dark')
    b.set(THEME, 'light')
    vault.beforePut = async () => void (await b.sync())
    const before = (await a.manager.listBackups()).length
    const result = await a.sync()
    expect(a.get(THEME)).toBe('light')
    expect(await a.manager.listBackups()).toHaveLength(before + 1)
    expect(result.backupCreated).not.toBeNull()
    await a.manager.rollback(result.backupCreated!.id)
    expect(a.get(THEME)).toBe('dark')
  })

  it.each([-86_400_000, 86_400_000])(
    'lets the later change win with a clock %i ms off',
    async (offset) => {
      const { vault, a, b } = await pair(offset)
      a.set(THEME, 'dark')
      await a.sync()
      await b.sync()
      b.set(THEME, 'light')
      await b.sync()
      await settle(vault, [a, b])
      expect(a.get(THEME)).toBe('light')
      a.set(THEME, 'dark')
      await a.sync()
      await settle(vault, [a, b])
      expect(b.get(THEME)).toBe('dark')
    },
  )

  it('loses no entry when the vault is reset', async () => {
    const { vault, a, b } = await pair()
    b.set(MODELS, { codex: ['base', 'b1'] })
    await b.sync()
    await a.manager.resetVault()
    await a.sync()
    expect((await b.manager.sync({ acceptGenerationReset: true })).status).toBe('ok')
    await settle(vault, [a, b])
    expect(a.get(MODELS)).toEqual({ codex: ['base', 'b1'] })
  })
})

describe('edits made while a sync runs (#8680)', () => {
  it('keeps a setting changed after the pull began', async () => {
    const { vault, a, b } = await pair()
    a.set(THEME, 'dark')
    a.set(TITLES, 'from a')
    await a.sync()
    let gets = 0
    const edit = () => {
      // The last of the groups is read last, when the local settings were read long ago.
      if (++gets < 2) vault.beforeGet = edit
      else {
        b.set(THEME, 'light')
        b.set(TITLES, 'from b')
      }
    }
    vault.beforeGet = edit
    await b.sync()
    expect(b.get(THEME)).toBe('light')
    expect(b.get(TITLES)).toBe('from b')
    await settle(vault, [a, b])
    expect(a.get(THEME)).toBe('light')
    expect(a.get(TITLES)).toBe('from b')
  })

  it('keeps an item changed after the pull began, and one the cloud deleted', async () => {
    const { vault, a, b } = await pair()
    a.adapter.commands.set('one', 'v1')
    a.adapter.commands.set('two', 'v1')
    await settle(vault, [a, b])
    a.adapter.commands.set('one', 'from a')
    a.adapter.commands.delete('two')
    await a.sync()
    vault.beforeGet = () => {
      b.adapter.commands.set('one', 'from b')
      b.adapter.commands.set('two', 'from b')
    }
    await b.sync()
    expect([...b.adapter.commands.values()]).toEqual(['from b', 'from b'])
    await b.sync()
    expect([...b.adapter.commands.values()]).toEqual(['from b', 'from b'])
    expect(await b.manager.listConflicts()).toMatchObject([
      { itemId: 'command:one', localValue: { content: 'from b' } },
      { itemId: 'command:two', localValue: { content: 'from b' }, remoteValue: null },
    ])
  })

  it.each([
    ['changed', 'v3', { content: 'v3' }],
    ['deleted', null, null],
  ])('keeps an item changed while its upload found it %s', async (_, theirs, remoteValue) => {
    const { vault, a, b } = await pair()
    const { commands } = a.adapter
    commands.set('one', 'v1')
    await settle(vault, [a, b])
    // Changed and changed back, so it is sent again without a change to defend.
    commands.set('one', 'v2')
    vault.beforePut = () => Promise.reject(new Error('offline'))
    expect((await a.manager.sync()).status).toBe('error')
    commands.set('one', 'v1')
    vault.beforePut = async () => {
      if (theirs) b.adapter.commands.set('one', theirs)
      else b.adapter.commands.delete('one')
      await b.sync()
      vault.beforeGet = () => void commands.set('one', 'v4')
    }
    await a.sync()
    expect(commands.get('one')).toBe('v4')
    await a.sync()
    expect(commands.get('one')).toBe('v4')
    expect(await a.manager.listConflicts()).toMatchObject([
      { itemId: 'command:one', localValue: { content: 'v4' }, remoteValue },
    ])
  })
})

describe('snapshots (#8680)', () => {
  it('takes a snapshot before replacing or deleting an item and rolls back cleanly', async () => {
    const { a, b } = await pair()
    a.adapter.commands.set('one', 'v1')
    a.adapter.commands.set('two', 'v1')
    await a.sync()
    await b.sync()
    expect(b.adapter.commands.size).toBe(2)
    const before = (await b.manager.listBackups()).length
    a.adapter.commands.set('one', 'v2')
    await a.sync()
    const { backupCreated } = await b.sync()
    expect(backupCreated).not.toBeNull()
    a.adapter.commands.delete('two')
    await a.sync()
    expect((await b.sync()).backupCreated).not.toBeNull()
    expect(await b.manager.listBackups()).toHaveLength(before + 2)
    await b.manager.rollback(backupCreated!.id)
    expect(Object.fromEntries(b.adapter.commands)).toEqual({ one: 'v1', two: 'v1' })
  })

  it('counts those of automatic syncs apart from the others', async () => {
    const { a, b } = await pair()
    a.set(THEME, 'dark')
    await a.sync()
    const manual = (await b.sync()).backupCreated!
    expect(manual.automatic).toBeUndefined()
    for (let round = 0; round < 12; round++) {
      a.set(THEME, round % 2 === 0 ? 'light' : 'dark')
      await a.sync()
      expect((await b.sync({ automatic: true })).backupCreated).toMatchObject({ automatic: true })
    }
    const backups = await b.manager.listBackups()
    expect(backups.filter((snapshot) => snapshot.automatic)).toHaveLength(10)
    expect(backups.map(({ id }) => id)).toContain(manual.id)
  }, 30_000)

  it('does not take the same one again while a change cannot be applied', async () => {
    const { a, b } = await pair()
    a.set(THEME, 'dark')
    await a.sync()
    const before = (await b.manager.listBackups()).length
    b.adapter.failApplies = 5
    for (let round = 0; round < 5; round++) {
      expect((await b.manager.sync({ automatic: true })).status).toBe('error')
    }
    expect(await b.manager.listBackups()).toHaveLength(before + 1)
  })
})

describe('settings newer than 0.1.96 (#9593)', () => {
  const IDLE = { release: 'auto', outOfView: 5, inView: 30, limit: null }
  const start = (compact: boolean, indicators: string[]): Settings => ({
    idleSessions: { ...IDLE, compact },
    usage: { indicators },
    appearance: { theme: 'system' },
  })

  async function shared() {
    const { vault, device, cloud } = setup()
    const a = await device('dev_a', start(true, ['context', 'cacheHit']))
    await a.sync()
    return { vault, device, cloud, a }
  }

  it('uploads what 0.1.96 refuses under keys it skips', async () => {
    const { vault, device, cloud, a } = await shared()
    const idle = await cloud('agent-defaults')
    expect(idle.idleSessions?.value).toEqual(IDLE)
    expect(idle['idleSessions.compact']?.value).toBe(true)
    const usage = await cloud('usage')
    expect(usage['usage.indicators']?.value).toEqual(['context'])
    expect(usage['usage.indicators.cacheHit']?.value).toBe(true)

    const b = await device('dev_b', start(false, ['context', 'quota', 'reset']))
    await settle(vault, [a, b])
    expect(b.adapter.settings).toEqual(start(true, ['context', 'cacheHit']))
    b.set('idleSessions.compact', false)
    b.set('usage.indicators', ['context'])
    await b.sync()
    await settle(vault, [a, b])
    expect(a.adapter.settings).toEqual(start(false, ['context']))
  })

  it('keeps them when 0.1.96 writes the settings they belong to', async () => {
    const { cloud, a } = await shared()
    const written = (value: unknown) => ({
      value,
      lamport: 99,
      updatedAt: 1_730_000_000_000,
      deviceId: 'dev_old',
    })
    await cloud('agent-defaults', (fields) => ({
      ...fields,
      idleSessions: written({ ...IDLE, limit: 2 }),
    }))
    await cloud('usage', (fields) => ({
      ...fields,
      'usage.indicators': written(['context', 'reset']),
    }))
    await a.sync()
    expect(a.adapter.settings).toEqual({
      ...start(true, ['context', 'reset', 'cacheHit']),
      idleSessions: { ...IDLE, limit: 2, compact: true },
    })
  })
})

describe('what closing the window does, with a device on 0.1.96 (#8675)', () => {
  const startWith = (choice: CloseBehavior): Settings => ({
    general: { ...closeBehaviorPatch(choice).general, trayIcon: true },
    remote: { enabled: false },
  })
  const choiceOf = (settings: Record<string, unknown>) => closeBehavior(settings as never)

  it('reaches it as running in the background, beside a key it skips', async () => {
    const { vault, device, cloud } = setup()
    const a = await device('dev_a', startWith('quit'))
    const b = await device('dev_b', startWith('quit'))
    for (const [choice, background] of [
      ['minimize', true],
      ['quit', false],
      ['hide', true],
    ] as const) {
      const { general } = closeBehaviorPatch(choice)
      for (const [name, value] of Object.entries(general!)) a.set(`general.${name}`, value)
      await a.sync()
      await settle(vault, [a, b])
      expect(choiceOf(b.adapter.settings)).toBe(choice)
      const fields = await cloud('general')
      expect(fields['general.background']?.value).toBe(background)
      expect(fields['general.minimizeOnClose']?.value).toBe(choice === 'minimize')
    }
  })

  it('takes what 0.1.96 writes, which knows only running in the background', async () => {
    const { vault, device, cloud } = setup()
    const a = await device('dev_a', startWith('minimize'))
    await a.sync()
    let lamport = 90
    const oldWrites = (background: boolean) =>
      cloud('general', (fields) => ({
        ...fields,
        'general.background': {
          value: background,
          lamport: ++lamport,
          updatedAt: 1_730_000_000_000 + lamport,
          deviceId: 'dev_old',
        },
      }))
    await oldWrites(false)
    await settle(vault, [a])
    expect(choiceOf(a.adapter.settings)).toBe('quit')
    await oldWrites(true)
    await settle(vault, [a])
    expect(choiceOf(a.adapter.settings)).toBe('minimize')

    // Settings that never held the new key, as a vault only 0.1.96 wrote, hide the window.
    const c = setup()
    const old = await c.device('dev_old', { general: { background: true, trayIcon: true } })
    await old.sync()
    const d = await c.device('dev_d', startWith('quit'))
    await d.sync()
    expect(choiceOf(d.adapter.settings)).toBe('hide')
  })
})

describe('the days 0.1.96 deletes archived Bot work after (#9615)', () => {
  const BOTS = { maxConcurrent: null, allowAgentHandoff: true }
  const defaults = (): Settings => ({ bots: { ...BOTS } })

  it.each([90, null])('leaves %s days as another device has them', async (days) => {
    const { vault, device, cloud } = setup()
    const a = await device('dev_a', { bots: { ...BOTS, archivedWorkRetentionDays: days } })
    await a.sync()
    const b = await device('dev_b', defaults())
    await b.sync()
    b.set('bots.maxConcurrent', 4)
    await settle(vault, [b, a])
    const expected = { ...BOTS, maxConcurrent: 4, archivedWorkRetentionDays: days }
    expect((await cloud('agent-defaults')).bots?.value).toEqual(expected)
    expect(a.adapter.settings).toEqual({ bots: expected })
    expect(b.adapter.settings).toEqual({ bots: expected })
    const { puts } = vault
    await settle(vault, [a, b])
    expect(vault.puts).toBe(puts)
  })
})
