// What plugins add to the sidebar and the menu bar panel, which 0.2.13 and earlier do not know: they
// get the rest of each list, and what their user changes there leaves the entries where they are.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { SIDEBAR_PAGES, type SidebarPage } from '@shared/sidebar-pages'
import type { TrayWidgetItem } from '@shared/tray-widgets'
import { settingFields, validateSettingsPatch } from '../settings-schema'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { PLUGIN_PARTS } from './plugin-parts'
import { applyPortableSettings, extractPortableSettings, PORTABLE_SETTINGS_KEYS } from './provider'
import type { SettingFields } from './settings-merge'
import { SPLIT_SETTINGS } from './split-settings'
import { device, gatewayBackend, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

type Appearance = typeof DEFAULT_SETTINGS.appearance
type Lists = Pick<Appearance, 'sidebarOrder' | 'sidebarHidden' | 'trayWidgets'>

const BOARD = 'p0123456789ab/board'
const NOTES = 'p0123456789ab/notes'
const CLOCK = 'pba9876543210/clock'
const usage: TrayWidgetItem = { kind: 'usage', size: '4x2' }
const theme: TrayWidgetItem = { kind: 'theme', size: '1x1' }
const sound: TrayWidgetItem = { kind: 'sound', size: '1x1' }
const clock: TrayWidgetItem = { kind: CLOCK, size: '4x1' }

/** Kettu's pages with others put after some of them; '' stands for the start. */
function pages(after: Record<string, SidebarPage[]>, own: SidebarPage[] = [...SIDEBAR_PAGES]) {
  return [...(after[''] ?? []), ...own.flatMap((page) => [page, ...(after[page] ?? [])])]
}

const REVERSED = SIDEBAR_PAGES.toReversed()
const CHOSEN: Lists = {
  sidebarOrder: pages({ '': [CLOCK], routines: [NOTES, BOARD] }),
  sidebarHidden: [BOARD, NOTES, 'usage'],
  trayWidgets: [usage, clock, theme],
}

const exported = (lists: Partial<Lists>) =>
  extractPortableSettings({
    ...DEFAULT_SETTINGS,
    appearance: { ...DEFAULT_SETTINGS.appearance, ...lists },
  })

/** The lists, with the hidden pages sorted, as their order says nothing. */
const listsOf = ({ sidebarOrder, sidebarHidden, trayWidgets }: Appearance): Lists => ({
  sidebarOrder,
  sidebarHidden: sidebarHidden.toSorted(),
  trayWidgets,
})

function applied(portable: Record<string, unknown>, to: Partial<Lists> = {}): Lists {
  const current = { appearance: { ...DEFAULT_SETTINGS.appearance, ...to } }
  return listsOf(applyPortableSettings(current, portable).appearance)
}

const HOW_TO_FIX = `

Another synced setting takes the entries of plugins.
- A setting that is new since the last release: add it to NEW_SETTINGS.
- A setting that is already released: do NOT add it. Released versions refuse the entries, and lose
  them everywhere once their user changes the setting. Give them a key of their own in PLUGIN_PARTS
  (plugin-parts.ts).
`

/** Settings that are about plugins alone, which 0.2.13 and earlier skip as a whole. */
const NEW_SETTINGS = ['appearance.pluginSlots', 'notifications.pluginKinds']

/** Whether a setting takes `name` beside what it holds by default, in a way settings hold names. */
function takes(path: string, name: string): boolean {
  const [section, field] = path.split('.') as [string, string | undefined]
  const defaults: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  const whole = defaults[section] as Record<string, unknown> | undefined
  const held = field ? whole?.[field] : whole
  const list: unknown[] = Array.isArray(held) ? held : []
  const byName = [true, 'none', { sound: 'none' }].map((value) => ({ [name]: value }))
  return [[...list, name], [...list, { kind: name, size: '2x1' }], ...byName].some((value) => {
    try {
      validateSettingsPatch({ [section]: field ? { [field]: value } : value })
      return true
    } catch {
      return false
    }
  })
}

describe('what plugins add to a synced list', () => {
  it('has a key of its own beside every released setting that takes it', () => {
    const paths = PORTABLE_SETTINGS_KEYS.flatMap((key) => {
      if (Object.hasOwn(SPLIT_SETTINGS, key)) return []
      const fields = key.includes('.') ? [] : settingFields(key)
      return [key, ...fields.map((name) => `${key}.${name}`)]
    })
    // What takes any name takes it in released versions too.
    const found = paths.filter((path) => takes(path, BOARD) && !takes(path, 'other/board'))
    const split = Object.values(PLUGIN_PARTS).map(({ parent }) => parent)
    expect(found.toSorted(), HOW_TO_FIX).toEqual([...NEW_SETTINGS, ...split].toSorted())
  })

  it('travels beside the list, which holds only what released versions take', () => {
    expect(exported(CHOSEN)).toMatchObject({
      'appearance.sidebarOrder': SIDEBAR_PAGES,
      'appearance.sidebarOrder.plugins': {
        [CLOCK]: { after: '' },
        [NOTES]: { after: 'routines' },
        [BOARD]: { after: NOTES },
      },
      'appearance.sidebarHidden': ['usage'],
      'appearance.sidebarHidden.plugins': { [BOARD]: true, [NOTES]: true },
      'appearance.trayWidgets': [usage, theme],
      'appearance.trayWidgets.plugins': { [CLOCK]: { size: '4x1', after: 'usage' } },
    })
    expect(applied(exported(CHOSEN))).toEqual(CHOSEN)
  })

  it('stays where it is in a list from a version that leaves it out', () => {
    const { sidebarOrder, sidebarHidden, trayWidgets } = applied(
      {
        'appearance.sidebarOrder': REVERSED,
        'appearance.sidebarHidden': ['overview'],
        'appearance.trayWidgets': [theme, sound, usage],
      },
      CHOSEN,
    )
    expect(sidebarOrder).toEqual(pages({ '': [CLOCK], routines: [NOTES, BOARD] }, REVERSED))
    expect(sidebarHidden).toEqual(['overview', BOARD, NOTES])
    expect(trayWidgets).toEqual([theme, sound, usage, clock])
  })

  it('goes where the user moves it, and goes away with a list that says so', () => {
    const moved = pages({ usage: [CLOCK, BOARD], overview: [NOTES] })
    expect(applied(exported({ sidebarOrder: moved }), CHOSEN).sidebarOrder).toEqual(moved)
    expect(applied(exported({ trayWidgets: [clock, theme] }), CHOSEN).trayWidgets).toEqual([
      clock,
      theme,
    ])
    const none = { sidebarOrder: [...SIDEBAR_PAGES], sidebarHidden: [], trayWidgets: [usage] }
    expect(applied(exported(none), CHOSEN)).toEqual(none)
  })

  it('is not lost when nothing tells its place', () => {
    const place = (part: Record<string, { after: string }>) =>
      applied({ 'appearance.sidebarOrder.plugins': part }).sidebarOrder
    // Two computers put each after an item the other took away, or after one another.
    const both = { [BOARD]: { after: NOTES }, [NOTES]: { after: 'gone' }, [CLOCK]: { after: '' } }
    expect(place(both)).toEqual([CLOCK, ...SIDEBAR_PAGES, NOTES, BOARD])
    const cycle = { [NOTES]: { after: BOARD }, [BOARD]: { after: NOTES } }
    expect(place(cycle)).toEqual([...SIDEBAR_PAGES, BOARD, NOTES])
    const same = { [NOTES]: { after: 'usage' }, [BOARD]: { after: 'usage' } }
    expect(place(same)).toEqual(pages({ usage: [BOARD, NOTES] }))
  })
})

describe('what plugins add to a synced list, between computers', () => {
  const of = ({ settings }: TestDevice): Lists => listsOf(settings.get().appearance)

  async function computers() {
    const gateway = new FakeSyncGateway()
    const [a, b] = [await device(), await device()]
    const options = { enabledDomains: ['settings' as const] }
    const syncA = manager(a, gateway, 'dev-a', options)
    await syncA.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const syncB = manager(b, gateway, 'dev-b', options)

    const read = async () => {
      const { masterKey } = (await a.keys.loadKey('acc'))!
      const { schemaVersion, itemId, blob, etag } = gateway.item('acc', 'appearance')
      const at = { masterKey, accountId: 'acc', domain: 'settings', schemaVersion, itemId } as const
      const payload = decryptSyncJson<{ fields: SettingFields }>({ ...at, ciphertext: blob })
      return { at, etag, payload }
    }
    const inCloud = async () => (await read()).payload.fields
    /** Changes settings as another version does, which keeps the fields it does not know. */
    const changeElsewhere = async (changes: Record<string, unknown>) => {
      const { at, etag, payload } = await read()
      const { generation: vaultGeneration, keyId } = gateway.vault('acc')
      const lamport = Math.max(...Object.values(payload.fields).map((field) => field.lamport)) + 1
      for (const [key, value] of Object.entries(changes)) {
        const record = { value, lamport, updatedAt: Date.now(), deviceId: 'dev-other' }
        payload.fields[`appearance.${key}`] = record
      }
      const { ciphertext } = encryptSyncJson({ ...at, vaultGeneration, payload })
      const { domain, itemId, schemaVersion } = at
      const put = await gatewayBackend(gateway, 'acc', 'dev-other').put({
        ...{ domain, itemId, schemaVersion, vaultGeneration, ciphertext },
        ...{ ifMatch: etag, keyId: keyId! },
      })
      expect(put.ok).toBe(true)
    }

    const rounds = async (result: { pushed?: number } = {}) => {
      for (const each of [syncA, syncB, syncA, syncB]) {
        expect(await each.sync()).toMatchObject({ status: 'ok', conflicts: [], ...result })
      }
    }
    /** What both have when neither has anything to send. */
    const quiet = async () => {
      await rounds({ pushed: 0 })
      expect(of(b)).toEqual(of(a))
      return of(a)
    }
    const settled = async () => {
      await rounds()
      return quiet()
    }
    return { a, b, syncA, syncB, inCloud, changeElsewhere, quiet, settled }
  }

  it('moves, hides and goes on the other one as it does here', async () => {
    const { a, b, inCloud, settled } = await computers()
    a.settings.update({ appearance: { sidebarOrder: REVERSED, sidebarHidden: ['usage'] } })
    expect(await settled()).toMatchObject({ sidebarOrder: REVERSED })
    // Nobody chose anything about plugins yet.
    expect(Object.keys(await inCloud()).filter((key) => key.endsWith('.plugins'))).toEqual([])

    a.settings.update({ appearance: CHOSEN })
    expect(await settled()).toEqual(CHOSEN)
    b.settings.update({ appearance: { sidebarOrder: [...SIDEBAR_PAGES], sidebarHidden: [] } })
    const { trayWidgets } = CHOSEN
    expect(await settled()).toEqual({ sidebarOrder: SIDEBAR_PAGES, sidebarHidden: [], trayWidgets })
  })

  it('keeps what each computer changed of it before they synced', async () => {
    const { a, b, settled } = await computers()
    a.settings.update({ appearance: CHOSEN })
    await settled()
    a.settings.update({
      appearance: {
        sidebarOrder: pages({ '': [CLOCK], overview: [BOARD], routines: [NOTES] }),
        sidebarHidden: [BOARD, 'usage'],
        trayWidgets: [usage, { ...clock, size: '2x1' }, theme],
      },
    })
    b.settings.update({
      appearance: {
        sidebarOrder: pages({ routines: [NOTES, BOARD], usage: [CLOCK] }),
        sidebarHidden: [BOARD, CLOCK, NOTES, 'usage'],
        trayWidgets: [usage, theme, clock],
      },
    })
    expect(await settled()).toEqual({
      sidebarOrder: pages({ overview: [BOARD], routines: [NOTES], usage: [CLOCK] }),
      sidebarHidden: [BOARD, CLOCK, 'usage'],
      trayWidgets: [usage, theme, { ...clock, size: '2x1' }],
    })
  })

  it('stays through what an earlier version writes, and is not sent again', async () => {
    const { a, changeElsewhere, quiet, settled } = await computers()
    a.settings.update({ appearance: CHOSEN })
    await settled()
    await changeElsewhere({
      sidebarOrder: REVERSED,
      sidebarHidden: ['overview'],
      trayWidgets: [theme, usage, sound],
    })
    expect(await quiet()).toEqual({
      sidebarOrder: pages({ '': [CLOCK], routines: [NOTES, BOARD] }, REVERSED),
      sidebarHidden: ['overview', BOARD, NOTES],
      trayWidgets: [theme, usage, clock, sound],
    })
    // The tile it stood next to goes, and comes back.
    await changeElsewhere({ trayWidgets: [theme, sound] })
    expect((await quiet()).trayWidgets).toEqual([theme, sound, clock])
    await changeElsewhere({ trayWidgets: [theme, usage, sound] })
    expect((await settled()).trayWidgets).toContainEqual(clock)
  })

  it('stands at the end where what it comes after is not known, and stays so in the cloud', async () => {
    const { a, b, syncA, inCloud, changeElsewhere, quiet, settled } = await computers()
    a.settings.update({ appearance: { trayWidgets: [usage, theme] } })
    await syncA.sync()
    const part = { [CLOCK]: { size: '4x1', after: 'weather' } }
    await changeElsewhere({ 'trayWidgets.plugins': part })
    expect((await quiet()).trayWidgets).toEqual([usage, theme, clock])
    a.settings.update({ appearance: { zoom: 1.1 } })
    await syncA.sync()
    expect((await quiet()).trayWidgets).toEqual([usage, theme, clock])
    expect((await inCloud())['appearance.trayWidgets.plugins']?.value).toEqual(part)
    // Until its user moves it here.
    b.settings.update({ appearance: { trayWidgets: [clock, usage, theme] } })
    expect((await settled()).trayWidgets).toEqual([clock, usage, theme])
  })

  it('takes a place next to an item that comes along with it', async () => {
    const { a, b, settled } = await computers()
    a.settings.update({ appearance: { trayWidgets: [usage, clock] } })
    await settled()
    b.settings.update({ appearance: { trayWidgets: [sound, usage, theme, clock] } })
    expect((await settled()).trayWidgets).toEqual([sound, usage, theme, clock])
  })

  it('is kept on a computer that joins after the others took theirs away', async () => {
    const { a, b, syncA, settled } = await computers()
    a.settings.update({ appearance: CHOSEN })
    await syncA.sync()
    a.settings.update({ appearance: { sidebarOrder: [...SIDEBAR_PAGES], sidebarHidden: [] } })
    await syncA.sync()
    b.settings.update({
      appearance: { sidebarOrder: pages({ usage: [BOARD] }), sidebarHidden: [NOTES] },
    })
    expect(await settled()).toMatchObject({
      sidebarOrder: pages({ usage: [BOARD] }),
      sidebarHidden: [NOTES],
    })
  })
})
