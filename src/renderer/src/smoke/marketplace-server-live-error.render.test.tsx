import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { AgentStatus } from '@shared/agent-host'
import type { MarketServer } from '@shared/marketplace'
import type { McpServerInsight } from '@shared/mcp-insight'
import { DEFAULT_SETTINGS, type SettingsFile } from '@shared/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useMcpInsight } from '@renderer/features/marketplace/hooks'
import { ServerView, type ServerThing } from '@renderer/features/marketplace/server-view'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE, type HostScope } from '@renderer/stores/host-scope'
import { createMarketplaceStore, type MarketplaceStoreHook } from '@renderer/stores/marketplace'

const SERVER: MarketServer = {
  id: 'manual:yaak-11236',
  name: 'yaak',
  title: 'Yaak',
  source: 'manual',
  version: null,
  spec: {
    type: 'http',
    transport: 'streamable-http',
    url: 'http://127.0.0.1:64343/mcp',
    headers: [],
  },
  agents: 'all',
  on: true,
}

const CACHED_TOOLS: NonNullable<McpServerInsight['tools']> = [
  { name: 'list_requests', summary: 'Lists HTTP requests.', bytes: 180, tags: [], off: false },
  { name: 'send_request', summary: 'Sends an HTTP request.', bytes: 200, tags: [], off: false },
]

function makeThing(): ServerThing {
  return {
    item: `kept:mcp:${SERVER.id}`,
    id: SERVER.id,
    name: SERVER.title,
    line: 'Local HTTP client MCP server',
    tile: () => <span />,
    maker: null,
    entry: null,
    spec: SERVER.spec,
    kept: SERVER,
    examples: [],
    facts: [],
  }
}

function makeScope(getInsight: () => McpServerInsight) {
  const useSettings = create<{ settings: SettingsFile; update: () => Promise<void> }>(() => ({
    settings: {
      ...DEFAULT_SETTINGS,
      marketplace: { ...DEFAULT_SETTINGS.marketplace, mcp: [SERVER] },
    },
    update: vi.fn(async () => undefined),
  }))

  const useAgents = create(() => ({
    order: ['codex'] as const,
    byId: {
      codex: {
        id: 'codex',
        name: 'Codex',
        available: true,
        enabled: true,
        skills: true,
        capabilities: { mcpHttp: true },
      } as unknown as AgentStatus,
    },
  }))

  const request = vi.fn(async (method: string) => {
    if (method === 'market.mcpInsight') return [getInsight()]
    return {}
  })

  const useMarketplace: MarketplaceStoreHook = createMarketplaceStore(
    request as never,
    vi.fn().mockResolvedValue(undefined) as never,
  )

  const scope = {
    ...LOCAL_SCOPE,
    hostId: null,
    request,
    useSettingsStore: useSettings,
    useAgentsStore: useAgents,
    useMarketplaceStore: useMarketplace,
  } as unknown as HostScope

  return { scope, useMarketplace, request }
}

beforeEach(() => {
  applyLanguage('en')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('shows live mcpRouter error standing instead of Connected when cached tools exist and no check ran (#11236)', async () => {
  const errorInsight: McpServerInsight = {
    serverId: SERVER.id,
    state: {
      state: 'error',
      reason: 'Streamable HTTP error: Failed to open SSE stream: Conflict',
      at: 1_700_000_000_000,
    },
    tools: CACHED_TOOLS,
    agents: [],
    changes: null,
  }
  const { scope } = makeScope(() => errorInsight)

  render(
    <TooltipProvider>
      <HostScopeContext.Provider value={scope}>
        <ServerView
          thing={makeThing()}
          tab="installed"
          back={{ label: 'Back', onBack: () => {} }}
        />
      </HostScopeContext.Provider>
    </TooltipProvider>,
  )

  expect(
    await screen.findByText('Streamable HTTP error: Failed to open SSE stream: Conflict'),
  ).toBeTruthy()
  expect(screen.getAllByText('Can’t connect').length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.queryByText('Connected')).toBeNull()
})

it('overrides a stale connected check when live mcpRouter insight reports an error, and clears once healthy (#11236)', async () => {
  let insight: McpServerInsight = {
    serverId: SERVER.id,
    state: { state: 'error', reason: 'fetch failed', at: 1_700_000_000_000 },
    tools: CACHED_TOOLS,
    agents: [],
    changes: null,
  }
  const { scope, useMarketplace } = makeScope(() => insight)
  useMarketplace.getState().mcpCheckChanged(SERVER.id, {
    state: 'connected',
    tools: 2,
    startMs: 5,
    initializeMs: 5,
    toolsMs: 5,
  })

  render(
    <TooltipProvider>
      <HostScopeContext.Provider value={scope}>
        <ServerView
          thing={makeThing()}
          tab="installed"
          back={{ label: 'Back', onBack: () => {} }}
        />
      </HostScopeContext.Provider>
    </TooltipProvider>,
  )

  expect(await screen.findByText('fetch failed')).toBeTruthy()
  expect(screen.getAllByText('Can’t connect').length).toBeGreaterThan(0)
  expect(screen.queryByText('Connected')).toBeNull()

  // Once the router state recovers and polling refreshes, Connected returns.
  insight = {
    serverId: SERVER.id,
    state: { state: 'running', instances: 1 },
    tools: CACHED_TOOLS,
    agents: [],
    changes: null,
  }
  await act(async () => {
    // Trigger useMcpInsight refresh via visibilitychange.
    document.dispatchEvent(new Event('visibilitychange'))
  })

  await waitFor(() => {
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.queryByText('fetch failed')).toBeNull()
  })
})

it('distinguishes a successful retry from a session reconnect until the next failure', async () => {
  const failed = { state: 'error' as const, reason: 'fetch failed', at: 1_700_000_000_000 }
  let insight: McpServerInsight = {
    serverId: SERVER.id,
    state: failed,
    tools: CACHED_TOOLS,
    agents: [],
    changes: null,
  }
  const { scope, useMarketplace, request } = makeScope(() => insight)
  const { mcpCheckChanged } = useMarketplace.getState()
  const success = { state: 'connected' as const, tools: 2, startMs: 5, initializeMs: 5, toolsMs: 5 }
  mcpCheckChanged(SERVER.id, success)
  render(
    <TooltipProvider>
      <HostScopeContext.Provider value={scope}>
        <ServerView
          thing={makeThing()}
          tab="installed"
          back={{ label: 'Back', onBack: () => {} }}
        />
      </HostScopeContext.Provider>
    </TooltipProvider>,
  )

  await screen.findByText('fetch failed')
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  })
  expect(request).toHaveBeenCalledWith('market.checkMcp', { serverId: SERVER.id })
  // The request only starts a check. Its reply must not surface the cached success.
  expect(screen.queryAllByText('Connection check passed')).toHaveLength(0)
  act(() => mcpCheckChanged(SERVER.id, { state: 'checking' }))
  act(() => mcpCheckChanged(SERVER.id, { ...success }))
  expect((await screen.findAllByText('Connection check passed')).length).toBeGreaterThan(0)
  expect(screen.getByText('Last session error')).toBeTruthy()
  expect(screen.getByText(/fetch failed/)).toBeTruthy()
  expect(screen.queryByText('Connected')).toBeNull()
  expect(screen.queryAllByText('Can’t connect')).toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()

  // The same error reported again is a new failure, even if the message is unchanged.
  insight = { ...insight, state: { ...failed, at: failed.at + 1 } }
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.getAllByText('Can’t connect').length).toBeGreaterThan(0)
  expect(screen.queryAllByText('Connection check passed')).toHaveLength(0)
})

it('recovers a successful check after the window closed without hiding newer failures', async () => {
  const failed = { state: 'error' as const, reason: 'fetch failed', at: 1_700_000_000_000 }
  let insight: McpServerInsight = {
    serverId: SERVER.id,
    state: failed,
    tools: CACHED_TOOLS,
    agents: [],
    changes: null,
  }
  const show = (scope: HostScope) =>
    render(
      <TooltipProvider>
        <HostScopeContext.Provider value={scope}>
          <ServerView
            thing={makeThing()}
            tab="installed"
            back={{ label: 'Back', onBack: () => {} }}
          />
        </HostScopeContext.Provider>
      </TooltipProvider>,
    )
  const first = makeScope(() => insight)
  const windowView = show(first.scope)
  const retry = await screen.findByRole('button', { name: 'Retry' })
  await act(async () => {
    fireEvent.click(retry)
  })
  expect(first.request).toHaveBeenCalledWith('market.checkMcp', { serverId: SERVER.id })
  windowView.unmount()

  // The check finished with no window listening. Only the host snapshot survives.
  const next = makeScope(() => insight)
  next.request.mockResolvedValueOnce({
    [SERVER.id]: {
      state: 'connected',
      tools: 2,
      startMs: 5,
      initializeMs: 5,
      toolsMs: 5,
      sessionErrorAt: failed.at,
    },
  })
  await next.useMarketplace.getState().loadMcpChecks()
  show(next.scope)
  expect(await screen.findByText('Last session error')).toBeTruthy()
  expect(screen.getAllByText('Connection check passed').length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()

  insight = { ...insight, state: { ...failed, at: failed.at + 1 } }
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.queryAllByText('Connection check passed')).toHaveLength(0)
})

it('shares an offline insight read only for the same computer and server', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<McpServerInsight[]>()
  const request = vi.fn(() => pending.promise)
  const { scope } = makeScope(() => {
    throw new Error('unexpected request')
  })
  const watch = (hostId: string | null, id = SERVER.id) => {
    const value: HostScope = { ...scope, hostId, request: request as never }
    return renderHook(() => useMcpInsight({ ...SERVER, id }), {
      wrapper: ({ children }) => (
        <HostScopeContext.Provider value={value}>{children}</HostScopeContext.Provider>
      ),
    })
  }
  const first = watch(null)
  const second = watch(null)
  const other = watch('studio')
  const another = watch(null, 'another')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180_000)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(request).toHaveBeenCalledTimes(3)
  other.unmount()
  another.unmount()
  const insight: McpServerInsight = {
    serverId: SERVER.id,
    agents: [],
    tools: [],
    changes: null,
    state: { state: 'idle' },
  }
  await act(async () => pending.resolve([insight]))
  expect(first.result.current).toEqual(insight)
  expect(second.result.current).toEqual(insight)
  const next = Promise.withResolvers<McpServerInsight[]>()
  request.mockReturnValue(next.promise)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000)
  })
  expect(request).toHaveBeenCalledTimes(4)
  await act(async () => next.resolve([insight]))
})
