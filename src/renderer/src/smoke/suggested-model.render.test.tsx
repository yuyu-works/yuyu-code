import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentOptions } from '@shared/agent-host'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import type { AgentId, ConfigOption } from '@shared/thread'
import { useSuggestedModelLabel } from '@renderer/features/agents/suggested-model'
import { usePreparedCommands } from '@renderer/features/session/new-session/use-prepared-commands'
import { forgetHostCommandRefs } from '@renderer/stores/command-refs'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { seedStores } from './fixtures'

const BASE_KETTU = window.kettu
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
afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: BASE_KETTU, configurable: true })
  forgetHostCommandRefs('studio')
  useAgentOptionsStore.setState({ prepared: null })
  vi.restoreAllMocks()
})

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

it('reports failed state when prepared slash commands fail to load and clears it on retry', async () => {
  const hash = 'a'.repeat(64)
  let calls = 0
  const hostRequest = vi.fn(async (_hostId: string, method: string) => {
    if (method !== 'sessions.preparedCommands') return undefined
    calls += 1
    if (calls === 1) throw new Error('network timeout')
    return { hash, commands: [{ name: 'plan', description: 'Plan' }] }
  })
  const hostsProxy = new Proxy(BASE_KETTU.hosts, {
    get(target, prop, receiver) {
      if (prop === 'request') return hostRequest
      return Reflect.get(target, prop, receiver)
    },
  })
  const kettuProxy = new Proxy(BASE_KETTU, {
    get(target, prop, receiver) {
      if (prop === 'hosts') return hostsProxy
      return Reflect.get(target, prop, receiver)
    },
  })
  Object.defineProperty(window, 'kettu', { value: kettuProxy, configurable: true })

  act(() => {
    useAgentOptionsStore.setState({
      prepared: {
        key: 'studio:claude',
        hostId: 'studio',
        agentId: CLAUDE,
        parentId: null,
        opening: false,
        error: null,
        summary: {
          id: 'prep-1',
          agentId: CLAUDE,
          prepared: { commandsHash: hash, notices: [] },
        } as never,
      },
    })
  })

  const { result } = renderHook(() => usePreparedCommands('studio', CLAUDE))
  await waitFor(() => {
    expect(hostRequest).toHaveBeenCalledTimes(1)
    expect(result.current.loading).toBe(false)
  })
  expect(result.current.commands).toBeUndefined()
  expect(result.current.failed).toBe(true)

  act(() => result.current.retry())
  await waitFor(() => {
    expect(result.current.commands).toEqual([{ name: 'plan', description: 'Plan' }])
  })
  expect(result.current.loading).toBe(false)
  expect(result.current.failed).toBe(false)
})
