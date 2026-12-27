// How many routines and Bots of this computer stop with each agent's subscription. They are listed
// once, then followed through the events the host tells its windows.

import type { HostEvent, RoutineList } from '@shared/agent-host'
import { decodeProviderModelChoice } from '@shared/agent-providers'
import type { BotView } from '@shared/bots'
import type { RoutineView } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import type { SubscriptionUse } from '../agent-manager/subscriptions'

type Runs = { agentId: AgentId; model: string | null }

export interface SubscriptionUsesHost {
  routines(): Promise<Pick<RoutineList, 'routines' | 'problem'>>
  bots(): Promise<readonly BotView[]>
  /** What a Bot's routine runs on; null when the Bot is not here. */
  resolveRoutine(botId: string, routine: RoutineView): Runs | null
  counted(use: ReadonlyMap<AgentId, SubscriptionUse>): void
}

/** The agent whose subscription it runs on; null for the model of another provider. */
const ownAgent = ({ agentId, model }: Runs): AgentId | null =>
  model !== null && decodeProviderModelChoice(model) ? null : agentId

export class SubscriptionUses {
  /** By id, null once removed: a list asked for before that may still hold it. */
  private readonly routines = new Map<string, RoutineView | null>()
  /** The agent each Bot works with on its subscription, null for a Bot that does not. */
  private readonly bots = new Map<string, AgentId | null>()
  private listed = false
  private told: string | null = null

  constructor(private readonly host: SubscriptionUsesHost) {}

  async start(): Promise<void> {
    const [{ routines, problem }, bots] = await Promise.all([
      this.host.routines(),
      this.host.bots(),
    ])
    // Nobody knows how many there are while their file cannot be read.
    if (problem) return
    // What an event told meanwhile is newer.
    for (const routine of routines) {
      if (!this.routines.has(routine.id)) this.routines.set(routine.id, routine)
    }
    for (const bot of bots) if (!this.bots.has(bot.id)) this.bots.set(bot.id, this.botAgent(bot))
    this.listed = true
    this.count()
  }

  /** Takes an event the host tells its windows. */
  saw(event: HostEvent): void {
    if (event.type === 'routine.changed') this.routines.set(event.routine.id, event.routine)
    else if (event.type === 'routine.removed') this.routines.set(event.routineId, null)
    else if (event.type === 'bot.changed') this.bots.set(event.bot.id, this.botAgent(event.bot))
    else if (event.type === 'bot.removed') this.bots.set(event.botId, null)
    else return
    this.count()
  }

  private botAgent(bot: BotView): AgentId | null {
    return bot.paused || bot.relocatedTo ? null : ownAgent(bot)
  }

  private routineAgent(routine: RoutineView): AgentId | null {
    // A one-time routine that has run is off too.
    if (!routine.enabled) return null
    const runs = routine.botId ? this.host.resolveRoutine(routine.botId, routine) : null
    if (runs) return ownAgent(runs)
    const elsewhere = routine.options.some(
      ({ value }) => typeof value === 'string' && decodeProviderModelChoice(value) !== null,
    )
    return elsewhere ? null : routine.agentId
  }

  private count(): void {
    if (!this.listed) return
    const use = new Map<AgentId, SubscriptionUse>()
    const add = (agentId: AgentId | null, kind: keyof SubscriptionUse): void => {
      if (!agentId) return
      const counts = use.get(agentId) ?? { routines: 0, bots: 0 }
      use.set(agentId, { ...counts, [kind]: counts[kind] + 1 })
    }
    for (const routine of this.routines.values()) {
      if (routine) add(this.routineAgent(routine), 'routines')
    }
    for (const agentId of this.bots.values()) add(agentId, 'bots')
    const told = JSON.stringify([...use].sort(([a], [b]) => (a < b ? -1 : 1)))
    if (told === this.told) return
    this.told = told
    this.host.counted(use)
  }
}
