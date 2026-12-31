// The level a message from outside runs at in a chat other people write in: each one gets a turn at
// its sender's own permission, and the session's own mode is only the owner's.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { ANTIGRAVITY_FULL_ACCESS as AGY_FULL } from '@shared/agents'
import type { BotTurnAccess } from '@shared/bot-channel-roles'
import type { BotGrantLevel } from '@shared/bots'
import type { CommandRun, ConfigOption, FromChannel, FromSession } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { PromptOptions } from '../connection'
import { CodexConnection } from '../codex/connection'
import type { SkillLists } from '../codex/skill-lists'
import { FakeAppServer, threadResponse, turn } from '../testing/fake-app-server'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { t } from '../i18n'
import { SessionManager } from '../sessions'
import type { MapperOutput } from '../session-updates'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import type { SessionEvents } from './deps'
import { levelOfPrompt, mayShareTurn, type LevelPrompt, type TurnSender } from './outside-turns'

const textOf = (blocks: { text?: string }[]) => blocks.map((block) => block.text ?? '').join('')
const FULL = 'bypassPermissions'
const ASK = 'default'
const CHAT = 'group'
const ACP = 'acp-group'
/** A command of the owner's, which adds a skill and an MCP server to its session. */
const DEPLOY: CommandRun = { name: 'deploy', origin: { kind: 'user' }, sent: 'Expanded steps' }
const EVERY_MODE = ['plan', ASK, 'acceptEdits', 'auto', FULL]
const CODEX_MODES = ['read-only', 'workspace-write', 'agent', 'agent-full-access']
const AGY_MODES = ['plan', ASK, 'accept-edits', 'auto', AGY_FULL]

let dir: string
let repo: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-outside-turns-'))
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

/** A group's chat whose own mode is `mode`, over an agent that answers once `finish` is called. */
async function setup(
  mode = FULL,
  over: Partial<SessionRecord> = {},
  modes = ['plan', ASK, 'acceptEdits', FULL],
  ceiling?: (sender: TurnSender | null) => BotGrantLevel,
  chatLevel: BotGrantLevel = 'full',
  chatCeiling = chatLevel,
  codex?: CodexConnection,
) {
  const store = sessionsFile(dir, () => {})
  store.save({
    version: 1,
    sessions: [
      {
        id: CHAT,
        agentId: 'claude-code',
        acpSessionId: ACP,
        projectPath: repo,
        title: 'Release group',
        createdAt: 100,
        updatedAt: 200,
        lastViewedAt: null,
        parentId: null,
        origin: 'bot_main',
        description: null,
        branch: null,
        config: { mode },
        botModeChosen: true,
        bot: { botId: 'bot-1', role: 'main', sourceKind: 'channel' },
        ...over,
      },
    ],
  })
  await store.flush()
  const agent = {
    mode,
    /** Every mode it was set to. */
    modes: [] as string[],
    /** Modes the agent does not take. */
    refuses: [] as string[],
    /** Modes the agent says yes to and stays out of. */
    ignores: [] as string[],
    /** Its options besides the mode, and every value one of them was set to. */
    more: [] as ConfigOption[],
    picked: [] as string[],
    /** What its next start waits for. */
    starting: null as Promise<void> | null,
    /** What it waits for before it is in the next mode it is set to. */
    setting: null as Promise<void> | null,
    /** The mode Antigravity restarts into once its turn is over, and that restart. */
    next: null as string | null,
    restarting: null as Promise<void> | null,
    prompts: [] as { text: string; mode: string }[],
    steered: [] as string[],
    steerModes: [] as string[],
    /** What becomes of a message sent into its turn, when it does not just take it. */
    steers: null as (() => Promise<'injected' | 'promptRequired'>) | null,
    end: null as ((reason?: 'end_turn' | 'cancelled') => void) | null,
    /** Has its provider turn the prompt away for now, so it is sent again, or for good. */
    busy: null as (() => void) | null,
    fail: null as (() => void) | null,
    target: null as {
      update: (update: SessionUpdate) => void
      apply: (output: MapperOutput) => void
      requestPermission: (request: unknown, signal: AbortSignal) => Promise<unknown>
    } | null,
  }
  const configOf = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: agent.mode,
      choices: modes.map((value) => ({ value, name: value })),
      ...(agent.next && {
        pending: { value: agent.next, wait: agent.restarting ? 'restarting' : 'turn' },
      }),
    },
    ...agent.more,
  ]
  const tell = () =>
    agent.target!.apply({
      patches: [{ op: 'session.update', changes: { config: configOf() } }],
      effects: [],
    })
  const restart = async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    agent.mode = agent.next!
    agent.next = agent.restarting = null
    tell()
  }
  const reopened = async () => {
    await agent.starting
    return { config: configOf(), commands: [] }
  }
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (_id: string, target: never) => void (agent.target = target),
    unregister: () => {},
    nextModeOf: () => agent.next,
    reopen: () => {},
    rootOf: (id: string) => id,
    newSession: async () => ({ sessionId: 'acp-next', ...(await reopened()) }),
    resumeSession: reopened,
    loadSession: reopened,
    setConfigOption: async (_id: string, option: string, value: string) => {
      if (agent.refuses.includes(value)) throw new Error('not now')
      const isMode = option === 'mode'
      void (isMode ? agent.modes : agent.picked).push(value)
      await agent.setting
      if (agent.restarting) await agent.restarting
      if (isMode && over.agentId === 'antigravity') {
        const restarts = (value === AGY_FULL) !== (agent.mode === AGY_FULL)
        agent.next = restarts && agent.end ? value : null
        if (agent.next) return configOf()
      }
      if (isMode && !agent.ignores.includes(value)) agent.mode = value
      agent.more = agent.more.map((item) =>
        item.id === option ? ({ ...item, value } as ConfigOption) : item,
      )
      return configOf()
    },
    prompt: async (_id: string, blocks: { text?: string }[]) => {
      if (agent.restarting) await agent.restarting
      return new Promise((resolve, reject) => {
        agent.prompts.push({ text: textOf(blocks), mode: agent.mode })
        agent.end = (stopReason = 'end_turn') => resolve({ stopReason, tokens: null, models: [] })
        agent.busy = () => reject(new Error('Too many concurrent requests'))
        agent.fail = () => reject(new Error('The model does not exist'))
      })
    },
    steer: async (_id: string, blocks: { text?: string }[]) => {
      if (agent.steers) return agent.steers()
      agent.steered.push(textOf(blocks))
      agent.steerModes.push(agent.mode)
      return 'injected' as const
    },
    cancel: async () => {},
    closeSession: async () => {},
  }
  const capabilities = {
    loadSession: true,
    resumeSession: true,
    steering: true,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { init: { capabilities }, connection: codex ?? connection }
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
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {}, startedSessions: { reports: null } }) as never,
    timings: { concurrencyRetryBackoffMs: 0, botModeRetryMs: 50 },
    commands: {
      expand: async (text) =>
        text.startsWith('/deploy')
          ? { run: DEPLOY, needs: { skills: ['release'], mcp: ['cloud'] } }
          : null,
      extra: (_agentId, needs) => needs,
    },
    botChatCeiling: () => chatCeiling,
    botChatLevel: () => chatLevel,
    ...(ceiling ? { botTurnCeiling: (_id, sender) => ceiling(sender) } : {}),
  })
  managers.push(sessions)
  await sessions.load()

  const content = (text: string) => [{ type: 'text' as const, text }]
  /** Someone's message from the group, at the level Kettu gave them. */
  const hear = (text: string, access: BotTurnAccess, more: Partial<FromChannel> = {}) =>
    sessions.queue(CHAT, content(text), undefined, undefined, undefined, {
      channel: {
        channelKey: 'plugin:chat:main',
        title: 'Chat',
        chatTitle: 'Release',
        access,
        ...more,
      },
    })
  const type = (text: string) => sessions.queue(CHAT, content(text))
  const report = (text: string, from: Partial<FromSession> = {}) =>
    sessions.sendFromTool(
      CHAT,
      text,
      { sessionId: 'work', title: 'Work', report: false, ...from },
      false,
    )
  const reached = (text: string) =>
    vi.waitFor(() => expect(agent.prompts.some((prompt) => prompt.text.includes(text))).toBe(true))
  const modeFor = (text: string) => agent.prompts.find((item) => item.text.includes(text))?.mode
  const finish = () => {
    const { end } = agent
    agent.end = null
    if (agent.next) {
      agent.restarting = restart()
      tell()
    }
    end!()
  }
  const idle = () => vi.waitFor(() => expect(sessions.summary(CHAT).status).toBe('ready'))
  const inside = sessions as unknown as {
    pauseQueue(live: unknown): void
    timings: { botModeRetryMs: number }
    runningTurns: { give(live: unknown, turn: unknown): Promise<void> }
    holdReason(live: unknown): string | null
    release(live: unknown, why: string): void
    releasing: Map<string, Promise<void>>
    live: Map<
      string,
      {
        record: SessionRecord
        connection: unknown
        interSessionTimer: ReturnType<typeof setTimeout> | null
        botModeRetry?: { failures: number }
        routineScope: unknown
        outsideTurn: unknown
        turn: { markReadOnEnd?: boolean; promptDispatched?: boolean } | null
        thread: { session: { waitingBackground?: boolean } }
      }
    >
    agentExited(agentId: string): void
    workingSubagents(live: unknown): { child: { id: string } }[]
    refreshRelease(live: unknown): void
    resolveAttachments(live: unknown, content: unknown): Promise<unknown>
    providerEfforts: { switched(live: unknown, provider: unknown): Promise<unknown> }
    detachStale(live: unknown): Promise<void>
  }
  /** A subagent of the agent's that works from now on; ends once the answer is called. */
  const helper = (id: string) => {
    const before = inside.workingSubagents(inside.live.get(CHAT)!)
    const spy = vi.spyOn(inside, 'workingSubagents').mockReturnValue([...before, { child: { id } }])
    return () => {
      spy.mockReturnValue(before)
      inside.refreshRelease(inside.live.get(CHAT)!)
    }
  }
  /** Lets the agent's process go, so the next message has it start again. */
  const release = () => inside.detachStale(inside.live.get(CHAT)!)
  let asks = 0
  /** A command the agent asks about, or what `rawInput` and `file` say, and what it was told by now. */
  const ask = (toolKind = 'execute', rawInput?: string, file?: string) => {
    const id = ++asks
    const entry = {
      kind: 'tool',
      id: `tool-${id}`,
      at: 100,
      title: 'make deploy',
      toolKind,
      status: 'pending',
      content: [],
      ...(rawInput === undefined ? {} : { rawInput }),
      locations: file === undefined ? [] : [{ path: file }],
      permission: null,
      permissionResult: null,
    }
    const abort = new AbortController()
    const asked = { told: null as unknown, stop: () => abort.abort() }
    const options = [
      { id: 'once', name: 'Allow', kind: 'allow_once' },
      { id: 'no', name: 'Reject', kind: 'reject_once' },
    ]
    const output = { patches: [{ op: 'entry.add', entry }], effects: [] }
    const request = { toolCallId: `call-${id}`, toolEntryId: `tool-${id}`, options, output }
    agent
      .target!.requestPermission(request, abort.signal)
      .then((told) => (asked.told = told))
      .catch(() => {})
    return asked
  }
  return {
    sessions,
    inside,
    connection,
    agent,
    tell,
    hear,
    type,
    report,
    reached,
    modeFor,
    finish,
    idle,
    helper,
    release,
    ask,
  }
}

async function openCodex(server: FakeAppServer) {
  const connection = new CodexConnection(server.transport, {
    log: () => {},
    traffic: () => {},
    ignored: () => {},
    account: () => {},
  })
  await connection.initialize('1.0.0')
  return connection
}

/** Work a webhook gave the Bot. */
const WEBHOOK_WORK = {
  origin: 'bot_work' as const,
  bot: { botId: 'bot-1', role: 'work' as const, sourceKind: 'webhook' as const },
  botWorkPermission: { level: 'read' as const },
  botOutsideOnly: true as const,
}

/** Long enough for what must not happen to have happened. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

type Host = Awaited<ReturnType<typeof setup>>

/** The chat's last message came to nothing. */
const failed = (h: Host) => vi.waitFor(() => expect(h.sessions.summary(CHAT).error).toBeTruthy())

const command = (h: Host) => h.ask('execute', 'npm publish')
const approved = (asked: { told: unknown }) =>
  vi.waitFor(() => expect(asked.told).toEqual({ optionId: 'once' }))
/** The agent waits for a command of the open turn, or goes on once it is done. */
const waits = (h: Host, waiting: boolean) =>
  h.agent.target!.apply({ patches: [], effects: [{ kind: 'waitingBackground', waiting }] })
/** Has the agent take what it is set to only once the answer is called. */
const hold = ({ agent }: Host) => {
  let arrive!: () => void
  agent.setting = new Promise((resolve) => (arrive = resolve))
  return () => {
    agent.setting = null
    arrive()
  }
}

describe('the level of a message', () => {
  const work = (sourceKind: 'webhook' | 'channel') => ({
    origin: 'bot_work' as const,
    bot: { botId: 'bot-1', role: 'work' as const, sourceKind },
  })
  const from = (over: Partial<FromSession>): FromSession => ({
    sessionId: '',
    title: 'Deploys',
    report: false,
    ...over,
  })
  const bot = (level: 'read' | 'write' | 'full') => ({ id: 'bot-1', name: 'Dev', level })

  it("never goes further than what the project's grant leaves the Bot", () => {
    const call = { from: from({ outside: true, bot: bot('write') }) }
    expect(levelOfPrompt(work('webhook'), call)).toBe('write')
    const comment = (access: BotTurnAccess, level: 'write' | 'full') =>
      levelOfPrompt(work('channel'), { from: from({ access, bot: bot(level) }) })
    expect(comment('act', 'full')).toBe('full')
    expect(comment('act', 'write')).toBe('write')
    expect(comment('ask', 'write')).toBe('read')
  })

  it("is the session's own for the owner, and in a session nobody outside wrote in", () => {
    expect(levelOfPrompt({ ...work('webhook'), turnLevel: 'read' }, {})).toBeNull()
    expect(levelOfPrompt({ ...work('webhook'), turnLevel: 'own' }, { kettu: true })).toBeNull()
    expect(levelOfPrompt({ origin: 'user' }, { from: from({ bot: bot('read') }) })).toBeNull()
  })
})

describe('a turn someone outside starts', () => {
  it.each([
    ['ask', FULL, ASK],
    ['act', ASK, FULL],
  ] as const)('runs at %s in a chat whose own mode is %s', async (access, own, during) => {
    const h = await setup(own, { botModeChosen: undefined })
    await h.hear('Ship it', access)
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(during)
    expect(h.sessions.turnLevel(CHAT)).toBe(access === 'act' ? 'full' : 'read')
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(own))
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
  })

  it('gives each of several waiting messages a turn at its own level', async () => {
    const h = await setup()
    await h.hear('first', 'act')
    await h.reached('first')
    await h.hear('second', 'ask')
    await h.hear('third', 'act')
    await h.type('mine')
    for (const text of ['first', 'second', 'third', 'mine']) {
      await h.reached(text)
      h.finish()
    }
    await h.idle()
    expect(h.agent.prompts.map((prompt) => prompt.mode)).toEqual([FULL, ASK, FULL, FULL])
    expect(h.agent.steered).toEqual([])
  })

  it('never reaches the agent when its mode cannot be narrowed', async () => {
    const h = await setup()
    h.agent.refuses = [ASK]
    await h.hear('Ship it', 'ask')
    await failed(h)
    expect(h.agent.prompts).toEqual([])
  })

  it('still runs, asking first, when its mode cannot be widened', async () => {
    const h = await setup(ASK)
    h.agent.refuses = [FULL]
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(ASK)
  })

  it('leaves what carries it on at its level, until the owner writes', async () => {
    const h = await setup()
    await h.hear('Look into it', 'ask')
    await h.reached('Look into it')
    h.finish()
    await h.idle()
    for (const [send, text, mode] of [
      [h.report, 'Work is done', ASK],
      [(text: string) => h.report(text, { access: 'act' }), 'Asked by a maintainer', FULL],
      [h.type, 'Thanks', FULL],
      [h.report, 'My work is done', FULL],
    ] as const) {
      await send(text)
      await h.reached(text)
      expect([text, h.modeFor(text)]).toEqual([text, mode])
      h.finish()
      await h.idle()
    }
  })

  it('treats a chat from before levels were kept as asking', async () => {
    const h = await setup()
    await h.report('Work is done')
    await h.reached('Work is done')
    expect(h.modeFor('Work is done')).toBe(ASK)
  })

  it('keeps its level while background work it left can wake the agent', async () => {
    const h = await setup()
    await h.hear('Watch the build', 'ask')
    await h.reached('Watch the build')
    const live = (h.sessions as unknown as { live: Map<string, { background: boolean }> }).live
    live.get(CHAT)!.background = true
    h.finish()
    await h.idle()
    expect(h.agent.mode).toBe(ASK)
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    await h.type('And now?')
    await h.reached('And now?')
    expect(h.modeFor('And now?')).toBe(FULL)
  })

  it("puts the owner's mode back where the agent itself went to a wider one", async () => {
    const h = await setup('acceptEdits', {}, EVERY_MODE)
    await h.hear('Look into it', 'ask')
    await h.reached('Look into it')
    expect(h.modeFor('Look into it')).toBe(ASK)
    h.agent.mode = 'auto'
    h.tell()
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe('acceptEdits'))
  })

  it("puts the owner's mode back after a stop in the middle", async () => {
    const h = await setup(ASK, {
      turnLevel: 'read',
      botTurnRestore: { optionId: 'mode', value: FULL, applied: ASK },
    })
    await h.type('Carry on')
    await h.reached('Carry on')
    expect(h.modeFor('Carry on')).toBe(FULL)
  })
})

describe('a level the owner sets while their mode is still to come back', () => {
  const left = (value: string, applied: string): Partial<SessionRecord> => ({
    turnLevel: 'read',
    botTurnRestore: { optionId: 'mode', value, applied },
  })

  it.each([
    ['lower the group', (h: Host) => h.sessions.setBotChatLevel(CHAT, 'read')],
    ['pick a mode that asks', (h: Host) => h.sessions.setConfigOption(CHAT, 'mode', ASK)],
  ] as const)('is what turns run at after a restart when they %s', async (_what, lower) => {
    const h = await setup(ASK, left(FULL, ASK), EVERY_MODE)
    await lower(h)
    await h.type('Carry on')
    await h.reached('Carry on')
    h.finish()
    await h.idle()
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    expect(h.agent.prompts.map(({ mode }) => mode)).toEqual([ASK, ASK])
    expect(h.agent.modes).not.toContain(FULL)
  })

  it.each([
    ['their own message', (h: Host) => h.type('Ship it')],
    ['a message of one who may act', (h: Host) => h.hear('Ship it', 'act')],
  ] as const)('counts as it comes back for %s', async (_what, send) => {
    const h = await setup(FULL, {}, EVERY_MODE)
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    await send(h)
    let arrive!: () => void
    h.agent.setting = new Promise((resolve) => (arrive = resolve))
    h.finish()
    await vi.waitFor(() => expect(h.agent.modes).toContain(FULL))
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await settled()
    arrive()
    await lowered
    await h.reached('Ship it')
    expect(h.agent.mode).toBe(ASK)
    h.finish()
    await h.idle()
    await h.type('And now?')
    await h.reached('And now?')
    expect(h.modeFor('And now?')).toBe(ASK)
  })

  it('comes before the next turn when the agent does not take it at once', async () => {
    const h = await setup(FULL, left('plan', FULL), EVERY_MODE)
    h.agent.refuses.push(ASK)
    await expect(h.sessions.setBotChatLevel(CHAT, 'commands')).rejects.toThrow()
    h.agent.refuses.length = 0
    await h.type('Carry on')
    await h.reached('Carry on')
    expect(h.modeFor('Carry on')).toBe(ASK)
  })

  it('is what another agent takes over at', async () => {
    const over = { ...left('auto', ASK), agentId: 'pi' as const }
    const h = await setup(ASK, over, EVERY_MODE, undefined, 'read', 'commands')
    const content = [{ type: 'text' as const, text: 'Take over' }]
    await h.sessions.switchAgent({ sessionId: CHAT, agentId: 'claude-code', content })
    await h.reached('Take over')
    expect(h.modeFor('Take over')).toBe(ASK)
  })
})

describe('helpers someone outside left at work', () => {
  it.each([
    ['the owner', (h: Host) => h.type('Mine now')],
    ['someone at full access', (h: Host) => h.hear('Mine now', 'act')],
    ['a report for them', (h: Host) => h.report('Mine now', { access: 'act' })],
  ])('never take the wider mode of a message from %s', async (_who, send) => {
    const h = await setup()
    await h.hear('Look into it', 'ask')
    await h.reached('Look into it')
    const end = h.helper('helper-1')
    h.finish()
    await h.idle()
    await send(h)
    await settled()
    expect(h.agent.mode).toBe(ASK)
    expect(h.modeFor('Mine now')).toBeUndefined()
    end()
    await h.reached('Mine now')
    expect(h.modeFor('Mine now')).toBe(FULL)
  })

  it('hold up nobody who may do no more, nor anyone for helpers of the owner', async () => {
    const h = await setup()
    await h.type('Start two')
    await h.reached('Start two')
    h.helper('mine')
    h.finish()
    await h.idle()
    for (const [send, text, mode] of [
      [(text: string) => h.hear(text, 'ask'), 'What is this?', ASK],
      [(text: string) => h.hear(text, 'ask'), 'And that?', ASK],
      [h.type, 'Go on', FULL],
    ] as const) {
      await send(text)
      await h.reached(text)
      expect([text, h.modeFor(text)]).toEqual([text, mode])
      h.finish()
      await h.idle()
    }
  })
})

describe('what the owner sets while someone outside is answered', () => {
  it('is for their own messages, and approves nothing before', async () => {
    const h = await setup(ASK)
    await h.hear('Ship it', 'ask')
    await h.reached('Ship it')
    const asked = h.ask()
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await settled()
    expect([h.agent.mode, asked.told, h.sessions.turnLevel(CHAT)]).toEqual([ASK, null, 'read'])
    const shown = (await h.sessions.snapshot(CHAT)).session.config[0]
    expect(shown?.pending).toEqual({ value: FULL, wait: 'turn' })
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
    expect((await h.sessions.snapshot(CHAT)).session.config[0]?.pending).toBeUndefined()
    await h.hear('Once more', 'ask')
    await h.reached('Once more')
    expect(h.modeFor('Once more')).toBe(ASK)
  })

  it('answers no request of theirs, where the agent has no mode that asks', async () => {
    const agentId = 'cline'
    const policy = { source: 'explicit', level: 'full-access' } as const
    const h = await setup('act', { agentId, permissionPolicy: policy }, ['plan', 'act'])
    await h.hear('Ship it', 'ask')
    await h.reached('Ship it')
    const asked = h.ask()
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    expect(asked.told).toBeNull()
    expect(h.sessions.surfaceAccessOf(CHAT).fullAccess).toBe(false)
  })
})

describe('MCP server checks in a Bot chat', () => {
  it('respects the sender even in a Full access chat', async () => {
    const h = await setup()
    await h.hear('Look', 'ask')
    await h.reached('Look')
    expect(h.sessions.canCheckMcpServer(CHAT)).toBe(false)
    h.finish()
    await h.idle()
    await h.type('Check')
    await h.reached('Check')
    expect(h.sessions.canCheckMcpServer(CHAT)).toBe(true)
  })

  it('respects a read-only Bot even when the native mode only asks', async () => {
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, undefined, 'read')
    await h.type('Check')
    await h.reached('Check')
    expect(h.sessions.canCheckMcpServer(CHAT)).toBe(false)
  })
})

describe('messages of different people', () => {
  const channel = (role: string, chatId = 'room') =>
    ({ channel: { channelKey: 'c', title: 'Chat', access: 'act', role, chatId } }) as const

  it('share a turn only with the same access, role and chat', () => {
    const record = { origin: 'bot_main' } as const
    const share = (a: LevelPrompt, b: LevelPrompt) => mayShareTurn(record, a, b)
    expect(share(channel('member'), channel('member'))).toBe(true)
    expect(share(channel('member'), channel('maintainer'))).toBe(false)
    expect(share(channel('member'), channel('member', 'other'))).toBe(false)
    const report = (access: BotTurnAccess, role: string): LevelPrompt => ({
      from: { sessionId: 'work', title: 'Work', report: false, access, role },
    })
    expect(share(report('act', 'member'), report('act', 'member'))).toBe(true)
    expect(share(report('act', 'member'), report('act', 'maintainer'))).toBe(false)
    expect(share(report('act', 'member'), report('ask', 'member'))).toBe(false)
  })

  it('take over a turn that only waits for commands, each as who they are', async () => {
    const h = await setup()
    await h.hear('Watch it', 'act', { role: 'member' })
    await h.reached('Watch it')
    const live = h.inside.live.get(CHAT)!
    live.thread.session.waitingBackground = true
    await h.hear('Anything new?', 'act', { role: 'maintainer' })
    expect(h.agent.steered.join()).toContain('Anything new?')
    expect(h.sessions.turnRole(CHAT)).toBe('maintainer')
  })

  it('run at the level each of them has by then', async () => {
    let member: BotGrantLevel = 'full'
    const ceiling = (sender: TurnSender | null) => (sender?.role === 'member' ? member : 'full')
    const h = await setup(ASK, { botModeChosen: undefined }, undefined, ceiling)
    await h.type('Wait a moment')
    await h.reached('Wait a moment')
    const ended = { reason: 'end_turn' } as unknown as FromSession['ended']
    await h.report('Done for a member', { access: 'act', role: 'member', ended })
    await h.report('Done for a maintainer', { access: 'act', role: 'maintainer', ended })
    member = 'read'
    h.finish()
    await h.reached('Done for a member')
    expect(h.modeFor('Done for a member')).toBe(ASK)
    h.finish()
    await h.reached('Done for a maintainer')
    expect(h.modeFor('Done for a maintainer')).toBe(FULL)
    expect(h.sessions.turnRole(CHAT)).toBe('maintainer')
  })
})

describe('a message that cannot be held to its level in a turn that waits for a command', () => {
  /** What someone who may do everything asked for waits; the agent leaves full access only idle. */
  const waiting = async () => {
    const h = await setup(AGY_FULL, { agentId: 'antigravity' }, AGY_MODES)
    await h.hear('Ship it', 'act', { role: 'maintainer' })
    await h.reached('Ship it')
    waits(h, true)
    return h
  }

  it.each([
    ['their next message', (h: Host) => h.hear('And now?', 'ask', { role: 'member' })],
    ['a report for them', (h: Host) => h.report('It is done', { access: 'ask', role: 'member' })],
  ])('stays out when the agent waits again, and so does %s', async (_what, send) => {
    const h = await waiting()
    await h.hear('What is new?', 'ask', { role: 'member' })
    waits(h, false)
    waits(h, true)
    await settled()
    expect(h.agent.steered).toEqual([])
    await send(h)
    await settled()
    expect(h.agent.steered).toEqual([])
    expect([h.sessions.turnLevel(CHAT), h.sessions.turnRole(CHAT)]).toEqual(['full', 'maintainer'])
    h.finish()
    await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
    expect(h.agent.prompts[1]!.mode).toBe(ASK)
  })

  it('leaves to the owner what the open turn asks', async () => {
    const ceiling = (sender: TurnSender | null) =>
      sender?.role === 'maintainer' ? 'commands' : 'read'
    const over = { agentId: 'codex', botModeChosen: undefined } as const
    const h = await setup('read-only', over, CODEX_MODES, ceiling)
    await h.hear('What is new?', 'ask', { role: 'member' })
    await h.reached('What is new?')
    const live = h.inside.live.get(CHAT)!
    const { outsideTurn, routineScope } = live
    waits(h, true)
    h.agent.refuses = CODEX_MODES.filter((mode) => mode !== 'read-only')
    await h.hear('Ship it', 'act', { role: 'maintainer' })
    expect(h.agent.steered).toEqual([])
    waits(h, false)
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
    expect([live.outsideTurn, live.routineScope]).toEqual([outsideTurn, routineScope])
    expect([h.sessions.turnLevel(CHAT), h.sessions.turnRole(CHAT)]).toEqual(['read', 'member'])
  })

  /** Two that come at once, the first from someone who may only ask. */
  const both = async (access: BotTurnAccess, ignores: string[] = []) => {
    const h = await setup(FULL, {}, EVERY_MODE)
    await h.hear('Ship it', 'act', { role: 'maintainer' })
    await h.reached('Ship it')
    const first = await h.hear('What is new?', 'ask', { role: 'member' })
    const second = await h.hear('And now?', access, { role: 'member' })
    h.inside.live.get(CHAT)!.thread.session.waitingBackground = true
    h.agent.ignores = ignores
    const arrive = hold(h)
    const sent = [first, second].map(({ itemId }) => h.sessions.steer(CHAT, itemId!))
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    await settled()
    expect(h.agent.steered).toEqual([])
    arrive()
    await Promise.all(sent)
    return h
  }

  it('leaves the open turn to its sender when neither of two gets in', async () => {
    const h = await both('ask', [ASK])
    expect(h.agent.steered).toEqual([])
    expect([h.sessions.turnLevel(CHAT), h.sessions.turnRole(CHAT)]).toEqual(['full', 'maintainer'])
  })

  it.each([
    ['act', FULL],
    ['ask', ASK],
  ] as const)('waits for its own turn when it comes second and may %s', async (access, mode) => {
    const h = await both(access)
    expect(h.agent.steered).toHaveLength(1)
    expect(h.agent.steered[0]).toContain('What is new?')
    expect(h.agent.mode).toBe(ASK)
    h.finish()
    await h.reached('And now?')
    expect(h.modeFor('And now?')).toBe(mode)
  })

  it('leaves the turn no more than the owner lets its sender do by then', async () => {
    let member: BotGrantLevel = 'commands'
    const ceiling = () => member
    const over = { agentId: 'codex', botModeChosen: undefined } as const
    const h = await setup('read-only', over, CODEX_MODES, ceiling)
    await h.hear('Build it', 'act', { role: 'member' })
    await h.reached('Build it')
    waits(h, true)
    h.agent.ignores = ['read-only']
    const arrive = hold(h)
    const heard = h.hear('What is new?', 'ask', { role: 'guest' })
    await vi.waitFor(() => expect(h.agent.modes.at(-1)).toBe('read-only'))
    member = 'read'
    const lowered = h.sessions.capBotChat(CHAT)
    arrive()
    await Promise.all([heard, lowered])
    expect([h.sessions.turnLevel(CHAT), h.sessions.turnRole(CHAT)]).toEqual(['read', 'member'])
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
  })
})

describe('a message the owner withdraws while the mode changes', () => {
  const member = { role: 'member' }
  const followUp = 'And who?'

  async function withdrawing(ceiling?: () => BotGrantLevel) {
    const own = ceiling ? 'auto' : 'accept-edits'
    const previous = ceiling ? 'accept-edits' : ASK
    const h = await setup(own, { agentId: 'antigravity' }, AGY_MODES, ceiling)
    await h.hear('What changed?', ceiling ? 'act' : 'ask', member)
    await h.reached('What changed?')
    const { itemId } = await h.type('Ship it')
    const widen = hold(h)
    waits(h, true)
    await vi.waitFor(() => expect(h.agent.modes).toEqual([previous, own]))
    await h.sessions.unqueue(CHAT, itemId!, true)
    widen()
    const restore = hold(h)
    await vi.waitFor(() => expect(h.agent.modes).toEqual([previous, own, previous]))
    expect(h.agent.mode).toBe(own)
    return { h, restore }
  }

  it.each([
    ['channel', (h: Host) => h.hear(followUp, 'ask', member)],
    ['relay', (h: Host) => h.report(followUp, { ...member, access: 'ask' })],
    [
      'completion report',
      (h: Host) =>
        h.report(followUp, { ...member, ended: { agent: 'Dev', stopReason: 'end_turn' } }),
    ],
  ])('takes the next %s message only once Default is back', async (_kind, send) => {
    const { h, restore } = await withdrawing()
    try {
      await send(h)
      expect(h.agent.steerModes).toEqual([])
    } finally {
      restore()
    }
    await vi.waitFor(() => expect(h.agent.steered).toEqual([expect.stringContaining(followUp)]))
    expect(h.agent.steerModes).toEqual([ASK])
    expect(h.sessions.turnRole(CHAT)).toBe('member')
    h.finish()
    await h.idle()
    expect(h.agent.prompts).toHaveLength(1)
  })

  it('takes the member follow-up while a relay waits for the helpers', async () => {
    const { h, restore } = await withdrawing()
    const done = h.helper('helper-1')
    await h.hear(followUp, 'ask', member)
    const relay = 'Publish the release'
    await h.report(relay, { access: 'act', role: 'maintainer' })
    expect(h.agent.steered).toEqual([])
    restore()
    await vi.waitFor(() => expect(h.agent.steered).toEqual([expect.stringContaining(followUp)]))
    expect(h.agent.steerModes).toEqual([ASK])
    const { session } = await h.sessions.snapshot(CHAT)
    expect(session.queue).toEqual([])
    expect(session.pendingInterSession).toHaveLength(1)
    done()
    h.finish()
    await h.reached(relay)
    expect(h.modeFor(relay)).toBe('accept-edits')
  })

  it('wakes a workflow sleep that replaced the background wait', async () => {
    const { h, restore } = await withdrawing()
    waits(h, false)
    h.agent.target!.apply({
      patches: [],
      effects: [{ kind: 'interruptibleWait', id: 'sleep-1', active: true }],
    })
    const delivered = vi.fn()
    const result = await h.sessions.sendFromKettu(CHAT, 'Next step', undefined, {
      wakeInterruptible: true,
      onDelivered: delivered,
    })
    expect(result).toBe('queued')
    expect(h.agent.steered).toEqual([])
    restore()
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(1))
    expect(h.agent.steered).toEqual([expect.stringContaining('Next step')])
    expect(h.agent.steerModes).toEqual([ASK])
    h.finish()
    await h.idle()
    expect(h.agent.prompts).toHaveLength(1)
  })

  it('takes the member follow-up after the rate-limited prompt is resent', async () => {
    const { h, restore } = await withdrawing()
    await h.hear(followUp, 'ask', member)
    const turn = h.inside.live.get(CHAT)!.turn!
    h.agent.busy!()
    await vi.waitFor(() => expect(turn.promptDispatched).toBe(false))
    expect(h.agent.steered).toEqual([])
    restore()
    await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
    expect(h.agent.prompts[1]).toEqual(h.agent.prompts[0])
    await vi.waitFor(() => expect(h.agent.steered).toEqual([expect.stringContaining(followUp)]))
    expect(h.agent.steerModes).toEqual([ASK])
    h.finish()
    await h.idle()
    expect(h.agent.prompts).toHaveLength(2)
  })

  it('uses the latest member level and owner mode while going back', async () => {
    let level: BotGrantLevel = 'write'
    const { h, restore } = await withdrawing(() => level)
    await h.hear(followUp, 'act', member)
    expect(h.agent.steerModes).toEqual([])
    level = 'read'
    const lowered = h.sessions.capBotChat(CHAT)
    const picked = h.sessions.setConfigOption(CHAT, 'mode', 'accept-edits')
    restore()
    await Promise.all([lowered, picked])
    await vi.waitFor(() => expect(h.agent.steerModes).toEqual([ASK]))
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    h.finish()
    await h.idle()
    await h.type('My own task')
    await h.reached('My own task')
    expect(h.modeFor('My own task')).toBe('accept-edits')
  })

  it.each(['stop', 'close', 'disconnect'])(
    'lets a new turn start after %s during recovery',
    async (end) => {
      const { h, restore } = await withdrawing()
      const { itemId } = await h.hear(followUp, 'ask', member)
      expect(h.agent.steerModes).toEqual([])
      await h.sessions.unqueue(CHAT, itemId!, true)
      if (end === 'stop') {
        await h.sessions.cancel(CHAT)
        h.agent.end!('cancelled')
        await h.idle()
      } else {
        if (end === 'close') await h.sessions.close(CHAT)
        else h.inside.agentExited('antigravity')
        await vi.waitFor(() => expect(h.inside.live.has(CHAT)).toBe(false))
      }
      restore()
      await h.hear('Next question', 'ask', { role: 'guest' })
      await h.reached('Next question')
      expect(h.modeFor('Next question')).toBe(ASK)
      expect(h.sessions.turnRole(CHAT)).toBe('guest')
      h.finish()
      await h.idle()
    },
  )

  it('keeps the follow-up out and warns the owner if Default does not take effect', async () => {
    const { h, restore } = await withdrawing()
    h.agent.ignores = [ASK]
    const { itemId } = await h.hear(followUp, 'ask', member)
    restore()
    await vi.waitFor(async () => {
      const { entries } = await h.sessions.snapshot(CHAT)
      expect(entries).toContainEqual(
        expect.objectContaining({
          titleTemplate: expect.objectContaining({ key: 'notice.levelAfterTurn.title' }),
        }),
      )
    })
    expect(h.agent.steerModes).toEqual([])
    await h.sessions.steer(CHAT, itemId!)
    expect(h.agent.steered).toEqual([])
    expect((await h.sessions.snapshot(CHAT)).session.queue.map((item) => item.id)).toEqual([itemId])
  })
})

describe('a message the agent does not take into a turn that waits for a command', () => {
  /** What someone who may only ask wants to know waits; everyone else here may do everything. */
  const waiting = async () => {
    const h = await setup(FULL)
    await h.hear('What is new?', 'ask', { role: 'member' })
    await h.reached('What is new?')
    waits(h, true)
    return h
  }
  /** Has the next message wait in the queue until it is sent into the turn by itself. */
  const queued = async (h: Host, send: () => Promise<{ itemId: string | null }>) => {
    const live = h.inside.live.get(CHAT)!
    live.thread.session.waitingBackground = false
    const { itemId } = await send()
    live.thread.session.waitingBackground = true
    return () => h.sessions.steer(CHAT, itemId!)
  }
  /** Has what is sent into the turn answered only as these are called, in turn. */
  const answers = (h: Host) => {
    const all: ((outcome: 'injected' | 'promptRequired') => void)[] = []
    h.agent.steers = () => new Promise((resolve) => all.push(resolve))
    return all
  }
  const effect = async (h: Host, told: MapperOutput['effects'][number]) => {
    h.agent.target!.apply({ patches: [], effects: [told] })
    await settled()
  }
  const whose = (h: Host) => [h.sessions.turnLevel(CHAT), h.sessions.turnRole(CHAT), h.agent.mode]
  const theirs = ['read', 'member', ASK]
  const type = (h: Host, text: string) => h.type(text)
  const wider = (h: Host, text: string) => h.hear(text, 'act', { role: 'maintainer' })
  const ask = (h: Host) => h.hear('And who?', 'ask', { role: 'member' })

  it.each(['at once', 'from the queue'])(
    'keeps the sender when the agent resumes during a missed report and the owner writes %s',
    async (how) => {
      const h = await waiting()
      const told = answers(h)
      const sent = h.report('It is done', { access: 'ask', role: 'member' })
      await vi.waitFor(() => expect(told).toHaveLength(1))
      waits(h, false)
      told[0]!('promptRequired')
      await sent
      h.agent.steers = null
      const { itemId } = await h.type('Ship it')
      if (how === 'from the queue') {
        expect(itemId).toBeTruthy()
        await h.sessions.steer(CHAT, itemId!)
      }
      await settled()
      expect(whose(h)).toEqual(theirs)
      expect(h.inside.live.get(CHAT)!.thread.session.waitingBackground).toBe(false)
    },
  )

  it.each([false, true])(
    'honors the latest background wait during a refused steer (waiting: %s)',
    async (again) => {
      const h = await waiting()
      const told = answers(h)
      const sent = ask(h)
      await vi.waitFor(() => expect(told).toHaveLength(1))
      waits(h, false)
      if (again) waits(h, true)
      told[0]!('promptRequired')
      await sent
      expect(h.inside.live.get(CHAT)!.thread.session.waitingBackground).toBe(again)
      if (again) {
        h.agent.steers = null
        await (
          await queued(h, () => h.type('Ship it'))
        )()
        expect(h.agent.mode).toBe(FULL)
      }
    },
  )

  it.each(['group', 'personal'])(
    'keeps the last sender after an unsent prompt in a %s session',
    async (kind) => {
      const personal = kind === 'personal'
      const h = await setup(
        FULL,
        personal ? { origin: 'user', bot: undefined, botModeChosen: undefined } : {},
      )
      if (personal) await h.type('What is new?')
      else await h.hear('What is new?', 'ask', { role: 'member' })
      await h.reached('What is new?')
      await effect(h, { kind: 'backgroundRunning', running: true, listed: false })
      h.finish()
      await h.idle()
      vi.spyOn(h.inside, 'resolveAttachments').mockRejectedValueOnce(
        new Error('Missing attachment'),
      )
      await h.type('Ship it')
      await failed(h)
      await effect(h, { kind: 'agentTurn', phase: 'started' })
      expect(h.modeFor('Ship it')).toBeUndefined()
      expect(whose(h)).toEqual(personal ? [null, undefined, FULL] : theirs)
      if (personal) expect(h.agent.modes).toEqual([])
    },
  )

  it('retries a prompt for its sender while another steer is on its way', async () => {
    const h = await waiting()
    const told = answers(h)
    const sent = h.type('Ship it')
    await vi.waitFor(() => expect(told).toHaveLength(1))
    h.agent.busy!()
    const modes = () =>
      h.agent.prompts.filter((p) => p.text.includes('What is new?')).map((p) => p.mode)
    await vi.waitFor(() => expect(modes()).toHaveLength(2))
    told[0]!('promptRequired')
    await sent
    expect(modes()).toEqual([ASK, ASK])
    expect(whose(h)).toEqual(theirs)
  })

  it('drains the queue after a steer succeeds just after its turn ends', async () => {
    const h = await setup(FULL)
    await h.type('Build it')
    await h.reached('Build it')
    const told = answers(h)
    const { itemId } = await h.type('Also this')
    await h.type('Then that')
    const sent = h.sessions.steer(CHAT, itemId!)
    await vi.waitFor(() => expect(told).toHaveLength(1))
    h.finish()
    await h.idle()
    told[0]!('injected')
    await sent
    await h.reached('Then that')
    expect(h.modeFor('Then that')).toBe(FULL)
  })

  it.each([
    ['the owner', type],
    ['someone who may do more', wider],
    [
      'work for them',
      (h: Host, text: string) => h.report(text, { access: 'act', role: 'maintainer' }),
    ],
  ])('leaves it to its sender when it is from %s', async (_who, send) => {
    const h = await waiting()
    h.agent.steers = async () => 'promptRequired'
    await send(h, 'Ship it')
    await vi.waitFor(() => expect(whose(h)).toEqual(theirs))
    waits(h, false)
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
    h.finish()
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(FULL)
  })

  it('leaves it to its sender when sending it fails, also from the queue', async () => {
    for (const steers of [type, async (h: Host) => (await queued(h, () => h.type('Ship it')))()]) {
      const h = await waiting()
      const sent = vi.fn(async () => {
        throw new Error('The connection closed')
      })
      h.agent.steers = sent
      await steers(h, 'Ship it').catch(() => {})
      expect(sent).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(whose(h)).toEqual(theirs))
    }
  })

  it('leaves it to its sender when it comes again as the agent goes back', async () => {
    const h = await waiting()
    const steer = await queued(h, () => wider(h, 'Ship it'))
    let arrive = () => {}
    h.agent.steers = async () => {
      arrive = hold(h)
      return 'promptRequired'
    }
    await steer()
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK, FULL, ASK]))
    const again = steer()
    await settled()
    expect(h.agent.mode).toBe(FULL)
    arrive()
    await again
    arrive()
    await vi.waitFor(() => expect(whose(h)).toEqual(theirs))
  })

  it.each([
    ['the owner', type],
    ['someone who may do more', wider],
  ])('leaves it to %s while another of theirs is in or on its way', async (_who, send) => {
    for (const outcomes of [
      ['promptRequired', 'injected'],
      ['injected', 'promptRequired'],
      ['promptRequired', 'promptRequired'],
    ] as const) {
      const h = await waiting()
      const steers = [
        await queued(h, () => send(h, 'Ship it')),
        await queued(h, () => send(h, 'And tell them')),
      ]
      const told = answers(h)
      const sent: Promise<unknown>[] = []
      for (const steer of steers) {
        sent.push(steer())
        await vi.waitFor(() => expect(told).toHaveLength(sent.length))
      }
      told[0]!(outcomes[0])
      await settled()
      expect(h.agent.mode).toBe(FULL)
      told[1]!(outcomes[1])
      await Promise.all(sent)
      await settled()
      const neither = outcomes.every((outcome) => outcome === 'promptRequired')
      expect(whose(h).join() === theirs.join()).toBe(neither)
      expect(h.agent.mode).toBe(neither ? ASK : FULL)
    }
  })

  it.each([
    ['sent at once', (h: Host) => ask(h)],
    ['sent from the queue', async (h: Host) => (await queued(h, () => ask(h)))()],
    ['a report', (h: Host) => h.report('And who?', { access: 'ask', role: 'member' })],
    [
      'sent before it waited',
      async (h: Host) => {
        waits(h, false)
        const { itemId } = await ask(h)
        return h.sessions.steer(CHAT, itemId!)
      },
    ],
  ])('takes in nobody else while more of its sender is on its way, %s', async (_how, send) => {
    const h = await waiting()
    const told = answers(h)
    const sent = send(h)
    await vi.waitFor(() => expect(told).toHaveLength(1))
    const steer = await queued(h, () => h.type('Ship it'))
    await steer()
    expect(told).toHaveLength(1)
    told[0]!('injected')
    await sent
    await settled()
    expect(whose(h)).toEqual(theirs)
    waits(h, true)
    await vi.waitFor(() => expect(told).toHaveLength(2))
    expect(whose(h)).toEqual(['own', undefined, FULL])
  })

  it('takes in nobody else while it may go over to someone, who may still not get in', async () => {
    const h = await waiting()
    const told = answers(h)
    const sent = wider(h, 'And tell them')
    await vi.waitFor(() => expect(told).toHaveLength(1))
    const steer = await queued(h, () => h.type('Ship it'))
    await steer()
    expect(told).toHaveLength(1)
    expect(h.sessions.turnRole(CHAT)).toBe('maintainer')
    told[0]!('promptRequired')
    await sent
    await vi.waitFor(() => expect(whose(h)).toEqual(theirs))
  })

  it.each([
    ['a command left', true],
    ['nothing left', false],
  ])('leaves what comes after that turn to its sender as well, with %s', async (_what, left) => {
    const h = await waiting()
    const steer = await queued(h, () => h.type('Ship it'))
    await effect(h, { kind: 'backgroundRunning', running: left, listed: false })
    const told = answers(h)
    const sent = steer()
    await vi.waitFor(() => expect(told).toHaveLength(1))
    h.agent.fail!()
    await failed(h)
    told[0]!('promptRequired')
    await sent
    await settled()
    // What names nobody goes on for them, also once nothing is left.
    const { record } = h.inside.live.get(CHAT)!
    expect([record.turnLevel, record.turnRole]).toEqual(['read', 'member'])
    expect(h.agent.mode).toBe(left ? ASK : FULL)
    if (!left) return
    await effect(h, { kind: 'agentTurn', phase: 'started' })
    expect(whose(h)).toEqual(theirs)
    const result = { stopReason: 'end_turn' as const, tokens: null, models: [] }
    await effect(h, { kind: 'agentTurn', phase: 'ended', result: result as never })
    await effect(h, { kind: 'backgroundRunning', running: false, listed: false })
    await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
  })

  it.each([
    ['its sender where it does not take it', 'promptRequired', theirs],
    ['the owner where it does', 'injected', ['own', undefined, FULL]],
  ] as const)(
    'leaves a turn the agent opens by itself by then to %s',
    async (_whom, outcome, to) => {
      const h = await waiting()
      const steer = await queued(h, () => h.type('Ship it'))
      await effect(h, { kind: 'backgroundRunning', running: true, listed: false })
      const told = answers(h)
      const sent = steer()
      await vi.waitFor(() => expect(told).toHaveLength(1))
      h.agent.fail!()
      await failed(h)
      await effect(h, { kind: 'agentTurn', phase: 'started' })
      told[0]!(outcome)
      await sent
      await settled()
      expect(whose(h)).toEqual(to)
    },
  )

  it.each([
    ['sent at once', (h: Host) => h.type('Ship it')],
    ['sent from the queue', async (h: Host) => (await queued(h, () => h.type('Ship it')))()],
    ['a report', (h: Host) => h.report('Ship it', { access: 'act', role: 'maintainer' })],
  ])('waits for the helpers that turn left by then, %s', async (_how, send) => {
    const h = await waiting()
    const told = answers(h)
    const sent = send(h)
    await vi.waitFor(() => expect(told).toHaveLength(1))
    waits(h, false)
    const end = h.helper('helper-1')
    h.finish()
    await h.idle()
    told[0]!('promptRequired')
    await sent
    await settled()
    expect(h.agent.mode).toBe(ASK)
    expect(h.modeFor('Ship it')).toBeUndefined()
    end()
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(FULL)
  })

  it('stays out of the next turn when that opens before the agent is at its level', async () => {
    const h = await setup(FULL)
    await h.hear('Ship it', 'act', { role: 'maintainer' })
    await h.reached('Ship it')
    waits(h, true)
    const arrive = hold(h)
    const sent = h.hear('What is new?', 'ask', { role: 'member' })
    await vi.waitFor(() => expect(h.agent.modes.at(-1)).toBe(ASK))
    h.finish()
    await h.idle()
    await h.hear('And now?', 'act', { role: 'maintainer' })
    arrive()
    await sent
    await h.reached('And now?')
    await settled()
    expect(h.agent.steered).toEqual([])
    expect(whose(h)).toEqual(['full', 'maintainer', FULL])
  })

  it('changes nothing about the next turn when that has begun by then', async () => {
    const h = await setup(FULL)
    await h.hear('Ship it', 'act', { role: 'maintainer' })
    await h.reached('Ship it')
    waits(h, true)
    const told = answers(h)
    const sent = h.hear('What is new?', 'ask', { role: 'member' })
    await vi.waitFor(() => expect(told).toHaveLength(1))
    h.finish()
    await h.idle()
    await h.hear('Who is there?', 'ask', { role: 'guest' })
    await h.reached('Who is there?')
    told[0]!('promptRequired')
    await sent
    await settled()
    expect(whose(h)).toEqual(['read', 'guest', ASK])
  })
})

it('takes no message into the next turn as long as that has not begun', async () => {
  const h = await setup(FULL)
  await h.hear('What is new?', 'ask')
  await h.reached('What is new?')
  waits(h, true)
  const files = vi.spyOn(h.inside, 'resolveAttachments')
  let read!: () => void
  files.mockImplementationOnce(async (_live, content) => {
    await new Promise<void>((resolve) => (read = resolve))
    return { wire: content, shown: content, written: content, ids: [] }
  })
  const sent = h.hear('And who?', 'ask')
  await vi.waitFor(() => expect(files).toHaveBeenCalled())
  h.finish()
  await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK, FULL]))
  await h.idle()
  const arrive = hold(h)
  await h.hear('What else?', 'ask')
  await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK, FULL, ASK]))
  read()
  await sent
  await settled()
  expect(h.agent.steered).toEqual([])
  arrive()
  await h.reached('What else?')
  expect(h.modeFor('What else?')).toBe(ASK)
})

it("takes two of the owner's messages into their turn at once", async () => {
  const h = await setup()
  await h.type('Ship it')
  await h.reached('Ship it')
  const items = [await h.type('And tell them'), await h.type('Then rest')]
  h.inside.live.get(CHAT)!.thread.session.waitingBackground = true
  await Promise.all(items.map(({ itemId }) => h.sessions.steer(CHAT, itemId!)))
  expect(h.agent.steered).toHaveLength(2)
})

describe('a mode the owner picked for a group', () => {
  it.each(['plan', ASK, 'acceptEdits', 'auto'])(
    'holds whoever may act there to what the owner is asked in %s',
    async (own) => {
      const h = await setup(own, {}, EVERY_MODE)
      await h.hear('Ship it', 'act')
      await h.reached('Ship it')
      expect(h.modeFor('Ship it')).toBe(own)
      expect(h.sessions.turnLevel(CHAT)).toBe('full')
      expect(h.inside.live.get(CHAT)!.routineScope).toBeNull()
      const asked = [h.ask('execute', 'npm test'), h.ask('fetch', 'https://example.com')]
      await settled()
      expect(asked.map(({ told }) => told)).toEqual([null, null])
    },
  )

  it.each([
    ['plan', 'plan'],
    ['acceptEdits', ASK],
  ])('keeps those who only ask in a %s group to reading', async (own, during) => {
    const h = await setup(own, {}, EVERY_MODE)
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(during)
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    const file = path.join(repo, 'a.ts')
    const asked = [
      h.ask('edit', JSON.stringify({ file_path: file }), file),
      h.ask('fetch', 'https://example.com'),
    ]
    await settled()
    expect(asked.map(({ told }) => told)).toEqual([null, null])
  })

  it('leaves a group nobody picked one for at the level of its sender', async () => {
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => 'commands')
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    const asked = h.ask('execute', 'npm test')
    await vi.waitFor(() => expect(asked.told).toEqual({ optionId: 'once' }))
  })

  it('takes who may act, and still nobody who only asks, where reading cannot be held', async () => {
    const h = await setup(ASK, { agentId: 'opencode' }, [ASK, 'plan', 'full-access'])
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(ASK)
    h.finish()
    await h.idle()
    await expect(h.hear('What is new?', 'ask')).rejects.toMatchObject({
      data: { reason: 'no_mode' },
    })
  })

  it.each([
    ['act', 'plan'],
    ['act', ASK],
    ['ask', 'plan'],
  ] as const)('is taken at once in a turn of one who may %s: %s', async (access, stricter) => {
    const h = await setup()
    await h.hear('Ship it', access)
    await h.reached('Ship it')
    await h.sessions.setConfigOption(CHAT, 'mode', stricter)
    expect(h.agent.mode).toBe(stricter)
    expect(h.inside.live.get(CHAT)!.routineScope).toBeNull()
    const asked = h.ask('execute', 'npm test')
    await settled()
    expect(asked.told).toBeNull()
    h.finish()
    await settled()
    expect(h.agent.mode).toBe(stricter)
  })
})

describe("a channel's level the owner sets after they picked a mode for its group", () => {
  const edit = (h: Host) => {
    const file = path.join(repo, 'a.ts')
    return h.ask('edit', JSON.stringify({ file_path: file }), file)
  }

  it.each([
    [ASK, 'write', edit],
    ['plan', 'commands', command],
    ['auto', 'commands', command],
  ] as const)('approves nothing for those who only ask: %s, then %s', async (own, level, act) => {
    const h = await setup(own, {}, EVERY_MODE)
    await h.sessions.setBotChatLevel(CHAT, level)
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(ASK)
    const asked = act(h)
    await settled()
    expect(asked.told).toBeNull()
    asked.stop()
    h.finish()
    await h.idle()
    await h.type('Ship it')
    await h.reached('Ship it')
    await approved(act(h))
  })

  it('approves nothing for them once another agent took over at that level', async () => {
    const h = await setup('plan', { agentId: 'pi' }, EVERY_MODE, undefined, 'commands')
    const content = [{ type: 'text' as const, text: 'Take over' }]
    await h.sessions.switchAgent({ sessionId: CHAT, agentId: 'claude-code', content })
    await h.reached('Take over')
    await approved(command(h))
    h.finish()
    await h.idle()
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
  })

  it.each([
    ['claude-code', ASK, 'full'],
    ['codex', 'read-only', 'commands'],
    ['codex', 'read-only', 'full'],
  ] as const)(
    'holds those who only ask to reading once raised as %s starts in %s: %s',
    async (agentId, own, level) => {
      const h = await setup(own, { agentId }, agentId === 'codex' ? CODEX_MODES : EVERY_MODE)
      // Only an agent that was connected before says which modes it has as it starts again.
      await h.type('Build it')
      await h.reached('Build it')
      h.finish()
      await h.idle()
      await h.release()
      let start!: () => void
      h.agent.starting = new Promise((resolve) => (start = resolve))
      const heard = h.hear('What is new?', 'ask')
      await vi.waitFor(() => expect(h.inside.live.get(CHAT)!.outsideTurn).toBeTruthy())
      await h.sessions.setBotChatLevel(CHAT, level)
      start()
      await heard
      await h.reached('What is new?')
      expect(h.modeFor('What is new?')).toBe(own)
      const asked = command(h)
      await settled()
      expect(asked.told).toBeNull()
      asked.stop()
      h.finish()
      await h.idle()
      await h.type('Ship it')
      await h.reached('Ship it')
      expect(h.modeFor('Ship it')).not.toBe(own)
    },
  )

  it.each([
    ['sets it to reading', 'read', (h: Host) => h.sessions.setBotChatLevel(CHAT, 'read')],
    ['sets it to edits', 'write', (h: Host) => h.sessions.setBotChatLevel(CHAT, 'write')],
    ['lets them only ask', 'read', (h: Host) => h.sessions.capBotChat(CHAT)],
  ] as const)('stops approving commands in a turn once the owner %s', async (_what, to, change) => {
    let member: BotGrantLevel = 'commands'
    const h = await setup(ASK, {}, EVERY_MODE, () => member)
    await h.sessions.setBotChatLevel(CHAT, 'commands')
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    await approved(command(h))
    member = to
    await change(h)
    expect(h.sessions.turnLevel(CHAT)).toBe(to)
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
  })

  it('holds those who only ask to reading when raised before it is sent again', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    await h.sessions.setConfigOption(CHAT, 'mode', 'plan')
    await h.sessions.setBotChatLevel(CHAT, 'full')
    h.agent.busy!()
    await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
    expect(h.agent.prompts.map(({ mode }) => mode)).toEqual([ASK, ASK])
  })

  it.each([
    ['claude-code', 'acceptEdits', null, 'read', ASK, FULL],
    ['claude-code', ASK, 'commands', 'write', ASK, FULL],
    ['codex', 'read-only', 'commands', 'read', 'read-only', 'agent-full-access'],
  ] as const)(
    'is held to in an open turn once lowered, and not once raised again: %s in %s at %s, then %s',
    async (agentId, own, level, to, during, after) => {
      const modes = agentId === 'codex' ? CODEX_MODES : EVERY_MODE
      const h = await setup(own, { agentId }, modes, () => 'commands')
      if (level) await h.sessions.setBotChatLevel(CHAT, level)
      await h.hear('Ship it', 'act')
      await h.reached('Ship it')
      if (level) await approved(command(h))
      for (const next of [to, 'full'] as const) {
        await h.sessions.setBotChatLevel(CHAT, next)
        expect(h.agent.mode).toBe(during)
        const asked = command(h)
        await settled()
        expect(asked.told).toBeNull()
        asked.stop()
      }
      h.finish()
      await h.idle()
      await vi.waitFor(() => expect(h.agent.mode).toBe(after))
    },
  )

  it('waits for the open turn to end once raised', async () => {
    const h = await setup('read-only', { agentId: 'codex' }, CODEX_MODES)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    await h.sessions.setBotChatLevel(CHAT, 'commands')
    expect(h.agent.mode).toBe('read-only')
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
    asked.stop()
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe('workspace-write'))
  })

  it('approves no more in an open turn, also when the channel is lowered after it', async () => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, {}, EVERY_MODE, () => member)
    await h.sessions.setBotChatLevel(CHAT, 'write')
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    await approved(edit(h))
    await h.sessions.setBotChatLevel(CHAT, 'commands')
    member = 'commands'
    await h.sessions.capBotChat(CHAT)
    expect(h.sessions.turnLevel(CHAT)).toBe('commands')
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
  })
})

describe('a stricter mode the agent stays out of', () => {
  const noticesOf = async (h: Host) =>
    (await h.sessions.snapshot(CHAT)).entries.flatMap((entry) =>
      entry.kind === 'notice' ? [entry.titleTemplate?.key] : [],
    )

  describe('checking the running turn', () => {
    const full = 'agent-full-access'
    const warning = 'notice.levelAfterTurn.title'

    it.each([
      ['network access', true, null, false],
      ['another writable directory', false, '/extra', false],
      ['the same limits', false, null, true],
    ] as const)(
      'checks a local Codex sandbox with %s before a group steer',
      async (_, networkAccess, extra, held) => {
        const server = new FakeAppServer()
        server.on('thread/resume', () =>
          threadResponse(ACP, {
            cwd: repo,
            approvalsReviewer: 'auto_review',
            sandbox: {
              type: 'workspaceWrite',
              networkAccess,
              writableRoots: extra ? [extra] : [],
              excludeTmpdirEnvVar: false,
              excludeSlashTmp: false,
            },
          }),
        )
        server.on('turn/settings/update', () => ({ status: 'applied' }))
        let level: BotGrantLevel = 'commands'
        const h = await setup(
          'agent',
          { agentId: 'codex', config: {} },
          CODEX_MODES,
          () => level,
          'full',
          'full',
          await openCodex(server),
        )
        await h.hear('Start work', 'act')
        await vi.waitFor(() => expect(server.sent('turn/start')).toHaveLength(1))
        expect(server.sent('turn/start')[0]).not.toHaveProperty('sandboxPolicy')
        server.notify('turn/started', { threadId: ACP, turn: turn('turn-1') })
        level = 'write'
        await h.sessions.capBotChat(CHAT)
        const { itemId } = await h.hear('Follow up', 'act')
        await h.sessions.steer(CHAT, itemId!)
        expect(server.sent('turn/steer')).toHaveLength(held ? 1 : 0)
        expect(await noticesOf(h)).toEqual(held ? [] : [warning])
        expect(server.sent('turn/settings/update')).toHaveLength(held ? 1 : 0)
        expect(server.sent('turn/interrupt')).toEqual([])
        server.notify('turn/completed', { threadId: ACP, turn: turn('turn-1', 'completed') })
        if (!held) {
          await vi.waitFor(() => expect(server.sent('turn/start')).toHaveLength(2))
          expect(server.sent('turn/start')[1]).toMatchObject({
            approvalsReviewer: 'user',
            sandboxPolicy: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] },
          })
          server.notify('turn/completed', { threadId: ACP, turn: turn('turn-2', 'completed') })
        }
        await h.idle()
      },
    )

    it('warns once and queues even the same sender until the next read-only turn', async () => {
      let level: BotGrantLevel = 'full'
      const h = await setup(full, { agentId: 'codex' }, CODEX_MODES, () => level)
      Object.assign(h.connection, { holdTurn: async () => false })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      expect(h.modeFor('Start work')).toBe(full)
      level = 'read'
      await h.sessions.capBotChat(CHAT)
      await h.sessions.capBotChat(CHAT)
      expect(h.agent.mode).toBe('read-only')
      expect(await noticesOf(h)).toEqual([warning])
      const { itemId } = await h.hear('Check progress', 'act')
      await h.sessions.steer(CHAT, itemId!)
      expect(h.agent.steered).toEqual([])
      expect(h.agent.prompts).toHaveLength(1)
      h.finish()
      await h.reached('Check progress')
      expect(h.modeFor('Check progress')).toBe('read-only')
    })

    it('blocks joining while the reviewer changes, then allows it without warning', async () => {
      let level: BotGrantLevel = 'commands'
      const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES, () => level)
      let answer!: (held: boolean) => void
      const pending = new Promise<boolean>((resolve) => (answer = resolve))
      const holdTurn = vi.fn(() => pending)
      Object.assign(h.connection, { holdTurn })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      expect(h.modeFor('Start work')).toBe('agent')
      level = 'write'
      const lowered = h.sessions.capBotChat(CHAT)
      await vi.waitFor(() => expect(holdTurn).toHaveBeenCalledWith(ACP, expect.any(AbortSignal)))
      expect(h.agent.mode).toBe('workspace-write')
      const { itemId } = await h.hear('Also check this', 'act')
      await h.sessions.steer(CHAT, itemId!)
      expect(h.agent.steered).toEqual([])
      answer(true)
      await lowered
      expect(await noticesOf(h)).toEqual([])
      await h.sessions.steer(CHAT, itemId!)
      expect(h.agent.steered).toHaveLength(1)
    })

    it('warns if the running turn refuses the new reviewer', async () => {
      const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES)
      Object.assign(h.connection, { holdTurn: async () => false })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      await h.sessions.setBotChatLevel(CHAT, 'write')
      expect(h.agent.mode).toBe('workspace-write')
      expect(await noticesOf(h)).toEqual([warning])
    })

    it('saves the level and warns within three seconds if the turn never answers', async () => {
      const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES)
      const holdTurn = vi.fn(() => new Promise<boolean>(() => {}))
      Object.assign(h.connection, { holdTurn })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const lowered = h.sessions.setBotChatLevel(CHAT, 'write')
        await vi.waitFor(() => expect(holdTurn).toHaveBeenCalledWith(ACP, expect.any(AbortSignal)))
        await vi.advanceTimersByTimeAsync(3000)
        await lowered
      } finally {
        vi.useRealTimers()
      }
      expect(h.agent.mode).toBe('workspace-write')
      expect(await noticesOf(h)).toEqual([warning])
      await h.sessions.setConfigOption(CHAT, 'mode', 'read-only')
      expect(h.agent.mode).toBe('read-only')
    })

    it.each(['paused', 'cancelled', 'failed'])(
      'does not promise a next turn for a paused queue (%s)',
      async (when) => {
        let level: BotGrantLevel = 'commands'
        const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES, () => level)
        const answer = Promise.withResolvers<boolean>()
        const holdTurn = vi.fn(() => answer.promise)
        Object.assign(h.connection, { holdTurn })
        await h.hear('Start work', 'act')
        await h.reached('Start work')
        const { itemId } = await h.type('Owner message')
        if (when === 'paused') h.inside.pauseQueue(h.inside.live.get(CHAT))
        level = 'write'
        const lowered = h.sessions.capBotChat(CHAT)
        await vi.waitFor(() => expect(holdTurn).toHaveBeenCalledOnce())
        if (when === 'failed') {
          h.agent.fail!()
          await failed(h)
        } else {
          h.agent.end!(when === 'paused' ? 'end_turn' : 'cancelled')
          await h.idle()
        }
        answer.resolve(false)
        await lowered
        const { session } = await h.sessions.snapshot(CHAT)
        expect(session.queuePaused).toBe(true)
        expect(session.queue.map((item) => item.id)).toEqual([itemId])
        expect(h.modeFor('Owner message')).toBeUndefined()
        expect(await noticesOf(h)).not.toContain('notice.queuedNextTurn.title')
      },
    )

    it.each(['pending', 'refused'])(
      'marks an owner steer for the next turn when a mode check is %s',
      async (when) => {
        let level: BotGrantLevel = 'commands'
        const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES, () => level)
        const answer = Promise.withResolvers<boolean>()
        const holdTurn = vi.fn(() => answer.promise)
        Object.assign(h.connection, { holdTurn })
        await h.hear('Start work', 'act')
        await h.reached('Start work')
        level = 'write'
        const lowered = h.sessions.capBotChat(CHAT)
        await vi.waitFor(() => expect(holdTurn).toHaveBeenCalledOnce())
        if (when === 'refused') {
          answer.resolve(false)
          await lowered
        }
        const { itemId } = await h.type('Owner message')
        await h.sessions.steer(CHAT, itemId!)
        expect((await h.sessions.snapshot(CHAT)).session.queue[0]).toMatchObject({
          id: itemId,
          nextTurn: true,
        })
        expect(h.agent.steered).toEqual([])
        h.finish()
        await h.reached('Owner message')
        answer.resolve(false)
        await lowered
        expect(await noticesOf(h)).toEqual([
          when === 'pending' ? 'notice.queuedNextTurn.title' : warning,
        ])
      },
    )

    it.each(['ends', 'retries'])('ignores a late failure after the prompt %s', async (when) => {
      let level: BotGrantLevel = 'commands'
      const h = await setup('agent', { agentId: 'codex' }, CODEX_MODES, () => level)
      let answer!: (held: boolean) => void
      const holdTurn = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)))
      Object.assign(h.connection, { holdTurn })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      level = 'write'
      const lowered = h.sessions.capBotChat(CHAT)
      await vi.waitFor(() => expect(holdTurn).toHaveBeenCalledOnce())
      if (when === 'ends') {
        h.finish()
        await h.idle()
      } else {
        h.agent.busy!()
        await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
        expect(h.agent.prompts[1]!.mode).toBe('workspace-write')
      }
      answer(false)
      await lowered
      expect(await noticesOf(h)).toEqual([])
    })

    it('checks a turn the agent starts on its own for an outside sender', async () => {
      const h = await setup(full, { agentId: 'codex' }, CODEX_MODES, () => 'read')
      Object.assign(h.connection, { holdTurn: async () => false })
      await h.hear('Watch progress', 'act')
      await h.reached('Watch progress')
      h.finish()
      await h.idle()
      expect(await noticesOf(h)).toEqual([])
      h.agent.target!.apply({ patches: [], effects: [{ kind: 'agentTurn', phase: 'started' }] })
      await vi.waitFor(async () => expect(await noticesOf(h)).toEqual([warning]))
    })

    it('leaves equal and raised levels and the owner’s own choice alone', async () => {
      let level: BotGrantLevel = 'write'
      const h = await setup(full, { agentId: 'codex' }, CODEX_MODES, () => level)
      const holdTurn = vi.fn(async () => false)
      Object.assign(h.connection, { holdTurn })
      await h.hear('Start work', 'act')
      await h.reached('Start work')
      await h.sessions.capBotChat(CHAT)
      level = 'full'
      await h.sessions.capBotChat(CHAT)
      h.finish()
      await h.idle()
      await h.type('My own work')
      await h.reached('My own work')
      await h.sessions.setConfigOption(CHAT, 'mode', 'read-only')
      expect(h.agent.mode).toBe('read-only')
      expect(holdTurn).not.toHaveBeenCalled()
      expect(await noticesOf(h)).toEqual([])
    })

    it('warns in the work session even without an outside turn', async () => {
      const h = await setup(
        full,
        { ...WEBHOOK_WORK, agentId: 'codex', botWorkPermission: { level: 'full' } },
        CODEX_MODES,
      )
      Object.assign(h.connection, { holdTurn: async () => false })
      await h.type('Start work')
      await h.reached('Start work')
      expect(h.inside.live.get(CHAT)!.outsideTurn).toBeNull()
      expect(await h.sessions.lowerBotWork(CHAT, 'write')).toBe(true)
      expect(await h.sessions.lowerBotWork(CHAT, 'read')).toBe(true)
      expect(h.agent.mode).toBe('read-only')
      expect(await noticesOf(h)).toEqual([warning])
      const { itemId } = await h.hear('Read this', 'ask')
      await h.sessions.steer(CHAT, itemId!)
      expect(h.agent.steered).toEqual([])
    })
  })

  it.each([
    ['claude-code', 'acceptEdits', ASK, 'refuses'],
    ['claude-code', 'acceptEdits', ASK, 'ignores'],
    ['codex', 'workspace-write', 'read-only', 'refuses'],
    ['codex', 'workspace-write', 'read-only', 'ignores'],
  ] as const)(
    'tells the owner so, and runs nothing more in the wider one: %s in %s',
    async (agentId, own, asks, how) => {
      const modes = agentId === 'codex' ? CODEX_MODES : EVERY_MODE
      const h = await setup(own, { agentId }, modes, () => 'write')
      await h.hear('Ship it', 'act')
      await h.reached('Ship it')
      expect(h.modeFor('Ship it')).toBe(own)
      h.agent[how] = [asks]
      await h.sessions.setBotChatLevel(CHAT, 'read')
      expect(await noticesOf(h)).toEqual(['notice.levelAfterTurn.title'])
      h.finish()
      await h.idle()
      await h.hear('What is new?', 'ask')
      await failed(h)
      await h.type('Mine now').catch(() => {})
      await settled()
      expect(h.agent.prompts).toHaveLength(1)
      h.agent[how] = []
      await h.hear('And now?', 'ask')
      await h.reached('And now?')
      expect(h.modeFor('And now?')).toBe(asks)
    },
  )

  it("still gives way to the owner's own once the turn is over", async () => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => member)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    h.agent.refuses = [ASK]
    member = 'write'
    await h.sessions.capBotChat(CHAT)
    expect(h.agent.mode).toBe(FULL)
    h.agent.refuses = []
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(ASK))
  })

  it('is taken in the open turn once the agent does, when it is set again', async () => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => member)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    h.agent.refuses = [ASK]
    member = 'read'
    await h.sessions.capBotChat(CHAT)
    expect(h.agent.mode).toBe(FULL)
    h.agent.refuses = []
    await h.sessions.capBotChat(CHAT)
    expect(h.agent.mode).toBe(ASK)
  })

  it('takes no other message in while the agent goes on in the wider mode', async () => {
    const h = await setup('acceptEdits', {}, EVERY_MODE, () => 'write')
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    h.agent.refuses = [ASK]
    await h.sessions.setBotChatLevel(CHAT, 'read')
    const { itemId } = await h.hear('Then deploy it', 'act')
    await h.sessions.steer(CHAT, itemId!)
    expect(h.agent.steered).toEqual([])
  })

  it.each([
    ['stays out of it', [ASK], []],
    ['takes it by then', [], [ASK]],
  ])('comes before a message that is about to go out, as the agent %s', async (_how, then, ran) => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => member)
    const files = vi.spyOn(h.inside, 'resolveAttachments')
    let read!: () => void
    files.mockImplementationOnce(async (_live, content) => {
      await new Promise<void>((resolve) => (read = resolve))
      return { wire: content, shown: content, written: content, ids: [] }
    })
    await h.hear('Ship it', 'act')
    await vi.waitFor(() => expect(files).toHaveBeenCalled())
    expect(h.agent.mode).toBe(FULL)
    h.agent.refuses = [ASK]
    member = 'read'
    await h.sessions.capBotChat(CHAT)
    h.agent.refuses = then
    read()
    await vi.waitFor(() =>
      expect(h.agent.prompts.length || h.sessions.summary(CHAT).error).toBeTruthy(),
    )
    await settled()
    expect(h.agent.prompts.map(({ mode }) => mode)).toEqual(ran)
    // It did not go on, so nothing says that it does.
    expect(await noticesOf(h)).not.toContain('notice.levelAfterTurn.title')
  })

  it("keeps the owner's own message back, and says that it is their mode it waits for", async () => {
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    h.agent.refuses = [ASK]
    h.finish()
    await h.idle()
    await h.type('Mine now')
    await failed(h)
    expect(h.sessions.summary(CHAT).error).toBe(t('session.ownModeNotBack'))
    expect(h.agent.prompts).toHaveLength(1)
  })

  it('is told of once, however often the agent wakes up in the wider one', async () => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => member)
    await h.hear('Watch the build', 'act')
    await h.reached('Watch the build')
    h.agent.refuses = [ASK]
    member = 'read'
    await h.sessions.capBotChat(CHAT)
    const agentTurn = async (effect: MapperOutput['effects'][number]) => {
      h.agent.target!.apply({ patches: [], effects: [effect] })
      await settled()
    }
    await agentTurn({ kind: 'backgroundRunning', running: true, listed: false })
    h.finish()
    await h.idle()
    const result = { stopReason: 'end_turn' as const, tokens: null, models: [] }
    for (let wakes = 0; wakes < 3; wakes++) {
      await agentTurn({ kind: 'agentTurn', phase: 'started' })
      expect(h.sessions.summary(CHAT).status).toBe('running')
      await agentTurn({ kind: 'agentTurn', phase: 'ended', result: result as never })
    }
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    expect(await noticesOf(h)).toEqual(['notice.levelAfterTurn.title'])
  })

  it('takes no message of the turn again', async () => {
    let member: BotGrantLevel = 'full'
    const h = await setup(ASK, { botModeChosen: undefined }, EVERY_MODE, () => member)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    h.agent.refuses = [ASK]
    member = 'read'
    await h.sessions.capBotChat(CHAT)
    h.agent.busy!()
    await failed(h)
    await settled()
    expect(h.agent.prompts).toHaveLength(1)
  })
})

describe('an agent that leaves full access only between its turns', () => {
  /** Someone who may do everything runs in full access as the owner has them only ask. */
  const lowered = async (own = AGY_FULL) => {
    let member: BotGrantLevel = 'full'
    const botModeChosen = own === AGY_FULL || undefined
    const over = { agentId: 'antigravity', botModeChosen } as const
    const h = await setup(own, over, AGY_MODES, () => member)
    await h.type('Build it')
    await runsIn(h, 'Build it', own)
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    member = 'read'
    await h.sessions.capBotChat(CHAT)
    expect([h.agent.mode, h.agent.next]).toEqual([AGY_FULL, ASK])
    return h
  }
  const pick = (h: Host, mode: string) => h.sessions.setConfigOption(CHAT, 'mode', mode)
  const runsIn = async (h: Host, text: string, mode: string) => {
    await h.reached(text)
    expect([text, h.modeFor(text)]).toEqual([text, mode])
    h.finish()
    await h.idle()
  }

  it.each([
    ['nothing more is set', () => Promise.resolve()],
    ['they pick it again', (h: Host) => pick(h, AGY_FULL)],
    ['they pick it twice', (h: Host) => pick(h, AGY_FULL).then(() => pick(h, AGY_FULL))],
  ])("is in the owner's own again after the turn where %s", async (_what, then) => {
    const h = await lowered()
    await then(h)
    h.finish()
    await h.idle()
    await h.type('Mine now')
    await runsIn(h, 'Mine now', AGY_FULL)
    await h.hear('What is new?', 'act')
    await runsIn(h, 'What is new?', ASK)
    await vi.waitFor(() => expect(h.agent.mode).toBe(AGY_FULL))
  })

  it.each([AGY_FULL, 'auto', ASK])('goes on in %s where the owner picks that', async (mode) => {
    const h = await lowered(ASK)
    await pick(h, mode)
    h.finish()
    await h.idle()
    await h.type('Mine now')
    await runsIn(h, 'Mine now', mode)
    await vi.waitFor(() => expect(h.agent.mode).toBe(mode))
  })

  /** The owner picks full access in a turn of theirs, which the agent takes after it. */
  const picked = async (over: Partial<SessionRecord> = {}) => {
    const h = await setup(ASK, { agentId: 'antigravity', ...over }, AGY_MODES)
    await h.type('Build it')
    await h.reached('Build it')
    await pick(h, AGY_FULL)
    expect([h.agent.mode, h.agent.next]).toEqual([ASK, AGY_FULL])
    return h
  }
  const own = { origin: 'user', bot: undefined, botModeChosen: undefined } as const
  const bot = { id: 'bot-1', name: 'Dev', level: 'read' } as const
  const from = { sessionId: 'bot-main', title: 'Dev', report: false, bot } as const

  it.each([
    ['who only asks in a group', {}, (h: Host, text: string) => h.hear(text, 'ask')],
    ['a Bot', own, (h: Host, text: string) => h.sessions.sendFromBot(CHAT, text, from)],
    [
      'who only asks in a session of theirs',
      own,
      (h: Host, text: string) => h.report(text, { outside: true, access: 'ask' }),
    ],
  ])('holds %s when the owner picked it in the turn before', async (_who, over, send) => {
    const h = await picked(over)
    await send(h, 'What is new?')
    h.finish()
    await runsIn(h, 'What is new?', ASK)
    await h.type('Mine now')
    await runsIn(h, 'Mine now', AGY_FULL)
  })

  const work = {
    origin: 'bot_work',
    bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
    botWorkPermission: { level: 'full' },
  } as const
  it.each([
    ['a chat', {}, (h: Host) => h.sessions.setBotChatLevel(CHAT, 'read')],
    ["a Bot's work", work, (h: Host) => h.sessions.lowerBotWork(CHAT, 'read')],
  ])('keeps %s out of it that is lowered after the owner picked it', async (_what, over, lower) => {
    const h = await picked(over)
    await lower(h)
    h.finish()
    await h.idle()
    await h.type('Mine now')
    await runsIn(h, 'Mine now', ASK)
    await settled()
    expect(h.agent.mode).toBe(ASK)
  })
})

describe('a message that did not run', () => {
  /** What the owner's composer gets back of it. */
  const returned = async (
    over: Partial<SessionRecord> = {},
    sender?: { from?: FromSession; channel?: FromChannel },
  ) => {
    const h = await setup(ASK, over)
    const content = [{ type: 'text' as const, text: 'Ship it' }]
    await h.sessions.queue(CHAT, content, undefined, undefined, undefined, sender)
    await h.reached('Ship it')
    h.agent.fail!()
    await failed(h)
    return h.sessions.takeReturned(CHAT).map((message) => message.content)
  }
  const call = {
    sessionId: '',
    title: 'Deploys',
    report: false,
    outside: true,
    webhookCall: 'c-1',
  } as const

  it.each([
    ['someone in a channel', {}, { channel: { channelKey: 'c', title: 'Chat', access: 'act' } }],
    ['a webhook', WEBHOOK_WORK, { from: call }],
  ] as const)(
    "never goes to the owner's composer when it is from %s",
    async (_who, over, sender) => {
      expect(await returned(over, sender)).toEqual([])
    },
  )

  it('goes back to it when the owner wrote it', async () => {
    expect(await returned()).toEqual([[{ type: 'text', text: 'Ship it' }]])
  })
})

const select = (id: string, category: 'model' | 'thought_level' | 'other', values: string[]) =>
  ({
    id,
    name: id,
    category,
    type: 'select',
    value: values[0]!,
    choices: values.map((value) => ({ value, name: value })),
  }) satisfies ConfigOption

describe('a level the owner sets while the agent still takes another setting', () => {
  /** The agent runs, and waits for its next message. */
  const connected = async (h: Host) => {
    await h.type('Build it')
    await h.reached('Build it')
    h.finish()
    await h.idle()
  }
  const runsIn = async (h: Host, text: string, mode: string) => {
    await h.reached(text)
    expect([h.modeFor(text), h.agent.mode]).toEqual([mode, mode])
    h.finish()
    await h.idle()
    await settled()
  }

  it('counts while a model they picked in the turn is switched to after it', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    h.agent.more = [select('model', 'model', ['m-1', 'm-2'])]
    await h.hear('What is new?', 'ask')
    await h.reached('What is new?')
    await h.sessions.setConfigOption(CHAT, 'model', 'm-2')
    const arrive = hold(h)
    h.finish()
    await vi.waitFor(() => expect(h.agent.picked).toEqual(['m-2']))
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await settled()
    arrive()
    await lowered
    await settled()
    expect(h.agent.mode).toBe(ASK)
    await h.type('And now?')
    await runsIn(h, 'And now?', ASK)
  })

  it('goes over the mode that a model they picked before that comes with', async () => {
    const provider = { providerId: 'p-1', model: 'm-1', protocol: 'anthropic' as const }
    const h = await setup(ASK, { provider }, EVERY_MODE)
    h.agent.more = [select('model', 'model', ['m-1', 'm-2'])]
    await h.type('Build it')
    await h.reached('Build it')
    await h.sessions.setProvider(CHAT, { ...provider, model: 'm-2' })
    const listed = vi.spyOn(h.inside.providerEfforts, 'switched')
    let list!: () => void
    listed.mockReturnValueOnce(new Promise<void>((resolve) => (list = resolve)))
    h.finish()
    await vi.waitFor(() => expect(listed).toHaveBeenCalled())
    // The chat asks already, so there is nothing to change as long as the model has yet to come.
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await settled()
    const arrive = hold(h)
    list()
    await vi.waitFor(() => expect(h.agent.picked).toEqual(['m-2']))
    h.agent.mode = 'auto'
    arrive()
    await lowered
    await settled()
    expect(h.agent.mode).toBe(ASK)
  })

  it('is what comes back after a message that came in as the agent took it', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    await connected(h)
    const arrive = hold(h)
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    const heard = h.hear('What is new?', 'ask')
    await settled()
    arrive()
    await Promise.all([lowered, heard])
    await runsIn(h, 'What is new?', ASK)
    expect(h.agent.mode).toBe(ASK)
    await h.type('And now?')
    await runsIn(h, 'And now?', ASK)
  })

  it('leaves the chat as it was where the agent does not take it', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    h.agent.refuses = [ASK]
    await expect(h.sessions.setBotChatLevel(CHAT, 'read')).rejects.toThrow()
    expect(h.inside.live.get(CHAT)!.record.botTurnRestore).toBeUndefined()
    h.agent.refuses = []
    await h.type('Go on')
    await runsIn(h, 'Go on', FULL)
  })

  it('comes before the next turn where the agent only says it took it', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    h.agent.ignores = [ASK]
    await h.sessions.setBotChatLevel(CHAT, 'read')
    await h.type('Go on').catch(() => {})
    await failed(h)
    expect(h.agent.prompts).toEqual([])
    h.agent.ignores = []
    await h.type('And now?')
    await runsIn(h, 'And now?', ASK)
  })

  it('has nothing more approved in the open turn from then on', async () => {
    let member: BotGrantLevel = 'commands'
    const h = await setup(FULL, {}, EVERY_MODE, () => member)
    h.agent.more = [select('effort', 'thought_level', ['low', 'high'])]
    await h.hear('Ship it', 'act')
    await h.reached('Ship it')
    await approved(command(h))
    const arrive = hold(h)
    const picked = h.sessions.setConfigOption(CHAT, 'effort', 'high')
    await vi.waitFor(() => expect(h.agent.picked).toEqual(['high']))
    member = 'read'
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    const asked = command(h)
    await settled()
    expect(asked.told).toBeNull()
    asked.stop()
    arrive()
    await Promise.all([picked, lowered])
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
  })

  it.each([
    ['runs', connected],
    ['starts', async () => {}],
  ] as const)('is the last one they set as the agent %s', async (_what, ready) => {
    const h = await setup(ASK, {}, EVERY_MODE)
    await ready(h)
    let start!: () => void
    h.agent.starting = new Promise((resolve) => (start = resolve))
    const arrive = hold(h)
    const raised = h.sessions.setBotChatLevel(CHAT, 'full')
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await settled()
    start()
    await settled()
    arrive()
    await Promise.all([raised, lowered])
    await settled()
    expect(h.agent.mode).toBe(ASK)
    await h.type('And now?')
    await runsIn(h, 'And now?', ASK)
  })

  it('gives way to a mode they pick after it', async () => {
    const h = await setup(ASK, {}, EVERY_MODE)
    h.agent.more = [select('effort', 'thought_level', ['low', 'high'])]
    await connected(h)
    const arrive = hold(h)
    const effort = h.sessions.setConfigOption(CHAT, 'effort', 'high')
    await vi.waitFor(() => expect(h.agent.picked).toEqual(['high']))
    const raised = h.sessions.setBotChatLevel(CHAT, 'full')
    const picked = h.sessions.setConfigOption(CHAT, 'mode', 'acceptEdits')
    await settled()
    arrive()
    await Promise.all([effort, raised, picked])
    await h.type('And now?')
    await runsIn(h, 'And now?', 'acceptEdits')
  })

  it('holds a message that comes in as the agent takes a wider mode they picked', async () => {
    const h = await setup(ASK, {}, EVERY_MODE)
    await connected(h)
    const arrive = hold(h)
    const picked = h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await vi.waitFor(() => expect(h.agent.modes).toEqual([FULL]))
    const heard = h.hear('What is new?', 'ask')
    await settled()
    arrive()
    await Promise.all([picked, heard])
    await h.reached('What is new?')
    await settled()
    expect([h.modeFor('What is new?'), h.agent.mode]).toEqual([ASK, ASK])
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
  })

  it('leaves a message that waits for the agent to be stopped', async () => {
    const h = await setup(FULL, {}, EVERY_MODE)
    await connected(h)
    const arrive = hold(h)
    const lowered = h.sessions.setBotChatLevel(CHAT, 'read')
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    await h.hear('What is new?', 'ask')
    await h.sessions.cancel(CHAT)
    await h.idle()
    arrive()
    await lowered
    await settled()
    expect(h.agent.prompts).toHaveLength(1)
    expect(h.agent.mode).toBe(ASK)
  })
})

describe("the owner's commands", () => {
  const typed = '/deploy to production'
  const untouched = (h: Host) => {
    expect([...h.agent.prompts.map(({ text }) => text), ...h.agent.steered].join()).not.toContain(
      DEPLOY.sent,
    )
    expect(h.sessions.sessionCommandTools(CHAT)).toBeNull()
  }

  it.each([
    ['a member who asks', 'ask', { role: 'member' }],
    ['a member who acts', 'act', { role: 'maintainer' }],
    ['the owner in a group', 'act', { role: 'owner' }],
    ['the owner in private', 'act', { role: 'owner', direct: true }],
  ] as const)('stay as typed in a message from a channel by %s', async (_who, access, more) => {
    const h = await setup()
    await h.hear(typed, access, more)
    await h.reached(typed)
    untouched(h)
  })

  it('stay as typed in a channel message that waits for a turn', async () => {
    const h = await setup()
    await h.type('Wait a moment')
    await h.reached('Wait a moment')
    await h.hear(typed, 'ask')
    h.finish()
    await h.reached(typed)
    untouched(h)
  })

  it('stay as typed in a channel message that joins an open turn', async () => {
    const h = await setup()
    await h.hear('Watch it', 'act')
    await h.reached('Watch it')
    h.inside.live.get(CHAT)!.thread.session.waitingBackground = true
    await h.hear(typed, 'act')
    expect(h.agent.steered.join()).toContain(typed)
    untouched(h)
  })

  it('stay as typed in a channel message kept over a restart', async () => {
    const channel = { channelKey: 'c', title: 'Chat', access: 'ask' } as const
    const content = [{ type: 'text' as const, text: typed, command: DEPLOY }]
    const h = await setup(FULL, { queue: [{ id: 'q-1', at: 100, content, channel }] })
    await h.sessions.resumeQueue(CHAT)
    await h.reached(typed)
    untouched(h)
  })

  it.each([
    ['a webhook call', { outside: true, webhookCall: 'call-1' }, ASK, WEBHOOK_WORK],
    ["a shared app's work", { access: 'ask', role: 'member' }, FULL, {}],
  ] as const)('stay as typed in %s', async (_what, over, mode, sessionOver) => {
    const h = await setup(mode, sessionOver)
    const from = { sessionId: '', title: 'Deploys', report: false, ...over } as const
    const content = [{ type: 'text' as const, text: typed }]
    await h.sessions.queue(CHAT, content, undefined, undefined, undefined, { from })
    await h.reached(typed)
    untouched(h)
  })

  it('still expand in what the owner writes in Kettu', async () => {
    const h = await setup()
    await h.type(typed)
    await h.reached(DEPLOY.sent)
    expect(h.sessions.sessionCommandTools(CHAT)).toEqual({ skills: ['release'], mcp: ['cloud'] })
  })
})

describe("a mode the owner picks in a session of their own that a Bot's message lowered", () => {
  const own = { origin: 'user' as const, bot: undefined, botModeChosen: undefined }

  it.each([
    ['agent-full-access', 'plan', 'commands', 'readOnly', 'user'],
    ['workspace-write', 'plan during check', 'write', 'readOnly', 'user'],
    ['agent-full-access', 'plan at dispatch', 'commands', 'readOnly', 'user'],
    ['agent-full-access', 'read-only', 'write', 'readOnly', 'user'],
    ['agent-full-access', 'agent', 'commands', 'workspaceWrite', 'auto_review'],
    ['agent-full-access', 'workspace-write', 'commands', 'workspaceWrite', 'user'],
    ['agent', 'workspace-write', 'commands', 'workspaceWrite', 'user'],
    ['agent', 'agent', 'commands', 'workspaceWrite', 'auto_review'],
    ['agent-full-access', 'agent-full-access', 'full', 'dangerFullAccess', 'user'],
  ] as const)(
    'delivers an urgent Bot message once when Codex goes from %s to %s',
    async (start, next, level, sandbox, reviewer) => {
      const server = new FakeAppServer()
      server.on('turn/settings/update', () => ({ status: 'targetUnavailable' }))
      const connection = await openCodex(server)
      const check = vi.spyOn(connection, 'holdTurn')
      const h = await setup(
        start,
        { ...own, agentId: 'codex' },
        CODEX_MODES,
        undefined,
        'full',
        'full',
        connection,
      )
      await h.type('My work')
      await vi.waitFor(() => expect(server.sent('turn/start')).toHaveLength(1))
      expect(server.sent('turn/start')[0]).toMatchObject({
        sandboxPolicy: {
          type: start === 'agent-full-access' ? 'dangerFullAccess' : 'workspaceWrite',
        },
      })
      server.notify('turn/started', { threadId: ACP, turn: turn('turn-1') })
      const enterPlan = () => h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'plan')
      if (next === 'plan') await enterPlan()
      else if (next === 'plan during check') {
        check.mockImplementationOnce(async () => {
          await enterPlan()
          return true
        })
      } else if (next === 'plan at dispatch') {
        await h.sessions.setConfigOption(CHAT, 'mode', 'workspace-write')
        vi.spyOn(h.inside.runningTurns, 'give').mockImplementationOnce(enterPlan)
      } else if (start !== next) await h.sessions.setConfigOption(CHAT, 'mode', next)
      const result = await h.sessions.sendFromBot(
        CHAT,
        'Check the build',
        {
          sessionId: 'bot-main',
          title: 'Dev',
          report: false,
          bot: { id: 'bot-1', name: 'Dev', level },
        },
        { now: true },
      )
      const joins = start === next
      expect(server.sent('turn/steer')).toHaveLength(joins ? 1 : 0)
      expect(server.sent('turn/interrupt')).toEqual([])
      expect(result.delivered).toBe(joins ? 'steered' : 'queued')
      expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(joins ? 0 : 1)
      expect(server.sent('turn/start')).toHaveLength(1)
      expect(server.sent('turn/settings/update')).toHaveLength(start === 'agent' && !joins ? 1 : 0)
      if (level === 'full') expect(check).not.toHaveBeenCalled()
      server.notify('turn/completed', { threadId: ACP, turn: turn('turn-1', 'completed') })
      if (!joins) {
        await vi.waitFor(() => expect(server.sent('turn/start')).toHaveLength(2))
        expect(server.sent('turn/start')[1]).toMatchObject({
          sandboxPolicy: { type: sandbox },
          approvalsReviewer: reviewer,
          ...(next.startsWith('plan') && { collaborationMode: { mode: 'plan' } }),
        })
        server.notify('turn/completed', { threadId: ACP, turn: turn('turn-2', 'completed') })
      }
      await h.idle()
      expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
      if (next.startsWith('plan')) {
        await vi.waitFor(() =>
          expect(server.sent('thread/settings/update').at(-1)).toMatchObject({
            sandboxPolicy: { type: next === 'plan' ? 'dangerFullAccess' : 'workspaceWrite' },
            collaborationMode: { mode: 'plan' },
          }),
        )
      }
      const deliveries = [...server.sent('turn/start'), ...server.sent('turn/steer')]
      expect(
        deliveries.filter(({ input }) => JSON.stringify(input).includes('Check the build')),
      ).toHaveLength(1)
      expect(server.sent('turn/interrupt')).toEqual([])
    },
  )

  const fromBot = (h: Host, text: string) =>
    h.sessions.sendFromBot(CHAT, text, {
      sessionId: 'bot-main',
      title: 'Dev',
      report: false,
      bot: { id: 'bot-1', name: 'Dev', level: 'read' },
    })
  const goesOnIn = async (h: Host, mode: string) => {
    await h.type('Go on')
    await h.reached('Go on')
    expect([h.modeFor('Go on'), h.agent.mode]).toEqual([mode, mode])
  }

  for (const when of ['saving the turn', 'waiting to retry']) {
    it.each([
      ['claude-code', FULL, ASK, EVERY_MODE],
      ['codex', 'agent-full-access', 'read-only', CODEX_MODES],
    ] as const)(
      `keeps an already limited %s turn at its mode when the owner widens it while ${when}`,
      async (agentId, full, read, modes) => {
        const h = await setup(read, { ...own, agentId }, modes)
        const widen = async () => {
          await h.sessions.setConfigOption(CHAT, 'mode', full)
        }
        if (when === 'saving the turn') {
          vi.spyOn(h.inside.runningTurns, 'give').mockImplementationOnce(widen)
        }
        await fromBot(h, 'Read this')
        await h.reached('Read this')
        if (when === 'waiting to retry') {
          await widen()
          h.agent.busy!()
          await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
        }
        expect(h.agent.prompts.map((p) => p.mode)).toEqual(
          when === 'saving the turn' ? [read] : [read, read],
        )
        h.finish()
        await h.idle()
        await goesOnIn(h, full)
      },
    )
  }

  it('steers an urgent message when the mode already matches without setting it again', async () => {
    const h = await setup(ASK, own, EVERY_MODE)
    await fromBot(h, 'Read this')
    await h.reached('Read this')
    expect(h.inside.live.get(CHAT)!.routineScope).toBeNull()
    await h.sessions.sendFromBot(
      CHAT,
      'And this',
      { sessionId: 'bot-main', title: 'Dev', bot: { id: 'bot-1', name: 'Dev', level: 'read' } },
      { now: true },
    )
    expect(h.agent.steered).toEqual(['And this'])
    expect(h.agent.modes).toEqual([])
    h.finish()
    await h.idle()
    await goesOnIn(h, ASK)
    expect(h.agent.modes).toEqual([])
  })

  it('applies the owner’s changes immediately during an unrestricted Bot turn', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    await fullBot(h, 'dev', 'Continue')
    await h.reached('Continue')
    expect(h.modeFor('Continue')).toBe(FULL)
    await h.sessions.setConfigOption(CHAT, 'mode', ASK)
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    expect(h.agent.modes).toEqual([ASK, FULL])
  })

  it.each([
    ['claude-code', 'acceptEdits', FULL, ASK, EVERY_MODE],
    ['codex', 'workspace-write', 'agent-full-access', 'read-only', CODEX_MODES],
  ] as const)(
    'checks the Bot mode at dispatch and on every retry with %s',
    async (agentId, start, full, read, modes) => {
      const h = await setup(start, { ...own, agentId }, modes)
      vi.spyOn(h.inside.runningTurns, 'give').mockImplementationOnce(async () => {
        await h.sessions.setConfigOption(CHAT, 'mode', full)
      })
      await fromBot(h, 'Check the logs')
      await h.reached('Check the logs')
      const sent = () => h.agent.prompts.map((p) => p.mode)
      expect(sent()).toEqual([read])
      await h.sessions.setConfigOption(CHAT, 'mode', full)
      h.agent.busy!()
      await vi.waitFor(() => expect(sent()).toHaveLength(2))
      expect(sent()).toEqual([read, read])
      h.finish()
      await h.idle()
      await goesOnIn(h, full)
    },
  )

  it.each([
    ['claude-code', FULL, ASK, EVERY_MODE],
    ['codex', 'agent-full-access', 'read-only', CODEX_MODES],
  ] as const)(
    'reapplies the Bot mode on a rate limit retry with %s',
    async (agentId, full, read, modes) => {
      const h = await setup(full, { ...own, agentId }, modes)
      await fromBot(h, 'Read this')
      await h.reached('Read this')
      await h.sessions.setConfigOption(CHAT, 'mode', full)
      h.agent.busy!()
      await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
      expect(h.agent.prompts.map((p) => p.mode)).toEqual([read, read])
    },
  )

  it.each([
    ['waiting for skills', 'full access'],
    ['continuing after a 429', 'full access'],
    ['waiting for skills', 'Plan mode'],
    ['continuing after a 429', 'Plan mode'],
  ] as const)(
    'keeps Codex read-only while %s when the owner switches to %s',
    async (when, choice) => {
      const full = 'agent-full-access'
      const h = await setup(full, { ...own, agentId: 'codex' }, CODEX_MODES)
      const server = new FakeAppServer()
      const limited = Promise.withResolvers<void>()
      const retryDelay = () => {
        limited.resolve()
        return 250
      }
      const command = { command: 'codex', args: ['app-server'], env: {} }
      const codex = new CodexConnection(
        server.transport,
        { traffic: () => {}, account: () => {}, ignored: () => {}, log: () => {} },
        {
          spec: { ...command, shell: false, display: command },
          env: { HOME: dir },
          platform: 'darwin',
          retryDelay,
        },
      )
      await codex.initialize('1.2.3')
      const { sessionId: threadId } = await codex.newSession(repo, {
        providerLaunch: {
          env: {},
          codexThreadConfig: {
            modelProvider: 'kettu_relay',
            model: 'test',
            config: { model_provider: 'kettu_relay', model: 'test' },
          },
        },
      })
      await codex.setConfigOption(threadId, 'mode', full)
      h.connection.register = (_id, target) => void codex.register(threadId, target)
      h.connection.setConfigOption = (_id, option, value) =>
        codex.setConfigOption(threadId, option, value)
      h.connection.prompt = (_id, blocks, sent?: (ref: string) => void, options?: PromptOptions) =>
        codex.prompt(threadId, [{ type: 'text', text: textOf(blocks) }], sent, options)
      const planning = choice === 'Plan mode'
      const send = () =>
        h.sessions.sendFromBot(
          CHAT,
          'Read this',
          {
            sessionId: 'bot-main',
            title: 'Dev',
            report: false,
            bot: { id: 'bot-1', name: 'Dev', level: planning ? 'commands' : 'read' },
          },
          { now: true },
        )
      const choose = () =>
        planning
          ? h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'plan')
          : h.sessions.setConfigOption(CHAT, 'mode', full)
      const { skillLists } = codex as unknown as { skillLists: SkillLists }
      const starts = () => server.sent('turn/start')
      const read = { sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'on-request' }
      const start = (id: string) => server.notify('turn/started', { threadId, turn: turn(id) })
      const finish = (id: string) =>
        server.notify('turn/completed', { threadId, turn: turn(id, 'completed') })
      try {
        if (when === 'waiting for skills') {
          const held = Promise.withResolvers<void>()
          const other = skillLists.startTurn('other', () => held.promise)
          const queued = vi.spyOn(skillLists, 'startTurn')
          try {
            await send()
            await vi.waitFor(() => expect(queued).toHaveBeenCalled())
            expect(starts()).toHaveLength(0)
            await choose()
          } finally {
            held.resolve()
            await other
          }
        } else {
          await send()
          await vi.waitFor(() => expect(starts()).toHaveLength(1))
          expect(starts()[0]).toMatchObject(
            planning ? { sandboxPolicy: { type: 'workspaceWrite' } } : read,
          )
          start('turn-1')
          server.notify('turn/completed', {
            threadId,
            turn: turn('turn-1', 'failed', {
              message: '429 Too Many Requests',
              codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
              additionalDetails: null,
            }),
          })
          await limited.promise
          await choose()
          expect(starts()).toHaveLength(1)
        }
        const count = when === 'waiting for skills' ? 1 : 2
        await vi.waitFor(() => expect(starts()).toHaveLength(count))
        expect(starts().at(-1)).toMatchObject({
          ...read,
          approvalsReviewer: 'user',
          ...(planning && { collaborationMode: { mode: 'plan' } }),
          ...(count === 2 && { input: [] }),
        })
        expect(
          starts().filter(({ input }) => JSON.stringify(input).includes('Read this')),
        ).toHaveLength(1)
        expect(server.sent('turn/steer')).toEqual([])
        if (planning) expect(h.inside.live.get(CHAT)!.routineScope).toBeNull()
        start('turn-' + count)
        if (count === 2) {
          server.notify('item/started', {
            threadId,
            turnId: 'turn-2',
            item: { type: 'agentMessage', id: 'msg-1', text: '' },
          })
        }
        finish('turn-' + count)
        await h.idle()
        expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
        if (planning) await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'default')
        await h.type('Go on')
        await vi.waitFor(() => expect(starts()).toHaveLength(count + 1))
        expect(starts().at(-1)).toMatchObject({
          sandboxPolicy: { type: 'dangerFullAccess' },
          approvalPolicy: 'never',
        })
        start('turn-' + (count + 1))
        finish('turn-' + (count + 1))
        await h.idle()
      } finally {
        server.close()
      }
    },
  )

  it('shows the last choice without widening the open Bot turn', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    await fromBot(h, 'Read this')
    await h.reached('Read this')
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await h.sessions.setConfigOption(CHAT, 'mode', 'acceptEdits')
    expect(h.agent.modes).toEqual([ASK])
    expect((await h.sessions.snapshot(CHAT)).session.config[0]).toMatchObject({
      value: ASK,
      pending: { value: 'acceptEdits', wait: 'turn' },
    })
    h.finish()
    await h.idle()
    await goesOnIn(h, 'acceptEdits')
  })

  it('takes a stricter choice immediately after a wider one during a Bot turn', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    await fromBot(h, 'Read this')
    await h.reached('Read this')
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await h.sessions.setConfigOption(CHAT, 'mode', 'plan')
    expect(h.agent.modes).toEqual([ASK, 'plan'])
    expect((await h.sessions.snapshot(CHAT)).session.config[0]?.pending).toBeUndefined()
    h.finish()
    await h.idle()
    await goesOnIn(h, 'plan')
  })

  it('keeps the latest wider choice made while preparing a Bot turn for the owner', async () => {
    const h = await setup('acceptEdits', own, EVERY_MODE)
    const arrive = hold(h)
    await fromBot(h, 'Read this')
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    const picked = h.sessions.setConfigOption(CHAT, 'mode', FULL)
    arrive()
    await picked
    await h.reached('Read this')
    expect(h.agent.modes).not.toContain(FULL)
    expect(h.modeFor('Read this')).toBe(ASK)
    expect((await h.sessions.snapshot(CHAT)).session.config[0]?.pending?.value).toBe(FULL)
    h.finish()
    await h.idle()
    await goesOnIn(h, FULL)
  })

  it('rechecks a Bot retry after a concurrent mode choice', async () => {
    const h = await setup('acceptEdits', own, EVERY_MODE)
    await fromBot(h, 'Read this')
    await h.reached('Read this')
    const arrive = hold(h)
    const picked = h.sessions.setConfigOption(CHAT, 'mode', 'plan')
    await vi.waitFor(() => expect(h.agent.modes).toContain('plan'))
    h.agent.busy!()
    await settled()
    const before = h.agent.prompts.length
    arrive()
    await picked
    expect(before).toBe(1)
    await vi.waitFor(() => expect(h.agent.prompts).toHaveLength(2))
    expect(h.agent.prompts.map((p) => p.mode)).toEqual([ASK, 'plan'])
    h.finish()
    await h.idle()
    await goesOnIn(h, 'plan')
  })

  it('queues the Bot message again when the last downgrade is refused', async () => {
    const h = await setup('acceptEdits', own, EVERY_MODE)
    vi.spyOn(h.inside.runningTurns, 'give').mockImplementationOnce(async () => {
      await h.sessions.setConfigOption(CHAT, 'mode', FULL)
      // The agent independently reports a wider mode just before dispatch.
      h.agent.mode = FULL
      h.tell()
      h.agent.refuses = [ASK]
    })
    await fromBot(h, 'Check the logs')
    await vi.waitFor(() => expect(h.inside.live.get(CHAT)?.botModeRetry).toBeDefined())
    expect(h.agent.prompts).toEqual([])
    expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(1)
    h.agent.refuses = []
    await h.reached('Check the logs')
    expect(h.agent.prompts.map((p) => p.mode)).toEqual([ASK])
    h.finish()
    await h.idle()
    await goesOnIn(h, FULL)
  })

  it.each(['takes', 'ignores'])(
    'honors stop during Bot preparation when the agent %s the mode',
    async (how) => {
      const h = await setup(FULL, own, EVERY_MODE)
      const arrive = hold(h)
      if (how === 'ignores') h.agent.ignores = [ASK]
      await fromBot(h, 'Read this')
      await vi.waitFor(() => expect(h.agent.modes).toContain(ASK))
      const stopped = await h.sessions.stopFromTool(CHAT)
      arrive()
      await settled()
      expect(h.agent.prompts).toEqual([])
      expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(0)
      expect(stopped.clearedQueue).toBe(1)
      await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
    },
  )

  it('keeps the queued message on disk if shutdown comes before the Bot mode takes effect', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    const arrive = hold(h)
    await fromBot(h, 'Read this')
    await vi.waitFor(() => expect(h.agent.modes).toContain(ASK))
    h.sessions.shutdown()
    await h.sessions.flush()
    const saved = (await sessionsFile(dir, () => {}).load()).sessions.find((r) => r.id === CHAT)
    arrive()
    await settled()
    expect(saved?.pendingInterSession?.map((item) => item.from?.sessionId)).toEqual(['bot-main'])
    expect(h.agent.prompts).toEqual([])
  })

  it('sends the owner in their own mode while a Bot mode change is pending', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    const arrive = hold(h)
    await fromBot(h, 'Read this')
    await vi.waitFor(() => expect(h.agent.modes).toContain(ASK))
    await h.type('My work')
    await settled()
    const early = h.modeFor('My work')
    arrive()
    await h.reached('My work')
    expect(early).toBeUndefined()
    expect(h.modeFor('My work')).toBe(FULL)
    expect(h.agent.mode).toBe(FULL)
    h.finish()
    await h.reached('Read this')
    expect(h.modeFor('Read this')).toBe(ASK)
  })

  it('waits for a pending Antigravity downgrade to take effect before sending', async () => {
    const h = await setup(AGY_FULL, { ...own, agentId: 'antigravity' }, AGY_MODES)
    await h.type('Start the server')
    await h.reached('Start the server')
    await h.sessions.setConfigOption(CHAT, 'mode', ASK)
    expect(h.agent.next).toBe(ASK)
    h.agent.end!()
    h.agent.end = null
    await h.idle()
    h.agent.refuses = [ASK]
    await fromBot(h, 'Read the log')
    await settled()
    expect(h.modeFor('Read the log')).toBeUndefined()
    expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(1)
    h.agent.refuses = []
    await h.reached('Read the log')
    expect(h.modeFor('Read the log')).toBe(ASK)
  })

  it('does not steer through a pending Antigravity downgrade', async () => {
    const h = await setup(AGY_FULL, { ...own, agentId: 'antigravity' }, AGY_MODES)
    await h.type('Start the server')
    await h.reached('Start the server')
    await h.sessions.setConfigOption(CHAT, 'mode', ASK)
    expect(h.agent.next).toBe(ASK)
    const cancel = vi.spyOn(h.sessions, 'cancel').mockResolvedValue(undefined)
    await h.sessions.sendFromBot(
      CHAT,
      'Read the log',
      {
        sessionId: 'bot-main',
        title: 'Dev',
        report: false,
        bot: { id: 'bot-1', name: 'Dev', level: 'read' },
      },
      { now: true },
    )
    expect(h.agent.steered).toEqual([])
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('stays after a restart in the middle of it', async () => {
    const botTurnRestore = { optionId: 'mode', value: FULL, applied: ASK }
    const h = await setup(ASK, { ...own, botTurnRestore }, EVERY_MODE)
    await h.sessions.setConfigOption(CHAT, 'mode', ASK)
    await goesOnIn(h, ASK)
    expect(h.agent.modes).not.toContain(FULL)
  })

  it.each([
    ['the lowered mode', FULL, ASK],
    ['a wider mode', 'acceptEdits', FULL],
  ])('keeps %s chosen through switch_session_agent', async (_what, before, wanted) => {
    const botTurnRestore = { optionId: 'mode', value: before, applied: ASK }
    const h = await setup(ASK, { ...own, botTurnRestore }, EVERY_MODE)
    await h.sessions.switchAgentFromTool(CHAT, { agentId: 'claude-code', mode: wanted })
    await goesOnIn(h, wanted)
    expect(h.inside.live.get(CHAT)!.record.botTurnRestore).toBeUndefined()
  })

  it('still restores the mode when switch_session_agent changes only the model', async () => {
    const botTurnRestore = { optionId: 'mode', value: FULL, applied: ASK }
    const h = await setup(ASK, { ...own, botTurnRestore }, EVERY_MODE)
    h.agent.more = [select('model', 'model', ['m-1', 'm-2'])]
    await h.sessions.switchAgentFromTool(CHAT, {
      agentId: 'claude-code',
      options: { model: 'm-2' },
    })
    expect(h.agent.picked).toContain('m-2')
    expect(h.inside.live.get(CHAT)!.record.botTurnRestore).toEqual(botTurnRestore)
    await goesOnIn(h, FULL)
  })

  it('still restores the mode when switch_session_agent fails', async () => {
    const botTurnRestore = { optionId: 'mode', value: FULL, applied: ASK }
    const h = await setup(ASK, { ...own, botTurnRestore }, EVERY_MODE)
    h.agent.refuses = ['acceptEdits']
    await expect(
      h.sessions.switchAgentFromTool(CHAT, { agentId: 'claude-code', mode: 'acceptEdits' }),
    ).rejects.toThrow()
    expect(h.inside.live.get(CHAT)!.record.botTurnRestore).toEqual(botTurnRestore)
  })

  it('stays once the message is answered', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    await fromBot(h, 'What is new?')
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(ASK)
    await h.sessions.setConfigOption(CHAT, 'mode', ASK)
    h.finish()
    await h.idle()
    await settled()
    await goesOnIn(h, ASK)
  })

  it.each([
    ['claude-code', 'acceptEdits', ASK, EVERY_MODE],
    ['codex', 'agent-full-access', 'read-only', CODEX_MODES],
  ] as const)(
    'waits for %s to take the mode even if it reports success',
    async (agentId, mode, asks, modes) => {
      const h = await setup(mode, { ...own, agentId }, [...modes])
      let tries = 0
      vi.spyOn(h.agent.ignores, 'includes').mockImplementation(
        (value) => value === asks && ++tries <= 20,
      )
      await fromBot(h, 'What is new?')
      await vi.waitFor(() => expect(tries).toBeGreaterThan(0))
      await settled()
      expect(h.agent.prompts).toEqual([])
      expect(h.inside.live.get(CHAT)!.record.botTurnRestore).toBeUndefined()
    },
  )

  it.each([
    ['claude-code', 'acceptEdits', ASK, EVERY_MODE],
    ['codex', 'agent-full-access', 'read-only', CODEX_MODES],
  ] as const)(
    'backs off when %s refuses and delivers the message once',
    async (agentId, mode, asks, modes) => {
      const h = await setup(mode, { ...own, agentId }, [...modes])
      await goesOnIn(h, mode)
      h.finish()
      await h.idle()
      let tries = 0
      // Bound a regression that would otherwise keep retrying without yielding.
      vi.spyOn(h.agent.refuses, 'includes').mockImplementation(
        (value) => value === asks && ++tries <= 4,
      )
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await fromBot(h, 'What is new?')
        for (const [i, delay] of [50, 100, 200, 400].entries()) {
          await vi.advanceTimersByTimeAsync(delay - 1)
          expect(tries).toBe(i + 1)
          expect(h.modeFor('What is new?')).toBeUndefined()
          await vi.advanceTimersByTimeAsync(1)
        }
      } finally {
        vi.useRealTimers()
      }
      await h.reached('What is new?')
      expect(
        h.agent.prompts.filter((p) => p.text.includes('What is new?')).map((p) => p.mode),
      ).toEqual([asks])
      const notices = (await h.sessions.snapshot(CHAT)).entries.filter(
        (entry) =>
          entry.kind === 'notice' && entry.titleTemplate?.key === 'notice.botModeRetry.title',
      )
      expect(notices).toHaveLength(1)
      expect(h.inside.live.get(CHAT)!.botModeRetry).toBeUndefined()
    },
  )

  const fullBot = (h: Host, id: string, text: string, now = false) =>
    h.sessions.sendFromBot(
      CHAT,
      text,
      { sessionId: id + '-main', title: id, report: false, bot: { id, name: id, level: 'full' } },
      { now },
    )

  it('keeps queued Codex Bot messages read-only and in sender order after leaving Plan mode', async () => {
    const server = new FakeAppServer()
    const connection = await openCodex(server)
    const h = await setup(
      'agent-full-access',
      { ...own, agentId: 'codex' },
      CODEX_MODES,
      undefined,
      'full',
      'full',
      connection,
    )
    const starts = () => server.sent('turn/start')
    const finish = (id: string) =>
      server.notify('turn/completed', { threadId: ACP, turn: turn(id, 'completed') })
    try {
      await h.type('My work')
      await vi.waitFor(() => expect(starts()).toHaveLength(1))
      server.notify('turn/started', { threadId: ACP, turn: turn('turn-1') })
      await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'plan')
      await fullBot(h, 'dev', 'First', true)
      await fullBot(h, 'dev', 'Second', true)
      await fullBot(h, 'other', 'Independent', true)
      expect(h.sessions.pendingInterSessionOf(CHAT).map(({ from }) => from?.sessionId)).toEqual([
        'other-main',
        'dev-main',
        'dev-main',
      ])
      await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'default')
      finish('turn-1')
      for (const [i, text] of ['Independent', 'First', 'Second'].entries()) {
        await vi.waitFor(() => expect(starts()).toHaveLength(i + 2))
        expect(starts()[i + 1]).toMatchObject({
          sandboxPolicy: { type: 'readOnly', networkAccess: false },
          approvalsReviewer: 'user',
          collaborationMode: { mode: 'default' },
        })
        expect(JSON.stringify(starts()[i + 1]!.input)).toContain(text)
        finish('turn-' + (i + 2))
      }
      await h.idle()
      expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
      expect(starts()).toHaveLength(4)
      expect(server.sent('turn/steer')).toEqual([])
      expect(server.sent('turn/interrupt')).toEqual([])
    } finally {
      server.close()
    }
  })

  it('keeps urgent Bot messages in order while saving the first Codex turn', async () => {
    const h = await setup('agent-full-access', { ...own, agentId: 'codex' }, CODEX_MODES)
    h.agent.more = [select('collaboration_mode', 'other', ['default', 'plan'])]
    await h.type('My work')
    await h.reached('My work')
    await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'plan')
    h.finish()
    await h.idle()

    const saved = Promise.withResolvers<void>()
    const give = vi.spyOn(h.inside.runningTurns, 'give').mockReturnValueOnce(saved.promise)
    try {
      await fullBot(h, 'dev', 'First', true)
      await vi.waitFor(() => expect(give).toHaveBeenCalledOnce())
      expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
      expect(h.inside.live.get(CHAT)!.turn).toMatchObject({
        openedWith: { from: { bot: { id: 'dev', level: 'read' } } },
        promptDispatched: false,
      })
      const second = await fullBot(h, 'dev', 'Second', true)
      expect(second.delivered).toBe('queued')
      const pending = h.sessions.pendingInterSessionOf(CHAT)
      expect(pending.map((p) => p.from?.bot?.level)).toEqual(['read'])
    } finally {
      saved.resolve()
    }
    await h.reached('First')
    h.finish()
    await h.reached('Second')
    h.finish()
    await h.idle()
    expect(h.agent.prompts.slice(1)).toEqual([
      { text: 'First', mode: 'read-only' },
      { text: 'Second', mode: 'read-only' },
    ])
    expect(h.agent.steered).toEqual([])
    expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
  })

  it('retains the Codex Plan limit when a Bot mode retry outlasts planning', async () => {
    const full = 'agent-full-access'
    const h = await setup(full, { ...own, agentId: 'codex' }, CODEX_MODES)
    h.agent.more = [select('collaboration_mode', 'other', ['default', 'plan'])]
    h.inside.timings.botModeRetryMs = 30_000
    await h.type('My work')
    await h.reached('My work')
    await fullBot(h, 'dev', 'Review')
    await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'plan')
    h.agent.refuses = ['read-only']
    h.finish()
    await vi.waitFor(() => expect(h.inside.live.get(CHAT)?.botModeRetry).toBeDefined())
    await h.sessions.setConfigOption(CHAT, 'collaboration_mode', 'default')
    h.agent.refuses = []
    await h.sessions.setConfigOption(CHAT, 'mode', full)
    await h.reached('Review')
    expect(h.modeFor('Review')).toBe('read-only')
    expect(h.sessions.pendingInterSessionOf(CHAT)).toEqual([])
    h.finish()
    await h.idle()
    await goesOnIn(h, full)
  })

  it('delivers independent messages during a mode retry and keeps the sender in order', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    h.inside.timings.botModeRetryMs = 30_000
    h.agent.refuses = [ASK]
    await fromBot(h, 'First')
    const live = h.inside.live.get(CHAT)!
    await vi.waitFor(() => expect(live.interSessionTimer).toBeTruthy())
    const retry = live.interSessionTimer
    await fullBot(h, 'bot-1', 'Second')
    await fullBot(h, 'other', 'Independent')
    await h.reached('Independent')
    expect(h.agent.prompts.map((p) => p.mode)).toEqual([FULL])
    h.finish()
    await h.idle()
    await h.report('Child result', { ended: { agent: 'Child', stopReason: 'end_turn' } })
    await h.reached('Child result')
    expect(h.modeFor('Child result')).toBe(FULL)
    expect(h.modeFor('Second')).toBeUndefined()
    expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(2)
    expect(live.interSessionTimer).toBe(retry)
    expect(live.botModeRetry?.failures).toBe(1)
    h.finish()
    await h.idle()
    h.agent.refuses = []
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await h.reached('First')
    expect(h.modeFor('First')).toBe(ASK)
    expect(h.modeFor('Second')).toBeUndefined()
    h.finish()
    await h.reached('Second')
    expect(h.modeFor('Second')).toBe(FULL)
  })

  it.each([false, true])(
    'keeps an urgent message behind its sender during mode preparation (retry: %s)',
    async (retry) => {
      const h = await setup(FULL, own, EVERY_MODE)
      await goesOnIn(h, FULL)
      h.finish()
      await h.idle()
      const arrive = hold(h)
      if (retry) vi.spyOn(h.agent.refuses, 'includes').mockReturnValueOnce(true)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await fromBot(h, 'First')
        await vi.advanceTimersByTimeAsync(retry ? h.inside.timings.botModeRetryMs : 0)
        expect(h.agent.modes).toContain(ASK)
        await fullBot(h, 'bot-1', 'Urgent', true)
        expect(h.sessions.pendingInterSessionOf(CHAT).map((p) => p.from?.bot?.level)).toEqual([
          'read',
          'full',
        ])
      } finally {
        vi.useRealTimers()
        arrive()
      }
      await h.reached('First')
      expect(h.modeFor('Urgent')).toBeUndefined()
      h.finish()
      await h.reached('Urgent')
      expect(h.modeFor('Urgent')).toBe(FULL)
    },
  )

  it('keeps an urgent message from overtaking its own mode retry', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    h.inside.timings.botModeRetryMs = 30_000
    h.agent.refuses = [ASK]
    await fromBot(h, 'First')
    await vi.waitFor(() => expect(h.inside.live.get(CHAT)?.botModeRetry).toBeDefined())
    await fullBot(h, 'bot-1', 'Urgent', true)
    await settled()
    expect(h.agent.prompts).toEqual([])
    expect(h.sessions.pendingInterSessionOf(CHAT).map((p) => p.from?.bot?.level)).toEqual([
      'read',
      'full',
    ])
  })

  it.each([false, true])(
    'batches child reports during a Bot retry (owner running: %s)',
    async (running) => {
      const h = await setup(FULL, own, EVERY_MODE)
      h.inside.timings.botModeRetryMs = 30_000
      h.agent.refuses = [ASK]
      await fromBot(h, 'First')
      const live = h.inside.live.get(CHAT)!
      await vi.waitFor(() => expect(live.botModeRetry).toBeDefined())
      const retry = live.interSessionTimer
      if (running) await goesOnIn(h, FULL)
      const report = (text: string) =>
        h.sessions.queue(CHAT, [{ type: 'text', text }], undefined, undefined, undefined, {
          kettu: true,
          from: {
            sessionId: text,
            title: text,
            ended: { agent: 'Child', stopReason: 'end_turn' },
          },
        })
      await report('Result A')
      await report('Result B')
      if (running) h.finish()
      await h.reached('Result A')
      expect(h.agent.prompts.at(-1)?.text).toContain('Result B')
      expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(1)
      expect(live.interSessionTimer).toBe(retry)
      expect(live.botModeRetry?.failures).toBe(1)
    },
  )

  it('drains a report queued during a failed downgrade', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    h.inside.timings.botModeRetryMs = 30_000
    const arrive = hold(h)
    h.agent.ignores = [ASK]
    await fromBot(h, 'First')
    await vi.waitFor(() => expect(h.agent.modes).toContain(ASK))
    await h.report('Child result', { ended: { agent: 'Child', stopReason: 'end_turn' } })
    arrive()
    await h.reached('Child result')
    expect(h.modeFor('First')).toBeUndefined()
    expect(h.sessions.pendingInterSessionOf(CHAT)).toHaveLength(1)
    expect(h.agent.modes).toEqual([ASK])
  })

  it('leaves the owner free to write and retries when they change mode', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    h.inside.timings.botModeRetryMs = 30_000
    vi.spyOn(h.agent.refuses, 'includes').mockReturnValueOnce(true)
    await fromBot(h, 'What is new?')
    const live = h.inside.live.get(CHAT)!
    await vi.waitFor(() => expect(live.interSessionTimer).toBeTruthy())
    await goesOnIn(h, FULL)
    h.finish()
    await h.idle()
    expect(h.modeFor('What is new?')).toBeUndefined()
    await h.sessions.setConfigOption(CHAT, 'mode', 'plan')
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe('plan')
    expect(live.interSessionTimer).toBeNull()
    expect(live.botModeRetry).toBeUndefined()
  })

  it('retries the queued message after releasing the idle agent', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    h.inside.timings.botModeRetryMs = 30_000
    vi.spyOn(h.agent.refuses, 'includes').mockReturnValueOnce(true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await fromBot(h, 'What is new?')
      const live = h.inside.live.get(CHAT)!
      await vi.waitFor(() => expect(live.interSessionTimer).toBeTruthy())
      expect(live.connection).toBeTruthy()
      h.inside.release(live, 'over limit')
      await h.inside.releasing.get(CHAT)
      expect(live.connection).toBeNull()
      expect(live.interSessionTimer).toBeTruthy()
      await vi.advanceTimersByTimeAsync(30_000)
    } finally {
      vi.useRealTimers()
    }
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(ASK)
  })

  it.each(['shutdown', 'stop'])('cancels the next attempt on %s', async (action) => {
    const h = await setup(FULL, own, EVERY_MODE)
    let tries = 0
    vi.spyOn(h.agent.refuses, 'includes').mockImplementation(
      (value) => value === ASK && ++tries <= 20,
    )
    await fromBot(h, 'What is new?')
    const live = h.inside.live.get(CHAT)!
    await vi.waitFor(() => expect(live.interSessionTimer).toBeTruthy())
    expect(h.inside.holdReason(live)).toBeNull()
    if (action === 'shutdown') h.sessions.shutdown()
    else expect((await h.sessions.stopFromTool(CHAT)).clearedQueue).toBe(1)
    expect(live.interSessionTimer).toBeNull()
    expect(live.botModeRetry).toBeUndefined()
  })

  it.each([
    ['a wider mode', FULL, ASK],
    ['a stricter mode', 'plan', 'plan'],
  ])('respects %s picked while the agent takes the Bot mode', async (_what, wanted, sent) => {
    const h = await setup('acceptEdits', own, EVERY_MODE)
    await h.type('Build it')
    await h.reached('Build it')
    h.finish()
    await h.idle()
    const lower = hold(h)
    await fromBot(h, 'What is new?')
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    const picked = h.sessions.setConfigOption(CHAT, 'mode', wanted)
    lower()
    if (wanted === 'plan') {
      const arrive = hold(h)
      await vi.waitFor(() => expect(h.agent.modes).toContain(wanted))
      expect(h.modeFor('What is new?')).toBeUndefined()
      arrive()
    }
    await picked
    await h.reached('What is new?')
    if (wanted === FULL) expect(h.agent.modes).toEqual([ASK])
    expect(h.modeFor('What is new?')).toBe(sent)
    h.finish()
    await h.idle()
    await settled()
    await goesOnIn(h, wanted)
  })

  it('restores the earlier choice when the overlapping mode change fails', async () => {
    const h = await setup('acceptEdits', own, EVERY_MODE)
    const lower = hold(h)
    await fromBot(h, 'What is new?')
    await vi.waitFor(() => expect(h.agent.modes).toEqual([ASK]))
    h.agent.refuses = ['plan']
    const picked = h.sessions.setConfigOption(CHAT, 'mode', 'plan')
    lower()
    await expect(picked).rejects.toThrow()
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(ASK)
    h.finish()
    await h.idle()
    await goesOnIn(h, 'acceptEdits')
  })

  it('is what comes back when the message came in as the agent took it', async () => {
    const h = await setup(FULL, own, EVERY_MODE)
    await h.type('Build it')
    await h.reached('Build it')
    h.finish()
    await h.idle()
    const arrive = hold(h)
    const picked = h.sessions.setConfigOption(CHAT, 'mode', 'acceptEdits')
    await vi.waitFor(() => expect(h.agent.modes).toEqual(['acceptEdits']))
    await fromBot(h, 'What is new?')
    await settled()
    arrive()
    await picked
    await h.reached('What is new?')
    expect(h.modeFor('What is new?')).toBe(ASK)
    h.finish()
    await h.idle()
    await settled()
    await goesOnIn(h, 'acceptEdits')
  })
})

describe('a mode a stopped turn left lowered', () => {
  /** The owner's turn waits for an answer in a session whose own mode is still to come back. */
  const lowered = async () => {
    const h = await setup(ASK)
    await h.type('Build it')
    await h.reached('Build it')
    const asked = h.ask('read')
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    const { record } = h.inside.live.get(CHAT)!
    delete record.botModeChosen
    record.botTurnRestore = { optionId: 'mode', value: FULL, applied: ASK }
    return { ...h, asked, record }
  }

  it('does not come back for a channel message', async () => {
    const h = await lowered()
    await h.hear('Ship it', 'ask')
    await settled()
    expect(h.asked.told).toBeNull()
    expect(h.agent.modes).toEqual([])
    expect(h.record.botTurnRestore).toMatchObject({ value: FULL })
    expect(h.record.botModeChosen).toBeUndefined()
  })

  it('is never widened on the way to a channel message after a restart', async () => {
    const h = await setup(ASK, {
      turnLevel: 'read',
      botTurnRestore: { optionId: 'mode', value: FULL, applied: ASK },
    })
    await h.hear('Ship it', 'ask')
    await h.reached('Ship it')
    expect(h.modeFor('Ship it')).toBe(ASK)
    expect(h.agent.modes).not.toContain(FULL)
    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
  })

  it("comes back for the owner's message, as no choice and no answer of theirs", async () => {
    const h = await lowered()
    await h.type('And then ship it')
    await settled()
    expect(h.asked.told).toBeNull()
    expect(h.agent.mode).toBe(FULL)
    expect(h.record.botTurnRestore).toBeUndefined()
    expect(h.record.botModeChosen).toBeUndefined()
  })
})

describe('what only a message of the owner does', () => {
  it('leaves a session whose worktree is gone as it is for a channel message', async () => {
    const at = { path: path.join(dir, 'gone'), branch: 'b', base: 'main', baseOid: 'a'.repeat(40) }
    const h = await setup(FULL, { worktree: { ...at, removed: 'branch' } })
    await expect(h.hear('Ship it', 'act')).rejects.toMatchObject({ data: { worktreeGone: true } })
  })

  it('keeps a turn that ends as read so for a channel message', async () => {
    const h = await setup()
    await h.type('Build it')
    await h.reached('Build it')
    const turn = h.inside.live.get(CHAT)!.turn!
    turn.markReadOnEnd = true
    await h.hear('Ship it', 'ask')
    expect(turn.markReadOnEnd).toBe(true)
    await h.type('Thanks')
    expect(turn.markReadOnEnd).toBe(false)
  })
})

describe('an outside message joining a Bot work turn of the owner', () => {
  const workOver = (over: Partial<SessionRecord> = {}): Partial<SessionRecord> => ({
    origin: 'bot_work',
    bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
    botWorkPermission: { level: 'write' },
    ...over,
  })
  const outsideFrom = (over: Partial<FromSession> = {}): FromSession => ({
    sessionId: 'ext',
    title: 'Ext',
    report: false,
    outside: true,
    ceiling: 'write',
    ...over,
  })

  /** The same by who may act, or only ask, in a channel that goes to `level`. */
  const askedBy = (access: BotTurnAccess, level: BotGrantLevel) =>
    outsideFrom({
      access,
      ceiling: level,
      role: 'member',
      bot: { id: 'bot-1', name: 'Dev', level },
    })

  it('clears the read gate when a Bot elevates its work to Kimi auto', async () => {
    const over = workOver({
      agentId: 'kimi',
      botModeChosen: undefined,
      botWorkPermission: { level: 'read', requestedMode: ASK },
      botWorkScope: { level: 'read', web: false },
      permissionPolicy: { source: 'explicit', level: 'ask' },
    })
    const h = await setup(ASK, over, [ASK, 'auto', 'yolo'])
    await h.sessions.switchAgentFromTool(CHAT, { agentId: 'kimi', mode: 'auto' })
    expect(h.agent.mode).toBe('auto')
    expect(h.sessions.toolPermission(CHAT)).toMatchObject({ level: 'read', requestedMode: ASK })

    expect(await h.sessions.lowerBotWork(CHAT, 'full')).toBe(true)
    const permission = h.sessions.toolPermission(CHAT)
    expect(permission?.level).toBe('full')
    expect(permission?.requestedMode).toBeUndefined()
  })

  it.each([
    [ASK, 'act', 'full', ASK],
    [ASK, 'act', 'commands', ASK],
    ['plan', 'act', 'full', 'plan'],
    ['acceptEdits', 'act', 'full', 'acceptEdits'],
    ['acceptEdits', 'act', 'write', 'acceptEdits'],
    ['auto', 'act', 'commands', 'auto'],
    ['acceptEdits', 'ask', 'full', ASK],
    ['auto', 'ask', 'commands', ASK],
  ] as const)(
    'starts a turn in idle %s work that goes no further for one who may %s up to %s',
    async (own, access, level, during) => {
      const h = await setup(own, workOver({ botWorkPermission: undefined }), EVERY_MODE)
      await h.sessions.sendFromTool(CHAT, 'Go on', askedBy(access, level), false)
      await h.reached('Go on')
      expect(h.modeFor('Go on')).toBe(during)
      const file = path.join(repo, '.claude/settings.json')
      const asked = [
        h.ask('execute', 'npm test'),
        h.ask('edit', JSON.stringify({ file_path: file }), file),
        ...(own === 'auto' ? [] : [h.ask('fetch', 'https://example.com')]),
      ]
      await settled()
      expect(asked.map(({ told }) => told)).toEqual(asked.map(() => null))
      asked.forEach(({ stop }) => stop())
      h.finish()
      await h.idle()
      await vi.waitFor(() => expect(h.agent.mode).toBe(own))
      expect(h.sessions.turnLevel(CHAT)).toBeNull()
    },
  )

  it('takes who may act in work of an agent that cannot be held to reading', async () => {
    const over = workOver({ agentId: 'opencode', botWorkPermission: { level: 'read' } })
    const h = await setup(ASK, over, [ASK, 'plan', 'full-access'])
    await h.sessions.sendFromTool(CHAT, 'Go on', askedBy('act', 'full'), false)
    await h.reached('Go on')
    expect(h.modeFor('Go on')).toBe(ASK)
    const asked = h.ask('execute', 'npm test')
    await settled()
    expect(asked.told).toBeNull()
    asked.stop()
    h.finish()
    await h.idle()
    const more = h.sessions.sendFromTool(CHAT, 'What is new?', askedBy('ask', 'full'), false)
    await expect(more).rejects.toMatchObject({ data: { reason: 'no_mode' } })
  })

  it.each([
    ['a mode the owner picked there', true, null],
    ['its level where they picked none', undefined, { optionId: 'once' }],
  ] as const)("holds a group's work to %s", async (_what, botModeChosen, told) => {
    const given = { botModeChosen, botWorkPermission: { level: 'commands' as const } }
    const h = await setup(ASK, workOver(given), EVERY_MODE, () => 'commands')
    await h.sessions.sendFromTool(CHAT, 'Go on', askedBy('act', 'commands'), false)
    await h.reached('Go on')
    const asked = h.ask('execute', 'npm test')
    await settled()
    expect(asked.told).toEqual(told)
  })

  it("leaves the owner's prompt to go out in work that cannot be held to reading", async () => {
    const over = workOver({ agentId: 'opencode', botWorkPermission: { level: 'read' } })
    const h = await setup(ASK, over, [ASK, 'plan', 'full-access'])
    const { outsideTurns } = h.sessions as unknown as {
      outsideTurns: {
        join(live: unknown, prompt: LevelPrompt): Promise<boolean>
        apply(live: unknown): Promise<unknown>
      }
    }
    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT)!
    expect(await outsideTurns.join(live, { from: askedBy('act', 'full') })).toBe(true)
    expect(live.outsideTurn).toMatchObject({ level: 'read', asOwn: true })
    expect(await outsideTurns.apply(live)).toBeNull()
  })

  it('opens an outside turn on steer, defers widening, and cleans up after the turn', async () => {
    const h = await setup('acceptEdits', workOver())
    const turns = (
      h.sessions as unknown as {
        outsideTurns: {
          isHeld(l: unknown): boolean
          capRank(l: unknown, rank: number | null): number | null
        }
      }
    ).outsideTurns

    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT) as unknown as {
      record: SessionRecord
      outsideTurn: { level: BotGrantLevel } | null
    }
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(h.agent.modes).toEqual([])

    const res = await h.sessions.sendFromTool(CHAT, 'Outside follow-up', outsideFrom(), true)
    expect(res).toEqual({ delivered: 'steered' })
    // Mode stays as-is without an extra setConfigOption call.
    expect(h.agent.modes).toEqual([])
    expect(h.sessions.turnLevel(CHAT)).toBe('write')
    expect(live.record.turnLevel).toBe('write')
    expect(live.outsideTurn?.level).toBe('write')
    expect(turns.isHeld(live)).toBe(true)
    expect(turns.capRank(live, 4)).toBe(2)

    // Widening to Full access is deferred until the joined turn ends, and pending requests still ask.
    const asked = h.ask()
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    await settled()
    expect(h.agent.mode).toBe('acceptEdits')
    expect(h.agent.modes).toEqual([])
    expect(asked.told).toBeNull()
    const pendingBeforeEnd = (await h.sessions.snapshot(CHAT)).session.config[0]?.pending
    expect(pendingBeforeEnd).toEqual({ value: FULL, wait: 'turn' })

    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe(FULL))
    expect((await h.sessions.snapshot(CHAT)).session.config[0]?.pending).toBeUndefined()
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.outsideTurn).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
  })

  const joinedIn = async (own: string, level: BotGrantLevel) => {
    const h = await setup(own, workOver({ botWorkPermission: { level } }), EVERY_MODE)
    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT)!
    const before = live.routineScope
    const from = outsideFrom({ ceiling: level })
    expect(await h.sessions.sendFromTool(CHAT, 'Outside follow-up', from, true)).toEqual({
      delivered: 'steered',
    })
    return { h, live, before }
  }

  it.each([
    ['auto', 'commands', 'execute', 'make deploy'],
    ['acceptEdits', 'write', 'edit', '.claude/settings.json'],
  ] as const)('leaves what the agent asks in %s to the owner', async (own, level, kind, what) => {
    const { h, live, before } = await joinedIn(own, level)
    expect(before).toBeNull()
    expect(live.routineScope).toBeNull()
    const file = kind === 'edit' ? path.join(repo, what) : undefined
    const asked = h.ask(kind, file ? JSON.stringify({ file_path: file }) : what, file)
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    await settled()
    expect(asked.told).toBeNull()

    // The next thing the owner says runs as it did before the message.
    h.finish()
    await h.idle()
    await h.type('Go on')
    await h.reached('Go on')
    expect(h.modeFor('Go on')).toBe(own)
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.routineScope).toBe(before)
  })

  it.each([
    ['takes none', async () => 'promptRequired' as const],
    ['fails', () => Promise.reject(new Error('the turn is over'))],
  ])("leaves the turn the owner's when the agent %s", async (_what, steer) => {
    const h = await setup(
      'auto',
      workOver({ botWorkPermission: { level: 'commands' } }),
      EVERY_MODE,
    )
    await h.type('Start my work')
    await h.reached('Start my work')
    h.agent.steers = steer
    const live = h.inside.live.get(CHAT)! as unknown as {
      record: SessionRecord
      outsideTurn: unknown
    }
    const from = outsideFrom({ ceiling: 'commands', role: 'member' })
    await h.sessions.sendFromTool(CHAT, 'Outside follow-up', from, true).catch(() => {})
    await settled()
    expect(h.agent.steered).toEqual([])
    expect(live.outsideTurn).toBeNull()
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
    expect(live.record.turnRole).toBeUndefined()
  })

  it.each([
    ['at once', async () => {}],
    ['one after the other', settled],
  ])("leaves the turn the owner's when two messages sent %s fail", async (_when, between) => {
    const over = workOver({ botWorkPermission: { level: 'commands' } })
    const h = await setup('auto', over, EVERY_MODE)
    await h.type('Start my work')
    await h.reached('Start my work')
    const answers: { none: () => void; fail: () => void }[] = []
    h.agent.steers = () =>
      new Promise((resolve, reject) =>
        answers.push({
          none: () => resolve('promptRequired'),
          fail: () => reject(new Error('the turn is over')),
        }),
      )
    const sent = ['One', 'Two'].map(async (text, index) => {
      if (index > 0) await between()
      const from = outsideFrom({ ceiling: 'commands' })
      const { itemId } = await h.sessions.queue(
        CHAT,
        [{ type: 'text', text }],
        undefined,
        undefined,
        undefined,
        { from },
      )
      await h.sessions.steer(CHAT, itemId!)
    })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[0]!.none()
    await settled()
    expect(h.sessions.turnLevel(CHAT)).toBe('commands')
    answers[1]!.fail()
    await Promise.allSettled(sent)
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(h.inside.live.get(CHAT)!.outsideTurn).toBeNull()
  })

  it('leaves a turn theirs that another of their messages joined as well', async () => {
    const { h, live } = await joinedIn('auto', 'commands')
    const { outsideTurns: turns } = h.sessions as unknown as {
      outsideTurns: {
        join(l: unknown, prompt: LevelPrompt): Promise<boolean>
        unjoin(l: unknown, prompt: LevelPrompt): void
      }
    }
    const another = { from: outsideFrom({ ceiling: 'commands' }) }
    expect(await turns.join(live, another)).toBe(true)
    turns.unjoin(live, another)
    expect(h.sessions.turnLevel(CHAT)).toBe('commands')
  })

  it.each(['plan', ASK])('takes a stricter mode the owner picks at once: %s', async (stricter) => {
    const { h, live } = await joinedIn('auto', 'commands')
    await h.sessions.setConfigOption(CHAT, 'mode', stricter)
    expect(h.agent.mode).toBe(stricter)
    expect(live.routineScope).toBeNull()
    h.finish()
    await h.idle()
    await settled()
    expect(h.agent.mode).toBe(stricter)
  })

  it('can be lowered mid-turn and restores cleanly when the turn ends', async () => {
    let cap: BotGrantLevel = 'write'
    const h = await setup('acceptEdits', workOver(), undefined, () => cap)
    const turns = (h.sessions as unknown as { outsideTurns: { lower(l: unknown): Promise<void> } })
      .outsideTurns

    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT) as unknown as {
      record: SessionRecord
      outsideTurn: { level: BotGrantLevel } | null
    }
    const res = await h.sessions.sendFromTool(CHAT, 'Outside follow-up', outsideFrom(), true)
    expect(res).toEqual({ delivered: 'steered' })
    expect(h.agent.modes).toEqual([])

    cap = 'read'
    await turns.lower(live)
    expect(h.agent.mode).toBe(ASK)
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    expect(live.record.turnLevel).toBe('read')

    h.finish()
    await h.idle()
    await vi.waitFor(() => expect(h.agent.mode).toBe('acceptEdits'))
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.outsideTurn).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
  })

  it('waits for helpers started during the joined turn before applying a wider mode', async () => {
    const h = await setup('acceptEdits', workOver())
    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT) as unknown as {
      record: SessionRecord
      outsideTurn: { level: BotGrantLevel } | null
    }
    const res = await h.sessions.sendFromTool(CHAT, 'Outside follow-up', outsideFrom(), true)
    expect(res).toEqual({ delivered: 'steered' })
    const endHelper = h.helper('helper-after-outside')
    await h.sessions.setConfigOption(CHAT, 'mode', FULL)
    h.finish()
    await h.idle()
    await h.type('Owner follow-up')
    await settled()
    expect(h.agent.mode).toBe('acceptEdits')
    expect(h.modeFor('Owner follow-up')).toBeUndefined()

    endHelper()
    await h.reached('Owner follow-up')
    expect(h.modeFor('Owner follow-up')).toBe(FULL)
    expect(live.outsideTurn).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
    h.finish()
    await h.idle()
  })

  it('caps joined turn at ask-every-step level so edits ask, then restores', async () => {
    const h = await setup(ASK, {
      origin: 'bot_work',
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
      botModeChosen: true,
    })
    await h.type('Start my work')
    await h.reached('Start my work')
    const live = h.inside.live.get(CHAT) as unknown as {
      record: SessionRecord
      outsideTurn: { level: BotGrantLevel } | null
      routineScope: unknown
    }
    expect(live.routineScope).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
    expect(live.record.turnRole).toBeUndefined()

    const from = outsideFrom({ ceiling: 'write', role: 'member' })
    const res = await h.sessions.sendFromTool(CHAT, 'Outside edit-capped note', from, true)
    expect(res).toEqual({ delivered: 'steered' })
    expect(h.sessions.turnLevel(CHAT)).toBe('read')
    expect(live.outsideTurn?.level).toBe('read')
    expect(live.record.turnLevel).toBe('read')
    expect(live.record.turnRole).toBe('member')

    // Edit permission must still ask the user rather than being auto-allowed by the wider ceiling.
    const asked = h.ask('edit')
    await vi.waitFor(() => expect(h.sessions.summary(CHAT).status).toBe('awaiting_permission'))
    await settled()
    expect(asked.told).toBeNull()

    h.finish()
    await h.idle()
    expect(h.agent.mode).toBe(ASK)
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.outsideTurn).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
    expect(live.record.turnRole).toBeUndefined()
    expect(live.routineScope).toBeNull()
  })

  it('caps joined turn at commands when a full-ceiling outside message joins', async () => {
    const h = await setup('auto', workOver({ botWorkPermission: { level: 'commands' } }), [
      'plan',
      ASK,
      'acceptEdits',
      'auto',
      FULL,
    ])
    const turns = (
      h.sessions as unknown as {
        outsideTurns: { isHeld(l: unknown): boolean }
      }
    ).outsideTurns

    await h.type('Start commands work')
    await h.reached('Start commands work')
    const live = h.inside.live.get(CHAT) as unknown as {
      record: SessionRecord
      outsideTurn: { level: BotGrantLevel } | null
    }

    const from = outsideFrom({ ceiling: 'full' })
    const res = await h.sessions.sendFromTool(CHAT, 'Outside full-capped note', from, true)
    expect(res).toEqual({ delivered: 'steered' })
    expect(h.sessions.turnLevel(CHAT)).toBe('commands')
    expect(live.outsideTurn?.level).toBe('commands')
    expect(live.record.turnLevel).toBe('commands')
    expect(turns.isHeld(live)).toBe(true)

    h.finish()
    await h.idle()
    expect(h.sessions.turnLevel(CHAT)).toBeNull()
    expect(live.outsideTurn).toBeNull()
    expect(live.record.turnLevel).toBeUndefined()
  })
})
