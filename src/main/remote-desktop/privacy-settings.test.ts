import { expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { CATALOG, present } from '@shared/settings-catalog'
import {
  assertRemoteSettingsPatchAllowed,
  hostSettingsPart,
  withHostSettings,
} from '@shared/remote/host-admin'
import { mergeSettings, parseSettingsFile, validateSettingsPatch } from '../settings-schema'

const gate = vi.hoisted(() => ({ on: false }))
vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  get PRIVACY_SCREEN() {
    return gate.on
  },
}))

it.each([{}, { privacyScreen: 'yes', privacyLook: 'photo' }])(
  'defaults missing or invalid privacy settings %o',
  (remoteDesktop) => {
    const defaults = { privacyScreen: false, privacyLook: 'clock' }
    expect(parseSettingsFile({ version: 1, remoteDesktop }).settings.remoteDesktop).toMatchObject(
      defaults,
    )
    const part = hostSettingsPart(DEFAULT_SETTINGS)
    Object.assign(part, { remoteDesktop })
    expect(withHostSettings(DEFAULT_SETTINGS, part).remoteDesktop).toMatchObject(defaults)
  },
)

it('lets a paired device enable privacy but only the host disable it', () => {
  gate.on = true
  const enable = { remoteDesktop: { privacyScreen: true, privacyLook: 'picture' } }
  const disable = { remoteDesktop: { privacyScreen: false } }
  expect(() => assertRemoteSettingsPatchAllowed(DEFAULT_SETTINGS, enable)).not.toThrow()
  const on = mergeSettings(DEFAULT_SETTINGS, validateSettingsPatch(enable))
  expect(withHostSettings(DEFAULT_SETTINGS, hostSettingsPart(on)).remoteDesktop).toMatchObject(
    enable.remoteDesktop,
  )
  expect(() => assertRemoteSettingsPatchAllowed(on, disable)).toThrow(/locally/)
  expect(mergeSettings(on, validateSettingsPatch(disable)).remoteDesktop).toMatchObject(
    disable.remoteDesktop,
  )
  expect(() => validateSettingsPatch({ remoteDesktop: { image: 'private' } })).toThrow()
})

it.each(['darwin', 'win32', 'linux'] as const)('gates the privacy switch on %s', (platform) => {
  const entry = CATALOG['remote.remote-desktop-privacy']
  const visible = () =>
    present(
      entry,
      { platform, desktop: true, cloud: false, agents: [], harnesses: [], modes: {}, plugins: [] },
      null,
    )
  gate.on = false
  expect(visible()).toBe(false)
  gate.on = true
  expect(visible()).toBe(platform !== 'linux')
  expect(entry).toMatchObject({ kind: 'switch', access: 'ask', plugins: 'closed' })
})
