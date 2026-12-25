// Legacy channel bindings (with maxLevel in the 4-level model and no per-role `access` map) must
// preserve the exact level the owner could reach before role support: read, write, commands, full.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { effectiveBotRequestLevel } from '@shared/bot-grants'
import type { Bot, BotGrantLevel } from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { QuietBotManager } from '../testing/bot-manager'
import { tempFolder } from '../testing/temp'
import { channelSender } from './channels/roles'
import type { InstalledBotChannel } from '../plugins/service'
import type { BotSessionBridge } from './manager'

const APP = '/Users/dev/app'
const CHANNEL = 'plugin:chat:legacy'
const INSTALLED: InstalledBotChannel = {
  channelKey: CHANNEL,
  pluginId: 'chat',
  pluginName: 'chat-bot',
  pluginTitle: 'Chat',
  pluginIcon: null,
  channel: {
    id: 'legacy',
    title: { en: 'Chat' },
    shortLabel: 'CH',
    roles: [
      { id: 'owner', title: { en: 'Owner' }, default: 'act' },
      { id: 'member', title: { en: 'Member' }, default: 'ask' },
    ],
    capabilities: {
      direct: true,
      group: true,
      pairing: true,
    },
  },
  permissions: ['bots.bridge'],
  missingRequiredSettings: [],
}
const OWNER_ROLE = { id: 'owner', title: { en: 'Owner' }, default: 'act' as const }
const MEMBER_ROLE = { id: 'member', title: { en: 'Member' }, default: 'ask' as const }
const log = (): void => {}

const agent = {
  id: 'claude-code',
  name: 'Claude Code',
  state: 'ready',
  limits: [],
  kettuServer: { runs: true, ready: true },
  capabilities: { mcp: true, mcpHttp: true, resumeSession: true },
} as unknown as AgentStatus

describe('legacy 4-level channel ceilings for owner', () => {
  let dir: string
  let manager: QuietBotManager

  beforeEach(async () => {
    dir = await tempFolder('yuyu-legacy-ch-')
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
      botRefOf: () => ({ botId: 'b', role: 'work', requestId: 'r', homeHostId: null }),
    } as Partial<BotSessionBridge> as BotSessionBridge

    manager = new QuietBotManager({
      userDataPath: dir,
      platform: 'darwin',
      hostName: () => 'Studio Mac',
      settings: () => settings,
      projects: () => [{ path: APP, name: 'app', missing: false, lastOpenedAt: 1 }],
      agents: () => [agent],
      sessions,
      channelPlugins: {
        installedChannels: () => [INSTALLED],
        deliver: async () => {},
        hook: async () => [],
      },
      emit: () => {},
      log,
      reportDebounceMs: 5,
    })
    await manager.load()
  })

  afterEach(async () => {
    await manager.dispose()
  })

  it.each<BotGrantLevel>(['read', 'write', 'commands', 'full'])(
    'keeps owner channel level at %s for legacy binding without per-role access',
    async (maxLevel) => {
      const bot: Bot = await manager.create({
        name: `Bot-${maxLevel}`,
        handle: `bot-${maxLevel}`,
        agentId: 'claude-code',
        grants: [{ kind: 'project', hostId: null, path: APP, level: 'full' }],
        channels: {
          [CHANNEL]: { enabled: true, maxLevel },
        },
      })
      const sender = channelSender({
        bot,
        channelKey: CHANNEL,
        chatId: 'room-1',
        roles: [OWNER_ROLE, MEMBER_ROLE],
        pairing: true,
        paired: true,
        claimed: undefined,
      })
      expect(sender.role).toBe('owner')
      expect(sender.access).toBe(maxLevel === 'read' ? 'ask' : 'act')
      if (sender.access === 'ignore') throw new Error('Expected owner access, got ignore')

      // Role level through BotChannelManager is capped by botChannelCeiling.
      const channels = (
        manager as unknown as {
          channels: { roleLevel(b: Bot, key: string, chatId: string, role: string): BotGrantLevel }
        }
      ).channels
      expect(channels.roleLevel(bot, CHANNEL, 'room-1', sender.role)).toBe(maxLevel)

      // Channel-sourced work dispatch using sender.access is capped at maxLevel.
      const work = await manager.dispatch({
        botId: bot.id,
        targetHostId: null,
        projectPath: APP,
        title: `Legacy ${maxLevel}`,
        prompt: 'Work',
        level: 'full',
        source: {
          kind: 'channel',
          channelKey: CHANNEL,
          chatId: 'room-1',
          role: sender.role,
          access: sender.access,
        },
        turnOrigin: 'outside',
      })
      expect(effectiveBotRequestLevel(work)).toBe(maxLevel)

      // Group chat turn ceiling for owner on this channel is also capped at maxLevel.
      const withChat: Bot = {
        ...bot,
        chats: [
          ...(bot.chats ?? []),
          {
            id: `chat-${maxLevel}`,
            kind: 'channel',
            title: 'Group',
            archived: false,
            sessionId: `s-group-${maxLevel}`,
            createdAt: 1,
            updatedAt: 1,
            channel: { channelKey: CHANNEL, chatId: 'room-1' },
          },
        ],
      }
      ;(manager as unknown as { bots: Map<string, Bot> }).bots.set(bot.id, withChat)
      expect(manager.turnCeiling(`s-group-${maxLevel}`, { role: 'owner', chatId: 'room-1' })).toBe(
        maxLevel,
      )
    },
  )
})
