// Build as another entry of vite.daemon.config.mts so the driver uses the same contracts.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, copyFileSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { hostSettings } from '../../src/main/settings-schema'
import { DEFAULT_SETTINGS } from '../../src/shared/settings'
import { connectPort } from '../../src/shared/socket-port'
import { seed } from './seed.mjs'

const settings = {
  ...hostSettings(DEFAULT_SETTINGS, 'en'),
  initialSetupDone: true,
  agents: { 'fake-agent': { enabled: true } },
  checkAgentUpdates: false,
  sessionTitles: false,
  promptSuggestions: false,
  usage: { fromComputer: false },
  downloadService: false,
}
const bundle = (name) => resolve(dirname(process.argv[1]), name + '.cjs')
async function until(read, ms = 60000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const result = await read()
    if (result) return result
    await delay(20)
  }
  throw new Error('Timed out: ' + read)
}

async function start(root) {
  const socketPath = root + '/host.sock'
  const launched = performance.now()
  const child = fork(bundle('agent-host'), [], {
    execArgv: ['--expose-gc'],
    env: { HOME: root, PATH: process.env.PATH, SAMPLE_ROOT: root, UV_THREADPOOL_SIZE: '16' },
  })
  const exited = once(child, 'exit')
  child.on('message', (msg) => {
    if (msg.type === 'host:main-ping') child.send({ type: 'host:main-pong' })
  })
  child.send({
    type: 'host:init',
    userDataPath: root,
    appVersion: '0.2.22',
    platform: process.platform,
    isPackaged: true,
    nodeRuntime: { command: process.execPath, env: {} },
    fakeAgentPath: resolve('tools/fake-agent/main.ts'),
    threadWorkerPath: bundle('thread-worker'),
    usageWorkerPath: bundle('usage-worker'),
    agyWorkerPath: bundle('agy-worker'),
    sessionRouterPath: bundle('session-router'),
    clineHostPath: bundle('cline-host'),
    settings,
    socketPath,
  })
  await Promise.race([
    exited.then(() => {
      throw new Error('Host exited during startup')
    }),
    new Promise((resolve) =>
      child.on('message', (msg) => {
        if (msg.type === 'host:ready') resolve()
      }),
    ),
  ])
  console.log('Ready ms', performance.now() - launched)
  const ports = []
  async function client(device) {
    const port = await connectPort(socketPath)
    ports.push(port)
    if (device) port.send({ type: 'host:connect', device })
    const pending = new Map()
    port.onClose(() => {
      for (const settle of pending.values()) settle({ error: 'Port closed' })
      pending.clear()
    })
    let next = 0
    const updates = new Map()
    port.onMessage((msg) => {
      if (msg.event?.type === 'session.patches') {
        const id = msg.event.batch.sessionId
        updates.set(id, (updates.get(id) ?? 0) + 1)
      }
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    })
    function request(method, params) {
      return new Promise((done, fail) => {
        const id = ++next
        pending.set(id, (msg) =>
          msg.error ? fail(new Error(method + ' ' + JSON.stringify(msg.error))) : done(msg.result),
        )
        port.send({ type: 'request', id, method, params })
      })
    }
    return { request, updates }
  }
  async function sample(stage) {
    const status = readFileSync('/proc/' + child.pid + '/status', 'utf8')
    const maps = readFileSync('/proc/' + child.pid + '/smaps', 'utf8')
    const pages = [...maps.matchAll(/\/threads\.db\n(?:\w+:[^\n]*\n)*?Rss:\s+(\d+)/g)].map((m) =>
      Number(m[1]),
    )
    console.log(
      'Resident',
      stage,
      status.match(/RssAnon:\s+(\d+)/)[1],
      status.match(/RssFile:\s+(\d+)/)[1],
      JSON.stringify(pages),
    )
  }
  async function close() {
    for (const port of ports) port.close()
    child.send({ type: 'host:shutdown' })
    const [code] = await exited
    assert.equal(code, 0)
  }
  return { client, sample, close }
}

async function exercise(host, small) {
  const { client, sample } = host
  const { request, updates } = await client()
  await sample('ready')
  const list = await request('sessions.list', {})
  assert.equal(list.length, small ? 500 : 3652)
  const ids = ['sample-00000', 'sample-00001', 'sample-00002']
  const devices = []
  for (const kind of ['ios', 'web']) {
    const remote = await client({
      id: String(devices.length + 1).repeat(32),
      name: kind,
      kind,
      toolDigests: true,
    })
    await remote.request('sessions.list', { since: 0, excludeArchived: true })
    devices.push(remote)
  }
  await sample('list')
  const start = performance.now()
  for (const sessionId of ids) {
    const snap = await request('sessions.open', { sessionId })
    console.log('Open', sessionId, snap.entries.length, snap.older, snap.session.status)
    await request('sessions.watch', { sessionId })
  }
  console.log('Open ms', performance.now() - start)
  await request('sessions.show', { sessionIds: ids })
  await sample('open')
  for (const sessionId of ids)
    await request('sessions.prompt', {
      sessionId,
      content: [{ type: 'text', text: '/long-stream --rate 20 --size 1m' }],
    })
  await until(() => ids.every((id) => updates.get(id) > 4))
  console.log('Time to output ms', performance.now() - start)
  await sample('running')
  await request('sessions.listArchived', { limit: 100 })
  if (!small) {
    const sessionId = ids[0]
    const page = await request('sessions.page', { sessionId, before: 64000 })
    assert.ok(page.entries.length)
    const jump = await request('sessions.pageWindow', { sessionId, before: 64000, from: 32717 })
    assert.ok(jump.entries.some((e) => e.id === 'entry:' + sessionId + ':32717'))
    for (const remote of devices) {
      const afterEdit = 'entry:' + sessionId + ':33517'
      const other = await remote.request('sessions.pageWindow', {
        sessionId,
        before: 64000,
        entryId: afterEdit,
      })
      assert.ok(other.entries.some((e) => e.id === afterEdit))
    }
  }
  await sample('history')
  const search = await request('sessions.search', { query: 'Review sample', includeArchived: true })
  console.log('Search', search.hits.length, search.indexing)
  await sample('search')
  const to = Date.now(),
    from = to - 30 * 86400000
  const usage = await request('usage.summary', {
    dayStarts: [from, to],
    from,
    to,
    scope: 'computer',
  })
  console.log('Usage summary', usage.days.length, usage.models.length)
  if (!small) assert.ok(usage.models.length > 0)
  await sample('usage')
  await delay(12000)
  await sample('stream')
  const before = ids.map((id) => updates.get(id) ?? 0)
  await delay(10000)
  await sample('settled')
  const delta = ids.map((id, i) => (updates.get(id) ?? 0) - before[i])
  console.log('Stream batches', delta)
  assert.ok(delta.every((x) => x > 20))
  {
    await delay(50000)
    const warm = await request('sessions.search', { query: 'Review sample', includeArchived: true })
    console.log('Warm search', warm.hits.length, warm.indexing)
    assert.ok(warm.hits.length > 0)
    await sample('minute')
  }
  await until(async () => {
    await delay(2000)
    return !(await request('sessions.search', { query: 'Review sample', includeArchived: true }))
      .indexing
  }, 480000)
  const running = ids.map((id) => updates.get(id))
  await delay(23000)
  console.log(
    'Still running',
    ids.map((id, i) => updates.get(id) - running[i]),
  )
  assert.ok(ids.every((id, i) => updates.get(id) > running[i]))
  await sample('indexed')
  await Promise.all(ids.map((sessionId) => request('sessions.cancel', { sessionId })))
  await delay(8000)
  await sample('idle8')
  await delay(76000)
  await sample('idle84')
}

async function run() {
  const root = resolve(process.argv[2])
  const small = process.argv.includes('--small')
  if (process.argv.includes('--maintain')) {
    const host = await start(root)
    const db = new DatabaseSync(root + '/state/threads.db', { readOnly: true })
    try {
      const states = await until(async () => {
        await delay(3000)
        const rows = db.prepare('SELECT key,value FROM maintenance_state').all()
        return rows.length >= 2 && rows.every((r) => JSON.parse(r.value).status === 'done') && rows
      }, 1200000)
      console.log(states)
    } finally {
      db.close()
      await host.close()
    }
    return
  }
  if (process.argv.includes('--stream')) {
    const host = await start(root)
    try {
      await exercise(host, small)
    } finally {
      await host.close()
    }
    return
  }
  if (process.argv.includes('--trace')) {
    const host = await start(root)
    try {
      await trace(host, resolve(process.argv[3], 'project'))
    } finally {
      await host.close()
    }
    return
  }
  mkdirSync(root)
  mkdirSync(root + '/project')
  mkdirSync(root + '/empty')
  mkdirSync(root + '/state')
  const empty = await start(root + '/empty')
  const { request } = await empty.client()
  await request('usage.status')
  await empty.close()
  for (const db of ['threads.db', 'usage.db'])
    copyFileSync(root + '/empty/state/' + db, root + '/state/' + db)
  seed(root, small)
}
run().catch((error) => {
  console.error(error)
  process.exit(1)
})

async function trace(host, projectPath) {
  const { request, updates } = await host.client()
  const sessionId = 'sample-00000'
  assert.equal((await request('sessions.list', {})).length, 3652)
  console.log('OPEN')
  const opened = await request('sessions.open', { sessionId })
  console.log(opened.session.status, opened.entries.length)
  await request('sessions.watch', { sessionId })
  console.log('SEND')
  await request('sessions.prompt', {
    sessionId,
    content: [{ type: 'text', text: '/long-stream --rate 20 --size 8k' }],
  })
  await until(() => updates.get(sessionId) > 1)
  console.log('END')
  async function ready(id) {
    await until(
      async () =>
        (await request('sessions.snapshot', { sessionId: id })).session.status === 'ready',
    )
  }
  await ready(sessionId)
  console.log('BOT')
  const { id: botId } = await request('bots.create', {
    name: 'Test',
    handle: 'test',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: projectPath, level: 'read' }],
  })
  const main = await request('bots.sendMain', { botId, text: 'Ready' })
  await ready(main.sessionId)
  console.log('DISPATCH')
  const job = await request('bots.dispatch', {
    botId,
    targetHostId: null,
    projectPath,
    title: 'Review',
    prompt: 'Review',
    agentId: 'fake-agent',
  })
  assert.ok(job.sessionId, JSON.stringify(job))
  console.log('RECEIPT')
  await until(async () =>
    (await request('bots.requests', { botId })).requests.some(
      (r) => r.id === job.id && r.status === 'delivered',
    ),
  )
  console.log('OVERVIEW')
  await Promise.all([
    request('sessions.list', {}),
    request('sessions.requests', { sessionId }),
    request('agentInbox.list', {}),
    request('routines.list'),
    request('bots.list'),
  ])
  console.log('IDLE', Date.now())
  await delay(600000)
  console.log('DONE', Date.now())
}
