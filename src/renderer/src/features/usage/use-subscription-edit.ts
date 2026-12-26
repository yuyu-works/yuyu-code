import { useLayoutEffect, useRef, useState } from 'react'
import type { SubscriptionChange } from '@shared/agent-subscription'
import {
  canEditSubscription,
  outstandingChange,
  retrySubscriptionWrites,
  samePlanOwner,
  saveSubscription,
  subscriptionTargets,
  type AccountPlan,
  type FailedSubscriptionWrite,
  type PlanTarget,
  type SubscriptionIO,
} from '@shared/plan-subscriptions'
import { SUBSCRIPTION_ACCOUNTS } from '@shared/yuyu/features'
import { hostAt } from '@renderer/lib/host'
import {
  withOfficialDisabledAgents,
  useAgentProvidersStore,
} from '@renderer/stores/agent-providers'
import { agentsOn, listedAgents, useAgentsStore } from '@renderer/stores/agents'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { reachable } from '@renderer/stores/usage'

function targetsFor(anchor: PlanTarget) {
  const state = useAgentsStore.getState()
  const providers = useAgentProvidersStore.getState().byHost
  const ids = [null, ...otherHosts(useHostsStore.getState()).map((h) => h.id)]
  const hosts = ids.map((hostId) => ({
    hostId,
    agents: withOfficialDisabledAgents(listedAgents(agentsOn(state, hostId)), providers, hostId),
  }))
  return subscriptionTargets(anchor, hosts, reachable)
}

function stillSignedIn({ agent, hostId }: PlanTarget) {
  return samePlanOwner(agent, agentsOn(useAgentsStore.getState(), hostId).byId[agent.id])
}

/** Keep in-flight edits scoped to this account and computer selection. The host publishes
 * agent.status for successful writes. A void reply never replaces the displayed subscription. */
export function useSubscriptionEdit(plan: AccountPlan | undefined) {
  const anchor = plan?.target
  const active = useRef<object | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<FailedSubscriptionWrite[]>([])
  const [unavailable, setUnavailable] = useState<SubscriptionChange>()
  // The editor is keyed by account and computer. Drop late replies on unmount.
  useLayoutEffect(
    () => () => {
      active.current = null
    },
    [],
  )

  async function apply(change?: SubscriptionChange) {
    if (!SUBSCRIPTION_ACCOUNTS || !anchor || active.current || !stillSignedIn(anchor)) return
    if (!plan?.subscription || !canEditSubscription(anchor.agent)) return
    const operation = {}
    active.current = operation
    const current = (target: PlanTarget) =>
      active.current === operation && stillSignedIn(anchor) && stillSignedIn(target)
    setBusy(true)
    try {
      const targets = targetsFor(anchor)
      const io: SubscriptionIO = {
        enabled: SUBSCRIPTION_ACCOUNTS,
        current,
        async read(target) {
          if (!reachable(target.hostId)) return undefined
          const agents = await hostAt(target.hostId, 'agents.list', undefined)
          if (
            !targetsFor(anchor).some(
              (item) => item.hostId === target.hostId && samePlanOwner(target.agent, item.agent),
            )
          )
            return undefined
          return agents.find((a) => a.id === target.agent.id)
        },
        write: (hostId, params) => hostAt(hostId, 'agents.setSubscription', params),
      }
      const remaining = change
        ? await saveSubscription(targets, change, io, failed)
        : await retrySubscriptionWrites(failed, io)
      if (current(anchor)) {
        setFailed(remaining)
        if (change)
          setUnavailable(
            targets.length ? outstandingChange(unavailable, change) : { ...unavailable, ...change },
          )
      }
    } finally {
      if (active.current === operation) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return {
    busy,
    failed,
    unavailable,
    change: (patch: SubscriptionChange) => void apply(patch),
    retry: () => void apply(),
  }
}
