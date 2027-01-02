import { closeBehavior, closeBehaviorPatch, type CloseBehavior } from '@shared/close-behavior'
import { SYNC_MAX_BACKUPS, type ConfigSyncDomain } from '@shared/config-sync'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncBackendError } from './cloud-backend'
import { decryptSyncJson, encryptSyncJson, InMemorySyncKeyStore } from './crypto'
import { ConfigSyncManager, type SyncApplyBatch, type SyncRunOptions } from './manager'
import { compareLwwClock } from './merge'
import { applyPortableSettings, type PortableClientPrefsItem } from './provider'
import type { SettingFields } from './settings-merge'
import { FakeVault, SettingsAdapter } from './testing/fakes'

const TITLES = 'general.sessionTitleConstraints'
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

type Settings = Record<string, Record<string, unknown>>

/** Also writes the client preferences, which are settings as well. */
class PreferencesAdapter extends SettingsAdapter {
  override async applyRemoteChanges(batch: SyncApplyBatch) {
    const isPreferences = ({ domain }: { domain: string }) => domain === 'client-prefs'
    await super.applyRemoteChanges({
      ...batch,
      upserts: batch.upserts.filter((item) => !isPreferences(item)),
    })
    for (const { value } of batch.upserts.filter(isPreferences)) {
      const { fields } = value as PortableClientPrefsItem
      this.settings = applyPortableSettings(this.settings, fields)
    }
  }
}

interface StoredGroup {
  base?: unknown
  history?: unknown
  pendingUpload?: boolean
}

function setup(enabledDomains: ConfigSyncDomain[] = ['settings', 'commands-roles']) {
  const vault = new FakeVault()
  let recoveryCode: string | null = null
  const keyStore = new InMemorySyncKeyStore()
  const device = async (
    deviceId: string,
    settings: Settings,
    clockOffset = 0,
    domains = enabledDomains,
  ) => {
    let clock = 1_720_000_000_000 + clockOffset
    const dataDir = await mkdtemp(join(tmpdir(), 'kettu-settings-sync-'))
    tempDirs.push(dataDir)
    const adapter = new PreferencesAdapter(settings)
    const open = () =>
      new ConfigSyncManager({
        accountId: 'acc-8680',
        deviceId,
        dataDir,
        keyStore,
        backend: vault,
        adapter,
        enabledDomains: domains,
        now: () => (clock += 100),
      })
    const manager = open()
    if (recoveryCode === null) recoveryCode = (await manager.initializeNewKey()).recoveryCode
    else await manager.importRecoveryCode(recoveryCode)
    const device = {
      adapter,
      manager,
      wait: (ms: number) => void (clock += ms),
      restart: async () => {
        await device.manager.dispose()
        device.manager = open()
      },
      /** Starts the app again as an update of a version that kept nothing of what the cloud had. */
      update: async (check?: (groups: Record<string, StoredGroup>) => void) => {
        await device.manager.dispose()
        const path = join(dataDir, 'state.json')
        const state = JSON.parse(await readFile(path, 'utf8')) as {
          settingsGroups: Record<string, StoredGroup>
        }
        check?.(state.settingsGroups)
        for (const group of Object.values(state.settingsGroups)) {
          delete group.base
          delete group.history
        }
        await writeFile(path, JSON.stringify(state))
        device.manager = open()
      },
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
        const result = await device.manager.sync(options)
        expect(result.error).toBeUndefined()
        expect(result.status).toBe('ok')
        return result
      },
    }
    return device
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
const TIERS = 'workflow.customModelTiers'
const THEME = 'appearance.theme'

function startSettings(): Settings {
  return {
    general: { sessionTitleConstraints: '' },
    appearance: { theme: 'system' },
    workflow: { customModels: { codex: ['base'] }, customModelTiers: {} },
  }
}

async function pair(offsetB = 0, start = startSettings, domains?: ConfigSyncDomain[]) {
  const { vault, device, cloud } = setup(domains)
  const a = await device('dev_a', start())
  await a.sync()
  const b = await device('dev_b', start(), offsetB)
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
  it('leaves a pending settings group alone while taking another one', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'added'] })
    a.set(THEME, 'dark')
    await a.sync()
    const get = vault.get.bind(vault)
    vault.get = async (domain, itemId) => {
      if (itemId === 'workflow') throw new SyncBackendError('blob_pending', 'waiting')
      return get(domain, itemId)
    }
    expect(await b.sync()).toMatchObject({ pushed: 0, pulled: 1 })
    expect(b.get(THEME)).toBe('dark')
    expect(b.get(MODELS)).toEqual({ codex: ['base'] })
    vault.get = get
    expect(await b.sync()).toMatchObject({ pushed: 0, pulled: 1 })
    expect(b.get(MODELS)).toEqual(a.get(MODELS))
  })

  it('keeps the custom model each device added', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'from-a'] })
    b.set(MODELS, { codex: ['base', 'from-b'] })
    await a.sync()
    await b.sync()
    await settle(vault, [a, b])
    expect((a.get(MODELS) as { codex: string[] }).codex.toSorted()).toEqual([
      'base',
      'from-a',
      'from-b',
    ])
    expect(await a.manager.listConflicts()).toEqual([])
  })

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

  it.each([
    ['A first', false, 0],
    ['B first', true, 0],
    ['A first, B a day behind', false, -86_400_000],
    ['B first, B a day ahead', true, 86_400_000],
  ])('settles changes made at the same time alike: %s', async (_, reversed, offset) => {
    const { vault, a, b } = await pair(offset)
    a.set(THEME, 'dark')
    b.set(THEME, 'light')
    const order = reversed ? [b, a] : [a, b]
    for (const each of order) await each.sync()
    await settle(vault, order)
    // The later clock wins, whoever syncs first, and the value that lost is in a snapshot.
    const [won, lost, theirs] =
      offset > 0 ? (['light', a, 'dark'] as const) : (['dark', b, 'light'] as const)
    expect(lost.get(THEME)).toBe(won)
    const [snapshot] = await lost.manager.listBackups()
    await lost.manager.rollback(snapshot!.id)
    expect(lost.get(THEME)).toBe(theirs)
  })

  it('really deletes what one device removed, and keeps an entry the other changed', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'x'], pi: ['p'] })
    a.set(TIERS, { 'codex:x': 'fast', 'codex:base': 'fast' })
    await settle(vault, [a, b])
    a.set(MODELS, { codex: ['base'] })
    a.set(TIERS, {})
    b.set(MODELS, { codex: ['base', 'x', 'y'], pi: ['p'] })
    b.set(TIERS, { 'codex:x': 'fast', 'codex:base': 'strong' })
    await b.sync()
    await settle(vault, [a, b])
    expect(a.get(MODELS)).toEqual({ codex: ['base', 'y'] })
    expect(a.get(TIERS)).toEqual({ 'codex:base': 'strong' })
  })

  it('adds what a joining device already has to what the cloud holds', async () => {
    const { vault, device, a, b } = await pair()
    a.set(TITLES, 'short')
    await settle(vault, [a, b])
    const settings = startSettings()
    settings.appearance!.theme = 'dark'
    settings.workflow!.customModels = { codex: ['mine'], pi: ['p'] }
    const c = await device('dev_c', settings)
    await c.sync()
    await settle(vault, [a, b, c])
    expect(a.get(MODELS)).toEqual({ codex: ['base', 'mine'], pi: ['p'] })
    expect(c.get(THEME)).toBe('system')
    expect(c.get(TITLES)).toBe('short')
  })

  it('merges into an edit made while a merged value could not be applied', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'a1'] })
    b.set(MODELS, { codex: ['base', 'b1'] })
    a.set(TITLES, 'from a')
    vault.beforePut = async () => void (await b.sync())
    a.adapter.failApplies = 1
    expect((await a.manager.sync()).status).toBe('error')
    a.set(MODELS, { codex: ['a1', 'a2'] })
    await settle(vault, [a, b])
    expect((b.get(MODELS) as { codex: string[] }).codex.toSorted()).toEqual(['a1', 'a2', 'b1'])
    expect(b.get(TITLES)).toBe('from a')
  })

  describe('text changed on both devices', () => {
    async function conflicted(race: boolean) {
      const { vault, a, b } = await pair()
      a.set(TITLES, 'from a')
      b.set(TITLES, 'from b')
      if (race) vault.beforePut = async () => void (await b.sync())
      else await b.sync()
      const { conflicts } = await a.sync()
      expect(conflicts).toMatchObject([
        { domain: 'settings', itemId: TITLES, localValue: 'from a', remoteValue: 'from b' },
      ])
      await b.sync()
      // Nothing is replaced and nothing more is sent while the user has not chosen.
      const puts = vault.puts
      for (const each of [a, b, a]) await each.sync()
      expect(vault.puts).toBe(puts)
      expect([a.get(TITLES), b.get(TITLES)]).toEqual(['from a', 'from b'])
      expect(await a.manager.listConflicts()).toHaveLength(1)
      expect(await b.manager.listConflicts()).toEqual([])
      return { vault, a, b, id: conflicts[0]!.id }
    }

    it.each([
      ['local', 'from a', false],
      ['remote', 'from b', false],
      ['both', 'from a; from b', false],
      ['local', 'from a', true],
    ] as const)('keeps both until the user chooses %s', async (choice, expected, race) => {
      const { vault, a, b, id } = await conflicted(race)
      await a.manager.resolveConflict(id, choice)
      await settle(vault, [a, b])
      expect(b.get(TITLES)).toBe(expected)
      expect(await a.manager.listConflicts()).toEqual([])
    })

    it('still syncs other settings, and follows later edits of either side', async () => {
      const { vault, a, b, id } = await conflicted(false)
      a.set(THEME, 'dark')
      a.set(TITLES, 'from a, again')
      b.set(TITLES, 'from b, again')
      await b.sync()
      await a.sync()
      await b.sync()
      expect(b.get(THEME)).toBe('dark')
      expect(await a.manager.listConflicts()).toMatchObject([
        { id, localValue: 'from a, again', remoteValue: 'from b, again' },
      ])
      b.set(TITLES, 'from a, again')
      await b.sync()
      await settle(vault, [a, b])
      expect(await a.manager.listConflicts()).toEqual([])
    })

    it('refuses to keep both when they do not fit, and keeps the conflict', async () => {
      const { vault, a, b } = await pair()
      a.set(TITLES, 'a'.repeat(300))
      b.set(TITLES, 'b'.repeat(300))
      await b.sync()
      const { conflicts } = await a.sync()
      await expect(a.manager.resolveConflict(conflicts[0]!.id, 'both')).rejects.toThrow(
        'cannot be kept twice',
      )
      expect(await a.manager.listConflicts()).toHaveLength(1)
      await a.manager.resolveConflict(conflicts[0]!.id, 'remote')
      expect((await a.manager.listBackups()).length).toBeGreaterThan(0)
      await settle(vault, [a, b])
      expect(a.get(TITLES)).toBe('b'.repeat(300))
    })
  })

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

  it.each([1, 2, 3, 4, 5, 6])(
    'settles random changes, seed %i',
    async (seed) => {
      const { vault, device, a, b } = await pair(-86_400_000)
      const c = await device('dev_c', startSettings(), 86_400_000)
      await c.sync()
      const devices = [a, b, c]
      const random = seededRandom(seed)
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
      const added = new Set<string>()
      for (let step = 0; step < 40; step++) {
        const each = pick(devices)
        const roll = random()
        if (roll < 0.25) {
          const model = `m${step}`
          added.add(model)
          const models = each.get(MODELS) as Record<string, string[]>
          const agent = pick(['codex', 'pi'])
          each.set(MODELS, { ...models, [agent]: [...(models[agent] ?? []), model] })
        } else if (roll < 0.35) {
          each.set(THEME, pick(['dark', 'light', 'system']))
        } else if (roll < 0.45) {
          each.set('workflow.customModelTiers', { [`codex:${pick(['x', 'y'])}`]: 'fast' })
        } else if (roll < 0.7) {
          const other = pick(devices)
          vault.beforePut = other === each ? null : async () => void (await other.sync())
          await each.sync()
          vault.beforePut = null
        } else await each.sync()
      }
      await settle(vault, devices)
      const models = Object.values(a.get(MODELS) as Record<string, string[]>).flat()
      expect(models.toSorted()).toEqual(['base', ...added].toSorted())
    },
    30_000,
  )
})

describe('entries changed on both devices (#8680)', () => {
  async function conflicted(race = false) {
    const { vault, cloud, a, b } = await pair()
    a.set(TIERS, { 'codex:x': 'fast', 'codex:y': 'fast' })
    await settle(vault, [a, b])
    a.set(TIERS, { 'codex:x': 'strong', 'codex:y': 'fast', 'codex:a': 'fast' })
    b.set(TIERS, { 'codex:x': 'balanced', 'codex:y': 'fast', 'codex:b': 'fast' })
    if (race) vault.beforePut = async () => void (await b.sync())
    else await b.sync()
    const { conflicts } = await a.sync()
    expect(conflicts).toMatchObject([
      { itemId: TIERS, entry: ['codex:x'], localValue: 'strong', remoteValue: 'balanced' },
    ])
    return { vault, cloud, a, b, id: conflicts[0]!.id }
  }

  it.each([false, true])('keeps both and still merges the other entries: %s', async (race) => {
    const { vault, a, b } = await conflicted(race)
    await b.sync()
    const rest = { 'codex:y': 'fast', 'codex:a': 'fast', 'codex:b': 'fast' }
    expect(a.get(TIERS)).toEqual({ 'codex:x': 'strong', ...rest })
    expect(b.get(TIERS)).toEqual({ 'codex:x': 'balanced', ...rest })
    const puts = vault.puts
    for (const each of [a, b, a, b]) expect((await each.sync()).conflicts).toEqual([])
    expect(vault.puts).toBe(puts)

    a.set(TIERS, { 'codex:x': 'fast', ...rest })
    await a.sync()
    expect(vault.puts).toBe(puts)
    expect(await a.manager.listConflicts()).toMatchObject([{ localValue: 'fast' }])
    a.set(TIERS, { 'codex:x': 'fast', ...rest, 'codex:late': 'fast' })
    await a.sync()
    await b.sync()
    expect(b.get(TIERS)).toEqual({ 'codex:x': 'balanced', ...rest, 'codex:late': 'fast' })
    expect(await a.manager.listConflicts()).toHaveLength(1)
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it.each([
    ['local', 'strong'],
    ['remote', 'balanced'],
  ] as const)('settles on the side the user chooses: %s', async (choice, expected) => {
    const { vault, a, b, id } = await conflicted()
    await expect(a.manager.resolveConflict(id, 'both')).rejects.toThrow('cannot be kept twice')
    await a.manager.resolveConflict(id, choice)
    await settle(vault, [a, b])
    expect(b.get(TIERS)).toEqual({
      'codex:x': expected,
      'codex:y': 'fast',
      'codex:a': 'fast',
      'codex:b': 'fast',
    })
    expect(await a.manager.listConflicts()).toEqual([])
  })

  it('keeps the entry of the other device when the vault is reset while it waits', async () => {
    const { vault, a, b } = await conflicted()
    await a.manager.resetVault()
    await a.sync()
    expect((await b.manager.sync({ acceptGenerationReset: true })).status).toBe('ok')
    for (const each of [a, b, a]) await each.sync()
    expect(a.get(TIERS)).toMatchObject({ 'codex:x': 'strong', 'codex:b': 'fast' })
    expect(b.get(TIERS)).toMatchObject({ 'codex:x': 'balanced', 'codex:a': 'fast' })
    // The one that met the new vault with another value is the one to ask by now.
    expect(await a.manager.listConflicts()).toEqual([])
    const [conflict] = await b.manager.listConflicts()
    await b.manager.resolveConflict(conflict!.id, 'remote')
    await settle(vault, [a, b])
    expect(b.get(TIERS)).toMatchObject({ 'codex:x': 'strong' })
  })

  it('sends the entry of the other device when the cloud lost the settings', async () => {
    const { vault, cloud, a, b, id } = await conflicted()
    b.set(TIERS, { ...(b.get(TIERS) as object), 'codex:late': 'fast' })
    await b.sync()
    const get = vault.get.bind(vault)
    vault.get = async (domain, itemId) => {
      if (itemId !== 'workflow') return get(domain, itemId)
      vault.get = get
      throw new SyncBackendError('blob_missing', 'gone')
    }
    await a.sync()
    // What only the lost version had comes back from the device that made it.
    expect((await cloud('workflow'))[TIERS]?.value).toMatchObject({ 'codex:x': 'balanced' })
    await b.sync()
    expect(b.get(TIERS)).toMatchObject({ 'codex:x': 'balanced' })
    expect(await a.manager.listConflicts()).toMatchObject([{ id, localValue: 'strong' }])
  })

  it('writes nothing for a choice while the setting cannot be read', async () => {
    const { a, id } = await conflicted()
    const kept = a.get(TIERS)
    a.set(TIERS, undefined)
    await expect(a.manager.resolveConflict(id, 'remote')).rejects.toThrow('cannot be read')
    expect(a.get(TIERS)).toBeUndefined()
    expect(await a.manager.listConflicts()).toHaveLength(1)
    a.set(TIERS, kept)
    await a.manager.resolveConflict(id, 'remote')
    expect(a.get(TIERS)).toMatchObject({ 'codex:x': 'balanced', 'codex:a': 'fast' })
  })

  it('is settled once both sides agree or one removes the entry', async () => {
    const { vault, a, b } = await conflicted()
    b.set(TIERS, { 'codex:y': 'fast' })
    await b.sync()
    await settle(vault, [a, b])
    expect(b.get(TIERS)).toMatchObject({ 'codex:x': 'strong' })
    expect(await a.manager.listConflicts()).toEqual([])
  })

  it('lets the later one win where every entry is a single choice', async () => {
    const { vault, a, b } = await pair()
    const SOUNDS = 'notifications.sounds'
    a.set(SOUNDS, { finished: 'chime' })
    b.set(SOUNDS, { finished: 'bell' })
    await a.sync()
    await b.sync()
    await settle(vault, [a, b])
    expect(a.get(SOUNDS)).toEqual({ finished: 'bell' })
    expect(await b.manager.listConflicts()).toEqual([])
  })
})

describe('what a merge starts from', () => {
  const modelsOf = (device: Device) =>
    ((device.get(MODELS) ?? {}) as { codex: string[] }).codex.toSorted()

  it('counts what was never set here before as a change', async () => {
    const { vault, a, b } = await pair(0, () => ({ appearance: { theme: 'system' }, workflow: {} }))
    a.set('workflow.enabled', true)
    await settle(vault, [a, b])
    a.set(TIERS, { 'codex:x': 'fast' })
    b.set(TIERS, { 'codex:y': 'strong' })
    await a.sync()
    await settle(vault, [b, a])
    expect(a.get(TIERS)).toEqual({ 'codex:x': 'fast', 'codex:y': 'strong' })
  })

  it('is what the cloud last had after an update, and then nothing is lost or comes back', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'old'] })
    await settle(vault, [a, b])
    await a.update()
    a.set(MODELS, { codex: ['base', 'from-a'] })
    b.set(MODELS, { codex: ['base', 'old', 'from-b'] })
    await b.sync()
    await settle(vault, [a, b])
    expect(modelsOf(a)).toEqual(['base', 'from-a', 'from-b'])
  })

  it('is not known when the update meets an upload that failed, so both sides stay', async () => {
    const { vault, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'from-a'] })
    a.set(TIERS, { 'codex:base': 'fast' })
    vault.beforePut = () => Promise.reject(new Error('offline'))
    expect((await a.manager.sync()).status).toBe('error')
    await a.update((groups) => expect(groups.workflow).toMatchObject({ pendingUpload: true }))
    b.set(MODELS, { codex: ['base', 'from-b'] })
    b.set(TIERS, { 'codex:base': 'strong' })
    await b.sync()
    expect((await a.sync()).conflicts).toMatchObject([
      { itemId: TIERS, entry: ['codex:base'], localValue: 'fast', remoteValue: 'strong' },
    ])
    await a.manager.resolveConflict((await a.manager.listConflicts())[0]!.id, 'local')
    await settle(vault, [a, b])
    expect(modelsOf(b)).toEqual(['base', 'from-a', 'from-b'])
    expect(b.get(TIERS)).toEqual({ 'codex:base': 'fast' })
  })

  it('is no clear in the cloud for a value that never got there', async () => {
    const FONT = 'terminal.fontFamily'
    const start = (fontFamily: string): Settings => ({ terminal: { fontFamily, scrollback: 1000 } })
    const { vault, device } = setup()
    const a = await device('dev_a', start('Menlo'))
    const b = await device('dev_b', start('Fira Code'))
    const put = vault.put.bind(vault)
    vault.put = async () => ({ ok: false, reason: 'item_limit' })
    await b.sync()
    vault.put = put
    await a.sync()
    a.set(FONT, undefined)
    await a.sync()
    await b.sync()
    expect(b.get(FONT)).toBe('Fira Code')
    await settle(vault, [b, a])
    expect(a.get(FONT)).toBe('Fira Code')
  })

  describe('of a setting that is a client preference too', () => {
    const USAGE = 'usage.indicators'
    const start = (): Settings => ({ appearance: { theme: 'system' }, usage: { indicators: [] } })
    const pairWithBoth = () => pair(0, start, ['settings', 'client-prefs'])

    it('asks once, as a preference', async () => {
      const { vault, a, b } = await pairWithBoth()
      a.set(USAGE, ['context'])
      b.set(USAGE, ['quota'])
      await b.sync()
      for (const each of [a, b, a]) await each.sync()
      expect([a.get(USAGE), b.get(USAGE)]).toEqual([['context'], ['quota']])
      const [conflict, ...others] = await a.manager.listConflicts()
      expect(conflict).toMatchObject({ domain: 'client-prefs' })
      expect([...others, ...(await b.manager.listConflicts())]).toEqual([])
      await a.manager.resolveConflict(conflict!.id, 'local')
      await settle(vault, [a, b])
      expect(b.get(USAGE)).toEqual(['context'])
    })

    it('takes what an earlier version put in its place', async () => {
      const { vault, cloud, a, b } = await pairWithBoth()
      a.set(USAGE, ['context', 'quota'])
      await a.sync()
      a.set(USAGE, ['context'])
      await settle(vault, [a, b])
      const { lamport, updatedAt } = (await cloud('usage'))[USAGE]!
      const written = { value: ['quota'], lamport: lamport + 1, deviceId: 'dev_old' }
      await cloud('usage', (fields) => ({
        ...fields,
        [USAGE]: { ...written, updatedAt: updatedAt + 3_600_000 },
      }))
      await settle(vault, [a, b])
      expect([a.get(USAGE), b.get(USAGE)]).toEqual([['quota'], ['quota']])
    })

    it('keeps both sides when the preferences did not get to the cloud', async () => {
      const { vault, a, b } = await pairWithBoth()
      a.set(USAGE, ['context'])
      b.set(USAGE, ['quota'])
      const put = vault.put.bind(vault)
      vault.put = async (item) => {
        if (item.domain === 'client-prefs') throw new Error('offline')
        return put(item)
      }
      expect((await a.manager.sync()).status).toBe('error')
      vault.put = put
      await b.sync()
      expect(b.get(USAGE)).toEqual(['context', 'quota'])
      await a.sync()
      expect(a.get(USAGE)).toEqual(['context'])
      const [conflict] = await a.manager.listConflicts()
      expect(conflict).toMatchObject({ domain: 'client-prefs' })
      await a.manager.resolveConflict(conflict!.id, 'remote')
      await settle(vault, [a, b])
      expect(a.get(USAGE)).toEqual(['context', 'quota'])
    })

    it('keeps what is added while it waits, when the other side goes back', async () => {
      const { vault, a, b } = await pairWithBoth()
      a.set(USAGE, ['context'])
      b.set(USAGE, ['quota'])
      await a.sync()
      await b.sync()
      expect(await b.manager.listConflicts()).toHaveLength(1)
      b.set(USAGE, ['quota', 'cacheHit'])
      a.set(USAGE, [])
      await a.sync()
      await b.sync()
      expect(b.get(USAGE)).toEqual(['quota', 'cacheHit'])
      for (const { id } of await b.manager.listConflicts())
        await b.manager.resolveConflict(id, 'local')
      await settle(vault, [a, b])
      expect(a.get(USAGE)).toEqual(['quota', 'cacheHit'])
    })

    it('takes a change that the preferences of its computer cannot carry yet', async () => {
      const { device, a, b } = await pairWithBoth()
      const c = await device('dev_c', start())
      await c.sync()
      a.set(THEME, 'dark')
      b.set(THEME, 'light')
      await a.sync()
      await b.sync()
      expect(await b.manager.listConflicts()).toHaveLength(1)
      b.set(USAGE, ['quota'])
      await b.sync()
      await c.sync()
      expect([c.get(THEME), c.get(USAGE)]).toEqual(['dark', ['quota']])
      await a.sync()
      await b.sync()
      expect([a.get(USAGE), b.get(USAGE)]).toEqual([['quota'], ['quota']])
    })

    it('takes a preference from a computer that syncs no settings', async () => {
      const { vault, device, cloud, a, b } = await pairWithBoth()
      const c = await device('dev_c', start(), 0, ['client-prefs'])
      await c.sync()
      // Counted on by other changes since, which that computer does not see.
      await cloud('appearance', (fields) => ({
        ...fields,
        [THEME]: { ...fields[THEME]!, lamport: 90 },
      }))
      await a.sync()
      c.set(THEME, 'dark')
      await c.sync()
      await settle(vault, [a, b, c])
      expect([a.get(THEME), c.get(THEME)]).toEqual(['dark', 'dark'])
    })

    it('keeps both sides when it changes while a sync runs', async () => {
      const { vault, a, b } = await pairWithBoth()
      a.set(USAGE, ['context'])
      await a.sync()
      vault.beforeGet = () => b.set(USAGE, ['quota'])
      await b.sync()
      expect(b.get(USAGE)).toEqual(['context', 'quota'])
      await settle(vault, [a, b])
      expect(a.get(USAGE)).toEqual(['context', 'quota'])
    })
  })
})

describe('edits made while a sync runs (#8680)', () => {
  it('keeps a setting changed after the pull began', async () => {
    const { vault, a, b } = await pair()
    a.set(THEME, 'dark')
    a.set(MODELS, { codex: ['base', 'from-a'] })
    a.set(TITLES, 'from a')
    await a.sync()
    let gets = 0
    const edit = () => {
      // The last of the groups is read last, when the local settings were read long ago.
      if (++gets < 3) vault.beforeGet = edit
      else {
        b.set(THEME, 'light')
        b.set(MODELS, { codex: ['base', 'from-b'] })
        b.set(TITLES, 'from b')
      }
    }
    vault.beforeGet = edit
    await b.sync()
    expect(b.get(THEME)).toBe('light')
    expect(b.get(TITLES)).toBe('from b')
    await b.sync()
    expect(await b.manager.listConflicts()).toMatchObject([
      { itemId: TITLES, localValue: 'from b', remoteValue: 'from a' },
    ])
    await b.manager.resolveConflict((await b.manager.listConflicts())[0]!.id, 'local')
    await settle(vault, [a, b])
    expect(a.get(THEME)).toBe('light')
    expect((a.get(MODELS) as { codex: string[] }).codex.toSorted()).toEqual([
      'base',
      'from-a',
      'from-b',
    ])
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
  it('takes one before an item is replaced or deleted', async () => {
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
    a.adapter.commands.delete('two')
    await a.sync()
    expect((await b.sync()).backupCreated).not.toBeNull()
    expect(await b.manager.listBackups()).toHaveLength(before + 2)
    await b.manager.rollback(backupCreated!.id)
    expect(Object.fromEntries(b.adapter.commands)).toEqual({ one: 'v1', two: 'v1' })
  })

  it.each([false, true])(
    'keeps what was replaced, however many additions follow (automatic: %s)',
    async (automatic) => {
      const { a, b } = await pair()
      a.adapter.commands.set('one', 'v1')
      await a.sync()
      await b.sync()
      const lose = async (change: () => void) => {
        change()
        await a.sync()
        return (await b.sync({ automatic })).backupCreated!.id
      }
      const kept = [
        await lose(() => a.adapter.commands.set('one', 'v2')),
        await lose(() => a.set(THEME, 'dark')),
        await lose(() => a.set(MODELS, { codex: [] })),
      ]
      // An entry of a setting, and an item: neither takes the place of anything here.
      const added = Array.from({ length: SYNC_MAX_BACKUPS + 2 }, (_, index) => index)
      for (const index of added) {
        if (index % 2 === 0) a.adapter.commands.set(`more ${index}`, 'v1')
        else a.set(TIERS, { ...(a.get(TIERS) as object), [`codex:${index}`]: 'fast' })
        await a.sync()
        expect((await b.sync({ automatic })).backupCreated).not.toBeNull()
      }
      const ids = (await b.manager.listBackups()).map(({ id }) => id)
      expect(ids).toEqual(expect.arrayContaining(kept))
      await b.manager.rollback(kept[0]!)
      expect(b.adapter.commands.get('one')).toBe('v1')
      expect(b.get(THEME)).toBe('system')
      expect(b.get(MODELS)).toEqual({ codex: ['base'] })
    },
    30_000,
  )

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

describe('taking turns with a device on 0.1.96 (#8680)', () => {
  it('loses nothing whichever changes and syncs first', async () => {
    const { vault, cloud, a, b } = await pair()
    // The rules of 0.1.96: the later record by its clocks replaces the other whole.
    let old = await cloud('workflow')
    let lamport = 0
    let time = 1_720_000_000_000
    const oldSync = () =>
      cloud('workflow', (remote) => {
        for (const [key, theirs] of Object.entries(remote)) {
          if (!old[key] || compareLwwClock(theirs, old[key]) > 0) old[key] = theirs
          lamport = Math.max(lamport, theirs.lamport)
        }
        return (old = structuredClone(old))
      })
    const oldEdit = (key: string, value: unknown) => {
      time += 60_000
      old[key] = { value, lamport: ++lamport, updatedAt: time, deviceId: 'dev_old' }
    }
    const models = (value: unknown) => (value as { codex: string[] }).codex
    const added = ['base']
    for (let turn = 0; turn < 6; turn++) {
      const mine = `a${turn}`
      const theirs = `old${turn}`
      added.push(mine, theirs)
      a.set(MODELS, { codex: [...models(a.get(MODELS)), mine] })
      a.set(TIERS, { ...(a.get(TIERS) as object), [`codex:${mine}`]: 'fast' })
      await a.sync()
      // Every other turn it changes the settings without having seen the last upload.
      if (turn % 2 === 0) await oldSync()
      oldEdit(MODELS, { codex: [...models(old[MODELS]!.value), theirs] })
      oldEdit(TIERS, { ...(old[TIERS]!.value as object), [`codex:${theirs}`]: 'strong' })
      await oldSync()
      await a.sync()
      await b.sync()
    }
    await oldSync()
    await settle(vault, [a, b])
    expect(models(a.get(MODELS)).toSorted()).toEqual(added.toSorted())
    expect(Object.keys(a.get(TIERS) as object)).toHaveLength(12)
    expect(models(old[MODELS]!.value).toSorted()).toEqual(added.toSorted())
    expect(await a.manager.listConflicts()).toEqual([])
  })
})

describe('a device on 0.1.96 that wrote over uploads it had not seen', () => {
  it('takes nothing of several of them along', async () => {
    const { vault, cloud, a, b } = await pair()
    const seen = (await cloud('workflow'))[MODELS]!
    a.set(MODELS, { codex: ['base', 'a1'] })
    await a.sync()
    a.set(MODELS, { codex: ['base', 'a1', 'a2'] })
    await a.sync()
    // Its count is far ahead of theirs, since it changed other settings meanwhile.
    const written = { value: { codex: ['base', 'old'] }, lamport: 90, deviceId: 'dev_old' }
    await cloud('workflow', (fields) => ({
      ...fields,
      [MODELS]: { ...written, updatedAt: seen.updatedAt + 60_000 },
    }))
    await settle(vault, [a, b])
    expect((a.get(MODELS) as { codex: string[] }).codex.toSorted()).toEqual([
      'a1',
      'a2',
      'base',
      'old',
    ])
  })

  it.each([
    ['before', 60_000, ['added', 'base']],
    ['after', 7_200_000, ['base']],
  ])('removes only what it knew when it did so %s the upload', async (_, later, expected) => {
    const { vault, cloud, a, b } = await pair()
    a.set(MODELS, { codex: ['base', 'gone'] })
    await settle(vault, [a, b])
    const { updatedAt } = (await cloud('workflow'))[MODELS]!
    a.wait(3_600_000)
    a.set(MODELS, { codex: ['base', 'gone', 'added'] })
    await a.sync()
    const written = { value: { codex: ['base'] }, lamport: 90, deviceId: 'dev_old' }
    await cloud('workflow', (fields) => ({
      ...fields,
      [MODELS]: { ...written, updatedAt: updatedAt + later },
    }))
    await settle(vault, [a, b])
    expect((a.get(MODELS) as { codex: string[] }).codex.toSorted()).toEqual(expected)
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

  const written = (value: unknown) => ({
    value,
    lamport: 99,
    updatedAt: 1_730_000_000_000,
    deviceId: 'dev_old',
  })

  it.each([
    ['queue', 'steer'],
    ['steer', 'queue'],
    ['quickReply', 'steer'],
  ])('takes a legacy edit from %s to %s without uploading the stale choice', async (from, to) => {
    const { device, cloud, vault } = setup()
    const key = 'general.runningSend'
    const choice = key + '.choice'
    const a = await device('dev_a', { general: { runningSend: from } })
    await a.sync()
    // A 0.2.17 device edits only the parent, carrying the unknown choice along unchanged.
    const b = await cloud('general', (fields) => ({
      ...fields,
      [key]: { ...written(to), lamport: fields[choice]!.lamport + 1 },
    }))
    expect(b[choice]?.value).toBe(from)
    const c = await device('dev_c', { general: { runningSend: 'queue' } })
    const puts = vault.puts
    await c.sync()
    expect(c.get(key)).toBe(to)
    await c.sync()
    await a.sync()
    await a.sync()
    expect(a.get(key)).toBe(to)
    expect(vault.puts).toBe(puts)

    c.set(key, 'quickReply')
    await c.sync()
    expect((await cloud('general'))[key]?.value).toBe(to)
    await a.sync()
    expect(a.get(key)).toBe('quickReply')
    const after = vault.puts
    await a.sync()
    await c.sync()
    expect(vault.puts).toBe(after)
  })

  it('recovers a quick reply choice held by a version that only knew steer', async () => {
    const { device, vault } = setup()
    const key = 'general.runningSend'
    const choice = key + '.choice'
    const a = await device('dev_a', { general: { runningSend: 'steer' } })
    await a.sync()
    a.set(key, 'quickReply')
    await a.sync()
    // A legacy reader stored the unknown cloud field, leaving its own parent unchanged.
    a.set(key, 'steer')
    a.manager['state'].held = { [choice]: null }
    const puts = vault.puts
    await a.sync()
    expect(a.get(key)).toBe('quickReply')
    await a.sync()
    expect(vault.puts).toBe(puts)
  })

  it('keeps quick reply chosen while pulling a legacy send setting', async () => {
    const { device, cloud, vault } = setup()
    const key = 'general.runningSend'
    const choice = key + '.choice'
    const a = await device('dev_a', { general: { runningSend: 'queue' } })
    await a.sync()
    await cloud('general', (fields) => ({
      ...fields,
      [key]: { ...written('steer'), lamport: fields[choice]!.lamport + 1 },
    }))
    vault.beforeGet = () => a.set(key, 'quickReply')
    await a.sync()
    expect(a.get(key)).toBe('quickReply')
    const fields = await cloud('general')
    expect(fields[key]?.value).toBe('steer')
    expect(fields[choice]?.value).toBe('quickReply')
    const puts = vault.puts
    await a.sync()
    expect(vault.puts).toBe(puts)
    // yuyu: a restart must not replay the older computer's parent over the local choice.
    await a.restart()
    await a.sync()
    expect(a.get(key)).toBe('quickReply')
    expect((await cloud('general'))[key]?.value).toBe('steer')
    expect(vault.puts).toBe(puts)
  })

  it('takes a switch of the winning clock even when neither stored value changes', async () => {
    const { device, cloud, vault } = setup()
    const key = 'general.runningSend'
    const choice = key + '.choice'
    const a = await device('dev_a', { general: { runningSend: 'steer' } })
    await a.sync()
    a.set(key, 'quickReply')
    await a.sync()
    const before = await cloud('general')
    expect(before[key]?.value).toBe('steer')
    expect(before[choice]?.value).toBe('quickReply')
    const puts = vault.puts
    for (const winner of [key, choice]) {
      await cloud('general', (fields) => ({
        ...fields,
        [winner]: {
          ...fields[winner]!,
          lamport: Math.max(fields[key]!.lamport, fields[choice]!.lamport) + 1,
        },
      }))
      await a.sync()
      expect(a.get(key)).toBe(before[winner]!.value)
      await a.sync()
      expect(vault.puts).toBe(puts)
    }
  })

  it('keeps quick reply out of the key read by older clients', async () => {
    const { device, cloud } = setup()
    const a = await device('dev_a', { general: { runningSend: 'quickReply' } })
    await a.sync()
    const fields = await cloud('general')
    expect(fields['general.runningSend']).toBeUndefined()
    expect(fields['general.runningSend.choice']?.value).toBe('quickReply')
    a.set('general.runningSend', 'queue')
    await a.sync()
    const changed = await cloud('general')
    expect(changed['general.runningSend']?.value).toBe('queue')
    expect(changed['general.runningSend.choice']?.value).toBe('queue')
  })

  it('syncs an edit to the old compact and indicator choices without adding new defaults', async () => {
    const { vault, device, cloud, a } = await shared()
    const b = await device('dev_b', start(false, ['context', 'quota', 'reset']))
    await settle(vault, [a, b])
    expect(b.adapter.settings).toEqual(start(true, ['context', 'cacheHit']))
    b.set('idleSessions.compact', false)
    b.set('usage.indicators', ['context'])
    await b.sync()
    await settle(vault, [a, b])
    expect(a.adapter.settings).toEqual(start(false, ['context']))
    const idle = await cloud('agent-defaults')
    expect(idle.idleSessions?.value).toEqual(IDLE)
    expect(idle['idleSessions.compact']?.value).toBe(false)
    expect(idle['idleSessions.compactMinPercent']).toBeUndefined()
    expect(idle['idleSessions.compactLeadMinutes']).toBeUndefined()
    expect(idle['idleSessions.compactShortCache']).toBeUndefined()
    expect(idle['idleSessions.compactBotMain']).toBeUndefined()
  })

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
    b.set('idleSessions.compactMinPercent', 70)
    b.set('idleSessions.compactLeadMinutes', 10)
    b.set('idleSessions.compactShortCache', true)
    b.set('idleSessions.compactBotMain', false)
    b.set('usage.indicators', ['context'])
    await b.sync()
    await settle(vault, [a, b])
    expect(a.adapter.settings).toEqual({
      ...start(false, ['context']),
      idleSessions: {
        ...IDLE,
        compact: false,
        compactMinPercent: 70,
        compactLeadMinutes: 10,
        compactShortCache: true,
        compactBotMain: false,
      },
    })
    const syncedIdle = await cloud('agent-defaults')
    expect(syncedIdle.idleSessions?.value).toEqual(IDLE)
    expect(syncedIdle['idleSessions.compactMinPercent']?.value).toBe(70)
    expect(syncedIdle['idleSessions.compactLeadMinutes']?.value).toBe(10)
    expect(syncedIdle['idleSessions.compactShortCache']?.value).toBe(true)
    expect(syncedIdle['idleSessions.compactBotMain']?.value).toBe(false)
  })

  it('keeps them when 0.1.96 writes the settings they belong to', async () => {
    const { cloud, a } = await shared()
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

  it('gives back a field that a version without it left out of a section', async () => {
    const { vault, cloud, a } = await shared()
    a.set('idleSessions.limit', 2)
    await settle(vault, [a])
    await cloud('agent-defaults', (fields) => ({
      ...fields,
      idleSessions: written({ release: 'never', outOfView: 5, inView: 30 }),
    }))
    await settle(vault, [a])
    const both = { ...IDLE, release: 'never', limit: 2 }
    expect(a.adapter.settings.idleSessions).toEqual({ ...both, compact: true })
    expect((await cloud('agent-defaults')).idleSessions?.value).toEqual(both)
  })
})

it('syncs packaged icons through the existing appIcon field only', async () => {
  const { vault, device, cloud } = setup()
  const icon = 'appearance.appIcon'
  const a = await device('dev_a', { appearance: { appIcon: 'ink', theme: 'system' } })
  await a.sync()
  const b = await device('dev_b', { appearance: { appIcon: 'kettu', theme: 'system' } })
  await settle(vault, [a, b])
  a.set(icon, 'origami-night')
  await a.sync()
  await settle(vault, [a, b])
  expect(b.get(icon)).toBe('origami-night')
  const fields = await cloud('appearance')
  expect(fields[icon]?.value).toBe('origami-night')
  expect(fields['appearance.appIcon.choice']).toBeUndefined()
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

/** Mulberry32, so that a failing run can be repeated. */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
