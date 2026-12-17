import { describe, expect, it } from 'vitest'
import {
  hostSettingsPart,
  readOnlyHostKeys,
  splitSettingsPatch,
  withHostSettings,
} from '@shared/remote/host-admin'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { CATALOG } from '@shared/settings-catalog'
import {
  changedSections,
  hostSettings,
  mergeSettings,
  parseSettingsFile,
  validateSettingsPatch,
} from '../settings-schema'
import { applyPortableSettings, extractPortableSettings } from '../sync/provider'

// `general.sponsoredProviders` (src/shared/yuyu/sponsored-presets.ts), the switch under the list in
// Settings > Model providers: settings.json holds it, and main and the daemon hand it to their host
// with `hostSettings`.
describe('the sponsored providers setting', () => {
  it('shows them by default, also from a settings file written before it', () => {
    expect(DEFAULT_SETTINGS.general.sponsoredProviders).toBe(true)
    const older = parseSettingsFile({ version: 1, general: { trayIcon: false } })
    expect(older.problems).toEqual([])
    expect(older.settings.general.sponsoredProviders).toBe(true)
    expect(hostSettings(older.settings, 'en').sponsoredProviders).toBe(true)
  })

  it('reads it turned off from the file and hands that to the host', () => {
    const off = parseSettingsFile({ version: 1, general: { sponsoredProviders: false } })
    expect(off.problems).toEqual([])
    expect(off.settings.general.sponsoredProviders).toBe(false)
    expect(hostSettings(off.settings, 'zh-CN').sponsoredProviders).toBe(false)
  })

  it('takes a change to it as one of the general section, which main and the daemon push', () => {
    const patch = validateSettingsPatch({ general: { sponsoredProviders: false } })
    expect(patch).toEqual({ general: { sponsoredProviders: false } })
    const next = mergeSettings(DEFAULT_SETTINGS, patch)
    expect(next.general.sponsoredProviders).toBe(false)
    expect([...changedSections(DEFAULT_SETTINGS, next)]).toEqual(['general'])
  })

  it('takes nothing but a boolean', () => {
    for (const bad of ['false', 0, null, []]) {
      expect(() => validateSettingsPatch({ general: { sponsoredProviders: bad } })).toThrow()
    }
    const invalid = parseSettingsFile({ version: 1, general: { sponsoredProviders: 'off' } })
    expect(invalid.problems).toEqual(['"general.sponsoredProviders" must be a boolean'])
    expect(invalid.settings.general.sponsoredProviders).toBe(true)
  })

  it('takes what the catalog row writes, which agents change it with', () => {
    const write = CATALOG['providers.sponsored'].patch!
    expect(validateSettingsPatch(write(false, DEFAULT_SETTINGS, null))).toEqual({
      general: { sponsoredProviders: false },
    })
  })

  // A window showing another host's Settings, the web client and the phones send it there.
  it('is kept by the host, so a remote client changes it on the host it shows', () => {
    const patch = { general: { sponsoredProviders: false } }
    expect(readOnlyHostKeys(patch)).toEqual([])
    expect(splitSettingsPatch(patch)).toEqual({ host: patch, client: null })

    const next = mergeSettings(DEFAULT_SETTINGS, validateSettingsPatch(patch))
    const part = hostSettingsPart(next)
    expect(part.general.sponsoredProviders).toBe(false)
    expect(withHostSettings(DEFAULT_SETTINGS, part).general.sponsoredProviders).toBe(false)

    // A host from before it lists them, whatever the client has.
    const older = hostSettingsPart(DEFAULT_SETTINGS)
    delete older.general.sponsoredProviders
    expect(withHostSettings(next, older).general.sponsoredProviders).toBe(true)
  })

  it('syncs to the other computers of the user, as their other preferences do', () => {
    const next = mergeSettings(DEFAULT_SETTINGS, { general: { sponsoredProviders: false } })
    const portable = extractPortableSettings(next)
    expect(portable['general.sponsoredProviders']).toBe(false)
    const there = applyPortableSettings({ general: DEFAULT_SETTINGS.general }, portable)
    expect(there.general.sponsoredProviders).toBe(false)
  })
})
