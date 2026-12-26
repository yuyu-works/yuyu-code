// Regression tests for concurrent Bot config/grant/sync writes racing with chat mutations.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botChats, type Bot, type BotView } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { UserContent } from '@shared/thread'
import type { BotSessionBridge } from './manager-deps'
import { mergeBotChanges } from './bot-write'
import { BotManager } from './manager'

function makeHostSettings(): HostSettings {
  return {
    locale: 'en',
    initialSetupDone: true,
    agents: {},
    addedAgents: [],
    disabledAgents: [],
    proxy: { mode: 'environment' },
    git: { ...DEFAULT_SETTINGS.git },
    mcp: { kettu: { off: [] } },
    marketplace: { mcp: [], skills: [] },
    startModes: {},
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    bots: { maxConcurrent: 6, allowAgentHandoff: true },
    usage: { fromComputer: false },
    sessionTitles: true,
    promptSuggestions: true,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: 'claude-code',
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

interface Deferred<T = void> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined
  let reject: ((error: unknown) => void) | undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  if (!resolve || !reject) throw new Error('deferred failed to initialize')
  return { promise, resolve, reject }
}

interface FakeSession {
  botId: string
  nonEmpty: boolean
  archived: boolean
  title: string
  createdAt: number
}

function makeHarness(tmpDir: string, options?: { projects?: { path: string; name: string }[] }) {
  let seq = 0
  let clock = 1_000
  const sessions = new Map<string, FakeSession>()
  const secrets = new Map<string, string>()
  const emitted: Array<{ type: string; bot?: BotView }> = []
  let dropPreparedHook: ((botId: string) => Promise<void>) | null = null
  let restoreBotChatHook: ((sessionId: string) => Promise<void>) | null = null

  const bridge: BotSessionBridge = {
    createMainSession: vi.fn(async ({ bot, title }) => {
      const sessionId = `chat-${++seq}`
      sessions.set(sessionId, {
        botId: bot.id,
        nonEmpty: false,
        archived: false,
        title,
        createdAt: seq,
      })
      return { sessionId }
    }),
    holdOpening: vi.fn(() => true),
    releaseOpeningHold: vi.fn(),
    createWorkSession: vi.fn(async () => ({ sessionId: `work-${++seq}`, branch: null })),
    sendMessage: vi.fn(async (sessionId, content: UserContent[]) => {
      const session = sessions.get(sessionId)
      if (session) {
        session.nonEmpty = true
        if (!session.title) {
          const text = content.map((item) => (item.type === 'text' ? item.text : '')).join('\n')
          session.title = text.slice(0, 40)
        }
      }
    }),
    readLatestReply: vi.fn(async () => 'Done.'),
    archiveSession: vi.fn(async (sessionId) => {
      const session = sessions.get(sessionId)
      if (session) session.archived = true
    }),
    deleteSession: vi.fn(async (sessionId) => {
      sessions.delete(sessionId)
    }),
    renameSession: vi.fn((sessionId, title) => {
      const session = sessions.get(sessionId)
      if (session) session.title = title ?? ''
    }),
    countBotWorkSessions: () => 0,
    isBotMainNonEmpty: (sessionId) => sessions.get(sessionId)?.nonEmpty ?? false,
    hasActiveMainSession: (sessionId, botId) => {
      const session = sessions.get(sessionId)
      return session !== undefined && session.botId === botId && !session.archived
    },
    chatSessionState: (sessionId, botId) => {
      const session = sessions.get(sessionId)
      if (!session || session.botId !== botId) return 'missing'
      return session.archived ? 'archived' : 'active'
    },
    restoreBotChat: vi.fn(async (sessionId) => {
      if (restoreBotChatHook) await restoreBotChatHook(sessionId)
      const session = sessions.get(sessionId)
      if (session) session.archived = false
    }),
    dropPreparedForBot: vi.fn(async (botId) => {
      if (dropPreparedHook) await dropPreparedHook(botId)
    }),
    setBotChatLevel: vi.fn(async () => {}),
    sessionTitle: (sessionId) => sessions.get(sessionId)?.title ?? null,
    isSessionRunning: () => false,
    upsertReceiptJob: vi.fn(),
    addHandoffEntry: () => null,
    updateHandoffEntry: () => {},
    addBotWorkRequestEntry: vi.fn(async () => `card-${++seq}`),
    settleBotWorkRequestEntry: vi.fn(() => true),
    respondWorkPermission: vi.fn(async () => 'cancelled' as const),
    shownChanged: vi.fn(),
  }

  const managers: BotManager[] = []
  const projectList = (options?.projects ?? []).map((item, idx) => ({
    path: item.path,
    name: item.name,
    missing: false,
    lastOpenedAt: idx + 1,
  }))

  const userDataPath = path.join(tmpDir, 'user-data')

  function makeManager(): BotManager {
    const manager = new BotManager({
      userDataPath,
      platform: 'darwin',
      homeDir: tmpDir,
      hostName: () => 'Test Mac',
      now: () => {
        clock += 10
        return clock
      },
      settings: makeHostSettings,
      projects: () => projectList,
      agents: () => [],
      sessions: bridge,
      emit: (event) => {
        emitted.push(event as { type: string; bot?: BotView })
      },
      log: () => {},
      reportDebounceMs: 5,
      webhooks: {
        secret: (id) => secrets.get(id) ?? null,
        setSecret: async (id, secret) => {
          if (secret === null) secrets.delete(id)
          else secrets.set(id, secret)
        },
        baseUrl: () => 'https://relay.example.test/hooks',
        changed: () => {},
        fetch: async () => new Response(null, { status: 200 }),
      },
    })
    managers.push(manager)
    return manager
  }

  return {
    bridge,
    sessions,
    secrets,
    emitted,
    makeManager,
    setDropPreparedHook: (hook: ((botId: string) => Promise<void>) | null) => {
      dropPreparedHook = hook
    },
    setRestoreBotChatHook: (hook: ((sessionId: string) => Promise<void>) | null) => {
      restoreBotChatHook = hook
    },
    disposeAll: async () => {
      for (const manager of managers.splice(0)) await manager.dispose()
    },
  }
}

/**
 * Pauses the next `saveBotConfig` call on `manager`, returning handles to wait for entry
 * and release (or reject) the blocked write while keeping all subsequent writes unblocked.
 */
const activeGates: Array<() => void> = []

function blockNextSave(manager: BotManager, options?: { rejectWith?: Error }) {
  const storage = manager['storage']
  const original = storage.saveBotConfig.bind(storage)
  const entered = deferred<Bot>()
  const gate = deferred<void>()
  const release = () => gate.resolve()
  activeGates.push(release)
  const spy = vi
    .spyOn(storage, 'saveBotConfig')
    .mockImplementationOnce(async (bot, recentChats) => {
      entered.resolve(bot)
      await gate.promise
      if (options?.rejectWith) throw options.rejectWith
      return original(bot, recentChats)
    })
  return {
    entered: entered.promise,
    release,
    spy,
  }
}

async function waitForQueuedPersist(
  manager: BotManager,
  botId: string,
  before: Promise<void> | undefined,
): Promise<void> {
  await vi.waitFor(() => {
    expect(manager['botWrites'].get(botId)).not.toBe(before)
  })
}

describe('Bot concurrent config writes and chat mutations', () => {
  let tmpDir: string
  let harness: ReturnType<typeof makeHarness>

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-bot-write-race-'))
    harness = makeHarness(tmpDir)
  })

  afterEach(async () => {
    for (const release of activeGates.splice(0)) release()
    await harness.disposeAll()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps a new chat when update() is mid-write across view and reload', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Writer',
      handle: 'writer',
      description: 'Initial description',
      roleMarkdown: '# Old role',
      agentId: 'claude-code',
      grants: [],
    })

    const blocker = blockNextSave(manager)
    const updatePromise = manager.update(bot.id, {
      description: 'Updated description',
      roleMarkdown: '# Updated role',
    })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)

    const newChatPromise = manager.newChat(bot.id)
    await waitForQueuedPersist(manager, bot.id, writeBefore)

    blocker.release()
    const [updatedView, createdChat] = await Promise.all([updatePromise, newChatPromise])

    expect(updatedView.description).toBe('Updated description')
    expect(updatedView.roleMarkdown).toBe('# Updated role')
    expect(botChats(updatedView).some((chat) => chat.id === createdChat.chatId)).toBe(true)

    expect(createdChat.bot.description).toBe('Updated description')
    expect(botChats(createdChat.bot).some((chat) => chat.id === createdChat.chatId)).toBe(true)

    const live = await manager.get(bot.id)
    expect(live.description).toBe('Updated description')
    expect(botChats(live).some((chat) => chat.id === createdChat.chatId)).toBe(true)

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('Updated description')
    expect(afterReload.roleMarkdown).toBe('# Updated role')
    expect(botChats(afterReload).some((chat) => chat.id === createdChat.chatId)).toBe(true)
  })

  it('keeps first-message session binding on sibling and main chats mid-write', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Messenger',
      handle: 'messenger',
      description: 'Initial',
      agentId: 'claude-code',
      grants: [],
    })
    const { chatId } = await manager.newChat(bot.id)

    // 1. Sibling chat first message (ensureChatSessionCore)
    const blocker1 = blockNextSave(manager)
    const update1 = manager.update(bot.id, { description: 'During sibling send' })
    await blocker1.entered
    const writeBefore1 = manager['botWrites'].get(bot.id)

    const sendSibling = manager.sendChat({ botId: bot.id, chatId, text: 'Hello sibling' })
    await waitForQueuedPersist(manager, bot.id, writeBefore1)

    blocker1.release()
    const [, siblingSent] = await Promise.all([update1, sendSibling])

    const live1 = await manager.get(bot.id)
    expect(live1.description).toBe('During sibling send')
    expect(botChats(live1).find((chat) => chat.id === chatId)?.sessionId).toBe(
      siblingSent.sessionId,
    )

    // 2. Main chat first message (ensureMainSessionCore)
    const blocker2 = blockNextSave(manager)
    const update2 = manager.update(bot.id, { description: 'During main send' })
    await blocker2.entered
    const writeBefore2 = manager['botWrites'].get(bot.id)

    const sendMain = manager.sendMain({ botId: bot.id, text: 'Hello main' })
    await waitForQueuedPersist(manager, bot.id, writeBefore2)

    blocker2.release()
    const [, mainSent] = await Promise.all([update2, sendMain])

    const live2 = await manager.get(bot.id)
    expect(live2.description).toBe('During main send')
    expect(live2.mainSessionId).toBe(mainSent.sessionId)
    expect(botChats(live2).find((chat) => chat.id === chatId)?.sessionId).toBe(
      siblingSent.sessionId,
    )

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('During main send')
    expect(afterReload.mainSessionId).toBe(mainSent.sessionId)
    expect(botChats(afterReload).find((chat) => chat.id === chatId)?.sessionId).toBe(
      siblingSent.sessionId,
    )
  })

  it('keeps a renamed chat when update() is mid-write', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Renamer',
      handle: 'renamer',
      description: 'v0',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main message' })
    const { chatId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId, text: 'Second message' })

    const blocker = blockNextSave(manager)
    const updateP = manager.update(bot.id, { description: 'v1' })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)
    const renameP = manager.renameChat(bot.id, chatId, 'Design review')
    await waitForQueuedPersist(manager, bot.id, writeBefore)
    blocker.release()
    await Promise.all([updateP, renameP])

    const live = await manager.get(bot.id)
    expect(live.description).toBe('v1')
    expect(botChats(live).find((chat) => chat.id === chatId)?.title).toBe('Design review')

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('v1')
    expect(botChats(afterReload).find((chat) => chat.id === chatId)?.title).toBe('Design review')
  })

  it('keeps an archived chat archived when update() is mid-write', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Archivist',
      handle: 'archivist',
      description: 'v0',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main message' })
    const { chatId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId, text: 'Archive target' })

    const blocker = blockNextSave(manager)
    const updateP = manager.update(bot.id, { description: 'v2' })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)
    const archiveP = manager.archiveChat(bot.id, chatId)
    await waitForQueuedPersist(manager, bot.id, writeBefore)
    blocker.release()
    await Promise.all([updateP, archiveP])

    const live = await manager.get(bot.id)
    expect(live.description).toBe('v2')
    expect(botChats(live).find((chat) => chat.id === chatId)?.archived).toBe(true)

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('v2')
    expect(botChats(afterReload).find((chat) => chat.id === chatId)?.archived).toBe(true)
  })

  it('keeps a deleted chat deleted when update() is mid-write', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Deleter',
      handle: 'deleter',
      description: 'v0',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main message' })
    const { chatId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId, text: 'Delete target' })

    const blocker = blockNextSave(manager)
    const updateP = manager.update(bot.id, { description: 'v3' })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)
    const deleteP = manager.deleteChat(bot.id, chatId)
    await waitForQueuedPersist(manager, bot.id, writeBefore)
    blocker.release()
    await Promise.all([updateP, deleteP])

    const live = await manager.get(bot.id)
    expect(live.description).toBe('v3')
    expect(botChats(live).some((chat) => chat.id === chatId)).toBe(false)

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('v3')
    expect(botChats(afterReload).some((chat) => chat.id === chatId)).toBe(false)
  })

  it('reverts settings on write failure without rolling back concurrent chats', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'FailSafe',
      handle: 'failsafe',
      description: 'Original',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main' })
    const { chatId: renameId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId: renameId, text: 'To rename' })
    const { chatId: archiveId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId: archiveId, text: 'To archive' })
    const { chatId: deleteId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId: deleteId, text: 'To delete' })

    const blocker = blockNextSave(manager, { rejectWith: new Error('disk full') })
    const updateP = manager.update(bot.id, { description: 'Should revert' })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)

    const newChatP = manager.newChat(bot.id)
    await waitForQueuedPersist(manager, bot.id, writeBefore)
    const writeAfterNew = manager['botWrites'].get(bot.id)
    const renameP = manager.renameChat(bot.id, renameId, 'Kept title')
    await waitForQueuedPersist(manager, bot.id, writeAfterNew)
    const writeAfterRename = manager['botWrites'].get(bot.id)
    const archiveP = manager.archiveChat(bot.id, archiveId)
    await waitForQueuedPersist(manager, bot.id, writeAfterRename)
    const writeAfterArchive = manager['botWrites'].get(bot.id)
    const deleteP = manager.deleteChat(bot.id, deleteId)
    await waitForQueuedPersist(manager, bot.id, writeAfterArchive)

    blocker.release()
    await expect(updateP).rejects.toThrow('disk full')
    const [createdChat] = await Promise.all([newChatP, renameP, archiveP, deleteP])

    const live = await manager.get(bot.id)
    expect(live.description).toBe('Original')
    expect(botChats(live).some((chat) => chat.id === createdChat.chatId)).toBe(true)
    expect(botChats(live).find((chat) => chat.id === renameId)?.title).toBe('Kept title')
    expect(botChats(live).find((chat) => chat.id === archiveId)?.archived).toBe(true)
    expect(botChats(live).some((chat) => chat.id === deleteId)).toBe(false)

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.description).toBe('Original')
    expect(botChats(afterReload).some((chat) => chat.id === createdChat.chatId)).toBe(true)
    expect(botChats(afterReload).find((chat) => chat.id === renameId)?.title).toBe('Kept title')
    expect(botChats(afterReload).find((chat) => chat.id === archiveId)?.archived).toBe(true)
    expect(botChats(afterReload).some((chat) => chat.id === deleteId)).toBe(false)
  })

  it('keeps concurrent chats when approving MCP, SSH, held, project, folder grants', async () => {
    const projectDir = path.join(tmpDir, 'workspace', 'repo')
    const folderDir = path.join(tmpDir, 'workspace', 'plain-folder')
    await mkdir(projectDir, { recursive: true })
    await mkdir(folderDir, { recursive: true })
    await harness.disposeAll()
    harness = makeHarness(tmpDir, { projects: [{ path: projectDir, name: 'repo' }] })

    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Granter',
      handle: 'granter',
      agentId: 'claude-code',
      grants: [{ kind: 'ssh', serverId: 'srv-held', name: 'Held SSH', level: 'exec' }],
    })
    // Add a grant hold on disk and reload so confirmGrant has a real hold to settle.
    const botFile = path.join(tmpDir, 'user-data', 'bots', bot.id, 'bot.json')
    const raw = JSON.parse(await readFile(botFile, 'utf8')) as Record<string, unknown>
    raw.grantHolds = [{ kind: 'ssh', serverId: 'srv-held', was: 'read' }]
    await writeFile(botFile, `${JSON.stringify(raw, null, 2)}\n`)
    await manager.dispose()

    const liveManager = harness.makeManager()
    await liveManager.sendMain({ botId: bot.id, text: 'Main' })

    // 1. grantMcpTool + newChat
    const mcpBlock = blockNextSave(liveManager)
    const mcpP = liveManager.grantMcpTool(bot.id, 'github', 'create_issue')
    await mcpBlock.entered
    const w1 = liveManager['botWrites'].get(bot.id)
    const chat1P = liveManager.newChat(bot.id)
    await waitForQueuedPersist(liveManager, bot.id, w1)
    mcpBlock.release()
    const [, chat1] = await Promise.all([mcpP, chat1P])
    expect(botChats(await liveManager.get(bot.id)).some((chat) => chat.id === chat1.chatId)).toBe(
      true,
    )

    // 2. grantSsh + renameChat
    const sshBlock = blockNextSave(liveManager)
    const sshP = liveManager.grantSsh({ botId: bot.id, role: 'main' }, 'chat-1', {
      serverId: 'srv-prod',
      name: 'Prod',
      level: 'exec',
      permanent: true,
    })
    await sshBlock.entered
    const w2 = liveManager['botWrites'].get(bot.id)
    const renameP = liveManager.renameChat(bot.id, chat1.chatId, 'SSH chat')
    await waitForQueuedPersist(liveManager, bot.id, w2)
    sshBlock.release()
    await Promise.all([sshP, renameP])

    // Make chat1 non-empty so archiving keeps it as archived instead of dropping an empty slot.
    await liveManager.sendChat({ botId: bot.id, chatId: chat1.chatId, text: 'Keep me' })

    // 3. confirmGrant + archiveChat
    const confirmBlock = blockNextSave(liveManager)
    const confirmP = liveManager.confirmGrant(bot.id, { kind: 'ssh', serverId: 'srv-held' })
    await confirmBlock.entered
    const w3 = liveManager['botWrites'].get(bot.id)
    const archiveP = liveManager.archiveChat(bot.id, chat1.chatId)
    await waitForQueuedPersist(liveManager, bot.id, w3)
    confirmBlock.release()
    await Promise.all([confirmP, archiveP])

    // 4. applyTargetAccessGrant (project) + newChat
    const targetBlock = blockNextSave(liveManager)
    const targetP = liveManager.applyTargetAccessGrant({
      botId: bot.id,
      sessionId: 'chat-1',
      hostId: null,
      decision: 'allow_permanent',
      projectMode: 'selected_projects',
      projectPaths: [projectDir],
      level: 'write',
    })
    await targetBlock.entered
    const w4 = liveManager['botWrites'].get(bot.id)
    const chat2P = liveManager.newChat(bot.id)
    await waitForQueuedPersist(liveManager, bot.id, w4)
    targetBlock.release()
    const [, chat2] = await Promise.all([targetP, chat2P])

    // 5. applyFolderGrant + deleteChat
    await liveManager.sendChat({ botId: bot.id, chatId: chat2.chatId, text: 'Temporary' })
    const folderBlock = blockNextSave(liveManager)
    const folderP = liveManager.applyTargetAccessGrant({
      botId: bot.id,
      sessionId: 'chat-1',
      hostId: null,
      decision: 'allow_permanent',
      projectMode: 'selected_projects',
      projectPaths: [],
      folder: { path: folderDir, name: 'plain-folder' },
      level: 'read',
    })
    await folderBlock.entered
    const w5 = liveManager['botWrites'].get(bot.id)
    const deleteP = liveManager.deleteChat(bot.id, chat2.chatId)
    await waitForQueuedPersist(liveManager, bot.id, w5)
    folderBlock.release()
    await Promise.all([folderP, deleteP])

    await liveManager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.grantHolds).toBeUndefined()
    expect(afterReload.grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'mcp_tool', server: 'github', tool: 'create_issue' }),
        expect.objectContaining({ kind: 'ssh', serverId: 'srv-prod', level: 'exec' }),
        expect.objectContaining({
          kind: 'project',
          hostId: null,
          path: projectDir,
          level: 'write',
        }),
        expect.objectContaining({ kind: 'folder', hostId: null, path: folderDir, level: 'read' }),
      ]),
    )
    expect(botChats(afterReload).find((chat) => chat.id === chat1.chatId)).toMatchObject({
      title: 'SSH chat',
      archived: true,
    })
    expect(botChats(afterReload).some((chat) => chat.id === chat2.chatId)).toBe(false)
  })

  it('keeps concurrent chats during syncUpsertPersona update and relocation', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Synced',
      handle: 'synced',
      description: 'Before sync',
      roleMarkdown: '# Before sync',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main' })

    // 1. Persona update mid-write + newChat
    const syncBlock = blockNextSave(manager)
    const syncP = manager.syncUpsertPersona({
      kind: 'bot_persona',
      id: bot.id,
      name: 'Synced V2',
      handle: 'synced',
      description: 'After sync',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      limits: bot.limits,
      roleMarkdown: '# After sync',
    })
    await syncBlock.entered
    const w1 = manager['botWrites'].get(bot.id)
    const newChatP = manager.newChat(bot.id)
    await waitForQueuedPersist(manager, bot.id, w1)
    syncBlock.release()
    const [syncResult, createdChat] = await Promise.all([syncP, newChatP])

    expect(syncResult.status).toBe('updated')
    await manager.sendChat({ botId: bot.id, chatId: createdChat.chatId, text: 'Keep chat' })

    // 2. Relocation mid-write + deleteChat
    const { chatId: doomedId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId: doomedId, text: 'Remove me' })
    const relocateBlock = blockNextSave(manager)
    const relocateP = manager.syncUpsertPersona({
      kind: 'bot_persona',
      id: bot.id,
      name: 'Synced V2',
      handle: 'synced',
      description: 'After sync',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      limits: bot.limits,
      roleMarkdown: '# After sync',
      relocatedTo: { hostId: 'peer-host', hostName: 'Office Mac', at: 50_000 },
    })
    await relocateBlock.entered
    const w2 = manager['botWrites'].get(bot.id)
    const deleteP = manager.deleteChat(bot.id, doomedId)
    await waitForQueuedPersist(manager, bot.id, w2)
    relocateBlock.release()
    await Promise.all([relocateP, deleteP])

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.name).toBe('Synced V2')
    expect(afterReload.description).toBe('After sync')
    expect(afterReload.roleMarkdown).toBe('# After sync')
    expect(afterReload.relocatedTo?.hostId).toBe('peer-host')
    expect(botChats(afterReload).some((chat) => chat.id === createdChat.chatId)).toBe(true)
    expect(botChats(afterReload).some((chat) => chat.id === doomedId)).toBe(false)
  })

  it('keeps concurrent chats during webhook and channel binding writes', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Hooked',
      handle: 'hooked',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main' })

    // 1. createWebhook (changeWebhooks) + newChat
    const hookBlock = blockNextSave(manager)
    const hookP = manager.createWebhook(bot.id, {
      name: 'CI',
      instruction: 'Check failures',
      maxLevel: 'read',
    })
    await hookBlock.entered
    const w1 = manager['botWrites'].get(bot.id)
    const chatP = manager.newChat(bot.id)
    await waitForQueuedPersist(manager, bot.id, w1)
    hookBlock.release()
    const [createdHook, createdChat] = await Promise.all([hookP, chatP])
    await manager.sendChat({ botId: bot.id, chatId: createdChat.chatId, text: 'Message' })

    // 2. bindChannel (setChannelBinding) + archiveChat
    const channelKey = 'plugin:chat:main'
    const chanBlock = blockNextSave(manager)
    const chanP = manager.bindChannel(bot.id, channelKey, {
      enabled: true,
      maxLevel: 'read',
    })
    await chanBlock.entered
    const w2 = manager['botWrites'].get(bot.id)
    const archiveP = manager.archiveChat(bot.id, createdChat.chatId)
    await waitForQueuedPersist(manager, bot.id, w2)
    chanBlock.release()
    await Promise.all([chanP, archiveP])

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.webhooks?.some((item) => item.id === createdHook.webhookId)).toBe(true)
    expect(afterReload.channels?.[channelKey]?.enabled).toBe(true)
    expect(botChats(afterReload).find((chat) => chat.id === createdChat.chatId)?.archived).toBe(
      true,
    )
  })

  it('does not resurrect a deleted Bot when an in-flight update() write completes', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Ephemeral',
      handle: 'ephemeral',
      agentId: 'claude-code',
      grants: [],
    })

    const blocker = blockNextSave(manager)
    const updateP = manager.update(bot.id, { description: 'Late write' })
    await blocker.entered

    const deleteP = manager.delete(bot.id, false)
    await vi.waitFor(() => {
      expect(manager['bots'].has(bot.id)).toBe(false)
    })

    blocker.release()
    await expect(updateP).rejects.toThrow(/not found/i)
    await deleteP

    expect((await manager.list()).bots.some((item) => item.id === bot.id)).toBe(false)
    await manager.dispose()
    const reloaded = harness.makeManager()
    expect((await reloaded.list()).bots.some((item) => item.id === bot.id)).toBe(false)
  })

  it('keeps concurrent changes across await in resetMain', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Resettable',
      handle: 'resettable',
      description: 'Before reset',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main' })

    const dropEntered = deferred<void>()
    const dropGate = deferred<void>()
    harness.setDropPreparedHook(async () => {
      dropEntered.resolve()
      await dropGate.promise
    })
    const resetP = manager.resetMain(bot.id)
    await dropEntered.promise
    harness.setDropPreparedHook(null)
    const { chatId: duringResetChatId } = await manager.newChat(bot.id)
    await manager.update(bot.id, { description: 'During reset' })
    dropGate.resolve()
    await resetP

    const afterReset = await manager.get(bot.id)
    expect(afterReset.description).toBe('During reset')
    expect(botChats(afterReset).some((chat) => chat.id === duringResetChatId)).toBe(true)
  })

  it('keeps concurrent rename and delete across await in restoreChat', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Restorable',
      handle: 'restorable',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.sendMain({ botId: bot.id, text: 'Main' })
    const { chatId } = await manager.newChat(bot.id)
    await manager.sendChat({ botId: bot.id, chatId, text: 'Content' })
    await manager.archiveChat(bot.id, chatId)

    const restoreEntered1 = deferred<void>()
    const restoreGate1 = deferred<void>()
    harness.setRestoreBotChatHook(async () => {
      restoreEntered1.resolve()
      await restoreGate1.promise
    })
    const restoreP1 = manager.restoreChat(bot.id, chatId)
    await restoreEntered1.promise
    harness.setRestoreBotChatHook(null)
    await manager.renameChat(bot.id, chatId, 'Renamed during restore')
    restoreGate1.resolve()
    await restoreP1

    const afterRestore1 = await manager.get(bot.id)
    expect(botChats(afterRestore1).find((chat) => chat.id === chatId)).toMatchObject({
      title: 'Renamed during restore',
      archived: false,
    })

    await manager.archiveChat(bot.id, chatId)
    const restoreEntered2 = deferred<void>()
    const restoreGate2 = deferred<void>()
    harness.setRestoreBotChatHook(async () => {
      restoreEntered2.resolve()
      await restoreGate2.promise
    })
    const restoreP2 = manager.restoreChat(bot.id, chatId)
    await restoreEntered2.promise
    harness.setRestoreBotChatHook(null)
    await manager.deleteChat(bot.id, chatId)
    restoreGate2.resolve()
    await expect(restoreP2).rejects.toThrow(/not found/i)

    const afterRestore2 = await manager.get(bot.id)
    expect(botChats(afterRestore2).some((chat) => chat.id === chatId)).toBe(false)
  })

  it('keeps concurrent chats when revoking an MCP tool grant mid-write', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'Revoker',
      handle: 'revoker',
      agentId: 'claude-code',
      grants: [],
    })
    await manager.grantMcpTool(bot.id, 'github', 'delete_branch')

    const revokeBlock = blockNextSave(manager)
    const revokeP = manager.revokeMcpToolGrant(bot.id, 'github', 'delete_branch')
    await revokeBlock.entered
    const w = manager['botWrites'].get(bot.id)
    const chatP = manager.newChat(bot.id)
    await waitForQueuedPersist(manager, bot.id, w)
    revokeBlock.release()
    const [revoked, createdChat] = await Promise.all([revokeP, chatP])

    expect(revoked).toBe(true)
    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.grants).toEqual([])
    expect(botChats(afterReload).some((chat) => chat.id === createdChat.chatId)).toBe(true)
  })

  it('merges concurrent updateWebhook edits from the latest entry in the queue', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'HookEditor',
      handle: 'hookeditor',
      agentId: 'claude-code',
      grants: [],
    })
    const { webhookId } = await manager.createWebhook(bot.id, {
      name: 'CI',
      instruction: 'Check failures',
      maxLevel: 'write',
    })

    const blocker = blockNextSave(manager)
    const disableP = manager.updateWebhook(bot.id, webhookId, {
      enabled: false,
      maxLevel: 'read',
    })
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)

    const renameP = manager.updateWebhook(bot.id, webhookId, { name: 'Build alerts' })
    await waitForQueuedPersist(manager, bot.id, writeBefore)

    blocker.release()
    await Promise.all([disableP, renameP])

    const live = await manager.get(bot.id)
    expect(live.webhooks?.find((item) => item.id === webhookId)).toMatchObject({
      name: 'Build alerts',
      enabled: false,
      maxLevel: 'read',
    })

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.webhooks?.find((item) => item.id === webhookId)).toMatchObject({
      name: 'Build alerts',
      enabled: false,
      maxLevel: 'read',
    })
  })

  it('rejects updateWebhook with not_found when removeWebhook ran first', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'HookRemover',
      handle: 'hookremover',
      agentId: 'claude-code',
      grants: [],
    })
    const { webhookId } = await manager.createWebhook(bot.id, {
      name: 'CI',
      instruction: 'Check failures',
      maxLevel: 'read',
    })

    const blocker = blockNextSave(manager)
    const removeP = manager.removeWebhook(bot.id, webhookId)
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)

    const updateP = manager.updateWebhook(bot.id, webhookId, { name: 'Too late' })
    await waitForQueuedPersist(manager, bot.id, writeBefore)

    blocker.release()
    await removeP
    await expect(updateP).rejects.toMatchObject({ code: 'not_found' })
    expect(blocker.spy).toHaveBeenCalledTimes(1)

    const live = await manager.get(bot.id)
    expect(live.webhooks?.some((item) => item.id === webhookId)).toBeFalsy()

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.webhooks?.some((item) => item.id === webhookId)).toBeFalsy()
  })

  it('rejects rotateWebhookSecret with not_found when removeWebhook ran first', async () => {
    const manager = harness.makeManager()
    const bot = await manager.create({
      name: 'HookRotator',
      handle: 'hookrotator',
      agentId: 'claude-code',
      grants: [],
    })
    const { webhookId } = await manager.createWebhook(bot.id, {
      name: 'CI',
      instruction: 'Check failures',
      maxLevel: 'read',
    })

    const blocker = blockNextSave(manager)
    const removeP = manager.removeWebhook(bot.id, webhookId)
    await blocker.entered
    const writeBefore = manager['botWrites'].get(bot.id)

    const rotateP = manager.rotateWebhookSecret(bot.id, webhookId)
    await waitForQueuedPersist(manager, bot.id, writeBefore)

    blocker.release()
    await removeP
    await expect(rotateP).rejects.toMatchObject({ code: 'not_found' })
    expect(blocker.spy).toHaveBeenCalledTimes(1)
    expect(harness.secrets.has(webhookId)).toBe(false)

    await manager.dispose()
    const reloaded = harness.makeManager()
    const afterReload = await reloaded.get(bot.id)
    expect(afterReload.webhooks?.some((item) => item.id === webhookId)).toBeFalsy()
  })
})

describe('mergeBotChanges', () => {
  const baseBot: Bot = {
    id: 'bot-merge001',
    name: 'Base',
    handle: 'base',
    description: 'Old',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    model: null,
    effort: null,
    grants: [],
    limits: {
      maxConcurrent: null,
      maxDaily: null,
      timeLimitMinutes: null,
      maxUnattendedRounds: null,
    },
    paused: false,
    mainSessionId: 's-1',
    defaultChatId: 'main',
    chats: [
      {
        id: 'main',
        kind: 'main',
        sessionId: 's-1',
        title: 'Main',
        archived: false,
        createdAt: 10,
        updatedAt: 10,
      },
    ],
    chatLevel: 'commands',
    roleChangedAt: 100,
    createdAt: 10,
    updatedAt: 100,
  }

  it('applies only changed fields and deletions while keeping concurrent edits', () => {
    const draft: Bot = {
      ...baseBot,
      description: 'New',
      roleChangedAt: 150,
      updatedAt: 150,
    }
    delete draft.chatLevel

    const latest: Bot = {
      ...baseBot,
      unread: true,
      lastWorkAt: 180,
      mainSessionId: 's-2',
      defaultChatId: 'chat-2',
      chats: [
        ...(baseBot.chats ?? []),
        {
          id: 'chat-2',
          kind: 'user',
          sessionId: 's-2',
          title: 'Second',
          archived: false,
          createdAt: 120,
          updatedAt: 180,
        },
      ],
      roleChangedAt: 170,
      updatedAt: 180,
    }

    const merged = mergeBotChanges(baseBot, draft, latest)
    expect(merged.description).toBe('New')
    expect('chatLevel' in merged).toBe(false)
    expect(merged.unread).toBe(true)
    expect(merged.lastWorkAt).toBe(180)
    expect(merged.mainSessionId).toBe('s-2')
    expect(merged.defaultChatId).toBe('chat-2')
    expect(merged.chats).toBe(latest.chats)
    expect(merged.updatedAt).toBe(180)
    expect(merged.roleChangedAt).toBe(170)
  })

  it('returns draft directly when nothing changed in memory', () => {
    const draft: Bot = { ...baseBot, name: 'Same Base', updatedAt: 110 }
    expect(mergeBotChanges(baseBot, draft, baseBot)).toBe(draft)
  })
})
