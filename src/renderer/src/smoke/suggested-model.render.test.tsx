import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentOptions } from '@shared/agent-host'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import type { AgentId, ConfigOption } from '@shared/thread'
import { useSuggestedModelLabel } from '@renderer/features/agents/suggested-model'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { seedStores } from './fixtures'

const CLAUDE = 'claude-code' as AgentId
const OWN_MODEL = encodeProviderModelChoice('relay', 'vendor/big-1')

const options = (name: string): Partial<Record<AgentId, AgentOptions>> => ({
  [CLAUDE]: {
    agentId: CLAUDE,
    config: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'opus',
        choices: [{ value: 'opus', name }],
      } as ConfigOption,
    ],
    levels: {},
    remembered: {},
    observedAt: 1,
  },
})

const host = (model: string) => ({
  providers: [
    { id: 'relay', name: 'Relay', models: [{ id: 'vendor/big-1', name: model }] },
  ] as never,
  configs: {},
  loaded: true,
  loading: false,
})

beforeEach(() => {
  seedStores()
  act(() => {
    useAgentOptionsStore.setState({
      byId: options('Opus here'),
      hosts: { studio: options('Opus there') },
    })
    useAgentProvidersStore.setState({
      byHost: { __local__: host('Big One'), studio: host('Big One there') },
    })
  })
})
afterEach(cleanup)

it('names the model a role suggests, also one of a provider, as the computer has it', () => {
  const { result, rerender } = renderHook(({ hostId }) => useSuggestedModelLabel(hostId), {
    initialProps: { hostId: null as string | null },
  })
  expect(result.current(CLAUDE, 'opus')).toBe('Opus here')
  expect(result.current(CLAUDE, OWN_MODEL)).toBe('Relay · Big One')
  // A role may suggest a model for whichever agent runs it.
  expect(result.current(undefined, OWN_MODEL)).toBe('Relay · Big One')
  expect(result.current(CLAUDE, 'unlisted')).toBe('unlisted')
  expect(result.current(CLAUDE, undefined)).toBeNull()

  rerender({ hostId: 'studio' })
  expect(result.current(CLAUDE, 'opus')).toBe('Opus there')
  expect(result.current(CLAUDE, OWN_MODEL)).toBe('Relay · Big One there')
})
