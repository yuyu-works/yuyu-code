import { describe, expect, it, vi } from 'vitest'

vi.mock('./bot-page-model', () => ({ useBotChannels: () => [], useSshServers: () => [] }))
vi.mock('@renderer/components/ui/toast', () => ({ toast: () => {} }))
vi.mock('@renderer/features/settings/controls', () => ({ SetButton: () => null }))
vi.mock('@renderer/lib/host', () => ({ errorMessage: (error: unknown) => String(error) }))
vi.mock('@renderer/stores/bots', () => ({ useBotsStore: () => () => Promise.resolve() }))
vi.mock('./entry-rows', () => ({ PlainRow: () => null, Section: () => null }))
import { BOT_OWNER_ROLE } from '@shared/bot-channel-roles'
import {
  botChannelCeiling,
  settleBotGrantHolds,
  type Bot,
  type BotChannelView,
  type BotGrantLevel,
  type BotView,
} from '@shared/bots'
import { entryRolesOf } from './channel-roles'
import { lowerHeldChannelPatch } from './held-channel-patch'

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

describe('lowerHeldChannelPatch', () => {
  it('passes maxLevel read alongside owner access ask for a role-configured channel so the hold settles', () => {
    const bot = {
      id: 'bot-1',
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude-code',
      grants: [],
      channels: {
        [CHANNEL_KEY]: {
          enabled: true,
          maxLevel: 'full' as const,
          access: { [BOT_OWNER_ROLE]: 'act' as const, member: 'ask' as const },
        },
      },
      grantHolds: [{ kind: 'channel' as const, channelKey: CHANNEL_KEY, was: 'read' as const }],
      createdAt: 1,
      updatedAt: 1,
      chats: [],
    } as unknown as BotView

    const patch = lowerHeldChannelPatch(bot, CHANNEL_KEY)
    expect(patch).toEqual({ access: { [BOT_OWNER_ROLE]: 'ask' }, maxLevel: 'read' })

    const existing = bot.channels![CHANNEL_KEY]!
    const mergedAccess = { ...existing.access }
    for (const [role, choice] of Object.entries(patch.access ?? {})) {
      if (choice === null) delete mergedAccess[role]
      else if (choice !== undefined) mergedAccess[role] = choice
    }
    const settled = settleBotGrantHolds({
      ...(bot as unknown as Bot),
      channels: {
        ...bot.channels,
        [CHANNEL_KEY]: {
          ...existing,
          ...(patch.maxLevel !== undefined ? { maxLevel: patch.maxLevel } : {}),
          ...(patch.access ? { access: mergedAccess } : {}),
        },
      },
    })
    expect(settled.grantHolds).toBeUndefined()
  })

  it('passes maxLevel read for a channel without saved role access', () => {
    const bot = botWith('full', true)
    expect(lowerHeldChannelPatch(bot, CHANNEL_KEY)).toEqual({ maxLevel: 'read' })
  })
})
