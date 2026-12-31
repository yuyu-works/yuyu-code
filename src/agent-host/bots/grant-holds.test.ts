// Levels of SSH servers, channels and webhooks are read as they were stored. What a bot.json says
// waits for the user is held until they confirm each once.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import {
  botChannelCeiling,
  type BotGrant,
  type BotGrantHold,
  type BotMoveBundle,
} from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { BotManager } from './manager'
import type { BotSessionBridge } from './manager-deps'
import { expectedMoveChecks } from './storage'
import { signWebhookBody, type WebhookCall } from './webhooks'

// Simulate a recipient with move verification. The independent history and grant gates stay real.
vi.mock('@shared/bot-move', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/bot-move')>()),
  hostSupportsVerifiedBotMove: () => true,
}))

const BOT_ID = 'bot-held0001'
const CHANNEL = 'plugin:p111111111111:telegram'
const HOOK = 'hook_0123456789abcdef'
const SECRET = 'whsec_test'

function hostSettings(): HostSettings {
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

function claudeCode(): AgentStatus {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    harnessId: 'claude-code',
    harnessName: 'Claude Code',
    isDefault: true,
    hidden: false,
    disabled: false,
    apiKey: null,
    state: 'ready',
    version: '1.0.0',
    package: null,
    signIn: 'signed-in',
    authMethods: [],
    canLogout: false,
    account: null,
    limits: [],
    detail: null,
    installUrl: null,
    progress: [],
    launchCommand: 'claude',
    binaryOverride: null,
    binaryCommand: null,
    update: null,
    updateCheckedAt: null,
    updateSkipped: false,
    task: null,
    installMethods: [],
    cli: null,
    configDir: null,
    kettuServer: { runs: true, active: true },
    capabilities: {
      loadSession: true,
      listSessions: true,
      resumeSession: true,
      closeSession: true,
      deleteSession: true,
      forkSession: false,
      forkAtMessage: false,
      steering: true,
      reports: false,
      context: false,
      liveContext: false,
      account: false,
      mcpHttp: true,
      prompt: null,
    },
  }
}

function sessionBridge() {
  let seq = 1
  const created: { sessionId: string; prompt: string; level: string; projectPath: string }[] = []
  const sent: { sessionId: string; text: string }[] = []
  const bridge: BotSessionBridge = {
    createMainSession: vi.fn(async () => ({ sessionId: `main-${seq++}` })),
    createWorkSession: vi.fn(async ({ prompt, level, projectPath }) => {
      const sessionId = `work-${seq++}`
      created.push({ sessionId, prompt, level, projectPath })
      return { sessionId, branch: null }
    }),
    sendMessage: vi.fn(async (sessionId, content) => {
      const text = content
        .map((c: { type: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : ''))
        .join('\n')
      sent.push({ sessionId, text })
    }),
    readLatestReply: vi.fn(async (sessionId) => `Checked the failed run in ${sessionId}.`),
    archiveSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    countBotWorkSessions: () => created.length,
    isSessionRunning: () => false,
    upsertReceiptJob: vi.fn(),
    addHandoffEntry: vi.fn(() => `handoff-${seq++}`),
    updateHandoffEntry: vi.fn(),
    addBotEvent: vi.fn(),
  }
  return { bridge, created, sent }
}

let callSeq = 0
function signedCall(
  entryId: string,
  secret: string,
  body: object,
  headers: Record<string, string> = {},
): WebhookCall {
  const raw = Buffer.from(JSON.stringify(body))
  const timestamp = Math.floor(Date.now() / 1000)
  return {
    deliveryId: `wh_${++callSeq}`,
    entryId,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kettu-timestamp': String(timestamp),
      'x-kettu-signature': signWebhookBody(secret, timestamp, raw),
      ...headers,
    },
    body: raw,
    receivedAt: Date.now(),
  }
}

const ssh = (serverId: string, level: 'read' | 'exec'): BotGrant => ({
  kind: 'ssh',
  serverId,
  level,
})

/** What a bot.json says still waits for the user. */
const held = (...grantHolds: BotGrantHold[]) => ({ grantsVersion: 1, grantHolds })
const heldSsh: BotGrantHold[] = [
  { kind: 'ssh', serverId: 'a', was: 'read' },
  { kind: 'ssh', serverId: 'b', was: 'read' },
]
const heldChannel: BotGrantHold = { kind: 'channel', channelKey: CHANNEL }
const heldHook: BotGrantHold = { kind: 'webhook', webhookId: HOOK }

const hookAt = (maxLevel: string) => ({
  id: HOOK,
  name: 'CI failures',
  instruction: 'Look at the failed run.',
  maxLevel,
  callbackUrl: null,
  enabled: true,
  authMode: 'signature',
  createdAt: 1,
  secretAt: 1,
})

describe('authorizations on hold', () => {
  let dir: string
  let sessions: ReturnType<typeof sessionBridge>
  let manager: BotManager

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-grant-holds-'))
    sessions = sessionBridge()
  })

  afterEach(async () => {
    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  const file = () => path.join(dir, 'bots', BOT_ID, 'bot.json')
  const stored = async () => JSON.parse(await readFile(file(), 'utf8')) as Record<string, unknown>

  async function write(fields: Record<string, unknown>) {
    await mkdir(path.dirname(file()), { recursive: true })
    await writeFile(
      file(),
      JSON.stringify({
        id: BOT_ID,
        name: 'Dev',
        handle: 'dev',
        agentId: 'claude-code',
        limitsVersion: 2,
        createdAt: 1,
        updatedAt: 1,
        chats: [],
        ...fields,
      }),
    )
  }

  async function open() {
    await manager?.dispose()
    manager = new BotManager({
      userDataPath: dir,
      platform: 'darwin',
      hostName: () => 'MacBook Pro',
      settings: hostSettings,
      projects: () => [],
      agents: () => [claudeCode()],
      sessions: sessions.bridge,
      emit: () => {},
      log: () => {},
      reportDebounceMs: 10,
      webhooks: {
        secret: () => SECRET,
        setSecret: async () => {},
        baseUrl: () => 'https://connectors.example.test/hooks/',
        changed: () => {},
        fetch: (async () => new Response(null, { status: 204 })) as typeof fetch,
      },
    })
    await manager.load()
    return manager.get(BOT_ID)
  }

  const usable = () =>
    manager
      .sshGrantsFor({ botId: BOT_ID, botName: 'Dev', role: 'main' }, 'chat-1')
      .servers.map((server) => server.serverId)

  it('reads what an earlier version stored at the level it had, with nothing on hold', async () => {
    const grants: BotGrant[] = [
      ssh('srv-read', 'read'),
      ssh('srv-exec', 'exec'),
      { kind: 'computer', hostId: null, level: 'commands' },
    ]
    await write({
      grants,
      channels: {
        [CHANNEL]: { enabled: true, maxLevel: 'write' },
        'plugin:p222222222222:github': { enabled: true, maxLevel: 'full' },
        'plugin:p333333333333:chat': { enabled: true, maxLevel: 'read' },
      },
      webhooks: [hookAt('commands')],
    })
    const look = (bot: Awaited<ReturnType<typeof open>>) => {
      expect(bot.grantHolds).toBeUndefined()
      expect(bot.grants).toEqual(grants)
      expect(botChannelCeiling(bot, CHANNEL)).toBe('write')
      expect(botChannelCeiling(bot, 'plugin:p222222222222:github')).toBe('full')
      expect(bot.webhooks?.[0]?.maxLevel).toBe('commands')
      expect(usable()).toEqual(['srv-read', 'srv-exec'])
    }
    look(await open())
    // Saving for another reason raises nothing either.
    await manager.update(BOT_ID, { description: 'Helps' })
    look(await open())
  })

  it('takes effect once confirmed, and only what was confirmed', async () => {
    await write({
      ...held(...heldSsh, heldChannel),
      grants: [ssh('a', 'read'), ssh('b', 'read')],
      channels: { [CHANNEL]: { enabled: true, maxLevel: 'commands' } },
    })
    expect(botChannelCeiling(await open(), CHANNEL)).toBe('read')
    expect(usable()).toEqual([])
    await manager.confirmGrant(BOT_ID, { kind: 'ssh', serverId: 'a' })
    expect(usable()).toEqual(['a'])
    const bot = await manager.confirmGrant(BOT_ID, { kind: 'channel', channelKey: CHANNEL })
    expect(botChannelCeiling(bot, CHANNEL)).toBe('commands')
    expect((await open()).grantHolds).toEqual([{ kind: 'ssh', serverId: 'b', was: 'read' }])
    expect(usable()).toEqual(['a'])
  })

  it('is not settled by a change that sends the same grants and levels back', async () => {
    await write({
      ...held(heldSsh[0]!, heldChannel, heldHook),
      grants: [ssh('a', 'read')],
      channels: { [CHANNEL]: { enabled: true, maxLevel: 'write' } },
      webhooks: [hookAt('write')],
    })
    const before = await open()
    await manager.update(BOT_ID, { grants: before.grants, channels: before.channels })
    await manager.bindChannel(BOT_ID, CHANNEL, { maxLevel: 'write', replyMode: 'auto' })
    const bot = await manager.updateWebhook(BOT_ID, HOOK, { name: 'CI', maxLevel: 'write' })
    expect(bot.grantHolds).toHaveLength(3)
  })

  it('is settled by lowering, removing or approving, and what the user sets after is in effect', async () => {
    await write({
      ...held(...heldSsh, heldChannel, heldHook),
      grants: [ssh('a', 'read'), ssh('b', 'read')],
      channels: { [CHANNEL]: { enabled: true, maxLevel: 'write' } },
      webhooks: [hookAt('write')],
    })
    await open()
    await manager.bindChannel(BOT_ID, CHANNEL, { maxLevel: 'read' })
    await manager.updateWebhook(BOT_ID, HOOK, { maxLevel: 'read' })
    await manager.update(BOT_ID, { grants: [ssh('b', 'exec')] })
    await manager.grantSsh({ botId: BOT_ID, botName: 'Dev', role: 'main' }, 'chat-1', {
      serverId: 'b',
      level: 'exec',
      name: 'b',
      permanent: true,
    })
    expect((await manager.get(BOT_ID)).grantHolds).toBeUndefined()

    await manager.update(BOT_ID, { grants: [ssh('a', 'exec'), ssh('b', 'exec')] })
    await manager.bindChannel(BOT_ID, CHANNEL, { maxLevel: 'full' })
    const bot = await open()
    expect(bot.grantHolds).toBeUndefined()
    expect(usable()).toEqual(['a', 'b'])
    expect(botChannelCeiling(bot, CHANNEL)).toBe('full')
  })

  it('has a held webhook ask first, apart from work it opened before', async () => {
    await write({ webhooks: [hookAt('full')] })
    await open()
    const key = { 'x-kettu-key': 'run-1' }
    await manager.handleWebhookCall(signedCall(HOOK, SECRET, { run: 1 }, key))
    expect(sessions.created.map((item) => item.level)).toEqual(['full'])

    // The call also saves the Bot without waiting for it; that must not land on the edited file.
    await manager.dispose()
    const file1 = await stored()
    await write({ ...file1, ...held(heldHook) })
    await open()
    await manager.handleWebhookCall(signedCall(HOOK, SECRET, { run: 2 }, key))
    expect(sessions.created.map((item) => item.level)).toEqual(['full', 'read'])
    expect(sessions.created[1]?.prompt).toContain('level="asks first')
  })

  /** Moves the Bot out of this computer and returns what goes along, with a new computer open. */
  async function moveOut(): Promise<BotMoveBundle> {
    let bundle: BotMoveBundle | null = null
    const inner = manager as unknown as {
      callRemote: (call: { bundle: BotMoveBundle }) => Promise<{ ok: true; data: unknown }>
      targets: { discoverAllTargets: () => Promise<unknown[]> }
    }
    inner.callRemote = async (call) => {
      bundle = JSON.parse(JSON.stringify(call.bundle)) as BotMoveBundle
      return {
        ok: true,
        data: {
          moveVerification: {
            workspace: expectedMoveChecks(bundle.workspace),
            memory: expectedMoveChecks(bundle.memory),
            avatars: [],
            preservesExecutable: true,
          },
        },
      }
    }
    inner.targets.discoverAllTargets = async () => [
      { hostId: 'other', name: 'Other', online: true },
    ]
    await manager.moveHome(BOT_ID, 'other')

    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
    await write({ id: 'not-a-bot' })
    manager = new BotManager({
      userDataPath: dir,
      platform: 'darwin',
      hostName: () => 'Other',
      settings: hostSettings,
      projects: () => [],
      agents: () => [claudeCode()],
      sessions: sessions.bridge,
      emit: () => {},
      log: () => {},
    })
    return bundle!
  }

  it('goes along when the Bot moves to another computer', async () => {
    await write({ ...held(...heldSsh), grants: [ssh('a', 'read'), ssh('b', 'read')] })
    await open()
    await manager.confirmGrant(BOT_ID, { kind: 'ssh', serverId: 'a' })
    const bundle = await moveOut()
    const moved = await manager.moveIn(bundle, 'first')
    expect(moved.grantHolds).toEqual([{ kind: 'ssh', serverId: 'b', was: 'read' }])
    expect(moved.grants).toHaveLength(2)
  })

  it('keeps the limits of a Bot that moves to another computer (#9259)', async () => {
    const limits = {
      maxConcurrent: 2,
      maxDaily: 5,
      timeLimitMinutes: 60,
      maxUnattendedRounds: 3,
    }
    await write({ limits })
    expect((await open()).limits).toMatchObject(limits)
    const bundle = await moveOut()
    const moved = await manager.moveIn(bundle, 'first')
    expect(moved.limits).toMatchObject(limits)
    expect(await stored()).toMatchObject({ limitsVersion: 2, limits })
  })

  it('lifts the limits of a moved Bot whose bundle does not mark them (#9259)', async () => {
    await write({ limits: { maxConcurrent: 2, maxDaily: 5 } })
    await open()
    const bundle = await moveOut()
    delete (bundle.bot as BotMoveBundle['bot'] & { limitsVersion?: number }).limitsVersion
    const moved = await manager.moveIn(bundle, 'first')
    expect(moved.limits).toMatchObject({ maxConcurrent: null, maxDaily: null })
  })

  it.each(['write', 'commands'] as const)(
    'runs a webhook saved at %s at that level, with nothing on hold',
    async (maxLevel) => {
      await write({ grantsVersion: 1 })
      await open()
      const fields = { name: 'CI', instruction: 'Look at the failed run.' }
      const made = await manager.createWebhook(BOT_ID, { ...fields, maxLevel })
      expect(made.bot.grantHolds).toBeUndefined()
      const reopened = await open()
      expect(reopened.grantHolds).toBeUndefined()
      expect(reopened.webhooks?.[0]?.maxLevel).toBe(maxLevel)
      await manager.handleWebhookCall(signedCall(made.webhookId, SECRET, { run: 1 }))
      expect(sessions.created.map((item) => item.level)).toEqual([maxLevel])
    },
  )

  it('settles a held channel with role access when lowering both owner access and maxLevel to read', async () => {
    await write({
      ...held(heldChannel),
      channels: {
        [CHANNEL]: {
          enabled: true,
          maxLevel: 'full',
          access: { owner: 'act', member: 'ask' },
        },
      },
    })
    await open()
    const stillHeld = await manager.bindChannel(BOT_ID, CHANNEL, { access: { owner: 'ask' } })
    expect(stillHeld.grantHolds).toEqual([heldChannel])

    const settled = await manager.bindChannel(BOT_ID, CHANNEL, {
      access: { owner: 'ask' },
      maxLevel: 'read',
    })
    expect(settled.grantHolds).toBeUndefined()
    expect(settled.channels?.[CHANNEL]).toMatchObject({
      maxLevel: 'read',
      access: { owner: 'ask', member: 'ask' },
    })
    expect(botChannelCeiling(settled, CHANNEL)).toBe('read')
  })
})
