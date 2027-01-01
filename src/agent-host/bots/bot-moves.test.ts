// Moving a Bot between two computers, each with its own data folder, sessions and Bots: its chats
// stay on the computer it leaves, whatever cuts the move short, and are its own again once it is
// back (#9642).

import { execFileSync } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { botDeliveryCanAct } from '@shared/bot-delivery'
import {
  botChats,
  DEFAULT_BOT_LIMITS,
  type BotChat,
  type BotMoveBundle,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRequest,
} from '@shared/bots'
import type { HostSyncBotPersonaItem } from '@shared/config-sync-bridge'
import type { Platform } from '@shared/platform'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { BotManager } from './manager'
import { BotWorkUserSends } from './user-send'
import type { BotSessionBridge } from './manager-deps'
import { BOT_ID_RE, BotStorage, isSafeMovePath, validateMoveFiles, writeMoveFiles } from './storage'
import { isValidBotMemoryId } from '../memory/builtin-driver'
import { botMoveBundle } from '../validate/bots'

// Simulate a capable recipient for transfer tests. Real reported versions use the shared gate.
vi.mock('@shared/bot-move', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/bot-move')>()
  return {
    ...actual,
    hostSupportsVerifiedBotMove: (version?: string | null) =>
      version === '999.0.0-test' || actual.hostSupportsVerifiedBotMove(version),
  }
})

const BOT = 'bot-moving01'
const KEPT = ['chat-main', 'chat-old', 'chat-topic']

const settings = (): HostSettings =>
  ({
    ...DEFAULT_SETTINGS,
    locale: 'en',
    initialSetupDone: true,
    agents: {},
    addedAgents: [],
    disabledAgents: [],
    startModes: {},
    bots: { maxConcurrent: 6, allowAgentHandoff: true },
    defaultAgent: 'claude-code',
  }) as unknown as HostSettings

const agent = {
  id: 'claude-code',
  name: 'Claude Code',
  harnessId: 'claude-code',
  harnessName: 'Claude Code',
  isDefault: true,
  hidden: false,
  disabled: false,
  state: 'ready',
  signIn: 'signed-in',
  authMethods: [],
  limits: [],
  progress: [],
  installMethods: [],
  kettuServer: { runs: true, active: true },
  capabilities: { prompt: null, mcpHttp: true },
} as unknown as AgentStatus

interface Computer {
  name: string
  dir: string
  sessions: SessionManager
  bots: BotManager
  logs: Array<{ level: string; message: string }>
}

let root: string
let running: Computer[]
/** What the network between the two computers does with a move. */
let homeCheck: BotRemoteAnswer | undefined
let deliver: (bundle: BotMoveBundle) => Promise<BotRemoteAnswer>
/** Runs in place of clearing the chats' sessions away on the computer the Bot leaves. */
let cut: ((keep: () => Promise<unknown>) => Promise<never>) | null

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kettu-bot-moves-'))
  running = []
  cut = null
  homeCheck = undefined
})

afterEach(async () => {
  for (const computer of running.splice(0)) await quit(computer)
  await rm(root, { recursive: true, force: true })
})

async function quit(computer: Computer): Promise<void> {
  running = running.filter((item) => item !== computer)
  await computer.bots.dispose()
  computer.sessions.shutdown()
  await computer.sessions.flush()
}

/** Starts Kettu on a computer, over whatever its folder holds. */
async function start(
  name: string,
  other: string,
  options?: { platform?: Platform; otherPlatform?: Platform; otherVersion?: string },
): Promise<Computer> {
  const platform = options?.platform ?? 'darwin'
  const dir = path.join(root, name)
  await mkdir(dir, { recursive: true })
  const ref: { bots: BotManager | null } = { bots: null }
  const sessions = new SessionManager({
    platform,
    agents: {
      hooks: null,
      has: () => true,
      isDisabled: () => false,
      name: () => 'Claude Code',
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: { prompt: {} }, limits: [] }),
      runtime: () => null,
      context: () => false,
      contextEstimates: () => false,
      usesRouter: () => false,
      ensureReady: async () => {
        throw new Error('No agent runs here')
      },
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => undefined,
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
    events: new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents,
    settings: () => ({ startModes: {} }) as never,
    restoreBotChat: (id) => ref.bots?.restoreChatBySession(id) ?? Promise.resolve(false),
    onBotChatArchived: (id) => ref.bots?.syncChatArchivedFromSession(id) ?? Promise.resolve(false),
  })
  await sessions.load()
  const bridge: Partial<BotSessionBridge> = {
    botMainSessions: (botId) => sessions.botMainSessions(botId),
    countBotMainSessions: (id) => sessions.countBotMainSessions(id),
    chatSessionState: (id, botId) => sessions.botChatState(id, botId),
    hasActiveMainSession: (id, botId) => sessions.botChatState(id, botId) === 'active',
    restoreBotChat: (id) => sessions.restoreBotChat(id),
    isBotMainNonEmpty: (id) => sessions.isBotMainNonEmpty(id),
    sessionTitle: (id) => (sessions.has(id) ? sessions.summary(id).title : null),
    botRefOf: (id) => sessions.botRefOf(id),
    readLatestReply: async () => null,
    archiveSession: (id) => sessions.archive(id, true),
    deleteSession: (id) => sessions.delete(id),
    deleteBotSessions: (id) => sessions.deleteBotSessions(id),
    releaseBotSessions: (id, space) => sessions.releaseBotSessions(id, space),
    rebindBotSessionsHome: async (botId, hostId, leaving) => {
      const keep = () => sessions.rebindBotSessionsHome(botId, hostId, leaving)
      return cut ? cut(keep) : keep()
    },
    movedChats: () => sessions.movedChats,
    syncBotIdentity: (id, identity) => void sessions.syncBotIdentity(id, identity),
    countBotWorkSessions: (id) => sessions.countBotWorkSessions(id),
    isSessionRunning: () => false,
    shownChanged: () => {},
    upsertReceiptJob: () => {},
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
  }
  const logs: Array<{ level: string; message: string }> = []
  const bots = new BotManager({
    userDataPath: dir,
    platform,
    homeDir: dir,
    hostName: () => name,
    settings,
    projects: () => [],
    agents: () => [agent],
    sessions: bridge as BotSessionBridge,
    memoryDir: (botId) => path.join(dir, 'memory', botId),
    remote: async (call: BotRemoteCall): Promise<BotRemoteAnswer> => {
      if (call.kind === 'has_bot') {
        if (homeCheck) return homeCheck
        const target = running.find((item) => item.name === call.hostId)!
        return {
          ok: true,
          data: call.moveId
            ? await target.bots.cancelMoveIn(
                call.botId,
                call.moveId,
                { id: name, name },
                call.withdraw,
              )
            : await has(target),
        }
      }
      if (call.kind === 'move_bot') return deliver(call.bundle)
      if (call.kind !== 'list_targets') return { ok: true, data: null }
      return {
        ok: true,
        data: [
          {
            hostId: other,
            version: '999.0.0-test',
            name: other,
            platform: options?.otherPlatform ?? 'darwin',
            ...(options?.otherVersion !== undefined ? { version: options.otherVersion } : {}),
            online: true,
            self: false,
            projects: [],
            agents: [],
            load: null,
          },
        ],
      }
    },
    emit: () => {},
    log: (level, message) => {
      logs.push({ level, message })
    },
  })
  ref.bots = bots
  const computer = { name, dir, sessions, bots, logs }
  running.push(computer)
  await bots.load()
  return computer
}

const restart = async (computer: Computer, other: string): Promise<Computer> => {
  await quit(computer)
  return start(computer.name, other)
}

function chat(id: string, sessionId: string, over: Partial<BotChat> = {}): BotChat {
  return {
    id,
    kind: 'user',
    sessionId,
    title: `Title of ${sessionId}`,
    archived: false,
    createdAt: 10,
    updatedAt: 20,
    ...over,
  }
}

function record(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: path.join(root, 'studio', 'bots', BOT, 'workspace'),
    title: `Title of ${id}`,
    createdAt: 10,
    updatedAt: 20,
    lastViewedAt: 20,
    parentId: null,
    origin: 'bot_main',
    bot: { botId: BOT, role: 'main', homeHostId: null, botName: 'Mover', botHandle: 'mover' },
    description: null,
    branch: null,
    hasMessages: true,
    ...over,
  }
}

/** The studio computer with a Bot that has its main chat, another one, an archived and an empty one. */
async function studioWithBot(): Promise<Computer> {
  const dir = path.join(root, 'studio')
  await mkdir(path.join(dir, 'bots', BOT, 'workspace'), { recursive: true })
  await writeFile(
    path.join(dir, 'bots', BOT, 'bot.json'),
    JSON.stringify({
      id: BOT,
      name: 'Mover',
      handle: 'mover',
      agentId: 'claude-code',
      limitsVersion: 2,
      grantsVersion: 2,
      createdAt: 1,
      updatedAt: 1,
      mainSessionId: 'chat-topic',
      defaultChatId: 'topic',
      chats: [
        chat('main', 'chat-main', { kind: 'main' }),
        chat('topic', 'chat-topic', { level: 'write' }),
        chat('old', 'chat-old', { archived: true }),
        chat('blank', 'chat-blank'),
      ],
    }),
  )
  const file = sessionsFile(dir, () => {})
  file.save({
    version: 1,
    sessions: [
      record('chat-main'),
      record('chat-topic'),
      record('chat-old', { archivedAt: 50 }),
      record('chat-blank', { title: null, hasMessages: undefined }),
    ],
  })
  await file.flush()
  return start('studio', 'laptop')
}

/** The Bot's chat sessions a computer has, by id. */
const chatsOn = (computer: Computer) =>
  computer.sessions
    .botMainSessions(BOT)
    .map((item) => item.id)
    .sort()

const has = async (computer: Computer) =>
  (await computer.bots.list()).bots.some((bot) => bot.id === BOT)

/** Startup removes the Bot from the list before it finishes putting the chat folder back. */
async function expectMoveFinished(computer: Computer): Promise<void> {
  expect(await has(computer)).toBe(false)
  expect(computer.bots['moves'].isMoving(BOT)).toBe(false)
}

/** Every chat with a message is here, archived and read-only, and shown as one of a moved Bot. */
function expectKept(computer: Computer): void {
  expect(chatsOn(computer)).toEqual(KEPT)
  const items = computer.sessions.listArchived({ query: 'Mover' }).items.map((it) => it.summary)
  expect(items.map((item) => item.id).sort()).toEqual(KEPT)
  for (const item of items) {
    expect(item).toMatchObject({
      origin: 'bot_main',
      bot: { botName: 'Mover', homeHostId: 'laptop' },
    })
    expect(item.archivedAt).not.toBeNull()
  }
}

/** The Bot has its chats again as they were before it left. */
async function expectReturned(computer: Computer): Promise<void> {
  expect(chatsOn(computer)).toEqual(KEPT)
  const bot = await computer.bots.get(BOT)
  expect(bot.relocatedTo).toBeUndefined()
  expect(bot.mainSessionId).toBe('chat-topic')
  const chats = botChats(bot).filter((item) => item.sessionId !== null)
  expect(chats.map((item) => [item.sessionId, item.title, item.archived]).sort()).toEqual([
    ['chat-main', 'Title of chat-main', false],
    ['chat-old', 'Title of chat-old', true],
    ['chat-topic', 'Title of chat-topic', false],
  ])
  expect(chats.find((item) => item.sessionId === 'chat-topic')?.level).toBe('write')
  for (const id of KEPT) {
    expect(computer.sessions.summary(id).bot?.homeHostId ?? null).toBeNull()
    expect(computer.sessions.botChatState(id, BOT)).toBe(id === 'chat-old' ? 'archived' : 'active')
  }
  expect(computer.sessions.summary('chat-old').archivedAt).toBe(50)
}

describe('moving a Bot to another computer', () => {
  let studio: Computer
  let laptop: Computer

  beforeEach(async () => {
    studio = await studioWithBot()
    laptop = await start('laptop', 'studio')
    deliver = async (bundle) => {
      const to = bundle.toHostId === 'laptop' ? laptop : studio
      try {
        const view = await to.bots.moveIn(
          bundle,
          bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
        )
        return { ok: true, data: view }
      } catch (error) {
        return { ok: false, message: (error as Error).message } as BotRemoteAnswer
      }
    }
  })

  it('refuses manual dispatch while finding the destination and chat while awaiting its reply', async () => {
    const targets = studio.bots['targets']
    const discover = targets.discoverAllTargets.bind(targets)
    vi.spyOn(targets, 'discoverAllTargets').mockImplementationOnce(async () => {
      await expect(
        studio.bots.dispatch({
          botId: BOT,
          title: 'New task',
          prompt: 'Start a task',
          targetHostId: null,
          projectPath: '',
          workspace: true,
        }),
      ).rejects.toThrow(/already moving/i)
      return discover()
    })
    const send = deliver
    deliver = async (bundle) => {
      const reply = await send(bundle)
      const message = { botId: BOT, text: 'Keep my draft' }
      await expect(studio.bots.sendMain(message)).rejects.toThrow(/already moving/i)
      await expect(studio.bots.sendChat({ ...message, chatId: 'main' })).rejects.toThrow(
        /already moving/i,
      )
      const sends = new BotWorkUserSends(studio.sessions, studio.bots)
      await expect(sends.run('chat-topic', () => {})).rejects.toThrow(/already moving/i)
      return reply
    }
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(laptop)).toBe(true)
  })

  it('restores the source if a chat started just before sending the bundle', async () => {
    const sessions = studio.bots['deps'].sessions
    vi.spyOn(studio.bots.channels, 'syncAll').mockImplementationOnce(async () => {
      vi.spyOn(sessions, 'isSessionRunning').mockImplementation((id) => id === 'chat-topic')
    })
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/work running or waiting/)
    expect(await has(laptop)).toBe(false)
    const bot = await studio.bots.get(BOT)
    expect(bot.paused).toBe(false)
    expect(bot.pendingMove).toBeUndefined()
  })

  it('queues a webhook during discovery and stops the move before delivery', async () => {
    const bot = studio.bots['bots'].get(BOT)!
    bot.webhooks = [
      {
        id: 'wh_test',
        name: 'CI',
        instruction: 'Read this',
        enabled: true,
        maxLevel: 'read',
        authMode: 'none',
        callbackUrl: null,
        secretAt: 1,
        createdAt: 1,
      },
    ]
    const sessions = studio.bots['webhookSessions']
    const queue = vi.spyOn(sessions, 'accept')
    const targets = studio.bots['targets']
    const discover = targets.discoverAllTargets.bind(targets)
    vi.spyOn(targets, 'discoverAllTargets').mockImplementationOnce(async () => {
      const answer = await studio.bots.handleWebhookCall({
        entryId: 'wh_test',
        deliveryId: 'wh_1',
        method: 'POST',
        headers: { 'x-kettu-key': 'queue' },
        body: Buffer.from('{}'),
        receivedAt: Date.now(),
      })
      expect(answer).toEqual({ status: 'accepted' })
      expect(queue).toHaveBeenCalledOnce()
      expect(sessions.pendingCount(BOT)).toBe(1)
      return discover()
    })
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/work running or waiting/)
    await sessions.settled()
    expect(await has(laptop)).toBe(false)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it('keeps channel messages that arrived while waiting for a successful move reply', async () => {
    const gate = Promise.withResolvers<void>()
    const storage = studio.bots['storage']
    const save = storage.addToSpace.bind(storage)
    const started = vi.spyOn(storage, 'addToSpace').mockImplementationOnce(async (...args) => {
      await gate.promise
      return save(...args)
    })
    let answer: Promise<unknown> | undefined
    const send = deliver
    deliver = async (bundle) => {
      const reply = await send(bundle)
      const inbound = studio.bots.channels['deps'].onAuthorizedMessage
      answer = inbound({
        botId: BOT,
        channelKey: 'plugin:test:telegram',
        channelTitle: 'Telegram',
        channelShortLabel: 'TG',
        capabilities: { direct: true },
        dedupId: 'm1',
        connectionId: 'connection',
        chatId: 'dm-1',
        threadId: null,
        messageId: null,
        deliveryId: null,
        senderId: 'owner',
        senderLabel: 'Owner',
        role: 'owner',
        access: 'act',
        isDirect: true,
        text: 'Keep me',
        files: [{ name: 'note.txt', bytes: Buffer.from('hi') }],
      })
      await vi.waitFor(() => expect(started).toHaveBeenCalled())
      return reply
    }
    try {
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/messages/i)
    } finally {
      gate.resolve()
    }
    expect(await answer).toEqual({ accepted: true })
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    studio = await restart(studio, 'laptop')
    const bot = await studio.bots.get(BOT)
    expect(bot.paused).toBe(true)
    expect(bot.relocatedTo?.hostId).toBe('laptop')
    const waiting = studio.bots['channelInbound'].waiting.snapshot()[BOT]
    expect(waiting?.[0]?.message).toMatchObject({
      text: expect.stringContaining('Keep me'),
      connectionId: 'connection',
    })
    const inbox = path.join(studio.dir, 'bots', BOT, 'workspace', 'inbox')
    expect(await readFile(path.join(inbox, 'note.txt'), 'utf8')).toBe('hi')
    expect(bot.pendingMove?.hostId).toBe('laptop')
    await studio.bots.keepHere(BOT, bot.pendingMove!.moveId, true)
    expect((await laptop.bots.get(BOT)).paused).toBe(true)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it('moves only the approved role while a change awaits review', async () => {
    const file = path.join(studio.dir, 'bots', BOT, 'ROLE.md')
    await writeFile(file, 'approved')
    await studio.bots.roleTurns.begin('chat-topic', 'outside')
    await writeFile(file, 'proposed')
    await studio.bots.roleTurns.finish('chat-topic')
    expect((await studio.bots.get(BOT)).roleProposal?.markdown).toBe('proposed')
    await studio.bots.moveHome(BOT, 'laptop')
    const moved = await laptop.bots.get(BOT)
    expect(moved.roleMarkdown).toBe('approved')
    expect(moved.roleProposal).toBeUndefined()
  })

  it('keeps every chat on the computer it leaves and starts blank on the other', async () => {
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expectKept(studio)

    const moved = await laptop.bots.get(BOT)
    expect(moved.mainSessionId).toBeNull()
    expect(botChats(moved)).toMatchObject([{ kind: 'main', sessionId: null, title: '' }])
    expect(chatsOn(laptop)).toEqual([])

    studio = await restart(studio, 'laptop')
    expect(await has(studio)).toBe(false)
    expectKept(studio)
  })

  it('goes into the group of the same name there, made when there is none', async () => {
    const ops = await studio.bots.groups.create('Ops', [BOT])
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await studio.bots.groups.list()).toEqual({ groups: [ops], members: {} })
    const there = await laptop.bots.groups.list()
    expect(there.groups.map((group) => group.name)).toEqual(['Ops'])
    expect(there.members).toEqual({ [BOT]: there.groups[0]!.id })
  })

  it('moves all the same, ungrouped, when its group cannot be made there', async () => {
    await studio.bots.groups.create('Ops', [BOT])
    vi.spyOn(laptop.bots.groups, 'join').mockRejectedValue(new Error('Disk is full'))
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(laptop)).toBe(true)
    expect(await laptop.bots.groups.list()).toEqual({ groups: [], members: {} })
  })

  it('lets nothing write in, wake or reopen a chat that stayed', async () => {
    await studio.bots.moveHome(BOT, 'laptop')
    studio = await restart(studio, 'laptop')
    const { sessions } = studio
    const text = [{ type: 'text' as const, text: 'Hello' }]
    const from = { sessionId: 'other', title: 'Other' } as never
    const notice = { kind: 'info', text: 'Hello' } as never
    for (const id of KEPT) {
      await expect(sessions.prompt(id, text)).rejects.toThrow(/archived/i)
      await expect(sessions.queue(id, text)).rejects.toThrow(/archived/i)
      await expect(sessions.sendFromTool(id, 'Hello', undefined, true)).rejects.toThrow(/moved/)
      await expect(sessions.unarchive(id)).rejects.toThrow(/moved/)
      await expect(sessions.restoreBotChat(id)).rejects.toThrow(/moved/)
      await expect(sessions.fork(id)).rejects.toThrow(/moved/)
      expect(await sessions.deliverBotReport(id, 'Done', from).catch(() => false)).toBe(false)
      await Promise.resolve(sessions.addBotNotice(id, notice)).catch(() => {})
    }
    expectKept(studio)
  })

  async function loseReply(): Promise<BotMoveBundle> {
    const send = deliver
    const sent: BotMoveBundle[] = []
    deliver = async (bundle) => {
      const wire = botMoveBundle(JSON.parse(JSON.stringify(bundle)))
      sent.push(wire)
      await laptop.bots.moveIn(wire, 'studio')
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
    deliver = send
    return sent[0]!
  }

  const persona: HostSyncBotPersonaItem = {
    kind: 'bot_persona',
    id: BOT,
    name: 'Mover',
    handle: 'mover',
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    model: null,
    effort: null,
    roleMarkdown: '',
    limits: { ...DEFAULT_BOT_LIMITS },
  }

  it('allows user chats after relocation sync but keeps dispatch paused', async () => {
    await studio.bots.syncUpsertPersona({
      ...persona,
      relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
    })
    const local = await studio.bots.get(BOT)
    expect(local).toMatchObject({ paused: true, relocatedTo: { hostId: 'laptop' } })
    expect(local.relocatedTo?.leaving).toBeUndefined()

    const sends = new BotWorkUserSends(studio.sessions, studio.bots)
    const started = vi.fn()
    await sends.run('chat-topic', started)
    expect(started).toHaveBeenCalledOnce()

    const send = vi.fn<BotSessionBridge['sendMessage']>().mockResolvedValue(undefined)
    studio.bots['deps'].sessions.sendMessage = send
    await studio.bots.sendMain({ botId: BOT, text: 'Hello' })
    await studio.bots.sendChat({ botId: BOT, chatId: 'main', text: 'Another chat' })
    expect(send.mock.calls.map(([id]) => id)).toEqual(['chat-topic', 'chat-main'])
    await expect(
      studio.bots.dispatch({
        botId: BOT,
        title: 'New task',
        prompt: 'Start a task',
        targetHostId: null,
        projectPath: '',
        workspace: true,
      }),
    ).rejects.toThrow(/is paused/)
  })

  it('stops dispatch when relocation sync pauses the Bot during workspace preparation', async () => {
    const storage = studio.bots['storage']
    const prepare = storage.ensureWorkspace.bind(storage)
    vi.spyOn(storage, 'ensureWorkspace').mockImplementationOnce(async (...args) => {
      await studio.bots.syncUpsertPersona({
        ...persona,
        relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
      })
      return prepare(...args)
    })
    const create = vi.fn<BotSessionBridge['createWorkSession']>()
    studio.bots['deps'].sessions.createWorkSession = create
    await expect(
      studio.bots.dispatch({
        botId: BOT,
        title: 'New task',
        prompt: 'Start a task',
        targetHostId: null,
        projectPath: '',
        workspace: true,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect((await studio.bots.get(BOT)).relocatedTo?.hostId).toBe('laptop')
    expect([...studio.bots['requests'].values()]).toHaveLength(0)
    expect(create).not.toHaveBeenCalled()
    const send = vi.fn<BotSessionBridge['sendMessage']>().mockResolvedValue(undefined)
    studio.bots['deps'].sessions.sendMessage = send
    await studio.bots.sendChat({ botId: BOT, chatId: 'main', text: 'Hello' })
    expect(send.mock.calls.map(([id]) => id)).toEqual(['chat-main'])
  })

  it('stops a remote retry when relocation sync arrives during target discovery', async () => {
    const remote = vi.fn(studio.bots['deps'].remote!)
    studio.bots['deps'].remote = remote
    const targets = studio.bots['targets']
    const discover = targets.discoverAllTargetsWithStatus.bind(targets)
    let online = false
    vi.spyOn(targets, 'discoverAllTargetsWithStatus').mockImplementation(async (options) => {
      const result = await discover(options)
      const target = result.targets.find((host) => host.hostId === 'laptop')!
      target.projects = [{ path: '/repo', name: 'repo' }]
      target.agents = [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }]
      target.online = online
      if (online) {
        await studio.bots.syncUpsertPersona({
          ...persona,
          relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
        })
      }
      return result
    })
    const request = await studio.bots.dispatch({
      botId: BOT,
      targetHostId: 'laptop',
      projectPath: '/repo',
      title: 'Review',
      prompt: 'Review the change',
      once: 'commands',
    })
    expect(request.status).toBe('waiting_host')

    online = true
    await expect(studio.bots.retryPending(request.id)).rejects.toThrow(/is paused/)
    expect((await studio.bots.get(BOT)).relocatedTo?.hostId).toBe('laptop')
    expect(remote.mock.calls.map(([call]) => call.kind)).not.toContain('dispatch_session')
  })

  it('allows takeover when relocation sync beats the lost reply', async () => {
    deliver = async (bundle) => {
      const { homeClaimedAt } = await laptop.bots.moveIn(bundle, 'studio')
      await studio.bots.syncUpsertPersona({
        ...persona,
        homeClaimedAt,
        relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
      })
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
    expect((await studio.bots.get(BOT)).relocatedTo?.hostId).toBe('laptop')
    await studio.bots.syncUpsertPersona({ ...persona, forceInstantiate: true })
    expect((await studio.bots.get(BOT)).relocatedTo).toBeUndefined()
    expect((await laptop.bots.get(BOT)).paused).toBe(true)
  })

  it('accepts a successful receipt after the same relocation has synced', async () => {
    deliver = async (bundle) => {
      const data = await laptop.bots.moveIn(bundle, 'studio')
      await studio.bots.syncUpsertPersona({
        ...persona,
        homeClaimedAt: data.homeClaimedAt,
        relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
      })
      return { ok: true, data }
    }
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expectKept(studio)
  })

  it('withdraws a move while the destination is still saving the role', async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const save = BotStorage.prototype.saveRole
    const stub = vi.spyOn(BotStorage.prototype, 'saveRole').mockImplementationOnce(async function (
      this: BotStorage,
      ...args
    ) {
      started.resolve()
      await gate.promise
      return save.apply(this, args)
    })
    let moving: Promise<unknown> | undefined
    deliver = async (bundle) => {
      moving = laptop.bots.moveIn(bundle, 'studio')
      await started.promise
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    try {
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
      expect(await has(laptop)).toBe(false)
      const move = (await studio.bots.get(BOT)).pendingMove!
      await studio.bots.keepHere(BOT, move.moveId, false)
      expect((await studio.bots.get(BOT)).paused).toBe(false)
    } finally {
      gate.resolve()
      await expect(moving).rejects.toThrow()
      stub.mockRestore()
    }
    expect(await has(laptop)).toBe(false)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it('prevents a cancelled move from arriving late even after restart', async () => {
    const sent: BotMoveBundle[] = []
    deliver = async (bundle) => {
      sent.push(bundle)
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
    const move = (await studio.bots.get(BOT)).pendingMove!
    await studio.bots.keepHere(BOT, move.moveId, false)
    laptop = await restart(laptop, 'studio')
    await expect(laptop.bots.moveIn(sent[0]!, 'studio')).rejects.toThrow()
    expect(await has(laptop)).toBe(false)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it('allows takeover after sync confirms a pending move', async () => {
    await loseReply()
    const { homeClaimedAt } = await laptop.bots.get(BOT)
    await studio.bots.syncUpsertPersona({
      ...persona,
      homeClaimedAt,
      relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
    })
    expect((await studio.bots.get(BOT)).relocatedTo?.hostId).toBe('laptop')
    await quit(laptop)
    await studio.bots.syncUpsertPersona({ ...persona, forceInstantiate: true })
    const local = await studio.bots.get(BOT)
    expect(local.relocatedTo).toBeUndefined()
    expect(local.paused).toBe(false)
    expect((await studio.bots.setPaused(BOT, true)).pendingMove).toBeUndefined()
    expect((await studio.bots.setPaused(BOT, false)).paused).toBe(false)
  })

  it('lists all Bots when one pending move cannot be read', async () => {
    const other = 'bot-moving02'
    await studio.bots.syncUpsertPersona({ ...persona, id: other, name: 'Other', handle: 'other' })
    await studio.bots.setPaused(BOT, true)
    await writeFile(path.join(studio.dir, 'bots', BOT, 'move-out.json'), '{')
    const { bots } = await studio.bots.list()
    expect(bots.map((bot) => bot.id).sort()).toEqual([BOT, other])
    expect(bots.find((bot) => bot.id === BOT)?.pendingMove).toBeUndefined()
    expect(studio.logs.some((log) => log.level === 'warn' && log.message.includes(BOT))).toBe(true)
    await expect(studio.bots.setPaused(BOT, false)).rejects.toThrow()
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow()
  })

  it.each([false, true])('keeps a damaged move paused locally (was paused: %s)', async (paused) => {
    if (paused) await studio.bots.setPaused(BOT, true)
    await loseReply()
    const dir = path.join(studio.dir, 'bots', BOT)
    const file = path.join(dir, 'move-out.json')
    await writeFile(file, '{')
    studio = await restart(studio, 'laptop')
    const held = await studio.bots.get(BOT)
    expect(held.paused).toBe(true)
    expect(held.pendingMove).toBeUndefined()
    expect(held.damagedMove).toEqual(expect.any(String))
    await expect(studio.bots.setPaused(BOT, false)).rejects.toThrow()
    await expect(studio.bots.keepHere(BOT, held.damagedMove!, false)).rejects.toThrow()

    await writeFile(file, 'truncated')
    await expect(studio.bots.keepHere(BOT, held.damagedMove!, true)).rejects.toThrow()
    const ticket = (await studio.bots.get(BOT)).damagedMove!
    const save = vi.spyOn(studio.bots['storage'], 'saveBotConfig')
    save.mockRejectedValueOnce(new Error('Disk busy'))
    try {
      await expect(studio.bots.keepHere(BOT, ticket, true)).rejects.toThrow('Disk busy')
    } finally {
      save.mockRestore()
    }
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('truncated')
    await studio.bots.keepHere(BOT, ticket, true)
    await expect(studio.bots.keepHere(BOT, ticket, true)).rejects.toThrow()
    const copies = (await readdir(dir)).filter((name) => name.startsWith('move-out.json.damaged-'))
    expect(copies).toHaveLength(1)
    expect(await readFile(path.join(dir, copies[0]!), 'utf8')).toBe('truncated')
    expect((await laptop.bots.get(BOT)).paused).toBe(paused)
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    studio = await restart(studio, 'laptop')
    const restored = await studio.bots.get(BOT)
    expect(restored.paused).toBe(true)
    expect(restored.pendingMove).toBeUndefined()
    expect(restored.damagedMove).toBeUndefined()
    expect((await studio.bots.setPaused(BOT, false)).paused).toBe(false)
  })

  it('reserves resume for a move decision after a restart', async () => {
    await loseReply()
    studio = await restart(studio, 'laptop')
    await expect(studio.bots.setPaused(BOT, false)).rejects.toThrow(/laptop/)
    await expect(studio.bots.update(BOT, { paused: false })).rejects.toThrow(/laptop/)
    const move = (await studio.bots.get(BOT)).pendingMove!
    expect(move).toMatchObject({ hostId: 'laptop', hostName: 'laptop', at: expect.any(Number) })
    await expect(studio.bots.keepHere(BOT, move.moveId, false)).resolves.toEqual({
      confirmArrived: true,
    })
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    await laptop.bots.delete(BOT, false)
    homeCheck = { ok: true, data: false }
    await expect(studio.bots.keepHere(BOT, move.moveId, false)).rejects.toThrow()
    homeCheck = undefined
    await studio.bots.keepHere(BOT, move.moveId, false)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
    expect((await studio.bots.get(BOT)).pendingMove).toBeUndefined()
  })

  it('withdraws only the received move after confirmation and keeps both folders', async () => {
    await studio.bots.addToSpace(BOT, 'kept.txt', Buffer.from('kept'))
    await loseReply()
    const move = (await studio.bots.get(BOT)).pendingMove!
    await expect(studio.bots.keepHere(BOT, move.moveId, false)).resolves.toEqual({
      confirmArrived: true,
    })
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    await studio.bots.keepHere(BOT, move.moveId, true)
    laptop = await restart(laptop, 'studio')
    expect(await laptop.bots.get(BOT)).toMatchObject({
      paused: true,
      relocatedTo: { hostName: 'studio' },
    })
    expect((await studio.bots.get(BOT)).paused).toBe(false)
    for (const computer of [studio, laptop]) {
      const file = path.join(computer.dir, 'bots', BOT, 'workspace', 'inbox', 'kept.txt')
      expect(await readFile(file, 'utf8')).toBe('kept')
    }
  })

  it.each(['offline', 'timeout'] as const)('retries a lost withdrawal after %s', async (code) => {
    await loseReply()
    const move = (await studio.bots.get(BOT)).pendingMove!
    homeCheck = { ok: false, code, message: 'Disconnected' }
    await studio.bots.keepHere(BOT, move.moveId, false)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
    studio = await restart(studio, 'laptop')
    const online = { kind: 'host_online', hostId: 'laptop', hostName: 'Laptop' } as const
    await studio.bots.onRemoteEvent(online)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    homeCheck = undefined
    await studio.bots.onRemoteEvent(online)
    expect((await laptop.bots.get(BOT)).paused).toBe(true)
    const again = vi.spyOn(laptop.bots, 'cancelMoveIn')
    await studio.bots.onRemoteEvent(online)
    expect(again).not.toHaveBeenCalled()
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it.each(['unpaired', 'expired'])('forgets a withdrawal once %s', async (reason) => {
    await loseReply()
    const move = (await studio.bots.get(BOT)).pendingMove!
    homeCheck = { ok: false, code: 'offline', message: 'Disconnected' }
    await studio.bots.keepHere(BOT, move.moveId, false)
    const online = { kind: 'host_online', hostId: 'laptop', hostName: 'Laptop' } as const
    if (reason === 'unpaired') homeCheck = { ok: true, data: { unpaired: true } }
    else vi.setSystemTime(Date.now() + 31 * 86_400_000)
    try {
      await studio.bots.onRemoteEvent(online)
    } finally {
      vi.useRealTimers()
    }
    homeCheck = undefined
    await studio.bots.onRemoteEvent(online)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it.each(['studio', 'laptop'])('recovers on %s when both replies were lost', async (winner) => {
    await loseReply()
    deliver = async (bundle) => {
      await expect(studio.bots.moveIn(bundle, 'laptop')).rejects.toThrow()
      return { ok: false, code: 'timeout', message: 'Lost' }
    }
    await expect(laptop.bots.moveHome(BOT, 'studio')).rejects.toThrow('Lost')
    studio = await restart(studio, 'laptop')
    laptop = await restart(laptop, 'studio')
    const here = winner === 'studio' ? studio : laptop
    const there = winner === 'studio' ? laptop : studio
    const move = (await here.bots.get(BOT)).pendingMove!
    const ask = await here.bots.keepHere(BOT, move.moveId, false)
    if (ask) await here.bots.keepHere(BOT, move.moveId, true)
    expect((await here.bots.get(BOT)).paused).toBe(false)
    expect((await there.bots.get(BOT)).paused).toBe(true)
    expect((await there.bots.get(BOT)).pendingMove).toBeUndefined()
  })

  it.each(['attic', null])('clears stale moves on takeover after sync from %s', async (hostId) => {
    await loseReply()
    await studio.bots.syncUpsertPersona({
      ...persona,
      relocatedTo: { hostId, hostName: 'Attic', at: Date.now() },
    })
    await studio.bots.syncUpsertPersona({ ...persona, forceInstantiate: true })
    expect((await studio.bots.get(BOT)).paused).toBe(false)
    expect((await studio.bots.setPaused(BOT, true)).pendingMove).toBeUndefined()
    await studio.bots.setPaused(BOT, false)
  })

  it('moves elsewhere after withdrawing from an offline destination', async () => {
    deliver = async () => ({ ok: false, code: 'timeout', message: 'Disconnected' })
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Disconnected')
    studio = await restart(studio, 'attic')
    await expect(studio.bots.moveHome(BOT, 'attic')).rejects.toThrow(/laptop/)
    const move = (await studio.bots.get(BOT)).pendingMove!
    homeCheck = { ok: false, code: 'offline', message: 'Disconnected' }
    await expect(studio.bots.keepHere(BOT, 'stale', true)).rejects.toThrow()
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    await studio.bots.keepHere(BOT, move.moveId, false)
    studio = await restart(studio, 'attic')
    const local = await studio.bots.get(BOT)
    expect(local.paused).toBe(false)
    expect(local.homeClaimedAt).toBeGreaterThan(0)
    expect(local.pendingMove).toBeUndefined()
    const attic = await start('attic', 'studio')
    deliver = async (bundle) => ({ ok: true, data: await attic.bots.moveIn(bundle, 'studio') })
    await studio.bots.moveHome(BOT, 'attic')
    expect((await attic.bots.get(BOT)).paused).toBe(false)
  })

  it('resumes a verified move after both computers restart', async () => {
    const file = path.join(studio.dir, 'bots', BOT, 'workspace', 'note.txt')
    await writeFile(file, 'original')
    await loseReply()
    studio = await restart(studio, 'laptop')
    laptop = await restart(laptop, 'studio')
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    const claimed = (await laptop.bots.get(BOT)).homeClaimedAt
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expectKept(studio)
    expect((await laptop.bots.get(BOT)).homeClaimedAt).toBe(claimed)
    expect(
      await readFile(path.join(laptop.dir, 'bots', BOT, 'workspace', 'note.txt'), 'utf8'),
    ).toBe('original')
  })

  it('waits for an upload already writing before packing the workspace', async () => {
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const save = BotStorage.prototype.addToSpace
    const stub = vi
      .spyOn(BotStorage.prototype, 'addToSpace')
      .mockImplementationOnce(async function (this: BotStorage, ...args) {
        started.resolve()
        await gate.promise
        return save.apply(this, args)
      })
    const upload = studio.bots.addToSpace(BOT, 'saved.txt', Buffer.from('saved'))
    await started.promise
    const moving = studio.bots.moveHome(BOT, 'laptop')
    try {
      await vi.waitFor(() => expect(studio.bots['moves'].isMoving(BOT)).toBe(true))
    } finally {
      gate.resolve()
      stub.mockRestore()
    }
    const saved = await upload
    await moving
    expect(
      await readFile(path.join(laptop.dir, 'bots', BOT, 'workspace', saved.path), 'utf8'),
    ).toBe('saved')
  })

  it('reopens chats after a move times out and waits for every upload on retry', async () => {
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const storage = studio.bots['storage']
    const save = storage.addToSpace.bind(storage)
    const stub = vi.spyOn(storage, 'addToSpace').mockImplementation(async (...args) => {
      await (args[1] === 'first.txt' ? first : second).promise
      return save(...args)
    })
    const a = studio.bots.addToSpace(BOT, 'first.txt', Buffer.from('first'))
    const b = studio.bots.addToSpace(BOT, 'second.txt', Buffer.from('second'))
    const expectTimeout = async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const moving = studio.bots.moveHome(BOT, 'laptop').catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(studio.bots['moves'].isMoving(BOT)).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(studio.bots['moves'].isMoving(BOT)).toBe(false)
      vi.useRealTimers()
      expect(await moving).toMatchObject({ message: expect.stringMatching(/files|saving/i) })
      expect(await has(laptop)).toBe(false)
      expect((await studio.bots.get(BOT)).paused).toBe(false)
    }
    try {
      await vi.waitFor(() => expect(stub).toHaveBeenCalledTimes(2))
      await expectTimeout()
      const renamed = await studio.bots.renameChat(BOT, 'topic', 'Still here')
      expect(botChats(renamed)).toContainEqual(expect.objectContaining({ title: 'Still here' }))
      first.resolve()
      await a
      await expectTimeout()
      const retry = studio.bots.moveHome(BOT, 'laptop')
      await vi.waitFor(() => expect(studio.bots['moves'].isMoving(BOT)).toBe(true))
      second.resolve()
      await retry
    } finally {
      vi.useRealTimers()
      first.resolve()
      second.resolve()
      stub.mockRestore()
      await Promise.allSettled([a, b])
    }
    const space = path.join(laptop.dir, 'bots', BOT, 'workspace')
    expect(await readFile(path.join(space, (await a).path), 'utf8')).toBe('first')
    expect(await readFile(path.join(space, (await b).path), 'utf8')).toBe('second')
  })

  it.each(['settings', 'uploads'])('refuses late %s while moving', async (kind) => {
    const saved = await studio.bots.addToSpace(BOT, 'before.txt', Buffer.from('before'))
    const send = deliver
    deliver = async (bundle) => {
      const result = await send(bundle)
      const change =
        kind === 'settings'
          ? studio.bots.update(BOT, { description: 'Late edit' })
          : studio.bots.addToSpace(BOT, 'late.txt', Buffer.from('late'))
      await expect(change).rejects.toThrow(/mov|laptop/i)
      return result
    }
    await studio.bots.moveHome(BOT, 'laptop')
    expect(
      await readFile(path.join(laptop.dir, 'bots', BOT, 'workspace', saved.path), 'utf8'),
    ).toBe('before')
  })

  it.each(['in transit', 'after a timeout'])('keeps a same-size edit made %s', async (when) => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const file = path.join(dir, 'workspace', 'note.txt')
    await writeFile(file, 'old')
    if (when === 'in transit') {
      const send = deliver
      deliver = async (bundle) => {
        const result = await send(bundle)
        await writeFile(file, 'new')
        return result
      }
    } else {
      await loseReply()
      await writeFile(file, 'new')
      studio = await restart(studio, 'laptop')
      laptop = await restart(laptop, 'studio')
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(dir)
    expect(await has(studio)).toBe(false)
    expectKept(studio)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    await studio.bots['storage'].deleteLeftDir(BOT)
    expect(await readFile(file, 'utf8')).toBe('new')
    expect(
      await readFile(path.join(laptop.dir, 'bots', BOT, 'workspace', 'note.txt'), 'utf8'),
    ).toBe('old')
  })

  it('keeps a file saved at the old path while the originals are being checked', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const space = path.join(dir, 'workspace')
    const storage = studio.bots['storage']
    const move = storage.renamePath.bind(storage)
    const stub = vi.spyOn(storage, 'renamePath').mockImplementation(async (from, to) => {
      await move(from, to)
      if (from === dir) {
        await mkdir(space, { recursive: true })
        await writeFile(path.join(space, 'late.txt'), 'saved')
      }
    })
    try {
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(dir)
      await storage.deleteLeftDir(BOT)
      expect(await readFile(path.join(space, 'late.txt'), 'utf8')).toBe('saved')
      expect(await has(studio)).toBe(false)
      expect((await laptop.bots.get(BOT)).paused).toBe(false)
    } finally {
      stub.mockRestore()
    }
  })

  it('protects the original settings and move id while waiting for a receipt', async () => {
    const sent = await loseReply()
    await expect(studio.bots.update(BOT, { name: 'Edited' })).rejects.toThrow(/laptop/)
    studio = await restart(studio, 'laptop')
    const send = deliver
    deliver = async (bundle) => {
      expect(bundle).toEqual(sent)
      return send(bundle)
    }
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
  })

  it('sets aside settings saved directly on disk before writing the relocation', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const file = path.join(dir, 'bot.json')
    const send = deliver
    deliver = async (bundle) => {
      const result = await send(bundle)
      const config = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(file, JSON.stringify({ ...config, description: 'Local change' }))
      return result
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(dir)
    const saved = (await readdir(dir)).find((name) => name.startsWith('bot.edited-'))
    expect(JSON.parse(await readFile(path.join(dir, saved!), 'utf8'))).toMatchObject({
      description: 'Local change',
    })
    expect(await has(studio)).toBe(false)
  })

  it('keeps changed memory and role files on the source computer', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const memory = path.join(studio.dir, 'memory', BOT)
    await mkdir(memory, { recursive: true })
    await writeFile(path.join(memory, 'note.md'), 'old')
    const send = deliver
    deliver = async (bundle) => {
      const result = await send(bundle)
      await writeFile(path.join(memory, 'note.md'), 'new')
      await writeFile(path.join(dir, 'ROLE.md'), 'changed')
      return result
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(memory)
    expect(await readFile(path.join(memory, 'note.md'), 'utf8')).toBe('new')
    expect(await readFile(path.join(dir, 'ROLE.md'), 'utf8')).toBe('changed')
    expect((await laptop.bots.get(BOT)).roleMarkdown).toBe('')
  })

  it('restores the chat media path after a stop while checking the original folders', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const memory = path.join(studio.dir, 'memory', BOT)
    await mkdir(memory, { recursive: true })
    await studio.bots.update(BOT, { syncMode: 'replica' })
    await writeFile(path.join(dir, 'workspace', 'chart.png'), 'picture')
    await writeFile(path.join(memory, 'note.md'), 'old')
    cut = async (keep) => {
      await keep()
      throw new Error('Kettu stopped')
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Kettu stopped')
    cut = null
    await quit(studio)
    await writeFile(path.join(memory, 'note.md'), 'new')
    await rename(dir, dir + '.moving-out')
    await rename(memory, memory + '.moving-out')
    studio = await start('studio', 'laptop')
    await vi.waitFor(async () => {
      await expectMoveFinished(studio)
      expect(await readFile(path.join(dir, 'workspace', 'chart.png'), 'utf8')).toBe('picture')
      expect(await readFile(path.join(memory, 'note.md'), 'utf8')).toBe('new')
    })
    expectKept(studio)
  })

  it('keeps files added before interrupted cleanup resumes on startup', async () => {
    cut = async () => {
      throw new Error('Kettu stopped')
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Kettu stopped')
    cut = null
    await quit(studio)
    const file = path.join(studio.dir, 'bots', BOT, 'workspace', 'late.txt')
    await writeFile(file, 'late')
    studio = await start('studio', 'laptop')
    await vi.waitFor(async () => {
      await expectMoveFinished(studio)
      await expect(stat(path.join(studio.dir, 'bots', BOT, 'bot.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect(await readFile(file, 'utf8')).toBe('late')
    })
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('backs up local settings before relocation sync gets ahead of the receipt', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const file = path.join(dir, 'bot.json')
    const edited = async () => {
      const saved = (await readdir(dir)).find((name) => name.startsWith('bot.edited-'))
      expect(saved).toBeDefined()
      expect(JSON.parse(await readFile(path.join(dir, saved!), 'utf8'))).toMatchObject({
        description: 'Local change',
      })
    }
    deliver = async (bundle) => {
      const data = await laptop.bots.moveIn(bundle, 'studio')
      const config = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(file, JSON.stringify({ ...config, description: 'Local change' }))
      await studio.bots.syncUpsertPersona({
        ...persona,
        homeClaimedAt: data.homeClaimedAt,
        relocatedTo: { hostId: 'laptop', hostName: 'Laptop', at: Date.now() },
      })
      await edited()
      return { ok: true, data }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(dir)
    await edited()
    expect(await has(studio)).toBe(false)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('matches a move to its original sender and contents', async () => {
    const file = path.join(studio.dir, 'bots', BOT, 'workspace', 'note.txt')
    await writeFile(file, 'first')
    const bundle = await loseReply()
    await expect(laptop.bots.moveIn(bundle, 'another')).rejects.toThrow()
    const changed = structuredClone(bundle)
    const note = changed.workspace.find((item) => item.path === 'note.txt')!
    note.data = Buffer.from('other').toString('base64')
    await expect(laptop.bots.moveIn(changed, 'studio')).rejects.toThrow()
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
  })

  it('finishes the original move after a return is requested during delivery', async () => {
    const send = deliver
    deliver = async (bundle) => {
      const result = await send(bundle)
      if (bundle.toHostId !== 'laptop') return result
      await expect(laptop.bots.moveHome(BOT, 'studio')).rejects.toThrow()
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
    deliver = send
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
    expectKept(studio)
  })

  it('keeps the source when the recipient moves on', async () => {
    await loseReply()
    laptop = await restart(laptop, 'attic')
    const attic = await start('attic', 'studio')
    const send = deliver
    deliver = async (bundle) => ({ ok: true, data: await attic.bots.moveIn(bundle, 'laptop') })
    await laptop.bots.moveHome(BOT, 'attic')
    deliver = send
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow()
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    expect(await has(laptop)).toBe(false)
    const move = (await studio.bots.get(BOT)).pendingMove!
    await studio.bots.keepHere(BOT, move.moveId, false)
    expect((await studio.bots.get(BOT)).pendingMove?.movedTo).toBe('attic')
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    expect((await attic.bots.get(BOT)).paused).toBe(false)
    await studio.bots.keepHere(BOT, move.moveId, true)
    expect((await attic.bots.get(BOT)).paused).toBe(true)
    expect((await studio.bots.get(BOT)).paused).toBe(false)
  })

  it('asks about the third computer even when its own receipt was lost', async () => {
    await loseReply()
    laptop = await restart(laptop, 'attic')
    const attic = await start('attic', 'laptop')
    deliver = async (bundle) => {
      await attic.bots.moveIn(bundle, 'laptop')
      return { ok: false, code: 'timeout', message: 'Lost' }
    }
    await expect(laptop.bots.moveHome(BOT, 'attic')).rejects.toThrow('Lost')
    const move = (await studio.bots.get(BOT)).pendingMove!
    homeCheck = { ok: false, code: 'offline', message: 'Offline' }
    await studio.bots.keepHere(BOT, move.moveId, false)
    homeCheck = undefined
    await studio.bots.onRemoteEvent({ kind: 'host_online', hostId: 'laptop', hostName: 'Laptop' })
    expect((await studio.bots.get(BOT)).pendingMove?.movedTo).toBe('attic')
    expect((await attic.bots.get(BOT)).paused).toBe(false)
    studio = await restart(studio, 'laptop')
    await studio.bots.keepHere(BOT, move.moveId, false, true)
    const original = await studio.bots.get(BOT)
    expect(original.paused).toBe(true)
    expect(original.relocatedTo?.hostName).toBe('attic')
    expect(original.pendingMove).toBeUndefined()
    expect((await attic.bots.get(BOT)).paused).toBe(false)
  })

  it('does not acknowledge a transfer interrupted by shutdown after saving the role', async () => {
    const storage = laptop.bots['storage']
    const save = storage.saveRole.bind(storage)
    const stub = vi.spyOn(storage, 'saveRole').mockImplementationOnce(async (...args) => {
      const role = await save(...args)
      void laptop.bots.dispose()
      return role
    })
    const send = deliver
    let accepted = false
    deliver = async (bundle) => {
      accepted = (await send(bundle)).ok
      return { ok: false, code: 'timeout', message: 'Reply timed out' }
    }
    try {
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Reply timed out')
      expect(stub).toHaveBeenCalledOnce()
    } finally {
      stub.mockRestore()
      deliver = send
    }
    await quit(laptop)
    const { moveId } = (await studio.bots.get(BOT)).pendingMove!
    const marker = path.join(laptop.dir, 'state', `bot-received-${moveId}`)
    await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(accepted).toBe(false)
    laptop = await start('laptop', 'studio')
    expect(await has(laptop)).toBe(false)
    await studio.bots.moveHome(BOT, 'laptop')
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('requires a saved bot.json before acknowledging a move', async () => {
    const save = vi.spyOn(laptop.bots['storage'], 'saveBotConfig').mockResolvedValueOnce(undefined)
    try {
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow()
      expect(await has(laptop)).toBe(false)
      expect(await has(studio)).toBe(true)
    } finally {
      save.mockRestore()
    }
  })

  it.each(['pending', 'done'])('recovers a %s receipt without bot.json on retry', async (state) => {
    await loseReply()
    const { moveId } = (await studio.bots.get(BOT)).pendingMove!
    await quit(laptop)
    await rm(path.join(laptop.dir, 'bots', BOT, 'bot.json'))
    await writeFile(path.join(laptop.dir, 'state', `bot-received-${moveId}`), state)
    laptop = await start('laptop', 'studio')
    expect(await has(laptop)).toBe(false)
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    laptop = await restart(laptop, 'studio')
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('finishes a move when a temporary folder sweep runs after packing', async () => {
    await studio.bots.sweepTempFolders()
    await studio.bots.cleanWorkspace(BOT)
    const send = deliver
    deliver = async (bundle) => {
      expect(bundle.workspace).toEqual([])
      await studio.bots.sweepTempFolders()
      return send(bundle)
    }
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expect(await has(laptop)).toBe(true)
  })

  it('accepts a legacy transfer with plain files and no move id', async () => {
    // The old format cannot represent empty folders. Start with just a regular file.
    await studio.bots.cleanWorkspace(BOT)
    const send = deliver
    deliver = async (bundle) => {
      const bot = { ...bundle.bot }
      Reflect.deleteProperty(bot, 'moveId')
      expect(bundle.workspace).toMatchObject([{ path: 'legacy.txt', kind: 'file' }])
      const workspace = bundle.workspace.map(({ path, data }) => ({ path, data }))
      return send(botMoveBundle({ ...bundle, bot, workspace }))
    }
    await writeFile(path.join(studio.dir, 'bots', BOT, 'workspace', 'legacy.txt'), 'old')
    await studio.bots.moveHome(BOT, 'laptop')
    const file = path.join(laptop.dir, 'bots', BOT, 'workspace', 'legacy.txt')
    expect(await readFile(file, 'utf8')).toBe('old')
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('keeps an unrelated Bot with the same id separate', async () => {
    const bundle = await loseReply()
    await laptop.bots.delete(BOT, false)
    const replacement = { ...bundle, bot: { ...bundle.bot, name: 'Another' } }
    Reflect.deleteProperty(replacement.bot, 'moveId')
    await laptop.bots.moveIn(replacement, 'elsewhere')
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow()
    expect(await has(studio)).toBe(true)
    expect((await laptop.bots.get(BOT)).name).toBe('Another')
  })

  it('keeps the source when a move destination was deleted', async () => {
    await loseReply()
    await laptop.bots.delete(BOT, false)
    laptop = await restart(laptop, 'studio')
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow()
    expect(await has(studio)).toBe(true)
    expect(await has(laptop)).toBe(false)
  })

  it('retries a move interrupted before delivery', async () => {
    const send = deliver
    deliver = async () => ({ ok: false, code: 'offline', message: 'Disconnected' })
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Disconnected')
    expect((await studio.bots.get(BOT)).paused).toBe(true)
    deliver = send
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expect((await laptop.bots.get(BOT)).paused).toBe(false)
  })

  it('leaves the chats open when the other computer refuses', async () => {
    deliver = async () => ({ ok: false, message: 'No room' }) as BotRemoteAnswer
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('No room')
    expect((await studio.bots.get(BOT)).paused).toBe(false)
    expect(chatsOn(studio)).toEqual(['chat-blank', ...KEPT])
    expect(studio.sessions.botChatState('chat-main', BOT)).toBe('active')
    expect(studio.sessions.botChatState('chat-topic', BOT)).toBe('active')
    expect(studio.sessions.summary('chat-old').bot?.homeHostId ?? null).toBeNull()
  })

  it.each([
    ['before', false],
    ['after', true],
  ])('loses no chat when it stops %s the chats were put away', async (_when, kept) => {
    cut = async (keep) => {
      if (kept) await keep()
      throw new Error('Kettu stopped')
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Kettu stopped')
    expect(await has(laptop)).toBe(true)
    // What is on disk now is what a stop leaves behind.
    const left = JSON.parse(
      await readFile(path.join(studio.dir, 'bots', BOT, 'bot.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(left).toMatchObject({ paused: true, relocatedTo: { hostId: 'laptop', leaving: true } })

    cut = null
    studio = await restart(studio, 'laptop')
    await vi.waitFor(() => expectMoveFinished(studio))
    expectKept(studio)
  })

  it('finishes a move cut short when it is asked for again', async () => {
    cut = async () => {
      throw new Error('Disk is full')
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Disk is full')
    cut = null
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expectKept(studio)
  })

  it('has its chats again after moving back, however often it moves', async () => {
    for (let round = 0; round < 2; round++) {
      await studio.bots.moveHome(BOT, 'laptop')
      expectKept(studio)
      if (round === 1) studio = await restart(studio, 'laptop')
      await laptop.bots.moveHome(BOT, 'studio')
      expect(await has(laptop)).toBe(false)
      await expectReturned(studio)
    }
    studio = await restart(studio, 'laptop')
    await expectReturned(studio)
  })

  it('has its chats again when Kettu stopped while it was moving back', async () => {
    await studio.bots.moveHome(BOT, 'laptop')
    const back = vi.spyOn(studio.sessions.movedChats, 'giveBack')
    back.mockRejectedValue(new Error('Kettu stopped'))
    await laptop.bots.moveHome(BOT, 'studio')
    expect(chatsOn(studio)).toEqual(KEPT)
    studio = await restart(studio, 'laptop')
    await expectReturned(studio)
  })

  it('keeps them through deleting the Bot, until the user deletes one', async () => {
    await studio.bots.moveHome(BOT, 'laptop')
    await laptop.bots.delete(BOT, false)
    await studio.sessions.deleteBotSessions(BOT)
    await studio.sessions.releaseBotSessions(BOT, path.join(studio.dir, 'bots', BOT, 'workspace'))
    expectKept(studio)
    await studio.sessions.delete('chat-old')
    studio = await restart(studio, 'laptop')
    expect(chatsOn(studio)).toEqual(['chat-main', 'chat-topic'])
  })
})

describe('the work sessions of a Bot that moves (#9919)', () => {
  let computers: Record<string, Computer>

  /** The session of a job done on the studio computer. */
  const work = (id: string, requestId: string, over: Partial<SessionRecord['bot'] & object> = {}) =>
    record(id, {
      origin: 'bot_work',
      projectPath: path.join(root, 'app'),
      bot: {
        botId: BOT,
        role: 'work',
        requestId,
        homeHostId: null,
        botName: 'Mover',
        botHandle: 'mover',
        ...over,
      },
    })

  const request = (id: string, sessionId: string) =>
    ({
      id,
      botId: BOT,
      title: id,
      prompt: 'Work',
      source: { kind: 'main' },
      targetHostId: null,
      targetHostName: 'studio',
      targetPlatform: 'darwin',
      projectPath: path.join(root, 'app'),
      projectName: 'app',
      agentId: 'claude-code',
      model: null,
      scope: { level: 'write', web: true },
      worktree: false,
      branch: null,
      sessionId,
      status: 'delivered',
      summary: 'Done',
      error: null,
      dedupKey: null,
      createdAt: 10,
      updatedAt: 20,
      startedAt: 10,
      endedAt: 20,
      archivedAt: null,
    }) as unknown as BotRequest

  beforeEach(async () => {
    const seeded = await studioWithBot()
    await quit(seeded)
    const file = sessionsFile(seeded.dir, () => {})
    const { sessions } = await file.load()
    file.save({
      version: 1,
      sessions: [
        ...sessions,
        work('work-own', 'req-own'),
        // A copy of the Bot on another computer, which has the same id, sent this one.
        work('work-copy', 'req-copy', { homeHostId: 'office' }),
        work('work-other', 'req-other', { botId: 'bot-another', homeHostId: 'laptop' }),
      ],
    })
    await file.flush()
    const storage = new BotStorage(seeded.dir, () => {})
    await storage.saveRequests([request('req-own', 'work-own')], [])
    await storage.records.close()

    computers = {
      studio: await start('studio', 'laptop'),
      laptop: await start('laptop', 'attic'),
      attic: await start('attic', 'studio'),
    }
    deliver = to()
  })

  /** Hands a Bot over; a computer knows the sender by its device id, not by its host id. */
  const to = () => async (bundle: BotMoveBundle) => {
    try {
      const from = Object.values(computers).find((item) => item.name !== bundle.toHostId)!
      const view = await computers[bundle.toHostId]!.bots.moveIn(bundle, `device-${from.name}`)
      return { ok: true, data: view } as BotRemoteAnswer
    } catch (error) {
      return { ok: false, message: (error as Error).message } as BotRemoteAnswer
    }
  }

  /** `laptop` sees `attic` next, so the way home from there is set per test. */
  const reach = async (name: string, other: string) => {
    computers[name] = await restart(computers[name]!, other)
  }

  const homeOf = (id: string) => computers.studio!.sessions.botRefOf(id)?.homeHostId

  async function expectHome(): Promise<void> {
    const { bots, sessions } = computers.studio!
    expect(homeOf('work-own')).toBeNull()
    expect(sessions.isRemoteBotWork('work-own')).toBe(false)
    const [own] = (await bots.workOf(BOT)).filter((item) => item.id === 'req-own')
    expect(own).toMatchObject({ sessionId: 'work-own', targetHostId: null })
    await bots.update(BOT, { name: 'Renamed' })
    expect(sessions.botRefOf('work-own')?.botName).toBe('Renamed')
    expect(sessions.isRemoteBotWork('work-copy')).toBe(true)
    expect(sessions.botRefOf('work-copy')?.botName).toBe('Mover')
    expect(homeOf('work-other')).toBe('laptop')
  }

  function queueFailedDelivery(source: BotManager) {
    const item = source['requests'].get('req-own')!
    item.worktree = true
    item.branch = 'feature'
    item.delivery = {
      summary: 'Fix a bug',
      checks: [],
      checksMs: null,
      rule: 'Open a PR and wait for CI',
      steps: [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: 'done', pr: 42 },
        { kind: 'ci', state: 'failed' },
      ],
      base: 'dev',
      added: 2,
      removed: 1,
      files: 1,
      reportedAt: 20,
      triaging: true,
    }
    source['deliveryTriage'].markPending(item.id)
    source['pendingReports'].set(BOT, [item])
    return item
  }

  it('leaves delivery triage out of the bundle and keeps the report if the move fails', async () => {
    const source = computers.studio!.bots
    const item = queueFailedDelivery(source)
    const send = vi.fn<BotSessionBridge['sendMessage']>().mockResolvedValue(undefined)
    source['deps'].sessions.sendMessage = send
    deliver = async (bundle) => {
      expect(botDeliveryCanAct(bundle.requests[0]?.delivery)).toBe(true)
      return { ok: false, code: 'conflict', message: 'Move rejected' }
    }
    await expect(source.moveHome(BOT, 'laptop')).rejects.toThrow('Move rejected')
    expect(item.delivery?.triaging).toBe(true)
    await source['flushMainReports'](BOT)
    expect(send.mock.calls.map(([id]) => id)).toEqual(['chat-topic'])
  })

  it('makes a failed delivery actionable on retry of an older bundle with chat triage', async () => {
    const source = computers.studio!.bots
    const target = computers.laptop!.bots
    const item = queueFailedDelivery(source)
    deliver = async (bundle) => {
      const legacy = { ...bundle, requests: [{ ...item }] }
      // Interrupt the move after the Bot was saved, before its work reached the ledger.
      vi.spyOn(target['requests'], 'set').mockImplementationOnce(() => {
        throw new Error('Interrupted')
      })
      await expect(target.moveIn(legacy, 'device-studio')).rejects.toThrow('Interrupted')
      return { ok: true, data: await target.moveIn(legacy, 'device-studio') }
    }
    await source.moveHome(BOT, 'laptop')
    expect((await target.get(BOT)).needsYouCount).toBe(1)
    const [moved] = await target.workOf(BOT)
    expect(moved?.delivery?.triaging).toBeUndefined()
    expect(botDeliveryCanAct(moved?.delivery)).toBe(true)
  })

  it('resumes a paused Bot with its work history after a restart', async () => {
    await computers.studio!.bots.setPaused(BOT, true)
    deliver = async (bundle) => {
      await computers.laptop!.bots.moveIn(bundle, 'device-studio')
      return { ok: false, code: 'failed', message: 'Disconnected' }
    }
    await expect(computers.studio!.bots.moveHome(BOT, 'laptop')).rejects.toThrow('Disconnected')
    await reach('studio', 'laptop')
    await reach('laptop', 'studio')
    deliver = to()
    await computers.studio!.bots.moveHome(BOT, 'laptop')
    expect(homeOf('work-own')).toBe('laptop')
    expect((await computers.laptop!.bots.get(BOT)).paused).toBe(true)
    expect((await computers.laptop!.bots.workOf(BOT)).map((item) => item.id)).toEqual(['req-own'])
  })

  it('belong to it again once it is back, under the name it has by then', async () => {
    await computers.studio!.bots.moveHome(BOT, 'laptop')
    expect(homeOf('work-own')).toBe('laptop')
    await computers.laptop!.bots.update(BOT, { name: 'Traveller' })
    await reach('laptop', 'studio')
    await computers.laptop!.bots.moveHome(BOT, 'studio')
    expect(computers.studio!.sessions.botRefOf('work-own')?.botName).toBe('Traveller')
    await expectHome()
    await reach('studio', 'laptop')
    expect(homeOf('work-own')).toBeNull()
  })

  it('belong to it again when it comes back from a third computer', async () => {
    await computers.studio!.bots.moveHome(BOT, 'laptop')
    await computers.laptop!.bots.moveHome(BOT, 'attic')
    expect(homeOf('work-own')).toBe('laptop')
    await computers.attic!.bots.moveHome(BOT, 'studio')
    await expectHome()
  })

  it('belong to it again after a stop in the middle of moving back', async () => {
    await computers.studio!.bots.moveHome(BOT, 'laptop')
    await reach('laptop', 'studio')
    vi.spyOn(computers.studio!.sessions.movedChats, 'takeWorkBack').mockImplementation(() => {
      throw new Error('Kettu stopped')
    })
    await computers.laptop!.bots.moveHome(BOT, 'studio')
    expect(homeOf('work-own')).toBe('laptop')
    await reach('studio', 'laptop')
    await expectHome()
  })

  it('stay with the other computer until a move back that failed is tried again', async () => {
    await computers.studio!.bots.moveHome(BOT, 'laptop')
    await reach('laptop', 'studio')
    const { storage } = computers.studio!.bots as unknown as { storage: BotStorage }
    vi.spyOn(storage, 'saveRole').mockRejectedValueOnce(new Error('Disk is full'))
    await expect(computers.laptop!.bots.moveHome(BOT, 'studio')).rejects.toThrow('Disk is full')
    expect(homeOf('work-own')).toBe('laptop')
    await computers.laptop!.bots.moveHome(BOT, 'studio')
    await expectHome()
  })
})

describe('moving workspace entries, verification and pack avatars', () => {
  let studio: Computer
  let laptop: Computer

  beforeEach(async () => {
    studio = await studioWithBot()
    laptop = await start('laptop', 'studio')
    deliver = async (bundle) => {
      const to = bundle.toHostId === 'laptop' ? laptop : studio
      try {
        const view = await to.bots.moveIn(
          bundle,
          bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
        )
        return { ok: true, data: view }
      } catch (error) {
        return { ok: false, message: (error as Error).message } as BotRemoteAnswer
      }
    }
  })

  it('keeps automatic compaction notes and their temporary files out of exports and moves', async () => {
    const notes = path.join(studio.dir, 'bots', BOT, 'workspace', 'notes')
    await mkdir(notes, { recursive: true })
    const files = [
      'state-auto.md',
      'state-auto.chat.chat-a123.md',
      'state-auto.md.37ccf536-0f56-4dd3-a74a-ea1f23ee9367.tmp',
    ]
    for (const file of files) await writeFile(path.join(notes, file), 'private summary')
    await writeFile(path.join(notes, 'plan.md'), 'public')
    const zip = await JSZip.loadAsync((await studio.bots.export(BOT)).bytes)
    for (const file of files) expect(zip.file('space/notes/' + file)).toBeNull()
    expect(await zip.file('space/notes/plan.md')?.async('string')).toBe('public')
    await studio.bots.moveHome(BOT, 'laptop')
    expect(await readdir(path.join(laptop.dir, 'bots', BOT, 'workspace', 'notes'))).toEqual([
      'plan.md',
    ])
    expect(await readFile(path.join(notes, 'state-auto.md'), 'utf8')).toBe('private summary')
    await laptop.bots.moveHome(BOT, 'studio')
    const bots = path.join(studio.dir, 'bots')
    const kept = (await readdir(bots)).find((name) => name.startsWith(BOT + '.before-move.'))
    const local = path.join(bots, kept!, 'workspace', 'notes', 'state-auto.md')
    expect(await readFile(local, 'utf8')).toBe('private summary')
    expect(await readdir(notes)).toEqual(['plan.md'])
    expect(await readFile(path.join(notes, 'plan.md'), 'utf8')).toBe('public')
  })

  it('clears only chat media and local compact notes after the last chat is gone', async () => {
    const dir = path.join(studio.dir, 'bots', BOT)
    const space = path.join(dir, 'workspace')
    const notes = path.join(space, 'notes')
    await mkdir(notes, { recursive: true })
    const files = [
      path.join(space, 'chart.png'),
      path.join(notes, 'state-auto.md'),
      path.join(notes, 'state-auto.chat.chat-a123.md'),
      path.join(notes, 'state-auto.md.37ccf536-0f56-4dd3-a74a-ea1f23ee9367.tmp'),
    ]
    for (const file of files) await writeFile(file, 'local')
    await studio.bots.moveHome(BOT, 'laptop')
    const userNote = path.join(notes, 'state-auto-plan.md')
    await writeFile(userNote, 'keep')
    const storage = studio.bots['storage']
    await storage.deleteLeftDir(BOT)
    expect(await readFile(userNote, 'utf8')).toBe('keep')
    for (const file of files) expect(await readFile(file, 'utf8')).toBe('local')
    await rm(userNote)
    await storage.deleteLeftDir(BOT)
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves executable bits, empty directories and symlinks (without following outside targets)', async () => {
    const srcSpace = path.join(studio.dir, 'bots', BOT, 'workspace')
    const outsideFile = path.join(root, 'outside-secret.txt')
    await writeFile(outsideFile, 'do not copy outside contents')
    await writeFile(path.join(srcSpace, 'run.sh'), '#!/bin/sh\necho hi\n')
    await chmod(path.join(srcSpace, 'run.sh'), 0o755)
    await writeFile(path.join(srcSpace, 'note.txt'), 'plain text')
    await chmod(path.join(srcSpace, 'note.txt'), 0o644)
    await mkdir(path.join(srcSpace, 'empty-dir', 'nested-empty'), { recursive: true })
    await symlink('./note.txt', path.join(srcSpace, 'inside-link'))
    await symlink(outsideFile, path.join(srcSpace, 'outside-link'))
    await symlink('../note.txt', path.join(srcSpace, 'empty-dir', 'inside'))
    await symlink('../../../outside', path.join(srcSpace, 'empty-dir', 'nested-empty', 'link-out'))

    await studio.bots.moveHome(BOT, 'laptop')

    expect(await has(studio)).toBe(false)
    expect(await readdir(srcSpace)).toEqual([])

    const dstSpace = path.join(laptop.dir, 'bots', BOT, 'workspace')
    expect(await readFile(path.join(dstSpace, 'run.sh'), 'utf8')).toBe('#!/bin/sh\necho hi\n')
    expect((await lstat(path.join(dstSpace, 'run.sh'))).mode & 0o111).not.toBe(0)
    expect((await lstat(path.join(dstSpace, 'note.txt'))).mode & 0o111).toBe(0)
    expect((await lstat(path.join(dstSpace, 'empty-dir', 'nested-empty'))).isDirectory()).toBe(true)
    expect((await lstat(path.join(dstSpace, 'inside-link'))).isSymbolicLink()).toBe(true)
    expect(await readlink(path.join(dstSpace, 'empty-dir', 'inside'))).toBe('../note.txt')
    expect(await readdir(path.join(dstSpace, 'empty-dir', 'nested-empty'))).toEqual([])
    expect(
      studio.logs.some(({ message }) => message.includes('empty-dir/nested-empty/link-out')),
    ).toBe(true)
    expect(await readlink(path.join(dstSpace, 'inside-link'))).toBe('./note.txt')
    await expect(lstat(path.join(dstSpace, 'outside-link'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it.each(['0.1.109', '0.2.14', '0.2.15', '0.2.16', '0.2.17', '0.0.0', ''])(
    'refuses before sending any bytes without a verified Yuyu version (%s)',
    async (otherVersion) => {
      await quit(studio)
      studio = await start('studio', 'laptop', { otherVersion })
      const srcSpace = path.join(studio.dir, 'bots', BOT, 'workspace')
      await writeFile(path.join(srcSpace, 'run.sh'), '#!/bin/sh\necho ok\n')
      const sendSpy = vi.fn(deliver)
      deliver = sendSpy

      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/laptop/i)
      expect(sendSpy).not.toHaveBeenCalled()
      expect(await has(studio)).toBe(true)
      expect(await has(laptop)).toBe(false)
      expect(await readFile(path.join(srcSpace, 'run.sh'), 'utf8')).toBe('#!/bin/sh\necho ok\n')
    },
  )

  it('retires the local Bot while keeping the original folder when post-move verification mismatches', async () => {
    const cases: Array<[string, Record<string, unknown> | null]> = [
      ['missing verification', null],
      [
        'count',
        {
          workspace: [{ path: 'run.sh', kind: 'file', size: 18, executable: true }],
          memory: [],
          avatars: [],
          preservesExecutable: true,
        },
      ],
      [
        'size',
        {
          workspace: [
            { path: 'link', kind: 'symlink', linkTarget: './run.sh' },
            { path: 'run.sh', kind: 'file', size: 10, executable: true },
          ],
          memory: [],
          avatars: [],
          preservesExecutable: true,
        },
      ],
      [
        'symlink target',
        {
          workspace: [
            { path: 'link', kind: 'symlink', linkTarget: './other.sh' },
            { path: 'run.sh', kind: 'file', size: 18, executable: true },
          ],
          memory: [],
          avatars: [],
          preservesExecutable: true,
        },
      ],
      [
        'executable',
        {
          workspace: [
            { path: 'link', kind: 'symlink', linkTarget: './run.sh' },
            { path: 'run.sh', kind: 'file', size: 18, executable: false },
          ],
          memory: [],
          avatars: [],
          preservesExecutable: true,
        },
      ],
    ]

    for (const [label, moveVerification] of cases) {
      await quit(studio)
      await quit(laptop)
      await rm(path.join(root, 'studio'), { recursive: true, force: true })
      await rm(path.join(root, 'laptop'), { recursive: true, force: true })
      studio = await studioWithBot()
      laptop = await start('laptop', 'studio')

      const srcBotDir = path.join(studio.dir, 'bots', BOT)
      const srcSpace = path.join(srcBotDir, 'workspace')
      const srcMemory = path.join(studio.dir, 'memory', BOT)
      await mkdir(srcMemory, { recursive: true })
      await writeFile(path.join(srcMemory, 'note.md'), 'keep me')
      await writeFile(path.join(srcSpace, 'run.sh'), '#!/bin/sh\necho ok\n')
      await chmod(path.join(srcSpace, 'run.sh'), 0o755)
      await symlink('./run.sh', path.join(srcSpace, 'link'))

      // Target activates the Bot, then returns a mismatched (or absent) verification receipt.
      deliver = async (bundle) => {
        const view = await laptop.bots.moveIn(bundle, 'studio')
        return {
          ok: true,
          data: moveVerification
            ? { ...view, moveVerification }
            : { ...view, moveVerification: undefined },
        }
      }

      let caught: Error | null = null
      try {
        await studio.bots.moveHome(BOT, 'laptop')
      } catch (error) {
        caught = error as Error
      }
      expect(caught, label).not.toBeNull()
      expect(caught!.message, label).toContain('laptop')
      expect(caught!.message, label).toContain(srcBotDir)
      expect(await readdir(srcBotDir), label).not.toContain('move-out.json')

      // Only one Bot is active (on laptop), even after restarting studio, and original files stay on disk.
      expect(await has(laptop), label).toBe(true)
      expect(await has(studio), label).toBe(false)
      studio = await restart(studio, 'laptop')
      expect(await has(studio), label).toBe(false)
      expect(await readFile(path.join(srcSpace, 'run.sh'), 'utf8'), label).toBe(
        '#!/bin/sh\necho ok\n',
      )
      expect(await readlink(path.join(srcSpace, 'link')), label).toBe('./run.sh')
      expect(await readFile(path.join(srcMemory, 'note.md'), 'utf8'), label).toBe('keep me')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'skips special files and outside links in moves and exports',
    async () => {
      const space = path.join(studio.dir, 'bots', BOT, 'workspace')
      await mkdir(path.join(space, 'pipes'))
      execFileSync('mkfifo', [path.join(space, 'pipes', 'fifo')])
      await writeFile(path.join(space, 'keep.txt'), 'data')
      await symlink('../keep.txt', path.join(space, 'pipes', 'inside'))
      await symlink('../outside', path.join(space, 'outside'))
      const zip = await JSZip.loadAsync((await studio.bots.export(BOT)).bytes)
      expect(zip.file('space/pipes/fifo')).toBeNull()
      expect(zip.file('space/outside')).toBeNull()
      expect(await zip.file('space/pipes/inside')?.async('string')).toBe('../keep.txt')
      await studio.bots.moveHome(BOT, 'laptop')
      expect(studio.logs.some(({ message }) => message.includes('pipes/fifo'))).toBe(true)
      expect(await readdir(path.join(laptop.dir, 'bots', BOT, 'workspace', 'pipes'))).toEqual([
        'inside',
      ])
    },
  )

  it('skips links and executable checks when moving to a Windows host', async () => {
    await quit(studio)
    await quit(laptop)
    studio = await start('studio', 'laptop', { otherPlatform: 'win32' })
    laptop = await start('laptop', 'studio', { platform: 'win32' })

    const srcSpace = path.join(studio.dir, 'bots', BOT, 'workspace')
    await mkdir(path.join(srcSpace, '.git', 'hooks'), { recursive: true })
    await writeFile(
      path.join(srcSpace, '.git', 'hooks', 'pre-commit.sample'),
      '#!/bin/sh\nexit 0\n',
    )
    await chmod(path.join(srcSpace, '.git', 'hooks', 'pre-commit.sample'), 0o755)

    await mkdir(path.join(srcSpace, 'links'))
    await symlink('../.git/hooks/pre-commit.sample', path.join(srcSpace, 'links', 'win-link'))
    let capturedVerification: unknown = null
    deliver = async (bundle) => {
      const view = await laptop.bots.moveIn(bundle, 'studio')
      capturedVerification = view.moveVerification
      return { ok: true, data: view }
    }

    await studio.bots.moveHome(BOT, 'laptop')
    expect(await has(studio)).toBe(false)
    expect(await has(laptop)).toBe(true)
    expect(capturedVerification).toMatchObject({ preservesExecutable: false })
    expect(
      await readFile(
        path.join(laptop.dir, 'bots', BOT, 'workspace', '.git', 'hooks', 'pre-commit.sample'),
        'utf8',
      ),
    ).toBe('#!/bin/sh\nexit 0\n')

    expect(await readdir(path.join(laptop.dir, 'bots', BOT, 'workspace', 'links'))).toEqual([])
  })

  it('cleans up on symlink permission failure from an older sender on a Windows host', async () => {
    await quit(studio)
    await quit(laptop)
    await rm(path.join(root, 'studio'), { recursive: true, force: true })
    await rm(path.join(root, 'laptop'), { recursive: true, force: true })
    studio = await studioWithBot()
    laptop = await start('laptop', 'studio', { platform: 'win32' })
    const srcSpace2 = path.join(studio.dir, 'bots', BOT, 'workspace')
    await writeFile(path.join(srcSpace2, 'keep.txt'), 'data')
    await symlink('./keep.txt', path.join(srcSpace2, 'win-link'))

    const { storage: targetStorage } = laptop.bots as unknown as { storage: BotStorage }
    vi.spyOn(targetStorage, 'createSymlink').mockRejectedValueOnce(
      Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' }),
    )
    deliver = async (bundle) => {
      try {
        const view = await laptop.bots.moveIn(bundle, 'studio')
        return { ok: true, data: view }
      } catch (error) {
        return { ok: false, message: (error as Error).message } as BotRemoteAnswer
      }
    }

    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/win-link.*Developer Mode/i)
    expect(await has(studio)).toBe(true)
    expect(await has(laptop)).toBe(false)
    await expect(stat(path.join(laptop.dir, 'bots', BOT))).rejects.toThrow()
    expect(await readFile(path.join(srcSpace2, 'keep.txt'), 'utf8')).toBe('data')
  })

  it('checks relative link targets against the folder and destination platform', () => {
    const check = (linkTarget: string, platform: Platform = 'linux') =>
      validateMoveFiles([{ path: 'dir/link', kind: 'symlink', data: '', linkTarget }], {
        allowSymlinks: true,
        platform,
      })
    for (const target of ['/absolute', '../../outside', '../x/../../outside']) {
      expect(() => check(target)).toThrow(/symlink target/i)
    }
    for (const target of ['../a:b', '../a\\b']) {
      expect(() => check(target)).not.toThrow()
      expect(() => check(target, 'win32')).toThrow(/symlink target/i)
    }
    expect(() => check('../inside', 'win32')).not.toThrow()
  })

  it('rejects symlink writes unless opted in and blocks symlink-prefix traversal in writeMoveFiles', async () => {
    const dest = path.join(root, 'write-guard')
    await expect(
      writeMoveFiles(dest, [{ path: 'link', kind: 'symlink', data: '', linkTarget: '/etc/hosts' }]),
    ).rejects.toThrow(/Symlinks are not allowed/i)
    await expect(
      writeMoveFiles(
        dest,
        [
          { path: 'escape', kind: 'symlink', data: '', linkTarget: './other' },
          { path: 'escape/evil.txt', kind: 'file', data: Buffer.from('x').toString('base64') },
        ],
        { allowSymlinks: true },
      ),
    ).rejects.toThrow(/collides/i)

    const validated = botMoveBundle({
      toHostId: 'laptop',
      bot: { id: BOT },
      roleMarkdown: '# Role',
      avatar: { fileName: 'avatar-idle.abc.svg', data: Buffer.from('<svg/>').toString('base64') },
      avatarFiles: [
        { fileName: 'avatar-idle.abc.svg', data: Buffer.from('<svg/>').toString('base64') },
        { fileName: 'avatar-work.def.svg', data: Buffer.from('<svg/>').toString('base64') },
      ],
      memory: [],
      workspace: [
        { path: 'empty.txt', kind: 'file', data: '', mode: 0o644 },
        {
          path: 'run.sh',
          kind: 'file',
          data: Buffer.from('#!/bin/sh').toString('base64'),
          mode: 0o755,
        },
        { path: 'link', kind: 'symlink', data: '', linkTarget: '../outside' },
        { path: 'empty-dir', kind: 'dir', data: '' },
      ],
      requests: [],
    })
    expect(validated.avatarFiles).toHaveLength(2)
    expect(validated.workspace).toHaveLength(4)
    expect(validated.workspace[1]?.mode).toBe(0o755)
    expect(validated.workspace[2]?.linkTarget).toBe('../outside')
    expect(validated.workspace[3]?.kind).toBe('dir')
    expect(() => validateMoveFiles(validated.workspace, { allowSymlinks: true })).toThrow(
      /symlink target/i,
    )
  })

  it('moves and exports all files of a pack avatar including states, rig and rig assets', async () => {
    const svgIdle =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="36" fill="currentColor"/></svg>'
    const svgWork =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="20" y="20" width="60" height="60" fill="currentColor"/></svg>'
    const enc = (s: string) => new TextEncoder().encode(s)
    const manifest = {
      format: 1,
      id: 'rig-pack',
      version: '1.0.0',
      name: 'Rig Pack',
      description: 'Rigged avatar pack.',
      avatars: [
        {
          id: 'ghost',
          name: 'Ghost',
          mode: 'fullBleed',
          states: {
            idle: 'assets/ghost-idle.svg',
            working: 'assets/ghost-work.svg',
          },
          rig: {
            v: 1,
            box: [0, 0, 128, 128],
            bg: '#F4F0FF',
            body: {
              o: [64, 78],
              shapes: [{ k: 'sprite', asset: 'assets/ghost-body.svg', x: 0, y: 0, w: 128, h: 128 }],
            },
            face: {
              kind: 'pill-morph',
              fill: '#FFFFFF',
              ex: 70,
              ey: 62,
              sp: 22,
              idleTilt: [-13, -11],
            },
          },
        },
      ],
    }
    const installed = await studio.bots.avatarPacks.installFromFiles(
      [
        { path: 'avatars.json', bytes: enc(JSON.stringify(manifest)) },
        { path: 'assets/ghost-idle.svg', bytes: enc(svgIdle) },
        { path: 'assets/ghost-work.svg', bytes: enc(svgWork) },
        { path: 'assets/ghost-body.svg', bytes: enc(svgWork) },
      ],
      { kind: 'local', path: '/tmp/rig-pack' },
    )
    expect(installed.ok).toBe(true)
    const applied = await studio.bots.avatars.applyPack(BOT, 'rig-pack', 'ghost')
    expect(applied.avatar.kind).toBe('pack')
    if (applied.avatar.kind !== 'pack') return
    const expectedFiles = [
      applied.avatar.file,
      applied.avatar.stateFiles!.working!,
      applied.avatar.rigFile!,
      ...applied.avatar.rigAssets!,
    ]

    // Export zip must contain all pack avatar files.
    const exported = await studio.bots.export(BOT)
    const zip = await JSZip.loadAsync(exported.bytes)
    for (const fileName of expectedFiles) {
      expect(zip.file(fileName)).not.toBeNull()
    }

    // Moving to laptop must bring all pack avatar files (even when laptop has no pack installed).
    await studio.bots.moveHome(BOT, 'laptop')
    const moved = await laptop.bots.get(BOT)
    expect(moved.avatar).toEqual(applied.avatar)
    for (const fileName of expectedFiles) {
      const dataUrl = await laptop.bots.avatars.read(BOT, fileName)
      expect(dataUrl).not.toBeNull()
    }
  })

  it('sets aside a previously kept folder and memory on move-back without losing files or creating a duplicate Bot', async () => {
    const srcBotDir = path.join(studio.dir, 'bots', BOT)
    const srcSpace = path.join(srcBotDir, 'workspace')
    const srcMemory = path.join(studio.dir, 'memory', BOT)
    await mkdir(srcMemory, { recursive: true })
    await writeFile(path.join(srcSpace, 'note.txt'), 'v1')
    await writeFile(path.join(srcMemory, 'mem.md'), 'old mem')

    // Move away with a tampered verification receipt so studio retires the Bot while keeping files.
    deliver = async (bundle) => {
      const view = await laptop.bots.moveIn(bundle, 'studio')
      return { ok: true, data: { ...view, moveVerification: undefined } }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/laptop/)
    expect(await has(studio)).toBe(false)
    expect(await has(laptop)).toBe(true)

    // Extra user files left in studio's kept copy, while laptop moves forward to v2.
    await writeFile(path.join(srcSpace, 'extra-kept.txt'), 'from-old-copy')
    await writeFile(path.join(srcMemory, 'extra-mem.md'), 'old-extra-mem')
    await writeFile(path.join(laptop.dir, 'bots', BOT, 'workspace', 'note.txt'), 'v2')
    await writeFile(path.join(laptop.dir, 'memory', BOT, 'mem.md'), 'new mem')

    // Restore normal delivery and move back to studio.
    deliver = async (bundle) => {
      const to = bundle.toHostId === 'laptop' ? laptop : studio
      try {
        const view = await to.bots.moveIn(
          bundle,
          bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
        )
        return { ok: true, data: view }
      } catch (error) {
        return { ok: false, message: (error as Error).message } as BotRemoteAnswer
      }
    }

    await laptop.bots.moveHome(BOT, 'studio')

    expect(await has(laptop)).toBe(false)
    expect(await has(studio)).toBe(true)
    expect(await readFile(path.join(srcSpace, 'note.txt'), 'utf8')).toBe('v2')
    await expect(stat(path.join(srcSpace, 'extra-kept.txt'))).rejects.toThrow()
    expect(await readFile(path.join(srcMemory, 'mem.md'), 'utf8')).toBe('new mem')
    await expect(stat(path.join(srcMemory, 'extra-mem.md'))).rejects.toThrow()

    // Old folders are kept alongside under timestamped names that cannot be read as Bots or memory layers.
    const botBackups = (await readdir(path.join(studio.dir, 'bots'))).filter((name) =>
      name.startsWith(`${BOT}.before-move.`),
    )
    const memBackups = (await readdir(path.join(studio.dir, 'memory'))).filter((name) =>
      name.startsWith(`${BOT}.before-move.`),
    )
    expect(botBackups).toHaveLength(1)
    expect(memBackups).toHaveLength(1)
    expect(BOT_ID_RE.test(botBackups[0]!)).toBe(false)
    expect(isValidBotMemoryId(memBackups[0]!)).toBe(false)

    const keptBotDir = path.join(studio.dir, 'bots', botBackups[0]!)
    const keptMemDir = path.join(studio.dir, 'memory', memBackups[0]!)
    expect(await readFile(path.join(keptBotDir, 'workspace', 'note.txt'), 'utf8')).toBe('v1')
    expect(await readFile(path.join(keptBotDir, 'workspace', 'extra-kept.txt'), 'utf8')).toBe(
      'from-old-copy',
    )
    expect((await stat(path.join(keptBotDir, 'bot.moved.json'))).isFile()).toBe(true)
    expect(await readFile(path.join(keptMemDir, 'mem.md'), 'utf8')).toBe('old mem')
    expect(await readFile(path.join(keptMemDir, 'extra-mem.md'), 'utf8')).toBe('old-extra-mem')
    expect(studio.logs.some((entry) => entry.message.includes(keptBotDir))).toBe(true)
    expect(studio.logs.some((entry) => entry.message.includes(keptMemDir))).toBe(true)

    // Restarting studio must NOT load the kept backup folder as a second Bot.
    studio = await restart(studio, 'laptop')
    expect((await studio.bots.list()).bots.map((b) => b.id)).toEqual([BOT])
  })

  it('restores the kept folder and memory verbatim when move-back fails during write or verification', async () => {
    for (const mode of ['write-failure', 'verify-failure'] as const) {
      await quit(studio)
      await quit(laptop)
      await rm(path.join(root, 'studio'), { recursive: true, force: true })
      await rm(path.join(root, 'laptop'), { recursive: true, force: true })
      studio = await studioWithBot()
      laptop = await start('laptop', 'studio')

      const srcBotDir = path.join(studio.dir, 'bots', BOT)
      const srcSpace = path.join(srcBotDir, 'workspace')
      const srcMemory = path.join(studio.dir, 'memory', BOT)
      await mkdir(srcMemory, { recursive: true })
      await writeFile(path.join(srcSpace, 'note.txt'), 'v1')
      await writeFile(path.join(srcMemory, 'mem.md'), 'old mem')

      // Move away keeping original files on studio.
      deliver = async (bundle) => {
        const view = await laptop.bots.moveIn(bundle, 'studio')
        return { ok: true, data: { ...view, moveVerification: undefined } }
      }
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/laptop/)

      await writeFile(path.join(srcSpace, 'extra-kept.txt'), 'must-survive')
      await writeFile(path.join(srcMemory, 'extra-mem.md'), 'mem-must-survive')
      await writeFile(path.join(laptop.dir, 'bots', BOT, 'workspace', 'note.txt'), 'v2')
      await writeFile(path.join(laptop.dir, 'memory', BOT, 'mem.md'), 'new mem')

      const { storage: studioStorage } = studio.bots as unknown as { storage: BotStorage }
      if (mode === 'write-failure') {
        vi.spyOn(studioStorage, 'saveRole').mockRejectedValueOnce(new Error('Disk is full'))
      } else {
        // Inject an unexpected file during saveRole so post-write verification detects a mismatch.
        const realSaveRole = studioStorage.saveRole.bind(studioStorage)
        vi.spyOn(studioStorage, 'saveRole').mockImplementationOnce(async (...args) => {
          const snap = await realSaveRole(...args)
          await writeFile(path.join(srcSpace, 'unexpected.txt'), 'corrupt')
          return snap
        })
      }

      deliver = async (bundle) => {
        const to = bundle.toHostId === 'laptop' ? laptop : studio
        try {
          const view = await to.bots.moveIn(
            bundle,
            bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
          )
          return { ok: true, data: view }
        } catch (error) {
          return { ok: false, message: (error as Error).message } as BotRemoteAnswer
        }
      }

      await expect(laptop.bots.moveHome(BOT, 'studio'), mode).rejects.toThrow(
        mode === 'write-failure' ? /Disk is full/ : /verification failed/i,
      )
      expect(await has(laptop), mode).toBe(true)
      expect(await has(studio), mode).toBe(false)

      // Kept folders are restored verbatim at their original paths with no leftover backup dirs.
      expect(await readFile(path.join(srcSpace, 'note.txt'), 'utf8'), mode).toBe('v1')
      expect(await readFile(path.join(srcSpace, 'extra-kept.txt'), 'utf8'), mode).toBe(
        'must-survive',
      )
      await expect(stat(path.join(srcSpace, 'unexpected.txt')), mode).rejects.toThrow()
      expect((await stat(path.join(srcBotDir, 'bot.moved.json'))).isFile(), mode).toBe(true)
      await expect(stat(path.join(srcBotDir, 'bot.json')), mode).rejects.toThrow()
      expect(await readFile(path.join(srcMemory, 'mem.md'), 'utf8'), mode).toBe('old mem')
      expect(await readFile(path.join(srcMemory, 'extra-mem.md'), 'utf8'), mode).toBe(
        'mem-must-survive',
      )
      expect(
        (await readdir(path.join(studio.dir, 'bots'))).filter((n) =>
          n.startsWith(`${BOT}.before-move.`),
        ),
        mode,
      ).toEqual([])
      expect(
        (await readdir(path.join(studio.dir, 'memory'))).filter((n) =>
          n.startsWith(`${BOT}.before-move.`),
        ),
        mode,
      ).toEqual([])
    }
  })

  it('stops without writing or deleting when setting aside an existing folder or memory fails', async () => {
    for (const failOn of ['botDir', 'memoryDir'] as const) {
      await quit(studio)
      await quit(laptop)
      await rm(path.join(root, 'studio'), { recursive: true, force: true })
      await rm(path.join(root, 'laptop'), { recursive: true, force: true })
      studio = await studioWithBot()
      laptop = await start('laptop', 'studio')

      const srcBotDir = path.join(studio.dir, 'bots', BOT)
      const srcSpace = path.join(srcBotDir, 'workspace')
      const srcMemory = path.join(studio.dir, 'memory', BOT)
      await mkdir(srcMemory, { recursive: true })
      await writeFile(path.join(srcSpace, 'note.txt'), 'v1')
      await writeFile(path.join(srcMemory, 'mem.md'), 'old mem')

      deliver = async (bundle) => {
        const view = await laptop.bots.moveIn(bundle, 'studio')
        return { ok: true, data: { ...view, moveVerification: undefined } }
      }
      await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/laptop/)
      await writeFile(path.join(laptop.dir, 'bots', BOT, 'workspace', 'note.txt'), 'v2')

      const { storage: studioStorage } = studio.bots as unknown as { storage: BotStorage }
      const realRename = studioStorage.renamePath.bind(studioStorage)
      const saveSpy = vi.spyOn(studioStorage, 'saveBotConfig')
      vi.spyOn(studioStorage, 'renamePath').mockImplementation(async (from, to) => {
        if (failOn === 'botDir' && from === srcBotDir) {
          throw Object.assign(new Error('EBUSY: folder is locked'), { code: 'EBUSY' })
        }
        if (failOn === 'memoryDir' && from === srcMemory) {
          throw Object.assign(new Error('EBUSY: memory is locked'), { code: 'EBUSY' })
        }
        return realRename(from, to)
      })

      deliver = async (bundle) => {
        const to = bundle.toHostId === 'laptop' ? laptop : studio
        try {
          const view = await to.bots.moveIn(
            bundle,
            bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
          )
          return { ok: true, data: view }
        } catch (error) {
          return { ok: false, message: (error as Error).message } as BotRemoteAnswer
        }
      }

      await expect(laptop.bots.moveHome(BOT, 'studio'), failOn).rejects.toThrow(/EBUSY/)
      expect(saveSpy, failOn).not.toHaveBeenCalled()
      expect(await has(laptop), failOn).toBe(true)
      expect(await has(studio), failOn).toBe(false)
      expect(await readFile(path.join(srcSpace, 'note.txt'), 'utf8'), failOn).toBe('v1')
      expect(await readFile(path.join(srcMemory, 'mem.md'), 'utf8'), failOn).toBe('old mem')
      expect(
        (await readdir(path.join(studio.dir, 'bots'))).filter((n) =>
          n.startsWith(`${BOT}.before-move.`),
        ),
        failOn,
      ).toEqual([])
    }
  })

  it('keeps the backup intact and logs a warning if restoring after a failed moveIn also fails', async () => {
    const srcBotDir = path.join(studio.dir, 'bots', BOT)
    const srcSpace = path.join(srcBotDir, 'workspace')
    await writeFile(path.join(srcSpace, 'note.txt'), 'precious')

    deliver = async (bundle) => {
      const view = await laptop.bots.moveIn(bundle, 'studio')
      return { ok: true, data: { ...view, moveVerification: undefined } }
    }
    await expect(studio.bots.moveHome(BOT, 'laptop')).rejects.toThrow(/laptop/)

    const { storage: studioStorage } = studio.bots as unknown as { storage: BotStorage }
    const realRename = studioStorage.renamePath.bind(studioStorage)
    vi.spyOn(studioStorage, 'saveRole').mockRejectedValueOnce(new Error('Write failed'))
    vi.spyOn(studioStorage, 'renamePath').mockImplementation(async (from, to) => {
      // Allow setting aside, then fail the rollback rename back to srcBotDir.
      if (to === srcBotDir) {
        throw Object.assign(new Error('EBUSY: cannot restore'), { code: 'EBUSY' })
      }
      return realRename(from, to)
    })

    deliver = async (bundle) => {
      const to = bundle.toHostId === 'laptop' ? laptop : studio
      try {
        const view = await to.bots.moveIn(
          bundle,
          bundle.toHostId === 'laptop' ? 'studio' : 'laptop',
        )
        return { ok: true, data: view }
      } catch (error) {
        return { ok: false, message: (error as Error).message } as BotRemoteAnswer
      }
    }

    await expect(laptop.bots.moveHome(BOT, 'studio')).rejects.toThrow(/Write failed/)
    const backups = (await readdir(path.join(studio.dir, 'bots'))).filter((n) =>
      n.startsWith(`${BOT}.before-move.`),
    )
    expect(backups).toHaveLength(1)
    expect(
      await readFile(path.join(studio.dir, 'bots', backups[0]!, 'workspace', 'note.txt'), 'utf8'),
    ).toBe('precious')
    expect(
      studio.logs.some(
        (entry) => entry.level === 'warn' && entry.message.includes('kept backup in place'),
      ),
    ).toBe(true)
  })

  it('rejects Windows reserved names, trailing dots/spaces, and case-folded/NFC collisions before writing (#11628)', async () => {
    // Platform-aware safe path checks.
    for (const badWin of [
      'CON',
      'con.txt',
      'dir/AUX.log',
      'AUX .txt',
      'NUL',
      'PRN.md',
      'COM1',
      'lpt9.tar.gz',
      'COM\u00b9',
      'a./x',
      'foo.',
      'foo ',
      'dir /bar.txt',
      'bad:name.txt',
      'bad?name.txt',
    ]) {
      expect(isSafeMovePath(badWin, 'win32'), badWin).toBe(false)
    }
    for (const okWin of [
      'console.txt',
      'auxiliary.md',
      '.hidden/file.txt',
      'a.b/c.txt',
      'COM10.txt',
    ]) {
      expect(isSafeMovePath(okWin, 'win32'), okWin).toBe(true)
    }
    expect(isSafeMovePath('CON', 'linux')).toBe(true)
    expect(isSafeMovePath('a./x', 'linux')).toBe(true)
    expect(() =>
      validateMoveFiles(
        [
          { path: 'A.txt', kind: 'file', data: '' },
          { path: 'a.txt', kind: 'file', data: '' },
          { path: 'CON', kind: 'file', data: '' },
          { path: 'a./x', kind: 'file', data: '' },
        ],
        { platform: 'linux' },
      ),
    ).not.toThrow()

    const b64 = (text: string) => Buffer.from(text).toString('base64')

    // Case-folded duplicate files on win32 and darwin: reject naming both paths and write nothing.
    for (const platform of ['win32', 'darwin'] as const) {
      const dest = path.join(root, `case-dup-${platform}`)
      await expect(
        writeMoveFiles(
          dest,
          [
            { path: 'ok.txt', kind: 'file', data: b64('ok') },
            { path: 'A.txt', kind: 'file', data: b64('upper') },
            { path: 'a.txt', kind: 'file', data: b64('lower') },
          ],
          { platform },
        ),
      ).rejects.toThrow(/A\.txt.*a\.txt/)
      await expect(stat(dest)).rejects.toThrow()

      // Unicode NFC vs NFD equivalence (including mixed case).
      const unicodeDest = path.join(root, `unicode-dup-${platform}`)
      const nfc = 'caf\u00e9.txt'
      const nfd = 'Cafe\u0301.txt'
      await expect(
        writeMoveFiles(
          unicodeDest,
          [
            { path: 'ok.txt', kind: 'file', data: b64('ok') },
            { path: nfc, kind: 'file', data: b64('nfc') },
            { path: nfd, kind: 'file', data: b64('nfd') },
          ],
          { platform },
        ),
      ).rejects.toThrow(new RegExp(`${nfc}.*${nfd}`))
      await expect(stat(unicodeDest)).rejects.toThrow()

      // Conflicting directory casing and case-folded entry/prefix collisions.
      const dirDest = path.join(root, `dir-dup-${platform}`)
      await expect(
        writeMoveFiles(
          dirDest,
          [
            { path: 'ok.txt', kind: 'file', data: b64('ok') },
            { path: 'Dir/one.txt', kind: 'file', data: b64('1') },
            { path: 'dir/two.txt', kind: 'file', data: b64('2') },
          ],
          { platform },
        ),
      ).rejects.toThrow(/Dir\/one\.txt.*dir\/two\.txt/)
      await expect(stat(dirDest)).rejects.toThrow()

      const prefixDest = path.join(root, `prefix-dup-${platform}`)
      await expect(
        writeMoveFiles(
          prefixDest,
          [
            { path: 'Dir', kind: 'file', data: b64('file') },
            { path: 'dir/child.txt', kind: 'file', data: b64('child') },
          ],
          { platform },
        ),
      ).rejects.toThrow(/dir\/child\.txt.*Dir/)
      await expect(stat(prefixDest)).rejects.toThrow()
    }

    // Windows reserved names and trailing dot/space reject whole batch without writing earlier files.
    for (const [label, badPath] of [
      ['reserved', 'dir/CON.txt'],
      ['trailing-dot', 'a./x'],
      ['trailing-space', 'dir /file.txt'],
    ] as const) {
      const dest = path.join(root, `win-bad-${label}`)
      await expect(
        writeMoveFiles(
          dest,
          [
            { path: 'ok.txt', kind: 'file', data: b64('ok') },
            { path: badPath, kind: 'file', data: b64('bad') },
          ],
          { platform: 'win32' },
        ),
      ).rejects.toThrow(new RegExp(badPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      await expect(stat(dest)).rejects.toThrow()
    }
  })

  it('validates importWorkspaceFiles and moveIn whole-batch before writing on win32 and darwin (#11628)', async () => {
    const b64 = (text: string) => Buffer.from(text).toString('base64')
    const winHost = await start('win-import', 'studio', { platform: 'win32' })
    const macHost = await start('mac-import', 'studio', { platform: 'darwin' })

    const winBot = await winHost.bots.create({
      name: 'WinBot',
      handle: 'winbot',
      agentId: 'claude-code',
    })
    const winSpace = path.join(winHost.dir, 'bots', winBot.id, 'workspace')
    await expect(
      winHost.bots.importWorkspaceFiles(winBot.id, [
        { path: 'first.txt', kind: 'file', data: b64('first') },
        { path: 'Report.md', kind: 'file', data: b64('upper') },
        { path: 'report.md', kind: 'file', data: b64('lower') },
      ]),
    ).rejects.toThrow(/Report\.md.*report\.md/)
    expect(await readdir(winSpace).catch(() => [])).toEqual([])

    await expect(
      winHost.bots.importWorkspaceFiles(winBot.id, [
        { path: 'first.txt', kind: 'file', data: b64('first') },
        { path: 'CON', kind: 'file', data: b64('reserved') },
      ]),
    ).rejects.toThrow(/CON/)
    expect(await readdir(winSpace).catch(() => [])).toEqual([])

    const macBot = await macHost.bots.create({
      name: 'MacBot',
      handle: 'macbot',
      agentId: 'claude-code',
    })
    const macSpace = path.join(macHost.dir, 'bots', macBot.id, 'workspace')
    const nfc = 're\u0301sume\u0301.md'.normalize('NFC')
    const nfd = 're\u0301sume\u0301.md'.normalize('NFD')
    await expect(
      macHost.bots.importWorkspaceFiles(macBot.id, [
        { path: 'first.txt', kind: 'file', data: b64('first') },
        { path: nfc, kind: 'file', data: b64('nfc') },
        { path: nfd, kind: 'file', data: b64('nfd') },
      ]),
    ).rejects.toThrow(new RegExp(`${nfc}.*${nfd}`))
    expect(await readdir(macSpace).catch(() => [])).toEqual([])

    // moveIn checks both workspace and memory before writing bot config or workspace files.
    const movedBotId = 'bot-move11628'
    const baseBundle: BotMoveBundle = {
      toHostId: 'win-import',
      bot: {
        id: movedBotId,
        name: 'Moved',
        handle: 'moved11628',
        description: '',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        limits: { ...DEFAULT_BOT_LIMITS },
        grants: [],
        paused: false,
        mainSessionId: null,
        chats: [],
        unread: false,
        createdAt: 1,
        updatedAt: 1,
      },
      roleMarkdown: '# Role',
      avatar: null,
      avatarFiles: [],
      workspace: [{ path: 'clean.txt', kind: 'file', data: b64('clean') }],
      memory: [
        { path: 'Note.md', kind: 'file', data: b64('one') },
        { path: 'note.md', kind: 'file', data: b64('two') },
      ],
      requests: [],
    }
    await expect(winHost.bots.moveIn(baseBundle, 'studio')).rejects.toThrow(/Note\.md.*note\.md/)
    await expect(stat(path.join(winHost.dir, 'bots', movedBotId))).rejects.toThrow()
    await expect(stat(path.join(winHost.dir, 'memory', 'bots', movedBotId))).rejects.toThrow()

    await expect(
      winHost.bots.moveIn(
        {
          ...baseBundle,
          memory: [],
          avatarFiles: [
            { fileName: 'Avatar.svg', data: b64('<svg/>') },
            { fileName: 'avatar.svg', data: b64('<svg/>') },
          ],
        },
        'studio',
      ),
    ).rejects.toThrow(/Avatar\.svg.*avatar\.svg/)
    await expect(
      winHost.bots.moveIn(
        {
          ...baseBundle,
          memory: [],
          avatarFiles: [{ fileName: 'bot.json', data: b64('{}') }],
        },
        'studio',
      ),
    ).rejects.toThrow(/Unsafe avatar filename/)
    await expect(stat(path.join(winHost.dir, 'bots', movedBotId))).rejects.toThrow()
  })

  it('rejects extended Windows reserved names, oversized segments, and full case-fold collisions whole-batch', async () => {
    const b64 = (text: string) => Buffer.from(text).toString('base64')

    // Additional Windows reserved names (CONIN$, CONOUT$, CLOCK$, superscript COM/LPT).
    for (const badWin of [
      'CONIN$',
      'conin$.txt',
      'dir/CONOUT$.log',
      'CLOCK$',
      'clock$ .md',
      'COM\u00b9',
      'COM\u00b2.txt',
      'LPT\u00b3.log',
    ]) {
      expect(isSafeMovePath(badWin, 'win32'), badWin).toBe(false)
      expect(isSafeMovePath(badWin, 'linux'), badWin).toBe(true)
    }

    // Per-segment limits: 255 UTF-8 bytes on linux; 255 UTF-16 code units on win32/darwin
    // (empirically verified on macOS APFS: 255 CJK / 765 UTF-8 bytes and 127 emoji + 'a' / 255 UTF-16
    // units succeed; 256 CJK and 128 emoji fail with ENAMETOOLONG).
    const cjk85 = '\u4e2d'.repeat(85) // 85 UTF-16 units, 255 UTF-8 bytes
    const cjk86 = '\u4e2d'.repeat(86) // 86 UTF-16 units, 258 UTF-8 bytes
    const cjk255 = '\u4e2d'.repeat(255) // 255 UTF-16 units, 765 UTF-8 bytes
    const cjk256 = '\u4e2d'.repeat(256) // 256 UTF-16 units, 768 UTF-8 bytes
    const emoji127 = '\u{1f600}'.repeat(127) // 254 UTF-16 units, 508 UTF-8 bytes
    const emoji128 = '\u{1f600}'.repeat(128) // 256 UTF-16 units, 512 UTF-8 bytes
    expect(isSafeMovePath('a'.repeat(255), 'linux')).toBe(true)
    expect(isSafeMovePath('a'.repeat(256), 'linux')).toBe(false)
    expect(isSafeMovePath(cjk85, 'linux')).toBe(true)
    expect(isSafeMovePath(cjk86, 'linux')).toBe(false)
    for (const platform of ['win32', 'darwin'] as const) {
      expect(isSafeMovePath('a'.repeat(255), platform), platform).toBe(true)
      expect(isSafeMovePath('a'.repeat(256), platform), platform).toBe(false)
      expect(isSafeMovePath(cjk86, platform), platform).toBe(true)
      expect(isSafeMovePath(cjk255, platform), platform).toBe(true)
      expect(isSafeMovePath(cjk256, platform), platform).toBe(false)
      expect(isSafeMovePath(emoji127, platform), platform).toBe(true)
      expect(isSafeMovePath(emoji128, platform), platform).toBe(false)
    }

    // 1-to-1 Unicode case-folding collisions on both win32 (NTFS $UpCase) and darwin (APFS).
    const simpleFoldPairs: readonly [string, string][] = [
      ['\u017f.txt', 'S.txt'], // long s vs S
      ['\u03c2.txt', '\u03c3.txt'], // final sigma vs sigma
      ['\u03b1\u03c2', '\u03b1\u03c3'], // word-final sigma vs medial sigma
      ['\u00df.txt', '\u1e9e.txt'], // sharp s vs capital sharp s
      ['\u00b5.txt', '\u03bc.txt'], // micro sign vs Greek mu
      ['\u212a.txt', 'k.txt'], // Kelvin sign vs k
    ]
    for (const [first, second] of simpleFoldPairs) {
      expect(() =>
        validateMoveFiles(
          [
            { path: first, kind: 'file', data: '' },
            { path: second, kind: 'file', data: '' },
          ],
          { platform: 'linux' },
        ),
      ).not.toThrow()

      for (const platform of ['win32', 'darwin'] as const) {
        const dest = path.join(root, `fold-${platform}-${Buffer.from(first).toString('hex')}`)
        await expect(
          writeMoveFiles(
            dest,
            [
              { path: 'ok.txt', kind: 'file', data: b64('ok') },
              { path: first, kind: 'file', data: b64('1') },
              { path: second, kind: 'file', data: b64('2') },
            ],
            { platform },
          ),
        ).rejects.toThrow(
          new RegExp(
            `${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*${second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
          ),
        )
        await expect(stat(dest)).rejects.toThrow()
      }
    }

    // Multi-character case-folding expansions (sharp s / ss, ligatures, U+0130 / i+dot) collide
    // on APFS (darwin, empirically verified on macOS APFS) but coexist under 1-to-1 NTFS upcase
    // on win32 and linux.
    const multiCharFoldPairs: readonly [string, string][] = [
      ['stra\u00dfe.txt', 'strasse.txt'],
      ['\ufb00.txt', 'ff.txt'],
      ['\ufb01.txt', 'fi.txt'],
      ['\u0130.txt', 'i\u0307.txt'],
    ]
    for (const [first, second] of multiCharFoldPairs) {
      for (const platform of ['linux', 'win32'] as const) {
        expect(
          () =>
            validateMoveFiles(
              [
                { path: first, kind: 'file', data: '' },
                { path: second, kind: 'file', data: '' },
              ],
              { platform },
            ),
          `${platform}:${first}:${second}`,
        ).not.toThrow()
      }
      const dest = path.join(root, `fold-darwin-${Buffer.from(first).toString('hex')}`)
      await expect(
        writeMoveFiles(
          dest,
          [
            { path: 'ok.txt', kind: 'file', data: b64('ok') },
            { path: first, kind: 'file', data: b64('1') },
            { path: second, kind: 'file', data: b64('2') },
          ],
          { platform: 'darwin' },
        ),
      ).rejects.toThrow(
        new RegExp(
          `${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*${second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        ),
      )
      await expect(stat(dest)).rejects.toThrow()
    }

    // Whole-batch rejection before writing any earlier file for CONIN$ and oversized segments.
    const winDest = path.join(root, 'whole-batch-conin')
    await expect(
      writeMoveFiles(
        winDest,
        [
          { path: 'first.txt', kind: 'file', data: b64('ok') },
          { path: 'sub/CONIN$.txt', kind: 'file', data: b64('bad') },
        ],
        { platform: 'win32' },
      ),
    ).rejects.toThrow(/sub\/CONIN\$\.txt/)
    await expect(stat(winDest)).rejects.toThrow()

    const longPath = `nested/${'x'.repeat(256)}.txt`
    const longDest = path.join(root, 'whole-batch-long')
    await expect(
      writeMoveFiles(
        longDest,
        [
          { path: 'first.txt', kind: 'file', data: b64('ok') },
          { path: longPath, kind: 'file', data: b64('bad') },
        ],
        { platform: 'darwin' },
      ),
    ).rejects.toThrow(new RegExp(longPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    await expect(stat(longDest)).rejects.toThrow()

    // Folder-level case-fold collision (ſ/a.txt vs S/b.txt) writes nothing on win32/darwin.
    const folderFoldDest = path.join(root, 'whole-batch-folder-fold')
    await expect(
      writeMoveFiles(
        folderFoldDest,
        [
          { path: 'ok.txt', kind: 'file', data: b64('ok') },
          { path: '\u017f/one.txt', kind: 'file', data: b64('1') },
          { path: 'S/two.txt', kind: 'file', data: b64('2') },
        ],
        { platform: 'win32' },
      ),
    ).rejects.toThrow(/\u017f\/one\.txt.*S\/two\.txt/)
    await expect(stat(folderFoldDest)).rejects.toThrow()
  })
})
