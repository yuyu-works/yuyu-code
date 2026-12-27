import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { localDay } from '@shared/remote/relay-report'
import {
  isSubscriptionDismissal,
  subscriptionDismissals,
  subscriptionReminders,
  type SubscriptionReminder,
} from '@shared/subscription-reminders'
import { isWeb } from '@renderer/lib/platform'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useClock } from '@renderer/lib/use-now'
import { useAgentProvidersStore, withOfficialDisabledAgents } from './agent-providers'
import { agentsOn, listedAgents, useAgentsStore } from './agents'
import { useWindowHosts } from './window-host'

const SUBSCRIPTION_NOTICES = false
const enabled = SUBSCRIPTION_NOTICES && !isWeb
const KEY = 'kettu.subscription-dismissed'
const EMPTY: SubscriptionReminder[] = []

function readDismissals(): string[] {
  const saved = readJson<unknown>(KEY, [])
  return Array.isArray(saved) ? saved.filter(isSubscriptionDismissal) : []
}

const useDismissed = create<{ keys: string[] }>()(() => ({
  keys: enabled ? readDismissals() : [],
}))

export function dismissSubscriptions(items: readonly SubscriptionReminder[]): void {
  if (!enabled || !items.length) return
  rememberDismissals(subscriptionDismissals(items, Date.now()))
}

function rememberDismissals(events: string[]): void {
  const keys = [...useDismissed.getState().keys, ...readDismissals()]
  const added = new Set(events)
  // A batch can be larger than the history. Always retain the entire dismissal.
  const kept = [...new Set(keys)].filter((key) => !added.has(key))
  const next = [...kept, ...added].slice(-Math.max(256, added.size))
  useDismissed.setState({ keys: next })
  writeJson(KEY, next)
}

function useActiveNotices(overviewHosts?: readonly (string | null)[]): SubscriptionReminder[] {
  const shown = useWindowHosts()
  const ids = overviewHosts ?? shown
  const agents = useAgentsStore(
    useShallow(({ loaded, byId, order, hosts, hostsLoaded }) => ({
      loaded,
      byId,
      order,
      hosts,
      hostsLoaded,
    })),
  )
  const providers = useAgentProvidersStore((s) => s.byHost)
  const dismissed = useDismissed((s) => s.keys)
  const today = useClock(localDay)
  const { notices, linked } = useMemo(() => {
    // The sidebar and Overview can show disjoint hosts. Resolve accounts and link their
    // refusals against the same full snapshot before selecting a target in each view.
    const hosts = [null, ...Object.keys(agents.hostsLoaded)].map((hostId) => {
      const ready = hostId === null ? agents.loaded : agents.hostsLoaded[hostId]
      const list = ready ? agentsOn(agents, hostId) : null
      return {
        hostId,
        agents: list ? withOfficialDisabledAgents(listedAgents(list), providers, hostId) : [],
      }
    })
    const linked: string[] = []
    const notices = subscriptionReminders(hosts, today, dismissed, ids, linked)
    return { notices, linked }
  }, [ids, agents, providers, today, dismissed])
  useEffect(() => {
    if (!linked.length || useDismissed.getState().keys !== dismissed) return
    const saved = new Set(dismissed)
    if (linked.some((key) => !saved.has(key))) rememberDismissals(linked)
  }, [dismissed, linked])
  return notices
}

export const useSubscriptionNotices = enabled ? useActiveNotices : () => EMPTY
