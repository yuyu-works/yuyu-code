import { useLayoutEffect, useRef, useState } from 'react'
import type { SubscriptionChange } from '@shared/agent-subscription'
import { planAccountKey } from '@shared/plan-accounts'
import {
  samePlanOwner,
  saveSubscription,
  subscriptionTargets,
  type AccountPlan,
  type PlanTarget,
} from '@shared/plan-subscriptions'
import { SUBSCRIPTION_ACCOUNTS } from '@shared/yuyu/features'
import { hostAt } from '@renderer/lib/host'
import {
  withOfficialDisabledAgents,
  useAgentProvidersStore,
} from '@renderer/stores/agent-providers'
import { agentsOn, listedAgents, useAgentsStore } from '@renderer/stores/agents'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { reachable, refreshLimits } from '@renderer/stores/usage'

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

interface FailedEdit {
  targets: PlanTarget[]
  change?: SubscriptionChange
}

/** Keep in-flight edits scoped to this account and computer selection. The host publishes
 * agent.status for successful writes. A void reply never replaces the displayed subscription. */
export function useSubscriptionEdit(plan: AccountPlan | undefined, scope: string) {
  const anchor = plan?.target
  const owner = anchor && planAccountKey(anchor.agent)
  const active = useRef<object | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<FailedEdit | null>(null)
  useLayoutEffect(() => {
    setBusy(false)
    setFailure(null)
    return () => {
      active.current = null
    }
  }, [scope, owner, anchor?.agent.id, anchor?.hostId])

  async function apply(change?: SubscriptionChange, retry?: PlanTarget[]) {
    if (!SUBSCRIPTION_ACCOUNTS || !anchor || active.current || !stillSignedIn(anchor)) return
    if (change && !plan?.subscription) return
    const operation = {}
    active.current = operation
    const current = (target: PlanTarget) =>
      active.current === operation && stillSignedIn(anchor) && stillSignedIn(target)
    setBusy(true)
    setFailure(null)
    try {
      const available = targetsFor(anchor)
      const targets = change ? (retry ?? available) : [anchor]
      if (!targets.length) {
        setFailure({ targets: [], change })
        return
      }
      if (!change) {
        if (!reachable(anchor.hostId)) throw new Error()
        await refreshLimits(anchor.agent.id, anchor.hostId, { force: true })
        return
      }
      const failed = await saveSubscription(targets, change, {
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
      })
      if (current(anchor) && failed.length) setFailure({ targets: failed, change })
    } catch {
      if (current(anchor)) setFailure({ targets: [anchor], change })
    } finally {
      if (active.current === operation) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return {
    busy,
    failure,
    change: (patch: SubscriptionChange) => void apply(patch),
    recheck: () => void apply(),
    retry: () => {
      if (failure) void apply(failure.change, failure.targets.length ? failure.targets : undefined)
    },
  }
}
