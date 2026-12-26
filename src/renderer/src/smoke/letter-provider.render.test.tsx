import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentProvidersConfig, AgentProviderSelectionInput } from '@shared/agent-providers'
import type { ModelProvider } from '@shared/providers'
import type { AgentId } from '@shared/thread'
import type { Letter } from '@shared/yuyu/letter'
import type { HostRequest } from '@renderer/lib/host'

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

const request: HostRequest = ((method: string, params: unknown) =>
  answer(method, params)) as HostRequest

vi.mock('@renderer/lib/host', async (original) => ({
  ...(await original<object>()),
  host: (method: string, params: unknown) => answer(method, params),
  hostAt: (_hostId: string | null, method: string, params: unknown) => answer(method, params),
}))

const provider = (id: string, presetId: string) =>
  ({ id, presetId, endpoints: { anthropic: `https://${presetId}.example` } }) as ModelProvider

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

async function prepareLetter({
  agentId = 'claude-code' as AgentId,
  draftOn = null as string | null,
  there = null as ModelProvider | null,
  known = true,
  fromLetter = true,
} = {}) {
  vi.resetModules()
  const { loadHostModelProviders } = await import('@renderer/stores/agent-providers')
  const { awaitKey } = await import('@renderer/stores/letter')
  const { showDraftProvider } = await import('@renderer/stores/shown-provider')
  const { useViewStore } = await import('@renderer/stores/view')
  const { takeWantedFor } = await import('@renderer/stores/wanted-provider')
  const { setProviderForAgents } =
    await import('@renderer/features/settings/providers/provider-agents')
  if (there) providers.push(there)
  if (known) await loadHostModelProviders(null)
  showDraftProvider(useViewStore.getState().layout.focus, {
    hostId: draftOn,
    agentId,
    providerId: null,
  })
  if (fromLetter) awaitKey(letter)
  return { takeWantedFor, setProviderForAgents }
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
  it("pre-selects New session's agent once and leaves other agents untouched", async () => {
    const { takeWantedFor, setProviderForAgents } = await prepareLetter()
    const wanted = takeWantedFor(null, 'yuyu')
    expect(wanted).toBe('claude-code')
    // Consumed once so a later add does not re-enable it.
    expect(takeWantedFor(null, 'yuyu')).toBeNull()

    const added = provider('new', 'yuyu')
    providers.push(added)
    expect(await setProviderForAgents(null, added, [wanted!], true, request)).toBeNull()
    expect(agents).toEqual({
      'claude-code': {
        bindings: [{ ...other, contextWindow: null }, { providerId: 'new' }],
        defaultSelection: { kind: 'official' },
      },
      codex: { bindings: [] },
    })
  })

  it.each([
    ['nobody came from the letter', { fromLetter: false }, null, 'yuyu'],
    ['it is another preset', {}, null, 'deepseek'],
    ['it is added on another computer', {}, 'other-computer', 'yuyu'],
    ['New session draft is on another computer', { draftOn: 'other-computer' }, null, 'yuyu'],
    [
      'New session is on an agent that does not take custom providers',
      { agentId: 'cursor' as AgentId },
      null,
      'yuyu',
    ],
    [
      'a provider of the same preset already exists and is off',
      { there: provider('old', 'yuyu') },
      null,
      'yuyu',
    ],
    ['the provider list has not loaded yet', { known: false }, null, 'yuyu'],
  ])('does not pre-select when %s', async (_, opts, targetHostId, presetId) => {
    const { takeWantedFor } = await prepareLetter(opts)
    expect(takeWantedFor(targetHostId, presetId)).toBeNull()
  })

  it('still returns the agent when another yuyu provider is already enabled on it', async () => {
    agents['claude-code']!.bindings.push({ providerId: 'old' })
    const { takeWantedFor } = await prepareLetter({ there: provider('old', 'yuyu') })
    expect(takeWantedFor(null, 'yuyu')).toBe('claude-code')
  })

  it('opens provider settings on this computer even when the sidebar filters another host', async () => {
    vi.resetModules()
    const { useHostsStore } = await import('@renderer/stores/hosts')
    const { useSettingsHostStore } = await import('@renderer/stores/host-scope')
    const { useViewStore } = await import('@renderer/stores/view')
    const { enterKey } = await import('@renderer/stores/letter')
    await import('@renderer/features/settings/host-sections')
    const hosts = [{ id: 'other-computer', name: 'Other', connection: { state: 'online' } }]
    useHostsStore.setState({ status: { hosts } as never })
    useViewStore.setState({ hostFilter: 'other-computer' })
    enterKey()
    expect(useViewStore.getState().settings).toMatchObject({ open: true, section: 'providers' })
    expect(useSettingsHostStore.getState().hostId).toBeNull()
  })
})

describe('setProviderForAgents protocol converter trigger', () => {
  it.each([
    ['claude-code', false],
    ['codex', true],
  ] as const)(
    'for an anthropic-only provider on %s, installs converter = %s',
    async (agentId, expectedConverter) => {
      const { setProviderForAgents } = await prepareLetter({ fromLetter: false })
      const anthropicOnly = provider('anthropic-only', 'yuyu')
      providers.push(anthropicOnly)
      expect(await setProviderForAgents(null, anthropicOnly, [agentId], true, request)).toBeNull()
      expect(converterAsked).toBe(expectedConverter)
    },
  )
})
