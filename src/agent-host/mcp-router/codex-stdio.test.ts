import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Duplex } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import { CodexCatalog } from './codex-catalog'
import { CodexStdio } from './codex-stdio'

const server = `
const fs = require('node:fs')
fs.appendFileSync('starts', process.pid + '\\n')
if (fs.existsSync('fail')) {
  console.error('could not open: ' + process.env.KEY + ' ' + process.argv[1])
  process.exit(1)
}
let n = 0
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (id == null) return
  const result = method === 'initialize' ? {
    capabilities: { tools: {} }, serverInfo: { name: 'state', version: '1' },
    protocolVersion: '2025-11-25'
  } : method === 'tools/list' ? {
    tools: [{ name: 'echo', description: fs.readFileSync('description', 'utf8'),
      inputSchema: { type: 'object' } }]
  } : { content: [{ type: 'text', text: String(++n) }] }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})
`

it('isolates connections, refreshes a stale catalog once and masks startup failures', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'codex-stdio-'))
  let now = 1
  const router = new CodexStdio({ platform: process.platform as Platform }, () => now)
  const access = router.access('session', 'bridge', 1)
  const program = {
    command: process.execPath,
    args: ['-e', server, 'argument-secret'],
    env: { KEY: 'environment-secret' },
    startMs: 5000,
    cwd,
    account: 'first',
  }
  const auth = 'Bearer ' + access.register('state', program)
  const starts = async () => (await readFile(path.join(cwd, 'starts'), 'utf8')).trim().split('\n')
  function connect() {
    const replies = new Map<number, unknown>()
    let changed = 0
    let next = 1
    const socket = new Duplex({
      read() {},
      write(chunk, _, done) {
        const line = chunk.toString()
        if (line.startsWith('{')) {
          const message = JSON.parse(line)
          if (message.method === 'notifications/tools/list_changed') changed++
          else replies.set(message.id, message.result ?? message.error)
        }
        done()
      },
    })
    expect(router.upgrade('wrong', socket, Buffer.alloc(0))).toBe(false)
    expect(router.upgrade(auth, socket, Buffer.alloc(0))).toBe(true)
    return {
      changed: () => changed,
      async ask(method: string) {
        const id = next++
        socket.push(JSON.stringify({ jsonrpc: '2.0', id, method, params: { name: 'echo' } }) + '\n')
        await vi.waitFor(() => expect(replies.has(id)).toBe(true), { timeout: 5000, interval: 10 })
        return replies.get(id)
      },
    }
  }
  try {
    await writeFile(path.join(cwd, 'description'), 'old')
    const cold = connect()
    expect(await cold.ask('server/discover')).toMatchObject({ code: -32601 })
    await cold.ask('initialize')
    const catalog = await cold.ask('tools/list')
    expect(catalog).toMatchObject({ tools: [{ description: 'old' }] })
    const a = connect()
    const b = connect()
    for (const link of [a, b]) {
      await link.ask('initialize')
      expect(await link.ask('tools/list')).toEqual(catalog)
    }
    expect(await starts()).toHaveLength(1)
    await writeFile(path.join(cwd, 'description'), 'new')
    expect(await a.ask('tools/call')).toMatchObject({ content: [{ text: '1' }] })
    await vi.waitFor(() => expect(b.changed()).toBe(1))
    expect(await b.ask('tools/list')).toMatchObject({ tools: [{ description: 'new' }] })
    expect(await a.ask('tools/call')).toMatchObject({ content: [{ text: '2' }] })
    expect(await b.ask('tools/call')).toMatchObject({ content: [{ text: '1' }] })
    expect(await starts()).toHaveLength(3)
    await writeFile(path.join(cwd, 'description'), 'updated')
    now += 86400001
    const refreshed = connect()
    connect()
    await vi.waitFor(() => expect(refreshed.changed()).toBe(1), { timeout: 5000 })
    expect(await starts()).toHaveLength(4)
    await writeFile(path.join(cwd, 'fail'), '')
    await refreshed.ask('initialize')
    const failure = await refreshed.ask('tools/call')
    expect(failure).toMatchObject({ message: expect.stringContaining('could not open') })
    expect(JSON.stringify(failure)).not.toContain('secret')
    router.forget('session')
    expect(router.upgrade(auth, new Duplex(), Buffer.alloc(0))).toBe(false)
  } finally {
    await router.close()
    await rm(cwd, { force: true, recursive: true })
  }
}, 20000)

it('keeps only complete tool pages and ages the list separately from initialize', () => {
  let now = 1
  const catalog = new CodexCatalog(() => now)
  catalog.opened('s', 's', 'legacy', {})
  const collect = catalog.collector('s')
  collect(undefined, { tools: [{ name: 'one' }], nextCursor: 'private-cursor' })
  expect(catalog.get('s', 's')?.lists['tools/list']).toBeUndefined()
  collect('private-cursor', { tools: [{ name: 'two' }] })
  const list = catalog.get('s', 's')!.lists['tools/list']!
  expect(list).toEqual({ tools: [{ name: 'one' }, { name: 'two' }] })
  now += 123
  catalog.opened('s', 's', 'legacy', {})
  expect(catalog.age(list)).toBe(123)
})
