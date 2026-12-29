import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, PlanLimit, Project } from '@shared/agent-host'
import {
  NO_BALANCE_ENDPOINT_ERROR,
  type ModelProvider,
  type ProviderBalance,
  type ProviderBalanceSpec,
} from '@shared/providers'
import { i18n } from '@renderer/lib/i18n'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { useAgentsStore } from '@renderer/stores/agents'
import {
  addPendingSession,
  failPendingSession,
  usePendingSession,
} from '@renderer/stores/pending-sessions'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { showDraftProvider, useShownProviderStore } from '@renderer/stores/shown-provider'
import {
  applyDefaultPaneAgent,
  chooseNewSessionHost,
  setPaneView,
  useViewStore,
} from '@renderer/stores/view'
import { apiCard } from './model'
import { PlanPopover } from './plan-limit-card'
import { PlanRing } from './plan-ring'

vi.mock('@renderer/lib/platform', () => ({
  isMac: false,
  isWindows: true,
  isWeb: false,
  isHosted: false,
  platform: 'win32',
  menuCollisionPadding: { top: 40, right: 5, bottom: 5, left: 5 },
  TITLE_ROW: 44,
}))

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

const SETTINGS = useSettingsStore.getInitialState().settings
const VIEW = { ...useViewStore.getInitialState() }
const FOCUSED_PANE = VIEW.layout.focus

// Server rendering reads each store's initial state, so the cases set that.
beforeEach(() => {
  Object.assign(useViewStore.getInitialState(), VIEW, {
    main: { kind: 'session', sessionId: 'chat' },
  })
  Object.assign(useSettingsStore.getInitialState(), { settings: SETTINGS })
  Object.assign(useAgentsStore.getInitialState(), { byId: {}, order: [] })
  Object.assign(useAgentProvidersStore.getInitialState(), { byHost: {} })
  Object.assign(useShownProviderStore.getInitialState(), { sessions: {}, drafts: {} })
  Object.assign(usePendingSession.getInitialState(), { byId: {}, byPane: {} })
  Object.assign(useProjectsStore.getInitialState(), { projects: [] })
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

function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n, children: element }))
}

function renderRing(): string {
  return render(createElement(PlanRing))
}

/** Starts the stores a case drives with their own actions from what a static case renders. */
function startLive(): void {
  useViewStore.setState(useViewStore.getInitialState(), true)
  useShownProviderStore.setState(useShownProviderStore.getInitialState(), true)
  usePendingSession.setState(usePendingSession.getInitialState(), true)
  useProjectsStore.setState(useProjectsStore.getInitialState(), true)
}

/** The ring as it renders after the actions a case took on the stores. */
function renderLive(): string {
  Object.assign(useViewStore.getInitialState(), useViewStore.getState())
  Object.assign(useShownProviderStore.getInitialState(), useShownProviderStore.getState())
  Object.assign(usePendingSession.getInitialState(), usePendingSession.getState())
  Object.assign(useProjectsStore.getInitialState(), useProjectsStore.getState())
  return renderRing()
}

/** The ring button's accessible name, which writes out what the ring shows. */
function ringLabel(html: string): string {
  return /aria-label="Plan limits: ([^"]*)"/.exec(html)?.[1] ?? ''
}

function agent(id: string, overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id,
    name: id === 'claude-code' ? 'Claude Code' : id,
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

function provider(
  id: string,
  balance: Partial<ProviderBalance> | null,
  balanceSpec: ProviderBalanceSpec = { reader: 'new-api' },
): ModelProvider {
  return {
    id,
    name: id === 'relay' ? 'Work relay' : 'Home relay',
    isLocal: false,
    balanceSpec,
    balance: balance && { total: null, currency: 'USD', fetchedAt: 1, error: null, ...balance },
  } as ModelProvider
}

function setProviders(...providers: ModelProvider[]): void {
  Object.assign(useAgentProvidersStore.getInitialState(), {
    byHost: { __local__: { loaded: true, loading: false, configs: {}, providers } },
  })
}

function setLimitView(limits: 'used' | 'left'): void {
  Object.assign(useSettingsStore.getInitialState(), {
    settings: { ...SETTINGS, usage: { ...SETTINGS.usage, limits } },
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
    expect(ringLabel(html)).toBe('Work relay · Key quota: $0.00')
  })

  it('draws an API key quota with a known limit as progress beside what is left', () => {
    setProviders(provider('relay', { total: 37.5, limit: 50, scope: 'key' }))
    const html = renderRing()
    expect(html).toContain('$37.50')
    expect(html).toContain('stroke-dasharray')
    expect(ringLabel(html)).toBe('Work relay · Key quota 25% used · Left: $37.50')

    setLimitView('left')
    expect(ringLabel(renderRing())).toBe('Work relay · Key quota 75% left · Left: $37.50')
  })

  it('writes a balance below zero as Settings does', () => {
    setProviders(provider('relay', { total: -5, limit: 50, scope: 'key' }))
    const html = renderRing()
    expect(html).toContain('$-5.00')
    expect(ringLabel(html)).toBe('Work relay · Key quota 100% used · Left: $-5.00')
  })

  it('tells a failed refresh from a provider that reports no balance', () => {
    setProviders(provider('relay', { error: 'Balance request failed (HTTP 500).' }))
    const html = renderRing()
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('$')
    expect(html).not.toContain('stroke-dasharray')
    expect(ringLabel(html)).toBe('Work relay · Key quota: Refresh failed')

    const auto: ProviderBalanceSpec = { reader: 'auto' }
    setProviders(provider('relay', { error: 'Balance request failed (HTTP 500).' }, auto))
    expect(ringLabel(renderRing())).toBe('Work relay · Balance: Refresh failed')

    setProviders(provider('relay', { error: NO_BALANCE_ENDPOINT_ERROR }, auto))
    expect(ringLabel(renderRing())).toBe('Work relay · Balance: Not supported')

    setProviders(provider('relay', { unlimited: true, scope: 'key' }))
    expect(ringLabel(renderRing())).toBe('Work relay · Key quota: No limit')

    setProviders(provider('relay', null))
    expect(ringLabel(renderRing())).toBe('Work relay · Key quota: Not read yet')
  })

  it('follows a switch the composer shows before the session takes it', () => {
    setProviders(provider('home', { total: 45, scope: 'account' }), provider('relay', { total: 0 }))
    Object.assign(useShownProviderStore.getInitialState(), {
      sessions: { chat: { providerId: 'home' } },
    })
    const html = renderRing()
    expect(html).toContain('$45.00')
    expect(html).not.toContain('$0.00')
    expect(ringLabel(html)).toBe('Home relay · Balance: $45.00')

    // Back on the agent's own sign-in, the ring leaves the custom API.
    Object.assign(useShownProviderStore.getInitialState(), {
      sessions: { chat: { providerId: null } },
    })
    expect(renderRing()).toBe('')
  })

  it("follows the provider New session would start on, not the agent's default", () => {
    setProviders(provider('home', { total: 45, scope: 'account' }), provider('relay', { total: 0 }))
    Object.assign(useViewStore.getInitialState(), {
      main: { kind: 'new', agentId: 'codex', noProject: true, hostId: null },
    })
    Object.assign(useShownProviderStore.getInitialState(), {
      drafts: { [FOCUSED_PANE]: { hostId: null, agentId: 'codex', providerId: 'home' } },
    })
    expect(ringLabel(renderRing())).toBe('Home relay · Balance: $45.00')

    // A pick for another agent says nothing about this one.
    Object.assign(useShownProviderStore.getInitialState(), {
      drafts: { [FOCUSED_PANE]: { hostId: null, agentId: 'claude-code', providerId: 'home' } },
    })
    expect(renderRing()).toBe('')
  })

  it('keeps the provider the first message went with while New session starts it', () => {
    setProviders(provider('home', { total: 45, scope: 'account' }), provider('relay', { total: 0 }))
    startLive()
    useViewStore.setState({
      main: { kind: 'new', agentId: 'codex', noProject: true, hostId: null },
    })
    const unmount = showDraftProvider(FOCUSED_PANE, {
      hostId: null,
      agentId: 'codex',
      providerId: 'home',
    })
    expect(ringLabel(renderLive())).toBe('Home relay · Balance: $45.00')

    // Sending puts the starting session in the composer's place, which takes its pick with it.
    const starting = addPendingSession({
      messageId: 'msg-1',
      paneId: FOCUSED_PANE,
      agentId: 'codex',
      hostId: null,
      projectPath: null,
      parentId: null,
      prompt: null,
      options: null,
      provider: { providerId: 'home', model: 'gpt-6' },
      startedAt: 1,
      error: null,
    })
    unmount()
    expect(ringLabel(renderLive())).toBe('Home relay · Balance: $45.00')

    // A session that could not start stays on the screen with what it was sent with.
    expect(failPendingSession(starting, { message: 'Host went away', code: null })).toBe(true)
    expect(ringLabel(renderLive())).toBe('Home relay · Balance: $45.00')
  })

  it('follows New session to another host that has no project yet', () => {
    const mini = '0123456789abcdef0123456789abcdef'
    Object.assign(useAgentProvidersStore.getInitialState(), {
      byHost: {
        __local__: {
          loaded: true,
          loading: false,
          configs: {},
          providers: [provider('relay', { total: 0 })],
        },
        [mini]: {
          loaded: true,
          loading: false,
          configs: {},
          providers: [provider('home', { total: 45, scope: 'account' })],
        },
      },
    })
    startLive()
    useProjectsStore.setState({ projects: [{ path: '/project', name: 'project' } as Project] })
    useViewStore.setState({ main: { kind: 'new', agentId: 'codex', noProject: false } })
    setPaneView(FOCUSED_PANE, {
      kind: 'new',
      agentId: 'codex',
      projectPath: '/project',
      noProject: false,
    })
    const leave = showDraftProvider(FOCUSED_PANE, {
      hostId: null,
      agentId: 'codex',
      providerId: 'relay',
    })
    expect(ringLabel(renderLive())).toBe('Work relay · Key quota: $0.00')

    // The other host's composer takes the place of this computer's, then picks its agent.
    chooseNewSessionHost(mini, null)
    leave()
    applyDefaultPaneAgent(FOCUSED_PANE, 'codex')
    showDraftProvider(FOCUSED_PANE, { hostId: mini, agentId: 'codex', providerId: 'home' })
    expect(ringLabel(renderLive())).toBe('Home relay · Balance: $45.00')
  })
})

describe('the accounts panel of a custom API', () => {
  const panel = (balance: Partial<ProviderBalance> | null, spec?: ProviderBalanceSpec) => {
    const card = apiCard({
      hostId: null,
      agentId: 'codex',
      harnessId: 'codex',
      agentName: 'Codex',
      providerId: 'relay',
      provider: provider('relay', balance, spec),
      fallbackName: 'Custom API',
    })
    return render(createElement(PlanPopover, { currentKey: card.key, api: card, close: () => {} }))
  }

  beforeEach(() => setAgents(agent('codex'), agent('claude-code', { limits: [FIVE_HOUR] })))

  it('leads with the provider marked current, then every account and Open in Usage', () => {
    const html = panel({ total: 37.5, limit: 50, scope: 'key' })
    expect(html).toContain('role="dialog"')
    expect(html.indexOf('Work relay')).toBeLessThan(html.indexOf('Claude Code'))
    expect(html).toContain('Current')
    expect(html).toContain('$12.50 / $50.00')
    expect(html).toContain('Open in Usage')
  })

  it('opens whatever the balance says', () => {
    expect(panel({ total: 0, scope: 'account' })).toContain('$0.00')
    expect(panel({ unlimited: true, scope: 'key' })).toContain('No limit')
    expect(panel({ error: 'Balance request failed (HTTP 500).' })).toContain('Refresh failed')
    expect(panel({ error: NO_BALANCE_ENDPOINT_ERROR }, { reader: 'auto' })).toContain(
      'Not supported',
    )
    expect(panel(null)).toContain('Not read yet')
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
    expect(ringLabel(html)).toBe('codex · API key')
  })
})
