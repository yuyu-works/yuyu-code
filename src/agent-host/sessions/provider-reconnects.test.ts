import { describe, expect, it, vi } from 'vitest'
import type { ProviderAccess } from '../providers/access'
import type { SessionProviderLaunchSpec } from '../providers/adapters'
import { ACCOUNT_CHANGED_REASON, PROVIDER_ACCESS_CHANGED_REASON } from './constants'
import type { Live } from './live'
import { ProviderReconnects, type ProviderReconnectsHost } from './provider-reconnects'

const OLD: ProviderAccess = { protocol: 'chat', print: 'print-old' }
const launched = (access?: ProviderAccess) => ({ env: {}, access }) as SessionProviderLaunchSpec

function setup(changes: Partial<Live> = {}) {
  /** What each provider is reached with now, by its id and protocol. */
  const listed = new Map([['p chat', 'print-old']])
  const live = {
    id: 's1',
    record: { agentId: 'a', acpSessionId: 'root', provider: { providerId: 'p', model: 'm' } },
    connection: {},
    closing: false,
    prepared: null,
    releaseAfterIdle: null,
    ...changes,
  } as unknown as Live
  let held = false
  const log = vi.fn()
  const host = {
    deps: {
      agents: { runtime: () => ({ connection: live.connection ?? {} }) },
      diagnostics: { log },
      agentProviders: {
        library: {
          accessOf: (id: string, protocol: string) => listed.get(`${id} ${protocol}`) ?? null,
        },
      },
    },
    live: new Map([[live.id, live]]),
    canReopen: vi.fn(() => true),
    holdsAgent: () => held,
    subagents: () => [{ acpSessionId: 'child' }],
    workingSubagents: vi.fn((): unknown[] => []),
    detachStale: vi.fn(async () => {}),
    dropPrepared: vi.fn(async () => {}),
  }
  const reconnects = new ProviderReconnects(host as unknown as ProviderReconnectsHost)
  return {
    live,
    host,
    log,
    listed,
    reconnects,
    hold: (value: boolean) => (held = value),
    /** The provider gets another key, say. */
    change: (print = 'print-new') => {
      listed.set('p chat', print)
      reconnects.changed()
    },
  }
}

describe('ProviderReconnects', () => {
  it('lets go of an idle session once what its provider is reached with changed', () => {
    const { live, host, reconnects, change } = setup()
    reconnects.connected(live, launched(OLD))
    reconnects.changed()
    expect(host.detachStale).not.toHaveBeenCalled()
    change()
    expect(host.detachStale).toHaveBeenCalledExactlyOnceWith(live)
    expect(live.releaseAfterIdle).toBeNull()
  })

  it('waits for what a session does, over a reason that may be taken back', () => {
    const { live, host, reconnects, change, hold } = setup()
    reconnects.connected(live, launched(OLD))
    live.releaseAfterIdle = 'effort levels'
    hold(true)
    change()
    expect(host.detachStale).not.toHaveBeenCalled()
    expect(live.releaseAfterIdle).toBe(PROVIDER_ACCESS_CHANGED_REASON)

    // Marked once: what asks for it later stands, and the list may change on.
    live.releaseAfterIdle = ACCOUNT_CHANGED_REASON
    reconnects.changed()
    expect(live.releaseAfterIdle).toBe(ACCOUNT_CHANGED_REASON)
  })

  it('marks a session whose agent was still starting as the key changed', () => {
    const { live, host, listed, reconnects } = setup({ connection: null })
    listed.set('p chat', 'print-new')
    reconnects.changed()
    expect(live.releaseAfterIdle).toBeNull()
    reconnects.connected(live, launched(OLD))
    expect(live.releaseAfterIdle).toBe(PROVIDER_ACCESS_CHANGED_REASON)
    expect(host.detachStale).not.toHaveBeenCalled()
  })

  it('marks one that has its launch but not its connection yet', () => {
    const { live, host, reconnects, change } = setup({ connection: null })
    reconnects.connected(live, launched(OLD))
    change()
    expect(live.releaseAfterIdle).toBe(PROVIDER_ACCESS_CHANGED_REASON)
    expect(host.detachStale).not.toHaveBeenCalled()
  })

  it('forgets a connection that ended, and does not judge the next one by it', () => {
    const { live, host, reconnects, change } = setup()
    reconnects.connected(live, launched(OLD))
    reconnects.disconnected(live)
    change()
    reconnects.connected(live, launched({ protocol: 'chat', print: 'print-new' }))
    reconnects.changed()
    expect(host.detachStale).not.toHaveBeenCalled()
    expect(live.releaseAfterIdle).toBeNull()
  })

  it('drops a prepared session, unless a message is making it a real one', () => {
    const waiting = setup({ prepared: { adopting: false } as unknown as Live['prepared'] })
    waiting.reconnects.connected(waiting.live, launched(OLD))
    waiting.change()
    expect(waiting.host.dropPrepared).toHaveBeenCalledExactlyOnceWith(waiting.live)
    expect(waiting.host.detachStale).not.toHaveBeenCalled()

    const taken = setup({ prepared: { adopting: true } as unknown as Live['prepared'] })
    taken.hold(true)
    taken.reconnects.connected(taken.live, launched(OLD))
    taken.change()
    expect(taken.host.dropPrepared).not.toHaveBeenCalled()
    expect(taken.live.releaseAfterIdle).toBe(PROVIDER_ACCESS_CHANGED_REASON)
  })

  it.each([
    ['another provider changed', {}, 'q chat'],
    ['another address of the provider changed', {}, 'p responses'],
    ['it is closing', { closing: true }, 'p chat'],
    ['it went back to the own account', { record: { agentId: 'a' } }, 'p chat'],
  ])('leaves a session alone when %s', (_, changes, entry) => {
    const { live, host, listed, reconnects } = setup()
    reconnects.connected(live, launched(OLD))
    Object.assign(live, changes)
    listed.set(entry, 'print-new')
    reconnects.changed()
    expect(host.detachStale).not.toHaveBeenCalled()
    expect(live.releaseAfterIdle).toBeNull()
  })

  it('leaves a session alone that has no provider, cannot come back or lost its provider', () => {
    const own = setup()
    own.reconnects.connected(own.live, undefined)
    own.change()
    const stuck = setup()
    stuck.host.canReopen.mockReturnValue(false)
    stuck.reconnects.connected(stuck.live, launched(OLD))
    stuck.change()
    // A list that was not read says nothing about the key.
    const gone = setup()
    gone.reconnects.connected(gone.live, launched(OLD))
    gone.listed.clear()
    gone.reconnects.changed()
    for (const { live, host } of [own, stuck, gone]) {
      expect(host.detachStale).not.toHaveBeenCalled()
      expect(live.releaseAfterIdle).toBeNull()
    }
  })

  describe('on an agent that has to be asked for the commands it ends with a session', () => {
    /** Commands run in the session's own thread, `root`, and in one of a subagent, `child`. */
    function asked() {
      const running = new Map<string, boolean | Error>()
      const runsUntoldCommands = vi.fn(async (id: string) => {
        const answer = running.get(id) ?? false
        if (answer instanceof Error) throw answer
        return answer
      })
      const connection = { runsUntoldCommands } as unknown as Live['connection']
      const test = setup({ connection })
      const { live, reconnects, change } = test
      reconnects.connected(live, launched(OLD))
      change()
      return { ...test, running, runsUntoldCommands }
    }

    it('lets go of it as the next message goes out, not before', async () => {
      const { live, host, reconnects, runsUntoldCommands } = asked()
      // Once more, as for a key that came while the session started.
      reconnects.connected(live, launched(OLD))
      expect(live.releaseAfterIdle).toBeNull()
      expect(host.detachStale).not.toHaveBeenCalled()
      await reconnects.beforeTurn(live)
      expect(runsUntoldCommands.mock.calls.map(([id]) => id)).toEqual(['root', 'child'])
      expect(host.detachStale).toHaveBeenCalledExactlyOnceWith(live)
    })

    it.each([
      ['the session', 'root', true],
      ['a subagent', 'child', true],
    ])('keeps it while a command runs in %s', async (_, id, answer) => {
      const { live, host, reconnects, running } = asked()
      running.set(id, answer)
      await reconnects.beforeTurn(live)
      expect(host.detachStale).not.toHaveBeenCalled()
      expect(live.releaseAfterIdle).toBeNull()
      running.clear()
      await reconnects.beforeTurn(live)
      expect(host.detachStale).toHaveBeenCalledExactlyOnceWith(live)
    })

    it('reconnects after a failed query unless another thread confirms a command', async () => {
      const { live, host, reconnects, running } = asked()
      running.set('root', new Error('query failed'))
      running.set('child', true)
      await reconnects.beforeTurn(live)
      expect(host.detachStale).not.toHaveBeenCalled()
      running.delete('child')
      await reconnects.beforeTurn(live)
      expect(host.detachStale).toHaveBeenCalledExactlyOnceWith(live)
    })

    it('stops asking when the turn ends without detaching the connection', async () => {
      const { live, host, reconnects } = asked()
      const ends: (() => void)[] = []
      live.turn = { ends } as Live['turn']
      live.connection!.runsUntoldCommands = async (_, signal?: AbortSignal) =>
        new Promise((resolve) => signal?.addEventListener('abort', () => resolve(false)))
      const pending = reconnects.beforeTurn(live)
      expect(ends).toHaveLength(1)
      for (const end of ends.splice(0)) end()
      await pending
      expect(host.detachStale).not.toHaveBeenCalled()
    })

    it('keeps it while a subagent works', async () => {
      const { live, host, reconnects } = asked()
      host.workingSubagents.mockReturnValue([{}])
      await reconnects.beforeTurn(live)
      expect(host.detachStale).not.toHaveBeenCalled()
    })

    it('asks nothing while the provider is what the session was connected with', async () => {
      const { live, host, reconnects, change, runsUntoldCommands } = asked()
      change('print-old')
      await reconnects.beforeTurn(live)
      expect(runsUntoldCommands).not.toHaveBeenCalled()
      expect(host.detachStale).not.toHaveBeenCalled()
    })
  })

  it('logs that a session connects again without what it is told by', () => {
    const { live, log, reconnects, change, hold } = setup()
    reconnects.connected(live, launched(OLD))
    hold(true)
    change()
    hold(false)
    reconnects.connected(live, launched(OLD))
    expect(log).toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/print-/)
  })
})
