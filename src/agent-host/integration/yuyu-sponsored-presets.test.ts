// Sponsored provider presets on a whole host: while `sponsoredProviders` is off, `providers.presets`
// leaves them out, except one a configured provider came from, and windows hear when it changes.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderPreset } from '@shared/providers'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const SETTINGS: HostSettings = {
  locale: 'en',
  agents: { 'fake-agent': { enabled: true } },
  addedAgents: DEFAULT_SETTINGS.addedAgents,
  disabledAgents: DEFAULT_SETTINGS.disabledAgents,
  proxy: DEFAULT_SETTINGS.proxy,
  git: DEFAULT_SETTINGS.git,
  mcp: DEFAULT_SETTINGS.mcp,
  marketplace: DEFAULT_SETTINGS.marketplace,
  startModes: DEFAULT_SETTINGS.startModes,
  idleSessions: DEFAULT_SETTINGS.idleSessions,
  workflow: DEFAULT_SETTINGS.workflow,
  startedSessions: DEFAULT_SETTINGS.startedSessions,
  usage: { fromComputer: false },
  sessionTitles: true,
  promptSuggestions: true,
  continueAfterLimit: true,
  agentPasswords: false,
  lightModel: { mode: 'small' },
  localizeUpstreamTitles: true,
  sessionTitleConstraints: '',
  thinkingTranslationModel: { mode: 'follow' },
  initialSetupDone: true,
  defaultAgent: null,
  computerUse: DEFAULT_SETTINGS.computerUse,
  // Tests never reach Kettu's download service.
  downloadService: false,
}

describe('sponsored provider presets', () => {
  const hosts: TestHost[] = []

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop()
  })

  async function start(settings: HostSettings): Promise<{ host: TestHost; window: TestPort }> {
    const host = await startTestHost({ settings })
    hosts.push(host)
    return { host, window: host.connect() }
  }

  async function listed(window: TestPort, refresh = false): Promise<readonly ProviderPreset[]> {
    return (await window.request('providers.presets', refresh ? { refresh } : undefined)).presets
  }

  const ids = (presets: readonly ProviderPreset[]) => presets.map((preset) => preset.id)
  const changes = (window: TestPort) =>
    window.events.filter((event) => event.type === 'providers.changed').length

  it('lists them until they are turned off, and has windows ask again on each change', async () => {
    const { host, window } = await start(SETTINGS)
    const all = await listed(window)
    expect(all.filter((preset) => preset.category === 'partner').map((p) => p.id)).toEqual(['yuyu'])
    const rest = ids(all).filter((id) => id !== 'yuyu')

    let seen = changes(window)
    await host.host.updateSettings({ ...SETTINGS, sponsoredProviders: false })
    await window.until(() => changes(window) === seen + 1)
    expect(ids(await listed(window))).toEqual(rest)
    expect(ids(await listed(window, true))).toEqual(rest)

    // A push that leaves the setting as it was sends nothing; the answer to a later request comes
    // after any event the push sent.
    seen = changes(window)
    await host.host.updateSettings({ ...SETTINGS, sponsoredProviders: false, sessionTitles: false })
    expect(ids(await listed(window))).toEqual(rest)
    expect(changes(window)).toBe(seen)

    await host.host.updateSettings({ ...SETTINGS, sponsoredProviders: true })
    await window.until(() => changes(window) === seen + 1)
    expect(ids(await listed(window))).toEqual(ids(all))
  })

  it('keeps the one a configured provider came from, which its detail page reads', async () => {
    const { window } = await start({ ...SETTINGS, sponsoredProviders: false })
    expect(ids(await listed(window))).not.toContain('yuyu')

    // Set up before it was turned off: the library still has the whole catalog.
    const provider = await window.request('providers.create', {
      name: 'YUYU.API',
      presetId: 'yuyu',
      endpoints: { chat: 'https://www.anzhiyu.com/v1' },
    })
    expect(provider).toMatchObject({ kind: 'preset', presetId: 'yuyu' })
    expect(provider.balanceSpec).not.toBeNull()
    expect(await window.request('providers.get', { providerId: provider.id })).toMatchObject({
      presetId: 'yuyu',
    })

    const preset = (await listed(window)).find((entry) => entry.id === 'yuyu')
    expect(preset?.routes?.length).toBeGreaterThan(0)
    expect(preset?.keyUrl).toBeTruthy()
    expect(preset?.balance).toBeTruthy()
  })
})
