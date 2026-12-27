import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { SubscriptionChange } from '@shared/agent-subscription'
import {
  SubscriptionWrites,
  samePlanOwner,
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

const Edits = createContext<SubscriptionWrites | null>(null)

export function SubscriptionEdits({ children }: { children: ReactNode }) {
  const [writes] = useState(() => new SubscriptionWrites())
  useLayoutEffect(() => () => writes.clear(), [writes])
  return createElement(Edits, { value: writes }, children)
}

export function useSubscriptionEdit(plan: AccountPlan | undefined) {
  const writes = useContext(Edits)
  if (!writes) throw new Error('Missing subscription edit scope')
  const anchor = plan?.target
  const edit = useSyncExternalStore(writes.subscribe, () => writes.get(anchor))

  const apply = (change?: SubscriptionChange) => {
    if (!SUBSCRIPTION_ACCOUNTS || !anchor || !plan?.subscription) return
    void writes.apply(
      anchor,
      targetsFor(anchor),
      {
        enabled: SUBSCRIPTION_ACCOUNTS,
        current: stillSignedIn,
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
      },
      change,
    )
  }

  return { ...edit, change: apply, retry: () => apply() }
}
