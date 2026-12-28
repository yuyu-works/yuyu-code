import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { agent, methods } from '@agentclientprotocol/sdk/unstable'
import { describe, expect, it, onTestFinished } from 'vitest'
import { applyPatches, threadFromSnapshot, type ConfigOption } from '@shared/thread'
import { newTurnScope } from '../session-updates'
import { tempFolder } from '../testing/temp'
import { AcpConnection, inProcessTransport } from './connection'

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
      respond({ sessions: data.sessions.filter(s => s.key.includes(params.search)) })
    } else if (method === 'models.list') {
      if (data.legacy && params.sessionKey) throw new Error('invalid models.list params: sessionKey')
      if (!data.legacy && !data.sessions.some(s => s.key === params.sessionKey)) process.exit(1)
      respond({ models: data.models })
    } else if (method === 'sessions.patch') {
      const row = data.sessions.find(s => s.key === params.key)
      data.patches.push(params)
      if (data.refuse) throw new Error('private diagnostic')
      if (!data.ignore) {
        const [provider, ...id] = params.model.split('/')
        row.modelProvider = provider
        row.model = id.join('/')
      }
      fs.writeFileSync(file, JSON.stringify(data))
      respond({ ok: true, key: row.key, resolved: data.legacy ? undefined : row })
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
  const app = agent()
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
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
    log: () => {},
  })
  onTestFinished(() => connection.close())
  await connection.initialize('1')
  return { connection, read, save, turns }
}

describe('OpenClaw session models', () => {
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
    let thread = threadFromSnapshot({
      session: {
        id: 'local',
        agentId: 'openclaw',
        projectPath: '/repo',
        acpSessionId: ID,
        status: 'running',
        title: null,
        config: fast,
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
    await connection.prompt(ID, [{ type: 'text', text: 'go' }])
    expect(turns).toEqual(['two/org/beta'])
    expect(thread.session.config.find((o) => o.id === 'fast_mode')?.value).toBe('off')
    expect(model(thread.session.config)?.value).toBe('two/org/beta')
    expect(model((await connection.resumeSession(ID, '/repo')).config)?.value).toBe('two/org/beta')
    expect(model((await connection.loadSession(KEY, '/repo')).config)?.value).toBe('two/org/beta')
    expect((await read()).patches).toEqual([{ key: KEY, model: 'two/org/beta' }])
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
