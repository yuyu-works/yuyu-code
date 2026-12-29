// Smoke tests for #13487: plugin settings `type: "model"` picker filters out session-only harness
// models when scoped to `models.ask` and clearly flags unsupported saved values.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { PluginSetting } from '@shared/plugin-settings'
import type { InstalledYuyuPlugin } from '@shared/plugins'
import type { ModelProvider } from '@shared/providers'
import { ModelSetting } from '@renderer/features/marketplace/plugin-setting-model'
import { PluginSettingRow } from '@renderer/features/marketplace/plugin-settings'
import { applyLanguage } from '@renderer/lib/i18n'
import { agentProvidersHostOpened, useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { seedStores, settle } from './fixtures'

const SETTING: PluginSetting = {
  key: 'summaryModel',
  type: 'model',
  title: 'Summary model',
}

function makeProvider(overrides: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'openrouter',
    name: 'OpenRouter',
    icon: 'openrouter',
    kind: 'custom',
    presetId: null,
    followPresetUpdates: false,
    endpoints: { chat: 'https://openrouter.example/v1' },
    authKind: 'bearer',
    headers: {},
    isLocal: false,
    key: { set: true, last4: '4321' },
    currency: null,
    balanceSpec: null,
    balance: null,
    budget: null,
    models: [
      {
        id: 'claude-haiku',
        name: 'Claude Haiku',
        contextWindow: null,
        price: null,
        enabled: true,
        source: 'custom',
      },
      {
        id: 'text-embedding-3-small',
        name: 'Embedding',
        contextWindow: null,
        price: null,
        enabled: true,
        source: 'custom',
      },
    ],
    status: { state: 'connected', checkedAt: 1, latencyMs: 1, error: null },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function setProviders(providers: ModelProvider[]): void {
  useAgentProvidersStore.setState({
    byHost: {
      __local__: {
        providers,
        configs: {},
        loaded: true,
        loading: false,
        error: null,
      },
    },
  })
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  setProviders([])
})

afterEach(() => {
  cleanup()
})

async function openMenu(): Promise<void> {
  const trigger = screen.getByRole('button', { name: 'Summary model' })
  act(() => void fireEvent.click(trigger))
  await settle()
}

describe('Plugin ModelSetting models.ask filtering (#13487)', () => {
  it('hides session-only agents and warns on an unsupported saved agent model for models.ask plugins', async () => {
    const onCommit = vi.fn(async () => null)
    setProviders([
      makeProvider({ id: 'ready-prov', name: 'Ready API' }),
      makeProvider({ id: 'no-key-prov', name: 'Unkeyed API', key: { set: false, last4: null } }),
    ])

    render(
      <ModelSetting
        setting={SETTING}
        value={{ agent: 'antigravity', model: 'gemini-helium' }}
        onCommit={onCommit}
        pluginPermissions={['models.ask']}
      />,
    )
    await settle()

    // Inline error clearly flags the unsupported saved agent model.
    expect(screen.getByRole('alert').textContent).toMatch(/not supported/i)
    expect(screen.getByRole('button', { name: 'Summary model' }).getAttribute('aria-invalid')).toBe(
      'true',
    )

    await openMenu()

    // Ready provider is shown; unkeyed provider and session-only Agents section are omitted.
    expect(screen.getByText('Ready API')).toBeTruthy()
    expect(screen.queryByText('Unkeyed API')).toBeNull()
    expect(screen.queryByText('Agents')).toBeNull()

    // Choosing "Not set" commits null to clear the unsupported model.
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Not set' }))
    })
    await settle()
    expect(onCommit).toHaveBeenCalledWith(null)
  })

  it.each(['found', 'empty'])(
    'waits for a successful remote read before judging a saved provider model (%s)',
    async (result) => {
      const hostId = `remote-${result}`
      const first = Promise.withResolvers<ModelProvider[]>()
      const read = vi
        .fn<() => Promise<ModelProvider[]>>()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue(result === 'found' ? [makeProvider()] : [])
      const hosts = window.kettu.hosts
      const request = async (target: string, method: string) => {
        if (target !== hostId) throw new Error('Wrong computer')
        if (method === 'providers.list') return read()
        if (method === 'agentProviders.listAll') return {}
        throw new Error(method)
      }
      Object.assign(window.kettu, { hosts: { ...hosts, request } })
      onTestFinished(() => {
        first.resolve([])
        Object.assign(window.kettu, { hosts })
      })
      const onCommit = vi.fn(async () => null)
      render(
        <HostScopeContext.Provider value={{ ...LOCAL_SCOPE, hostId }}>
          <ModelSetting
            setting={SETTING}
            value={{ provider: 'openrouter', model: 'claude-haiku' }}
            onCommit={onCommit}
            pluginPermissions={['models.ask']}
          />
        </HostScopeContext.Provider>,
      )
      const trigger = screen.getByRole('button', { name: 'Summary model' })
      const expectUnresolved = () => {
        expect(trigger.textContent).toContain('claude-haiku')
        expect(trigger.getAttribute('aria-invalid')).toBeNull()
        expect(screen.queryByText(/not supported/i)).toBeNull()
        expect(screen.queryByText(/No ready model providers/i)).toBeNull()
      }
      await openMenu()
      expectUnresolved()
      expect(screen.getAllByText(/Reading model providers/i).length).toBeGreaterThan(0)

      await act(async () => first.reject(new Error('Offline')))
      expectUnresolved()
      expect(screen.getAllByText(/Couldn.t read the model providers/i).length).toBeGreaterThan(0)
      fireEvent.click(screen.getByRole('menuitem', { name: /retry/i }))
      await settle()
      expect(read).toHaveBeenCalledTimes(2)
      expect(trigger.getAttribute('aria-invalid')).toBe(result === 'found' ? null : 'true')
      expect(trigger.textContent).toContain(result === 'found' ? 'Claude Haiku' : 'claude-haiku')
      expect(onCommit).not.toHaveBeenCalled()
    },
  )

  it('retries a failed reconnect before trusting an old empty provider list', async () => {
    const hostId = 'remote-reopened'
    useAgentProvidersStore.setState({
      byHost: { [hostId]: { providers: [], configs: {}, loaded: true, loading: false } },
    })
    const reconnect = Promise.withResolvers<ModelProvider[]>()
    const read = vi
      .fn<() => Promise<ModelProvider[]>>()
      .mockReturnValueOnce(reconnect.promise)
      .mockResolvedValue([makeProvider()])
    const hosts = window.kettu.hosts
    const request = async (target: string, method: string) => {
      if (target !== hostId) throw new Error('Wrong computer')
      if (method === 'providers.list') return read()
      if (method === 'agentProviders.listAll') return {}
      throw new Error(method)
    }
    Object.assign(window.kettu, { hosts: { ...hosts, request } })
    onTestFinished(() => {
      reconnect.resolve([])
      Object.assign(window.kettu, { hosts })
    })

    const refreshing = agentProvidersHostOpened(hostId)
    const onCommit = vi.fn(async () => null)
    render(
      <HostScopeContext.Provider value={{ ...LOCAL_SCOPE, hostId }}>
        <ModelSetting
          setting={SETTING}
          value={{ provider: 'openrouter', model: 'claude-haiku' }}
          onCommit={onCommit}
          pluginPermissions={['models.ask']}
        />
      </HostScopeContext.Provider>,
    )
    await openMenu()
    const trigger = screen.getByRole('button', { name: 'Summary model' })
    expect(trigger.getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText(/No ready model providers/i)).toBeNull()
    await act(async () => {
      reconnect.reject(new Error('Offline'))
      await refreshing
    })
    expect(trigger.textContent).toContain('claude-haiku')
    expect(trigger.getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText(/not supported/i)).toBeNull()
    expect(screen.queryByText(/No ready model providers/i)).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /retry/i }))
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger.textContent).toContain('Claude Haiku')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('shows a clear empty-provider note when no ready model provider exists for models.ask', async () => {
    render(
      <ModelSetting
        setting={SETTING}
        value={null}
        onCommit={async () => null}
        pluginPermissions={['models.ask']}
      />,
    )
    await settle()

    await openMenu()
    expect(screen.queryByText('Agents')).toBeNull()
    expect(screen.getByText(/No ready model providers/i)).toBeTruthy()
  })

  it('keeps the Agents section available for sessions.start plugins that do not use models.ask', async () => {
    render(
      <ModelSetting
        setting={SETTING}
        value={null}
        onCommit={async () => null}
        pluginPermissions={['sessions.start']}
      />,
    )
    await settle()

    await openMenu()
    expect(screen.getByText('Agents')).toBeTruthy()
  })

  it.each([
    { permissions: ['sessions.control'] },
    { permissions: ['sessions.start', 'models.ask'] },
  ])('keeps the saved agent model and menu for $permissions', async ({ permissions }) => {
    render(
      <ModelSetting
        setting={SETTING}
        value={{ agent: 'codex', model: 'gpt-5-codex' }}
        onCommit={async () => null}
        pluginPermissions={permissions}
      />,
    )
    await settle()

    expect(screen.queryByRole('alert')).toBeNull()
    const trigger = screen.getByRole('button', { name: 'Summary model' })
    expect(trigger.getAttribute('aria-invalid')).toBeNull()
    await openMenu()
    expect(screen.getByText('Agents')).toBeTruthy()
    expect(screen.queryByText(/not supported/i)).toBeNull()
  })

  it('keeps agent models for a plugin that asks to control sessions on first use', async () => {
    const plugin = {
      id: 'optional-control',
      enabled: true,
      contents: {
        permissions: ['models.ask'],
        platform: { optionalPermissions: ['sessions.control'] },
        settings: [SETTING],
      },
      values: { [SETTING.key]: { agent: 'codex', model: 'gpt-5-codex' } },
    } as unknown as InstalledYuyuPlugin
    render(<PluginSettingRow plugin={plugin} setting={SETTING} />)
    await settle()

    const trigger = screen.getByRole('button', { name: 'Summary model' })
    expect(trigger.getAttribute('aria-invalid')).toBeNull()
    await openMenu()
    expect(screen.getByText('Agents')).toBeTruthy()
    expect(screen.queryByText(/not supported/i)).toBeNull()
  })
})
