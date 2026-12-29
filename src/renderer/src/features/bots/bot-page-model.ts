// What New Bot and a Bot's settings read and work out: the computers and SSH servers a Bot can be
// granted, the agents that can run it, how many chats it has, level words and a role's summary.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus } from '@shared/agent-host'
import { deduplicateBotGrants } from '@shared/bot-grants'
import {
  type BotChannelView,
  type BotGrant,
  type BotGrantLevel,
  type BotHostTarget,
  type BotSshGrantLevel,
  type BotView,
} from '@shared/bots'
import type { Platform } from '@shared/platform'
import type { ManagedSshServer } from '@shared/ssh-vault'
import { canStart, menuAgents } from '@renderer/features/session/new-session/start-options'
import { botHost } from '@renderer/lib/host'
import { agentsOn, usableAgents, useAgentsStore } from '@renderer/stores/agents'
import {
  archivedHostKey,
  refreshArchivedStats,
  useArchivedStatsStore,
} from '@renderer/stores/archived-sessions'
import {
  selectBotTargets,
  selectBotTargetsSnapshot,
  type BotTargetsSnapshot,
} from '@renderer/stores/bot-targets'
import { useBotsStore } from '@renderer/stores/bots'
import { hostScope, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { isHostOnline, useHostsStore } from '@renderer/stores/hosts'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { refreshSshVault, useHostSshState } from '@renderer/stores/ssh-vault'

export function platformName(platform: Platform): string {
  if (platform === 'darwin') return 'macOS'
  if (platform === 'win32') return 'Windows'
  return 'Linux'
}

// A reconnecting host can queue requests. Management actions need a live connection.
function botHostOnline(home: string | null, state = useHostsStore.getState()): boolean {
  return home === null || isHostOnline(state.status?.hosts?.find((h) => h.id === home)?.connection)
}

export function useBotHostOnline(home: string | null): boolean {
  return useHostsStore((s) => botHostOnline(home, s))
}

/** Recheck the target just before acting, including after a file dialog or an earlier deletion. */
export function canManageBot(bot: BotView, home: string | null): boolean {
  const { byId, homes } = useBotsStore.getState()
  const current = byId[bot.id]
  return (
    current?.id === bot.id &&
    current.createdAt === bot.createdAt &&
    current.relocatedTo?.at === bot.relocatedTo?.at &&
    (bot.id in homes ? homes[bot.id] : botHost(bot.id)) === home &&
    botHostOnline(home)
  )
}

const NO_CHANNELS: BotChannelView[] = []

/** The chat channels of the host a Bot lives on. */
export function useBotChannels(botId: string): BotChannelView[] {
  const home = useBotsStore((s) => s.homes?.[botId] ?? null)
  const local = useBotsStore((s) => s.channels ?? NO_CHANNELS)
  const remote = useBotsStore((s) => (home === null ? undefined : s.remoteChannels?.[home]))
  return home === null ? local : (remote ?? NO_CHANNELS)
}

/**
 * How many of a Bot's chats hold a message, archived ones too, for a dialog that says what becomes
 * of them: read while it is open and held while it closes.
 */
export function useBotChatCount(botId: string, open: boolean): number {
  const home = useBotsStore((s) => s.homes[botId] ?? null)
  const archivedStats = useArchivedStatsStore((s) =>
    open ? (s.byHost[archivedHostKey(home)] ?? null) : null,
  )
  const active = useSessionsStore((s) => {
    if (!open) return null
    let count = 0
    for (const session of Object.values(s.byId)) {
      if (
        session.bot?.botId === botId &&
        session.origin === 'bot_main' &&
        session.empty !== true &&
        (archivedStats === null || !sessionArchived(s.byId, session.id))
      ) {
        count++
      }
    }
    return count
  })
  useEffect(() => {
    if (open) void refreshArchivedStats(home)
  }, [open, home])
  const [shown, setShown] = useState(0)
  const count = active === null ? shown : active + (archivedStats?.byBot[botId]?.mainChats ?? 0)
  if (count !== shown) setShown(count)
  return count
}

/** Cached target computers for `home`, or empty when the store holds another host's targets. */
export function useCachedBotTargets(home: string | null): BotHostTarget[] {
  return useBotsStore((s) => selectBotTargets(s, home))
}

export interface BotTargetsQuery extends BotTargetsSnapshot {
  retry: () => void
}

/**
 * Reads cached targets plus loading/error state and a retry action for `home` without triggering
 * a fetch on mount. Reports an empty loading state whenever another host's targets are cached.
 */
export function useBotTargetsSnapshot(home: string | null): BotTargetsQuery {
  const snapshot = useBotsStore(useShallow((s) => selectBotTargetsSnapshot(s, home)))
  const refreshTargets = useBotsStore((s) => s.refreshTargets)
  const retry = useCallback(() => {
    void refreshTargets(home, { force: true })
  }, [refreshTargets, home])
  return useMemo(() => ({ ...snapshot, retry }), [snapshot, retry])
}

/**
 * The computers a Bot can be granted, as its home host lists them, read on mount and when `home`
 * changes. Reports an empty loading state whenever the store holds another host's targets.
 */
export function useBotTargets(home: string | null): BotTargetsQuery {
  const query = useBotTargetsSnapshot(home)
  const refreshTargets = useBotsStore((s) => s.refreshTargets)
  useEffect(() => {
    void refreshTargets(home)
  }, [refreshTargets, home])
  return query
}

/** The SSH servers Kettu holds on the Bot's home host. */
export function useSshServers(home: string | null): ManagedSshServer[] {
  const { snapshot, loaded, loading } = useHostSshState(home)
  useEffect(() => {
    if (!loaded && !loading) void refreshSshVault(home === null ? LOCAL_SCOPE : hostScope(home))
  }, [home, loaded, loading])
  return useMemo(() => (snapshot?.servers ?? []).filter((s) => !s.deletedAt), [snapshot])
}

export function useLevelWords() {
  const { t } = useTranslation('bots')
  return {
    level: (level: BotGrantLevel) => t(`grants.levels.${level}`),
    ssh: (level: BotSshGrantLevel) => t(`grants.sshLevels.${level}`),
  }
}

/**
 * Adds grants to a list, one per resource, collapsing same-path folder + project pairs into
 * a single project grant without downgrading its level.
 */
export function mergeGrants(
  current: readonly BotGrant[],
  added: readonly BotGrant[],
  targets?: readonly BotHostTarget[],
): BotGrant[] {
  if (!targets || targets.length === 0) {
    return deduplicateBotGrants([...current, ...added])
  }
  const byHost = new Map(targets.map((target) => [target.hostId, target.platform]))
  return deduplicateBotGrants([...current, ...added], (hostId) => byHost.get(hostId) ?? 'linux')
}

/**
 * The agents a Bot can run on its home host, as New session lists them: added, installed, on, not
 * hidden and able to start, and with the HTTP MCP a Bot's tools need.
 */
export function useBotAgentChoices(hostId: string | null): AgentStatus[] {
  return useAgentsStore(
    useShallow((s) => {
      const { order, byId } = agentsOn(s, hostId)
      return menuAgents(usableAgents(order, byId)).filter(
        (a) => canStart(a) && a.capabilities.mcpHttp !== false,
      )
    }),
  )
}
