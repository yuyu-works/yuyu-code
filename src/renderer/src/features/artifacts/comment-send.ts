// Sending comment threads to a session with snapshotted reply scope, comment batch tracking, and
// retry deduplication.

import {
  createCommentSendCoordinator,
  type CommentSendArtifact,
} from '@shared/artifact-comment-send'
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
import type { CommentThread } from '@shared/artifact-comments'
import type { CommentBatchMessage } from '@shared/artifact-comments'
import { stagedChoices, stagedSwitchTarget } from '@renderer/features/session/send-with-switch'
import { host } from '@renderer/lib/host'
import { hasArtifactRecordNow } from './artifact-host'
=======
import type { CommentBatchMessage, CommentThread } from '@shared/artifact-comments'
import { mayHaveArrived } from '@shared/pending-send'
import { artifactHost, host, hostAt, rawSessionId, sessionHost } from '@renderer/lib/host'
import { askWhetherSent } from '@renderer/lib/send-once'
import { hasArtifactRecordNow, whenArtifactHostConnected } from './artifact-host'
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
import { anchorLabel, commentsPrompt } from './anchors'
import { threadNumbers } from './comment-threads'
import { NEW_SESSION, sendToSession } from './send-targets'

export type CommentsArtifact = CommentSendArtifact
export {
  CommentSendError,
  matchesCommentSend,
  type CommentSendOperation,
} from '@shared/artifact-comment-send'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function newBatchId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let time = Date.now()
  const head: string[] = []
  for (let i = 0; i < 10; i++) {
    head.push(CROCKFORD[time % 32]!)
    time = Math.floor(time / 32)
  }
  let out = head.reverse().join('')
  for (let i = 0; i < 16; i++) out += CROCKFORD[bytes[i]! & 31]!
  return `bat_${out}`
}

function lastUserBody(thread: CommentThread): string {
  for (let i = thread.comments.length - 1; i >= 0; i--) {
    const c = thread.comments[i]!
    if (c.author.session === null) return c.body
  }
  return thread.comments[0]?.body ?? ''
}

function buildBatchMessage(
  artifact: CommentsArtifact,
  threads: readonly CommentThread[],
  batchId: string,
  note?: string,
  allThreads?: readonly CommentThread[],
): CommentBatchMessage {
  const numbers = threadNumbers(allThreads ?? threads)
  return {
    batchId,
    artifactId: artifact.id,
    title: artifact.title,
    ...(note?.trim() ? { note: note.trim() } : {}),
    items: threads.map((thread, idx) => ({
      threadId: thread.id,
      n: numbers.get(thread.id) ?? idx + 1,
      text: lastUserBody(thread),
      where: anchorLabel(thread.anchor),
    })),
  }
}

<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
let activeAllThreads: readonly CommentThread[] | undefined

/** Only the queue RPC binds a comment batch. A staged handoff takes the prompt alone. */
export function canBindCommentBatch(artifactId: string, target: string): boolean {
  return (
    target !== NEW_SESSION &&
    hasArtifactRecordNow(artifactId, 'commentBatches') &&
    stagedSwitchTarget(target, stagedChoices(target)) === null
  )
}

=======
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
const coordinator = createCommentSendCoordinator({
  sendToSession: (project, target, text, requestId, commentBatch, commentScopes) =>
    sendToSession(project, target, text, [], { requestId, commentBatch, commentScopes }),
  queuesBatch: (id) => hasArtifactRecordNow(id, 'queueCommentBatches'),
  checkDelivery: (target, requestId) =>
    hostAt(sessionHost(target), 'sessions.checkSend', { scope: rawSessionId(target), requestId }),
  confirmDelivery: (target, requestId, current) =>
    askWhetherSent(
      sessionHost(target),
      { scope: rawSessionId(target), requestId, message: '', options: '' },
      current,
    ),
  markSent: (params) => host('artifacts.markSent', params),
  startBatch: (params) => host('artifacts.startCommentBatch', params),
  stopBatch: (params) => host('artifacts.stopCommentBatch', params),
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  reconcileBatch: (params) => host('artifacts.reconcileCommentBatch', params),
  supportsBatches: canBindCommentBatch,
=======
  reconcileBatch: async (params) => {
    try {
      return await host('artifacts.reconcileCommentBatch', params)
    } catch (error) {
      if (!mayHaveArrived(error)) throw error
      await whenArtifactHostConnected(params.id)
      return host('artifacts.reconcileCommentBatch', params)
    }
  },
  supportsBatches: (artifactId, target) =>
    target !== NEW_SESSION &&
    artifactHost(artifactId) === sessionHost(target) &&
    hasArtifactRecordNow(artifactId, 'commentBatches'),
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  createBatchId: newBatchId,
  formatBatchMessage: buildBatchMessage,
  formatPrompt: commentsPrompt,
})

/**
 * Sends the threads to a session as one user message (optionally with an overall note) and records
 * a comment batch on hosts that support it (or marks only the snapshotted comments sent on older
 * hosts). A new session gets the message drafted, and threads stay unsent until sent from there.
 */
export const sendThreads = coordinator.send

export const retrySendOperation = coordinator.retry
