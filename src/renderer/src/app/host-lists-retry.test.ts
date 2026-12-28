// @vitest-environment happy-dom
// What a window does when another host's first reads fail while its connection stays open (#10867).

import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { HostSessionChange } from '@shared/host-sessions'
import { evaluateSwitchAgentAvailability } from '@shared/limit-reached-notice'

const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

type Answer = (hostId: string, method: string, params: unknown) => unknown

const timeout = (): Promise<never> =>
  Promise.reject(Object.assign(new Error('The remote host did not answer'), { code: 'timeout' }))

const session = (id: string) => ({
  id,
  agentId: 'codex',
  projectPath: '/repo',
  title: id,
  status: 'ready',
  attention: null,
  createdAt: 1,
  updatedAt: 1,
  parentId: null,
  origin: 'user',
  subagent: null,
  routine: null,
})

const project = (name: string) => ({ path: `/${name}`, name, lastOpenedAt: 1, missing: false })

const load = () =>
  Promise.all([
    import('./host-sessions'),
    import('./list-reads'),
    import('@renderer/stores/hosts'),
    import('@renderer/stores/sessions'),
    import('@renderer/stores/projects'),
    import('@renderer/stores/agents'),
  ])

async function setup(answer: Answer) {
  vi.resetModules()
  let listener: (hostId: string, change: HostSessionChange) => void = () => {}
  const asked: { hostId: string; method: string; at: number }[] = []
  const status = {
    self: { id: 'self', name: 'Local', platform: 'darwin', version: '0.1.0' },
    hosts: [HOST_A, HOST_B].map((id) => ({
      id,
      name: id.slice(0, 1),
      platform: 'linux',
      connection: { state: 'online', relay: 'self', features: [] },
    })),
  }
  window.kettu = {
    hosts: {
      onSession: (next: typeof listener) => {
        listener = next
        return () => {}
      },
      request: async (hostId: string, method: string, params: unknown) => {
        asked.push({ hostId, method, at: Date.now() })
        const given = await answer(hostId, method, params)
        return given === undefined ? [] : given
      },
      status: async () => status,
    },
  } as never
  const [lists, reads, { useHostsStore }, { useSessionsStore }, { useProjectsStore }, agents] =
    await load()
  const { hostAt } = await import('@renderer/lib/host')
  useHostsStore.setState({ status: status as never })
  const handlers = {
    event: vi.fn(),
    connected: vi.fn(),
    opened: vi.fn(),
    closed: vi.fn(),
    resync: vi.fn(),
  }
  lists.initHostSessions(handlers)
  return {
    ...reads,
    handlers,
    agents,
    settingsFor: (hostId: string) =>
      agents.createAgentsStore((method, params) => hostAt(hostId, method, params), { hostId }),
    listed: lists.hostListed,
    failed: lists.hostListsFailed,
    emit: (hostId: string, kind: 'open' | 'closed') => listener(hostId, { kind }),
    forget: (hostId: string) =>
      useHostsStore.setState({
        status: { ...status, hosts: status.hosts.filter((h) => h.id !== hostId) } as never,
      }),
    sessions: () => Object.keys(useSessionsStore.getState().byId),
    projects: () => useProjectsStore.getState().projects.map((p) => p.name),
    times: (method: string, hostId = HOST_A) =>
      asked.filter((a) => a.method === method && a.hostId === hostId).map((a) => a.at),
  }
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

// The first load compiles the stores, which on a busy computer takes longer than a test may.
beforeAll(async () => {
  window.kettu = {} as never
  await load()
}, 60_000)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'kettu')
})

/** Fails a method's first `times` calls on every host. */
function failing(method: string, times: number): Answer {
  let left = times
  return (_hostId, asked) => {
    if (asked === method && left-- > 0) return timeout()
    if (asked === 'sessions.list') return [session('s1')]
    if (asked === 'projects.list') return [project('p1')]
    return undefined
  }
}

it.each([1, 4])('restores everything once after %i failed reads', async (times) => {
  const env = await setup(failing('projects.list', times))
  env.emit(HOST_A, 'open')
  await wait(0)
  expect(env.failed(HOST_A)).toBe(true)
  expect(env.handlers.opened).not.toHaveBeenCalled()
  await wait(60_000)
  expect(env.handlers.opened.mock.calls).toEqual([[HOST_A]])
  expect(env.listed(HOST_A)).toBe(true)
  expect(env.failed(HOST_A)).toBe(false)
  expect(env.sessions()).toEqual([`kettu-host:${HOST_A}:s1`])
  expect(env.projects()).toEqual(['p1'])
  // Read once more than it failed, and never again after that.
  expect(env.times('projects.list')).toHaveLength(times + 1)
})

it('waits longer after each failure, up to about half a minute, and keeps what was loaded', async () => {
  let down = false
  const env = await setup((_hostId, method) => {
    if (method === 'sessions.list') return down ? timeout() : [session('s1')]
    return method === 'projects.list' ? [project('p1')] : undefined
  })
  env.emit(HOST_A, 'open')
  await wait(0)
  down = true
  env.emit(HOST_A, 'closed')
  env.emit(HOST_A, 'open')
  await wait(300_000)
  const at = env.times('sessions.list').slice(1)
  const pauses = at.slice(1).map((time, i) => time - at[i]!)
  expect(pauses[0]).toBeGreaterThanOrEqual(500)
  expect(pauses[0]).toBeLessThanOrEqual(1_500)
  expect(Math.max(...pauses)).toBeLessThanOrEqual(30_000)
  expect(pauses.at(-1)).toBeGreaterThanOrEqual(15_000)
  expect(env.failed(HOST_A)).toBe(true)
  expect(env.handlers.opened).toHaveBeenCalledTimes(1)
  expect(env.sessions()).toEqual([`kettu-host:${HOST_A}:s1`])
  expect(env.projects()).toEqual(['p1'])
})

it('stops when the connection ends or the host is removed between two tries', async () => {
  const env = await setup((_hostId, method) =>
    method === 'sessions.list' || method === 'agents.list' ? timeout() : undefined,
  )
  env.emit(HOST_A, 'open')
  env.emit(HOST_B, 'open')
  await wait(0)
  env.emit(HOST_A, 'closed')
  env.forget(HOST_B)
  await wait(120_000)
  for (const hostId of [HOST_A, HOST_B]) {
    expect(env.times('sessions.list', hostId)).toHaveLength(1)
    expect(env.times('agents.list', hostId)).toHaveLength(1)
    expect(env.failed(hostId)).toBe(false)
  }
  expect(env.useListReads.getState().failed).toEqual({})
  expect(env.handlers.opened).not.toHaveBeenCalled()
})

it('drops a retry of the old connection that answers after the new one', async () => {
  let late: (sessions: unknown) => void = () => {}
  let call = 0
  const env = await setup((_hostId, method) => {
    if (method !== 'sessions.list') return undefined
    call += 1
    if (call === 1) return timeout()
    if (call === 2) return new Promise((resolve) => (late = resolve))
    return [session('new')]
  })
  env.emit(HOST_A, 'open')
  await wait(2_000)
  expect(call).toBe(2)
  env.emit(HOST_A, 'closed')
  env.emit(HOST_A, 'open')
  await wait(0)
  late([session('old')])
  await wait(60_000)
  expect(env.sessions()).toEqual([`kettu-host:${HOST_A}:new`])
  expect(env.handlers.opened).toHaveBeenCalledTimes(1)
  expect(call).toBe(3)
})

it('reads now when the user asks, without a second read beside it', async () => {
  let down = true
  const env = await setup((_hostId, method) =>
    method === 'projects.list' && down ? timeout() : undefined,
  )
  env.emit(HOST_A, 'open')
  await wait(20_000)
  expect(env.useListReads.getState().failed[HOST_A]).toEqual(['lists'])
  const before = env.times('projects.list').length
  down = false
  await Promise.all([env.retryLists(HOST_A), env.retryLists(HOST_A)])
  expect(env.handlers.opened).toHaveBeenCalledTimes(1)
  await wait(60_000)
  expect(env.times('projects.list')).toHaveLength(before + 1)
  expect(env.useListReads.getState().failed).toEqual({})
})

it('reads the agents again on their own', async () => {
  const env = await setup(failing('agents.list', 2))
  env.emit(HOST_A, 'open')
  await wait(0)
  expect(env.handlers.opened).toHaveBeenCalledTimes(1)
  expect(env.useListReads.getState().failed[HOST_A]).toEqual(['agents'])
  await wait(10_000)
  expect(env.times('agents.list')).toHaveLength(3)
  expect(env.times('sessions.list')).toHaveLength(1)
  expect(env.useListReads.getState().failed).toEqual({})
})

const agent = (id: string) =>
  ({
    id: 'codex',
    harnessId: 'codex',
    account: { kind: 'account', id, label: 'Test', email: null },
    state: 'ready',
  }) as AgentStatus

it('keeps cached agents out of limit retries until this connection answers', async () => {
  const fresh = Promise.withResolvers<AgentStatus[]>()
  const late = Promise.withResolvers<AgentStatus[]>()
  const env = await setup((hostId, method) => {
    if (hostId !== HOST_A) return undefined
    if (method === 'agents.list') return fresh.promise
    if (method === 'agents.checkUpdates') return late.promise
  })
  const { useAgentsStore, setHostAgents, checkHostAgentUpdates, isCurrentAgentChoice } = env.agents
  const availability = () => {
    const { hosts, hostsLoaded } = useAgentsStore.getState()
    return evaluateSwitchAgentAvailability({
      origin: 'user',
      status: 'ready',
      lastTurnReason: 'limit',
      currentAgentId: 'claude-code',
      candidates: hosts[HOST_A]!.order.map((id) => ({ id, startable: true })),
      agentsLoaded: hostsLoaded[HOST_A] === true,
    })
  }
  const previous = agent('previous')
  setHostAgents(HOST_A, [previous])
  setHostAgents(HOST_B, [agent('other')])
  expect(availability().available).toBe(true)
  expect(isCurrentAgentChoice(HOST_A, previous)).toBe(true)
  expect(isCurrentAgentChoice(HOST_B, previous)).toBe(false)
  const updating = checkHostAgentUpdates(HOST_A)
  env.emit(HOST_A, 'closed')
  expect(availability()).toMatchObject({ reason: 'loading_agents' })
  env.emit(HOST_A, 'open')
  await wait(0)
  expect(useAgentsStore.getState().hostsLoaded[HOST_B]).toBe(true)
  expect(availability()).toMatchObject({ reason: 'loading_agents' })
  expect(isCurrentAgentChoice(HOST_A, previous)).toBe(false)
  late.resolve([agent('late')])
  await expect(updating).rejects.toThrow('superseded')
  expect(availability()).toMatchObject({ reason: 'loading_agents' })
  const choice = agent('current')
  fresh.resolve([choice])
  await wait(0)
  expect(availability().available).toBe(true)
  expect(isCurrentAgentChoice(HOST_A, previous)).toBe(false)
  expect(isCurrentAgentChoice(HOST_A, choice)).toBe(true)
  env.agents.hostAgentChanged(HOST_A, agent('replacement'))
  expect(isCurrentAgentChoice(HOST_A, choice)).toBe(false)
})

it('ignores an earlier agent list even when the host opens again without a close', async () => {
  const old = Promise.withResolvers<unknown[]>()
  const current = Promise.withResolvers<unknown[]>()
  let call = 0
  const env = await setup((_hostId, method) => {
    if (method === 'agents.list') return ++call === 1 ? old.promise : current.promise
  })
  const state = env.agents.useAgentsStore.getState
  env.agents.setHostAgents(HOST_A, [])
  const previous = env.agents.readHostAgents(HOST_A)
  env.emit(HOST_A, 'open')
  expect(state().hostsLoaded[HOST_A]).toBeUndefined()
  current.resolve([{ id: 'codex', harnessId: 'codex', name: 'Current' }])
  await wait(0)
  old.resolve([{ id: 'codex', harnessId: 'codex', name: 'Old' }])
  await previous
  expect(state().hosts[HOST_A]?.byId.codex?.name).toBe('Current')
})

it('does not roll back a newer agent list when a settings read answers last', async () => {
  const old = Promise.withResolvers<AgentStatus[]>()
  const current = { id: 'codex', harnessId: 'codex', name: 'Current' } as AgentStatus
  const env = await setup((_hostId, method) =>
    method === 'agents.check' ? old.promise : [current],
  )
  const settings = env.settingsFor(HOST_A)
  const checking = settings.getState().check()
  await env.agents.readHostAgents(HOST_A)
  old.resolve([])
  await checking
  expect(env.agents.isCurrentAgentChoice(HOST_A, current)).toBe(true)
  expect(settings.getState().byId.codex).toBe(current)
})

it('keeps account changes and removals ahead of a late environment reload', async () => {
  const old = Promise.withResolvers<AgentStatus[]>()
  const { agents, settingsFor } = await setup((_hostId, method) =>
    method === 'agents.reloadEnvironment' ? old.promise : undefined,
  )
  const settings = settingsFor(HOST_A)
  const previous = agent('previous')
  const current = agent('current')
  const removed = { ...agent('removed'), id: 'codex~removed' } as const
  const untouched = { ...agent('untouched'), id: 'codex~other' } as const
  agents.setHostAgents(HOST_A, [previous, removed])
  settings.getState().setAll([previous, removed])
  const loading = settings.getState().reloadEnvironment()
  agents.hostAgentChanged(HOST_A, current)
  settings.getState().setOne(current)
  agents.hostAgentRemoved(HOST_A, removed.id)
  settings.getState().remove(removed.id)

  const seen: AgentStatus[] = []
  const stop = settings.subscribe(({ byId }) => {
    if (byId.codex) seen.push(byId.codex)
  })
  old.resolve([previous, removed, untouched])
  await loading
  stop()
  expect(seen).not.toContain(previous)
  expect(agents.isCurrentAgentChoice(HOST_A, previous)).toBe(false)
  expect(agents.isCurrentAgentChoice(HOST_A, current)).toBe(true)
  for (const list of [settings.getState(), agents.useAgentsStore.getState().hosts[HOST_A]!]) {
    expect(list.byId.codex).toBe(current)
    expect(list.byId[removed.id]).toBeUndefined()
    expect(list.byId[untouched.id]).toBe(untouched)
  }
})

it('preserves events across overlapping reads but accepts a list requested afterward', async () => {
  const old = Promise.withResolvers<AgentStatus[]>()
  const check = Promise.withResolvers<AgentStatus[]>()
  const latest = agent('latest')
  let first = true
  const { agents } = await setup((_hostId, method) => {
    if (method === 'agents.checkUpdates') return check.promise
    if (method === 'agents.list') return first ? old.promise : [latest]
  })
  const reading = agents.readHostAgents(HOST_A)
  const checking = agents.checkHostAgentUpdates(HOST_A)
  const current = agent('current')
  const removed = { ...agent('removed'), id: 'codex~removed' } as const
  agents.hostAgentChanged(HOST_A, current)
  agents.hostAgentRemoved(HOST_A, removed.id)
  old.resolve([removed])
  await reading
  expect(agents.isCurrentAgentChoice(HOST_A, current)).toBe(true)
  expect(agents.isCurrentAgentChoice(HOST_A, removed)).toBe(false)
  check.resolve([agent('previous'), removed])
  expect(await checking).toEqual([current])
  expect(agents.isCurrentAgentChoice(HOST_A, current)).toBe(true)

  first = false
  await agents.readHostAgents(HOST_A)
  expect(agents.isCurrentAgentChoice(HOST_A, latest)).toBe(true)
})

it('does not ask every host again at the same moment', async () => {
  const random = vi.spyOn(Math, 'random')
  const env = await setup((_hostId, method) => (method === 'sessions.list' ? timeout() : undefined))
  random.mockReturnValue(0.1)
  env.emit(HOST_A, 'open')
  await wait(0)
  random.mockReturnValue(0.9)
  env.emit(HOST_B, 'open')
  await wait(1_600)
  expect(env.times('sessions.list', HOST_A)[1]).not.toBe(env.times('sessions.list', HOST_B)[1])
})

it('watches a session, its git and its files again when that times out too', async () => {
  const left: Record<string, number> = {
    'sessions.watch': 2,
    'git.status': 2,
    'files.watch': 2,
  }
  const env = await setup((_hostId, method) => {
    if (method in left && left[method]!-- > 0) return timeout()
    if (method === 'sessions.list') return [session('s1')]
    return undefined
  })
  const [threads, git, files, { onHost }, { learnSessionHosts }] = await Promise.all([
    import('@renderer/stores/threads'),
    import('@renderer/stores/git'),
    import('@renderer/stores/files'),
    import('@renderer/lib/host-paths'),
    import('@renderer/lib/host'),
  ])
  const path = onHost(HOST_A, '/repo')
  learnSessionHosts(HOST_A, ['s1'])
  env.handlers.opened.mockImplementation(() => {
    threads.rewatchAll()
    git.rewatchGit(HOST_A)
    files.rewatchFiles(HOST_A)
  })
  // Shown before the connection opened, as after a drop.
  left['sessions.watch'] = left['git.status'] = left['files.watch'] = 0
  void threads.focusSession('s1')
  git.showProjects([path])
  const stop = files.watchFiles(path)
  await wait(0)
  left['sessions.watch'] = left['git.status'] = left['files.watch'] = 2
  const before = ['sessions.watch', 'git.status', 'files.watch'].map((m) => env.times(m).length)
  env.emit(HOST_A, 'open')
  await wait(60_000)
  const after = ['sessions.watch', 'git.status', 'files.watch'].map((m) => env.times(m).length)
  expect(after.map((count, i) => count - before[i]!)).toEqual([3, 3, 3])
  stop()
  git.showProjects([])
})
