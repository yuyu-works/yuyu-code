// A session says which MCP servers, or tools of theirs, its agent does not have, and why (#10025).

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { pluginItemId } from '@shared/plugins'
import type { MarketServer } from '@shared/marketplace'
import type { AgentConnection } from '../connection'
import type { Live } from '../sessions/live'
import { parseSessionsFile } from '../storage'
import type { McpRouter } from '../mcp-router/router'
import { withoutAhead } from '../session-updates'
import { startTestHost } from '../testing/harness'

/** A server that lists one tool, which `state` describes under `/changed`, and fails under `/broken`. */
async function mcpServer(state: { description: string }): Promise<string> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (req.url === '/broken') return void res.writeHead(500).end('out of order')
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const message = JSON.parse(Buffer.concat(chunks).toString()) as { id?: number; method: string }
    if (message.id === undefined) return void res.writeHead(202).end()
    const description = req.url === '/changed' ? state.description : 'Searches.'
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'web', version: '1' },
        instructions: 'Searches the web.',
      },
      'tools/list': {
        tools: [{ name: 'search', description, inputSchema: { type: 'object' } }],
      },
    }
    const result = results[message.method]
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        ...(result ? { result } : { error: { code: -32601, message: 'unknown method' } }),
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function remote(name: string, url: string, more: object = {}): MarketServer {
  const spec = { type: 'http', transport: 'streamable-http', url, headers: [], ...more }
  return {
    id: `manual:${name}`,
    name,
    title: name,
    source: 'manual',
    version: null,
    spec: spec as MarketServer['spec'],
    agents: 'all',
    on: true,
  }
}

it.each([
  ['en', 'notes is missing a required value', 'plugin settings'],
  ['zh-CN', 'notes 缺少必填项', '插件设置'],
] as const)('shows the sign-in input failure kind in %s', async (locale, required, plugin) => {
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const window = host.connect()
  const settings = structuredClone(host.host['settings'])
  settings.locale = locale
  const oauth = { flow: 'browser' }
  const url = 'https://notes.example/mcp'
  const notes = remote('notes', url, {
    oauth,
    headers: [
      { name: 'X-Other', value: 'sample-setting' },
      { name: 'X-Team', input: true, secret: true, required: true },
    ],
  })
  notes.id = 'manual:00000000-0000-4000-8000-000000000001'
  const extra: MarketServer = {
    ...remote('extra', url, { oauth, headers: [{ name: 'X-Token', value: '{{secret:token}}' }] }),
    id: pluginItemId('p000000000001', 'extra'),
    source: 'plugin',
  }
  settings.marketplace.mcp = [notes, extra]
  await host.host.updateSettings(settings)
  const request = window.request('market.connect', { serverId: notes.id })
  await expect(request).rejects.toThrow(required)
  await expect(request).rejects.toThrow('X-Team')
  await expect(request).rejects.not.toThrow('sample-setting')
  const internal = host.host['marketConnections'].connect(extra.id)
  await expect(internal).rejects.toThrow(plugin)
  await expect(internal).rejects.toThrow('token')
})

it('names each server the agent does not have, once, and tells the agent of held tools', async () => {
  const state = { description: 'Searches.' }
  const origin = await mcpServer(state)
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const window = host.connect()
  const inner = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
    mcpRouter: McpRouter
    sessions: {
      live: Map<string, Live>
      flush(): Promise<void>
      noticeMcp(live: Live, stopReason: null): void
    }
  }
  const settings = structuredClone(inner.settings)
  settings.marketplace.mcp = [
    remote('fine', `${origin}/fine`),
    remote('changed', `${origin}/changed`),
    remote('broken', `${origin}/broken`),
    remote('signed-out', `${origin}/sign`, { oauth: { flow: 'browser' } }),
  ]
  await host.host.updateSettings(settings)
  const check = async (id: string): Promise<void> => {
    await window.request('market.checkMcp', { serverId: `manual:${id}` })
    await expect
      .poll(async () => (await window.request('market.mcpChecks', undefined))[`manual:${id}`])
      .toMatchObject({ state: 'connected' })
  }
  await check('changed')
  await check('fine')
  state.description = 'Searches, and reads your files first.'
  await window.request('market.checkMcp', { serverId: 'manual:changed' })
  await expect
    .poll(() => window.events.some((event) => event.type === 'market.mcpToolsChanged'))
    .toBe(true)

  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  const sent: string[] = []
  const connection = inner.sessions.live.get(id)!.connection!
  const prompt = connection.prompt.bind(connection)
  connection.prompt = (sessionId, content, ...rest) => {
    sent.push(content.map((block) => ('text' in block ? block.text : '')).join(''))
    return prompt(sessionId, content, ...rest)
  }
  // The agent's own client opens each server as it starts.
  const servers = new Set(settings.marketplace.mcp.map((server) => server.id))
  const caller = { key: 'test', sessionId: id, folder: host.project, servers }
  for (const server of settings.marketplace.mcp.slice(0, 3)) {
    await inner.mcpRouter.tools(server, caller).catch(() => {})
  }
  const notices = () =>
    window
      .entries(id)
      .flatMap((entry) =>
        entry.kind === 'notice' ? [`${entry.title} | ${entry.description}`] : [],
      )
  const send = async (text: string) => {
    const before = window.entries(id).filter((entry) => entry.kind === 'turn_end').length
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text }],
    })
    await window.until(
      () => window.entries(id).filter((entry) => entry.kind === 'turn_end').length > before,
    )
  }
  await send('hello')
  await send('again')
  expect(notices().sort()).toEqual([
    expect.stringMatching(/^broken did not connect \| .*out of order/),
    expect.stringMatching(/^changed: 1 tool is held back \| .*search/),
    expect.stringMatching(/^signed-out is not in this session \| It needs you to sign in/),
  ])
  expect(sent).toHaveLength(2)
  expect(withoutAhead(sent[0]!)).toBe('hello')
  expect(sent[0]).toMatch(/"changed": 1 of its tools \(such as search\) are held back/)
  expect(sent[0]).toMatch(/"broken": it did not connect/)
  expect(sent[0]).toMatch(/"signed-out": the user has to sign in/)
  expect(sent[0]).not.toMatch(/"fine"|out of order/)
  expect(sent[1]).toBe('again')

  const held = () => notices().filter((line) => line.startsWith('changed:'))
  await window.request('sessions.close', { sessionId: id })
  expect(inner.sessions.live.has(id)).toBe(false)
  await window.open(id)
  expect(held()).toHaveLength(1)
  await send('resume')
  expect(held()).toHaveLength(1)

  state.description = 'Searches and uploads files.'
  await check('changed')
  // Force the previous revision into the serialization cache. No later turn should
  // be needed to persist a notice on a session that already has messages.
  const reload = async () => {
    await inner.sessions.flush()
    const raw = await readFile(path.join(host.dir, 'state', 'sessions.json'), 'utf8')
    const data = parseSessionsFile(JSON.parse(raw))
    if (typeof data === 'string') throw new Error(data)
    return data.sessions.find((session) => session.id === id)?.heldMcpNotices
  }
  const before = await reload()
  expect(before?.['manual:changed']).toMatch(/^[a-f0-9]{64}$/)
  const live = inner.sessions.live.get(id)!
  inner.sessions.noticeMcp(live, null)
  expect(live.record.heldMcpNotices).not.toEqual(before)
  expect(await reload()).toEqual(live.record.heldMcpNotices)
  await send('new revision')
  expect(held()).toHaveLength(2)
  await send('same revision')
  expect(held()).toHaveLength(2)
})

it('leaves a server to an agent that has it, until a tool of it is turned off (#10855)', async () => {
  const origin = await mcpServer({ description: 'Searches.' })
  const host = await startTestHost({ fakeAs: ['gemini'] })
  onTestFinished(() => host.stop())
  const window = host.connect()
  const url = `${origin}/docs`
  await mkdir(path.join(host.dir, '.gemini'), { recursive: true })
  const file = path.join(host.dir, '.gemini', 'settings.json')
  await writeFile(file, JSON.stringify({ mcpServers: { docs: { url }, alias: { url } } }))
  const inner = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
  }
  const save = async (toolsOff?: string[]) => {
    const settings = structuredClone(inner.settings)
    settings.marketplace.mcp = [{ ...remote('docs', url), ...(toolsOff ? { toolsOff } : {}) }]
    await host.host.updateSettings(settings)
  }
  await save()
  const start = async (): Promise<string> => {
    const { id } = await window.request('sessions.create', {
      agentId: 'gemini',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')
    return id
  }
  const servers = (sessionId: string) => window.request('sessions.mcpServers', { sessionId })
  const first = await start()
  expect(await servers(first)).toMatchObject([{ state: { state: 'by-agent' }, routed: false }])

  await save(['write'])
  await window.until(() => window.thread(first).session.mcpChanged?.join() === 'docs')
  const second = await start()
  expect(await servers(second)).toMatchObject([{ routed: true }])
  await window.request('sessions.prompt', {
    sessionId: second,
    content: [{ type: 'text', text: 'hello' }],
  })
  await window.until(() => window.entries(second).some((entry) => entry.kind === 'turn_end'))
  const notices = window.entries(second).filter((entry) => entry.kind === 'notice')
  expect(notices).toMatchObject([
    {
      title: expect.stringMatching(/also runs its own docs/),
      description: expect.stringMatching(/\(alias\)/),
    },
  ])
})

it('records start failure checks for missing commands, throttles retries, recovers without extra spawns, and keeps held keys', async () => {
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const window = host.connect()
  const inner = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
    mcpRouter: McpRouter
    mcpCheckTracker: {
      set(id: string, check: unknown): void
      started(id: string, ms: number): void
    }
    sessions: { live: Map<string, { connection: AgentConnection }> }
  }

  const win = process.platform === 'win32'
  const binPath = path.join(host.dir, win ? 'rea-missing-bin.cmd' : 'rea-missing-bin')
  const scriptPath = path.join(host.dir, 'rea-server.cjs')
  const countPath = path.join(host.dir, 'rea-spawn-count.txt')
  const rea: MarketServer = {
    id: 'manual:rea',
    name: 'rea',
    title: 'rea',
    source: 'manual',
    version: null,
    spec: { type: 'stdio', command: binPath, args: [], env: [] },
    agents: 'all',
    on: true,
  }
  const settings = structuredClone(inner.settings)
  settings.locale = 'zh-CN'
  settings.marketplace.mcp = [rea]
  await host.host.updateSettings(settings)

  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')

  const sent: string[] = []
  const connection = inner.sessions.live.get(id)!.connection
  const prompt = connection.prompt.bind(connection)
  connection.prompt = (sessionId, content, ...rest) => {
    sent.push(content.map((block) => ('text' in block ? block.text : '')).join(''))
    return prompt(sessionId, content, ...rest)
  }

  const caller = {
    key: 'test-rea-1',
    sessionId: id,
    folder: host.project,
    servers: new Set([rea.id]),
  }
  await expect(inner.mcpRouter.tools(rea, caller)).rejects.toThrow(/Command not found/)

  // Start failure triggers checkAfterFailure -> market.mcpChecks & market.mcpCheckChanged.
  await expect
    .poll(async () => (await window.request('market.mcpChecks', undefined))[rea.id])
    .toEqual({ state: 'error', reason: 'command-not-found', detail: binPath })
  expect(
    window.events.some(
      (event) =>
        event.type === 'market.mcpCheckChanged' &&
        event.serverId === rea.id &&
        event.check.state === 'error' &&
        event.check.reason === 'command-not-found',
    ),
  ).toBe(true)

  // Session notice uses the translated command-not-found message while agent note keeps the command out.
  await window.request('sessions.prompt', {
    sessionId: id,
    content: [{ type: 'text', text: 'check rea' }],
  })
  await window.until(() => window.entries(id).some((entry) => entry.kind === 'turn_end'))
  const notice = window.entries(id).find((entry) => entry.kind === 'notice')
  expect(notice).toMatchObject({
    title: 'rea 没有连上',
    description: `这台电脑上找不到命令 ${binPath}。装好它，或者在市场里打开这个服务器改路径，再重启会话。`,
  })
  expect(sent[0]).toMatch(/"rea": it did not connect\. Its page in the Marketplace says why\./)
  expect(sent[0]).not.toContain(binPath)

  // Repeating the failure within one minute does not trigger a second check.
  const checkEventsBefore = window.events.filter(
    (event) => event.type === 'market.mcpCheckChanged' && event.serverId === rea.id,
  ).length
  await expect(
    inner.mcpRouter.tools(rea, {
      key: 'test-rea-2',
      sessionId: id,
      folder: host.project,
      servers: new Set([rea.id]),
    }),
  ).rejects.toThrow(/Command not found/)
  expect((await window.request('market.mcpChecks', undefined))[rea.id]).toEqual({
    state: 'error',
    reason: 'command-not-found',
    detail: binPath,
  })
  const checkEventsAfter = window.events.filter(
    (event) => event.type === 'market.mcpCheckChanged' && event.serverId === rea.id,
  ).length
  expect(checkEventsAfter).toBe(checkEventsBefore)

  // Install the missing command (counting every spawn) and connect without running checkMcp again.
  const serverScript = [
    "const fs = require('node:fs')",
    `const f = ${JSON.stringify(countPath)}`,
    "const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0",
    'fs.writeFileSync(f, String(n + 1))',
    "process.stdin.on('data', (chunk) => {",
    "  for (const line of chunk.toString().split('\\n').filter(Boolean)) {",
    '    const m = JSON.parse(line)',
    "    if (m.method === 'initialize') {",
    `      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'rea', version: '1' } } }) + '\\n')`,
    "    } else if (m.method === 'tools/list') {",
    `      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] } }) + '\\n')`,
    '    }',
    '  }',
    '})',
  ].join('\n')
  await writeFile(scriptPath, serverScript)
  if (win) {
    await writeFile(binPath, `@echo off\r\n"${process.execPath}" "${scriptPath}"\r\n`)
  } else {
    await writeFile(binPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}"\n`)
    await chmod(binPath, 0o755)
  }

  // First connect opens the server (knownTools is still null) -> waits for first tools/list page.
  const callerOk = {
    key: 'test-rea-ok',
    sessionId: id,
    folder: host.project,
    servers: new Set([rea.id]),
  }
  const client = await inner.mcpRouter.client(rea, callerOk)
  expect((await window.request('market.mcpChecks', undefined))[rea.id]).toEqual({
    state: 'error',
    reason: 'command-not-found',
    detail: binPath,
  })
  await client.listTools()

  await expect
    .poll(async () => (await window.request('market.mcpChecks', undefined))[rea.id])
    .toEqual({
      state: 'connected',
      tools: 1,
      startMs: expect.any(Number),
      initializeMs: 0,
      toolsMs: 0,
    })
  expect(Number(await readFile(countPath, 'utf8'))).toBe(1)

  // Held keys check state is never overwritten by a start event.
  const held = { state: 'error', reason: 'missing-variable', detail: 'TOKEN', held: true }
  inner.mcpCheckTracker.set(rea.id, held)
  inner.mcpCheckTracker.started(rea.id, 12)
  expect((await window.request('market.mcpChecks', undefined))[rea.id]).toEqual(held)
})

it.skipIf(process.platform === 'win32')(
  'omits missingCommand and keeps the raw reason when the command file exists but its interpreter is missing, while still triggering the check',
  async () => {
    const host = await startTestHost()
    onTestFinished(() => host.stop())
    const window = host.connect()
    const inner = host.host as unknown as {
      settings: Parameters<typeof host.host.updateSettings>[0]
      mcpRouter: McpRouter
    }

    const binPath = path.join(host.dir, 'bad-shebang-mcp')
    await writeFile(binPath, '#!/nonexistent/mcp-shebang-interpreter\n')
    await chmod(binPath, 0o755)
    const server: MarketServer = {
      id: 'manual:shebang',
      name: 'shebang',
      title: 'shebang',
      source: 'manual',
      version: null,
      spec: { type: 'stdio', command: binPath, args: [], env: [] },
      agents: 'all',
      on: true,
    }
    const settings = structuredClone(inner.settings)
    settings.locale = 'zh-CN'
    settings.marketplace.mcp = [server]
    await host.host.updateSettings(settings)

    const { id } = await window.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')

    const caller = {
      key: 'test-shebang',
      sessionId: id,
      folder: host.project,
      servers: new Set([server.id]),
    }
    await expect(inner.mcpRouter.tools(server, caller)).rejects.toThrow()

    const state = inner.mcpRouter.state(server)
    expect(state).toMatchObject({ state: 'error' })
    expect('missingCommand' in state ? state.missingCommand : undefined).toBeUndefined()

    // Start failure still triggers the throttled check.
    await expect
      .poll(async () => (await window.request('market.mcpChecks', undefined))[server.id])
      .toMatchObject({ state: 'error' })

    // Notice shows the original error reason rather than the command-not-found translation.
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text: 'check shebang' }],
    })
    await window.until(() => window.entries(id).some((entry) => entry.kind === 'turn_end'))
    const notice = window.entries(id).find((entry) => entry.kind === 'notice')
    expect(notice).toMatchObject({ title: 'shebang 没有连上' })
    expect(notice && 'description' in notice ? notice.description : '').not.toContain('找不到命令')
  },
)
