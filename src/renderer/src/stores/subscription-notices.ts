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
import { SUBSCRIPTION_NOTICES } from '@shared/subscription-expiry'
import { isWeb } from '@renderer/lib/platform'
import { readJson, removeKey, writeJson } from '@renderer/lib/storage'
import { useClock } from '@renderer/lib/use-now'
import { useAgentProvidersStore, withOfficialDisabledAgents } from './agent-providers'
import { agentsOn, listedAgents, useAgentsStore } from './agents'
import { useWindowHosts } from './window-host'

const enabled = SUBSCRIPTION_NOTICES && !isWeb
const KEY = 'kettu.subscription-dismissed'
const EMPTY: SubscriptionReminder[] = []

// Keep each cutoff exact-only on disk unless its separate marker is present.
// A full store can still remove that marker when a link no longer fits.
function storedKey(key: string): string {
  return key.includes(':') && !key.startsWith('!') ? `!${key}` : key
}

function readStoredKeys(): string[] {
  const saved = readJson<unknown>(KEY, [])
  return Array.isArray(saved) ? saved.filter(isSubscriptionDismissal) : []
}

function readDismissals(stored = readStoredKeys(), failed?: ReadonlySet<string>): string[] {
  return stored.map((key) => {
    if (!key.startsWith('!')) return key
    const cutoff = key.slice(1)
    if (failed?.has(cutoff)) return key
    return readJson<unknown>(`${KEY}.${cutoff}`, false) === true ? cutoff : key
  })
}

const useDismissed = create<{ keys: string[] }>()(() => ({
  keys: enabled ? readDismissals() : [],
}))

export function dismissSubscriptions(items: readonly SubscriptionReminder[]): void {
  if (!enabled || !items.length) return
  rememberDismissals(subscriptionDismissals(items, Date.now()))
}

function rememberDismissals(events: string[], linkCutoffs?: ReadonlySet<string>): void {
  const saved = new Set(readStoredKeys())
  const keys = [...useDismissed.getState().keys, ...saved].map(storedKey)
  const added = new Set(events.map(storedKey))
  // A batch can be larger than the history. Always retain the entire dismissal.
  const kept = [...new Set(keys)].filter((key) => !added.has(key))
  const next = [...kept, ...added].slice(-Math.max(256, added.size))
  const written = writeJson(KEY, next)
  if (written) {
    for (const key of next) {
      if (!key.startsWith('!') || saved.has(key)) continue
      const cutoff = key.slice(1)
      // Only grant a new cutoff or migrate a legacy one, never restore a revoked marker.
      if (added.has(key) || saved.has(cutoff)) writeJson(`${KEY}.${cutoff}`, true)
    }
    for (const key of saved) {
      if (key.startsWith('!') && !next.includes(key)) removeKey(`${KEY}.${key.slice(1)}`)
    }
  } else if (linkCutoffs) {
    for (const key of linkCutoffs) removeKey(`${KEY}.${key}`)
  }
  useDismissed.setState({ keys: readDismissals(next, written ? undefined : linkCutoffs) })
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
  const { notices, linked, cutoffs } = useMemo(() => {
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
    const cutoffs = new Set<string>()
    const notices = subscriptionReminders(hosts, today, dismissed, ids, linked, cutoffs)
    return { notices, linked, cutoffs }
  }, [ids, agents, providers, today, dismissed])
  useEffect(() => {
    if (!linked.length || useDismissed.getState().keys !== dismissed) return
    const saved = new Set(dismissed)
    if (linked.some((key) => !saved.has(key))) rememberDismissals(linked, cutoffs)
  }, [dismissed, linked, cutoffs])
  return notices
}

export const useSubscriptionNotices = enabled ? useActiveNotices : () => EMPTY
