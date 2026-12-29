import { OWNER, type ArtifactCommentsContract } from '@shared/artifact-comments'
import type { ArtifactStore } from '../artifacts/store'
import type { Handlers } from '../rpc'

export function commentHandlers(
  artifacts: ArtifactStore,
): Pick<Handlers, keyof ArtifactCommentsContract> {
  return {
    'artifacts.comments': ({ id }) => artifacts.threads(id),
    'artifacts.comment': ({ id, anchor, body }) =>
      artifacts.addThread(id, { anchor, body, author: { person: OWNER, session: null } }),
    'artifacts.reply': ({ id, threadId, body }) =>
      artifacts.reply(id, threadId, { body, author: { person: OWNER, session: null } }),
    'artifacts.resolve': ({ id, threadId, resolved }) =>
      artifacts.resolve(id, threadId, resolved),
    'artifacts.deleteComment': ({ id, threadId }) => artifacts.deleteThread(id, threadId),
    'artifacts.deleteCommentMessage': ({ id, threadId, commentN }) =>
      artifacts.deleteComment(id, threadId, commentN),
    'artifacts.repin': ({ id, threadId, anchor }) => artifacts.repin(id, threadId, anchor),
    'artifacts.markSent': ({ id, threadIds, sessionId, sentComments }) =>
      artifacts.markSent(id, threadIds, sessionId, sentComments),
    'artifacts.commentBatches': ({ id }) => artifacts.commentBatches(id),
    'artifacts.startCommentBatch': (params) => artifacts.startCommentBatch(params),
    'artifacts.stopCommentBatch': ({ id, batchId }) => artifacts.stopCommentBatch(id, batchId),
    'artifacts.reconcileCommentBatch': ({ id, batchId, requestId }) =>
      artifacts.reconcileCommentBatch(id, batchId, requestId),
    'artifacts.dismissCommentBatch': ({ id, batchId }) =>
      artifacts.dismissCommentBatch(id, batchId),
    'artifacts.editCommentMessage': ({ id, threadId, commentN, body }) =>
      artifacts.editComment(id, threadId, commentN, body),
  }
}
