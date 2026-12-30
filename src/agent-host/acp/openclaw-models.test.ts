import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { agent, methods } from '@agentclientprotocol/sdk/unstable'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { applyPatches, threadFromSnapshot, type ConfigOption } from '@shared/thread'
import * as adapter from '../adapter-install'
import {
  AgentOptionsStore,
  agentOptionsFile,
  preValidateStartValues,
  withFreshModels,
} from '../agent-options'
import { TextRing } from '../ring'
import { newTurnScope } from '../session-updates'
import { tempFolder } from '../testing/temp'
import { AcpConnection, inProcessTransport } from './connection'
import { ACP_DRIVER } from './driver'
import { OpenClawModels } from './openclaw-models'

const ID = 'e679d578-5fbe-4d27-858e-018d79098692'
const KEY = `agent:work:acp-bridge:${ID}`
const model = (config: ConfigOption[]) => config.find((o) => o.category === 'model')

// The bridge offers controls but no model. Its CLI sees the same session on the Gateway.
async function bridge() {
  const dir = await tempFolder('openclaw-models-')
  const cli = path.join(dir, 'gateway.cjs')
  const state = path.join(dir, 'state.json')
  const read = async () => JSON.parse(await readFile(state, 'utf8'))
  const save = (data: unknown) => writeFile(state, JSON.stringify(data))
  await save({
    sessions: [
      { key: KEY + '-other', modelProvider: 'wrong', model: 'alpha' },
      { key: KEY, modelProvider: 'one', model: 'alpha' },
    ],
    models: [
      { provider: 'one', id: 'alpha', name: 'Alpha' },
      { provider: 'two', id: 'org/beta', name: 'Beta' },
      { provider: 'two', id: 'org/beta', name: 'Beta' },
      { provider: 'two', id: 'blocked', manualSelectionAllowed: false },
    ],
    patches: [],
    catalogs: [],
    defaults: { modelProvider: 'one', model: 'alpha' },
  })
  await writeFile(
    cli,
    `
    const fs = require('node:fs')
    const [command, sub, method, ...args] = process.argv.slice(2)
    if (command !== 'gateway' || sub !== 'call' || !args.includes('--json')) process.exit(1)
    const params = JSON.parse(args[args.indexOf('--params') + 1])
    const file = process.env.TEST_GATEWAY
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const respond = value => console.log(JSON.stringify(value))
    if (method === 'sessions.list') {
      if (data.badList) {
        console.log('private output', params.search)
        process.exit(0)
      }
      respond({ sessions: data.sessions.filter(s => s.key.includes(params.search)), defaults: data.defaults })
    } else if (method === 'models.list') {
      if (data.legacy && params.sessionKey) throw new Error('invalid models.list params: sessionKey')
      data.catalogs.push(params.sessionKey)
      fs.writeFileSync(file, JSON.stringify(data))
      if (data.catalogs.length <= data.failures) {
        console.log('private output')
        console.error('Model catalog is not ready', params.sessionKey, 'private diagnostic')
        process.exit(7)
      }
      if (!data.legacy && !data.sessions.some(s => s.key === params.sessionKey)
          && params.sessionKey !== 'acp-bridge:${ID}') process.exit(1)
      respond({ models: data.models })
    } else if (method === 'sessions.patch') {
      if (params.key === 'acp-bridge:${ID}' && !data.sessions.length) {
        data.sessions.push({ key: '${KEY}', ...data.defaults })
      }
      const row = data.sessions.find(s => s.key === params.key || s.key === 'agent:work:' + params.key)
      data.patches.push(params)
      if (data.refuse) throw new Error('private diagnostic')
      if (!data.ignore) {
        const [provider, ...id] = params.model.split('/')
        row.modelProvider = provider
        row.model = id.join('/')
      }
      fs.writeFileSync(file, JSON.stringify(data))
      respond({ ok: true, key: data.replyKey ?? row.key, resolved: data.legacy ? undefined : row })
    } else process.exit(1)
  `,
  )
  const controls = (value = 'off') => [
    {
      id: 'fast_mode',
      type: 'select' as const,
      name: 'Fast mode',
      currentValue: value,
      options: ['off', 'on'].map((value) => ({ value, name: value })),
    },
  ]
  const turns: string[] = []
  const warnings: string[] = []
  const app = agent()
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } },
    }))
    .onRequest(methods.agent.session.list, () => ({
      sessions: [
        { sessionId: KEY, title: KEY, cwd: '/repo' },
        { sessionId: 'agent:work:main', title: 'Fix the gateway', cwd: '/repo' },
      ],
    }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: ID, configOptions: controls() }))
    .onRequest(methods.agent.session.load, () => ({ configOptions: controls() }))
    .onRequest(methods.agent.session.resume, () => ({ configOptions: controls() }))
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
      if (params.configId !== 'fast_mode') throw new Error('Unsupported option')
      return { configOptions: controls(String(params.value)) }
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'config_option_update', configOptions: controls('off') },
      })
      const row = (await read()).sessions.find(
        (s: { key: string }) => s.key === 'agent:work:acp-bridge:' + params.sessionId,
      )
      turns.push(row.modelProvider + '/' + row.model)
      return { stopReason: 'end_turn' }
    })
  const connection = AcpConnection.connect(inProcessTransport(app), {
    agentId: 'openclaw',
    name: 'OpenClaw',
    spec: {
      command: process.execPath,
      args: [cli, 'acp'],
      env: { TEST_GATEWAY: state },
      shell: false,
      display: { command: 'openclaw', args: ['acp'], env: {} },
    },
    env: process.env,
    traffic: () => {},
    account: () => {},
    ignored: () => {},
    log: (level, message) => {
      if (level === 'warn') warnings.push(message)
    },
  })
  onTestFinished(() => connection.close())
  await connection.initialize('1')
  return { connection, read, save, turns, warnings }
}

function track(connection: AcpConnection, config: ConfigOption[]) {
  let thread = threadFromSnapshot({
    session: {
      id: 'local',
      agentId: 'openclaw',
      projectPath: '/repo',
      acpSessionId: ID,
      status: 'running',
      title: null,
      config,
      commands: [],
      usage: null,
      error: null,
      turnStartedAt: 1,
      turnStartUsed: null,
      createdAt: 1,
      updatedAt: 1,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
    },
    entries: [],
    seq: 0,
  })
  const scope = newTurnScope()
  connection.register(ID, {
    context: () => ({
      thread,
      scope,
      now: 1,
      nextId: () => 'entry',
      sessionIdFor: () => null,
      replaying: false,
      cancelling: false,
    }),
    apply: ({ patches }) => {
      thread = applyPatches(thread, patches)
    },
    requestPermission: async () => 'cancelled',
    startMode: () => null,
    send: () => {},
  })
  return () => thread.session.config
}

describe('OpenClaw session models', () => {
  it('restores old controls without a duplicate mode and names each control for other clients', () => {
    const levels: ConfigOption = {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      name: 'Thought level',
      value: 'adaptive',
      choices: [
        { value: 'adaptive', name: 'Adaptive' },
        { value: 'high', name: 'High' },
      ],
    }
    const ids = [
      'fast_mode',
      'verbose_level',
      'trace_level',
      'reasoning_level',
      'response_usage',
      'elevated_level',
    ]
    const stored: ConfigOption[] = [
      { ...levels, category: 'mode', id: '__mode' },
      levels,
      ...ids.map((id) => ({
        id,
        name: id,
        type: 'boolean' as const,
        category: 'other' as const,
        value: false,
      })),
    ]
    const restored = ACP_DRIVER.restoreConfig!(stored, undefined, 'openclaw')
    expect(restored.map((o) => o.nameTemplate?.key)).toEqual([
      'codex.option.effort',
      'codex.option.fast',
      'openclaw.option.verbose',
      'openclaw.option.trace',
      'openclaw.option.reasoning',
      'openclaw.option.usage',
      'openclaw.option.elevated',
    ])
    expect(restored[0]?.choices).toEqual(levels.choices)
  })

  it('switches only the matching bridge session and keeps the choice for the next turn', async () => {
    const { connection, read, turns } = await bridge()
    const opened = await connection.newSession('/repo')
    expect(model(opened.config)).toMatchObject({
      id: 'model',
      value: 'one/alpha',
      choices: [
        { name: 'Alpha', value: 'one/alpha' },
        { name: 'Beta', value: 'two/org/beta' },
      ],
    })
    const switched = await connection.setConfigOption(ID, 'model', 'two/org/beta')
    expect(model(switched)?.value).toBe('two/org/beta')
    expect(switched.find((o) => o.id === 'fast_mode')?.value).toBe('off')
    const fast = await connection.setConfigOption(ID, 'fast_mode', 'on')
    expect(model(fast)?.value).toBe('two/org/beta')
    expect(fast.find((o) => o.id === 'fast_mode')?.value).toBe('on')
    const config = track(connection, fast)
    await connection.prompt(ID, [{ type: 'text', text: 'go' }])
    expect(turns).toEqual(['two/org/beta'])
    expect(config().find((o) => o.id === 'fast_mode')?.value).toBe('off')
    expect(model(config())?.value).toBe('two/org/beta')
    expect(model((await connection.resumeSession(ID, '/repo')).config)?.value).toBe('two/org/beta')
    expect(model((await connection.loadSession(KEY, '/repo')).config)?.value).toBe('two/org/beta')
    expect((await read()).patches).toEqual([{ key: KEY, model: 'two/org/beta' }])
  })

  it('switches before the first turn when the bridge has not registered the session yet', async () => {
    const { connection, read, save, turns } = await bridge()
    await save({ ...(await read()), sessions: [] })
    const opened = await connection.newSession('/repo')
    expect(model(opened.config)?.value).toBe('one/alpha')
    expect((await read()).catalogs).toEqual([`acp-bridge:${ID}`])
    const next = await connection.setConfigOption(ID, 'model', 'two/org/beta')
    track(connection, next)
    await connection.prompt(ID, [{ type: 'text', text: 'go' }])
    expect(turns).toEqual(['two/org/beta'])
    await connection.setConfigOption(ID, 'model', 'one/alpha')
    expect((await read()).patches).toEqual([
      { key: `acp-bridge:${ID}`, model: 'two/org/beta' },
      { key: KEY, model: 'one/alpha' },
    ])
  })

  it('keeps a failed catalog local when a session closes before its first turn', async () => {
    const { connection, read, save } = await bridge()
    const initial = await read()
    const full = (await connection.newSession('/repo')).config
    await save({ ...initial, failures: 1 })
    const { config } = await connection.newSession('/repo')
    expect(model(config)?.choices).toHaveLength(1)
    expect(withFreshModels(full, config)).toBeNull()
    connection.close()
    for (const prior of [full, []]) {
      const file = agentOptionsFile(await tempFolder('openclaw-cache-'), () => {})
      const store = new AgentOptionsStore({ file, changed: () => {} })
      if (prior.length) store.started('openclaw', prior)
      store.started('openclaw', config)
      store.opened('openclaw', config)
      await file.flush()
      const cached = store.get('openclaw')
      expect(model(cached?.config ?? [])).toEqual(model(prior))
      expect(cached?.config.some((o) => o.id === 'fast_mode')).toBe(true)
      expect(
        preValidateStartValues('openclaw', 'OpenClaw', { model: 'two/org/beta' }, cached),
      ).toBeNull()
    }
  })

  it('preserves models on missing reads but trusts a real single-model catalog', async () => {
    const { connection, read, save } = await bridge()
    const file = agentOptionsFile(await tempFolder('openclaw-cache-'), () => {})
    const store = new AgentOptionsStore({ file, changed: () => {} })
    const { config } = await connection.newSession('/repo')
    store.started('openclaw', [model(config)!])
    const initial = await read()
    await save({ ...initial, badList: true })
    store.started('openclaw', (await connection.newSession('/repo')).config)
    const cached = store.get('openclaw')!.config
    expect(cached.some((o) => o.id === 'fast_mode')).toBe(true)
    expect(model(cached)).toEqual(model(config))
    await save({ ...initial, models: initial.models.slice(0, 1) })
    store.started('openclaw', (await connection.newSession('/repo')).config)
    const single = store.get('openclaw')
    expect(
      preValidateStartValues('openclaw', 'OpenClaw', { model: 'two/org/beta' }, single),
    ).toContain('has no model')
    await file.flush()
  })

  it('limits Gateway reads across connections and skips closed sessions in the queue', async () => {
    let release!: () => void
    let blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    let active = 0
    let peak = 0
    const started: string[] = []
    const run = vi.spyOn(adapter, 'runProgram').mockImplementation(async ({ args }) => {
      peak = Math.max(peak, ++active)
      const { search } = JSON.parse(args.at(-1)!)
      if (search) started.push(search)
      await blocked
      active--
      return {
        code: 0,
        signal: null,
        aborted: false,
        timedOut: false,
        output: new TextRing(128),
        stdout: JSON.stringify(search ? { sessions: [] } : { models: [] }),
      }
    })
    onTestFinished(() => {
      run.mockRestore()
    })
    const display = { command: 'openclaw', args: ['acp'], env: {} }
    const connections = Array.from(
      { length: 10 },
      () =>
        new OpenClawModels(
          { ...display, shell: false, display },
          { log: () => {}, traffic: () => {}, account: () => {}, ignored: () => {} },
          new Map(),
        ),
    )
    const pending = connections.map((gateway, i) => gateway.open(String(i), []))
    connections[9]!.forget('9')
    release()
    await Promise.all(pending)
    expect(peak).toBe(4)
    expect(started).toHaveLength(9)
    expect(started).not.toContain('9')
    expect(run).toHaveBeenCalledTimes(18)

    // Even if the first four processes are slow to exit, expired reads must not start later.
    vi.useFakeTimers()
    try {
      blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      run.mockClear()
      const opening = connections.map((gateway, i) => gateway.open(String(i), []))
      await vi.advanceTimersByTimeAsync(5000)
      await Promise.all(opening)
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(run).toHaveBeenCalledTimes(4)
      connections[9]!.afterTurn('9')
      await vi.advanceTimersByTimeAsync(0)
      expect(run).toHaveBeenCalledTimes(6)
    } finally {
      release()
      vi.useRealTimers()
    }
  })

  it('keeps the current choice and fills in the catalog after the first turn', async () => {
    const { connection, read, save } = await bridge()
    await save({ ...(await read()), failures: 1 })
    const { config } = await connection.newSession('/repo')
    expect(model(config)).toMatchObject({ value: 'one/alpha', choices: [{ value: 'one/alpha' }] })
    const file = agentOptionsFile(await tempFolder('openclaw-cache-'), () => {})
    const store = new AgentOptionsStore({ file, changed: () => {} })
    store.started('openclaw', config)
    const current = track(connection, config)
    await connection.prompt(ID, [{ type: 'text', text: 'go' }])
    await vi.waitFor(() => expect(model(current())?.choices).toHaveLength(2), { timeout: 5000 })
    store.opened('openclaw', current())
    expect(model(store.get('openclaw')!.config)?.choices).toHaveLength(2)
    await file.flush()
    expect(current().find((o) => o.id === 'fast_mode')?.nameTemplate?.key).toBe('codex.option.fast')
    await connection.prompt(ID, [{ type: 'text', text: 'again' }])
    expect((await read()).catalogs).toHaveLength(2)
  })

  it('bounds failed catalog reads, logs only the cause once and keeps taking prompts', async () => {
    const { connection, read, save, turns, warnings } = await bridge()
    await save({ ...(await read()), failures: 10 })
    const { config } = await connection.newSession('/repo')
    const current = track(connection, config)
    const send = () => connection.prompt(ID, [{ type: 'text', text: 'go' }])
    await send()
    await vi.waitFor(async () => expect((await read()).catalogs).toHaveLength(3), { timeout: 8000 })
    await send()
    await send()
    expect(turns).toEqual(['one/alpha', 'one/alpha', 'one/alpha'])
    expect(model(current())?.value).toBe('one/alpha')
    expect((await read()).catalogs).toHaveLength(3)
    expect(warnings).toEqual([expect.stringMatching(/models\.list.*exit.*7/)])
    expect(warnings.join(' ')).not.toMatch(/private|acp-bridge|e679d578|sessionKey/)
  })

  it('rejects a patch for a different full session key', async () => {
    const { connection, read, save } = await bridge()
    await save({ ...(await read()), replyKey: `agent:other:acp-bridge:${ID}` })
    await connection.newSession('/repo')
    await expect(connection.setConfigOption(ID, 'model', 'two/org/beta')).rejects.toThrow()
    expect(model(await connection.setConfigOption(ID, 'fast_mode', 'on'))?.value).toBe('one/alpha')
  })

  it('keeps real titles but drops key titles from session/list', async () => {
    const { connection } = await bridge()
    const page = await connection.listSessions('/repo', null)
    expect(page.sessions.map((item) => item.title)).toEqual([null, 'Fix the gateway'])
  })

  it('recovers from an unreadable session list without treating it as zero rows', async () => {
    const { connection, read, save, warnings } = await bridge()
    await save({ ...(await read()), badList: true })
    const { config } = await connection.newSession('/repo')
    expect(model(config)).toBeUndefined()
    expect((await read()).catalogs).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/sessions\.list.*JSON/)])
    expect(warnings.join(' ')).not.toMatch(/private|e679d578/)
    await save({ ...(await read()), badList: false })
    const current = track(connection, config)
    await connection.prompt(ID, [{ type: 'text', text: 'go' }])
    await vi.waitFor(() => expect(model(current())?.choices).toHaveLength(2), { timeout: 5000 })
  })

  it('reads back a legacy patch and distinguishes equal names across providers', async () => {
    const { connection, read, save } = await bridge()
    const initial = await read()
    await save({
      ...initial,
      legacy: true,
      models: [...initial.models, { provider: 'three', id: 'alpha', name: 'Alpha' }],
    })
    const { config } = await connection.newSession('/repo')
    const namesakes = model(config)?.choices?.filter((c) => c.name === 'Alpha')
    expect(namesakes?.map((choice) => choice.description)).toEqual(['one/alpha', 'three/alpha'])
    await expect(connection.setConfigOption(ID, 'model', 'two/blocked')).rejects.toThrow()
    const next = await connection.setConfigOption(ID, 'model', 'three/alpha')
    expect(model(next)?.value).toBe('three/alpha')
    expect((await read()).patches).toEqual([{ key: KEY, model: 'three/alpha' }])
    await save({ ...(await read()), ignore: true })
    await expect(connection.setConfigOption(ID, 'model', 'one/alpha')).rejects.toThrow()
  })

  it('keeps the previous model when a switch is refused or ignored', async () => {
    const { connection, read, save } = await bridge()
    await connection.newSession('/repo')
    for (const flag of ['ignore', 'refuse']) {
      await save({ ...(await read()), [flag]: true })
      await expect(connection.setConfigOption(ID, 'model', 'two/org/beta')).rejects.toMatchObject({
        kind: 'agent_error',
        message: expect.not.stringContaining('private diagnostic'),
      })
      expect(model(await connection.setConfigOption(ID, 'fast_mode', 'on'))?.value).toBe(
        'one/alpha',
      )
    }
  })

  it('keeps ACP usable without an exact Gateway match', async () => {
    const { connection, read, save } = await bridge()
    const { config } = await connection.loadSession('agent:work:acp-bridge', '/repo')
    expect(config.map((o) => o.id)).toEqual(['fast_mode'])
    const data = await read()
    await save({ ...data, sessions: [...data.sessions, { key: `agent:other:acp-bridge:${ID}` }] })
    expect(model((await connection.newSession('/repo')).config)).toBeUndefined()
    await save({ ...data, models: [] })
    expect(model((await connection.newSession('/repo')).config)).toBeUndefined()
    await save({ ...data, sessions: [{ key: KEY, modelSelectionLocked: true }] })
    expect(model((await connection.newSession('/repo')).config)).toBeUndefined()
    expect((await read()).patches).toEqual([])
  })
})
