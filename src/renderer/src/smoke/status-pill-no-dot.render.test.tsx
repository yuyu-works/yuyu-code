// Status badges use tinted pills instead of colored dots before status text.

import { readFileSync } from 'node:fs'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HostLine } from '@renderer/features/settings/hosts-section'
import { ProviderProblemLabel } from '@renderer/features/settings/providers/provider-problem'
import { applyLanguage } from '@renderer/lib/i18n'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

afterEach(() => {
  cleanup()
})

describe('status labels use tinted pills without colored dots', () => {
  it('omits status-dot pseudo-elements from host, badge, plugin, and provider styles', () => {
    const computersCss = read('../styles/affect/settings-computers.css')
    expect(computersCss).not.toMatch(/\.k-host-line(?:\[[^\]]+\])?::before/)

    const settingsCss = read('../styles/affect/settings.css')
    expect(settingsCss).not.toMatch(/\.ui-ss-badge\[data-tone=['"]ok['"]\]::before/)

    const pluginStateCss = read('../features/marketplace/plugin-state.css')
    expect(pluginStateCss).not.toMatch(/\.k-plug-state(?:\[[^\]]+\])?::before/)

    const providersCss = read('../features/settings/providers/providers.css')
    expect(providersCss).not.toMatch(/\.kmp-st(?:\[[^\]]+\])?\s+i\b/)

    const migrationCss = read('../features/migration/migration.css')
    expect(migrationCss).not.toMatch(/\.k-mig-pill(?:\[[^\]]+\])?::before/)
  })

  it('renders HostLine and ProviderProblemLabel as tinted pills with no dot element', () => {
    applyLanguage('en')
    const online = render(
      <HostLine
        host={{
          connection: { state: 'online', address: { host: '192.168.1.5', port: 7000 } },
          lastOnlineAt: Date.now(),
        }}
      />,
    )
    const onlineBadge = online.container.querySelector('.ui-ss-badge')
    expect(onlineBadge).not.toBeNull()
    expect(onlineBadge?.getAttribute('data-tone')).toBe('ok')
    cleanup()

    const stopped = render(
      <HostLine
        host={{
          connection: { state: 'stopped', reason: 'removed' },
          lastOnlineAt: null,
        }}
      />,
    )
    const stoppedBadge = stopped.container.querySelector('.ui-ss-badge')
    expect(stoppedBadge).not.toBeNull()
    expect(stoppedBadge?.getAttribute('data-tone')).toBe('warn')
    cleanup()

    const problem = render(
      <ProviderProblemLabel problem={{ kind: 'keyInvalid', fix: 'changeKey' }} />,
    )
    const badge = problem.container.querySelector('.kmp-st')
    expect(badge).not.toBeNull()
    expect(badge?.querySelector('i')).toBeNull()
  })
})
