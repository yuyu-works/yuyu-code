import { describe, expect, it } from 'vitest'
import { AgentRequestError } from '../connection'
import { RpcReplyTooLarge } from './rpc'
import { readThreadHistory } from './thread-history'

const turns = [
  { id: 'a', items: [{ id: '1' }, { id: '2' }] },
  { id: 'b', items: [] },
  { id: 'c', items: [{ id: '3' }] },
]
const thread = { title: 'Title', preview: 'Preview', turns }
const entries = turns.flatMap((turn) => turn.items.map((item) => ({ turnId: turn.id, item })))
const full = { threadId: 't', includeTurns: true }
const tooLarge = new RpcReplyTooLarge(100, 'thread/read')

function fixture(reply: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: [string, unknown][] = []
  const call = async <T>(method: string, params: unknown): Promise<T> => {
    calls.push([method, params])
    if (calls.length > 10) throw new Error('too many calls')
    return reply(method, params as Record<string, unknown>) as T
  }
  return { calls, read: (legacy = true) => readThreadHistory(call, 't', true, legacy) }
}

describe('Codex history', () => {
  it('reads a normal legacy thread in one call', async () => {
    const { calls, read } = fixture(() => ({ thread }))
    expect(await read()).toEqual({ entries, thread })
    expect(calls).toEqual([['thread/read', full]])
  })

  it('recovers the same turns and metadata and shrinks only the oversized page', async () => {
    const { calls, read } = fixture((method, params) => {
      if (params.includeTurns) throw tooLarge
      if (method === 'thread/read') return { thread: { ...thread, turns: [] } }
      if (!params.cursor) return { data: turns.slice(0, 1), nextCursor: 'next' }
      if (params.limit === 20) throw tooLarge
      return { data: turns.slice(1), nextCursor: null }
    })
    expect(await read()).toEqual({ entries, thread })
    const page = { threadId: 't', itemsView: 'full', sortDirection: 'asc' }
    expect(calls.filter(([method]) => method === 'thread/turns/list')).toEqual([
      ['thread/turns/list', { ...page, cursor: null, limit: 20 }],
      ['thread/turns/list', { ...page, cursor: 'next', limit: 20 }],
      ['thread/turns/list', { ...page, cursor: 'next', limit: 10 }],
    ])
    expect(calls.filter(([method]) => method === 'thread/read')).toEqual([
      ['thread/read', full],
      ['thread/read', { threadId: 't' }],
    ])
  })

  it('retries the same item cursor without duplicating the preceding page', async () => {
    const { calls, read } = fixture((_, params) => {
      if (!params.cursor) return { data: entries.slice(0, 1), nextCursor: 'p' }
      if (params.limit === 200) throw tooLarge
      return { data: entries.slice(1), nextCursor: null }
    })
    expect(await read(false)).toEqual({ entries, thread: null })
    const page = { threadId: 't', sortDirection: 'asc' }
    expect(calls).toEqual([
      ['thread/items/list', { ...page, cursor: null, limit: 200 }],
      ['thread/items/list', { ...page, cursor: 'p', limit: 200 }],
      ['thread/items/list', { ...page, cursor: 'p', limit: 100 }],
    ])
  })

  it.each([true, false])('stops at a single oversized entry (legacy %s)', async (legacy) => {
    const limits: unknown[] = []
    const { read } = fixture((method, params) => {
      if (method === 'thread/read' && !params.includeTurns) return { thread }
      if (params.limit) limits.push(params.limit)
      throw tooLarge
    })
    await expect(read(legacy)).rejects.toBe(tooLarge)
    expect(limits).toEqual(legacy ? [20, 10, 5, 2, 1] : [200, 100, 50, 25, 12, 6, 3, 1])
  })

  it('preserves the original size error when listing turns is unsupported', async () => {
    const { calls, read } = fixture((method, params) => {
      if (params.includeTurns) throw tooLarge
      if (method === 'thread/read') return { thread }
      throw new AgentRequestError('agent_error', 'not supported yet', -32601)
    })
    await expect(read()).rejects.toBe(tooLarge)
    expect(calls.some(([method]) => method === 'thread/turns/list')).toBe(true)
  })

  it.each([true, false])('stops on a repeated cursor (legacy %s)', async (legacy) => {
    const { read } = fixture((method, params) => {
      if (params.includeTurns) throw tooLarge
      if (method === 'thread/read') return { thread }
      return { data: [], nextCursor: 'same' }
    })
    await expect(read(legacy)).rejects.toThrow(/cursor/i)
  })

  it('does not retry unrelated failures', async () => {
    const failure = new Error('unavailable')
    const { calls, read } = fixture(() => {
      throw failure
    })
    await expect(read()).rejects.toBe(failure)
    expect(calls).toHaveLength(1)
  })
})
