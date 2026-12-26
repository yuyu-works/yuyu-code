// When each agent's subscription renews or ends, and whether its vendor has stopped serving it.
// All of it is of one account: it goes once the agent is seen on another one.

import type { PlanLimit } from '@shared/agent-host'
import {
  renewsByItself,
  subscriptionDate,
  type AgentSubscription,
  type SubscriptionChange,
} from '@shared/agent-subscription'
import type { AgentId } from '@shared/thread'
import { invalidParams } from '../errors'
import { t } from '../i18n'
import { readCodexSubscription } from '../vendor-usage/codex'
import { keepsAnything, type KeptSubscription } from './kept-subscription'
import { accountOwner, otherOwner, type LimitsOwner } from './limits-owner'
import type { Slot } from './slot'

/**
 * Claude Code answers a read of the usage with the one another of its processes made in the last
 * minute, so a read tells of the time after a refusal only when it began that much later.
 */
const SHARED_READ_MS = 60_000

/** A sign-in with a token Claude Code was handed, which names no account but is not the one before. */
const TOKEN_OWNER: LimitsOwner = { email: 'token' }

/** The routines that are on and the Bots of an agent, which stop with its subscription. */
export type SubscriptionUse = Required<Pick<AgentSubscription, 'routines' | 'bots'>>

export interface SubscriptionsHost {
  readonly slots: ReadonlyMap<AgentId, Slot>
  registeredSlot(agentId: AgentId): Slot
  isOfficialDisabled(agentId: AgentId): boolean
  configFolder(agentId: AgentId): string | null
  emit(slot: Slot): void
}

/** Whether the agent is on an account that can have a subscription: no key, gateway or nobody. */
function onAccount(slot: Slot): boolean {
  if (slot.account) return slot.account.kind === 'account'
  // Some harnesses report the limits of an account they never name.
  return slot.limits.size > 0 && slot.signIn !== 'required'
}

/** Whether what began at `began` came after the last refusal. */
function sinceRefusal(began: number, seenAt: number): boolean {
  // A clock set back since then would hold the mark for as long as it was ahead.
  return began > seenAt || seenAt > Date.now()
}

export class Subscriptions {
  onRefused?: (agentId: AgentId) => void
  private use: ReadonlyMap<AgentId, SubscriptionUse> | null = null
  /** The latest read of each agent's sign-in, whose answer alone counts. */
  private readonly reads = new WeakMap<Slot, object>()

  constructor(private readonly host: SubscriptionsHost) {}

  /** What the agent's status says of it; undefined for an agent on no such account. */
  of(slot: Slot): AgentSubscription | undefined {
    const kept = this.kept(slot)
    if (!onAccount(slot) || this.host.isOfficialDisabled(slot.id)) return undefined
    const date = subscriptionDate(kept ?? {}, Date.now())
    return {
      ...(date ? { date } : {}),
      renews: renewsByItself(date, kept?.renews),
      ...(kept?.renews === undefined ? {} : { renewsSet: true as const }),
      ...(kept?.stopped ? { stopped: { at: kept.stopped.at } } : {}),
      ...(this.use ? { routines: 0, bots: 0, ...this.use.get(slot.id) } : {}),
    }
  }

  /** What runs on each agent, by its id; null while that is not known. */
  setUse(use: ReadonlyMap<AgentId, SubscriptionUse> | null): void {
    this.use = use
  }

  /** The vendor refused a turn begun at `startedAt` since the subscription has stopped. */
  refused(agentId: AgentId, startedAt: number): void {
    const slot = this.host.slots.get(agentId)
    // One begun before the agent moved to another account was refused on the account before.
    if (!slot || startedAt < slot.accountMovedAt) return
    if (slot.account && !onAccount(slot)) return
    const now = Date.now()
    this.keep(slot, { stopped: { at: this.kept(slot)?.stopped?.at ?? now, seenAt: now } })
    this.host.emit(slot)
    this.onRefused?.(agentId)
  }

  /**
   * A turn begun at `startedAt` ended well, with `output` tokens written by the model. One without
   * any proves nothing: Claude Code answers its own commands without asking the vendor.
   */
  answered(agentId: AgentId, startedAt: number, output: number): void {
    const slot = this.host.slots.get(agentId)
    const stopped = slot && this.kept(slot)?.stopped
    if (!stopped || output <= 0 || !sinceRefusal(startedAt, stopped.seenAt)) return
    this.keep(slot, { stopped: undefined })
    this.host.emit(slot)
  }

  /** The vendor answered a read of the plan limits, asked at `askedAt`; the caller emits. */
  limitsRead(slot: Slot, askedAt: number, limits: readonly PlanLimit[]): void {
    void this.readDays(slot)
    const stopped = this.kept(slot)?.stopped
    // A read that failed gives no windows, or only names them.
    if (!stopped || !limits.some((limit) => limit.usedPercent !== null)) return
    if (sinceRefusal(askedAt - SHARED_READ_MS, stopped.seenAt)) {
      this.keep(slot, { stopped: undefined })
    }
  }

  /** Reads when Codex's subscription ends, which its sign-in file holds, without any request. */
  async readDays(slot: Slot): Promise<void> {
    const { account } = slot
    if (slot.def.id !== 'codex' || account?.kind !== 'account') return
    const read = {}
    this.reads.set(slot, read)
    const found = await readCodexSubscription(
      this.host.configFolder(slot.id),
      account.email,
      account.id,
    )
    if (!found || this.reads.get(slot) !== read || slot.account !== account) return
    const { until, checkedAt } = found
    this.learn(slot, {
      exact: until === null ? undefined : { until, ...(checkedAt === null ? {} : { checkedAt }) },
    })
  }

  /**
   * When the subscription of the account the slot is on began, by Claude Code's own file: null for
   * an account without one, undefined when the file does not say.
   */
  began(slot: Slot, at: number | null | undefined): void {
    if (at !== undefined) this.learn(slot, { began: at ?? undefined })
  }

  /** Keeps what the user says of it. */
  set(agentId: AgentId, { day, renews }: SubscriptionChange): void {
    const slot = this.host.registeredSlot(agentId)
    if (!this.of(slot)) throw invalidParams(t('agent.noSubscription', { agent: slot.name }))
    this.keep(slot, {
      ...(day === undefined ? {} : { user: day === null ? undefined : { day, at: Date.now() } }),
      ...(renews === undefined ? {} : { renews: renews ?? undefined }),
    })
    this.host.emit(slot)
  }

  /** The agent got other credentials: what is of an account nothing names may not be theirs. */
  credentialsChanged(slot: Slot): void {
    const { id, email } = slot.subscription?.owner ?? {}
    if (!id && (!email || email === TOKEN_OWNER.email)) slot.subscription = null
  }

  private learn(slot: Slot, facts: Pick<KeptSubscription, 'exact' | 'began'>): void {
    const before = JSON.stringify(this.kept(slot))
    this.keep(slot, facts)
    if (JSON.stringify(slot.subscription) !== before) this.host.emit(slot)
  }

  /** What is kept of the account the slot is on now, after dropping that of another one. */
  private kept(slot: Slot): KeptSubscription | null {
    const kept = slot.subscription
    if (!kept) return null
    const owner = accountOwner(slot) ?? (slot.claudeAuthStatusOAuthToken ? TOKEN_OWNER : null)
    const gone = owner
      ? otherOwner(kept.owner ?? {}, owner)
      : // Whoever signs in next may be another one, which nothing would tell.
        !kept.owner && slot.signIn === 'required'
    slot.subscription = gone ? null : owner ? { ...kept, owner: { ...kept.owner, ...owner } } : kept
    return slot.subscription
  }

  private keep(slot: Slot, changes: Partial<KeptSubscription>): void {
    const next = { ...this.kept(slot), ...changes }
    slot.subscription = keepsAnything(next) ? next : null
    // Names whose it is, for an account that had nothing kept.
    this.kept(slot)
  }
}
