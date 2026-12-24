// What the client of a session's bridge gets over its line: an answer to a slow call before it gives
// up, the result once it calls again, and a refusal while the session's token reaches nothing.

import { duplexPair } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { META_VERSION, MODERN_VERSION } from './jsonrpc'
import { SessionLine, SLOW_CALL_MS } from './session-line'
import { LineTransport } from './transports'

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => void vi.useRealTimers())

/** One run of the server's tool, which goes on until the test finishes it. */
interface Run {
  signal: AbortSignal
  finish(text: string): void
}

async function connect() {
  const [near, far] = duplexPair()
  const runs: Run[] = []
  let reaches = true
  const server = new Server({ name: 'asks', version: '1' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [{ name: 'ask', inputSchema: { type: 'object' } }],
  }))
  server.setRequestHandler(
    CallToolRequestSchema,
    (_request, { signal }) =>
      new Promise<CallToolResult>((resolve) => {
        const finish = (text: string): void => resolve({ content: [{ type: 'text', text }] })
        runs.push({ signal, finish })
      }),
  )
  const line = new SessionLine(near, { reaches: () => reaches, slowMs: SLOW_CALL_MS })
  await server.connect(line)
  const received: string[] = []
  far.on('data', (chunk: Buffer) => received.push(...String(chunk).trim().split('\n')))
  const client = new Client({ name: 'agent', version: '1' })
  await client.connect(new LineTransport(far))

  /** What a call of the tool comes to. */
  const ask = async (topic = 'a', signal?: AbortSignal): Promise<string> => {
    const call = { name: 'ask', arguments: { topic } }
    const result = (await client.callTool(call, undefined, { signal })) as CallToolResult
    const { text } = result.content[0] as { text: string }
    return result.isError ? `failed: ${text}` : text
  }
  /** A call the server runs by the time this returns, in a list, which awaits no result. */
  const run = async (topic?: string, signal?: AbortSignal): Promise<Promise<string>[]> => {
    const count = runs.length
    const asked = ask(topic, signal)
    asked.catch(() => {})
    await vi.waitFor(() => expect(runs).toHaveLength(count + 1))
    return [asked]
  }
  const reach = (on: boolean): void => void (reaches = on)
  return { ask, client, far, line, reach, received, run, runs }
}

const slow = (): Promise<unknown> => vi.advanceTimersByTimeAsync(SLOW_CALL_MS)
const AGAIN = /^failed: This call is still running.* make the same call again/
const CANCELLED = 'failed: This call was cancelled.'

describe('a slow call', () => {
  it('is answered in time, and the same call made again gets the result of the one run', async () => {
    const { ask, run, runs } = await connect()
    const [first] = await run()
    await slow()
    expect(await first).toMatch(AGAIN)
    const second = ask()
    await slow()
    expect(await second).toMatch(AGAIN)
    const third = ask()
    runs[0]!.finish('yes')
    expect(await third).toBe('yes')
    expect(runs).toHaveLength(1)

    // Its result is out, so the next one is a call of its own.
    const [next] = await run()
    runs[1]!.finish('no')
    expect(await next).toBe('no')
  })

  it('keeps a result that came while no one waited', async () => {
    const { ask, run, runs } = await connect()
    const [first] = await run()
    await slow()
    await first
    runs[0]!.finish('yes')
    await slow()
    expect(await ask()).toBe('yes')
    expect(runs).toHaveLength(1)
  })

  it('is told apart from one with other arguments, and from an equal one made at once', async () => {
    const { ask, run, runs } = await connect()
    const asked = [...(await run('a')), ...(await run('a')), ...(await run('b'))]
    await slow()
    for (const text of await Promise.all(asked)) expect(text).toMatch(AGAIN)
    const again = [ask('b'), ask('a'), ask('a')]
    ;['first a', 'second a', 'b'].forEach((text, index) => runs[index]!.finish(text))
    expect(await Promise.all(again)).toEqual(['b', 'first a', 'second a'])
    expect(runs).toHaveLength(3)
  })

  it('is cancelled by its client under the id it waits with', async () => {
    const { ask, run, runs } = await connect()
    const [first] = await run()
    await slow()
    await first
    const abort = new AbortController()
    const second = ask('a', abort.signal)
    second.catch(() => {})
    // The line is read in turn, so an answer to a later request comes after the call was taken.
    await vi.advanceTimersByTimeAsync(1)
    abort.abort('stopped')
    await expect(second).rejects.toThrow(/stopped/)
    await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true))
  })
})

it('sends what a quick call comes to once, as it is', async () => {
  const { received, run, runs } = await connect()
  const [asked] = await run()
  await vi.advanceTimersByTimeAsync(SLOW_CALL_MS - 1_000)
  received.length = 0
  runs[0]!.finish('yes')
  expect(await asked).toBe('yes')
  await slow()
  expect(received).toHaveLength(1)
})

it('cancels only what no client waits for as a turn ends, and all of it as it is stopped', async () => {
  const { line, run, runs } = await connect()
  const [left] = await run('left')
  await slow()
  await left
  const [awaited] = await run('awaited')
  line.cancel(true)
  await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true))
  expect(runs[1]!.signal.aborted).toBe(false)
  line.cancel()
  expect(await awaited).toBe(CANCELLED)
  await vi.waitFor(() => expect(runs[1]!.signal.aborted).toBe(true))
  // What it comes to after all is no answer to anyone.
  runs[0]!.finish('late')
  const [again] = await run('left')
  runs[2]!.finish('new')
  expect(await again).toBe('new')
})

it('cancels what runs as its client goes away, waited for or not', async () => {
  const { client, run, runs } = await connect()
  const [left] = await run('left')
  await slow()
  await left
  await run('awaited')
  await client.close()
  await vi.waitFor(() => expect(runs.map(({ signal }) => signal.aborted)).toEqual([true, true]))
})

it('lists and runs nothing while the token reaches nothing, and goes on once it does', async () => {
  const { ask, client, line, reach, run, runs } = await connect()
  reach(false)
  expect(await client.listTools()).toEqual({ tools: [] })
  expect(await ask()).toMatch(/^failed: This server is not available to this session/)
  expect(await client.ping()).toEqual({})
  reach(true)
  expect((await client.listTools()).tools).toHaveLength(1)
  const [asked] = await run()
  runs[0]!.finish('yes')
  expect(await asked).toBe('yes')

  line.end()
  expect(await client.listTools()).toEqual({ tools: [] })
  expect(await ask()).toMatch(/^failed: This server is not available/)
  expect(runs).toHaveLength(1)
})

it('refuses a client of the stateless protocol in the shape that asks for', async () => {
  const { far, reach, received } = await connect()
  reach(false)
  received.length = 0
  const params = { _meta: { [META_VERSION]: MODERN_VERSION } }
  far.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'm', method: 'tools/list', params })}\n`)
  await vi.waitFor(() => expect(received).toHaveLength(1))
  expect(JSON.parse(received[0]!)).toMatchObject({
    id: 'm',
    result: { resultType: 'complete', tools: [], cacheScope: 'private', ttlMs: 0 },
  })
})
