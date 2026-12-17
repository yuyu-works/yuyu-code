import { describe, expect, it, vi } from 'vitest'
import type { ProviderPreset, ProviderPresetsState } from '../providers'
import { DEFAULT_SETTINGS, type SettingsFile } from '../settings'
import { asksAlways, CATALOG as SETTINGS_CATALOG, changeable } from '../settings-catalog'
import {
  byServedCount,
  readVisiblePresets,
  SPONSORED_PROVIDERS_ENTRY,
  sponsoredPresetHidden,
  sponsoredPresetsShown,
  sponsoredPresetsToggled,
  visiblePresets,
} from './sponsored-presets'

function preset(id: string, category: ProviderPreset['category']): ProviderPreset {
  return { id, name: id, icon: id, category, endpoints: {}, authKind: 'bearer', models: [] }
}

const CATALOG: readonly ProviderPreset[] = [
  preset('yuyu', 'partner'),
  preset('deepseek', 'official'),
  preset('kimi-coding', 'coding_plan'),
  preset('openrouter', 'aggregator'),
  preset('ollama', 'local'),
]
const UNSPONSORED = ['deepseek', 'kimi-coding', 'openrouter', 'ollama']

const ON = { sponsoredProviders: true }
const OFF = { sponsoredProviders: false }

const ids = (presets: readonly Pick<ProviderPreset, 'id'>[]) => presets.map((p) => p.id)

describe('visiblePresets', () => {
  it('leaves sponsored presets out while they are off, keeping the order of the rest', () => {
    expect(ids(visiblePresets(CATALOG, [], false))).toEqual(UNSPONSORED)
    const others = [{ presetId: 'deepseek' }, { presetId: null }]
    expect(ids(visiblePresets(CATALOG, others, false))).toEqual(UNSPONSORED)
  })

  it('keeps a sponsored preset that a configured provider came from', () => {
    const providers = [{ presetId: 'openrouter' }, { presetId: 'yuyu' }]
    expect(ids(visiblePresets(CATALOG, providers, false))).toEqual(ids(CATALOG))
  })

  it('changes nothing while they are shown', () => {
    expect(visiblePresets(CATALOG, [], true)).toBe(CATALOG)
    expect(visiblePresets(CATALOG, [{ presetId: 'yuyu' }], true)).toBe(CATALOG)
  })
})

describe('the setting', () => {
  it('shows sponsored presets unless they were turned off, as on a host from before it', () => {
    expect(sponsoredPresetsShown({})).toBe(true)
    expect(sponsoredPresetsShown(ON)).toBe(true)
    expect(sponsoredPresetsShown(OFF)).toBe(false)
  })

  it('counts only a change between shown and hidden as one', () => {
    expect(sponsoredPresetsToggled({}, ON)).toBe(false)
    expect(sponsoredPresetsToggled(OFF, OFF)).toBe(false)
    expect(sponsoredPresetsToggled({}, OFF)).toBe(true)
    expect(sponsoredPresetsToggled(OFF, {})).toBe(true)
  })
})

describe('readVisiblePresets', () => {
  const state: ProviderPresetsState = {
    sequence: 8,
    updatedAt: '2026-12-01T00:00:00Z',
    pricesAsOf: '2026-12-01',
    source: 'bundled',
    presets: CATALOG,
  }

  function library(providers: { presetId: string | null }[]) {
    return { presets: vi.fn(async () => state), list: () => providers }
  }

  it('answers with the library state less the hidden sponsored presets, naming them', async () => {
    const source = library([])
    const answer = await readVisiblePresets(source, OFF, { refresh: true })
    expect(source.presets).toHaveBeenCalledWith({ refresh: true })
    expect(answer).toEqual({ ...state, presets: CATALOG.slice(1), sponsoredHidden: ['yuyu'] })
  })

  it('answers with the library state itself while they are shown or in use', async () => {
    expect(await readVisiblePresets(library([]), {}, undefined)).toBe(state)
    const inUse = await readVisiblePresets(library([{ presetId: 'yuyu' }]), OFF, undefined)
    expect(inUse).toEqual(state)
  })

  // The add dialog says sponsored providers are off for these, not that the preset is unknown.
  it('tells a link to a hidden sponsored preset from one to a preset there is not', async () => {
    const off = await readVisiblePresets(library([]), OFF, undefined)
    expect(sponsoredPresetHidden(off, 'yuyu')).toBe(true)
    expect(sponsoredPresetHidden(off, 'no-such-preset')).toBe(false)
    expect(sponsoredPresetHidden(off, 'deepseek')).toBe(false)
    const on = await readVisiblePresets(library([]), ON, undefined)
    expect(sponsoredPresetHidden(on, 'yuyu')).toBe(false)
    // Not loaded yet.
    expect(sponsoredPresetHidden(null, 'yuyu')).toBe(false)
  })
})

describe('the catalog row', () => {
  const entry = SETTINGS_CATALOG['providers.sponsored']
  const off: SettingsFile = structuredClone(DEFAULT_SETTINGS)
  off.general.sponsoredProviders = false

  it('is a switch on the host part of Model providers, as the catalog makes one', () => {
    expect(entry).toBe(SPONSORED_PROVIDERS_ENTRY)
    expect(entry).toMatchObject({ section: 'providers', part: 'host', kind: 'switch' })
    expect(entry.options).toEqual(SETTINGS_CATALOG['general.auto-resume-after-update'].options)
  })

  it('lets agents change it without a card, as the page does', () => {
    expect(changeable(entry)).toBe(true)
    expect(asksAlways(entry, true, false)).toBe(false)
    expect(asksAlways(entry, false, true)).toBe(false)
  })

  it('reads and writes general.sponsoredProviders', () => {
    expect(entry.get?.(DEFAULT_SETTINGS, null)).toBe(true)
    expect(entry.get?.(off, null)).toBe(false)
    expect(entry.patch?.(false, DEFAULT_SETTINGS, null)).toEqual({
      general: { sponsoredProviders: false },
    })
    expect(entry.patch?.(true, off, null)).toEqual({ general: { sponsoredProviders: true } })
  })
})

describe('byServedCount', () => {
  it('ranks model-search matches by the models each serves, sponsored or not', () => {
    // As the add-provider dialog's search finds them: in the catalog's order, with a count each.
    const matches = [
      { preset: preset('yuyu', 'partner'), count: 6 },
      { preset: preset('openrouter', 'aggregator'), count: 40 },
      { preset: preset('siliconflow', 'aggregator'), count: 6 },
      { preset: preset('deepseek', 'official'), count: null },
      { preset: preset('groq', 'aggregator'), count: 8 },
    ]
    const ranked = matches.sort(byServedCount).map((match) => match.preset)
    expect(ids(ranked)).toEqual(['openrouter', 'groq', 'yuyu', 'siliconflow', 'deepseek'])
  })
})
