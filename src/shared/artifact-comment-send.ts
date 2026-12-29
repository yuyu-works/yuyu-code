// Two-phase coordinator for sending artifact comment threads to a session.
// Snapshots the exact prompt text and unsent comment indices at click time, tracks already-enqueued
// operations across writeback failures so retries reconcile status without enqueueing duplicates,
// and queues the batch with the message where supported. Older hosts use separate calls.

import { mayHaveArrived } from './pending-send'
import { randomId } from './random-id'
import { snapshotSentComments, type CommentThread, type SentThreadScope } from './artifact-comments'
import type { CommentBatchMessage } from './artifact-comments'

export interface CommentSendArtifact {
  id: string
  title: string
  version: number
  project: string
}

export interface CommentSendOperation {
  readonly opId: string
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  /** A switch clears on delivery. Retrying its writeback must still use the original snapshot. */
  readonly usesBatch: boolean
=======
  /** Host capabilities can change on reconnect, even between queueing and marking. */
  readonly route: 'legacy' | 'start' | 'queue'
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  /** Optional batch id when targeting a host that supports comment batches (`bat_<ulid>`). */
  batchId: string | null
  readonly artifactId: string
  readonly project: string
  readonly target: string
  readonly note: string | null
  readonly text: string
  commentBatch: CommentBatchMessage | null
  readonly threadIds: readonly string[]
  readonly sentComments: readonly SentThreadScope[] | undefined
  readonly signature: string
  /** Whether `startBatch` already succeeded for this operation. */
  batchStarted: boolean
  /** Phase 1 outcome once `sendToSession` succeeded; retries skip Phase 1 while this is `'sent'`. */
  enqueued: 'sent' | 'drafted' | null
  /** The unanswered queue error, until we have a receipt or a definite refusal. */
  unanswered?: unknown
}

export interface CommentSendTransport {
  sendToSession: (
    project: string,
    target: string,
    text: string,
    requestId: string,
    commentBatch?: CommentBatchMessage,
    commentScopes?: SentThreadScope[],
  ) => Promise<'sent' | 'drafted'>
  queuesBatch?: (artifactId: string) => boolean
  confirmDelivery?: (target: string, requestId: string, current: () => boolean) => Promise<boolean>
  checkDelivery?: (target: string, id: string) => Promise<{ sent: boolean; pending?: boolean }>
  markSent: (params: {
    id: string
    threadIds: string[]
    sessionId: string
    sentComments?: SentThreadScope[]
  }) => Promise<void>
  /** When provided and `supportsBatches(artifactId, target)` is true, starts a batch before queueing. */
  startBatch?: (params: {
    id: string
    threadIds: string[]
    sessionId: string
    sentComments?: SentThreadScope[]
    note?: string | null
    batchId?: string
    requestId?: string
  }) => Promise<{ id: string }>
  /** Rolls back a started batch when `sendToSession` fails definitely (`!mayHaveArrived`). */
  stopBatch?: (params: { id: string; batchId: string }) => Promise<unknown>
  /** Reconciles a started batch after an ambiguous `mayHaveArrived` send failure. */
  reconcileBatch?: (params: {
    id: string
    batchId: string
    requestId?: string
  }) => Promise<{ status: string } | null>
  /** Returns whether this `(artifactId, target)` should use comment batches rather than legacy markSent. */
  supportsBatches?: (artifactId: string, target: string) => boolean
  /** Builds structured batch metadata carried alongside the unchanged prompt text. */
  formatBatchMessage?: (
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    batchId: string,
    note?: string,
    allThreads?: readonly CommentThread[],
  ) => CommentBatchMessage
  formatPrompt: (
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    note?: string,
  ) => string
  createOpId?: () => string
  createBatchId?: () => string
}

export type CommentSendPhase = 'enqueue' | 'markSent'

export class CommentSendError extends Error {
  readonly operation: CommentSendOperation
  readonly phase: CommentSendPhase
  override readonly cause: unknown
  readonly code?: string

  constructor(operation: CommentSendOperation, phase: CommentSendPhase, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = 'CommentSendError'
    this.operation = operation
    this.phase = phase
    this.cause = cause
    if (
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      typeof (cause as { code?: unknown }).code === 'string'
    ) {
      this.code = (cause as { code: string }).code
    }
  }
}

export interface CommentSendCoordinator {
  createOperation(
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    target: string,
    note?: string,
    allThreads?: readonly CommentThread[],
  ): CommentSendOperation
  execute(operation: CommentSendOperation): Promise<'sent' | 'drafted'>
  send(
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    target: string,
    note?: string,
    allThreads?: readonly CommentThread[],
  ): Promise<'sent' | 'drafted'>
  retry(
    operation: CommentSendOperation,
    options?: {
      nextTarget?: string
      artifact?: CommentSendArtifact
      threads?: readonly CommentThread[]
      note?: string
      allThreads?: readonly CommentThread[]
    },
  ): Promise<'sent' | 'drafted'>
  pendingSyncCount(): number
}

const MAX_PENDING_SYNC = 64

function dedupeThreads(threads: readonly CommentThread[]): CommentThread[] {
  const seen = new Set<string>()
  const unique: CommentThread[] = []
  for (const thread of threads) {
    if (seen.has(thread.id)) continue
    seen.add(thread.id)
    unique.push(thread)
  }
  return unique
}

function sendSignature(
  threads: readonly CommentThread[],
  sentComments: readonly SentThreadScope[] | undefined,
  note: string | null,
): string {
  return JSON.stringify([
    sentComments ?? threads.map((thread) => [thread.id, thread.comments.map((c) => c.body)]),
    note,
  ])
}

export function matchesCommentSend(
  operation: CommentSendOperation,
  artifact: CommentSendArtifact,
  threads: readonly CommentThread[],
  target: string,
  note?: string,
): boolean {
  if (target !== operation.target || artifact.id !== operation.artifactId) return false
  const unique = dedupeThreads(threads)
  const signature = sendSignature(unique, snapshotSentComments(unique), note?.trim() || null)
  return signature === operation.signature
}

function syncKey(artifactId: string, target: string, signature: string): string {
  return `${artifactId}\0${target}\0${signature}`
}

function cloneSentComments(
  sentComments: readonly SentThreadScope[] | undefined,
): SentThreadScope[] | undefined {
  if (sentComments === undefined) return undefined
  return sentComments.map((scope) => ({
    threadId: scope.threadId,
    comments: scope.comments.map((ref) => ({ ...ref })),
  }))
}

export function createCommentSendCoordinator(
  transport: CommentSendTransport,
): CommentSendCoordinator {
  const pendingMarkSent = new Map<string, CommentSendOperation>()
  const sending = new Map<string, Promise<'sent' | 'drafted'>>()
  const reconciling = new WeakMap<CommentSendOperation, Promise<void>>()
  const nextOpId = transport.createOpId ?? randomId

  function rememberPendingSync(op: CommentSendOperation, unanswered?: unknown): void {
    op.unanswered = unanswered
    const key = syncKey(op.artifactId, op.target, op.signature)
    pendingMarkSent.delete(key)
    pendingMarkSent.set(key, op)
    while (pendingMarkSent.size > MAX_PENDING_SYNC) {
      const oldest = pendingMarkSent.keys().next().value
      if (oldest === undefined) break
      pendingMarkSent.delete(oldest)
    }
  }

  function clearPendingSync(op: CommentSendOperation): void {
    op.unanswered = undefined
    const key = syncKey(op.artifactId, op.target, op.signature)
    if (pendingMarkSent.get(key) === op) pendingMarkSent.delete(key)
  }

  // A stopped batch is terminal, including for late queue requests. Keep the send
  // identity and the frozen selection, but give the next attempt its own batch.
  function replaceStoppedBatch(op: CommentSendOperation): void {
    op.batchStarted = false
    op.batchId = transport.createBatchId?.() ?? null
    if (op.commentBatch && op.batchId) op.commentBatch = { ...op.commentBatch, batchId: op.batchId }
  }

  function reconcileStartedBatch(op: CommentSendOperation): Promise<void> | undefined {
    const running = reconciling.get(op)
    if (running) return running
    const batchId = op.batchId
    if (!batchId || !transport.reconcileBatch) return
    const check = transport
      .reconcileBatch({ id: op.artifactId, batchId, requestId: op.opId })
      .then((batch) => {
        if (op.batchId !== batchId || op.enqueued || !batch) return
        if (batch.status === 'stopped') replaceStoppedBatch(op)
        else op.enqueued = 'sent'
        clearPendingSync(op)
      })
      .catch(() => {})
      .finally(() => reconciling.delete(op))
    reconciling.set(op, check)
    return check
  }

  function routeFor(artifactId: string, target: string): CommentSendOperation['route'] {
    if (!transport.startBatch || !transport.supportsBatches?.(artifactId, target)) return 'legacy'
    return transport.queuesBatch?.(artifactId) ? 'queue' : 'start'
  }

  function createOperation(
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    target: string,
    note?: string,
    allThreads?: readonly CommentThread[],
  ): CommentSendOperation {
    const unique = dedupeThreads(threads)
    const threadIds = unique.map((thread) => thread.id)
    const sentComments = snapshotSentComments(unique)
    const cleanNote = note?.trim() || null
    const signature = sendSignature(unique, sentComments, cleanNote)
    const existing = pendingMarkSent.get(syncKey(artifact.id, target, signature))
    if (existing) return existing
    const route = routeFor(artifact.id, target)
    const batchId = route === 'legacy' ? null : (transport.createBatchId?.() ?? null)
    const commentBatch =
      batchId && transport.formatBatchMessage
        ? transport.formatBatchMessage(
            artifact,
            unique,
            batchId,
            cleanNote ?? undefined,
            allThreads,
          )
        : null
    return {
      opId: nextOpId(),
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
      usesBatch,
=======
      route,
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
      batchId,
      artifactId: artifact.id,
      project: artifact.project,
      target,
      note: cleanNote,
      text: transport.formatPrompt(artifact, unique, cleanNote ?? undefined),
      commentBatch,
      threadIds,
      sentComments,
      signature,
      batchStarted: false,
      enqueued: null,
    }
  }

<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  async function execute(operation: CommentSendOperation): Promise<'sent' | 'drafted'> {
    if (operation.usesBatch && transport.startBatch) {
      let startedBatchId: string | null = operation.batchId
=======
  function execute(operation: CommentSendOperation): Promise<'sent' | 'drafted'> {
    const key = syncKey(operation.artifactId, operation.target, operation.signature)
    const running = sending.get(key)
    if (running) return running
    const result = submit(operation).finally(() => sending.delete(key))
    sending.set(key, result)
    return result
  }

  async function submit(operation: CommentSendOperation): Promise<'sent' | 'drafted'> {
    if (operation.route !== 'legacy' && transport.startBatch) {
      if (operation.enqueued !== null) return operation.enqueued
      if (
        operation.route === 'queue' &&
        operation.commentBatch &&
        operation.sentComments &&
        !operation.batchStarted
      ) {
        try {
          operation.enqueued = await transport.sendToSession(
            operation.project,
            operation.target,
            operation.text,
            operation.opId,
            operation.commentBatch,
            cloneSentComments(operation.sentComments),
          )
        } catch (reason) {
          if (mayHaveArrived(reason)) {
            rememberPendingSync(operation, reason)
            const key = syncKey(operation.artifactId, operation.target, operation.signature)
            const current = () => pendingMarkSent.get(key) === operation
            void transport.confirmDelivery?.(operation.target, operation.opId, current).then(
              (sent) => {
                if (!sent || !current()) return
                operation.enqueued = 'sent'
                clearPendingSync(operation)
              },
              () => {},
            )
          } else {
            clearPendingSync(operation)
            replaceStoppedBatch(operation)
          }
          throw new CommentSendError(operation, 'enqueue', reason)
        }
        clearPendingSync(operation)
        return operation.enqueued
      }
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
      if (!operation.batchStarted) {
        const scoped = cloneSentComments(operation.sentComments)
        try {
          const started = await transport.startBatch({
            id: operation.artifactId,
            threadIds: [...operation.threadIds],
            sessionId: operation.target,
            ...(scoped !== undefined ? { sentComments: scoped } : {}),
            ...(operation.note !== null ? { note: operation.note } : {}),
            ...(operation.batchId !== null ? { batchId: operation.batchId } : {}),
            requestId: operation.opId,
          })
          operation.batchId = started.id
          operation.batchStarted = true
        } catch (reason) {
          // Older batch hosts may have persisted the start even though we never
          // received its answer. No queue request has left this operation yet.
          if (operation.batchId && mayHaveArrived(reason) && transport.reconcileBatch) {
            const batchId = operation.batchId
            replaceStoppedBatch(operation)
            void transport
              .reconcileBatch({ id: operation.artifactId, batchId, requestId: operation.opId })
              .catch(() => {})
          }
          throw new CommentSendError(operation, 'markSent', reason)
        }
      }
      if (operation.enqueued === null) {
        const startedBatchId = operation.batchId
        const meta =
          operation.commentBatch && startedBatchId
            ? { ...operation.commentBatch, batchId: startedBatchId }
            : (operation.commentBatch ?? undefined)
        try {
          operation.enqueued = await transport.sendToSession(
            operation.project,
            operation.target,
            operation.text,
            operation.opId,
            meta,
          )
        } catch (reason) {
          if (mayHaveArrived(reason)) {
            rememberPendingSync(operation, reason)
            void reconcileStartedBatch(operation)
          } else {
            clearPendingSync(operation)
            if (startedBatchId && transport.stopBatch) {
              await transport
                .stopBatch({ id: operation.artifactId, batchId: startedBatchId })
                .catch(() => {})
              replaceStoppedBatch(operation)
            }
          }
          throw new CommentSendError(operation, 'enqueue', reason)
        }
      }
      clearPendingSync(operation)
      return operation.enqueued
    }

    if (operation.enqueued === null) {
      try {
        operation.enqueued = await transport.sendToSession(
          operation.project,
          operation.target,
          operation.text,
          operation.opId,
        )
      } catch (reason) {
        // Sent anew rather than retried, it must still carry the same id.
        if (mayHaveArrived(reason)) rememberPendingSync(operation, reason)
        else clearPendingSync(operation)
        throw new CommentSendError(operation, 'enqueue', reason)
      }
    }
    if (operation.enqueued === 'sent') {
      rememberPendingSync(operation)
      const scoped = cloneSentComments(operation.sentComments)
      try {
        await transport.markSent({
          id: operation.artifactId,
          threadIds: [...operation.threadIds],
          sessionId: operation.target,
          ...(scoped !== undefined ? { sentComments: scoped } : {}),
        })
      } catch (reason) {
        throw new CommentSendError(operation, 'markSent', reason)
      }
      clearPendingSync(operation)
    }
    return operation.enqueued
  }

  function send(
    artifact: CommentSendArtifact,
    threads: readonly CommentThread[],
    target: string,
    note?: string,
    allThreads?: readonly CommentThread[],
  ): Promise<'sent' | 'drafted'> {
    const op = createOperation(artifact, threads, target, note, allThreads)
    return op.unanswered ? retry(op) : execute(op)
  }

  async function retry(
    operation: CommentSendOperation,
    options?: {
      nextTarget?: string
      artifact?: CommentSendArtifact
      threads?: readonly CommentThread[]
      note?: string
      allThreads?: readonly CommentThread[]
    },
  ): Promise<'sent' | 'drafted'> {
    const target = options?.nextTarget ?? operation.target
    const note = options && 'note' in options ? options.note : (operation.note ?? undefined)
    const { artifact, threads, allThreads } = options ?? {}
    const changed =
      artifact && threads?.length
        ? !matchesCommentSend(operation, artifact, threads, target, note)
        : target !== operation.target

    // The background receipt may arrive while this explicit check is in flight.
    // Never reuse the old id for edits or replace it while delivery is uncertain.
    if (operation.unanswered) {
      const checkingBatch = reconciling.get(operation)
      try {
        const receipt = await transport.checkDelivery?.(operation.target, operation.opId)
        if (receipt?.sent) {
          operation.enqueued = 'sent'
          clearPendingSync(operation)
        } else if (operation.unanswered && !receipt?.pending) {
          // A missing queue receipt cannot tell whether the host stopped the earlier batch.
          if (operation.batchStarted) await (checkingBatch ?? reconcileStartedBatch(operation))
          else if (receipt?.sent === false) clearPendingSync(operation)
        }
      } catch (reason) {
        if (operation.unanswered) throw new CommentSendError(operation, 'enqueue', reason)
      }
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
      const nextUsesBatch =
        !!transport.startBatch &&
        (!transport.formatBatchMessage || operation.commentBatch !== null) &&
        (transport.supportsBatches?.(operation.artifactId, options.nextTarget) ?? false)
      const nextBatchId = nextUsesBatch ? (transport.createBatchId?.() ?? null) : null
      const nextOp: CommentSendOperation = {
        opId: nextOpId(),
        usesBatch: nextUsesBatch,
=======
    }
    if (operation.enqueued === 'sent') return execute(operation)
    if (operation.unanswered && (changed || operation.batchStarted || transport.checkDelivery)) {
      throw new CommentSendError(operation, 'enqueue', operation.unanswered)
    }
    if (changed) {
      if (artifact && threads?.length) return send(artifact, threads, target, note, allThreads)
      const route = routeFor(operation.artifactId, target)
      const nextBatchId = route === 'legacy' ? null : (transport.createBatchId?.() ?? null)
      const nextOp: CommentSendOperation = {
        opId: nextOpId(),
        route,
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
        batchId: nextBatchId,
        artifactId: operation.artifactId,
        project: operation.project,
        target,
        note: operation.note,
        text: operation.text,
        commentBatch:
          nextBatchId && operation.commentBatch
            ? { ...operation.commentBatch, batchId: nextBatchId }
            : null,
        threadIds: [...operation.threadIds],
        sentComments: cloneSentComments(operation.sentComments),
        signature: operation.signature,
        batchStarted: false,
        enqueued: null,
      }
      return execute(nextOp)
    }
    return execute(operation)
  }

  return {
    createOperation,
    execute,
    send,
    retry,
    pendingSyncCount: () => pendingMarkSent.size,
  }
}
