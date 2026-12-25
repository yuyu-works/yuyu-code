// Who does a routine's runs, and where: the Bot it is assigned to or else its agent, and the
// project and computer it works in.

import { useTranslation } from 'react-i18next'
import type { BotView } from '@shared/bots'
import { resolveRoutineBot, scopedRoutineBotId } from '@shared/routine-bot'
import type { RoutineView } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import { basename } from '@renderer/lib/format'
import { routineHost } from '@renderer/lib/host'
import { agentName } from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { useProjectsStore } from '@renderer/stores/projects'
import { useHostAway } from '@renderer/stores/window-host'
import { routineProject } from './model'

export interface RoutineOwner {
  hostId: string | null
  /** The computer it is on is not connected. */
  away: boolean
  bot: BotView | null
  /** Its Bot by name, or its agent without one. */
  name: string
  agentId: AgentId
  /** Its project by name; null where it works in none. */
  project: string | null
}

const NO_BOTS: Readonly<Record<string, never>> = {}

export function useRoutineOwner(routine: RoutineView): RoutineOwner {
  const { t } = useTranslation('routines')
  const { t: tBots } = useTranslation('bots')
  const hostId = routineHost(routine.id)
  const away = useHostAway(hostId) !== null
  const project = useProjectsStore((s) => routineProject(routine, s.projects)?.name)
  const botId = scopedRoutineBotId(hostId, routine.botId)
  const on = hostId ?? ''
  const entry = useBotsStore((s) => (botId ? s.byId[botId] : undefined))
  const home = useBotsStore((s) =>
    botId && Object.hasOwn(s.homes, botId) ? s.homes[botId] : undefined,
  )
  const botsLoaded = useBotsStore((s) => botId !== null && on in s.loadedHosts)
  const botsLoading = useBotsStore((s) => botId !== null && on in s.loadingHosts)
  const botsError = useBotsStore(
    (s) => botId !== null && (hostId === null ? s.error !== null : hostId in s.remoteErrors),
  )
  const { bot, missingBot } = resolveRoutineBot({
    hostId,
    botId: routine.botId,
    byId: botId && entry ? { [botId]: entry } : NO_BOTS,
    ...(botId && home !== undefined ? { homes: { [botId]: home } } : {}),
    botsLoaded,
    botsLoading,
    botsError,
    hostOffline: away,
  })
  const agentId = bot && routine.inheritBotAgent ? bot.agentId : routine.agentId
  return {
    hostId,
    away,
    bot,
    name: routine.botId
      ? (bot?.name ?? (missingBot ? t('row.missingBot') : tBots('work.botFallback')))
      : agentName(agentId, hostId),
    agentId,
    project: project ?? (routine.projectPath === null ? null : basename(routine.projectPath)),
  }
}
