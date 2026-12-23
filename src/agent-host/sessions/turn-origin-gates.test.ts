// Kettu's own gates follow who set off the running turn, not the session as a whole: Full access
// passes what it may in the owner's own turns alone (#9132), and only those apply an ordinary
// change to Kettu's own setup directly (#8694).

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfigOption, FromChannel, FromDevice, FromSession } from '@shared/thread'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { GateAction } from '../permission-gates'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager, type SessionEvents } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { TurnOrigin } from '../turn-origin'

const MODES = ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']
const FULL = 'bypassPermissions'
const AUTO = 'auto'

const GROUP: FromChannel = { channelKey: 'plugin:chat:main', title: 'Chat', chatTitle: 'Team' }
const OWN_CHAT: FromChannel = { channelKey: 'plugin:chat:main', title: 'Chat', direct: true }

/** What waits for the user in every mode, in the owner's own Full access turns too. */
const ALWAYS_ASKED: GateAction[] = [
  'marketplace.publish',
  'marketplace.publish.public',
  'marketplace.unlist',
  'marketplace.delete',
  'repo.config',
  'workflow.approve',
  'ssh.exec.risky',
  'device.erase',
]
/** What Full access passes, in the owner's own turns alone. */
const FOR_THE_OWNER: GateAction[] = [
  'settings.change',
  'extension.install',
  'mcp.add',
  'mcp.switch',
  'routine.change',
  'bot.change',
  'project.register',
  'memory.global',
  'browser.upload',
  'device.physical',
  'ssh.access',
  'ssh.access.production',
  'ssh.exec',
]
/** What `access` in `setup` gives in the owner's own Full access turn. */
const OWNER = {
  origin: 'owner',
  tier: 'full',
  full: true,
  always: ['ask'],
  rest: ['allow'],
  direct: true,
}
/** What it gives in every other turn, which `origin` set off. */
const others = (origin: TurnOrigin) => ({
  origin,
  tier: 'ask',
  full: false,
  always: ['ask'],
  rest: ['default'],
  direct: false,
})

let dir: string
let repo: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-turn-origin-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo)
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

function record(id: string, mode: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: repo,
    title: id,
    createdAt: 100,
    updatedAt: 200,
    lastViewedAt: null,
    parentId: null,
    origin: 'user',
    description: null,
    branch: null,
    config: { mode },
    ...over,
  }
}

function botRef(sourceKind?: 'channel' | 'webhook' | 'main' | 'routine') {
  return { botId: 'bot-1', role: 'work' as const, ...(sourceKind ? { sourceKind } : {}) }
}

/** A manager over `records`, whose agent answers each prompt once `finish` is called. */
async function setup(records: readonly SessionRecord[], settings: object = {}) {
  const store = sessionsFile(dir, () => {})
  if (records.length > 0) {
    store.save({ version: 1, sessions: [...records] })
    await store.flush()
  }
  const saved = (await sessionsFile(dir, () => {}).load()).sessions
  const modeOf = new Map(saved.map((item) => [item.acpSessionId, String(item.config?.mode)]))
  const running = new Map<string, () => void>()
  const configOf = (acpId: string): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: modeOf.get(acpId) ?? 'default',
      choices: MODES.map((value) => ({ value, name: value })),
    },
  ]
  const reopened = async (acpId: string) => ({ config: configOf(acpId), commands: [] })
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: () => {},
    unregister: () => {},
    reopen: () => {},
    rootOf: (id: string) => id,
    resumeSession: reopened,
    loadSession: reopened,
    setConfigOption: async (acpId: string, _optionId: string, value: string) => {
      modeOf.set(acpId, value)
      return configOf(acpId)
    },
    prompt: (acpId: string) =>
      new Promise((resolve) => {
        running.set(acpId, () =>
          resolve({ stopReason: 'end_turn' as const, tokens: null, models: [] }),
        )
      }),
    steer: async () => 'injected' as const,
    cancel: async () => {},
    closeSession: async () => {},
  }
  const capabilities = {
    loadSession: true,
    resumeSession: true,
    steering: true,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { init: { capabilities }, connection }
  const file = sessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      offersFullAccess: () => true,
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Agent',
      signedIn: () => {},
      sessionActivityChanged: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {}, startedSessions: { reports: null }, ...settings }) as never,
    botChatCeiling: () => 'full',
    botChatLevel: () => 'full',
  })
  managers.push(sessions)
  await sessions.load()

  const started = (id: string) =>
    vi.waitFor(() => expect(running.has(`acp-${id}`)).toBe(true), { timeout: 5000 })
  const end = (id: string) => {
    running.get(`acp-${id}`)!()
    running.delete(`acp-${id}`)
  }
  const finish = async (id: string) => {
    end(id)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
  }
  /** Runs a turn a message starts, and gives what `look` sees while it runs. */
  const during = async <T>(id: string, send: () => Promise<unknown>, look: () => T): Promise<T> => {
    await send()
    await started(id)
    const seen = look()
    await finish(id)
    return seen
  }
  const text = [{ type: 'text' as const, text: 'Go on' }]
  const say = (id: string, options?: { from?: FromSession; channel?: FromChannel; kettu?: true }) =>
    sessions.queue(id, text, undefined, undefined, undefined, options)
  const tell = (id: string, from: FromSession) => sessions.sendFromTool(id, 'Go on', from, false)
  const decisions = (id: string, actions: readonly GateAction[]) => [
    ...new Set(actions.map((action) => sessions.gate(id, action))),
  ]
  const access = (id: string) => () => ({
    origin: sessions.turnOrigin(id),
    tier: sessions.accessTier(id),
    full: sessions.isSessionFullAccess(id),
    always: decisions(id, ALWAYS_ASKED),
    rest: decisions(id, FOR_THE_OWNER),
    direct: sessions.directConfigAccess(id),
  })
  return { sessions, file, during, started, end, finish, say, tell, access }
}

const from = (sessionId: string): FromSession => ({ sessionId, title: sessionId, report: false })

describe('who a Full access session works for (#9132)', () => {
  it('follows each turn of one group chat, whoever wrote the one before', async () => {
    const group = record('group', FULL, {
      origin: 'bot_main',
      botModeChosen: true,
      bot: { ...botRef('main'), role: 'main' },
    })
    const h = await setup([group])
    const look = h.access('group')
    const channel = () => h.say('group', { channel: GROUP })

    expect(await h.during('group', channel, look)).toEqual(others('outside'))
    expect(await h.during('group', () => h.say('group'), look)).toEqual(OWNER)
    expect(await h.during('group', channel, look)).toEqual(others('outside'))
    expect(look()).toEqual(others('outside'))
  })

  it('is never for a chat a channel opened, whoever writes there', async () => {
    const chat = record('chat', FULL, {
      origin: 'bot_main',
      botModeChosen: true,
      bot: { ...botRef('channel'), role: 'main' },
    })
    const h = await setup([chat])
    const look = h.access('chat')
    expect(look()).toEqual(others('outside'))
    expect(await h.during('chat', () => h.say('chat'), look)).toEqual(others('owner'))
  })

  it.each([
    ['webhook', 'outside'],
    ['channel', 'outside'],
    ['routine', 'unattended'],
    ['main', 'unattended'],
  ] as const)(
    'is never for work of a Bot that a %s set off, whoever writes there',
    async (sourceKind, origin) => {
      const h = await setup([record('work', FULL, { origin: 'bot_work', bot: botRef(sourceKind) })])
      const look = h.access('work')
      expect(look()).toEqual(others(origin))
      const followUp = () => h.say('work', { from: from('') })
      expect(await h.during('work', followUp, look)).toEqual(others(origin))
      expect(await h.during('work', () => h.say('work'), look)).toEqual(others('owner'))
    },
  )

  it('is for the owner in the app and on their paired phone, and in no chat app', async () => {
    const h = await setup([
      record('own', FULL),
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    expect(await h.during('own', () => h.say('own'), h.access('own'))).toEqual(OWNER)
    const text = [{ type: 'text' as const, text: 'Go on' }]
    const phone = { id: 'device-1', name: 'Phone' } as FromDevice
    const paired = () => h.sessions.queue('own', text, undefined, phone)
    expect(await h.during('own', paired, h.access('own'))).toEqual(OWNER)
    expect(await h.during('bot', () => h.say('bot'), h.access('bot'))).toEqual(OWNER)

    const chat = (channel: FromChannel) => () => h.say('bot', { channel })
    expect(await h.during('bot', chat(OWN_CHAT), h.access('bot'))).toEqual(others('owner_channel'))
    // A message its plugin does not call private counts as someone else's.
    const unknown = { ...OWN_CHAT, direct: undefined }
    expect(await h.during('bot', chat(unknown), h.access('bot'))).toEqual(others('outside'))
  })

  it('is not for unattended turns, though no one outside set them off', async () => {
    const h = await setup([
      record('routine', FULL, {
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1' } as never,
      }),
      record('child', FULL, { startedBy: 'own' }),
      record('remote', FULL, {
        remoteStartedBy: { hostId: 'host-2', hostName: 'Studio', sessionId: 's-9' },
      }),
      record('own', FULL),
    ])
    for (const id of ['routine', 'child', 'remote']) {
      expect(h.access(id)(), id).toEqual(others('unattended'))
    }
    // A report another session sends is not the owner's word either.
    const report = () => h.tell('own', from('child'))
    expect(await h.during('own', report, h.access('own'))).toEqual(others('unattended'))
    expect(await h.during('own', () => h.say('own'), h.access('own'))).toEqual(OWNER)
  })

  it('stays off in the sessions such a turn writes to', async () => {
    const h = await setup([
      record('work', FULL, { origin: 'bot_work', bot: botRef('webhook') }),
      record('next', FULL),
      record('far', FULL),
    ])
    const relay = () => h.tell('next', from('work'))
    expect(await h.during('next', relay, h.access('next'))).toEqual(others('outside'))
    expect(h.access('next')()).toEqual(others('outside'))
    // From another computer the message itself says so.
    const far = { ...from('elsewhere'), hostId: 'host-2', outside: true as const }
    const told = () => h.tell('far', far)
    expect(await h.during('far', told, h.access('far'))).toEqual(others('outside'))
    expect(await h.during('far', () => h.say('far'), h.access('far'))).toEqual(OWNER)
  })

  it('keeps the origin when Kettu carries the turn on, across a restart too', async () => {
    const h = await setup([
      record('bot', FULL, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    const look = h.access('bot')
    const group = () => h.say('bot', { channel: GROUP })
    expect(await h.during('bot', group, look)).toEqual(others('outside'))
    const resumed: FromSession = {
      ...from(''),
      event: { kind: 'retried' },
    }
    const retry = () => h.say('bot', { kettu: true, from: resumed })
    expect(await h.during('bot', retry, look)).toEqual(others('outside'))
    await h.sessions.flush()

    const again = await setup([])
    const after = again.access('bot')
    expect(after()).toEqual(others('outside'))
    const carryOn = () => again.say('bot', { kettu: true, from: resumed })
    expect(await again.during('bot', carryOn, after)).toEqual(others('outside'))
    expect(await again.during('bot', () => again.say('bot'), after)).toEqual(OWNER)
  })

  it('stays with the steps of a workflow such a turn started, and the sessions they start', async () => {
    const step = { taskId: 't-1', stepId: 'build', roundId: 'r-1', outside: true as const }
    const h = await setup([
      record('step', FULL, { origin: 'task', task: step }),
      record('child', FULL),
    ])
    const look = h.access('step')
    const kettu = () => h.say('step', { kettu: true })
    expect(look()).toEqual(others('outside'))
    expect(await h.during('step', kettu, look)).toEqual(others('outside'))
    const child = () => h.tell('child', from('step'))
    expect(await h.during('child', child, h.access('child'))).toEqual(others('outside'))
    // The owner's own message there is theirs; what the workflow sends after it is not.
    expect(await h.during('step', () => h.say('step'), look)).toEqual(others('owner'))
    expect(await h.during('step', kettu, look)).toEqual(others('outside'))
    await h.sessions.flush()

    const again = await setup([])
    const after = again.access('step')
    expect(after()).toEqual(others('outside'))
    const carryOn = () => again.say('step', { kettu: true })
    expect(await again.during('step', carryOn, after)).toEqual(others('outside'))
  })

  it('is not for the steps of a workflow the owner started either', async () => {
    const step = { taskId: 't-1', stepId: 'build', roundId: 'r-1' }
    const h = await setup([record('step', FULL, { origin: 'task', task: step })])
    const look = h.access('step')
    const kettu = () => h.say('step', { kettu: true })
    expect(await h.during('step', kettu, look)).toEqual(others('unattended'))
    expect(await h.during('step', () => h.say('step'), look)).toEqual(others('owner'))
  })

  it('narrows a running turn that such a message joins, and never widens one', async () => {
    const h = await setup([record('own', FULL)])
    await h.say('own')
    await h.started('own')
    expect(h.sessions.accessTier('own')).toBe('full')
    await h.sessions.sendFromTool('own', 'More', { ...from('x'), outside: true }, false)
    await vi.waitFor(() => expect(h.sessions.accessTier('own')).toBe('ask'))
    await h.sessions.sendFromTool('own', 'More', from('x'), false)
    await vi.waitFor(async () => {
      const { entries } = (await h.sessions.snapshot('own'))!
      expect(entries.filter((entry) => entry.kind === 'user')).toHaveLength(3)
    })
    expect(h.sessions.accessTier('own')).toBe('ask')
    await h.finish('own')
  })

  it('applies no change directly with Strict permissions on', async () => {
    const h = await setup([record('own', FULL)], { strictPermissions: true })
    const own = await h.during('own', () => h.say('own'), h.access('own'))
    expect(own).toEqual({ ...OWNER, direct: false })
  })
})

describe('how high what a turn sends out may go', () => {
  /** Who set off the session's last turn, and the highest level what it sends out may get. */
  const turnOf = (h: Awaited<ReturnType<typeof setup>>, id: string) => () => [
    h.sessions.turnOrigin(id),
    h.sessions.turnCeiling(id),
  ]
  const outside = { ...from('x'), outside: true as const }

  it('is what the message that set it off says, and what the turn it writes on from had', async () => {
    const h = await setup([record('chat', FULL), record('next', FULL)])
    const [chat, next] = [turnOf(h, 'chat'), turnOf(h, 'next')]
    const relay = () => h.tell('next', from('chat'))

    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    expect(await h.during('chat', told, chat)).toEqual(['outside', 'write'])
    expect(await h.during('next', relay, next)).toEqual(['outside', 'write'])
    // One that does not say gives none, which counts as the lowest.
    expect(await h.during('chat', () => h.tell('chat', outside), chat)).toEqual([
      'outside',
      undefined,
    ])
    expect(await h.during('next', relay, next)).toEqual(['outside', undefined])
    // The owner's own turns have none, nor do those of what they send on.
    expect(await h.during('chat', () => h.say('chat'), chat)).toEqual(['owner', undefined])
    expect(await h.during('next', relay, next)).toEqual(['unattended', undefined])
  })

  it('is null for a message sent before its session came to be in such a turn', async () => {
    const h = await setup([
      record('chat', FULL),
      record('next', FULL),
      record('hook', FULL, { origin: 'bot_work', bot: botRef('webhook') }),
    ])
    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    await h.during('chat', told, () => null)
    const earlier: FromSession = { ...from('chat'), ceiling: null }
    const next = turnOf(h, 'next')
    expect(await h.during('next', () => h.tell('next', earlier), next)).toEqual(['outside', null])
    // Work that someone else opened stays theirs, whoever writes to it.
    const hook = turnOf(h, 'hook')
    expect(await h.during('hook', () => h.tell('hook', earlier), hook)).toEqual([
      'outside',
      undefined,
    ])
  })

  it('goes down with each message that joins the turn, and never up', async () => {
    const h = await setup([record('own', FULL)])
    const own = turnOf(h, 'own')
    await h.say('own')
    await h.started('own')
    const joins = async (message: FromSession, expected: unknown[]) => {
      const { entries } = (await h.sessions.snapshot('own'))!
      await h.sessions.sendFromTool('own', 'More', message, false)
      await vi.waitFor(async () => {
        const now = (await h.sessions.snapshot('own'))!
        expect(now.entries.length).toBeGreaterThan(entries.length)
      })
      expect(own()).toEqual(expected)
    }
    await joins({ ...outside, ceiling: null }, ['outside', null])
    await joins({ ...outside, ceiling: 'commands' }, ['outside', 'commands'])
    await joins({ ...outside, ceiling: 'write' }, ['outside', 'write'])
    await joins({ ...outside, ceiling: 'commands' }, ['outside', 'write'])
    await joins({ ...from('x'), ceiling: null }, ['outside', 'write'])
    await joins(outside, ['outside', undefined])
    await joins({ ...outside, ceiling: 'write' }, ['outside', undefined])
    await h.finish('own')
  })

  it('goes with a message that waits, whatever turn its session is in by then', async () => {
    const h = await setup([record('chat', FULL), record('next', FULL)])
    const told = () => h.tell('chat', { ...outside, ceiling: 'write' })
    await h.during('chat', told, () => null)
    await h.say('next')
    await h.started('next')
    await h.say('next', { from: from('chat') })
    await h.during(
      'chat',
      () => h.say('chat'),
      () => null,
    )
    expect(turnOf(h, 'chat')()).toEqual(['owner', undefined])
    h.end('next')
    await h.started('next')
    expect(turnOf(h, 'next')()).toEqual(['outside', 'write'])
    await h.finish('next')
  })

  it('stays with the turn when Kettu carries it on, across a restart too', async () => {
    const h = await setup([
      record('chat', FULL),
      record('next', FULL),
      record('damaged', FULL, { turnOrigin: 'outside', turnCeiling: 'everything' as never }),
    ])
    expect(turnOf(h, 'damaged')()).toEqual(['outside', undefined])
    const told = (ceiling: FromSession['ceiling']) => ({ ...outside, ceiling })
    await h.during(
      'chat',
      () => h.tell('chat', told('write')),
      () => null,
    )
    await h.during(
      'next',
      () => h.tell('next', told(null)),
      () => null,
    )
    await h.sessions.flush()

    const again = await setup([])
    const chat = turnOf(again, 'chat')
    expect(chat()).toEqual(['outside', 'write'])
    expect(turnOf(again, 'next')()).toEqual(['outside', null])
    const resumed: FromSession = { ...from(''), event: { kind: 'retried' } }
    const carryOn = () => again.say('chat', { kettu: true, from: resumed })
    expect(await again.during('chat', carryOn, chat)).toEqual(['outside', 'write'])
    expect(await again.during('chat', () => again.say('chat'), chat)).toEqual(['owner', undefined])
  })
})

describe("Kettu's own setup below Full access (#8694)", () => {
  // Auto is a mode of the agent's own: Kettu's gates take it as Ask.
  it('is changed directly in the turns the owner started alone', async () => {
    const h = await setup([record('own', AUTO), record('peer', AUTO)])
    const look = h.access('own')
    const mine = { ...others('owner'), direct: true }
    expect(await h.during('own', () => h.say('own'), look)).toEqual(mine)
    const peer = () => h.tell('own', from('peer'))
    expect(await h.during('own', peer, look)).toEqual(others('unattended'))
    expect(await h.during('own', () => h.say('own'), look)).toEqual(mine)
  })

  it('asks in sessions the owner did not start, also once they write there', async () => {
    const records = [
      record('routine', AUTO, {
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1' } as never,
      }),
      record('work', AUTO, { origin: 'bot_work', bot: botRef('main') }),
      record('child', AUTO, { startedBy: 'own', parentId: 'own' }),
      record('remote', AUTO, {
        remoteStartedBy: { hostId: 'host-2', hostName: 'Studio', sessionId: 's-9' },
      }),
    ]
    const h = await setup([...records, record('own', AUTO)])
    for (const { id } of records) {
      expect(h.access(id)(), id).toEqual(others('unattended'))
      expect(await h.during(id, () => h.say(id), h.access(id)), id).toEqual(others('owner'))
    }
  })

  it('asks in the turns of a channel, private or not', async () => {
    const h = await setup([
      record('bot', AUTO, { origin: 'bot_main', botModeChosen: true, bot: botRef('main') }),
    ])
    const chat = (channel: FromChannel) => () => h.say('bot', { channel })
    expect(await h.during('bot', chat(OWN_CHAT), h.access('bot'))).toEqual(others('owner_channel'))
    expect(await h.during('bot', chat(GROUP), h.access('bot'))).toEqual(others('outside'))
  })
})
