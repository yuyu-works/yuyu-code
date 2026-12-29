// Plugin install and update consent dialogs: high-risk permissions show alarming red copy and stay
// inside the protected surface that themes cannot override.

import { act, cleanup, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { InstalledYuyuPlugin, PluginContents, PluginPlan } from '@shared/plugins'
import { parseTemplate } from '@shared/theme-components/template'
import { McpHeldKeys } from '@renderer/features/marketplace/mcp-held-keys'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { NativeInstallDialog } from '@renderer/features/marketplace/native-install-dialog'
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
  it('marks local MCP programs as high risk on the first install', () => {
    const plan: PluginPlan = {
      token: 'tok-local',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({
        script: null,
        servers: [{ name: 'tracker', type: 'stdio', runs: 'node server.js' }],
      }),
    }
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    const root = protectedRoot()
    const row = lineFor(root, 'tracker')
    const group = row.closest('.mx-sheet-sec')!
    expect(group.querySelector(':scope > h3')?.textContent?.trim()).toBeTruthy()
    expect(row.dataset.risk).toBe('high')
    expect(row.querySelector('.mx-sheet-li__s')?.getAttribute('data-alarming')).toBe('true')
    expect(root.querySelector('.mx-sheet-foot__note')?.textContent).toContain('outside')
  })

  it('confirms the displayed plugin destination on the connected host', async () => {
    useThemeComponentsStore.setState({ active: {} })
    const request = vi.fn().mockResolvedValue(undefined)
    const id = 'plugin:p0123456789ab:notes'
    const now = ['https://notes.example.com', '${TEAM}']
    const card = (supported: boolean) => (
      <HostScopeContext value={{ ...LOCAL_SCOPE, hostId: 'remote', request }}>
        <McpHeldKeys
          server={{
            id,
            name: 'notes',
            title: 'Notes',
            source: 'plugin',
            version: null,
            spec: {
              type: 'http',
              transport: 'sse',
              url: now[0]!,
              headers: [{ name: 'Team', value: '${TEAM}' }],
            },
            agents: 'all',
            on: true,
          }}
          held={{
            names: ['${TEAM}'],
            now,
            given: [],
            ...(supported ? { confirmOnHost: true } : {}),
          }}
          editInputs={vi.fn()}
          editServer={vi.fn()}
        />
      </HostScopeContext>
    )
    const view = render(card(false))
    expect(view.queryByText('Use saved keys')).toBeNull()
    view.rerender(card(true))
    await act(async () => view.getByText('Use saved keys').click())
    expect(request).toHaveBeenCalledWith('market.confirmPluginKeys', { serverId: id, now })
  })

  it('shows the risk and domain for native plugin permissions', () => {
    render(
      <NativeInstallDialog
        plugin={{
          id: 'demo',
          manifest: {
            id: 'demo',
            name: 'Demo',
            version: '1.0.0',
            publisher: 'Example',
            official: false,
            runtimeTier: 3,
            category: 'desktop',
            platforms: ['darwin'],
            binaryName: 'demo',
            sizeBytes: 1234,
            sha256: '0'.repeat(64),
            urls: {},
            minProtocolVersion: 1,
            maxProtocolVersion: 1,
            permissions: ['process.run', 'network:api.example.com'],
          },
          compatible: true,
          platformLabel: 'macOS',
          installState: 'not-installed',
          installProgress: null,
          installError: null,
          installedVersion: null,
          previousVersion: null,
          installedPath: null,
          diskBytes: null,
          enabled: false,
          runState: { state: 'off' },
          runDetail: null,
          where: [],
          settings: [],
          permissions: {
            transport: 'stdio-json',
            tccPermissions: [],
            notarized: false,
            sha256Verified: true,
            signingIdentity: null,
            summary: 'Desktop integration',
          },
        }}
        host="Desktop"
        onCancel={() => {}}
        onInstall={() => {}}
      />,
    )
    const root = protectedRoot()
    const row = lineFor(root, 'Run programs')
    expect(row.dataset.risk).toBe('high')
    expect(row.querySelector('.mx-sheet-li__s')?.getAttribute('data-alarming')).toBe('true')
    expect(root.textContent).toContain('api.example.com')
    expect(root.textContent).not.toContain('{{domain}}')
  })

  it('shows the destination, variables and saved secrets as high risk', () => {
    const plan: PluginPlan = {
      token: 'tok-mcp',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({
        servers: [
          {
            name: 'tracker',
            type: 'sse',
            runs: 'https://api.example.com/mcp',
            variables: ['API_TOKEN', 'TEAM'],
            usesSecrets: true,
          },
        ],
      }),
    }
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    const row = lineFor(protectedRoot(), 'tracker')
    expect(row.dataset.risk).toBe('high')
    expect(row.querySelector('.mx-sheet-li__s')?.getAttribute('data-alarming')).toBe('true')
    for (const text of ['api.example.com', 'API_TOKEN', 'TEAM', 'saved secrets']) {
      expect(row.textContent).toContain(text)
    }
  })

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

  it('lists unknown permission names as high risk in red on both install and update dialogs', () => {
    const unknown = 'future.superpower'
    const plan: PluginPlan = {
      token: 'tok-unknown',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({
        permissions: ['system.notify', unknown],
      }),
    }

    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    const installRoot = protectedRoot()
    const installRow = lineFor(installRoot, unknown)
    expect(installRow.getAttribute('data-risk')).toBe('high')
    expect(installRow.querySelector('.mx-risk')).not.toBeNull()
    expect(installRow.querySelector('.mx-risk')?.getAttribute('data-tone')).toBeNull()

    cleanup()
    for (const el of document.documentElement.querySelectorAll(
      '[data-kettu-protected="overlay"]',
    )) {
      el.remove()
    }

    const plugin: InstalledYuyuPlugin = {
      id: 'demo-plugin',
      source: { kind: 'kettu', id: 'demo-plugin' },
      development: false,
      enabled: true,
      installedAt: 1,
      updatedAt: 1,
      revision: '1.0.0',
      origin: '@demo/demo-plugin',
      contents: baseContents({ permissions: ['system.notify'] }),
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      updateError: null,
      held: {
        version: '2.0.0',
        revision: '2.0.0',
        script: false,
        permissions: [unknown],
        declared: ['system.notify', unknown],
        foundAt: 2,
      },
    }

    render(<PluginUpdateDialog open plugin={plugin} onOpenChange={() => {}} />)
    const updateRoot = protectedRoot()
    const updateRow = lineFor(updateRoot, unknown)
    expect(updateRow.getAttribute('data-risk')).toBe('high')
    expect(updateRow.querySelector('.mx-risk')).not.toBeNull()
    expect(updateRow.querySelector('.mx-risk')?.getAttribute('data-tone')).toBeNull()
  })

  it('warns that sessions.control messages act directly in Full access sessions', () => {
    const plan: PluginPlan = {
      token: 'tok-control',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({ permissions: ['sessions.control'] }),
    }
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), 'Control any session').textContent).toContain(
      'A session in Full access acts on what it sends without asking you.',
    )
    cleanup()
    for (const el of document.documentElement.querySelectorAll(
      '[data-kettu-protected="overlay"]',
    )) {
      el.remove()
    }

    applyLanguage('zh-CN')
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), '控制任何会话').textContent).toContain(
      '但它发给完全访问的会话的消息，那个会话会直接照做，不再问你。',
    )
  })

  it('notes in sessions.start consent that session count is unlimited until set on the plugin page', () => {
    const plan: PluginPlan = {
      token: 'tok-start',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({ permissions: ['sessions.start'] }),
    }
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), 'Start sessions and send messages').textContent).toContain(
      'There is no limit on how many unless you set one on the plugin’s page.',
    )
    cleanup()
    for (const el of document.documentElement.querySelectorAll(
      '[data-kettu-protected="overlay"]',
    )) {
      el.remove()
    }

    applyLanguage('zh-CN')
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), '开会话、发消息').textContent).toContain(
      '开多少个不限，想限制就到插件主页设。',
    )
  })

  it('explains network and environment variable access in extensions.register consent', () => {
    const plan: PluginPlan = {
      token: 'tok-ext',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({ permissions: ['extensions.register'] }),
    }
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), 'Add extensions').textContent).toContain(
      'The servers it adds can run programs, go online and use keys in your environment variables.',
    )
    cleanup()
    for (const el of document.documentElement.querySelectorAll(
      '[data-kettu-protected="overlay"]',
    )) {
      el.remove()
    }

    applyLanguage('zh-CN')
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    expect(lineFor(protectedRoot(), '添加扩展').textContent).toContain(
      '它加的服务器可以运行程序、联网，也能用到环境变量里的密钥。',
    )
  })
})

describe('plugin consent and update dialog actions', () => {
  const LONG_CMD = `bash -lc "${'echo step && '.repeat(20)}rm -rf /tmp/demo"`

  function mockPluginRpc() {
    const calls: { method: string; params: unknown }[] = []
    const { kettu } = window
    const request = (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === 'plugins.install' || method === 'plugins.applyUpdate') {
        return new Promise(() => {})
      }
      return Promise.resolve([])
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })
    return {
      calls,
      restore: () => Object.defineProperty(window, 'kettu', { value: kettu, configurable: true }),
    }
  }

  function pressButtonEnter(button: HTMLButtonElement, repeat: boolean): KeyboardEvent {
    const ev = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      composed: true,
      repeat,
    })
    act(() => {
      button.dispatchEvent(ev)
      if (!ev.defaultPrevented) button.click()
    })
    return ev
  }

  it('holds Enter on PluginConsent Install button for 2s to only expand folded command, then installs on fresh press', async () => {
    const rpc = mockPluginRpc()
    let skipped = 0
    const realNow = performance.now.bind(performance)
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + skipped)
    try {
      const plan: PluginPlan = {
        token: 'tok-hold-install',
        source: { kind: 'kettu', id: 'demo-plugin' },
        replaces: null,
        blocked: null,
        contents: baseContents({
          allows: [{ item: 'skill', name: 'deploy', kind: 'runs', what: LONG_CMD, high: true }],
        }),
      }
      render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
      const root = protectedRoot()
      const installBtn = [
        ...root.querySelectorAll<HTMLButtonElement>('.mx-sheet-foot__acts button'),
      ].find((b) => b.textContent?.trim() === 'Install')!
      expect(installBtn).toBeDefined()

      pressButtonEnter(installBtn, false)
      expect(rpc.calls.filter((c) => c.method === 'plugins.install')).toHaveLength(0)

      for (let ms = 100; ms <= 2000; ms += 100) {
        skipped += 100
        const ev = pressButtonEnter(installBtn, true)
        expect(ev.defaultPrevented).toBe(true)
      }
      expect(rpc.calls.filter((c) => c.method === 'plugins.install')).toHaveLength(0)

      pressButtonEnter(installBtn, false)
      expect(rpc.calls.filter((c) => c.method === 'plugins.install')).toHaveLength(1)
    } finally {
      nowSpy.mockRestore()
      rpc.restore()
    }
  })

  it('holds Enter on PluginUpdateDialog Update button for 2s to only expand folded command, then applies on fresh press', async () => {
    const rpc = mockPluginRpc()
    let skipped = 0
    const realNow = performance.now.bind(performance)
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => realNow() + skipped)
    try {
      const plugin: InstalledYuyuPlugin = {
        id: 'demo-plugin',
        source: { kind: 'kettu', id: 'demo-plugin' },
        development: false,
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        revision: '1.0.0',
        origin: '@demo/demo-plugin',
        contents: baseContents({ permissions: ['system.notify'] }),
        kept: { skills: [], servers: [], workflows: [] },
        previous: null,
        updateError: null,
        held: {
          version: '2.0.0',
          revision: '2.0.0',
          updateToken: 'upd-tok-1',
          script: false,
          permissions: [],
          declared: ['system.notify'],
          allows: [{ item: 'skill', name: 'deploy', kind: 'runs', what: LONG_CMD, high: true }],
          foundAt: 2,
        },
      }
      render(<PluginUpdateDialog open plugin={plugin} onOpenChange={() => {}} />)
      const root = protectedRoot()
      const applyBtn = [...root.querySelectorAll<HTMLButtonElement>('.mx-sheet-foot button')].find(
        (b) => b.textContent?.trim() === 'Update',
      )!
      expect(applyBtn).toBeDefined()

      pressButtonEnter(applyBtn, false)
      expect(rpc.calls.filter((c) => c.method === 'plugins.applyUpdate')).toHaveLength(0)

      for (let ms = 100; ms <= 2000; ms += 100) {
        skipped += 100
        const ev = pressButtonEnter(applyBtn, true)
        expect(ev.defaultPrevented).toBe(true)
      }
      expect(rpc.calls.filter((c) => c.method === 'plugins.applyUpdate')).toHaveLength(0)

      pressButtonEnter(applyBtn, false)
      expect(rpc.calls.filter((c) => c.method === 'plugins.applyUpdate')).toHaveLength(1)
    } finally {
      nowSpy.mockRestore()
      rpc.restore()
    }
  })
  it('shows both complete server addresses with the saved key notice', () => {
    const previousUrl = 'https://api.example.com/v1/mcp?workspace=one'
    const runs = 'https://api.example.com/v2/mcp?workspace=two'
    const plugin: InstalledYuyuPlugin = {
      id: 'demo-plugin',
      source: { kind: 'kettu', id: 'demo-plugin' },
      development: false,
      enabled: true,
      installedAt: 1,
      updatedAt: 1,
      revision: '1.0.0',
      origin: '@demo/demo-plugin',
      contents: baseContents(),
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      updateError: null,
      held: {
        version: '2.0.0',
        revision: '2.0.0',
        script: false,
        permissions: [],
        declared: [],
        servers: [
          { name: 'tracker', type: 'sse', change: 'changed', runs, previousUrl, usesSecrets: true },
        ],
        foundAt: 2,
      },
    }
    render(<PluginUpdateDialog open plugin={plugin} onOpenChange={() => {}} />)
    const row = lineFor(protectedRoot(), 'tracker')
    expect(row.textContent).toContain(`${previousUrl} → ${runs}`)
    expect(row.dataset.risk).toBe('high')
    expect(row.textContent).toContain('saved secrets')
    expect(within(row).queryByRole('button', { name: /Copy original/ })).toBeNull()
  })

  function watchCopy() {
    const rpc = mockPluginRpc()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    onTestFinished(() => {
      write.mockRestore()
      rpc.restore()
    })
    return { write, calls: rpc.calls }
  }

  const hiddenCopy = 'Copy original (includes hidden characters)'

  it('copies original commands on install and for missing dependencies without approving', () => {
    const { write, calls } = watchCopy()
    const runs = 'demo \u202e--option'
    const dependency = 'helper [U+200B]\u200b\r\nnext'
    const what = 'Read([U+200B])'
    const plan: PluginPlan = {
      token: 'tok-mcp-hidden',
      source: { kind: 'kettu', id: 'demo-plugin' },
      replaces: null,
      blocked: null,
      contents: baseContents({
        servers: [
          { name: 'local', type: 'stdio', runs, variables: ['MODE'] },
          { name: 'plain', type: 'stdio', runs: 'demo --plain' },
        ],
        allows: [{ item: 'skill', name: 'review', kind: 'tool', what, high: false }],
      }),
    }
    plan.requires = [
      {
        plugin: 'helper',
        state: 'missing',
        title: null,
        pluginId: null,
        plan: {
          ...plan,
          token: 'tok-helper',
          source: { kind: 'kettu', id: 'helper' },
          contents: baseContents({
            name: 'helper',
            servers: [{ name: 'helper', type: 'stdio', runs: dependency }],
          }),
        },
      },
    ]
    render(<PluginConsent plan={plan} meta={{}} onClose={() => {}} />)
    const root = protectedRoot()
    const local = lineFor(root, 'local')
    const helper = lineFor(root, 'helper')
    expect(local.textContent).toContain('Runs demo [U+202E]--option')
    expect(helper.textContent).toContain('helper [U+200B][U+200B]↵next')
    expect(write).not.toHaveBeenCalled()
    const copy = within(local).getByRole<HTMLButtonElement>('button', { name: hiddenCopy })
    expect(copy.textContent).toBe(hiddenCopy)
    expect(copy.getAttribute('aria-describedby')).toBe(local.querySelector('code')?.id)
    expect(copy.tabIndex).toBe(0)
    act(() => copy.focus())
    expect(root.activeElement).toBe(copy)
    pressButtonEnter(copy, false)
    act(() => within(helper).getByRole('button', { name: hiddenCopy }).click())
    for (const title of ['plain', what]) {
      const plain = within(lineFor(root, title)).getByRole('button', { name: 'Copy original' })
      act(() => plain.click())
    }
    expect(write.mock.calls).toEqual([[runs], [dependency], ['demo --plain'], [what]])
    expect(calls).toEqual([])
  })

  it('copies original update commands and folded allowances without expanding or approving', () => {
    const { write, calls } = watchCopy()
    const runs = 'demo \u202e--new'
    const what = `review ${'a'.repeat(180)}\u200btail`
    const plugin: InstalledYuyuPlugin = {
      id: 'demo-plugin',
      source: { kind: 'kettu', id: 'demo-plugin' },
      development: false,
      enabled: true,
      installedAt: 1,
      updatedAt: 1,
      revision: '1.0.0',
      origin: '@demo/demo-plugin',
      contents: baseContents(),
      kept: { skills: [], servers: [], workflows: [] },
      previous: null,
      updateError: null,
      held: {
        version: '2.0.0',
        revision: '2.0.0',
        script: false,
        permissions: [],
        declared: [],
        servers: [{ name: 'local', type: 'stdio', runs, change: 'added' }],
        allows: [{ item: 'command', name: 'review', kind: 'runs', what, high: true }],
        foundAt: 2,
      },
    }
    render(<PluginUpdateDialog open plugin={plugin} onOpenChange={() => {}} />)
    const root = protectedRoot()
    const local = lineFor(root, 'local')
    const row = lineFor(root, 'review')
    expect(local.textContent).toContain('[U+202E]')
    expect(row.textContent).not.toContain('tail')
    expect(write).not.toHaveBeenCalled()
    act(() => within(local).getByRole('button', { name: hiddenCopy }).click())
    const copy = within(row).getByRole('button', { name: hiddenCopy })
    act(() => copy.click())
    expect(row.textContent).not.toContain('tail')
    act(() => within(row).getByRole('button', { name: 'Show all' }).click())
    expect(row.textContent).toContain('[U+200B]tail')
    expect(write.mock.calls).toEqual([[runs], [what]])
    act(() => copy.click())
    expect(write.mock.calls).toEqual([[runs], [what], [what]])
    expect(calls).toEqual([])
  })
})
