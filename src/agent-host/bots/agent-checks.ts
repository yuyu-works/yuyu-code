// Whether an agent may run a Bot.

import type { AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/agents'
import type { BotChangeFailReason } from '@shared/bots'
import {
  holdingLimit,
  modelOptionForValue,
  NEAR_PERCENT,
  unattendedLimits,
} from '@shared/plan-limits'
import type { HostSettings } from '@shared/settings'
import type { ConfigOption } from '@shared/thread'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { HostError, invalidParams } from '../errors'

/** The agent's plan window that is at `percent` or more and holds `model` back, in words. */
export function highPlanUsage(
  agent: AgentStatus | undefined,
  modelOption: ConfigOption | undefined,
  model: string | null | undefined,
  now: number,
  percent = NEAR_PERCENT,
): string | null {
  if (!agent || agent.limits.length === 0) return null
  let limit =
    percent === NEAR_PERCENT
      ? unattendedLimits(agent.limits, modelOption, model, now)[0]
      : undefined
  if (!limit && percent !== NEAR_PERCENT) {
    const configured = typeof model === 'string' && model.trim() !== '' ? model.trim() : null
    const targetModel = configured ? modelOptionForValue(modelOption, configured) : modelOption
    const eligible = agent.limits.filter((item) => !item.extraUsage)
    limit = holdingLimit(eligible, targetModel, now, percent)?.limit
  }
  if (!limit) return null
  const used = typeof limit.usedPercent === 'number' ? Math.round(limit.usedPercent) : 100
  return `${agent.name} (${limit.label}: ${used}%)`
}

/** Verifies that the chosen agent is enabled and supports HTTP MCP required by Bots. */
export function assertBotAgentUsable(
  agentId: AgentId,
  agents: readonly AgentStatus[],
  settings: HostSettings,
): void {
  if (agentId.startsWith('external~')) {
    throw botChangeError(
      'agent_unusable',
      invalidParams('External accounts are not available.'),
    )
  }
  if (settings.disabledAgents.includes(agentId)) {
    throw botChangeError(
      'agent_unusable',
      invalidParams(`Agent ${agentId} is disabled in Settings.`),
    )
  }
  if (settings.mcp.kettu.off.includes(agentId)) {
    throw botChangeError(
      'agent_unusable',
      invalidParams(
        `${PRODUCT_NAME} MCP server is turned off for ${agentId}. Enable it to run a Bot.`,
      ),
    )
  }
  const status = agents.find((a) => a.id === agentId)
  if (status && status.capabilities.mcpHttp === false) {
    throw botChangeError(
      'agent_unusable',
      invalidParams(`Agent ${status.name} does not support MCP over HTTP required by Bots.`),
    )
  }
}

/** Tags a refused Bot change with why, so a change card can say it in the user's language. */
export function botChangeError(reason: BotChangeFailReason, error: HostError): HostError {
  return new HostError(error.code, error.message, { reason })
}
