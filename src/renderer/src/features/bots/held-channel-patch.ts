import { BOT_OWNER_ROLE } from '@shared/bot-channel-roles'
import type { BotChannelBindingPatch, BotView } from '@shared/bots'

/** The patch that lowers a held channel binding back to read-only. */
export function lowerHeldChannelPatch(
  bot: Pick<BotView, 'channels'>,
  channelKey: string,
): BotChannelBindingPatch {
  const chosen = bot.channels?.[channelKey]?.access?.[BOT_OWNER_ROLE] !== undefined
  return chosen ? { access: { [BOT_OWNER_ROLE]: 'ask' }, maxLevel: 'read' } : { maxLevel: 'read' }
}
