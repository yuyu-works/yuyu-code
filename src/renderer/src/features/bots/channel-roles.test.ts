import { describe, expect, it, vi } from 'vitest'

vi.mock('./bot-page-model', () => ({ useBotChannels: () => [] }))
import { BOT_OWNER_ROLE } from '@shared/bot-channel-roles'
import {
  botChannelCeiling,
  type BotChannelView,
  type BotGrantLevel,
  type BotView,
} from '@shared/bots'
import { entryRolesOf } from './channel-roles'

const CHANNEL_KEY = 'telegram'

const channelView = {
  channelKey: CHANNEL_KEY,
  pluginId: 'tg',
  pluginTitle: 'Telegram',
  title: { en: 'Telegram' },
  capabilities: { direct: true, group: true, pairing: true },
  roles: [
    { id: BOT_OWNER_ROLE, default: 'act' },
    { id: 'member', default: 'ask' },
  ],
  connections: [],
  missingRequiredSettings: [],
} as unknown as BotChannelView

function botWith(maxLevel?: BotGrantLevel, held = false): BotView {
  return {
    id: 'bot-1',
    name: 'Helper',
    handle: 'helper',
    channels: {
      [CHANNEL_KEY]: {
        enabled: true,
        ...(maxLevel ? { maxLevel } : {}),
      },
    },
    ...(held
      ? {
          grantHolds: [
            {
              kind: 'channel',
              channelKey: CHANNEL_KEY,
              was: 'write',
            },
          ],
        }
      : {}),
  } as unknown as BotView
}

describe('entryRolesOf legacy channel levels', () => {
  it.each(['write', 'commands', 'full'] as const)(
    'treats legacy %s maxLevel as act for owner before roles are saved, while preserving maxLevel verbatim',
    (level) => {
      const bot = botWith(level)
      const entry = entryRolesOf(bot, channelView)
      expect(entry).not.toBeNull()
      expect(entry!.accessOf(BOT_OWNER_ROLE)).toBe('act')
      expect(botChannelCeiling(bot, CHANNEL_KEY)).toBe(level)
    },
  )

  it('keeps legacy read and unset maxLevel as ask', () => {
    expect(entryRolesOf(botWith('read'), channelView)!.accessOf(BOT_OWNER_ROLE)).toBe('ask')
    expect(entryRolesOf(botWith(undefined), channelView)!.accessOf(BOT_OWNER_ROLE)).toBe('ask')
  })

  it('caps owner access to ask while the channel grant is held', () => {
    const bot = botWith('commands', true)
    expect(entryRolesOf(bot, channelView)!.accessOf(BOT_OWNER_ROLE)).toBe('ask')
    expect(botChannelCeiling(bot, CHANNEL_KEY)).toBe('read')
  })
})
