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
  type PlanAccountAgent,
  type PlanLimitReadWay,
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

export function canEditSubscription(agent: PlanAgent): boolean {
  return (
    eligible(agent) && !!agent.subscription && agent.signIn === 'signed-in' && !loginExpired(agent)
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

/** Display aliases can group an email with a workspace. Only a matching vendor id
 * authorizes writing through a different profile, even on the same computer. */
export function subscriptionTargets(
  anchor: PlanTarget,
  hosts: readonly PlanHost[],
  online: (hostId: string | null) => boolean,
): PlanTarget[] {
  const source = hosts
    .find((host) => host.hostId === anchor.hostId)
    ?.agents.find((a) => a.id === anchor.agent.id)
  if (
    !source ||
    !samePlanOwner(anchor.agent, source) ||
    !canEditSubscription(anchor.agent) ||
    !canEditSubscription(source)
  )
    return []
  const workspace = source.account?.kind === 'account' ? source.account.id : undefined
  return hosts.flatMap(({ hostId, agents }) =>
    !online(hostId)
      ? []
      : agents
          .filter(
            (agent) =>
              canEditSubscription(agent) &&
              ((hostId === anchor.hostId && agent.id === source.id) ||
                (workspace?.trim() &&
                  agent.harnessId === source.harnessId &&
                  agent.account?.kind === 'account' &&
                  agent.account.id === workspace)),
          )
          .map((agent) => ({ hostId, agent })),
  )
}

export interface SubscriptionIO {
  enabled: boolean
  online?(hostId: string | null): boolean
  inScope?(): boolean
  current(target: PlanTarget): boolean
  read(target: PlanTarget): Promise<PlanAgent | undefined>
  write(host: string | null, params: SubscriptionChange & { agentId: AgentId }): Promise<void>
}

export interface FailedSubscriptionWrite {
  target: PlanTarget
  change: SubscriptionChange
}

/** A later edit supersedes just the fields it specifies, including explicit resets. */
export function outstandingChange(
  pending: SubscriptionChange | undefined,
  change: SubscriptionChange,
): SubscriptionChange | undefined {
  if (!pending) return
  const patch = { ...pending }
  if (change.day !== undefined) delete patch.day
  if (change.renews !== undefined) delete patch.renews
  return patch.day !== undefined || patch.renews !== undefined ? patch : undefined
}

/** Revalidate the sign-in immediately before writing. Only agent.status updates the displayed
 * data. Unsent fields stay local until an explicit retry or a newer edit. */
export async function saveSubscription(
  targets: readonly PlanTarget[],
  change: SubscriptionChange,
  io: SubscriptionIO,
  pending: readonly FailedSubscriptionWrite[] = [],
): Promise<FailedSubscriptionWrite[]> {
  const { day, renews } = change
  if (
    !io.enabled ||
    (day === undefined && renews === undefined) ||
    (day != null && !isCalendarDay(day)) ||
    (renews != null && typeof renews !== 'boolean')
  )
    return [...pending]
  const results = await Promise.all(
    targets.map(async (target) => {
      if (!io.current(target) || !canEditSubscription(target.agent)) return
      try {
        if (io.online?.(target.hostId) === false) return target
        const agent = await io.read(target)
        if (!io.current(target)) return
        if (
          io.online?.(target.hostId) === false ||
          io.inScope?.() === false ||
          !agent ||
          !samePlanOwner(target.agent, agent) ||
          !canEditSubscription(agent)
        )
          return target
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
  // An edit replaces that field across the account. Never replay an older value
  // after its computer went offline, or clear a failure for the other field.
  const remaining: FailedSubscriptionWrite[] = []
  for (const item of pending) {
    if (!io.current(item.target)) continue
    const patch = outstandingChange(item.change, change)
    if (patch) remaining.push({ target: item.target, change: patch })
  }
  for (const target of results) {
    if (!target || !io.current(target)) continue
    const existing = remaining.find(
      (item) =>
        item.target.hostId === target.hostId && samePlanOwner(item.target.agent, target.agent),
    )
    if (existing) existing.change = { ...existing.change, ...change }
    else remaining.push({ target, change })
  }
  return remaining
}

export async function retrySubscriptionWrites(
  pending: readonly FailedSubscriptionWrite[],
  io: SubscriptionIO,
): Promise<FailedSubscriptionWrite[]> {
  const results = await Promise.all(
    pending.map(({ target, change }) => saveSubscription([target], change, io)),
  )
  return results.flat().filter(({ target }) => io.current(target))
}

interface SubscriptionEdit {
  saving?: SubscriptionChange
  busy: boolean
  failed: FailedSubscriptionWrite[]
  unavailable?: SubscriptionChange
}

const IDLE_EDIT: SubscriptionEdit = { busy: false, failed: [] }

/** Only profiles with a shared workspace can resume each other's edits. */
function editKey({ agent, hostId }: PlanTarget): string {
  const account = planAccountKey(agent)
  return agent.account?.id?.trim() && account
    ? account
    : JSON.stringify([hostId, agent.id, account])
}

/** One computer selection owns the writes. Switching tabs only detaches the editor. */
export class SubscriptionWrites {
  private readonly edits = new Map<string, SubscriptionEdit>()
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get(anchor?: PlanTarget): SubscriptionEdit {
    return (anchor && this.edits.get(editKey(anchor))) ?? IDLE_EDIT
  }

  get empty(): boolean {
    return this.edits.size === 0
  }

  dismiss(anchor: PlanTarget, error: 'failed' | 'unavailable'): void {
    const edit = this.get(anchor)
    if (edit.busy) return
    this.update(
      editKey(anchor),
      error === 'failed' ? { ...edit, failed: [] } : { ...edit, unavailable: undefined },
    )
  }

  clear(): void {
    this.edits.clear()
  }

  private update(key: string, edit: SubscriptionEdit): void {
    if (edit.busy || edit.failed.length || edit.unavailable) this.edits.set(key, edit)
    else this.edits.delete(key)
    for (const listener of this.listeners) listener()
  }

  async apply(
    anchor: PlanTarget,
    targets: readonly PlanTarget[],
    io: SubscriptionIO,
    change?: SubscriptionChange,
  ): Promise<void> {
    const previous = this.get(anchor)
    if (previous.busy || !io.enabled || !io.current(anchor) || !canEditSubscription(anchor.agent))
      return
    const key = editKey(anchor)
    const saving =
      change ??
      previous.failed.reduce<SubscriptionChange>(
        (patch, item) => ({ ...patch, ...item.change }),
        {},
      )
    const pending = { ...previous, busy: true, saving }
    this.update(key, pending)
    const current = (target: PlanTarget) =>
      this.edits.get(key) === pending && io.current(anchor) && io.current(target)
    const scoped = { ...io, current }
    let result = previous
    try {
      const failed = change
        ? await saveSubscription(targets, change, scoped, previous.failed)
        : await retrySubscriptionWrites(previous.failed, scoped)
      let unavailable = previous.unavailable
      if (change) {
        unavailable = targets.length
          ? outstandingChange(unavailable, change)
          : { ...unavailable, ...change }
      }
      result = { busy: false, failed, unavailable }
    } finally {
      if (this.edits.get(key) === pending) this.update(key, io.current(anchor) ? result : IDLE_EDIT)
    }
  }
}

export interface PlanRead {
  state: 'reading' | 'failed' | 'succeeded'
  error?: string
  /** The computer that answered, or the last one tried if all reads failed. */
  target?: PlanLimitReadWay
  recheck?: boolean
}
export type PlanReads = Readonly<Partial<Record<string, PlanRead>>>

/** Keep the recovery action with its own sign-in when several computers share a card. */
export function planReadTarget(
  plan: AccountPlan,
  places: readonly PlanTarget[],
  checked?: PlanLimitReadWay,
): PlanTarget | undefined {
  if (checked) {
    return places.find(
      (place) => place.hostId === checked.hostId && place.agent.id === checked.agentId,
    )
  }
  return plan.attention === 'stopped' || plan.attention === 'login' ? plan.target : undefined
}

/** Keep request order separate from visible state: background reads do not show a spinner. */
export class PlanReadRequests {
  private readonly latest = new Map<string, object>()

  start(key: string): () => boolean {
    const request = {}
    this.latest.set(key, request)
    return () => {
      if (this.latest.get(key) !== request) return false
      this.latest.delete(key)
      return true
    }
  }

  clear(): void {
    this.latest.clear()
  }
}

export function finishPlanRead(
  reads: PlanReads,
  key: string,
  error?: string,
  target?: PlanLimitReadWay,
  recheck = false,
): PlanReads {
  if (error === undefined && !target && !reads[key]) return reads
  const next = { ...reads }
  if (error !== undefined) next[key] = { target, state: 'failed', error, recheck }
  else if (target) next[key] = { target, state: 'succeeded' }
  else delete next[key]
  return next
}

/** A host timeout can contain the agent's display name, including an email address. */
export function planReadWarning(message: string): string {
  return `Could not read the plan limits: ${classifyQuotaReadError(message)?.kind ?? 'unknown'}`
}
