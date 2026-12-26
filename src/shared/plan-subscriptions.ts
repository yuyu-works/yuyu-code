import type { AgentStatus } from './agent-host'
import {
  acrossComputers,
  endsSoon,
  isCalendarDay,
  type AgentSubscription,
  type SubscriptionChange,
} from './agent-subscription'
import {
  paysPerRequest,
  planAccountKey,
  planAccountKeys,
  type PlanAccountAgent,
} from './plan-accounts'
import { classifyQuotaReadError } from './plan-quota'
import type { AgentId } from './thread'

export type PlanAgent = PlanAccountAgent &
  Pick<
    AgentStatus,
    'signIn' | 'credentialExpired' | 'subscription' | 'limitsError' | 'limitsErrorAction' | 'plugin'
  >
export interface PlanHost {
  hostId: string | null
  agents: readonly PlanAgent[]
}
export interface PlanTarget {
  hostId: string | null
  agent: PlanAgent
}

export type PlanAttention = 'stopped' | 'login' | 'soon'
export interface AccountPlan {
  subscription?: AgentSubscription
  attention?: PlanAttention
  /** Open settings on the computer that needs attention, even if another supplied the limits. */
  target: PlanTarget
}

function eligible(agent: PlanAgent): boolean {
  return (
    !agent.plugin &&
    !agent.officialDisabled &&
    !agent.disabled &&
    agent.registered !== false &&
    !paysPerRequest(agent) &&
    agent.account?.kind !== 'external'
  )
}

function loginExpired(agent: PlanAgent): boolean {
  return Boolean(
    agent.credentialExpired ||
    (agent.signIn === 'required' && (agent.account?.kind === 'account' || agent.subscription)) ||
    (agent.account?.kind === 'account' &&
      classifyQuotaReadError(agent.limitsError, { action: agent.limitsErrorAction })?.kind ===
        'auth'),
  )
}

/** Extra accounts to show even when no usage or windows have been reported. */
export function showsSubscription(agent: PlanAgent, enabled: boolean): boolean {
  return enabled && eligible(agent) && (!!agent.subscription || loginExpired(agent))
}

/** Keep the pre-existing empty state and footer notices when account rows are off. */
export function planAccountPlacement(
  agent: PlanAgent,
  subscriptions: boolean,
  {
    hasReading,
    used,
    reports,
    pending,
    limitsOff,
  }: {
    hasReading: boolean
    used: boolean
    reports: boolean
    pending?: boolean
    limitsOff?: boolean
  },
): 'card' | 'hidden' | 'unreported' | 'limitsOff' {
  if (hasReading || showsSubscription(agent, subscriptions)) return 'card'
  if (!pending && !used) return 'hidden'
  if (paysPerRequest(agent)) return 'unreported'
  if (reports) return 'card'
  return limitsOff ? 'limitsOff' : 'unreported'
}

/** Places belong to one account, after the computer filter has been applied. */
export function accountPlan(places: readonly PlanTarget[], today: string): AccountPlan {
  const known = places.flatMap(({ agent }) =>
    eligible(agent) && agent.subscription ? [agent.subscription] : [],
  )
  const merged = acrossComputers(known)
  const stopped = places.find(({ agent }) => eligible(agent) && agent.subscription?.stopped)
  const expired = places.find(({ agent }) => eligible(agent) && loginExpired(agent))
  const target =
    stopped ??
    expired ??
    places.find(({ agent }) => eligible(agent) && agent.subscription) ??
    places[0]!
  // Counts belong to an agent. Prefer the affected agent, falling back to a reported
  // count only when the selected host has not counted its routines or Bots yet.
  const routines =
    target.agent.subscription?.routines ?? known.find((s) => s.routines !== undefined)?.routines
  const bots = target.agent.subscription?.bots ?? known.find((s) => s.bots !== undefined)?.bots
  const subscription = merged && {
    ...target.agent.subscription,
    ...merged,
    ...(routines !== undefined ? { routines } : {}),
    ...(bots !== undefined ? { bots } : {}),
    ...(known.some((item) => item.renewsSet) ? { renewsSet: true as const } : {}),
  }
  const attention = stopped
    ? 'stopped'
    : expired
      ? 'login'
      : subscription && endsSoon(subscription, today)
        ? 'soon'
        : undefined
  return { subscription, attention, target }
}

/** A cached reading or an external overlay must never make a blocked account look available. */
export function livePlanWindows<T>(windows: T[], plan?: AccountPlan): T[] {
  return plan?.attention === 'stopped' || plan?.attention === 'login' ? [] : windows
}

function writable(agent: PlanAgent): boolean {
  return (
    eligible(agent) &&
    !!agent.subscription &&
    agent.signIn !== 'required' &&
    !agent.credentialExpired
  )
}

export function samePlanOwner(before: PlanAgent, after: PlanAgent | undefined): boolean {
  return (
    !!after &&
    before.id === after.id &&
    before.harnessId === after.harnessId &&
    planAccountKey(before) === planAccountKey(after) &&
    before.account?.kind === after.account?.kind
  )
}

/** Resolve the account across all known computers before dropping offline or legacy hosts.
 * An unnamed account can only ever be edited through its own profile. */
export function subscriptionTargets(
  anchor: PlanTarget,
  hosts: readonly PlanHost[],
  online: (hostId: string | null) => boolean,
): PlanTarget[] {
  const source = hosts
    .find((host) => host.hostId === anchor.hostId)
    ?.agents.find((a) => a.id === anchor.agent.id)
  if (!source?.subscription || !samePlanOwner(anchor.agent, source) || !eligible(source)) return []
  const keys = planAccountKeys(hosts.flatMap((host) => host.agents))
  const owner = keys.of(source)
  return hosts.flatMap(({ hostId, agents }) =>
    !online(hostId)
      ? []
      : agents
          .filter(
            (agent) =>
              writable(agent) &&
              (owner
                ? keys.of(agent) === owner
                : hostId === anchor.hostId && agent.id === source.id),
          )
          .map((agent) => ({ hostId, agent })),
  )
}

interface SubscriptionIO {
  enabled: boolean
  current(target: PlanTarget): boolean
  read(target: PlanTarget): Promise<PlanAgent | undefined>
  write(host: string | null, params: SubscriptionChange & { agentId: AgentId }): Promise<void>
}

/** Revalidate the sign-in immediately before writing. Only agent.status updates the displayed
 * data. Return the failed places for an explicit retry, never error messages or account data. */
export async function saveSubscription(
  targets: readonly PlanTarget[],
  change: SubscriptionChange,
  io: SubscriptionIO,
): Promise<PlanTarget[]> {
  const { day, renews } = change
  if (
    !io.enabled ||
    (day === undefined && renews === undefined) ||
    (day != null && !isCalendarDay(day)) ||
    (renews != null && typeof renews !== 'boolean')
  )
    return []
  const results = await Promise.all(
    targets.map(async (target) => {
      if (!io.current(target) || !writable(target.agent)) return
      try {
        const agent = await io.read(target)
        if (!io.current(target)) return
        if (!agent || !samePlanOwner(target.agent, agent) || !writable(agent)) return target
        await io.write(target.hostId, {
          agentId: agent.id,
          ...(day !== undefined ? { day } : {}),
          ...(renews !== undefined ? { renews } : {}),
        })
      } catch {
        if (io.current(target)) return target
      }
      return undefined
    }),
  )
  return results.filter((result): result is PlanTarget => !!result && io.current(result))
}
