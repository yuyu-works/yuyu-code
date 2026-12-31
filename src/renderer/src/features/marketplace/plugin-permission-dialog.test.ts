import { createInstance } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginPermissionAsk } from '@shared/plugins'
import { formatPluginSource } from '@renderer/features/plugin-pages/entries'
import type { PluginPagesSurface } from '@renderer/stores/plugin-surfaces'
import { PluginPermissionDialog } from './plugin-permission-dialog'

const permissionsState: { pending: PluginPermissionAsk[] } = { pending: [] }
const surfacesState: {
  byHost: Record<
    string,
    { plugins: []; pages: PluginPagesSurface[]; settings: []; loaded: boolean }
  >
} = { byHost: {} }

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  hasBand: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

vi.mock('@renderer/components/ui/dialog', () => ({
  Dialog: ({ children }: { children?: ReactNode }) =>
    createElement('div', { role: 'dialog' }, children),
  DialogTitle: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement('h2', { className }, children),
}))

vi.mock('@renderer/features/settings/settings-dialog', () => ({
  SettingsDialogContent: ({ children, className }: { children?: ReactNode; className?: string }) =>
    createElement('div', { className }, children),
}))

vi.mock('@renderer/stores/hosts', () => ({
  useResolvedHostLabel: () => 'This computer',
}))

vi.mock('@renderer/stores/plugin-permissions', () => ({
  usePluginPermissions: <T>(selector: (state: typeof permissionsState) => T) =>
    selector(permissionsState),
  dismissPermission: vi.fn(),
}))

vi.mock('@renderer/stores/plugin-surfaces', () => ({
  usePluginSurfacesStore: <T>(selector: (state: typeof surfacesState) => T) =>
    selector(surfacesState),
}))

const translations = createInstance()

beforeAll(async () => {
  await translations.init({
    lng: 'en',
    defaultNS: 'marketplace',
    resources: {
      en: {
        marketplace: {
          pluginConsent: {
            confirm: 'Allow {{plugin}}?',
            duration: 'Applies until disabled.',
            expires: 'Expires in {{time}}',
            deny: 'Deny',
            allow: 'Allow',
            unavailable: 'Unavailable',
          },
          plugin: {
            risk: { high: 'High', caution: 'Caution' },
            permission: {
              filesPick: {
                name: 'Use selected images',
                description: 'Use only the images you select.',
              },
            },
          },
        },
        'plugin-pages': {
          source: {
            market: 'Marketplace',
            marketBy: 'Marketplace · @{{publisher}}',
            github: 'GitHub',
            local: 'Local',
            localFull: 'Local folder',
          },
        },
      },
    },
  })
})

beforeEach(() => {
  permissionsState.pending = []
  surfacesState.byHost = {}
})

function renderDialog(ask: PluginPermissionAsk): string {
  permissionsState.pending = [ask]
  return renderToStaticMarkup(
    createElement(I18nextProvider, { i18n: translations }, createElement(PluginPermissionDialog)),
  )
}

describe('first-use plugin permission dialog', () => {
  it('formats marketplace, github and local plugin sources without internal ids or paths', () => {
    const labels = {
      market: 'Marketplace',
      marketBy: (publisher: string) => `Marketplace · @${publisher}`,
      github: 'GitHub',
      local: 'Local',
      localFull: 'Local folder',
    }
    expect(
      formatPluginSource({ kind: 'kettu', id: 'l_studio' }, '@inkbrush/studio', labels),
    ).toEqual({
      short: 'Marketplace',
      full: 'Marketplace · @inkbrush',
    })
    expect(formatPluginSource({ kind: 'kettu', id: 'l_studio' }, null, labels)).toEqual({
      short: 'Marketplace',
      full: 'Marketplace',
    })
    expect(
      formatPluginSource({ kind: 'github', url: 'https://github.com/acme/inkbrush' }, null, labels),
    ).toEqual({
      short: 'GitHub',
      full: 'GitHub · acme/inkbrush',
    })
    expect(
      formatPluginSource({ kind: 'local', path: '/Users/alice/dev/plugin' }, null, labels),
    ).toEqual({
      short: 'Local',
      full: 'Local folder',
    })
  })

  it('shows human-readable permission and source with no internal permission id or listing id', () => {
    const html = renderDialog({
      requestId: 'req-1',
      pluginId: 'studio',
      title: 'Inkbrush Studio',
      source: { kind: 'kettu', id: 'l_studio' },
      origin: '@inkbrush/studio',
      permission: 'yuyu.files.pick',
      expiresAt: Date.now() + 60_000,
    })
    expect(html).toContain('Marketplace · @inkbrush')
    expect(html).toContain('Use selected images')
    expect(html).not.toContain('yuyu.files.pick')
    expect(html).not.toContain('l_studio')
    expect(html).not.toContain('mx-sheet-lbl')
    expect(html).not.toContain('mx-sheet-heading')
  })

  it('falls back to the surface store origin when ask.origin is absent', () => {
    surfacesState.byHost = {
      '': {
        plugins: [],
        settings: [],
        loaded: true,
        pages: [
          {
            pluginId: 'studio',
            name: 'studio',
            title: 'Inkbrush Studio',
            titles: {},
            icon: null,
            source: { kind: 'kettu', id: 'l_studio' },
            origin: '@inkbrush/studio',
            development: false,
            revision: 'r1',
            pages: [],
            sidebar: [],
          },
        ],
      },
    }
    const html = renderDialog({
      requestId: 'req-2',
      pluginId: 'studio',
      title: 'Inkbrush Studio',
      source: { kind: 'kettu', id: 'l_studio' },
      permission: 'yuyu.files.pick',
      expiresAt: Date.now() + 60_000,
    })
    expect(html).toContain('Marketplace · @inkbrush')
    expect(html).not.toContain('l_studio')
    expect(html).not.toContain('yuyu.files.pick')
  })

  it('hides local folder paths in the permission dialog source line', () => {
    const html = renderDialog({
      requestId: 'req-3',
      pluginId: 'local-studio',
      title: 'Local Studio',
      source: { kind: 'local', path: '/Users/secret/private-plugin' },
      permission: 'yuyu.files.pick',
      expiresAt: Date.now() + 60_000,
    })
    expect(html).toContain('Local folder')
    expect(html).not.toContain('/Users/secret/private-plugin')
    expect(html).not.toContain('yuyu.files.pick')
  })
})
