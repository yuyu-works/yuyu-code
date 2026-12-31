// A role file that changed on disk while it was edited.

import type { BotChangeFailReason } from '@shared/bots'
import { HostError } from '../errors'
import type { LogFn } from '../storage'
import type { BotRoleSnapshot, BotRoleStat, BotStorage } from './storage'

/** 磁盘 ROLE.md 刚写入后的粗粒度时钟保护窗口（ms），规避 Linux 等系统同时间片同长度原地修改漏检。 */
export const ROLE_STAT_GUARD_MS = 50

export function sameRoleStat(a: BotRoleStat, b: BotRoleStat): boolean {
  return (
    a.exists === b.exists &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.size === b.size &&
    a.ino === b.ino
  )
}

export function roleConflictError(message?: string): HostError {
  return new HostError(
    'conflict',
    message ??
      'ROLE.md was modified externally since it was last loaded. Reload the latest ROLE.md before saving.',
    { reason: 'role_conflict' satisfies BotChangeFailReason },
  )
}

export async function freshRole(
  storage: BotStorage,
  botId: string,
  cached?: BotRoleSnapshot,
  readOnlyLog?: LogFn,
): Promise<BotRoleSnapshot> {
  if (!cached) return storage.readRole(botId)
  const recent =
    cached.mtimeMs !== null && Math.abs(Date.now() - cached.mtimeMs) < ROLE_STAT_GUARD_MS
  if (recent && !readOnlyLog) return storage.readRole(botId)
  let stat: BotRoleStat
  try {
    stat = await storage.statRole(botId)
  } catch (error) {
    // Only a locked metadata check may reuse an approved role for read-only dispatch.
    // A changed fingerprint or a failed review must still block the send.
    const code = (error as NodeJS.ErrnoException).code
    if (!readOnlyLog || cached.ctimeNs === null || (code !== 'EACCES' && code !== 'EBUSY')) {
      throw error
    }
    readOnlyLog('warn', `ROLE.md busy for Bot ${botId}. Using the cached role for read-only work.`)
    return cached
  }
  if (!recent && sameRoleStat(cached, stat)) return cached
  return storage.readRole(botId)
}
