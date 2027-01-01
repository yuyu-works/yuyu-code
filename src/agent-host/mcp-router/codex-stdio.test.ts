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

function connect(router: CodexStdio, auth: string) {
  const replies = new Map<number, unknown>()
  let changed = 0
  let question: unknown
  let next = 1
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) {
      const line = chunk.toString()
      if (line.startsWith('{')) {
        const message = JSON.parse(line)
        if (message.method === 'notifications/tools/list_changed') changed++
        else if (message.method === 'elicitation/create') question = message.id
        else replies.set(message.id, message.result ?? message.error)
      }
      done()
    },
  })
  expect(router.upgrade('wrong', socket, Buffer.alloc(0))).toBe(false)
  expect(router.upgrade(auth, socket, Buffer.alloc(0))).toBe(true)
  return {
    changed: () => changed,
    disconnect: () => socket.push(null),
    closed: () => socket.writableEnded,
    cancelLast() {
      socket.push(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: next - 1 },
        }) + '\n',
      )
    },
    send(method: string, params = {}) {
      socket.push(JSON.stringify({ jsonrpc: '2.0', id: next++, method, params }) + '\n')
    },
    answer() {
      socket.push(
        JSON.stringify({ jsonrpc: '2.0', id: question, result: { action: 'decline' } }) + '\n',
      )
    },
    async ask(method: string, params: Record<string, unknown> = { name: 'echo' }) {
      const id = next++
      socket.push(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      await vi.waitFor(() => expect(replies.has(id)).toBe(true), { timeout: 5000, interval: 10 })
      return replies.get(id)
    },
  }
}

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

  try {
    await writeFile(path.join(cwd, 'description'), 'old')
    const cold = connect(router, auth)
    expect(await cold.ask('server/discover')).toMatchObject({ code: -32601 })
    await cold.ask('initialize')
    const catalog = await cold.ask('tools/list')
    expect(catalog).toMatchObject({ tools: [{ description: 'old' }] })
    const a = connect(router, auth)
    const b = connect(router, auth)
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
    const refreshed = connect(router, auth)
    connect(router, auth)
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

const idleServer = `
const fs = require('node:fs')
const record = (event) => fs.appendFileSync('events', event + '\\n')
if (fs.existsSync('lock')) {
  record('overlap')
  process.exit(1)
}
fs.writeFileSync('lock', '')
record('start')
function release() {
  if (fs.existsSync('hold')) return setTimeout(release, 10)
  fs.unlinkSync('lock')
  record('end')
}
process.stdin.on('end', () => {
  record('stopping')
  release()
})
let calls = 0
const send = message => console.log(JSON.stringify({jsonrpc:'2.0', ...message}))
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (!method) return record('answered')
  if (id == null) return
  if (method === 'initialize') {
    if (fs.existsSync('slow')) {
      record('starting')
      const finish = () => fs.existsSync('slow') ? setTimeout(finish, 10) :
        send({id,result:{capabilities:{tools:{}},protocolVersion:'2025-11-25',serverInfo:{name:'private',version:'1'}}})
      return finish()
    }
    return send({id, result:{ capabilities:{tools:{}}, protocolVersion:'2025-11-25',
      serverInfo:{ name:'private', version:'1' } }})
  }
  if (method === 'tools/list') {
    if (fs.existsSync('reject')) return send({id,error:{code:-32000,message:'listing failed'}})
    if (fs.existsSync('pages') && !params.cursor) return send({id,result:{tools:[],nextCursor:'next'}})
    if (fs.existsSync('question')) send({id:'auth',method:'elicitation/create',params:{}})
    return send({id,result:{tools:[]}})
  }
  if (method === 'resources/list') {
    if(fs.existsSync('unsupported')) return send({id,error:{code:-32601,message:'unsupported'}})
    if(params.more) return send({id,result:{resources:[],nextCursor:'same'}})
    record('waiting')
    const finish = () => fs.existsSync('wait') ? setTimeout(finish, 10) : send({id,result:{resources:[]}})
    return finish()
  }
  if (fs.existsSync('track')) record('call')
  send({id,result:{content:[{type:'text',text:String(++calls)}]}})
})
`

async function withDiscovery(
  run: (
    client: ReturnType<typeof connect>,
    dir: string,
    events: () => Promise<string>,
  ) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-discovery-'))
  const router = new CodexStdio({ platform: process.platform as Platform }, Date.now, 120)
  const token = router.access('session', 'bridge', 1).register('private', {
    command: process.execPath,
    args: ['-e', idleServer],
    env: {},
    startMs: 5000,
    cwd: dir,
    account: 'a',
  })
  const client = connect(router, 'Bearer ' + token)
  try {
    await client.ask('initialize')
    await run(client, dir, () => readFile(path.join(dir, 'events'), 'utf8'))
  } finally {
    await rm(path.join(dir, 'slow'), { force: true })
    await rm(path.join(dir, 'hold'), { force: true })
    await rm(path.join(dir, 'wait'), { force: true })
    await router.close()
    await rm(dir, { force: true, recursive: true })
  }
}

// real-time: observe a separate Node process across the idle deadline while it owns a file lock.
const quiet = () => new Promise((resolve) => setTimeout(resolve, 300))

it('releases a fresh directory after listing, then keeps the first real call alive', async () => {
  await withDiscovery(async (client, dir, events) => {
    await writeFile(path.join(dir, 'pages'), '')
    await client.ask('tools/list')
    await quiet()
    expect(await events()).toBe('start\n')
    await client.ask('tools/list', { cursor: 'next' })
    await vi.waitFor(async () => expect(await events()).toBe('start\nstopping\nend\n'), {
      timeout: 2500,
    })
    expect(await client.ask('tools/list')).toEqual({ tools: [] })
    expect(await events()).toBe('start\nstopping\nend\n')
    expect(await client.ask('tools/call')).toMatchObject({ content: [{ text: '1' }] })
    await quiet()
    expect(await client.ask('tools/call')).toMatchObject({ content: [{ text: '2' }] })
    expect(await events()).toBe('start\nstopping\nend\nstart\n')
  })
})

it('waits for discovery shutdown before starting once for concurrent requests', async () => {
  await withDiscovery(async (client, dir, events) => {
    await writeFile(path.join(dir, 'hold'), '')
    await client.ask('tools/list')
    await vi.waitFor(async () => expect(await events()).toContain('stopping'), { timeout: 2500 })
    const calls = Promise.all([client.ask('tools/call'), client.ask('tools/call')])
    await quiet()
    const during = await events()
    await rm(path.join(dir, 'hold'))
    expect(await calls).toEqual([
      { content: [{ type: 'text', text: '1' }] },
      { content: [{ type: 'text', text: '2' }] },
    ])
    expect(during).toBe('start\nstopping\n')
    expect(await events()).toBe('start\nstopping\nend\nstart\n')
  })
})

it.each([
  'resources/read',
  'prompts/get',
  'completion/complete',
  'resources/subscribe',
  'custom/state',
])('retains the process after %s', async (method) => {
  await withDiscovery(async (client, _dir, events) => {
    await client.ask('tools/list')
    await client.ask(method)
    await quiet()
    expect(await events()).toBe('start\n')
  })
})

it('does not retire a failed list, an unanswered server request or an in-flight list', async () => {
  await withDiscovery(async (client, dir, events) => {
    await writeFile(path.join(dir, 'reject'), '')
    expect(await client.ask('tools/list')).toMatchObject({ message: 'listing failed' })
    await quiet()
    expect(await events()).toBe('start\n')
    await rm(path.join(dir, 'reject'))
    await writeFile(path.join(dir, 'question'), '')
    await client.ask('tools/list')
    await quiet()
    expect(await events()).toBe('start\n')
    await writeFile(path.join(dir, 'wait'), '')
    const resources = client.ask('resources/list')
    await vi.waitFor(async () => expect(await events()).toContain('waiting'))
    client.answer()
    await quiet()
    expect(await events()).toBe('start\nwaiting\nanswered\n')
    await rm(path.join(dir, 'wait'))
    expect(await resources).toEqual({ resources: [] })
    await vi.waitFor(async () => expect(await events()).toContain('end'), { timeout: 2500 })
  })
})

it('retains native child access only across a temporary parent detach', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'codex-children-'))
  const router = new CodexStdio({ platform: process.platform as Platform })
  const access = router.access('root', 'bridge', 1)
  const program = {
    command: process.execPath,
    args: ['-e', server],
    env: {},
    cwd,
    startMs: 5000,
    account: 'a',
  }
  const auth = 'Bearer ' + access.register('state', program)
  const unused = 'Bearer ' + access.register('unused', program)
  try {
    await writeFile(path.join(cwd, 'description'), 'test')
    const parent = connect(router, auth)
    const child = connect(router, auth)
    for (const client of [parent, child]) {
      await client.ask('initialize')
      expect(await client.ask('tools/call')).toMatchObject({ content: [{ text: '1' }] })
    }
    router.forget('root', true)
    expect(router.upgrade(unused, new Duplex(), Buffer.alloc(0))).toBe(false)
    expect(child.closed()).toBe(false)
    parent.disconnect()
    expect(await child.ask('tools/call')).toMatchObject({ content: [{ text: '2' }] })
    const reconnected = connect(router, auth)
    router.forget('root')
    expect(router.upgrade(auth, new Duplex(), Buffer.alloc(0))).toBe(false)
    await vi.waitFor(() => expect([child.closed(), reconnected.closed()]).toEqual([true, true]))
  } finally {
    await router.close()
    await rm(cwd, { recursive: true, force: true })
  }
})

it('retires after unsupported resource enumeration', async () => {
  await withDiscovery(async (client, dir, events) => {
    await writeFile(path.join(dir, 'unsupported'), '')
    await client.ask('tools/list')
    expect(await client.ask('resources/list')).toMatchObject({ code: -32601 })
    await vi.waitFor(async () => expect(await events()).toContain('end'), { timeout: 2500 })
  })
})

it('tracks concurrent lists even when their next cursors match', async () => {
  await withDiscovery(async (client, dir, events) => {
    await client.ask('tools/list')
    await Promise.all([
      client.ask('resources/list', { more: true }),
      client.ask('resources/list', { more: true }),
    ])
    await client.ask('resources/list', { cursor: 'same' })
    await quiet()
    expect(await events()).not.toContain('end')
    await writeFile(path.join(dir, 'wait'), '')
    client.send('resources/list', { cursor: 'same' })
    await vi.waitFor(async () => expect(await events()).toContain('waiting\nwaiting'))
    client.cancelLast()
    await vi.waitFor(async () => expect(await events()).toContain('stopping'), { timeout: 2500 })
    await rm(path.join(dir, 'wait'))
  })
})

it('retires when the first call is cancelled during startup', async () => {
  await withDiscovery(async (client, dir, events) => {
    await client.ask('tools/list')
    await vi.waitFor(async () => expect(await events()).toContain('end'), { timeout: 2500 })
    await writeFile(path.join(dir, 'slow'), '')
    await writeFile(path.join(dir, 'track'), '')
    client.send('tools/call', { name: 'echo' })
    await vi.waitFor(async () => expect(await events()).toContain('starting'))
    client.cancelLast()
    await rm(path.join(dir, 'slow'))
    await vi.waitFor(
      async () =>
        expect(await events()).toBe('start\nstopping\nend\nstart\nstarting\nstopping\nend\n'),
      { timeout: 2500 },
    )
  })
})

it('refuses late registration from a discarded draft even after reattach', async () => {
  const router = new CodexStdio({ platform: process.platform as Platform })
  const old = router.access('draft', 'bridge', 1)
  const program = {
    command: process.execPath,
    args: [],
    env: {},
    cwd: process.cwd(),
    startMs: 5000,
    account: 'a',
  }
  try {
    router.forget('draft')
    const fresh = router.access('draft', 'bridge', 1)
    expect(old.register('state', program) === null).toBe(true)
    expect(fresh.register('state', program)).toBeTruthy()
  } finally {
    await router.close()
  }
})

it('isolates concurrent tool collectors and never replays a failed continuation', () => {
  const catalog = new CodexCatalog(Date.now)
  catalog.opened('s', 's', 'legacy', {})
  const state = catalog.discovery('s', false)
  const a = state.list('tools/list')
  const b = state.list('tools/list')
  a({ tools: [{ name: 'a' }], nextCursor: 'a2' })
  b({ tools: [{ name: 'b' }], nextCursor: 'b2' })
  state.list('tools/list', 'b2')
  expect(catalog.get('s', 's')?.lists['tools/list']).toBeUndefined()
  expect(state.canStop()).toBe(false)
  state.list('tools/list', 'a2')({ tools: [{ name: 'last' }] })
  expect(catalog.get('s', 's')?.lists['tools/list']).toEqual({
    tools: [{ name: 'a' }, { name: 'last' }],
  })
  expect(state.canStop()).toBe(true)
})
