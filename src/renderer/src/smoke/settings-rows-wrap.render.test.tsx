import { readFileSync } from 'node:fs'
import { cleanup, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { ExternalBrowserStatus } from '@shared/browser'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { AgentId } from '@shared/thread'
import { applyLanguage } from '@renderer/lib/i18n'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const SETTINGS_STYLES = [
  read('../styles/affect/settings.css'),
  read('../styles/affect/settings-appearance.css'),
  read('../features/browser/external-browser.css'),
].join('\n')

function must<T>(value: T | null | undefined, label: string): T {
  expect(value, label).not.toBeNull()
  if (value == null) throw new Error(`Expected ${label}`)
  return value
}

let styleEl: HTMLStyleElement | null = null
let originalBrowser: PropertyDescriptor | undefined

function setExternalStatus(status: ExternalBrowserStatus): void {
  const baseBrowser: object = window.kettu.browser
  const overrides: Record<PropertyKey, unknown> = {
    externalStatus: vi.fn().mockResolvedValue(status),
    onExternalState: vi.fn(() => () => {}),
    onExtensionUpdateChanged: vi.fn(() => () => {}),
  }
  const browser = new Proxy(baseBrowser, {
    get(target, key, receiver) {
      if (key in overrides) return overrides[key]
      return Reflect.get(target, key, receiver)
    },
  })
  Object.defineProperty(window.kettu, 'browser', {
    value: browser,
    configurable: true,
    writable: true,
  })
}

beforeEach(() => {
  originalBrowser = Object.getOwnPropertyDescriptor(window.kettu, 'browser')
  styleEl = document.createElement('style')
  styleEl.textContent = SETTINGS_STYLES
  document.head.append(styleEl)
})

afterEach(() => {
  cleanup()
  styleEl?.remove()
  styleEl = null
  if (originalBrowser) {
    Object.defineProperty(window.kettu, 'browser', originalBrowser)
  } else {
    Reflect.deleteProperty(window.kettu, 'browser')
  }
})

describe.each(['en', 'zh-CN'] as const)(
  'Settings rows avoid truncating names and notes (%s)',
  (locale) => {
    it.each([
      ['advanced', '[data-setting-row="proxy"] .k-line'],
      ['advanced', '[data-setting-row="browser-proxy"] .k-line'],
      ['about', '.k-about'],
    ] as const)('lets %s controls wrap below the description in %s', async (section, selector) => {
      applyLanguage(locale)
      seedStores()
      openSettings(section)
      const { container } = render(
        <div data-client="desktop">
          <div className="ui-as kettu-settings">
            <SettingsContent />
          </div>
        </div>,
      )
      await settle()

      const row = must(container.querySelector<HTMLElement>(selector), selector)
      expect(getComputedStyle(row).flexWrap).toBe('wrap')
      const label = must(row.querySelector<HTMLElement>(':scope > .ui-sg-label'), 'description')
      expect(parseFloat(getComputedStyle(label).flexBasis)).toBeGreaterThan(0)
    })

    it('keeps harness names untruncated and wraps version notes and trailing badges when narrow', async () => {
      applyLanguage(locale)
      seedStores()
      const base = must(useAgentsStore.getState().byId['claude-code'], 'seeded claude-code agent')
      const claude: AgentStatus = {
        ...base,
        id: 'claude-code',
        harnessId: 'claude-code',
        harnessName: 'Claude Code',
        name: 'Claude Code',
        version: '2.1.354',
        cli: {
          command: 'claude',
          installed: {
            path: '/usr/local/bin/claude',
            version: '2.1.354',
            variable: null,
            problem: null,
          },
          method: null,
          update: null,
          newerVersion: '2.1.355',
        },
      }
      const antigravity: AgentStatus = {
        ...base,
        id: 'antigravity',
        harnessId: 'antigravity',
        harnessName: 'Google Antigravity',
        name: 'Google Antigravity',
        version: '1.5.32',
        cli: {
          command: 'agy',
          installed: {
            path: '/usr/local/bin/agy',
            version: '1.5.32',
            variable: null,
            problem: null,
          },
          method: null,
          update: null,
          newerVersion: '1.6.0',
        },
      }
      const order: AgentId[] = ['claude-code', 'antigravity']
      useAgentsStore.setState({
        byId: { 'claude-code': claude, antigravity },
        order,
        loaded: true,
      })
      openSettings('harnesses')

      const { container } = render(
        <div className="ui-as kettu-settings">
          <SettingsContent />
        </div>,
      )
      await settle()

      for (const [id, expectedName] of [
        ['claude-code', 'Claude Code'],
        ['antigravity', 'Google Antigravity'],
      ] as const) {
        const row = must(
          container.querySelector<HTMLElement>(`[data-setting-row="${id}"] .k-item`),
          `${id} card`,
        )

        const nameEl = must(row.querySelector<HTMLElement>('.k-row-title > .k-name'), `${id} name`)
        expect(nameEl.textContent).toBe(expectedName)
        const nameStyle = getComputedStyle(nameEl)
        expect(nameStyle.whiteSpace).toBe('normal')
        expect(nameStyle.textOverflow).not.toBe('ellipsis')
        expect(nameStyle.overflow).not.toBe('hidden')

        const noteEl = must(row.querySelector<HTMLElement>('.k-lines > small'), `${id} note`)
        expect(noteEl.hasAttribute('data-wrap')).toBe(true)
        const noteStyle = getComputedStyle(noteEl)
        expect(noteStyle.whiteSpace).toBe('normal')
        expect(noteStyle.textOverflow).not.toBe('ellipsis')
        expect(noteStyle.overflow).not.toBe('hidden')

        const rowStyle = getComputedStyle(row)
        expect(rowStyle.flexWrap).toBe('wrap')

        const endEl = must(row.querySelector<HTMLElement>(':scope > .k-end'), `${id} trailing end`)
        expect(getComputedStyle(endEl).marginLeft).toBe('auto')
      }
    })

    it('wraps Browser extension, Native Messaging, and detected browser descriptions without truncating titles', async () => {
      applyLanguage(locale)
      seedStores()
      useSettingsStore.setState({
        settings: {
          ...DEFAULT_SETTINGS,
          browser: { ...DEFAULT_SETTINGS.browser, defaultEngine: 'extension' },
        },
        loaded: true,
      })
      setExternalStatus({
        connected: false,
        browserName: null,
        browserVersion: null,
        port: null,
        portPath: null,
        error: null,
        detectedBrowsers: [
          {
            id: 'chrome',
            name: 'Google Chrome',
            installed: true,
            userDataDir: null,
            devToolsActivePortFound: false,
            supportsAutoConnect: true,
          },
        ],
        extensionConnected: false,
        extensionInstances: [],
        nativeHostRegistered: false,
        nativeHostBrowsers: [],
        nativeHostPath: null,
        ipcPath: null,
      })
      openSettings('browser')

      const { container } = render(
        <div className="ui-as kettu-settings">
          <SettingsContent />
        </div>,
      )
      await settle()

      const extRow = must(
        container.querySelector<HTMLElement>('[data-setting-row="external-connection"]'),
        'external-connection section',
      )

      const rows = [...extRow.querySelectorAll<HTMLElement>('.ui-sg-row')]
      expect(rows.length).toBeGreaterThanOrEqual(3)

      const downloadTitle = must(
        extRow.querySelector<HTMLElement>('.k-ext-row-title'),
        'extension title',
      )
      expect(getComputedStyle(downloadTitle).flexWrap).toBe('wrap')
      expect(downloadTitle.querySelector('.truncate')).toBeNull()

      const nativeHostTitle =
        locale === 'en'
          ? 'Native Messaging host not registered'
          : '尚未注册 Native Messaging 连接服务'
      expect(within(extRow).getByText(nativeHostTitle)).not.toBeNull()

      expect(extRow.querySelector('.k-ext-dot')).toBeNull()
      const browserStatusText =
        locale === 'en'
          ? 'Installed · Native Messaging not registered'
          : '已安装 · 尚未注册 Native Messaging'
      expect(within(extRow).getByText(browserStatusText)).not.toBeNull()

      for (const row of rows) {
        const noteEl = must(row.querySelector<HTMLElement>('.k-lines > small'), 'row note')
        expect(noteEl.hasAttribute('data-wrap')).toBe(true)
        const noteStyle = getComputedStyle(noteEl)
        expect(noteStyle.whiteSpace).toBe('normal')
        expect(noteStyle.textOverflow).not.toBe('ellipsis')
        expect(noteStyle.overflow).not.toBe('hidden')
      }
    })

    it('wraps connected Browser extension profile rows without truncating profile titles', async () => {
      applyLanguage(locale)
      seedStores()
      useSettingsStore.setState({
        settings: {
          ...DEFAULT_SETTINGS,
          browser: { ...DEFAULT_SETTINGS.browser, defaultEngine: 'extension' },
        },
        loaded: true,
      })
      setExternalStatus({
        connected: true,
        browserName: 'Google Chrome',
        browserVersion: '136.0',
        port: null,
        portPath: null,
        error: null,
        detectedBrowsers: [],
        extensionConnected: true,
        extensionInstances: [
          {
            instanceId: 'inst-1',
            profileName: 'Work Profile',
            browserId: 'chrome',
            browserName: 'Google Chrome',
            browserVersion: '136.0',
            extensionVersion: '0.1.0',
            extensionId: 'ext-1',
            activeTabs: 3,
            isDefault: true,
          },
        ],
        nativeHostRegistered: true,
        nativeHostBrowsers: ['Google Chrome'],
        nativeHostPath: '/tmp/host.json',
        ipcPath: null,
      })
      openSettings('browser')

      const { container } = render(
        <div className="ui-as kettu-settings">
          <SettingsContent />
        </div>,
      )
      await settle()

      const extRow = must(
        container.querySelector<HTMLElement>('[data-setting-row="external-connection"]'),
        'external-connection section',
      )

      const titles = [...extRow.querySelectorAll<HTMLElement>('.k-ext-row-title')]
      expect(titles.length).toBeGreaterThanOrEqual(2)
      for (const titleEl of titles) {
        expect(getComputedStyle(titleEl).flexWrap).toBe('wrap')
        expect(titleEl.querySelector('.truncate')).toBeNull()
      }

      expect(extRow.querySelector('.k-ext-dot')).toBeNull()
      const connectedStatusText =
        locale === 'en'
          ? 'Extension v0.1.0 connected · Native Messaging · 3 active tabs'
          : '扩展 v0.1.0 已连接 · Native Messaging · 3 个活跃标签'
      expect(within(extRow).getByText(connectedStatusText)).not.toBeNull()

      const notes = [...extRow.querySelectorAll<HTMLElement>('.k-lines > small')]
      expect(notes.length).toBeGreaterThanOrEqual(2)
      for (const noteEl of notes) {
        expect(noteEl.hasAttribute('data-wrap')).toBe(true)
        const noteStyle = getComputedStyle(noteEl)
        expect(noteStyle.whiteSpace).toBe('normal')
        expect(noteStyle.textOverflow).not.toBe('ellipsis')
        expect(noteStyle.overflow).not.toBe('hidden')
      }
    })
  },
)
