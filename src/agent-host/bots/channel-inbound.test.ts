import { describe, expect, it, vi } from 'vitest'
import type { Bot, BotGrantLevel, BotRequest } from '@shared/bots'
import { HostError } from '../errors'
import { ChannelInbound, type ChannelInboundHost } from './channel-inbound'
import type { ChannelInboundMessage } from './channels/types'
import type { RequestLedger } from './request-ledger'

const CHANNEL = 'plugin:gh:issues'

function makeBot(): Bot {
  return {
    id: 'bot-1',
    name: 'Dev',
    handle: 'dev',
    agentId: 'claude-code',
    grants: [{ kind: 'project', hostId: null, path: '/Users/dev/app', level: 'full' }],
    channels: { [CHANNEL]: { enabled: true, maxLevel: 'read' } },
    limits: { maxConcurrent: 4, maxDaily: null, maxWorkMinutes: 30 },
    createdAt: 1,
    updatedAt: 1,
    chats: [],
  } as unknown as Bot
}

function makeExisting(bot: Bot): BotRequest {
  return {
    id: 'req-existing',
    botId: bot.id,
    title: 'acme/app#42',
    prompt: 'first comment',
    source: {
      kind: 'channel',
      channelKey: CHANNEL,
      channelTitle: 'GitHub',
      chatId: 'acme/app',
      threadId: '42',
      key: 'issue:42',
      asked: 'first comment',
      repliedAt: null,
    },
    targetHostId: null,
    targetHostName: 'Mac',
    targetPlatform: 'darwin',
    projectPath: '/Users/dev/app',
    projectName: 'app',
    agentId: 'claude-code',
    model: null,
    level: 'read',
    scope: { level: 'read', web: true },
    worktree: false,
    branch: null,
    sessionId: 'sess-existing',
    status: 'delivered',
    summary: 'done',
    error: null,
    dedupKey: 'msg-1',
    createdAt: 100,
    updatedAt: 100,
    startedAt: 100,
    endedAt: 200,
    archivedAt: null,
  }
}

function makeMessage(overrides: Partial<ChannelInboundMessage> = {}): ChannelInboundMessage {
  return {
    botId: 'bot-1',
    channelKey: CHANNEL,
    channelTitle: 'GitHub',
    channelShortLabel: 'GH',
    connectionId: null,
    deliveryId: 'del-2',
    dedupId: 'msg-2',
    chatId: 'acme/app',
    threadId: '42',
    key: 'issue:42',
    keyTitle: 'Issue #42',
    scope: 'acme/app',
    messageId: 'm-2',
    isDirect: false,
    senderLabel: 'Alice',
    role: 'contributor',
    access: 'ask',
    text: 'Please check the follow-up comment',
    capabilities: { direct: false, group: true, pairing: false },
    ...overrides,
  } as ChannelInboundMessage
}

function makeHarness(options: { later?: boolean; sendError?: Error } = {}) {
  const bot = makeBot()
  const existing = makeExisting(bot)
  const requestMap = new Map<string, BotRequest>([[existing.id, existing]])
  const requests = Object.assign(requestMap, {
    recallThread: vi.fn(async () => {}),
    recall: vi.fn(async () => {}),
    recallSession: vi.fn(async () => {}),
  }) as unknown as RequestLedger
  const bots = new Map<string, Bot>([[bot.id, bot]])

  const dispatched: Array<Parameters<ChannelInboundHost['dispatch']>[0]> = []
  const noteUnanswered = vi.fn()
  const tell = vi.fn(async () => {})
  const noteNotSent = vi.fn(async () => {})
  const sendToWork = vi.fn(async () => {
    if (options.sendError) throw options.sendError
  })

  const host: ChannelInboundHost = {
    waiting: {
      requests,
      now: () => 1_000,
      disposed: () => false,
      log: () => {},
      settling: () => false,
      reporting: () => false,
      probe: async () => ({
        kind: 'found',
        state: {
          status: 'ready',
          permissionCount: 0,
          error: null,
          lastTurnEndedAt: 200,
          workPending: false,
        },
      }),
      gone: async () => {},
      over: () => {},
      changed: () => {},
      save: async () => {},
    },
    platform: 'darwin',
    sessions: {
      isSessionRunning: () => false,
      messagesKept: async () => {},
    } as unknown as ChannelInboundHost['sessions'],
    bots,
    requests,
    now: () => 1_000,
    disposed: () => false,
    log: () => {},
    senderNow: (_b, msg) => ({ role: msg.role, access: msg.access }),
    keepFile: async () => '',
    recordPaused: async () => {},
    withChat: (b) => b,
    persistBot: async () => {},
    persistRequests: async () => {},
    senderRestored: async () => {},
    changed: async () => {},
    openChat: async () => ({ sessionId: 'chat-1', release: () => {} }),
    noteLatest: () => {},
    recordWork: () => {},
    roleText: async () => 'Be helpful.',
    listTargets: async () => [
      {
        hostId: null,
        hostName: 'Mac',
        platform: 'darwin',
        online: true,
        self: true,
        projects: [{ path: '/Users/dev/app', name: 'app' }],
        agents: [],
        load: null,
      } as unknown as Awaited<ReturnType<ChannelInboundHost['listTargets']>>[number],
    ],
    dispatch: vi.fn(async (params) => {
      dispatched.push(params)
      const created: BotRequest = {
        ...existing,
        id: `req-new-${dispatched.length}`,
        sessionId: `sess-new-${dispatched.length}`,
        status: 'running',
        dedupKey: params.dedupKey ?? null,
        source: params.source ?? existing.source,
      }
      requestMap.set(created.id, created)
      return created
    }),
    cancel: async () => {},
    levelAs: () => 'read' as BotGrantLevel,
    workLevel: async () => 'read' as BotGrantLevel,
    setLevel: (req, level) => {
      req.level = level
    },
    workFrom: () => ({
      sessionId: '',
      title: 'Dev',
      report: false,
      outside: true,
    }),
    sendToWork,
    answersLater: () => options.later ?? true,
    noteUnanswered,
    tell,
    noteNotSent,
  }

  return {
    bot,
    existing,
    host,
    inbound: new ChannelInbound(host),
    dispatched,
    noteUnanswered,
    tell,
    sendToWork,
  }
}

describe('ChannelInbound follow-up refusal handling', () => {
  it('keeps the time published by a follow-up when recording its receipt', async () => {
    const h = makeHarness()
    const saved: number[] = []
    h.host.persistRequests = async () => {
      saved.push(h.existing.updatedAt)
    }
    h.sendToWork.mockImplementationOnce(async () => {
      h.existing.updatedAt = 2_000
    })
    expect(await h.inbound.take(makeMessage())).toMatchObject({ accepted: true })
    expect(saved.at(-1)).toBe(2_000)
  })

  it.each([true, false])(
    'falls back to dispatching new work when goOn is refused with forbidden (answersLater=%s)',
    async (later) => {
      const h = makeHarness({
        later,
        sendError: new HostError('forbidden', 'This session was widened by the owner.'),
      })
      const originalSource = h.existing.source
      const msg = makeMessage()
      const answer = await h.inbound.take(msg)

      expect(h.sendToWork).toHaveBeenCalledTimes(1)
      expect(h.dispatched).toHaveLength(1)
      expect(h.dispatched[0]).toMatchObject({
        botId: h.bot.id,
        dedupKey: msg.dedupId,
        turnOrigin: 'outside',
        source: {
          kind: 'channel',
          channelKey: CHANNEL,
          key: 'issue:42',
          inboundId: msg.dedupId,
        },
      })
      expect(h.existing.source).toBe(originalSource)
      expect(h.existing.level).toBe('read')
      expect(h.noteUnanswered).not.toHaveBeenCalled()
      expect(answer.accepted).toBe(true)
      if (later) expect(answer.reply).toBeUndefined()
      else expect(answer.reply).toContain('Accepted by Dev')
    },
  )

  it('falls back to dispatching new work without retrying the same refused work when handed from waiting queue', async () => {
    const h = makeHarness({
      later: true,
      sendError: new HostError('forbidden', 'This session was widened by the owner.'),
    })
    const msg = makeMessage()
    const handWaiting = (
      h.inbound as unknown as {
        handWaiting(item: {
          requestId: string
          at: number
          level: BotGrantLevel
          message: ChannelInboundMessage
        }): Promise<string>
      }
    ).handWaiting.bind(h.inbound)

    const result = await handWaiting({
      requestId: h.existing.id,
      at: 900,
      level: 'read',
      message: msg,
    })

    expect(result).toBe('handed')
    expect(h.sendToWork).toHaveBeenCalledTimes(1)
    expect(h.dispatched).toHaveLength(1)
    expect(h.noteUnanswered).not.toHaveBeenCalled()
  })

  it('calls noteUnanswered so the owner sees non-forbidden goOn failures even when answersLater is true', async () => {
    const h = makeHarness({
      later: true,
      sendError: new HostError('conflict', 'Remote computer refused delivery.'),
    })
    const originalSource = h.existing.source
    const msg = makeMessage()
    const answer = await h.inbound.take(msg)

    expect(answer).toEqual({
      accepted: false,
      reason: 'Remote computer refused delivery.',
    })
    expect(h.dispatched).toHaveLength(0)
    expect(h.existing.source).toBe(originalSource)
    expect(h.noteUnanswered).toHaveBeenCalledTimes(1)
    expect(h.noteUnanswered).toHaveBeenCalledWith(h.bot, msg, 'Remote computer refused delivery.')
  })

  it('calls noteUnanswered once for a non-forbidden failure from the waiting queue', async () => {
    const h = makeHarness({
      later: true,
      sendError: new HostError('conflict', 'Session stopped unexpectedly.'),
    })
    const msg = makeMessage()
    const handWaiting = (
      h.inbound as unknown as {
        handWaiting(item: {
          requestId: string
          at: number
          level: BotGrantLevel
          message: ChannelInboundMessage
        }): Promise<string>
      }
    ).handWaiting.bind(h.inbound)

    const result = await handWaiting({
      requestId: h.existing.id,
      at: 900,
      level: 'read',
      message: msg,
    })

    expect(result).toBe('handed')
    expect(h.dispatched).toHaveLength(0)
    expect(h.noteUnanswered).toHaveBeenCalledTimes(1)
    expect(h.noteUnanswered).toHaveBeenCalledWith(h.bot, msg, 'Session stopped unexpectedly.')
  })
})
