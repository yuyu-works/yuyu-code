// What New Bot and a Bot's settings read and work out: the computers and SSH servers a Bot can be
// granted, the agents that can run it, how many chats it has, level words and a role's summary.

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { AgentStatus } from '@shared/agent-host'
import { deduplicateBotGrants } from '@shared/bot-grants'
import {
  BOT_DESCRIPTION_CHARS,
  type BotChannelView,
  type BotGrant,
  type BotGrantLevel,
  type BotHostTarget,
  type BotSshGrantLevel,
} from '@shared/bots'
import type { Platform } from '@shared/platform'
import type { ManagedSshServer } from '@shared/ssh-vault'
import { canStart, menuAgents } from '@renderer/features/session/new-session/start-options'
import { agentsOn, usableAgents, useAgentsStore } from '@renderer/stores/agents'
import {
  archivedHostKey,
  refreshArchivedStats,
  useArchivedStatsStore,
} from '@renderer/stores/archived-sessions'
import { useBotsStore } from '@renderer/stores/bots'
import { hostScope, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { refreshSshVault, useHostSshState } from '@renderer/stores/ssh-vault'

export function platformName(platform: Platform): string {
  if (platform === 'darwin') return 'macOS'
  if (platform === 'win32') return 'Windows'
  return 'Linux'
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

/** The computers a Bot can be granted, as its home host lists them, read once on mount. */
export function useBotTargets(home: string | null): BotHostTarget[] {
  const targets = useBotsStore((s) => s.targets)
  const refreshTargets = useBotsStore((s) => s.refreshTargets)
  useEffect(() => {
    void refreshTargets(home)
  }, [refreshTargets, home])
  return targets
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

/** A role's first sentence, which is the Bot's summary. */
export function summaryOf(role: string): string {
  const text = role.trim().replace(/^#+\s*/, '')
  const end = text.search(/[。．.!?！？\n]/)
  const first = (end === -1 ? text : text.slice(0, end + (text[end] === '\n' ? 0 : 1))).trim()
  return first.slice(0, BOT_DESCRIPTION_CHARS)
}
