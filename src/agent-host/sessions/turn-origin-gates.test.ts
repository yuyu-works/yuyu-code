// Kettu's own gates follow who set off the running turn, not the session as a whole: Full access
// passes what it may in the owner's own turns alone (#9132), and only those apply an ordinary
// change to Kettu's own setup directly (#8694). What Bots and Routines are takes more in every mode:
// the user's own words alone, and nothing beside them that calls tools itself (#1087).

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_FULL_ACCESS } from '@shared/agents'
import type { SwarmMemberState, SwarmSnapshot } from '@shared/swarm'
import type {
  BackgroundTaskView,
  ConfigOption,
  FromChannel,
  FromDevice,
  FromSession,
  Patch,
} from '@shared/thread'
import { TURN_SOURCES } from '@shared/turn-origin'
import type { AgentManager } from '../agents'
import type { SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { GateAction } from '../permission-gates'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { MapperEffect } from '../session-updates'
import { SessionManager, type SessionEvents } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { TurnOrigin, TurnSource } from '../turn-origin'

const MODES = [
  'default',
  'plan',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  ANTIGRAVITY_FULL_ACCESS,
]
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
  'project.register',
  'memory.global',
  'browser.upload',
  'device.physical',
  'ssh.access',
  'ssh.access.production',
  'ssh.exec',
]
/** What it passes only while nothing else can call tools in that turn. */
const FOR_THE_OWNER_ALONE: GateAction[] = ['routine.change', 'bot.change']
/** What `access` in `setup` gives in the owner's own Full access turn. */
const OWNER = {
  origin: 'owner',
  tier: 'full',
  full: true,
  always: ['ask'],
  rest: ['allow'],
  alone: ['allow'],
  direct: true,
}
/** The same while something else may call tools in it. */
const NOT_ALONE = { ...OWNER, alone: ['default'], direct: false }
/** What it gives in every other turn, which `origin` set off. */
const others = (origin: TurnOrigin) => ({
  origin,
  tier: 'ask',
  full: false,
  always: ['ask'],
  rest: ['default'],
  alone: ['default'],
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
  const targets = new Map<string, SessionTarget>()
  /** Whether the agent may have left a subagent running that it does not tell of. */
  const untold = { may: false }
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
    mayRunUntoldSubagents: () => untold.may,
    register: (acpId: string, target: SessionTarget) => targets.set(acpId, target),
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
    timings: { cancelFallbackMs: 20 },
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
  /** A message of the user's own, unless `options` say otherwise. */
  const say = (
    id: string,
    options: {
      from?: FromSession
      channel?: FromChannel
      kettu?: true
      source?: TurnSource
    } = { source: 'user' },
  ) => sessions.queue(id, text, undefined, undefined, undefined, options)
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
    alone: decisions(id, FOR_THE_OWNER_ALONE),
    direct: sessions.directConfigAccess(id),
  })
  const effect = (id: string, ...effects: MapperEffect[]) =>
    targets.get(`acp-${id}`)!.apply({ patches: [], effects })
  /** Stops the running turn, which the agent answers only once what this gives is called. */
  const stop = async (id: string) => {
    const answer = running.get(`acp-${id}`)!
    running.delete(`acp-${id}`)
    await sessions.cancel(id)
    await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
    return answer
  }
  /** The agent tells of its team, one member of which is in `state`. */
  const team = (id: string, state: SwarmMemberState) => {
    const members = [{ role: 'worker', state }]
    const swarm = { members, posts: [] } as unknown as SwarmSnapshot
    const patches: Patch[] = [{ op: 'session.update', changes: { swarm } }]
    targets.get(`acp-${id}`)!.apply({ patches, effects: [] })
  }
  return {
    sessions,
    file,
    during,
    started,
    end,
    finish,
    stop,
    say,
    tell,
    access,
    effect,
    team,
    untold,
  }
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
    const paired = () =>
      h.sessions.queue('own', text, undefined, phone, undefined, { source: 'user' })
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

describe.each(['full', 'auto'] as const)(
  "what Bots and Routines are, by the user's own words alone, in %s (#1087)",
  (id) => {
    const own = () => record(id, id === 'full' ? FULL : AUTO)
    /** What the user's own turn gives, and what it gives while others may call in it. */
    const alone = id === 'full' ? OWNER : { ...others('owner'), direct: true }
    const asks = id === 'full' ? NOT_ALONE : others('owner')
    const outside = { ...from('peer'), outside: true as const }
    const task = (kind: BackgroundTaskView['kind']): BackgroundTaskView => ({
      id: kind,
      kind,
      title: kind,
      status: 'running',
      startedAt: 1,
      endedAt: null,
      summary: null,
    })
    const running = (now: boolean, unnamed?: true): MapperEffect => ({
      kind: 'backgroundRunning',
      running: now,
      listed: true,
      ...(unnamed ? { unnamed } : {}),
    })
    const listed = (...tasks: BackgroundTaskView[]): MapperEffect[] => [
      { kind: 'tasks', tasks },
      running(tasks.length > 0),
    ]
    const subagent = (state: 'running' | 'idle'): MapperEffect => ({
      kind: 'subagent',
      sessionId: 'acp-helper',
      state:
        state === 'running'
          ? { kind: 'running' }
          : { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null },
    })
    const OWN_TURN: MapperEffect = { kind: 'agentTurn', phase: 'started' }
    const OWN_TURN_ENDS: MapperEffect = {
      kind: 'agentTurn',
      phase: 'ended',
      result: { stopReason: 'end_turn', tokens: null, models: [] },
    }

    async function start(session: SessionRecord = own()) {
      const h = await setup([session])
      const look = h.access(id)
      return {
        ...h,
        look,
        effect: (...effects: MapperEffect[]) => h.effect(id, ...effects),
        /** What a turn that the user starts gives, or what `see` gives in it. */
        mine: <T = ReturnType<typeof look>>(see: () => T = look as () => T) =>
          h.during(id, () => h.say(id), see),
        /** Runs a turn of someone else's, in which the agent leaves something running. */
        leaves: (...effects: MapperEffect[]) =>
          h.during(
            id,
            () => h.tell(id, outside),
            () => h.effect(id, ...effects),
          ),
      }
    }

    it.each<[string, MapperEffect[], MapperEffect[]]>([
      ['a subagent', [subagent('running')], [subagent('idle')]],
      [
        'a subagent beside a command',
        [subagent('running'), ...listed(task('shell'))],
        [subagent('idle'), ...listed(task('shell'))],
      ],
      ['a workflow', listed(task('workflow')), listed()],
      ['work of another kind', listed(task('other')), listed()],
      ['work it does not name', [running(true)], [running(false)]],
      [
        'more than the command it names',
        [...listed(task('shell')), running(true, true)],
        listed(task('shell')),
      ],
    ])('asks while %s left by another turn runs', async (_name, starts, ends) => {
      const h = await start()
      await h.leaves(...starts)
      for (let turns = 0; turns < 2; turns++) expect(await h.mine()).toEqual(asks)
      h.effect(...ends)
      expect(await h.mine()).toEqual(alone)
    })

    it('asks while an agent that does not tell of its subagents may run one', async () => {
      const h = await start()
      h.untold.may = true
      await h.leaves()
      expect(await h.mine()).toEqual(asks)
      // The agent runs as another process by now.
      h.untold.may = false
      expect(await h.mine()).toEqual(alone)
      h.untold.may = true
      expect(await h.mine()).toEqual(alone)
    })

    it('asks while a member of a team that another turn set up works', async () => {
      const h = await start()
      await h.during(
        id,
        () => h.tell(id, outside),
        () => h.team(id, 'working'),
      )
      expect(await h.mine()).toEqual(asks)
      h.team(id, 'waiting')
      expect(await h.mine()).toEqual(alone)
    })

    it('asks until the agent has answered that another turn was stopped', async () => {
      const h = await start()
      await h.tell(id, outside)
      await h.started(id)
      const answer = await h.stop(id)
      expect(await h.mine()).toEqual(asks)
      answer()
      expect(await h.mine()).toEqual(alone)
    })

    it("judges a subagent by its session's turn", async () => {
      const h = await setup([own(), record('helper', FULL, { origin: 'subagent', parentId: id })])
      const acts = () => [id, 'helper'].map((session) => h.sessions.actsForUser(session))
      expect(await h.during(id, () => h.say(id), acts)).toEqual([true, true])
      expect(await h.during(id, () => h.tell(id, outside), acts)).toEqual([false, false])
    })

    it.each<[string, MapperEffect[]]>([
      ['a command', listed(task('shell'))],
      ['a monitor', listed(task('monitor'))],
      ['a timer', [{ kind: 'scheduled', jobs: 1 }]],
    ])('does not ask while only %s runs, but in the turn that it wakes', async (_name, starts) => {
      const h = await start()
      await h.leaves(...starts)
      expect(await h.mine()).toEqual(alone)
      // Whatever calls between turns is not in one of the user's.
      expect(h.look()).toEqual(asks)

      h.effect(OWN_TURN)
      expect(h.look()).toEqual(asks)
      h.effect(OWN_TURN_ENDS)
      expect(h.look()).toEqual(asks)
      expect(await h.mine()).toEqual(alone)
      for (const phase of ['started', 'joined'] as const) {
        const crossed = () => {
          h.effect({ kind: 'agentTurn', phase })
          const seen = h.look()
          if (phase === 'started') h.effect(OWN_TURN_ENDS)
          return seen
        }
        expect(await h.mine(crossed)).toEqual(asks)
      }
    })

    it('asks in a turn of the user until one that the agent began before it ends', async () => {
      const h = await start()
      await h.say(id)
      await h.started(id)
      h.effect(OWN_TURN)
      await h.say(id)
      h.end(id)
      await h.started(id)
      expect(h.look()).toEqual(asks)
      h.effect(OWN_TURN_ENDS)
      expect(h.look()).toEqual(alone)
      await h.finish(id)
    })

    it('does not ask for what the turns of the user alone left', async () => {
      const h = await start()
      await h.mine(() => h.effect(subagent('running'), ...listed(task('shell'), task('other'))))
      expect(h.look()).toEqual(alone)
      expect(await h.mine()).toEqual(alone)
    })

    it('takes what the user wrote alone, and what Kettu carries on of it', async () => {
      const h = await start()
      const direct: TurnSource[] = []
      for (const source of TURN_SOURCES) {
        await h.mine()
        const seen = await h.during(id, () => h.say(id, { kettu: true, source }), h.look)
        if (seen.alone.includes('allow') || seen.direct) direct.push(source)
      }
      expect(direct).toEqual(['user', 'resume'])

      // Neither is a turn that another session's message has joined.
      await h.say(id)
      await h.started(id)
      expect(h.look()).toEqual(alone)
      await h.tell(id, from('peer'))
      await vi.waitFor(() => expect(h.look()).toEqual(asks))
      await h.finish(id)

      // Nor is one that Kettu began, once the user's message has joined it.
      await h.mine()
      await h.say(id, { kettu: true, source: 'notice' })
      await h.started(id)
      const { itemId } = await h.say(id)
      await h.sessions.steer(id, itemId!)
      expect(h.look()).toEqual(asks)
      await h.finish(id)
    })

    it('starts over with a message to an agent that only waits for a command', async () => {
      const mode = id === 'full' ? ANTIGRAVITY_FULL_ACCESS : AUTO
      const h = await start(record(id, mode, { agentId: 'antigravity' }))
      const waits = (waiting: boolean) =>
        h.effect(...listed(task('shell')), { kind: 'waitingBackground', waiting })
      await h.tell(id, from('peer'))
      await h.started(id)
      waits(true)
      await h.say(id)
      expect(h.look()).toEqual(alone)
      waits(true)
      expect(h.look()).toEqual(asks)
      // The command ended, and the agent goes on in the prompt that is still open.
      waits(false)
      expect(h.look()).toEqual(asks)
      await h.finish(id)

      // One that was queued behind another turn goes in once the agent only waits.
      await h.mine()
      await h.say(id, { kettu: true, source: 'notice' })
      await h.started(id)
      await h.say(id)
      expect(h.look()).toEqual(asks)
      waits(true)
      await vi.waitFor(() => expect(h.look()).toEqual(alone))
      await h.finish(id)
    })
  },
)
