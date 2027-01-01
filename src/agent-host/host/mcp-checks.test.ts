import { describe, expect, it } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { McpCheck } from '@shared/mcp-discovery'
import type { McpRunState } from '@shared/mcp-insight'
import { McpCheckTracker } from './mcp-checks'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function stdioServer(id: string, command = '/opt/homebrew/bin/rea', on = true): MarketServer {
  return {
    id,
    name: id,
    title: id,
    source: 'manual',
    version: null,
    spec: { type: 'stdio', command, args: [], env: [] },
    agents: 'all',
    on,
  }
}

describe('McpCheckTracker', () => {
  it.each(['old first', 'new first', 'reinstalled'])(
    'isolates replaced checks: %s',
    async (order) => {
      const id = 'manual:rea'
      const tracker = new McpCheckTracker({
        servers: () => [stdioServer(id)],
        heldCheck: () => null,
        hasHeldKeys: () => false,
        sessionFolder: () => null,
        routerState: () => ({ state: 'running', instances: 1 }),
        knownTools: () => null,
        check: async () => ({ state: 'error', reason: 'cannot-connect' }),
        changed: () => {},
      })
      const a = deferred<McpCheck>()
      const b = deferred<McpCheck>()
      const listed: string[] = []
      const calls: string[] = []
      const run = (address: string, check: typeof a) =>
        tracker.run(id, async (current) => {
          calls.push(address)
          const result = await check.promise
          if (current()) listed.push(address)
          return result
        })
      const first = run('a', a)
      expect(run('a', a)).toBe(first)
      tracker.invalidate(id)
      if (order === 'reinstalled') {
        a.resolve({ state: 'error', reason: 'timeout' })
        await first
        expect(tracker.has(id)).toBe(false)
      }
      const next = run('b', b)
      expect(next).not.toBe(first)
      if (order === 'old first') {
        a.resolve({ state: 'error', reason: 'timeout' })
        await first
        expect(tracker.last(id)).toEqual({ state: 'checking' })
        expect(run('b', b)).toBe(next)
      }
      const connected: McpCheck = {
        state: 'connected',
        tools: 1,
        startMs: 1,
        initializeMs: 1,
        toolsMs: 1,
      }
      b.resolve(connected)
      await next
      if (order === 'new first') {
        a.reject(new Error('timeout'))
        await first
      }
      expect(calls).toEqual(['a', 'b'])
      expect(listed).toEqual(['b'])
      expect(tracker.last(id)).toEqual(connected)
    },
  )

  it('throttles repeated startFailed and checkAfterFailure calls within one minute', async () => {
    let now = 100_000
    const server = stdioServer('manual:rea')
    const checked: Array<{ id: string; project?: string }> = []
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: (sid) => (sid === 's1' ? '/proj' : null),
      routerState: () => ({ state: 'error', reason: 'Command not found', at: now }),
      knownTools: () => null,
      check: async (item, project) => {
        checked.push({ id: item.id, project })
        return { state: 'error', reason: 'command-not-found', detail: '/opt/homebrew/bin/rea' }
      },
      changed: () => {},
      now: () => now,
      throttleMs: 60_000,
    })

    tracker.startFailed(server.id, 's1')
    expect(checked).toEqual([{ id: server.id, project: '/proj' }])

    now += 30_000
    tracker.startFailed(server.id, 's1')
    tracker.checkAfterFailure(server.id, 's1')
    expect(checked).toHaveLength(1)

    now += 30_000
    tracker.startFailed(server.id, null)
    expect(checked).toEqual([
      { id: server.id, project: '/proj' },
      { id: server.id, project: undefined },
    ])

    await tracker.run(server.id, async () => ({ state: 'error', reason: 'timeout' }))
    tracker.invalidate(server.id)
    expect(tracker.has(server.id)).toBe(false)
    tracker.startFailed(server.id, null)
    expect(checked).toHaveLength(3)
  })

  it('promotes a prior error check to connected on start using knownTools without re-checking', () => {
    const server = stdioServer('manual:rea')
    const events: McpCheck[] = []
    let checkCalls = 0
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
      check: async () => {
        checkCalls++
        return { state: 'connected', tools: 0, startMs: 0, initializeMs: 0, toolsMs: 0 }
      },
      changed: (_id, check) => events.push(check),
    })

    tracker.set(server.id, { state: 'error', reason: 'command-not-found', detail: 'rea' })
    tracker.started(server.id, 47.4)

    expect(checkCalls).toBe(0)
    expect(tracker.last(server.id)).toEqual({
      state: 'connected',
      tools: 3,
      startMs: 47,
      initializeMs: 0,
      toolsMs: 0,
    })
    expect(events.at(-1)).toEqual({
      state: 'connected',
      tools: 3,
      startMs: 47,
      initializeMs: 0,
      toolsMs: 0,
    })
  })

  it('waits for the first listed tools page when knownTools is null on start', () => {
    const server = stdioServer('manual:rea')
    const events: McpCheck[] = []
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => null,
      check: async () => ({
        state: 'connected',
        tools: 0,
        startMs: 0,
        initializeMs: 0,
        toolsMs: 0,
      }),
      changed: (_id, check) => events.push(check),
    })

    tracker.set(server.id, { state: 'error', reason: 'command-not-found', detail: 'rea' })
    tracker.started(server.id, 62)

    expect(tracker.last(server.id)).toEqual({
      state: 'error',
      reason: 'command-not-found',
      detail: 'rea',
    })
    expect(events).toHaveLength(1)

    tracker.listed(server.id, 2)
    expect(tracker.last(server.id)).toEqual({
      state: 'connected',
      tools: 2,
      startMs: 62,
      initializeMs: 0,
      toolsMs: 0,
    })
  })

  it.each<McpCheck>([
    { state: 'checking' },
    { state: 'needs-sign-in' },
    { state: 'project-only' },
    { state: 'error', reason: 'missing-variable', detail: 'API_KEY', held: true },
  ])('leaves %o untouched when an instance starts', (initial) => {
    const server = stdioServer('manual:rea')
    const events: McpCheck[] = []
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => [{ name: 'one' }],
      check: async () => initial,
      changed: (_id, check) => events.push(check),
    })

    tracker.set(server.id, initial)
    tracker.started(server.id, 15)
    tracker.listed(server.id, 1)

    expect(tracker.last(server.id)).toEqual(initial)
    expect(events).toHaveLength(1)
  })

  it('does not overwrite when keys are currently held even if prior check lacked held flag', () => {
    const server = stdioServer('manual:rea')
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => ({ state: 'error', reason: 'missing-variable', detail: 'KEY', held: true }),
      hasHeldKeys: () => true,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => [{ name: 'one' }],
      check: async () => ({
        state: 'connected',
        tools: 1,
        startMs: 1,
        initializeMs: 0,
        toolsMs: 0,
      }),
      changed: () => {},
    })

    tracker.set(server.id, { state: 'error', reason: 'cannot-connect' })
    tracker.started(server.id, 10)
    expect(tracker.last(server.id)).toEqual({ state: 'error', reason: 'cannot-connect' })
  })

  it('waits for an in-flight check to finish so a late failure cannot overwrite a live connection', async () => {
    const server = stdioServer('manual:rea')
    const inFlight = deferred<McpCheck>()
    let routerState: McpRunState = { state: 'running', instances: 1 }
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => routerState,
      knownTools: () => [{ name: 'search' }],
      check: () => inFlight.promise,
      changed: () => {},
    })

    const runningCheck = tracker.run(server.id, () => inFlight.promise)
    expect(tracker.last(server.id)).toEqual({ state: 'checking' })

    // Server starts cleanly while checkMcp is still running (e.g. port contention).
    tracker.started(server.id, 88)
    expect(tracker.last(server.id)).toEqual({ state: 'checking' })

    // Late check resolves with an error; recovery must promote it to connected.
    inFlight.resolve({ state: 'error', reason: 'exited', detail: 'address in use' })
    await runningCheck
    await Promise.resolve()
    await Promise.resolve()

    expect(tracker.last(server.id)).toEqual({
      state: 'connected',
      tools: 1,
      startMs: 88,
      initializeMs: 0,
      toolsMs: 0,
    })

    // A late held/needs-sign-in result from an in-flight check is preserved.
    const second = deferred<McpCheck>()
    const secondCheck = tracker.run(server.id, () => second.promise)
    tracker.started(server.id, 20)
    second.resolve({ state: 'needs-sign-in' })
    await secondCheck
    await Promise.resolve()
    await Promise.resolve()
    expect(tracker.last(server.id)).toEqual({ state: 'needs-sign-in' })

    // If the server stopped before the in-flight check settled, recovery does not mark it connected.
    const third = deferred<McpCheck>()
    const thirdCheck = tracker.run(server.id, () => third.promise)
    tracker.started(server.id, 30)
    routerState = { state: 'error', reason: 'exited', at: Date.now() }
    third.resolve({ state: 'error', reason: 'exited' })
    await thirdCheck
    await Promise.resolve()
    await Promise.resolve()
    expect(tracker.last(server.id)).toEqual({ state: 'error', reason: 'exited' })
  })

  it('clears stale pending recovery on new run() so later listed() keeps error', async () => {
    const server = stdioServer('manual:rea')
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => null,
      check: async () => ({ state: 'error', reason: 'cannot-connect' }),
      changed: () => {},
    })

    // Case 1: listed() arrives while the new check is still running.
    tracker.set(server.id, { state: 'error', reason: 'cannot-connect' })
    tracker.started(server.id, 40)
    const first = deferred<McpCheck>()
    const firstRun = tracker.run(server.id, () => first.promise)
    tracker.listed(server.id, 3)
    first.resolve({ state: 'error', reason: 'timeout' })
    await firstRun
    await Promise.resolve()
    await Promise.resolve()
    expect(tracker.last(server.id)).toEqual({ state: 'error', reason: 'timeout' })

    // Case 2: listed() arrives after the new check has finished with an error.
    tracker.set(server.id, { state: 'error', reason: 'cannot-connect' })
    tracker.started(server.id, 55)
    const second = deferred<McpCheck>()
    const secondRun = tracker.run(server.id, () => second.promise)
    second.resolve({ state: 'error', reason: 'cannot-connect' })
    await secondRun
    tracker.listed(server.id, 4)
    await Promise.resolve()
    await Promise.resolve()
    expect(tracker.last(server.id)).toEqual({ state: 'error', reason: 'cannot-connect' })
  })

  it('recovers when started() and listed() happen during an in-flight run()', async () => {
    const server = stdioServer('manual:rea')
    const inFlight = deferred<McpCheck>()
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => null,
      check: () => inFlight.promise,
      changed: () => {},
    })

    const running = tracker.run(server.id, () => inFlight.promise)
    tracker.started(server.id, 73)
    tracker.listed(server.id, 5)
    expect(tracker.last(server.id)).toEqual({ state: 'checking' })

    inFlight.resolve({ state: 'error', reason: 'cannot-connect' })
    await running
    await Promise.resolve()
    await Promise.resolve()
    expect(tracker.last(server.id)).toEqual({
      state: 'connected',
      tools: 5,
      startMs: 73,
      initializeMs: 0,
      toolsMs: 0,
    })
  })

  it('skips startFailed without consuming the throttle for needs-sign-in and held states', () => {
    let now = 100_000
    const server = stdioServer('manual:rea')
    let routerState: McpRunState = { state: 'needs-sign-in' }
    const checked: Array<{ id: string; project?: string }> = []
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: (sid) => (sid === 's1' ? '/proj' : null),
      routerState: () => routerState,
      knownTools: () => null,
      check: async (item, project) => {
        checked.push({ id: item.id, project })
        return { state: 'error', reason: 'cannot-connect' }
      },
      changed: () => {},
      now: () => now,
      throttleMs: 60_000,
    })

    tracker.startFailed(server.id, 's1')
    expect(checked).toEqual([])

    now += 10_000
    routerState = { state: 'error', reason: 'Keys held', at: now, held: true }
    tracker.startFailed(server.id, 's1')
    expect(checked).toEqual([])

    now += 10_000
    routerState = { state: 'error', reason: 'Command not found', at: now }
    tracker.startFailed(server.id, 's1')
    expect(checked).toEqual([{ id: server.id, project: '/proj' }])
  })
})

describe('replacing an MCP server during a check', () => {
  const connected: McpCheck = {
    state: 'connected',
    tools: 1,
    startMs: 1,
    initializeMs: 2,
    toolsMs: 3,
  }

  function setup() {
    const id = 'manual:rea'
    let server = stdioServer(id, 'old')
    const calls: string[] = []
    const listed: string[] = []
    const events: McpCheck[] = []
    const tracker = new McpCheckTracker({
      servers: () => [server],
      heldCheck: () => null,
      hasHeldKeys: () => false,
      sessionFolder: () => null,
      routerState: () => ({ state: 'running', instances: 1 }),
      knownTools: () => null,
      check: async () => connected,
      changed: (_, check) => events.push(check),
    })
    const first = deferred<McpCheck>()
    const second = deferred<McpCheck>()
    function run() {
      const command = server.spec.type === 'stdio' ? server.spec.command : ''
      return tracker.run(id, (current = () => true) => {
        calls.push(command)
        return (command === 'old' ? first : second).promise.then((check) => {
          if (current()) listed.push(command)
          return check
        })
      })
    }
    const old = run()
    expect(run()).toBe(old)
    tracker.invalidate(id)
    server = stdioServer(id, 'new')
    return { id, tracker, run, old, first, second, calls, listed, events }
  }

  it('checks the new command immediately and ignores a late rejection', async () => {
    const { tracker, id, old, run, first, second, calls, events } = setup()
    const next = run()
    expect(calls).toEqual(['old', 'new'])
    second.resolve(connected)
    await next
    first.reject(new Error('old command failed'))
    await old
    expect(tracker.last(id)).toEqual(connected)
    expect(events).toEqual([{ state: 'checking' }, { state: 'checking' }, connected])
  })

  it('drops stale tools and keeps a later check joinable when the old one finishes', async () => {
    const { tracker, id, old, run, first, second, listed } = setup()
    const next = run()
    first.resolve(connected)
    await old
    expect(listed).toEqual([])
    expect(tracker.last(id)).toEqual({ state: 'checking' })
    expect(run()).toBe(next)
    second.resolve(connected)
    await next
    expect(listed).toEqual(['new'])
  })

  it('does not leave a result behind for a reinstall with the same id', async () => {
    const { tracker, id, old, first } = setup()
    first.resolve(connected)
    await old
    expect(tracker.has(id)).toBe(false)
    expect(tracker.inFlight(id)).toBeUndefined()
  })
})
