// What the client of a session's bridge gets while the session's token reaches nothing: a refusal,
// never the end of the line.

import { duplexPair } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js'
import { expect, it, vi } from 'vitest'
import { META_VERSION, MODERN_VERSION } from './jsonrpc'
import { SessionLine } from './session-line'
import { LineTransport } from './transports'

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
  const line = new SessionLine(near, { reaches: () => reaches })
  await server.connect(line)
  const received: string[] = []
  far.on('data', (chunk: Buffer) => received.push(...String(chunk).trim().split('\n')))
  const client = new Client({ name: 'agent', version: '1' })
  await client.connect(new LineTransport(far))

  /** What a call of the tool comes to. */
  const ask = async (): Promise<string> => {
    const result = (await client.callTool({ name: 'ask', arguments: {} })) as CallToolResult
    const { text } = result.content[0] as { text: string }
    return result.isError ? `failed: ${text}` : text
  }
  /** A call the server runs by the time this returns, in a list, which awaits no result. */
  const run = async (): Promise<Promise<string>[]> => {
    const count = runs.length
    const asked = ask()
    asked.catch(() => {})
    await vi.waitFor(() => expect(runs).toHaveLength(count + 1))
    return [asked]
  }
  const reach = (on: boolean): void => void (reaches = on)
  return { ask, client, far, line, reach, received, run, runs }
}

it('cancels what runs and answers its client', async () => {
  const { line, run, runs } = await connect()
  const [asked] = await run()
  line.cancel()
  expect(await asked).toBe('failed: This call was cancelled.')
  await vi.waitFor(() => expect(runs[0]!.signal.aborted).toBe(true))
  // What it comes to after all is no answer to the next one.
  runs[0]!.finish('late')
  const [next] = await run()
  runs[1]!.finish('new')
  expect(await next).toBe('new')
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
