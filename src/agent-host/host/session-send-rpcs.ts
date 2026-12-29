// Host RPC handlers for session send methods with optional atomic unarchive.

import type { HostParams } from '@shared/agent-host'
import type { PortDevice } from '@shared/remote/device'
import type { AgentId, FromDevice, UserContent } from '@shared/thread'
import type { CommentBatchTracker } from '../artifacts/comment-batches'
import type { CommentDelivery } from '../sends'
import type { SessionManager } from '../sessions'

export interface SessionSendRpcDeps {
  sessions: SessionManager
  shareSurfaces(sessionId: string, content: readonly UserContent[]): void
  runUserSend<T>(sessionId: string, fn: () => Promise<T>): Promise<T>
  fromDevice(device: PortDevice | null): FromDevice | undefined
  commentBatches: Pick<CommentBatchTracker, 'isStopped' | 'deliver'>
  noteAgentUsed(agentId: AgentId): void
}

export function runSessionPromptRpc(
  deps: SessionSendRpcDeps,
  { sessionId, content, language, requestId, unarchive }: HostParams<'sessions.prompt'>,
  { portId, device }: { portId: string; device: PortDevice | null },
): Promise<void> {
  const { sessions } = deps
  sessions.assertUserWritable(sessionId)
  deps.shareSurfaces(sessionId, content)
  sessions.dropUnreadMark(sessionId)
  const send = () =>
    sessions.sendWithOptionalUnarchive(sessionId, unarchive, () =>
      sessions.prompt(sessionId, content, portId, deps.fromDevice(device), language, 'user'),
    )
  return sessions.sends.onceVoid(sessionId, requestId, () => deps.runUserSend(sessionId, send))
}

export function runSessionSendRpc(
  deps: SessionSendRpcDeps,
  { sessionId, content, language, requestId, unarchive }: HostParams<'sessions.send'>,
  { portId, device }: { portId: string; device: PortDevice | null },
): Promise<{ itemId: string | null }> {
  const { sessions } = deps
  sessions.assertUserWritable(sessionId)
  deps.shareSurfaces(sessionId, content)
  sessions.dropUnreadMark(sessionId)
  const queueOptions = {
    ...(language !== undefined ? { language } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(unarchive ? { unarchive } : {}),
    source: 'user' as const,
  }
  return deps.runUserSend(sessionId, () =>
    sessions.queue(sessionId, content, portId, deps.fromDevice(device), undefined, queueOptions),
  )
}

export function runSessionQueueRpc(
  deps: SessionSendRpcDeps,
  {
    sessionId,
    content,
    comments,
    commentBatch,
    commentScopes,
    language,
    requestId,
    unarchive,
  }: HostParams<'sessions.queue'>,
  { portId, device }: { portId: string; device: PortDevice | null },
): Promise<{ itemId: string | null }> {
  const { sessions } = deps
  sessions.assertUserWritable(sessionId)
  deps.shareSurfaces(sessionId, content)
  sessions.dropUnreadMark(sessionId)
  return deps.runUserSend(sessionId, () => {
    if (commentBatch && deps.commentBatches.isStopped(commentBatch.batchId)) {
      return Promise.resolve({ itemId: null })
    }
    const enqueue = (commentDelivery?: CommentDelivery) =>
      sessions.queue(sessionId, content, portId, deps.fromDevice(device), comments, {
        commentDelivery,
        language,
        requestId,
        commentBatch,
        unarchive,
        source: 'user',
      })
    return commentBatch && commentScopes && requestId
      ? deps.commentBatches.deliver(
          sessions.sends,
          sessionId,
          requestId,
          commentBatch,
          commentScopes,
          enqueue,
        )
      : enqueue()
  })
}

export async function runSessionSwitchAgentRpc(
  deps: SessionSendRpcDeps,
  { requestId, unarchive, ...params }: HostParams<'sessions.switchAgent'>,
  { portId, device }: { portId: string; device: PortDevice | null },
): Promise<void> {
  const { sessions } = deps
  sessions.assertUserWritable(params.sessionId)
  deps.shareSurfaces(params.sessionId, params.content)
  const send = () =>
    sessions.sendWithOptionalUnarchive(
      params.sessionId,
      unarchive,
      () => sessions.switchAgent(params, portId, deps.fromDevice(device), 'user'),
      { skipAgentEnabledCheck: true },
    )
  await sessions.sends.onceVoid(params.sessionId, requestId, () =>
    deps.runUserSend(params.sessionId, send),
  )
  if (sessions.isOwnSession(params.sessionId)) deps.noteAgentUsed(params.agentId)
}
