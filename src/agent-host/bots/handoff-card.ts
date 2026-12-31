// The owner confirms handing off read-only work from outside.

import { HANDOFF_REASON_CHARS, type BotHandoffAsk } from '@shared/bot-handoff-ask'
import type { Bot } from '@shared/bots'
import type { Platform } from '@shared/platform'
import { cutText } from '@shared/whole-text'
import type { BotHandoffParams, BotTargetAccessCardDraft } from './manager-deps'

/** The ask from `from` to hand `bot` a job, with all of what it would be given. */
export function handoffCard(
  from: Pick<Bot, 'id' | 'name' | 'handle'>,
  bot: Bot,
  params: Pick<BotHandoffParams, 'title' | 'text' | 'contextSummary'>,
  platform: Platform,
  external?: BotHandoffAsk['external'],
  remoteHost?: { hostId: string; hostName: string },
): BotTargetAccessCardDraft {
  const title = params.title?.trim()
  const firstLine =
    params.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  const text = [
    title && title !== firstLine ? title : '',
    params.text,
    params.contextSummary?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    botId: from.id,
    botName: from.name,
    botHandle: from.handle,
    hostId: remoteHost?.hostId ?? null,
    // A client older than this card shows it as an ask for a computer, by this name and reason.
    hostName: remoteHost ? `@${bot.handle} (${remoteHost.hostName})` : `@${bot.handle}`,
    platform,
    online: true,
    alreadyAuthorizedHost: false,
    requestedProjectPath: null,
    requestedProjectName: null,
    availableProjects: [],
    existingProjects: [],
    reason: cutText(text, HANDOFF_REASON_CHARS),
    level: 'read',
    handoff: {
      botId: bot.id,
      name: bot.name,
      handle: bot.handle,
      text,
      textLength: text.length,
      ...(external ? { external } : {}),
    },
  }
}
