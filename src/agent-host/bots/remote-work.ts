// Work a Bot runs on another computer.

import type { BotRemoteAnswer, BotRemoteCall, BotRequest } from '@shared/bots'
import { effectiveBotRequestLevel } from '@shared/bot-grants'
import type { BotReceiptJob, FromSession, ToolEntry } from '@shared/thread'
import { HostError } from '../errors'
import { hostOutdated } from './webhook-fields'
import type { WebhookWaitingCall } from './webhook-sessions'
import { workRequestContent, workRequestInput } from './work-permissions'
import type { BotWorkPermissionReason, BotWorkPermissionSnapshot } from '../sessions/deps'
import type { ToolDelivery } from '../session-tools/types'

export function remoteToolEntryToSnapshot(
  request: BotRequest,
  entry: ToolEntry,
  requestId: string,
): BotWorkPermissionSnapshot {
  const permission = entry.permission!
  let reason: BotWorkPermissionReason
  let requiresUser: boolean
  if (permission.questions && permission.questions.length > 0) {
    reason = 'question'
    requiresUser = false
  } else if (permission.plan !== undefined) {
    reason = 'plan'
    requiresUser = false
  } else if (permission.elicitation) {
    reason = 'elicitation'
    requiresUser = true
  } else if (permission.risky || (permission.risk && permission.risk !== 'safe')) {
    reason = 'risky'
    requiresUser = true
  } else {
    reason = 'above_grant'
    requiresUser = true
  }
  const content = workRequestContent(permission, entry.content)
  return {
    workSessionId: request.sessionId!,
    botId: request.botId,
    botRequestId: request.id,
    requestId,
    remoteRequestId: permission.requestId,
    toolEntryId: entry.id,
    toolTitle: entry.title,
    ...(entry.titleTemplate ? { toolTitleTemplate: entry.titleTemplate } : {}),
    toolKind: entry.toolKind,
    agentId: request.agentId,
    hostId: request.targetHostId,
    hostName: request.targetHostName,
    projectPath: request.projectPath,
    ...workRequestInput(entry),
    ...(content.length > 0 ? { content } : {}),
    permission: { ...permission, requestId },
    reason,
    requiresUser,
    ...(permission.mcpTool ? { mcpTool: permission.mcpTool } : {}),
  }
}

/** A request as a row of the receipt in the chat that handed it out. */
export function receiptJobOf(request: BotRequest): BotReceiptJob {
  const level = request.level ? effectiveBotRequestLevel(request) : undefined
  return {
    requestId: request.id,
    title: request.title,
    agentId: request.agentId,
    targetHostId: request.targetHostId,
    targetHostName: request.targetHostName,
    projectPath: request.projectPath,
    projectName: request.projectName,
    ...(request.workspace ? { workspace: true as const } : {}),
    branch: request.branch,
    ...(level ? { level } : {}),
    sessionId: request.sessionId,
    status: request.status,
    ...(request.status === 'queued' && request.waitsFor ? { waitsFor: request.waitsFor } : {}),
    ...(request.deliverables && request.deliverables.length > 0
      ? { deliverables: request.deliverables }
      : {}),
    ...(request.routingReason ? { routingReason: request.routingReason } : {}),
    ...(request.reassignedTo ? { reassignedTo: request.reassignedTo } : {}),
    ...(request.reassignedFrom ? { reassignedFrom: request.reassignedFrom } : {}),
  }
}

export async function sendRemoteWork(
  callRemote: (call: BotRemoteCall) => Promise<BotRemoteAnswer>,
  hostId: string,
  sessionId: string,
  text: string,
  options: { from?: FromSession; now?: boolean; webhookSend?: WebhookWaitingCall['send'] },
): Promise<ToolDelivery> {
  const res = await callRemote({
    kind: 'send_session',
    hostId,
    sessionId,
    text,
    ...(options.webhookSend ? { requestId: options.webhookSend.requestId } : {}),
    ...(options.from ? { from: options.from } : {}),
    ...(options.now ? { now: true } : {}),
  })
  if (!res.ok) {
    // Not a conflict: trying again changes nothing until that computer is updated.
    if (res.code === 'outdated') throw hostOutdated(res.message)
    if (res.code === 'forbidden') throw new HostError('forbidden', res.message)
    const interrupted = res.code === 'offline' || (options.webhookSend && res.code === 'timeout')
    if (options.webhookSend && res.unsent) options.webhookSend.unsent = true
    const data = interrupted ? { reason: 'host_offline' } : undefined
    throw new HostError('conflict', res.message, data)
  }
  return parseRemoteToolDelivery(res.data, options.now === true)
}

/** Extracts `ToolDelivery` from a remote `send_session` bridge payload when reported. */
export function parseRemoteToolDelivery(data: unknown, urgent: boolean): ToolDelivery {
  if (data && typeof data === 'object') {
    const raw = data as { delivered?: unknown; reason?: unknown }
    if (
      raw.delivered === 'sent' ||
      raw.delivered === 'queued' ||
      raw.delivered === 'steered' ||
      raw.delivered === 'interrupted'
    ) {
      return {
        delivered: raw.delivered,
        ...(typeof raw.reason === 'string' && raw.reason.trim() !== ''
          ? { reason: raw.reason }
          : {}),
      }
    }
  }
  return urgent
    ? { delivered: 'queued', reason: 'remote host did not report delivery status' }
    : { delivered: 'queued' }
}
