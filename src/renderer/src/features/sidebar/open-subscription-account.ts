import type { AgentStatus } from '@shared/agent-host'
import { subscriptionTarget, type SubscriptionReminder } from '@shared/subscription-reminders'
import { toast } from '@renderer/components/ui/toast'
import {
  openComputerSettings,
  openHostSettingsItem,
} from '@renderer/features/settings/host-sections'
import { hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import {
  useAgentProvidersStore,
  withOfficialDisabledAgents,
} from '@renderer/stores/agent-providers'
import { agentsOn, listedAgents, useAgentsStore } from '@renderer/stores/agents'
import { useConnectionStore } from '@renderer/stores/connection'
import { cachedHostScopeOf } from '@renderer/stores/host-scope'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { guardSettingsNavigation } from '@renderer/stores/unsaved-guard'
import { useViewStore } from '@renderer/stores/view'

function connection(hostId: string | null) {
  if (hostId === null) {
    const local = useConnectionStore.getState()
    return local.agentHost === 'connected' ? local : undefined
  }
  const host = otherHosts(useHostsStore.getState()).find((other) => other.id === hostId)
  return host?.connection.state === 'online' ? host.lastOnlineAt : undefined
}

let latestOpen = 0

/** Settings falls back to this computer when a remote goes away. Never hand it a stale agent id. */
export async function openSubscriptionAccount(item: SubscriptionReminder): Promise<void> {
  const request = ++latestOpen
  const { hostId, agentId } = item
  const started = connection(hostId)
  const view = useViewStore.getState()
  const current = () => listedAgents(agentsOn(useAgentsStore.getState(), hostId))
  const check = (list: AgentStatus[]): boolean => {
    const now = connection(hostId)
    const target = subscriptionTarget(item, {
      hostId,
      online: now !== undefined,
      agents: withOfficialDisabledAgents(list, useAgentProvidersStore.getState().byHost, hostId),
    })
    if (target === 'account' && now === started) return true
    if (target === 'reconnect' && hostId !== null) {
      openComputerSettings(hostId)
      toast(i18n.t('sidebar:subscription.reconnect'))
    } else {
      toast(i18n.t('sidebar:subscription.unavailable'))
    }
    return false
  }

  if (!check(current())) return
  // A host's last list stays cached while it reconnects. Read on the named connection without
  // replacing newer status events with the response.
  const fresh = await hostAt(hostId, 'agents.list', undefined).catch(() => [])
  const { main, settings } = useViewStore.getState()
  if (request !== latestOpen || main !== view.main || settings !== view.settings) return
  if (!check(fresh)) return
  guardSettingsNavigation(() => {
    if (request !== latestOpen || !check(current())) return
    const scope = hostId === null ? null : cachedHostScopeOf(hostId)?.useAgentsStore.getState()
    if (scope?.loaded && !check(listedAgents(scope))) return
    openHostSettingsItem(hostId, 'agents', agentId, { fromSubscription: true })
  })
}
