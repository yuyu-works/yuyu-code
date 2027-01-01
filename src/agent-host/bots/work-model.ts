import { isExternalBotSource, isBotWorkModel, type Bot, type BotWorkModel } from '@shared/bots'
import {
  isPortableAgent,
  withLocalAgentChoice,
  type HostSyncBotPersonaItem,
} from '@shared/config-sync-bridge'
import type { AgentId } from '@shared/agents'
import type { BotSessionBridge, DispatchParams } from './manager-deps'
import { cleanText } from './chat-text'

export function withOverrides(base: BotWorkModel, asked: Partial<BotWorkModel>): BotWorkModel {
  const agentId = asked.agentId ?? base.agentId
  const same = agentId === base.agentId
  return {
    agentId,
    model: cleanText(asked.model !== undefined || !same ? asked.model : base.model),
    effort: cleanText(asked.effort !== undefined || !same ? asked.effort : base.effort),
  }
}

export function workModel(
  bot: Bot,
  params: Pick<DispatchParams, 'source' | 'parentSessionId' | keyof BotWorkModel>,
  sessions: BotSessionBridge,
): BotWorkModel {
  if (bot.work) return withOverrides(bot.work, params)
  // A mention or handoff identifies the sender, not the receiving Bot's chat.
  const { source } = params
  const id =
    params.parentSessionId ??
    (source && !source.hostId && (source.kind === 'main' || isExternalBotSource(source.kind))
      ? source.sessionId
      : undefined)
  let active = id ? sessions.workState?.(id) : null
  if (!active?.agentId && bot.mainSessionId && bot.mainSessionId !== id) {
    active = sessions.workState?.(bot.mainSessionId)
  }
  if (!active?.agentId) return withOverrides(bot, params)
  const same = active.agentId === bot.agentId
  return withOverrides(
    {
      agentId: active.agentId,
      model: active.model ?? (same ? bot.model : null),
      effort: active.effort === undefined && same ? bot.effort : (active.effort ?? null),
    },
    params,
  )
}

export function applyWork(bot: Bot, choice: BotWorkModel | null | undefined): void {
  if (choice === null) delete bot.work
  else if (choice) bot.work = choice
}

export function syncWork(
  bot: Bot,
  choice: HostSyncBotPersonaItem['work'],
  added: readonly { id: AgentId }[],
): void {
  if (choice === null) delete bot.work
  if (!isBotWorkModel(choice) || !isPortableAgent(choice.agentId)) return
  const agentId = bot.work
    ? withLocalAgentChoice(choice.agentId, bot.work.agentId, added)
    : choice.agentId
  bot.work = { agentId, model: choice.model, effort: choice.effort }
}
