// Plugin install and update consent dialogs: high-risk permissions show alarming red copy and stay
// inside the protected surface that themes cannot override.

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InstalledYuyuPlugin, PluginContents, PluginPlan } from '@shared/plugins'
import { parseTemplate } from '@shared/theme-components/template'
import { PluginConsent, PluginUpdateDialog } from '@renderer/features/marketplace/plugin-install'
import { useThemeComponentsStore } from '@renderer/features/theme-components/active'
import { ComponentView } from '@renderer/features/theme-components/view'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'

function baseContents(over: Partial<PluginContents> = {}): PluginContents {
  return {
    name: 'demo-plugin',
    title: 'Demo Plugin',
    description: 'Demo description',
    version: '1.0.0',
    author: 'Demo Author',
    homepage: null,
    repository: null,
    license: null,
    titles: {},
    descriptions: {},
    kettu: null,
    icon: null,
    skills: [],
    servers: [],
    commands: [],
    roles: [],
    workflows: [],
    themes: [],
    templates: [],
    script: { entry: 'index.js', api: 1 },
    permissions: [],
    events: [],
    tools: [],
    settings: [],
    views: [],
    mentions: [],
    links: [],
    hooks: false,
    warnings: [],
    ...over,
  }
}

function protectedRoot(): ShadowRoot {
  const host = document.documentElement.querySelector(
    '[data-kettu-protected="overlay"][data-protected-surface="plugin-consent"]',
  )
  expect(host).not.toBeNull()
  expect(host?.shadowRoot).not.toBeNull()
  return host!.shadowRoot!
}

function lineFor(root: ParentNode, titleText: string): HTMLElement {
  const rows = [...root.querySelectorAll<HTMLElement>('.mx-sheet-li')]
  const match = rows.find((row) =>
    row.querySelector('.mx-sheet-li__t')?.textContent?.includes(titleText),
  )
  expect(match, `expected consent line titled "${titleText}"`).toBeDefined()
  return match!
}

beforeEach(() => {
  applyLanguage('en')
  const { settings } = useSettingsStore.getState()
  useSettingsStore.setState({
    settings: { ...settings, appearance: { ...settings.appearance, trustInKettuLook: true } },
  })
  // Activate hostile theme overrides for dialogs and buttons to verify protected surface isolation.
  useThemeComponentsStore.setState({
    active: {
      'dialog.frame': {
        id: 'dialog.frame',
        by: 'custom-theme',
        template: parseTemplate('<div data-theme-hijack="dialog">Hijacked</div>'),
        images: new Map(),
        View: ComponentView,
      },
      'ui.button': {
        id: 'ui.button',
        by: 'custom-theme',
        template: parseTemplate('<button data-theme-hijack="button">Hijacked</button>'),
        images: new Map(),
        View: ComponentView,
      },
    },
  })
})

afterEach(() => {
  cleanup()
  useThemeComponentsStore.setState({ active: {} })
  for (const el of document.documentElement.querySelectorAll('[data-kettu-protected="overlay"]')) {
    el.remove()
  }
})

describe('plugin consent high-risk warnings and protected surface', () => {
  it('marks every high-risk permission with alarming text on install inside a protected surface', () => {
    const plan: PluginPlan = {
      token: 'tok-1',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({
        permissions: [
          'process.run',
          'network:*',
          'files.read',
          'files.write',
          'files.anywhere',
          'requests.decide',
          'native',
          'system.notify',
          'background',
          'network:api.example.com',
        ],
        programs: {
          source: 'https://github.com/example/demo',
          start: 'demand',
          headless: true,
          programs: [
            {
              platform: 'darwin',
              arch: 'arm64',
              run: null,
              path: 'bin/helper',
            },
          ],
        },
      }),
      program: {
        bar: null,
        own: { platform: 'darwin', arch: 'arm64', run: null, path: 'bin/helper' },
        build: null,
      },
    }

    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)

    const root = protectedRoot()
    expect(root.querySelector('[data-theme-hijack]')).toBeNull()

    const highRiskTitles = [
      'Run programs',
      'Connect to any website',
      'Read project files',
      'Change project files',
      'Files anywhere on this computer',
      'Approve for you by rule',
      'Bring its own program',
    ]
    for (const title of highRiskTitles) {
      const row = lineFor(root, title)
      expect(row.getAttribute('data-risk'), title).toBe('high')
      expect(row.querySelector('.mx-risk'), title).not.toBeNull()
      const note = row.querySelector('.mx-sheet-li__s')
      expect(note, title).not.toBeNull()
      expect(note?.hasAttribute('data-alarming'), title).toBe(true)
    }

    // Normal, caution, and scoped-domain permissions are not marked alarming.
    const nonAlarmingTitles = [
      'Send notifications',
      'Run in the background',
      'Connect to api.example.com',
    ]
    for (const title of nonAlarmingTitles) {
      const row = lineFor(root, title)
      expect(row.getAttribute('data-risk'), title).not.toBe('high')
      const note = row.querySelector('.mx-sheet-li__s')
      expect(note, title).not.toBeNull()
      expect(note?.hasAttribute('data-alarming'), title).toBe(false)
    }
  })

  it('marks newly added high-risk permissions and native programs with alarming text on update', () => {
    const plugin: InstalledYuyuPlugin = {
      id: 'demo-plugin',
      source: { kind: 'kettu', id: 'demo-plugin' },
      development: false,
      enabled: true,
      installedAt: 1,
      updatedAt: 1,
      revision: '1.0.0',
      origin: '@demo/demo-plugin',
      contents: baseContents({
        permissions: ['system.notify'],
      }),
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      updateError: null,
      held: {
        version: '2.0.0',
        revision: '2.0.0',
        script: true,
        permissions: ['process.run', 'network:*', 'files.write', 'requests.decide'],
        declared: [
          'system.notify',
          'process.run',
          'network:*',
          'files.write',
          'requests.decide',
          'native',
        ],
        native: true,
        foundAt: 2,
      },
    }

    render(<PluginUpdateDialog open plugin={plugin} onOpenChange={() => {}} />)

    const root = protectedRoot()
    expect(root.querySelector('[data-theme-hijack]')).toBeNull()

    const addedHighRiskTitles = [
      'Run programs',
      'Connect to any website',
      'Change project files',
      'Approve for you by rule',
      'Brings a new program of its own',
    ]
    for (const title of addedHighRiskTitles) {
      const row = lineFor(root, title)
      expect(row.getAttribute('data-risk'), title).toBe('high')
      const note = row.querySelector('.mx-sheet-li__s')
      expect(note, title).not.toBeNull()
      expect(note?.hasAttribute('data-alarming'), title).toBe(true)
    }
  })
})
