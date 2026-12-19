import { createInstance } from 'i18next'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import type { ModelProvider, ProviderBalance } from '@shared/providers'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { PlanRing } from './plan-ring'

vi.mock('@renderer/lib/platform', () => ({
  isMac: false,
  isWindows: true,
  isWeb: false,
  isHosted: false,
  platform: 'win32',
}))

const translations = createInstance()
beforeAll(async () => {
  await translations.init({ lng: 'cimode' })
})

// Server rendering reads each store's initial state, so the cases set that.
beforeEach(() => {
  Object.assign(useViewStore.getInitialState(), { main: { kind: 'session', sessionId: 'chat' } })
  Object.assign(useAgentsStore.getInitialState(), { byId: {}, order: [] })
  Object.assign(useAgentProvidersStore.getInitialState(), { byHost: {} })
  Object.assign(useSessionsStore.getInitialState(), {
    byId: {
      chat: {
        id: 'chat',
        agentId: 'codex',
        projectPath: '/project',
        provider: { providerId: 'relay', model: 'gpt-6' },
      },
    },
  })
})

function renderRing(): string {
  return renderToStaticMarkup(
    createElement(I18nextProvider, { i18n: translations, children: createElement(PlanRing) }),
  )
}

function agent(id: string, overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id,
    name: id,
    harnessId: id,
    account: null,
    limits: [],
    ...overrides,
  } as AgentStatus
}

function setAgents(...agents: AgentStatus[]): void {
  Object.assign(useAgentsStore.getInitialState(), {
    byId: Object.fromEntries(agents.map((a) => [a.id, a])),
    order: agents.map((a) => a.id),
  })
}

function provider(id: string, balance: Partial<ProviderBalance> | null): ModelProvider {
  return {
    id,
    name: id === 'relay' ? 'Work relay' : 'Home relay',
    isLocal: false,
    balanceSpec: { reader: 'new-api' },
    balance: balance && { total: null, currency: 'USD', fetchedAt: 1, error: null, ...balance },
  } as ModelProvider
}

function setProviders(...providers: ModelProvider[]): void {
  Object.assign(useAgentProvidersStore.getInitialState(), {
    byHost: { __local__: { loaded: true, loading: false, configs: {}, providers } },
  })
}

const FIVE_HOUR: PlanLimit = {
  window: 'five_hour',
  label: '5-hour',
  usedPercent: 46,
  resetsAt: null,
  state: 'ok',
  observedAt: 1,
}

describe('the plan ring in a session on a custom API', () => {
  it('stays and opens the accounts panel before the provider list arrives', () => {
    const html = renderRing()
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('<circle')
  })

  it('shows the selected provider balance, a real zero included, on a neutral ring', () => {
    setProviders(provider('home', { total: 45, scope: 'account' }), provider('relay', { total: 0 }))
    const html = renderRing()
    expect(html).toContain('$0.00')
    expect(html).not.toContain('$45.00')
    expect(html).not.toContain('stroke-dasharray')
  })

  it('draws an API key quota with a known limit as progress beside what is left', () => {
    setProviders(provider('relay', { total: 37.5, limit: 50, scope: 'key' }))
    const html = renderRing()
    expect(html).toContain('$37.50')
    expect(html).toContain('stroke-dasharray')
  })

  it('keeps an empty ring when the balance cannot be read', () => {
    setProviders(provider('relay', { error: 'Balance request failed (HTTP 500).' }))
    const html = renderRing()
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('$')
    expect(html).not.toContain('stroke-dasharray')
  })
})

describe('the plan ring in a session on an agent without plan limits', () => {
  beforeEach(() => {
    Object.assign(useSessionsStore.getInitialState().byId.chat!, { provider: null })
  })

  it('stays hidden while no account has limits', () => {
    setAgents(agent('codex', { account: { kind: 'api_key', label: 'API key', email: null } }))
    expect(renderRing()).toBe('')
  })

  it('keeps a neutral ring for the panel when another account has limits', () => {
    setAgents(
      agent('codex', { account: { kind: 'api_key', label: 'API key', email: null } }),
      agent('claude-code', { limits: [FIVE_HOUR] }),
    )
    const html = renderRing()
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('<circle')
    expect(html).not.toContain('stroke-dasharray')
  })
})
