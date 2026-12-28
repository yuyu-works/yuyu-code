import { decodeProviderModelChoice } from './agent-providers'
import type { AgentSubscription } from './agent-subscription'
import type { BotView } from './bots'
import {
  accountPlan,
  canEditSubscription,
  type AccountPlan,
  type PlanTarget,
  type PlanAgent,
} from './plan-subscriptions'
import type { RoutineView } from './routines'
import type { AgentId } from './thread'

/** Dates belong to the whole account. Sign-in, refusals and affected work belong to this profile. */
export function subscriptionDetail(target: PlanTarget, today: string, account?: AccountPlan) {
  const local = target.agent.subscription
  if (!local) return
  const subscription = account?.subscription
    ? { ...local, date: account.subscription.date, renews: account.subscription.renews }
    : local
  const { attention, subscription: eligible } = accountPlan(
    [{ ...target, agent: { ...target.agent, subscription } }],
    today,
  )
  if (!eligible) return
  const date = subscription.date
  const days = date ? (Date.parse(date.day) - Date.parse(today)) / 86400000 : undefined
  const recheck =
    attention === 'stopped' ||
    (attention !== 'login' && date?.source === 'exact' && date.day < today)
  const automatic = attention !== 'stopped' && canEditSubscription(target.agent)
  return {
    target,
    subscription,
    attention,
    days,
    recheck,
    automatic,
    edit: automatic && !recheck,
    renew: attention === 'soon' || attention === 'stopped',
  }
}

export function subscriptionRecheckFailed(
  previous: AgentSubscription,
  current: PlanAgent | undefined,
) {
  return Boolean(previous.stopped && current?.subscription?.stopped)
}

export function affectedCounts(subscription: Pick<AgentSubscription, 'routines' | 'bots'>) {
  return (['routines', 'bots'] as const).flatMap((kind) => {
    const count = subscription[kind]
    return count && count > 0 ? [[kind, count] as const] : []
  })
}

type Task = Pick<
  RoutineView,
  'id' | 'name' | 'agentId' | 'enabled' | 'options' | 'botId' | 'inheritBotAgent'
>
type Bot = Pick<BotView, 'id' | 'name' | 'agentId' | 'paused' | 'relocatedTo' | 'model'>
export interface SubscriptionWork {
  kind: 'routines' | 'bots'
  id: string
  name: string
  inherits?: string
}

const external = (value: unknown) =>
  typeof value === 'string' && decodeProviderModelChoice(value) !== null

/** Mirror SubscriptionUses and the scheduler's Bot model inheritance. Keep only names and ids. */
export function subscriptionWork(
  agentId: AgentId,
  routines: readonly Task[],
  bots: readonly Bot[],
  modelKey = 'model',
) {
  const result: SubscriptionWork[] = []
  const byId = new Map(bots.map((bot) => [bot.id, bot]))
  for (const task of routines) {
    if (!task.enabled) continue
    const bot = task.botId ? byId.get(task.botId) : undefined
    const inherits = bot && task.inheritBotAgent ? bot : undefined
    if ((inherits ?? task).agentId !== agentId) continue
    const explicit =
      !inherits &&
      task.options.some((opt) => opt.id === 'model' || opt.id === modelKey || external(opt.value))
    if (
      explicit
        ? task.options.some((opt) => external(opt.value))
        : bot?.agentId === agentId && external(bot.model)
    )
      continue
    result.push({ kind: 'routines', id: task.id, name: task.name, inherits: inherits?.id })
  }
  for (const bot of bots) {
    if (bot.paused || bot.relocatedTo || bot.agentId !== agentId || external(bot.model)) continue
    result.push({ kind: 'bots', id: bot.id, name: bot.name })
  }
  return result
}

/** The list may have changed while confirmation was open. Never expand a confirmed move. */
export async function moveSubscriptionWork(
  confirmed: readonly SubscriptionWork[],
  current: readonly SubscriptionWork[],
  update: (item: SubscriptionWork) => Promise<unknown>,
) {
  const failed: SubscriptionWork[] = []
  const key = (item: SubscriptionWork) => item.kind + ':' + item.id
  const live = new Map(current.map((item) => [key(item), item]))
  const approved = new Set(confirmed.map(key))
  for (const item of confirmed) {
    const latest = live.get(key(item))
    // An inherited routine only moves together with its Bot. An agentId patch alone
    // must not silently detach it from the Bot or move work added after confirmation.
    if (
      !latest ||
      latest.name !== item.name ||
      latest.inherits !== item.inherits ||
      (item.inherits && !approved.has('bots:' + item.inherits)) ||
      (item.kind === 'bots' &&
        current.some(
          (task) =>
            task.inherits === item.id &&
            (!approved.has(key(task)) || failed.some((f) => key(f) === key(task))),
        ))
    ) {
      failed.push(item)
      continue
    }
    try {
      await update(item)
    } catch {
      failed.push(item)
    }
  }
  const blocked = new Set(failed.filter((item) => item.kind === 'bots').map((item) => item.id))
  return confirmed.filter(
    (item) => failed.includes(item) || (item.inherits && blocked.has(item.inherits)),
  )
}
