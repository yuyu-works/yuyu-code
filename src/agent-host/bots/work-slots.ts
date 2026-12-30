// A launch and a limit continuation must compete for the same Bot and host slots.

import { holdsBotSlot, isBotRequestWaitingLimit, type Bot, type BotRequest } from '@shared/bots'

interface WorkSlotHost {
  bots: ReadonlyMap<string, Bot>
  requests: ReadonlyMap<string, BotRequest>
  launching: Set<string>
  reserved: ReadonlySet<string>
  globalLimit(): number | null
  routineWaitingForChildren(sessionId: string): boolean
  runsHeld(): boolean
  released(request: BotRequest): void
}

export class WorkSlots {
  private readonly waiters = new Map<string, () => void>()

  constructor(private readonly host: WorkSlotHost) {}

  /** A routine can keep its ledger row open between turns without occupying a slot. */
  waitingForChildren(request: BotRequest): boolean {
    return (
      request.source.kind === 'routine' &&
      !request.parentRequestId &&
      !!request.sessionId &&
      this.host.routineWaitingForChildren(request.sessionId)
    )
  }

  holds(request: BotRequest): boolean {
    return (
      (holdsBotSlot(request) && !this.waitingForChildren(request)) ||
      this.host.launching.has(request.id) ||
      this.host.reserved.has(request.id)
    )
  }

  limited(bot: Bot): boolean {
    return bot.limits.maxConcurrent !== null || this.host.globalLimit() !== null
  }

  available(bot: Bot, excludeIds?: ReadonlySet<string>, starting?: ReadonlySet<string>): boolean {
    if (this.host.runsHeld()) return false
    const botLimit = bot.limits.maxConcurrent
    const globalLimit = this.host.globalLimit()
    if (botLimit === null && globalLimit === null) return true
    let botRunning = starting?.has(bot.id) ? 1 : 0
    let globalRunning = starting?.size ?? 0
    for (const r of this.host.requests.values()) {
      if (excludeIds?.has(r.id) || r.archivedAt !== null || r.supersededBy) continue
      if (this.holds(r)) {
        globalRunning++
        if (r.botId === bot.id) botRunning++
      }
    }
    return (
      (botLimit === null || botRunning < botLimit) &&
      (globalLimit === null || globalRunning < globalLimit)
    )
  }

  /** Keep the planned reset on the request until the running summary replaces it. */
  reserve(request: BotRequest | undefined, wake: () => void): false | (() => void) | undefined {
    if (!request || !isBotRequestWaitingLimit(request)) return
    const bot = this.host.bots.get(request.botId)
    if (!bot || !this.limited(bot)) return
    const { launching } = this.host
    if (launching.has(request.id) || !this.available(bot)) {
      this.waiters.set(request.id, wake)
      return false
    }
    this.waiters.delete(request.id)
    launching.add(request.id)
    return () => {
      launching.delete(request.id)
      if (isBotRequestWaitingLimit(request)) this.host.released(request)
    }
  }

  /** Waking only schedules another attempt. It must reserve again after checking the limit. */
  wake(): void {
    for (const [id, wake] of this.waiters) {
      const request = this.host.requests.get(id)
      if (request && isBotRequestWaitingLimit(request)) {
        const bot = this.host.bots.get(request.botId)
        if (bot && !this.available(bot)) continue
        wake()
      }
      this.waiters.delete(id)
    }
  }

  clear(): void {
    this.waiters.clear()
  }
}
