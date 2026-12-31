// The messages clients sent with a `requestId`, so one whose answer was lost runs once however
// often it is sent again: over a dropped connection, and after this host restarts.

import path from 'node:path'
import type { SentThreadScope } from '@shared/artifact-comments'
import { JsonFile, type LogFn } from './storage'

/** A draft waits in its composer for days before it is sent again. */
export const SENDS_KEPT_MS = 7 * 24 * 60 * 60_000
export const SENDS_KEPT_MAX = 2_000

const SENDS_VERSION = 1
const ID_CHARS = 512

/** What a send answered that its repeat answers too: an id, or null for a send that has none. */
export type SendAnswer = string | null

/** Only kept until the accepted message's sent markers have been written. */
export interface PendingCommentBatch {
  id: string
  accountId: string | null
  batchId: string
  threadIds: string[]
  sentComments: SentThreadScope[]
  note?: string
}

export interface CommentDelivery {
  pending: PendingCommentBatch
  beforeQueue(): Promise<void>
}

interface SentRecord {
  /** What the send was to: a session, a Bot or a task. */
  scope: string
  id: string
  answer: SendAnswer
  at: number
  pendingBatch?: PendingCommentBatch
}

export interface SendsFile {
  version: 1
  sends: SentRecord[]
}

function isSentRecord(value: unknown): value is SentRecord {
  if (typeof value !== 'object' || value === null) return false
  const { scope, id, answer, at } = value as Record<string, unknown>
  return (
    typeof scope === 'string' &&
    typeof id === 'string' &&
    scope.length <= ID_CHARS &&
    id.length <= ID_CHARS &&
    (answer === null || typeof answer === 'string') &&
    typeof at === 'number' &&
    Number.isFinite(at)
  )
}

function validPendingBatch(value: unknown): value is PendingCommentBatch {
  if (typeof value !== 'object' || value === null) return false
  const { id, accountId, batchId, threadIds, sentComments, note } = value as PendingCommentBatch
  if (
    typeof id !== 'string' ||
    !id ||
    (accountId !== null && typeof accountId !== 'string') ||
    typeof batchId !== 'string' ||
    !batchId ||
    (note !== undefined && typeof note !== 'string') ||
    !Array.isArray(threadIds) ||
    !threadIds.length ||
    !Array.isArray(sentComments) ||
    sentComments.length !== threadIds.length
  ) {
    return false
  }
  // A missing scope would mark the whole thread as sent on replay.
  const remaining = new Set(threadIds)
  for (const scope of sentComments) {
    if (
      typeof scope?.threadId !== 'string' ||
      !scope.threadId ||
      !remaining.delete(scope.threadId) ||
      !Array.isArray(scope.comments)
    ) {
      return false
    }
    for (const ref of scope.comments) {
      if (
        !Number.isSafeInteger(ref?.n) ||
        ref.n < 0 ||
        (ref.createdAt !== undefined &&
          (!Number.isSafeInteger(ref.createdAt) || ref.createdAt < 0)) ||
        (ref.body !== undefined && typeof ref.body !== 'string')
      ) {
        return false
      }
    }
  }
  return remaining.size === 0
}

export function parseSendsFile(data: Record<string, unknown>): SendsFile | string {
  if (!Array.isArray(data.sends)) return 'sends is not a list'
  const sends = data.sends.filter(isSentRecord).map((record) => {
    if (record.pendingBatch === undefined || validPendingBatch(record.pendingBatch)) return record
    // The send was accepted even if its writeback was damaged.
    const receipt = { ...record }
    delete receipt.pendingBatch
    return receipt
  })
  return { version: 1, sends }
}

export function sendsFile(userDataPath: string, log: LogFn): JsonFile<SendsFile> {
  return new JsonFile<SendsFile>({
    file: path.join(userDataPath, 'state', 'sends.json'),
    version: SENDS_VERSION,
    migrations: {},
    parse: parseSendsFile,
    empty: () => ({ version: 1, sends: [] }),
    log,
    // After the 2 s the sessions wait for: a crash between must not leave a message known as sent
    // whose queue entry was lost.
    debounceMs: 3_000,
    compact: true,
  })
}

const keyOf = (scope: string, id: string): string => `${scope}\0${id}`

export class Sends {
  private readonly running = new Map<string, Promise<SendAnswer>>()
  /** The oldest first. */
  private readonly sent = new Map<string, SentRecord>()

  constructor(
    private readonly file: JsonFile<SendsFile> | null,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    if (!this.file) return
    for (const record of (await this.file.load()).sends) {
      this.sent.set(keyOf(record.scope, record.id), record)
    }
    this.prune()
  }

  async flush(): Promise<void> {
    await this.file?.flush()
  }

  /**
   * Runs `send` unless one with its id ran or runs, whose answer it then gets. A send that failed
   * is not kept: the next with its id runs.
   */
  async once(
    scope: string,
    id: string | undefined,
    send: () => Promise<SendAnswer>,
    pendingBatch?: PendingCommentBatch,
  ): Promise<SendAnswer> {
    if (id === undefined) return send()
    const key = keyOf(scope, id)
    this.prune()
    const before = this.sent.get(key)
    if (before) return before.answer
    const running = this.running.get(key)
    if (running) return running
    const run = send().then((answer) => {
      this.sent.set(key, {
        scope,
        id,
        answer,
        at: this.now(),
        ...(pendingBatch ? { pendingBatch } : {}),
      })
      this.prune()
      this.save()
      return answer
    })
    this.running.set(key, run)
    try {
      return await run
    } finally {
      this.running.delete(key)
    }
  }

  /**
   * `once` for a send that answers more than an id: a repeat's answer is made anew by `again`.
   * Where `kept` says that what the send made is gone, the repeat runs.
   */
  async onceFor<T>(
    scope: string,
    id: string | undefined,
    send: () => Promise<T>,
    again: (answer: SendAnswer) => T | Promise<T>,
    answerOf: (result: T) => SendAnswer = () => null,
    kept: (answer: SendAnswer) => boolean = () => true,
  ): Promise<T> {
    const before = id === undefined ? undefined : this.sent.get(keyOf(scope, id))
    if (before && !kept(before.answer)) this.sent.delete(keyOf(scope, id!))
    let made: { result: T } | undefined
    const answer = await this.once(scope, id, async () => {
      made = { result: await send() }
      return answerOf(made.result)
    })
    return made ? made.result : again(answer)
  }

  /** `once` for a send whose answer, a small plain value, its repeat gets as it was. */
  onceSame<T>(scope: string, id: string | undefined, send: () => Promise<T>): Promise<T> {
    const again = (answer: SendAnswer): T => JSON.parse(answer!) as T
    return this.onceFor(scope, id, send, again, (result) => JSON.stringify(result))
  }

  /** `once` for a send that answers nothing. */
  async onceVoid(
    scope: string,
    id: string | undefined,
    send: () => Promise<unknown>,
  ): Promise<void> {
    await this.once(scope, id, async () => {
      await send()
      return null
    })
  }

  storedReceipt(scope: string, id: string): Readonly<SentRecord> | undefined {
    this.prune()
    return this.sent.get(keyOf(scope, id))
  }

  pendingCommentRequests(
    session: string,
    id: string,
    threadId: string,
    running: ReadonlySet<string>,
  ): string[] {
    const requests: string[] = []
    for (const record of this.sent.values()) {
      const batch = record.pendingBatch
      if (
        record.scope === session &&
        batch?.id === id &&
        running.has(batch.batchId) &&
        batch.threadIds.includes(threadId)
      ) {
        requests.push(record.id)
      }
    }
    return requests
  }

  batchRecorded(scope: string, id: string): void {
    const record = this.sent.get(keyOf(scope, id))
    if (!record?.pendingBatch) return
    delete record.pendingBatch
    this.save()
  }

  /** Whether the send ran, once one that runs now is through. */
  async ran(scope: string, id: string): Promise<boolean> {
    const key = keyOf(scope, id)
    this.prune()
    if (this.sent.has(key)) return true
    const running = this.running.get(key)
    return running
      ? running.then(
          () => true,
          () => false,
        )
      : false
  }

  /** Looks up an acknowledgement without ever starting or replaying the send. */
  async receipt(scope: string, id: string): Promise<SendAnswer | undefined> {
    this.prune()
    const key = keyOf(scope, id)
    const sent = this.sent.get(key)
    return sent ? sent.answer : this.running.get(key)
  }

  /**
   * Bounded status check for `sessions.checkSend`: settles quickly with `{ sent: false, pending: true }`
   * when an in-flight send stays wedged past `waitMs` instead of hanging until the RPC timeout.
   */
  async check(
    scope: string,
    id: string,
    waitMs = 2_000,
  ): Promise<{ sent: boolean; pending?: true }> {
    const key = keyOf(scope, id)
    this.prune()
    if (this.sent.has(key)) return { sent: true }
    const running = this.running.get(key)
    if (!running) return { sent: false }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        running.then(
          () => ({ sent: true }),
          () => ({ sent: false }),
        ),
        new Promise<{ sent: false; pending: true }>((resolve) => {
          timer = setTimeout(() => resolve({ sent: false, pending: true }), waitMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** What the sends were to is gone. */
  forget(scope: string): void {
    let changed = false
    for (const [key, record] of this.sent) {
      if (record.scope === scope) changed = this.sent.delete(key) || changed
    }
    if (changed) this.save()
  }

  private prune(): void {
    const oldest = this.now() - SENDS_KEPT_MS
    for (const [key, record] of this.sent) {
      if (record.at >= oldest && this.sent.size <= SENDS_KEPT_MAX) break
      this.sent.delete(key)
    }
  }

  private save(): void {
    this.file?.save({ version: 1, sends: [...this.sent.values()] })
  }
}
