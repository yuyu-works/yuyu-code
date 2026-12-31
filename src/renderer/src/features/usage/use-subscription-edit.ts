import {
  createContext,
  createElement,
  useContext,
  useMemo,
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
import {
  reachable,
  resolveUsageHostKey,
  useUsageHostKey,
  useUsageStore,
} from '@renderer/stores/usage'

function targetsFor(anchor: PlanTarget) {
  const state = useAgentsStore.getState()
  const providers = useAgentProvidersStore.getState().byHost
  const ids = [null, ...otherHosts(useHostsStore.getState()).map((h) => h.id)]
  const hosts = ids.map((hostId) => ({
    hostId,
    agents: withOfficialDisabledAgents(listedAgents(agentsOn(state, hostId)), providers, hostId),
  }))
  return subscriptionTargets(anchor, hosts, () => true)
}

function stillSignedIn({ agent, hostId }: PlanTarget) {
  return samePlanOwner(agent, agentsOn(useAgentsStore.getState(), hostId).byId[agent.id])
}

// The usage page unmounts on navigation. Retain only scopes with unfinished writes.
const pending = new Map<string | null, SubscriptionWrites>()

function editsFor(scope: string | null, inScope: () => boolean) {
  const writes = pending.get(scope) ?? new SubscriptionWrites()
  if (!pending.has(scope)) {
    writes.subscribe(() => {
      if (writes.empty) pending.delete(scope)
      else pending.set(scope, writes)
    })
  }
  return { inScope, writes }
}

const Edits = createContext<ReturnType<typeof editsFor> | null>(null)
// Standalone quota cards can show account details without owning subscription writes.
const readOnly = new SubscriptionWrites()

export function SubscriptionEdits({
  children,
  scope,
}: {
  children: ReactNode
  scope?: { hostId: string | null; current: () => boolean }
}) {
  const value = useMemo(
    () => scope && editsFor(JSON.stringify(['settings', scope.hostId]), scope.current),
    [scope],
  )
  return value ? createElement(Edits, { value }, children) : createElement(UsageEdits, { children })
}

function UsageEdits({ children }: { children: ReactNode }) {
  const scope = useUsageHostKey()
  const value = useMemo(
    () =>
      editsFor(
        scope,
        () =>
          resolveUsageHostKey(
            otherHosts(useHostsStore.getState()),
            useUsageStore.getState().hostFilter,
          ) === scope,
      ),
    [scope],
  )
  return createElement(Edits, { value }, children)
}

export function useSubscriptionEdit(plan: AccountPlan | undefined) {
  const context = useContext(Edits)
  const writes = context?.writes ?? readOnly
  const anchor = context && plan ? plan.target : undefined
  const edit = useSyncExternalStore(writes.subscribe, () => writes.get(anchor))

  const apply = (change?: SubscriptionChange) => {
    if (!SUBSCRIPTION_ACCOUNTS || !context || !anchor || !plan?.subscription) return
    void writes.apply(
      anchor,
      targetsFor(anchor),
      {
        enabled: SUBSCRIPTION_ACCOUNTS,
        current: stillSignedIn,
        online: reachable,
        inScope: context.inScope,
        async read(target) {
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

  const hosts = useHostsStore((state) => state.status?.hosts)
  const failedHosts = [...new Set(edit.failed.map(({ target }) => target.hostId))]
  const connected = failedHosts.filter(
    (id) =>
      id === null || hosts?.some((host) => host.id === id && host.connection.state === 'online'),
  )
  const disconnected = failedHosts.filter((id) => !connected.includes(id))
  return {
    editable: context !== null,
    failedHosts,
    connected,
    disconnected,
    ...edit,
    change: apply,
    retry: () => apply(),
    dismiss: (error: 'failed' | 'unavailable') => anchor && writes.dismiss(anchor, error),
  }
}
