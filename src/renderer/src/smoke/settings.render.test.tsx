import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanLimit } from '@shared/agent-host'
import {
  CATALOG,
  presentRows,
  SETTINGS_SECTIONS,
  settingsPlace,
  type CatalogContext,
  type SettingId,
} from '@shared/settings-catalog'
import type { AgentId } from '@shared/thread'
import { PRODUCT_NAME, PRODUCT_NAME_ZH } from '@shared/yuyu/brand-text'
import * as features from '@shared/yuyu/features'
import { AgentPage } from '@renderer/features/settings/agent-page'
import { EnableGroup } from '@renderer/features/settings/agent-page-groups'
import { ProviderErrorAlert } from '@renderer/features/settings/providers/provider-alert'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { HostsNote } from '@renderer/features/settings/hosts-section'
import { openHostSettings } from '@renderer/features/settings/host-sections'
import { useClientParts, useSettingsSections } from '@renderer/features/settings/pages'
import { NO_USAGE, type UsageSummary } from '@shared/usage'
import { Activity } from '@renderer/features/usage/activity'
import {
  addDays,
  dayStarts,
  dayTotals,
  heatmapRange,
  type RangeChoice,
} from '@renderer/features/usage/model'
import UsagePage from '@renderer/features/usage/usage-page'
import { useAgentsStore } from '@renderer/stores/agents'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  HostScopeContext,
  hostScope,
  hostScopeOpened,
  LOCAL_SCOPE,
  useSettingsHostStore,
} from '@renderer/stores/host-scope'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { hostSettingsPart } from '@shared/remote/host-admin'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { useProjectsStore } from '@renderer/stores/projects'
import { useProjectSettings } from '@renderer/features/project-settings/project-settings-model'
import { receiveSshVault } from '@renderer/stores/ssh-vault'
import { setUsageView, type UsagePage as UsagePageData } from '@renderer/stores/usage'
import {
  openHarnessSettings,
  openSettings,
  openSettingsItem,
  openSettingsRow,
  useViewStore,
  type SettingsPart,
} from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

/** The ids of every Settings section, as the section list shows them. */
function SectionIds({ onIds }: { onIds: (ids: SettingsPart[]) => void }) {
  const groups = useSettingsSections(useClientParts())
  onIds(groups.flat().map((section) => section.id))
  return null
}

describe.each(['en', 'zh-CN'] as const)('Settings mounts every section (%s)', (locale) => {
  it('opens each of the 25 sections and legacy aliases without a crash', async () => {
    applyLanguage(locale)
    seedStores()

    let ids: SettingsPart[] = []
    const probe = render(<SectionIds onIds={(found) => (ids = found)} />)
    probe.unmount()
    expect(ids).toEqual([...SETTINGS_SECTIONS])
    expect(ids).toHaveLength(25)

    // Opened as the section list opens one, starting from the first so no earlier run's choice
    // carries over.
    openSettings(ids[0])

    const guard = mountGuard()
    try {
      render(<SettingsContent />, guard.rootOptions)
      for (const id of ids) {
        act(() => openSettings(id))
        await settle()
        guard.expectNoCrash(`Settings › ${id}`)
      }
      for (const [alias, expectedSection, expectedRow] of [
        ['usage', 'storage', 'from-computer'],
        [
          'migration',
          'storage',
          features.WORKBENCH_MIGRATION ? 'migration-orca' : 'migration-offline',
        ],
      ] as const) {
        act(() => openSettings(alias))
        await settle()
        guard.expectNoCrash(`Settings alias › ${alias}`)
        expect(useViewStore.getState().settings.section).toBe(expectedSection)
        expect(document.querySelector(`[data-setting-row="${expectedRow}"]`)).not.toBeNull()
      }
      act(() => openSettingsRow('workflows', null, 'workflow-auto'))
      await settle()
      guard.expectNoCrash('Settings › workflows › workflow-auto')
      expect(useViewStore.getState().settings.section).toBe('workflows')
      expect(document.querySelector('[data-setting-row="workflow-auto"]')).not.toBeNull()
      for (const sub of [
        'always-allow-sites',
        'always-allow-devices',
        'always-allow-apps',
        'blocked-apps',
        'always-allow-artifacts',
        'always-allow-project-config',
      ] as const) {
        act(() => openSettingsItem('permissions', sub))
        await settle()
        guard.expectNoCrash(`Settings › permissions › ${sub}`)
      }
      act(() => openSettingsRow('devtools', null, 'font-family'))
      await settle()
      expect(useViewStore.getState().settings.section).toBe('appearance')
      expect(document.querySelector('[data-setting-row="font-family"]')).not.toBeNull()
      expect(document.querySelectorAll('[data-font-preview-role]')).toHaveLength(4)
      act(() => openSettingsRow('hosts', null, 'relay-nodes'))
      await settle()
      expect(useViewStore.getState().settings.section).toBe('remote')
      act(() => openSettingsRow('browser', null, 'remembered-sites'))
      await settle()
      expect(useViewStore.getState().settings.section).toBe('permissions')
      expect(useViewStore.getState().settings.item).toBe('always-allow-sites')
      for (const sub of ['audit'] as const) {
        act(() => openSettingsItem('ssh-servers', sub))
        await settle()
        guard.expectNoCrash(`Settings › ssh-servers › ${sub}`)
      }
    } finally {
      guard.restore()
    }
  })
})

describe.each(['en', 'zh-CN'] as const)('SSH servers opens its Add dialog (%s)', (locale) => {
  it('opens Add server without a crash', async () => {
    applyLanguage(locale)
    seedStores()
    receiveSshVault(null, { enabled: true, servers: [], credentials: [], plainTextSecrets: false })
    openSettings('ssh-servers')

    const guard = mountGuard()
    try {
      const view = render(<SettingsContent />, guard.rootOptions)
      await settle()
      const trigger = view.baseElement.querySelector('[data-ssh-add-trigger]')
      expect(trigger).not.toBeNull()
      act(() => {
        fireEvent.click(trigger!)
      })
      await settle()
      expect(view.baseElement.querySelector('[data-ssh-add-dialog]')).not.toBeNull()
      guard.expectNoCrash('Settings › SSH servers › Add server')
    } finally {
      guard.restore()
    }
  })
})

describe.each(['en', 'zh-CN'] as const)(
  'Settings pages with select-or-type number fields (%s)',
  (locale) => {
    it('opens Appearance, Agents, Workflows, and Developer tools and toggles their number-field menus without crashing', async () => {
      applyLanguage(locale)
      seedStores()
      openSettings('appearance')

      const guard = mountGuard()
      try {
        const view = render(<SettingsContent />, guard.rootOptions)
        const expectedBySection = [
          ['appearance', ['ui-size', 'zoom', 'text-size', 'code-size', 'terminal-size']],
          [
            'agents',
            ['started-working', 'started-reports', 'started-unarchived', 'routine-pause-percent'],
          ],
          ['workflows', ['workflow-steps']],
          ['bots', ['bots-max-concurrent']],
          ['devtools', ['autofix-max-failures']],
        ] as const

        for (const [section, fieldIds] of expectedBySection) {
          act(() => openSettings(section))
          await settle()
          guard.expectNoCrash(`Settings › ${section}`)
          for (const fieldId of fieldIds) {
            const root = view.baseElement.querySelector(`[data-number-field="${fieldId}"]`)
            expect(root, `${section} › ${fieldId}`).not.toBeNull()
            const toggle = root!.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')
            expect(toggle, `${section} › ${fieldId} chevron`).not.toBeNull()
            act(() => {
              fireEvent.click(toggle!)
            })
            await settle()
            const options = view.baseElement.querySelectorAll('[role="listbox"] [role="option"]')
            expect(options.length, `${section} › ${fieldId} options`).toBeGreaterThan(0)
            expect(options.length, `${section} › ${fieldId} max 10 presets`).toBeLessThanOrEqual(10)
            act(() => {
              fireEvent.click(toggle!)
            })
            await settle()
            guard.expectNoCrash(`Settings › ${section} › ${fieldId}`)
          }
        }
      } finally {
        guard.restore()
      }
    })
  },
)

/** Catalog rows the seeded computer does not list, since each waits for a state it is not in. */
const CONDITIONAL_ROWS: ReadonlySet<SettingId> = new Set<SettingId>([
  'general.auto-expand-depth',
  'general.marketplace-catalog',
  'conversation.restore-attachments-on-cancel',
  'appearance.sidebar-remoteDesktop',
  'appearance.sidebar-plugin-pages',
  'appearance.toolbar-plugin-buttons',
  'account.plan',
  'appearance.effort-translated',
  'account.devices',
  'account.storage',
  'account.points',
  'account.subscription',
  'hosts.auto-update-ssh-daemons',
  'hosts.relay-nodes',
  'browser.external-connection',
  'browser.isolate-tabs',
  'browser.auto-close-tabs',
  'browser.idle-detach',
  'browser.remembered-sites',
  'computer-use.allow-remote-agent-automation',
  'computer-use.pause-on-use',
  'computer-use.stop-shortcut',
  'memory.entries',
  'sharing.kettu-storage',
  'sharing.cloudflare',
  'advanced.scratch-session-subdirs',
  // Name a whole list, whose rows are its items.
  'agents.agents',
  'harnesses.installed',
  'providers.discovered',
])

/** Sync and remote access list most of their rows only once they are on. */
const isConditional = (id: SettingId): boolean =>
  CONDITIONAL_ROWS.has(id) || id.startsWith('sync.') || id.startsWith('remote.')

/** Every row each section holds, those only search finds included. */
function SectionRows({ onRows }: { onRows: (rows: Set<string>) => void }) {
  const sections = useSettingsSections(useClientParts()).flat()
  onRows(new Set(sections.flatMap((s) => s.rows.map((row) => `${s.id}/${row.id}`))))
  return null
}

const SOURCES = import.meta.glob<string>('../{app,components,features,stores}/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
})
const ROW_LINK =
  /open(?:Host)?SettingsRow\(\s*(?:[\w.]+,\s*)?'([\w-]+)',\s*null,\s*'([\w-]+)',?\s*\)/g

describe('Settings links', () => {
  it('point the catalog and every fixed link at a row its section has', () => {
    seedStores()
    let rows = new Set<string>()
    render(<SectionRows onRows={(found) => (rows = found)} />).unmount()

    const at = (section: string, row: string) =>
      `${settingsPlace(section as SettingsPart, null).section}/${row}`
    const ctx: CatalogContext = {
      platform: 'darwin',
      desktop: true,
      cloud: true,
      agents: [],
      harnesses: [],
      modes: {},
      plugins: [],
    }
    const lost = presentRows(ctx)
      .filter(({ id }) => !isConditional(id))
      .filter(({ id }) => !rows.has(at(CATALOG[id].section, CATALOG[id].row)))
      .map(({ id }) => id)
    expect(lost).toEqual([])

    const known = new Set([
      ...rows,
      ...(Object.keys(CATALOG) as SettingId[])
        .filter(isConditional)
        .map((id) => at(CATALOG[id].section, CATALOG[id].row)),
      // Drawn by the relay's card, once there are two relays to choose from.
      'remote/webhook-relay',
    ])
    const links = Object.entries(SOURCES).flatMap(([file, source]) =>
      [...source.matchAll(ROW_LINK)].map((match) => ({ file, target: at(match[1]!, match[2]!) })),
    )
    expect(links.length).toBeGreaterThan(10)
    expect(links.filter(({ target }) => !known.has(target))).toEqual([])
  })

  it('shows the auto-close switch only for external browser engines', async () => {
    seedStores()
    const { settings } = useSettingsStore.getState()
    const { row } = CATALOG['browser.auto-close-tabs']
    openSettings('browser')
    const view = render(<SettingsContent />)
    try {
      for (const defaultEngine of ['extension', 'autoconnect', 'builtin'] as const) {
        const browser = {
          ...settings.browser,
          defaultEngine,
          autoCloseTabs: defaultEngine === 'extension',
        }
        act(() => useSettingsStore.setState({ settings: { ...settings, browser } }))
        await settle()
        const field = view.baseElement.querySelector(`[data-setting-row="${row}"]`)
        if (defaultEngine === 'builtin') expect(field).toBeNull()
        else {
          const toggle = field?.querySelector('[role="switch"]')
          expect(toggle?.getAttribute('aria-checked')).toBe(String(browser.autoCloseTabs))
        }
      }
    } finally {
      view.unmount()
      useSettingsStore.setState({ settings })
    }
  })

  it('takes former places of moved rows to where they are now', async () => {
    seedStores()
    openSettings('general')
    const guard = mountGuard()
    try {
      render(<SettingsContent />, guard.rootOptions)
      for (const [from, row, section, item, shown] of [
        ['browser', 'proxy', 'advanced', null, 'browser-proxy'],
        ['workflows', 'bots-manage', 'bots', null, 'bots-manage'],
        ['workflows', 'bots-max-concurrent', 'bots', null, 'bots-max-concurrent'],
        [
          'workflows',
          'auto-archive-finished-bot-work',
          'bots',
          null,
          'auto-archive-finished-bot-work',
        ],
        ['workflows', 'workflow-custom-models', 'agents', 'codex', 'workflow-custom-models'],
        ['agents', 'workflow-custom-models', 'agents', 'codex', 'workflow-custom-models'],
        ['computer-use', 'no-allowed-apps', 'permissions', null, 'always-allow-apps'],
        ['permissions', 'page-permissions', 'permissions', null, 'always-allow-artifacts'],
      ] as const) {
        act(() => openSettingsRow(from, null, row))
        await settle()
        guard.expectNoCrash(`Settings link › ${from} › ${row}`)
        expect(useViewStore.getState().settings).toMatchObject({ section, item })
        expect(document.querySelector(`[data-setting-row="${shown}"]`), row).not.toBeNull()
      }
    } finally {
      guard.restore()
    }
  })

  /** Clicks the words the catalog marks as a note's link, which have to be the button's own. */
  const follow = async (ns: string, note: string) => {
    const text = i18n.getResource(i18n.language, ns, note) as string
    const words = /<(\w+)>(.+?)<\/\1>/.exec(text)![2]!
    fireEvent.click(screen.getByText(words, { selector: 'button' }))
    await settle()
  }

  it.each(['en', 'zh-CN'] as const)('open from the words of each note (%s)', async (locale) => {
    applyLanguage(locale)
    seedStores()
    const { settings } = useSettingsStore.getState()
    const system = { mode: 'environment' } as const
    const off = { mode: 'off' } as const
    const url = 'http://127.0.0.1:8899'
    const custom = { mode: 'custom', url, noProxy: '', applyToBrowser: true } as const
    const follows = { mode: 'follow' } as const
    const direct = { mode: 'direct' } as const
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    const guard = mountGuard()
    try {
      render(<SettingsContent />, guard.rootOptions)
      for (const [note, proxy, browser, row] of [
        ['advanced.proxy.browserFollowNote', system, follows, 'browser-proxy'],
        ['advanced.proxy.browserOverriddenDirectNote', system, direct, 'browser-proxy'],
        ['advanced.proxy.browserOverriddenCustomNote', system, custom, 'browser-proxy'],
        ['advanced.proxy.applyToBrowser.description', custom, follows, 'browser-proxy'],
        ['advanced.proxy.applyToBrowser.overriddenDirect', custom, direct, 'browser-proxy'],
        ['advanced.proxy.applyToBrowser.overriddenCustom', custom, custom, 'browser-proxy'],
        ['browser.proxy.followSystemNote', system, follows, 'proxy'],
        ['browser.proxy.followGlobalCustomNote', custom, follows, 'proxy'],
        ['advanced.proxy.offBrowserNote', off, follows, 'browser-proxy'],
        ['advanced.proxy.browserOverriddenDirectNote', off, direct, 'browser-proxy'],
        ['advanced.proxy.browserOverriddenCustomNote', off, custom, 'browser-proxy'],
        ['browser.proxy.followOffNote', off, follows, 'proxy'],
        ['agents.proxy.followEnvironmentNote', system, follows, 'proxy'],
        ['agents.proxy.followOffNote', off, follows, 'proxy'],
        ['agents.proxy.followGlobalCustomNote', custom, follows, 'proxy'],
      ] as const) {
        act(() => {
          useSettingsStore.setState({
            settings: { ...settings, proxy, browser: { ...settings.browser, proxy: browser } },
          })
          if (note.startsWith('agents.')) openSettingsItem('agents', 'codex')
          else openSettings('advanced')
        })
        await settle()
        scrolled.mockClear()
        await follow('settings', note)
        guard.expectNoCrash(`Settings link › ${note}`)
        const { section, item } = useViewStore.getState().settings
        const shown = scrolled.mock.contexts.map((el) => (el as HTMLElement).dataset.settingRow)
        expect([section, item, ...shown.filter(Boolean)], note).toEqual(['advanced', null, row])
      }
      act(() => openSettings('hosts'))
      await settle()
      await follow('settings', 'hosts.note')
      guard.expectNoCrash('Settings link › hosts.note')
      expect(useViewStore.getState().settings.section).toBe('remote')
    } finally {
      useSettingsStore.setState({ settings })
      scrolled.mockRestore()
      guard.restore()
    }
  })

  it.each(['en', 'zh-CN'] as const)('open an agent from its quota card (%s)', async (locale) => {
    applyLanguage(locale)
    seedStores()
    const id = 'codex' as AgentId
    const limits: PlanLimit[] = [
      {
        window: 'five_hour',
        label: '5-hour',
        usedPercent: 42,
        resetsAt: null,
        state: 'ok',
        observedAt: 1,
      },
    ]
    const limitsError = 'getaddrinfo ENOTFOUND api.example.com'
    // One that is not ready is not read again, so its card keeps the error.
    useAgentsStore.setState(({ byId }) => ({
      byId: { ...byId, [id]: { ...byId[id]!, state: 'starting', limits, limitsError } },
    }))
    setUsageView('quota')
    const guard = mountGuard()
    try {
      render(<UsagePage />, guard.rootOptions)
      await settle()
      guard.expectNoCrash('Usage › quota')
      await follow('usage', 'quota.failure.proxyHint')
      const { section, item, row } = useViewStore.getState().settings
      expect([section, item, row]).toEqual(['agents', id, 'proxy'])
    } finally {
      setUsageView('usage')
      guard.restore()
    }
  })

  it('only offers device key recovery for this computer', () => {
    applyLanguage('en')
    seedStores()
    const original = window.kettu.hosts
    const setDeviceKeyView = vi.fn(async () => {})
    const status = useHostsStore.getState().status!
    useHostsStore.setState({ status: { ...status, keyFailed: true, keyResettable: true } })
    useSettingsHostStore.setState({ hostId: null })
    Object.defineProperty(window.kettu, 'hosts', {
      value: {
        ...original,
        setDeviceKeyView,
        retryDeviceKey: vi.fn(),
        answerDeviceKeyReset: vi.fn(),
      },
      configurable: true,
    })
    try {
      const view = render(<HostsNote />)
      const actions = () =>
        view.queryAllByRole('button', { name: /^(Retry|Reset connection key…)$/ })
      expect(actions()).toHaveLength(2)
      expect(setDeviceKeyView).toHaveBeenLastCalledWith(true)
      act(() => useSettingsHostStore.setState({ hostId: 'studio' }))
      expect(actions()).toHaveLength(0)
      expect(setDeviceKeyView).toHaveBeenLastCalledWith(false)
    } finally {
      Object.defineProperty(window.kettu, 'hosts', { value: original, configurable: true })
      useSettingsHostStore.setState({ hostId: null })
      useHostsStore.setState({ status })
    }
  })

  it('shows the restart action in Advanced on this computer, finds it by search, and hides it for another computer', async () => {
    applyLanguage('en')
    seedStores()
    useSettingsHostStore.setState({ hostId: null })
    const restartSpy = vi.fn(async () => {})
    const originalApp = window.kettu.app
    Object.defineProperty(window.kettu, 'app', {
      value: new Proxy(originalApp, {
        get(target, key) {
          if (key === 'restart') return restartSpy
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })
    openSettings('advanced')

    const guard = mountGuard()
    try {
      const view = render(<SettingsContent />, guard.rootOptions)
      await settle()
      const row = view.baseElement.querySelector('[data-setting-row="restart"]')
      expect(row).not.toBeNull()
      const button = row!.querySelector('button')
      expect(button).not.toBeNull()
      act(() => {
        fireEvent.click(button!)
      })
      await settle()
      expect(restartSpy).toHaveBeenCalledTimes(1)

      // Searching finds the restart action in both English and Chinese.
      const search = view.baseElement.querySelector<HTMLInputElement>(
        '.kettu-settings__search input',
      )
      expect(search).not.toBeNull()
      act(() => {
        fireEvent.change(search!, { target: { value: 'restart' } })
      })
      await settle()
      expect(view.baseElement.textContent).toContain(`Restart ${PRODUCT_NAME}`)

      applyLanguage('zh-CN')
      act(() => {
        fireEvent.change(search!, { target: { value: '重启' } })
      })
      await settle()
      expect(view.baseElement.textContent).toContain(`重启${PRODUCT_NAME_ZH}`)

      // Viewing another computer's settings hides the restart action (in both page and search).
      act(() => {
        fireEvent.change(search!, { target: { value: '' } })
        useSettingsHostStore.setState({ hostId: 'studio' })
        openSettings('advanced')
      })
      await settle()
      expect(view.baseElement.querySelector('[data-setting-row="restart"]')).toBeNull()
      act(() => {
        fireEvent.change(search!, { target: { value: '重启' } })
      })
      await settle()
      expect(view.baseElement.textContent).not.toContain(`重启${PRODUCT_NAME_ZH}`)
    } finally {
      Object.defineProperty(window.kettu, 'app', {
        value: originalApp,
        configurable: true,
      })
      useSettingsHostStore.setState({ hostId: null })
      guard.restore()
    }
  })

  it('scopes Conversation host settings and thinking translation agents to the selected remote host (#11494)', async () => {
    applyLanguage('en')
    seedStores()
    const studioHostId = 'studio'
    const remotePart = {
      ...hostSettingsPart(DEFAULT_SETTINGS),
      general: {
        ...hostSettingsPart(DEFAULT_SETTINGS).general,
        sessionTitles: false,
      },
    }
    const remotePatches: unknown[] = []
    const originalAgents = window.kettu.agents
    const originalHosts = window.kettu.hosts
    const agentsProxy = new Proxy(originalAgents, {
      get(target, key) {
        if (key === 'request') {
          return async (method: string) => {
            if (method === 'agents.lightAgents') return { agents: [] }
            return new Promise(() => {})
          }
        }
        return Reflect.get(target, key)
      },
    })
    const hostsProxy = new Proxy(originalHosts, {
      get(target, key) {
        if (key === 'request') {
          return async (hostId: string, method: string, params?: Record<string, unknown>) => {
            if (hostId !== studioHostId) return new Promise(() => {})
            if (method === 'settings.get') return remotePart
            if (method === 'settings.update') {
              remotePatches.push(params?.patch)
              return {
                ...remotePart,
                general: {
                  ...remotePart.general,
                  ...((params?.patch as { general?: Record<string, unknown> } | undefined)
                    ?.general ?? {}),
                },
              }
            }
            if (method === 'agents.lightAgents') {
              return { agents: [{ agentId: 'opencode', name: 'OpenCode' }] }
            }
            if (method === 'host.info')
              return { version: '0.1.109', sharing: false, updates: false }
            return new Promise(() => {})
          }
        }
        return Reflect.get(target, key)
      },
    })
    Object.defineProperty(window.kettu, 'agents', { value: agentsProxy, configurable: true })
    Object.defineProperty(window.kettu, 'hosts', { value: hostsProxy, configurable: true })

    useAgentOptionsStore.setState({
      hosts: {
        [studioHostId]: {
          opencode: {
            agentId: 'opencode',
            config: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                value: 'gpt-5-mini',
                choices: [{ value: 'gpt-5-mini', name: 'GPT-5 mini' }],
              },
            ],
            remembered: {},
            levels: {},
            pinned: [],
            observedAt: 1,
          },
        },
      },
    })
    useAgentProvidersStore.setState({
      byHost: {
        [studioHostId]: { providers: [], configs: {}, loaded: true, loading: false },
      },
    })

    // Pre-populate studio scope settings as loaded with sessionTitles=false so localize-upstream-titles reflects studio.
    const studioScope = hostScope(studioHostId)
    studioScope.useSettingsStore.setState((s) => ({
      ...s,
      loaded: true,
      error: null,
      settings: {
        ...s.settings,
        general: { ...s.settings.general, sessionTitles: false },
      },
    }))

    openSettings('conversation')
    openHostSettings(studioHostId)

    const guard = mountGuard()
    try {
      const view = render(<SettingsContent />, guard.rootOptions)
      await settle()

      // Switching HostPicker while on Conversation must stay on Conversation.
      expect(useViewStore.getState().settings.section).toBe('conversation')
      expect(useSettingsHostStore.getState().hostId).toBe(studioHostId)
      expect(view.baseElement.textContent).toContain('apply to Studio')

      // Thinking translation model dropdown loads remote host lightAgents (OpenCode), not local [].
      const translationTrigger = view.baseElement.querySelector<HTMLButtonElement>(
        '[data-setting-row="thinking-translation-model"] button[aria-haspopup="menu"]',
      )
      expect(translationTrigger).not.toBeNull()
      act(() => {
        fireEvent.click(translationTrigger!)
      })
      await settle()
      expect(view.baseElement.textContent).toContain('OpenCode')

      // Auto-translate thoughts must NOT report "No agent can translate thinking" when studio has OpenCode.
      const autoTranslateRow = view.baseElement.querySelector(
        '[data-setting-row="auto-translate-thoughts"]',
      )
      expect(autoTranslateRow).not.toBeNull()
      expect(autoTranslateRow!.textContent).not.toContain('No agent can translate thinking')

      // Localize upstream titles switch reflects studio's sessionTitles=false (disabled).
      const localizeSwitch = view.baseElement.querySelector<HTMLButtonElement>(
        '[data-setting-row="localize-upstream-titles"] [role="switch"]',
      )
      expect(localizeSwitch?.disabled).toBe(true)

      // Toggling prompt-suggestions updates studio (remote), not only local.
      const promptSuggestionsSwitch = view.baseElement.querySelector<HTMLButtonElement>(
        '[data-setting-row="prompt-suggestions"] [role="switch"]',
      )
      expect(promptSuggestionsSwitch).not.toBeNull()
      act(() => {
        fireEvent.click(promptSuggestionsSwitch!)
      })
      await settle()
      expect(remotePatches).toContainEqual({ general: { promptSuggestions: false } })

      guard.expectNoCrash('Settings › Conversation on remote host')
    } finally {
      Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
      Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
      useSettingsHostStore.setState({ hostId: null })
      guard.restore()
    }
  })

  it('indexes the per-project Bots current-branch pointer in Settings search and opens Project settings > Worktrees (#12668)', async () => {
    seedStores()
    useSettingsHostStore.setState({ hostId: null })
    useProjectSettings.setState({ shown: null })
    useProjectsStore.setState({
      projects: [
        {
          path: '/work/demo',
          name: 'demo',
          missing: false,
          lastOpenedAt: 1,
          repositories: [{ path: '/work/demo', name: 'demo', source: 'root', git: true }],
        },
      ],
    })
    useViewStore.setState({ projectPath: '/work/demo' })
    openSettings('general')

    const guard = mountGuard()
    try {
      applyLanguage('en')
      const view = render(<SettingsContent />, guard.rootOptions)
      await settle()
      const search = view.baseElement.querySelector<HTMLInputElement>(
        '.kettu-settings__search input',
      )
      expect(search).not.toBeNull()

      for (const query of ['current branch', 'worktree', 'project worktree', 'bot']) {
        act(() => {
          fireEvent.change(search!, { target: { value: query } })
        })
        await settle()
        const names = [...view.baseElement.querySelectorAll('.k-result b')].map(
          (el) => el.textContent,
        )
        expect(names, `en query "${query}"`).toContain('Let Bots work on the current branch')
      }

      applyLanguage('zh-CN')
      for (const query of ['当前分支', 'worktree', '项目工作树', 'Bot']) {
        act(() => {
          fireEvent.change(search!, { target: { value: query } })
        })
        await settle()
        const names = [...view.baseElement.querySelectorAll('.k-result b')].map(
          (el) => el.textContent,
        )
        expect(names, `zh-CN query "${query}"`).toContain('允许 Bot 直接改当前分支')
      }

      // Clicking the search result jumps to Developer tools › Worktrees where the pointer opens Project settings › Worktrees.
      const matchButton = [
        ...view.baseElement.querySelectorAll<HTMLButtonElement>('.k-result'),
      ].find((btn) => btn.textContent?.includes('允许 Bot 直接改当前分支'))
      expect(matchButton).not.toBeNull()
      act(() => {
        fireEvent.click(matchButton!)
      })
      await settle()
      expect(useViewStore.getState().settings.section).toBe('devtools')
      const row = view.baseElement.querySelector('[data-setting-row="bots-on-current-branch"]')
      expect(row).not.toBeNull()
      const openBtn = row!.querySelector('button')
      expect(openBtn).not.toBeNull()
      act(() => {
        fireEvent.click(openBtn!)
      })
      await settle()
      expect(useViewStore.getState().settings.open).toBe(false)
      expect(useProjectSettings.getState().shown).toEqual({ path: '/work/demo', page: 'worktrees' })
      guard.expectNoCrash('Settings › search › bots-on-current-branch')
    } finally {
      useProjectSettings.setState({ shown: null })
      guard.restore()
    }
  })

  it.each(['en', 'zh-CN'] as const)(
    'mounts Settings › Harnesses and agent marks for Doubao CLI and GitLab Duo (%s)',
    async (locale) => {
      applyLanguage(locale)
      seedStores()
      const base = useAgentsStore.getState().byId['claude-code']!
      const doubao = {
        ...base,
        id: 'doubao' as const,
        harnessId: 'doubao' as const,
        harnessName: 'Doubao CLI',
        name: 'Doubao CLI',
        launchCommand: 'doubao acp serve',
        state: 'not-installed' as const,
      }
      const gitlabDuo = {
        ...base,
        id: 'gitlab-duo' as const,
        harnessId: 'gitlab-duo' as const,
        harnessName: 'GitLab Duo',
        name: 'GitLab Duo',
        launchCommand: 'duo acp',
        state: 'not-installed' as const,
      }
      useAgentsStore.setState((s) => ({
        byId: { ...s.byId, doubao, 'gitlab-duo': gitlabDuo },
        order: [...s.order, 'doubao', 'gitlab-duo'],
      }))
      openSettings('harnesses')

      const guard = mountGuard()
      try {
        render(
          <>
            <AgentMark agent="doubao" size={16} />
            <AgentMark agent="doubao" size={16} mono />
            <AgentMark agent="gitlab-duo" size={16} />
            <AgentMark agent="gitlab-duo" size={16} mono />
            <SettingsContent />
          </>,
          guard.rootOptions,
        )
        await settle()
        guard.expectNoCrash(`Settings › harnesses (${locale})`)
        for (const id of ['doubao', 'gitlab-duo'] as const) {
          act(() => openSettingsItem('harnesses', id))
          await settle()
          guard.expectNoCrash(`Settings › harnesses › ${id} (${locale})`)
        }
      } finally {
        guard.restore()
      }
    },
  )

  it('hides editable Reply Cards control on an older computer (0.2.17) and keeps it working on local and 0.2.18', async () => {
    applyLanguage('en')
    seedStores()
    const studioHostId = 'studio'
    let remoteVersion: string | undefined = '0.2.17'
    const remotePart = hostSettingsPart(DEFAULT_SETTINGS)
    const remotePatches: unknown[] = []
    const localPatches: unknown[] = []
    const originalAgents = window.kettu.agents
    const originalHosts = window.kettu.hosts
    const { update: originalUpdate } = useSettingsStore.getState()

    Object.defineProperty(window.kettu, 'agents', {
      value: new Proxy(originalAgents, {
        get(target, key) {
          if (key === 'request') {
            return async (method: string) => {
              if (method === 'agents.lightAgents') return { agents: [] }
              return new Promise(() => {})
            }
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })
    Object.defineProperty(window.kettu, 'hosts', {
      value: new Proxy(originalHosts, {
        get(target, key) {
          if (key === 'request') {
            return async (hostId: string, method: string, params?: Record<string, unknown>) => {
              if (hostId !== studioHostId) return new Promise(() => {})
              if (method === 'settings.get') return remotePart
              if (method === 'settings.update') {
                remotePatches.push(params?.patch)
                return {
                  ...remotePart,
                  general: {
                    ...remotePart.general,
                    ...((params?.patch as { general?: Record<string, unknown> } | undefined)
                      ?.general ?? {}),
                  },
                }
              }
              if (method === 'agents.lightAgents') return { agents: [] }
              if (method === 'host.info') {
                return { version: remoteVersion, sharing: false, updates: false }
              }
              return new Promise(() => {})
            }
          }
          return Reflect.get(target, key)
        },
      }),
      configurable: true,
    })

    const setStudioVersion = (version: string | undefined) => {
      remoteVersion = version
      const status = useHostsStore.getState().status!
      useHostsStore.setState({
        status: {
          ...status,
          hosts: (status.hosts ?? []).map((h) =>
            h.id === studioHostId ? { ...h, version: version ?? '' } : h,
          ),
        },
      })
      const scope = hostScope(studioHostId)
      hostScopeOpened(studioHostId)
      scope.useSettingsStore.setState((s) => ({
        ...s,
        loaded: true,
        error: null,
        settings: { ...DEFAULT_SETTINGS },
      }))
    }

    useSettingsStore.setState({
      update: async (patch) => {
        localPatches.push(patch)
      },
    })

    const guard = mountGuard()
    try {
      // 1. Older remote host (0.2.17): no editable segmented control, shows older-host notice.
      setStudioVersion('0.2.17')
      openSettings('conversation')
      openHostSettings(studioHostId)
      const view = render(<SettingsContent />, guard.rootOptions)
      await settle()

      const replyCardOff = i18n.t('settings:conversation.replyCards.off')
      const hasReplyCardButtons = (row: Element | null) =>
        [...(row?.querySelectorAll('button') ?? [])].some((b) =>
          b.textContent?.includes(replyCardOff),
        )

      const olderRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
      expect(olderRow).not.toBeNull()
      expect(olderRow!.querySelector('[data-older-host]')?.textContent).toContain(
        i18n.t('common:errors.hostTooOld', { host: 'Studio' }),
      )
      expect(hasReplyCardButtons(olderRow)).toBe(false)
      expect(remotePatches).toEqual([])

      // 2. Local desktop: segmented control renders and applies changes.
      act(() => openHostSettings(null))
      await settle()
      const localRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
      expect(localRow).not.toBeNull()
      expect(localRow!.querySelector('[data-older-host]')).toBeNull()
      const localOff = [...localRow!.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(i18n.t('settings:conversation.replyCards.off')),
      )
      expect(localOff).not.toBeUndefined()
      act(() => {
        fireEvent.click(localOff!)
      })
      await settle()
      expect(localPatches).toContainEqual({ general: { replyCards: 'off' } })

      // 3. Newer remote host (0.2.18): segmented control renders and sends remote settings.update.
      act(() => {
        setStudioVersion('0.2.18')
        openHostSettings(studioHostId)
      })
      await settle()
      const newerRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
      expect(newerRow).not.toBeNull()
      expect(newerRow!.querySelector('[data-older-host]')).toBeNull()
      const newerOff = [...newerRow!.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(i18n.t('settings:conversation.replyCards.off')),
      )
      expect(newerOff).not.toBeUndefined()
      act(() => {
        fireEvent.click(newerOff!)
      })
      await settle()
      expect(remotePatches).toContainEqual({ general: { replyCards: 'off' } })

      // 4. Unknown version and dev 0.0.0 keep Reply Cards editable (never misclassified as old).
      for (const flexVersion of [undefined, '0.0.0'] as const) {
        act(() => {
          setStudioVersion(flexVersion)
        })
        await settle()
        const flexRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
        expect(flexRow).not.toBeNull()
        expect(flexRow!.querySelector('[data-older-host]')).toBeNull()
        expect(hasReplyCardButtons(flexRow)).toBe(true)
      }

      // 5. Cold start (status: null) with kept 0.2.17 hides editable control on frame 1.
      const prevStatus = useHostsStore.getState().status
      act(() => {
        remoteVersion = undefined
        useHostsStore.setState({
          status: null,
          kept: [
            {
              id: studioHostId,
              name: 'Studio',
              platform: 'linux',
              version: '0.2.17',
              connection: { state: 'online', peer: true },
              lastOnlineAt: 1,
            },
          ],
        })
        hostScopeOpened(studioHostId)
      })
      await settle()
      const keptRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
      expect(keptRow).not.toBeNull()
      expect(keptRow!.querySelector('[data-older-host]')?.textContent).toContain(
        i18n.t('common:errors.hostTooOld', { host: 'Studio' }),
      )
      expect(hasReplyCardButtons(keptRow)).toBe(false)

      // Cold start (status: null) with empty kept keeps Reply Cards editable.
      act(() => {
        useHostsStore.setState({ status: null, kept: [] })
      })
      await settle()
      const unknownColdRow = view.baseElement.querySelector('[data-setting-row="reply-cards"]')
      expect(unknownColdRow!.querySelector('[data-older-host]')).toBeNull()
      expect(hasReplyCardButtons(unknownColdRow)).toBe(true)

      act(() => {
        useHostsStore.setState({ status: prevStatus, kept: [] })
      })

      guard.expectNoCrash('Settings › Conversation › Reply cards older-host gating')
    } finally {
      Object.defineProperty(window.kettu, 'agents', { value: originalAgents, configurable: true })
      Object.defineProperty(window.kettu, 'hosts', { value: originalHosts, configurable: true })
      useSettingsStore.setState({ update: originalUpdate })
      useSettingsHostStore.setState({ hostId: null })
      guard.restore()
    }
  })
})

it('targets only the account whose switch was changed', async () => {
  seedStores()
  const { settings, update } = useSettingsStore.getState()
  const save = vi.fn().mockResolvedValue(undefined)
  useSettingsStore.setState({
    settings: { ...settings, disabledAgents: ['codex', 'opencode'] },
    update: save,
  })
  try {
    const status = useAgentsStore.getState().byId.opencode!
    render(<EnableGroup status={status} compact />)
    fireEvent.click(screen.getByRole('switch'))
    await settle()
    expect(save).toHaveBeenCalledWith({ disabledAgents: ['codex'], disabledAgentIds: ['opencode'] })
  } finally {
    useSettingsStore.setState({ settings, update })
  }
})

describe('Agent subscription details', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps back and rename available while the selected computer reconnects', async () => {
    vi.spyOn(features, 'SUBSCRIPTION_ACCOUNTS', 'get').mockReturnValue(true)
    seedStores()
    const status = useHostsStore.getState().status!
    useHostsStore.setState({
      status: { ...status, hosts: [{ ...status.hosts![0]!, connection: { state: 'connecting' } }] },
    })
    useAgentsStore.setState(({ byId }) => ({
      byId: {
        ...byId,
        codex: {
          ...byId.codex!,
          account: { kind: 'account', label: 'Pro', email: null },
          subscription: { renews: false },
        },
      },
    }))
    const { container } = render(
      <HostScopeContext.Provider value={{ ...LOCAL_SCOPE, hostId: 'studio' }}>
        <AgentPage agentId="codex" />
      </HostScopeContext.Provider>,
    )
    await settle()
    expect(container.querySelector<HTMLButtonElement>('.k-detail-calendar')?.disabled).toBe(true)
    for (const selector of ['.k-back', '.k-title-edit button']) {
      const button = container.querySelector<HTMLButtonElement>(selector)!
      expect(button.disabled).toBe(false)
      expect.soft(button.closest('[inert]') === null, selector).toBe(true)
    }
  })

  it('omits the date and email hint for an API key alone', async () => {
    vi.spyOn(features, 'SUBSCRIPTION_ACCOUNTS', 'get').mockReturnValue(true)
    seedStores()
    useAgentsStore.setState(({ byId }) => ({
      byId: {
        ...byId,
        codex: {
          ...byId.codex!,
          account: { kind: 'api_key', label: 'API Key', email: null },
          apiKey: { set: true, providers: false },
        },
      },
    }))
    const { container } = render(<AgentPage agentId="codex" />)
    await settle()
    expect(container.querySelector('.k-detail-page')?.textContent).toContain('API Key')
    expect(screen.queryByText(i18n.t('agents:detail.private'))).toBeNull()
  })

  it('shows full HTTP status in generic provider alerts over masked stubs', async () => {
    const view = render(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={500}
        rawMessage="HTTP *00"
        providerName="Relay"
      />,
    )
    await settle()
    const body = view.container.querySelector('.k-alert__body')?.textContent ?? ''
    expect(body).toContain('500')
    expect(body).not.toContain('*00')
    expect(view.container.querySelector('.kmp-alert__raw')).toBeNull()

    view.rerender(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={500}
        rawMessage="Upstream rejected *"
        providerName="Relay"
      />,
    )
    await settle()
    const withDetail = view.container.querySelector('.k-alert__body')?.textContent ?? ''
    expect(withDetail).toContain('500')
    expect(withDetail).toContain('Upstream rejected *')
  })

  it('keeps full diagnostic fields from 500 JSON error bodies in generic provider alerts', async () => {
    const raw = '{"message":"HTTP 500","detail":"Route disabled","request_id":"R42"}'
    const view = render(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={500}
        rawMessage={raw}
        providerName="Relay"
      />,
    )
    await settle()
    const rawEl = view.container.querySelector('.kmp-alert__raw')
    expect(rawEl).not.toBeNull()
    expect(rawEl?.textContent).toContain('Route disabled')
    expect(rawEl?.textContent).toContain('R42')
    expect(rawEl?.getAttribute('title')).toBe(raw)
  })

  it('shows HTML error bodies and plain Forbidden bodies in generic provider alerts with full hover text', async () => {
    const longHtml = `<!doctype html><html><body>502 Bad Gateway: ${'upstream-down '.repeat(20)}end-marker</body></html>`
    const view = render(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={502}
        rawMessage={longHtml}
        providerName="Relay"
      />,
    )
    await settle()
    const htmlEl = view.container.querySelector('.kmp-alert__raw')
    expect(htmlEl).not.toBeNull()
    expect(htmlEl?.textContent).toContain('502 Bad Gateway')
    expect(htmlEl?.textContent?.endsWith('…')).toBe(true)
    expect(htmlEl?.getAttribute('title')).toBe(longHtml)

    view.rerender(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={500}
        rawMessage="Forbidden"
        providerName="Relay"
      />,
    )
    await settle()
    const forbiddenEl = view.container.querySelector('.kmp-alert__raw')
    expect(forbiddenEl?.textContent).toBe('Forbidden')
    expect(forbiddenEl?.getAttribute('title')).toBe('Forbidden')
  })

  it('keeps escaped short credentials escaped instead of JSON-decoding them to plaintext', async () => {
    const raw = '{"message":"Rejected A\\u0026B"}'
    const view = render(
      <ProviderErrorAlert
        errorKind="error"
        httpStatus={500}
        rawMessage={raw}
        providerName="Relay"
      />,
    )
    await settle()
    const rawEl = view.container.querySelector('.kmp-alert__raw')
    expect(rawEl).not.toBeNull()
    expect(rawEl?.textContent).toContain('A\\u0026B')
    expect(rawEl?.textContent).not.toContain('A&B')
    expect(rawEl?.getAttribute('title')).toContain('A\\u0026B')
    expect(rawEl?.getAttribute('title')).not.toContain('A&B')
  })
})

describe.each(['en', 'zh-CN'] as const)(
  'Settings › Harnesses › DeepSeek Harness mounts cleanly (%s)',
  (locale) => {
    it('renders profile, active plugins, other-profile plugins, and warnings without crashing', async () => {
      applyLanguage(locale)
      seedStores()
      const deepseekStatus = {
        ...Object.values(useAgentsStore.getState().byId)[0]!,
        id: 'deepseek' as const,
        harnessId: 'deepseek' as const,
        name: 'DeepSeek Harness',
        harnessName: 'DeepSeek Harness',
        version: '0.4.0-rc.1',
        protocol: 'dsh-sdk' as const,
      }
      useAgentsStore.setState((state) => ({
        byId: { ...state.byId, deepseek: deepseekStatus },
        order: state.order.includes('deepseek') ? state.order : [...state.order, 'deepseek'],
        details: {
          ...state.details,
          deepseek: {
            cliVersion: null,
            config: [],
            dsh: {
              profile: 'sdk-preset',
              supportsPresets: true,
              homeExists: true,
              profileExists: true,
              activePlugins: [
                {
                  name: 'dsh-rea',
                  version: '0.5.1',
                  title: 'DSH REA',
                  description: 'MCP tool collection',
                  status: 'enabled',
                  source: 'bundle',
                },
                {
                  name: '@local/custom-ui',
                  version: '1.0.0',
                  title: null,
                  description: 'Custom panel plugin',
                  status: 'disabled',
                  source: 'bundle',
                  hasClientUi: true,
                },
              ],
              otherProfilePlugins: [
                {
                  name: 'dsh-pure',
                  version: '1.2.0',
                  title: 'DSH Pure',
                  description: 'Custom modes and session panel',
                  profiles: ['desktop', 'web'],
                  enabledInOther: true,
                  hasClientUi: true,
                },
              ],
              otherProfiles: ['desktop', 'web'],
              warnings: [
                {
                  plugin: 'dsh-broken',
                  kind: 'incompatible',
                  message: 'Plugin dsh-broken@0.1.0 is incompatible with dsh 0.4.0-rc.1',
                  source: 'runtime',
                },
              ],
              scannedAt: Date.now(),
            },
          },
        },
      }))

      openHarnessSettings('deepseek')
      const guard = mountGuard()
      try {
        render(<SettingsContent />, guard.rootOptions)
        await settle()
        guard.expectNoCrash(`Settings › Harnesses › DeepSeek Harness (${locale})`)
      } finally {
        guard.restore()
      }
    })
  },
)

describe.each(['en', 'zh-CN'] as const)('Usage activity heatmap (%s)', (locale) => {
  const renderActivity = (
    choice: RangeChoice,
    range: { from: number; to: number },
    today: number,
  ) => {
    const firstDay = 1
    const heat = heatmapRange(today, firstDay)
    const starts = dayStarts(heat)
    const lastIndex = starts.length - 2
    const pastIndex = lastIndex - 45
    const recentIndex = lastIndex - 10
    const summary: UsageSummary = {
      days: [
        { ...NO_USAGE, day: pastIndex, agentId: 'codex', input: 1000, requests: 2 },
        { ...NO_USAGE, day: recentIndex, agentId: 'codex', input: 500, requests: 1 },
        { ...NO_USAGE, day: lastIndex, agentId: 'codex', input: 200, requests: 1 },
      ],
      clock: [],
      models: [],
      projects: [],
      sources: {},
      first: starts[pastIndex]!,
      agents: ['codex'],
      pricesAsOf: '2026-06-15',
    }
    const days = dayTotals(summary, starts, 'all')
    const page: UsagePageData = {
      key: '',
      filters: { range: choice, scope: 'computer', model: null, project: null },
      generation: 1,
      today,
      firstDay,
      starts,
      range,
      summary,
      used: { '': ['codex'] },
      hours: null,
      clock: range,
      compare: { kind: 'none' },
      sameTime: null,
      byHost: { summaries: new Map(), hours: new Map(), sameTime: new Map() },
      missing: [],
      unread: false,
    }
    const view = render(
      <Activity
        days={days}
        page={page}
        metric="tokens"
        scope="computer"
        currency={{ code: 'USD', name: null }}
      />,
    )
    return { view, lastIndex, pastIndex }
  }

  it('keeps past active days colored when the range is today and omits the range outline', () => {
    applyLanguage(locale)
    const today = new Date(2026, 5, 15).getTime()
    const { view, lastIndex, pastIndex } = renderActivity(
      { kind: '1' },
      { from: today, to: addDays(today, 1) },
      today,
    )
    const pastCell = view.container.querySelector(`.k-u-act__grid i[data-i="${pastIndex}"]`)
    const todayCell = view.container.querySelector(`.k-u-act__grid i[data-i="${lastIndex}"]`)
    expect(pastCell).not.toBeNull()
    expect(Number(pastCell?.getAttribute('data-v'))).toBeGreaterThan(0)
    expect(pastCell?.hasAttribute('data-out')).toBe(false)
    expect(view.container.querySelectorAll('.k-u-act__grid i[data-out]')).toHaveLength(0)
    expect(todayCell?.hasAttribute('data-today')).toBe(true)
    expect(view.container.querySelector('.k-u-act__outline')).toBeNull()

    const meta = view.container.querySelector('.k-u-meta')?.textContent ?? ''
    expect(meta).toBe(locale === 'en' ? 'Last 12 months' : '近 12 个月')
    expect(meta).not.toMatch(/gray|灰/i)
  })

  it('draws a range outline for the last 30 days and omits it for all time and a full year', () => {
    applyLanguage(locale)
    const today = new Date(2026, 5, 15).getTime()
    const month = renderActivity(
      { kind: '30' },
      { from: addDays(today, -29), to: addDays(today, 1) },
      today,
    )
    const outlinePathEl = month.view.container.querySelector('.k-u-act__outline path')
    expect(outlinePathEl?.getAttribute('d')).toMatch(/^M.+Z$/)
    expect(month.view.container.querySelectorAll('.k-u-act__grid i[data-out]')).toHaveLength(0)
    const outsideCell = month.view.container.querySelector(
      `.k-u-act__grid i[data-i="${month.pastIndex}"]`,
    )
    expect(Number(outsideCell?.getAttribute('data-v'))).toBeGreaterThan(0)
    expect(month.view.container.querySelector('.k-u-meta')?.textContent).toBe(
      locale === 'en' ? 'Last 12 months' : '近 12 个月',
    )
    month.view.unmount()

    const allTime = renderActivity(
      { kind: 'all' },
      { from: addDays(today, -400), to: addDays(today, 1) },
      today,
    )
    expect(allTime.view.container.querySelector('.k-u-act__outline')).toBeNull()
    allTime.view.unmount()

    const year = renderActivity(
      { kind: '365' },
      { from: addDays(today, -364), to: addDays(today, 1) },
      today,
    )
    expect(year.view.container.querySelector('.k-u-act__outline')).toBeNull()
    year.view.unmount()

    const noOverlap = renderActivity(
      { kind: 'custom', from: addDays(today, -800), to: addDays(today, -790) },
      { from: addDays(today, -800), to: addDays(today, -789) },
      today,
    )
    expect(noOverlap.view.container.querySelector('.k-u-act__outline')).toBeNull()
    noOverlap.view.unmount()

    const yesterday = addDays(today, -1)
    const onePastDay = renderActivity(
      { kind: 'custom', from: yesterday, to: yesterday },
      { from: yesterday, to: today },
      today,
    )
    const pastOutline = onePastDay.view.container.querySelector('.k-u-act__outline path')
    expect(pastOutline?.getAttribute('d')).toMatch(/^M.+Z$/)
  })
})
