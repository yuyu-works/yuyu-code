// A vault that another version of Yuyu Code writes to as well: a value this version does not accept
// stays in the cloud as it is, and a field one side does not know is neither lost nor overwritten.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { DEFAULT_TEXT_SIZE } from '@shared/settings'
import { SettingsStore } from '../settings'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import type { ConfigSyncManager, LocalSyncAdapter } from './manager'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

const DOMAINS = ['settings', 'client-prefs', 'mcp', 'hosts-network'] as const

const sync = (of: TestDevice, gateway: FakeSyncGateway, id: string): ConfigSyncManager =>
  manager(of, gateway, id, { enabledDomains: [...DOMAINS] })

/** The adapter of a newer version, which holds `values` this version does not accept. */
function newer(of: TestDevice, values: Record<string, unknown>): TestDevice {
  const { adapter } = of
  const held: Record<string, unknown> = structuredClone(values)
  const wrapped: LocalSyncAdapter = {
    readLocalInput: async () => {
      const input = structuredClone(await adapter.readLocalInput())
      const settings = input.settings as unknown as Record<string, Record<string, unknown>>
      for (const [key, value] of Object.entries(held)) {
        const [section = '', field = ''] = key.split('.')
        settings[section] = { ...settings[section], [field]: value }
      }
      const unset = input.unsetSettings?.filter((key) => !Object.hasOwn(held, key))
      return { ...input, ...(unset ? { unsetSettings: unset } : {}) }
    },
    applyRemoteChanges: async ({ settings, ...batch }) => {
      const rest = structuredClone(settings)
      const upserts = structuredClone(batch.upserts)
      for (const key of Object.keys(held)) {
        const [section = '', field = ''] = key.split('.')
        const fields = rest[section] as Record<string, unknown> | undefined
        if (Object.hasOwn(rest, key)) held[key] = rest[key]
        else if (fields && Object.hasOwn(fields, field)) held[key] = fields[field]
        delete rest[key]
        delete fields?.[field]
        for (const { domain, value } of upserts) {
          if (domain !== 'client-prefs') continue
          delete (value as { fields?: Record<string, unknown> }).fields?.[key]
        }
      }
      return adapter.applyRemoteChanges({ ...batch, upserts, settings: rest })
    },
    restoreBackupState: (state, context) => adapter.restoreBackupState(state, context),
  }
  return { ...of, adapter: Object.assign(wrapped, { values: held }) as never }
}

const valuesOf = (of: TestDevice): Record<string, unknown> =>
  (of.adapter as unknown as { values: Record<string, unknown> }).values

const uploads = (gateway: FakeSyncGateway): string[][] =>
  DOMAINS.map((domain) => gateway.writes('acc', domain))

async function joined(values: Record<string, unknown> = {}) {
  const gateway = new FakeSyncGateway()
  const a = await device()
  const b = await device()
  const newA = newer(a, values)
  const syncA = sync(newA, gateway, 'dev-a')
  await syncA.initializeNewKey()
  await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
  return { gateway, a, b, newA, syncA, syncB: sync(b, gateway, 'dev-b') }
}

/** What a computer that joins now reads for `key`, as a newer version would. */
async function inCloud(gateway: FakeSyncGateway, from: TestDevice, key: string): Promise<unknown> {
  const c = newer(await device(), { [key]: null })
  const own = c.adapter
  const unchosen = {
    ...own,
    readLocalInput: async () => {
      const input = await own.readLocalInput()
      return { ...input, unsetSettings: [...(input.unsetSettings ?? []), key] }
    },
  }
  await c.keys.saveKey('acc', (await from.keys.loadKey('acc'))!.masterKey)
  await sync({ ...c, adapter: unchosen as never }, gateway, `dev-${Math.random()}`).sync()
  return valuesOf(c)[key]
}

/** The same computer after its app started again, once `edit` changed what its file holds. */
async function restarted(
  of: TestDevice,
  edit: (file: Record<string, Record<string, unknown>>) => void = () => {},
): Promise<TestDevice> {
  await of.settings.flush()
  const path = join(of.dir, 'settings.json')
  const file = JSON.parse(await readFile(path, 'utf8')) as Record<string, Record<string, unknown>>
  edit(file)
  await writeFile(path, JSON.stringify(file))
  const settings = await SettingsStore.load(of.dir)
  const adapter = new DesktopLocalSyncAdapter({ userDataPath: of.dir, settings })
  return { ...of, settings, adapter }
}

describe('a value of a newer version', () => {
  // A setting alone, one that is a client preference too, and a field of a section.
  it.each([
    ['notifications.soundTiming', 'sometimes'],
    ['appearance.textSize', 'huge'],
    ['idleSessions.release', 'by-phase-of-moon'],
    ['bots.maxConcurrent', 'as-many-as-fit'],
  ])('is skipped and stays in the cloud: %s', async (key, value) => {
    const { gateway, a, b, syncA, syncB } = await joined({ [key]: value })
    a.settings.update({ git: { backgroundFetch: false }, appearance: { zoom: 1.1 } })
    a.settings.update({ bots: { allowAgentHandoff: false } })
    await syncA.sync()

    const uploaded = uploads(gateway)
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    expect(uploads(gateway)).toEqual(uploaded)
    expect(b.settings.get()).toMatchObject({
      git: { backgroundFetch: false },
      appearance: { zoom: 1.1 },
      bots: { allowAgentHandoff: false },
    })

    // A change next to it does not take it along.
    b.settings.update({ appearance: { zoom: 1.25 }, bots: { allowAgentHandoff: true } })
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    await syncA.sync()
    expect(a.settings.get()).toMatchObject({
      appearance: { zoom: 1.25 },
      bots: { allowAgentHandoff: true },
    })
    expect(await inCloud(gateway, a, key)).toBe(value)
  })

  it('leaves nothing to write or upload in later rounds', async () => {
    const { syncA, syncB } = await joined({
      'appearance.textSize': 'huge',
      'bots.maxConcurrent': 'as-many-as-fit',
    })
    await syncA.sync()
    await syncB.sync()
    await syncB.sync()
    for (const of of [syncA, syncB]) {
      expect(await of.sync()).toMatchObject({
        status: 'ok',
        pulled: 0,
        pushed: 0,
        backupCreated: null,
      })
    }
  })

  it('gives way only to a value chosen here afterwards', async () => {
    const { gateway, b, newA, syncA, syncB } = await joined({ 'appearance.textSize': undefined })
    await syncA.sync()
    b.settings.update({ appearance: { textSize: 14 } })
    await syncB.sync()
    await syncA.sync()
    valuesOf(newA)['appearance.textSize'] = 'huge'
    await syncA.sync()
    const uploaded = uploads(gateway)
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    expect(uploads(gateway)).toEqual(uploaded)

    b.settings.update({ appearance: { textSize: 16 } })
    await syncB.sync()
    await syncA.sync()
    expect(valuesOf(newA)['appearance.textSize']).toBe(16)
  })

  it('is not cleared by a state from before clears were synced', async () => {
    const key = 'terminal.fontFamily'
    const value = ['Fira Code', 'Menlo']
    const { gateway, a, b, syncA, syncB } = await joined({ [key]: value })
    await syncA.sync()
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    const path = join(b.dir, 'sync', 'acc', 'state.json')
    const state = JSON.parse(await readFile(path, 'utf8')) as { held: Record<string, unknown> }
    expect(state.held).toHaveProperty([key])
    state.held[key] = null
    await writeFile(path, JSON.stringify(state))

    const uploaded = uploads(gateway)
    expect(await sync(b, gateway, 'dev-b').sync()).toMatchObject({ status: 'ok' })
    expect(uploads(gateway)).toEqual(uploaded)
    expect(await inCloud(gateway, a, key)).toEqual(value)
  })

  it('is taken once this computer has a version that accepts it', async () => {
    const { gateway, b, syncA, syncB } = await joined({ 'appearance.textSize': 'huge' })
    await syncA.sync()
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    const updated = newer(b, { 'appearance.textSize': DEFAULT_TEXT_SIZE })
    const accepting = { ...updated.adapter, settingHere: (_key: string, value: unknown) => value }
    await sync({ ...updated, adapter: accepting as never }, gateway, 'dev-b').sync()
    expect(valuesOf(updated)['appearance.textSize']).toBe('huge')
  })

  it('in one item does not stop the others', async () => {
    const { gateway, b, newA, syncA, syncB } = await joined()
    const server = (name: string, id: string): MarketServer => ({
      id: `manual:${id}f0c6a52-3c1e-4d7a-9b52-0d7f6f0a4c11`,
      name,
      title: name,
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
    })
    const strange = { ...server('strange', '2'), source: 'elsewhere' } as never
    const read = newA.adapter.readLocalInput.bind(newA.adapter)
    newA.adapter.readLocalInput = async () => {
      const input = await read()
      const relayPrefs = { ...input.hostsNetwork?.relayPrefs, relayMode: 'sideways' as never }
      return {
        ...input,
        mcp: { ...input.mcp, servers: [server('notes', '1'), strange] },
        hostsNetwork: { ...input.hostsNetwork, relayPrefs },
      }
    }
    await syncA.sync()
    const uploaded = uploads(gateway)
    expect(await syncB.sync()).toMatchObject({ status: 'ok' })
    expect(uploads(gateway)).toEqual(uploaded)
    expect(b.settings.get().marketplace.mcp.map(({ name }) => name)).toEqual(['notes'])
    expect(await syncB.sync()).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
  })
})

describe('a field an update adds to a section', () => {
  it.each([
    ['bots', 'allowAgentHandoff', false],
    ['idleSessions', 'release', 'never'],
    ['startedSessions', 'reports', 5],
  ] as const)('takes the choice the cloud has in %s.%s', async (section, field, choice) => {
    const { gateway, a, b, syncA, syncB } = await joined()
    await syncA.sync()
    await syncB.sync()
    a.settings.update({ [section]: { [field]: choice } })
    await syncA.sync()
    // B got the rest of the section, but its version did not know the field yet.
    await syncB.sync()
    const updated = await restarted(b, (file) => {
      delete file[section]![field]
    })
    const syncNew = sync(updated, gateway, 'dev-b')
    expect(await syncNew.sync()).toMatchObject({ status: 'ok' })
    await syncA.sync()
    const own = (of: TestDevice): unknown =>
      (of.settings.get()[section] as unknown as Record<string, unknown>)[field]
    expect(own(a)).toBe(choice)
    expect(own(updated)).toBe(choice)
  })

  it('does not overwrite a choice with its default before that one was seen here', async () => {
    const { a, b, syncA, syncB } = await joined()
    b.settings.update({ bots: { maxConcurrent: 7 } })
    await syncB.sync()
    a.settings.update({ bots: { allowAgentHandoff: false } })
    await syncA.sync()
    await syncB.sync()
    await syncA.sync()
    for (const of of [a, b]) {
      expect(of.settings.get().bots).toMatchObject({ maxConcurrent: 7, allowAgentHandoff: false })
    }
  })

  it('keeps its value when the version before it changes the rest', async () => {
    const { gateway, a, b, newA, syncA, syncB } = await joined({ 'bots.later': undefined })
    a.settings.update({ bots: { maxConcurrent: 3 } })
    await syncA.sync()
    await syncB.sync()
    // B changed the section too before it saw the new field, so one version wins over the other.
    valuesOf(newA)['bots.later'] = 'chosen'
    await syncA.sync()
    b.settings.update({ bots: { maxConcurrent: 6 } })
    await syncB.sync()
    expect(await inCloud(gateway, a, 'bots.later')).toBe('chosen')
    await syncA.sync()
    expect(a.settings.get().bots.maxConcurrent).toBe(6)
  })
})
