import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { AgentProvidersConfig, AgentProviderSelectionInput } from '@shared/agent-providers'
import type { ModelProvider } from '@shared/providers'
import type { AgentId } from '@shared/thread'
import type { Letter } from '@shared/yuyu/letter'

/** What the host keeps: its providers, and which of them each agent has on. */
let providers: ModelProvider[]
let agents: Record<string, AgentProvidersConfig>
let converterAsked: boolean

const answers: Record<string, (params: never) => unknown> = {
  'providers.list': () => providers,
  'agentProviders.listAll': () => agents,
  'agentProviders.get': ({ agentId }: { agentId: string }) => agents[agentId] ?? { bindings: [] },
  'agentProviders.setSelected': ({
    agentId,
    selections,
  }: {
    agentId: string
    selections: AgentProviderSelectionInput[]
  }) => (agents[agentId] = { ...agents[agentId], bindings: selections }),
  'protocolBridge.ensure': () => {
    converterAsked = true
    return { state: 'idle' }
  },
}
const answer = (method: string, params: unknown) =>
  Promise.resolve(structuredClone(answers[method]?.(params as never)))

vi.mock('@renderer/lib/host', async (original) => ({
  ...(await original<object>()),
  host: (method: string, params: unknown) => answer(method, params),
  hostAt: (_hostId: string | null, method: string, params: unknown) => answer(method, params),
}))

const provider = (id: string, presetId: string) =>
  ({ id, presetId, endpoints: { anthropic: `https://${presetId}.example` } }) as ModelProvider
const signedIn = (id: string, name: string) =>
  ({
    id,
    harnessId: id,
    name,
    state: 'ready',
    signIn: 'signed-in',
    account: { kind: 'account', label: 'Max' },
  }) as unknown as AgentStatus
const letter: Letter = {
  id: 'letter-2026',
  status: 'available',
  amount: '5.00',
  currency: 'CNY',
  validHours: 72,
  endsAt: Date.now() + 3_600_000,
  expiresAt: null,
}
const other = { providerId: 'p1', mainModel: 'a', fastModel: 'b', subagentModel: null }

/** New session is on Claude Code, its user leaves from the letter, and adds what they came for. */
async function connect({
  agentId = 'claude-code' as AgentId,
  added = provider('new', 'yuyu'),
  hostId = null as string | null,
  draftOn = null as string | null,
  there = null as ModelProvider | null,
  known = true,
  fromLetter = true,
} = {}) {
  vi.resetModules()
  vi.stubGlobal('window', { kettu: { client: 'desktop' } })
  const { useAgentsStore } = await import('@renderer/stores/agents')
  const { loadHostModelProviders } = await import('@renderer/stores/agent-providers')
  const { awaitKey } = await import('@renderer/stores/letter')
  const { showDraftProvider } = await import('@renderer/stores/shown-provider')
  const { useViewStore } = await import('@renderer/stores/view')
  const { turnOnForAgents } = await import('./turn-on-for-agents')
  const byId = {
    'claude-code': signedIn('claude-code', 'Claude Code'),
    codex: signedIn('codex', 'Codex'),
    cursor: signedIn('cursor', 'Cursor'),
  }
  const listed = { byId, order: Object.keys(byId) as AgentId[] }
  useAgentsStore.setState({ ...listed, loaded: true, hosts: { 'other-computer': listed } })
  if (there) providers.push(there)
  if (known) await loadHostModelProviders(null)
  showDraftProvider(useViewStore.getState().layout.focus, {
    hostId: draftOn,
    agentId,
    providerId: null,
  })
  if (fromLetter) awaitKey(letter)
  providers.push(added)
  return { ready: await turnOnForAgents(hostId, added), turnOnForAgents }
}

beforeEach(() => {
  providers = [provider('p1', 'deepseek')]
  agents = {
    'claude-code': { bindings: [other], defaultSelection: { kind: 'official' } },
    codex: { bindings: [] },
  }
  converterAsked = false
})

describe('a provider connected from the letter', () => {
  it("is turned on for New session's agent alone, beside what it had", async () => {
    const { ready, turnOnForAgents } = await connect()
    expect(ready).toEqual(['Claude Code'])
    expect(agents).toEqual({
      'claude-code': {
        bindings: [{ ...other, contextWindow: null }, { providerId: 'new' }],
        defaultSelection: { kind: 'official' },
      },
      codex: { bindings: [] },
    })
    // Once: its user may turn it off, and add another later on.
    expect(await turnOnForAgents(null, provider('later', 'yuyu'))).toEqual([])
  })

  it.each([
    ['nobody came from the letter', { fromLetter: false }],
    ['it is another provider', { added: provider('new', 'deepseek') }],
    ['it was added on another computer', { hostId: 'other-computer' }],
    ['New session was on another computer', { draftOn: 'other-computer' }],
    ['New session was on an agent that takes none', { agentId: 'cursor' as AgentId }],
    ['one is there that its user may have turned off', { there: provider('old', 'yuyu') }],
    ['nobody can say yet what is there', { known: false }],
  ])('changes nothing when %s', async (_, how) => {
    const before = structuredClone(agents)
    expect((await connect(how)).ready).toEqual([])
    expect(agents).toEqual(before)
  })

  // The provider here speaks Claude Code's protocol alone.
  it.each([
    ['claude-code', false],
    ['codex', true],
  ])('fetches the converter for %s: %s', async (agentId, needed) => {
    expect((await connect({ agentId: agentId as AgentId })).ready).toHaveLength(1)
    expect(converterAsked).toBe(needed)
  })

  it('is asked for on this computer, where its form is, with the window on another', async () => {
    vi.resetModules()
    vi.stubGlobal('window', { kettu: { client: 'desktop' } })
    const { useHostsStore } = await import('@renderer/stores/hosts')
    const { useSettingsHostStore } = await import('@renderer/stores/host-scope')
    const { useViewStore } = await import('@renderer/stores/view')
    const { enterKey } = await import('@renderer/stores/letter')
    await import('../host-sections')
    const hosts = [{ id: 'other-computer', name: 'Other', connection: { state: 'online' } }]
    useHostsStore.setState({ status: { hosts } as never })
    useViewStore.setState({ hostFilter: 'other-computer' })
    enterKey()
    expect(useViewStore.getState().settings).toMatchObject({ open: true, section: 'providers' })
    expect(useSettingsHostStore.getState().hostId).toBeNull()
  })

  it('is turned on beside one that is on', async () => {
    agents['claude-code']!.bindings.push({ providerId: 'old' })
    expect((await connect({ there: provider('old', 'yuyu') })).ready).toEqual(['Claude Code'])
  })
})
