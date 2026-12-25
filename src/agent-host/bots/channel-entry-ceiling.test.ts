// Channel turns without channelKey and without a parent request must conservatively fall back to
// 'read', matching WorkLevels.entryCeilingNow even when source.access is 'act'.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { effectiveBotRequestLevel } from '@shared/bot-grants'
import type { Bot } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { QuietBotManager } from '../testing/bot-manager'
import { tempFolder } from '../testing/temp'
import type { BotSessionBridge } from './manager'

const APP = '/Users/dev/app'
const log = (): void => {}

const agent = {
  id: 'claude-code',
  name: 'Claude Code',
  state: 'ready',
  limits: [],
  kettuServer: { runs: true, ready: true },
  capabilities: { mcp: true, mcpHttp: true, resumeSession: true },
} as unknown as AgentStatus

describe('channel entry ceiling fallback without channelKey', () => {
  let dir: string
  let manager: QuietBotManager
  let bot: Bot

  beforeEach(async () => {
    dir = await tempFolder('yuyu-channel-entry-')
    const settings = {
      ...DEFAULT_SETTINGS,
      locale: 'en',
      bots: { maxConcurrent: 6, allowAgentHandoff: true },
    } as unknown as HostSettings
    let seq = 0
    const sessions = {
      createMainSession: async () => ({ sessionId: `s-main-${++seq}` }),
      createWorkSession: async () => ({ sessionId: `s-work-${++seq}`, branch: null }),
      sendMessage: async () => {},
      readLatestReply: async () => 'Done.',
      archiveSession: async () => {},
      deleteSession: async () => {},
      isSessionRunning: () => false,
      workState: () => null,
      deliverReport: async () => true,
      botRefOf: () => ({ botId: bot.id, role: 'work', requestId: 'r', homeHostId: null }),
    } as Partial<BotSessionBridge> as BotSessionBridge

    manager = new QuietBotManager({
      userDataPath: dir,
      platform: 'darwin',
      hostName: () => 'Studio Mac',
      settings: () => settings,
      projects: () => [{ path: APP, name: 'app', missing: false, lastOpenedAt: 1 }],
      agents: () => [agent],
      sessions,
      emit: () => {},
      log,
      reportDebounceMs: 5,
    })
    await manager.load()
    bot = await manager.create({
      name: 'Ops',
      handle: 'ops',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: APP, level: 'full' }],
      channels: {
        'plugin:chat:room': { enabled: true, maxLevel: 'commands' },
      },
    })
  })

  afterEach(async () => {
    await manager.dispose()
  })

  it('caps a channel dispatch at read when channelKey and parentRequestId are both absent, even with access=act', async () => {
    const dispatched = await manager.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: APP,
      title: 'No channel key',
      prompt: 'Run changes',
      level: 'full',
      source: { kind: 'channel', access: 'act' },
      turnOrigin: 'outside',
    })
    expect(effectiveBotRequestLevel(dispatched)).toBe('read')
  })

  it('still caps a channel dispatch with channelKey at the channel ceiling', async () => {
    const dispatched = await manager.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: APP,
      title: 'With channel key',
      prompt: 'Run changes',
      level: 'full',
      source: { kind: 'channel', channelKey: 'plugin:chat:room', access: 'act' },
      turnOrigin: 'outside',
    })
    expect(effectiveBotRequestLevel(dispatched)).toBe('commands')
  })
})
