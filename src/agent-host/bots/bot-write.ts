// Merges serialized Bot config/grant/sync writes onto the latest live Bot record so concurrent
// chat mutations (new, send, rename, archive, delete) and metadata updates are never overwritten.

import type { Bot } from '@shared/bots'
import { notFound } from '../errors'

export interface BotConfigWriter {
  saveBotConfig(bot: Bot): Promise<void>
}

/**
 * Applies only the top-level fields that changed between `base` and `draft` onto `latest`.
 * Fields untouched by the write (such as `chats`, `defaultChatId`, `mainSessionId`, `unread`,
 * `lastWorkAt`, or `idleDismissedAt`) stay as they are in `latest`.
 */
export function mergeBotChanges(base: Bot, draft: Bot, latest: Bot): Bot {
  if (latest === base) return draft
  const merged: Bot = { ...latest }
  const keys = new Set<keyof Bot>([
    ...(Object.keys(base) as Array<keyof Bot>),
    ...(Object.keys(draft) as Array<keyof Bot>),
  ])
  for (const key of keys) {
    const baseVal: unknown = Reflect.get(base, key)
    const draftVal: unknown = Reflect.get(draft, key)
    if (Object.is(baseVal, draftVal)) continue
    if (key === 'updatedAt') {
      merged.updatedAt = Math.max(latest.updatedAt, draft.updatedAt)
    } else if (key === 'roleChangedAt') {
      if (typeof draftVal === 'number') {
        merged.roleChangedAt =
          typeof latest.roleChangedAt === 'number'
            ? Math.max(latest.roleChangedAt, draftVal)
            : draftVal
      } else {
        delete merged.roleChangedAt
      }
    } else if (draftVal === undefined) {
      Reflect.deleteProperty(merged, key)
    } else {
      Reflect.set(merged, key, draftVal)
    }
  }
  return merged
}

/**
 * Persists a serialized Bot update and commits only its changed fields back into `bots`.
 *
 * - Before writing, merges onto the latest in-memory Bot so edits made during earlier awaits
 *   (such as role reads or path resolution) are included on disk.
 * - If `saveBotConfig` throws, `bots` is left untouched so settings revert while concurrent chat
 *   mutations survive.
 * - After writing, merges again onto the latest in-memory Bot and returns `null` without
 *   resurrecting the entry if the Bot was deleted while the write was in flight.
 */
export async function saveBotPatch(
  bots: Map<string, Bot>,
  storage: BotConfigWriter,
  base: Bot,
  draft: Bot,
): Promise<Bot | null> {
  const botId = base.id
  const beforeWrite = bots.get(botId)
  if (!beforeWrite) return null
  const toSave = mergeBotChanges(base, draft, beforeWrite)
  await storage.saveBotConfig(toSave)
  const afterWrite = bots.get(botId)
  if (!afterWrite) return null
  const committed = mergeBotChanges(base, draft, afterWrite)
  bots.set(botId, committed)
  return committed
}

/** Same as `saveBotPatch`, throwing `not_found` if the Bot disappeared while the write ran. */
export async function requireBotPatch(
  bots: Map<string, Bot>,
  storage: BotConfigWriter,
  base: Bot,
  draft: Bot,
): Promise<Bot> {
  const saved = await saveBotPatch(bots, storage, base, draft)
  if (!saved) throw notFound(`Bot ${base.id} not found`)
  return saved
}
