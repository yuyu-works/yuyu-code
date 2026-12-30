import type { BotHandoffView, BotReassignRef, BotView } from '@shared/bots'
import { botHost, botKey } from '@renderer/lib/host'

function scopeReassignRef(
  hostId: string | null,
  ref: BotReassignRef | undefined,
): BotReassignRef | undefined {
  if (!ref) return undefined
  const scoped = botKey(hostId, ref.botId)
  return scoped === ref.botId ? ref : { ...ref, botId: scoped }
}

/** Ensures a `BotHandoffView`'s Bot IDs carry `hostId`'s renderer scope. */
export function scopeBotHandoff(hostId: string | null, h: BotHandoffView): BotHandoffView {
  const fromBotId = typeof h.fromBotId === 'string' ? botKey(hostId, h.fromBotId) : h.fromBotId
  const toBotId = botKey(hostId, h.toBotId)
  const reassignedTo = scopeReassignRef(hostId, h.reassignedTo)
  const reassignedFrom = scopeReassignRef(hostId, h.reassignedFrom)
  if (
    fromBotId === h.fromBotId &&
    toBotId === h.toBotId &&
    reassignedTo === h.reassignedTo &&
    reassignedFrom === h.reassignedFrom
  ) {
    return h
  }
  return {
    ...h,
    fromBotId,
    toBotId,
    ...(reassignedTo ? { reassignedTo } : {}),
    ...(reassignedFrom ? { reassignedFrom } : {}),
  }
}

/** Replaces matching `BotHandoffView`s across every Bot belonging to `home`. */
export function applyBotHandoffBatch(
  byId: Readonly<Record<string, BotView>>,
  homes: Readonly<Record<string, string | null>>,
  home: string | null,
  handoffs: readonly BotHandoffView[],
): Record<string, BotView> | null {
  if (handoffs.length === 0) return null
  const updatedById = new Map<string, BotHandoffView>()
  for (const h of handoffs) updatedById.set(h.id, h)
  let nextById: Record<string, BotView> | null = null
  for (const [id, bot] of Object.entries(byId)) {
    const botHome = id in homes ? homes[id]! : botHost(id)
    if (botHome !== home || !bot.handoffs?.length) continue
    let changed = false
    const mapped = bot.handoffs.map((item) => {
      const next = updatedById.get(item.id)
      if (!next) return item
      changed = true
      return next
    })
    if (!changed) continue
    nextById ??= { ...byId }
    nextById[id] = { ...bot, handoffs: mapped }
  }
  return nextById
}

/** Builds the RPC params for archive/unarchive, omitting empty lists for older-host compatibility. */
export function buildArchiveParams(
  requestIds: readonly string[],
  handoffIds: readonly string[],
): { requestIds?: string[]; handoffIds?: string[] } | null {
  if (requestIds.length === 0 && handoffIds.length === 0) return null
  return {
    ...(requestIds.length > 0 ? { requestIds: [...requestIds] } : {}),
    ...(handoffIds.length > 0 ? { handoffIds: [...handoffIds] } : {}),
  }
}
