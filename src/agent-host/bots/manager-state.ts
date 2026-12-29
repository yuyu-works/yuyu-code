// What the Bot manager keeps in memory, and maps and writes that save themselves.

import type { AgentId } from '@shared/agents'
import type { BotRequest, BotWorkPermissionAnswer } from '@shared/bots'
import type { ErrorTemplate, MessageTemplate } from '@shared/message-templates'
import type { FromDevice, FromSession, SessionInterrupted, StopReason } from '@shared/thread'
import type { TurnOrigin } from '../turn-origin'
import { requestTimes } from './request-times'
import type { BotMainTurnSlot } from './storage'
import type { WebhookWaitingCall } from './webhook-sessions'
import type { TrackedWorkPermission } from './work-permissions'

export interface HeldWorkAnswer {
  tracked: TrackedWorkPermission
  answer: BotWorkPermissionAnswer
  device?: FromDevice
}

/**
 * Coalesces concurrent/in-flight atomic ledger writes so N rapid mutations share at most one
 * in-flight write and one trailing write instead of queueing N full-ledger serializations.
 */
export class CoalescedWriter {
  private running = false
  private scheduled = false
  private current: Promise<void> = Promise.resolve()
  private pending: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: unknown) => void
  } | null = null

  constructor(private readonly write: () => Promise<void>) {}

  /** Latest promise that settles once currently queued writes have completed. */
  get settled(): Promise<void> {
    return this.pending ? this.pending.promise : this.current
  }

  /** Whether any write is scheduled, queued, or currently running. */
  get hasPending(): boolean {
    return this.pending !== null || this.running || this.scheduled
  }

  /**
   * Queues a coalesced write: calls arriving in the same microtask or while a write is in flight
   * share a single trailing write and resolve only once a write containing their state completes.
   */
  request(): Promise<void> {
    if (!this.pending) {
      let resolve!: () => void
      let reject!: (error: unknown) => void
      const promise = new Promise<void>((res, rej) => {
        resolve = res
        reject = rej
      })
      promise.catch(() => {})
      this.pending = { promise, resolve, reject }
    }
    const promise = this.pending.promise
    if (!this.running && !this.scheduled) {
      this.scheduled = true
      queueMicrotask(() => {
        this.scheduled = false
        void this.pump()
      })
    }
    return promise
  }

  /** Waits until every queued and in-flight write has finished. */
  async drain(): Promise<void> {
    while (this.pending || this.running || this.scheduled) {
      const wait = this.pending?.promise ?? this.current
      await wait.catch(() => {})
      if (this.scheduled) await Promise.resolve()
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.pending) {
        const batch = this.pending
        this.pending = null
        const run = (async () => {
          try {
            await this.write()
            batch.resolve()
          } catch (error) {
            batch.reject(error)
          }
        })()
        this.current = run
        await run
      }
    } finally {
      this.running = false
    }
  }
}

/** 派发或返工自动更新对话标题时的回滚令牌与原标题快照。 */
export interface BotChatTitleRollback {
  botId: string
  chatId: string
  sessionId: string | null
  previousTitle: string
  previousPlaceholder: boolean
  appliedTitle: string
  token: symbol
}

/** Boundary recorded when rearming a non-running request so stale prior-turn updates are ignored. */
export interface BotRequestReworkBoundary {
  rearmedAt: number
  priorTurnEndedAt: number | null
  priorTurnId?: string
  remote?: boolean
  /** A new remote resume seen while this rearm was pending. */
  resumedAt?: number
}

/** Where the session of work stands, as the session itself or its computer tells. */
export interface WorkSessionUpdate {
  /** A probe confirmed that this pending prompt did not reach the session. */
  missingResume?: string
  resumedAt?: number
  agentId?: AgentId
  status: string
  permissionCount: number
  directPermissionCount?: number
  error?: string | null
  branch?: string | null
  archivedAt?: number | null
  workPending?: boolean
  lastTurnEndedAt?: number | null
  lastTurnId?: string
  lastTurnReason?: StopReason | 'failed' | 'limit' | null
  lastTurnContinuesAt?: number | null
  interrupted?: SessionInterrupted | null
  received?: TurnOrigin
}

export function wakeBoundary(
  request: BotRequest,
  wake: { wokeAt: number; priorTurnEndedAt: number | null },
): BotRequestReworkBoundary {
  return {
    rearmedAt: wake.wokeAt,
    priorTurnEndedAt: wake.priorTurnEndedAt,
    priorTurnId: requestTimes(request)?.lastTurnId,
    remote: request.targetHostId !== null,
  }
}

/** A remote resume is an increasing marker, even when the actual turn clock goes back. */
export function completedAfterBoundary(
  boundary: BotRequestReworkBoundary,
  update: Pick<WorkSessionUpdate, 'resumedAt' | 'lastTurnEndedAt' | 'lastTurnId'>,
): boolean {
  const { lastTurnEndedAt: ended, resumedAt } = update
  if (typeof ended !== 'number') return false
  const { priorTurnEndedAt: prior } = boundary
  if (
    boundary.resumedAt !== undefined &&
    resumedAt !== undefined &&
    resumedAt !== boundary.resumedAt
  )
    return false
  if (boundary.priorTurnId && update.lastTurnId) return update.lastTurnId !== boundary.priorTurnId
  if (!boundary.remote) return ended >= boundary.rearmedAt && (prior === null || ended > prior)
  if (boundary.resumedAt !== undefined && resumedAt !== undefined) {
    // A queued message can advance the marker before the session drops its previous result.
    return prior === null ? ended >= resumedAt : ended !== prior
  }
  return prior === null || ended > prior
}

/** Sets work error text and its localized error template, clearing stale errorCause on reset. */
export function setWorkErrorTemplate(
  request: BotRequest,
  error: string | null,
  errorCode?: ErrorTemplate['errorCode'],
  errorParams?: ErrorTemplate['errorParams'],
): void {
  request.error = error
  request.errorCode = errorCode
  request.errorParams = errorParams
  if (error === null) delete request.errorCause
}

/** What a job waits on the user for, with the template of a title Kettu wrote. */
export interface WaitingTitle {
  title: string
  titleTemplate?: MessageTemplate
}

export function setWaitingTitle(request: BotRequest, waiting: WaitingTitle | null): void {
  request.waitingTitle = waiting?.title ?? null
  request.waitingTitleTemplate = waiting?.titleTemplate
}

/** 显式返工重新武装前的任务字段快照，用于失败回滚与并发防覆盖。 */
export interface BotRequestReworkSnapshot extends ErrorTemplate {
  token: symbol
  status: BotRequest['status']
  endedAt: BotRequest['endedAt']
  summary: BotRequest['summary']
  error: BotRequest['error']
  failureSeen: BotRequest['failureSeen']
  archivedAt: BotRequest['archivedAt']
  updatedAt: BotRequest['updatedAt']
  delivery: BotRequest['delivery']
  interruptions: BotRequest['interruptions']
  cutAt: BotRequest['cutAt']
  continuesAt: BotRequest['continuesAt']
  reconnectedAt: BotRequest['reconnectedAt']
  releasedAt: BotRequest['releasedAt']
  waitingUserSince: BotRequest['waitingUserSince']
  askedAt: BotRequest['askedAt']
  waitingTitle: BotRequest['waitingTitle']
  escalatedEntryId: BotRequest['escalatedEntryId']
  escalatedSessionId: BotRequest['escalatedSessionId']
  reportPolicy: BotRequest['source']['reportPolicy']
  hadFolderReported: boolean
  hadPendingReport: boolean
  hadSuppressedDelivery: boolean
  previousRework: BotRequestReworkBoundary | undefined
  heldAnswer: Map<string, HeldWorkAnswer> | undefined
  rearmedUpdatedAt: number
  rearmedDelivery: BotRequest['delivery']
}

/** Mark the request running before the send so even an immediate result can settle it. */
export function beginRework(
  request: BotRequest,
  running: boolean,
  clearArchived: boolean,
  saved: Pick<
    BotRequestReworkSnapshot,
    | 'token'
    | 'hadFolderReported'
    | 'hadPendingReport'
    | 'hadSuppressedDelivery'
    | 'previousRework'
    | 'heldAnswer'
  >,
): BotRequestReworkSnapshot {
  const snapshot: BotRequestReworkSnapshot = {
    ...saved,
    status: request.status,
    endedAt: request.endedAt,
    summary: request.summary,
    error: request.error,
    errorCode: request.errorCode,
    errorParams: request.errorParams,
    failureSeen: request.failureSeen,
    archivedAt: request.archivedAt,
    updatedAt: request.updatedAt,
    delivery: request.delivery,
    interruptions: request.interruptions,
    cutAt: request.cutAt,
    continuesAt: request.continuesAt,
    reconnectedAt: request.reconnectedAt,
    releasedAt: request.releasedAt,
    waitingUserSince: request.waitingUserSince,
    askedAt: request.askedAt,
    waitingTitle: request.waitingTitle,
    escalatedEntryId: request.escalatedEntryId,
    escalatedSessionId: request.escalatedSessionId,
    reportPolicy: request.source.reportPolicy,
    rearmedUpdatedAt: 0,
    rearmedDelivery: undefined,
  }

  request.status = 'running'
  request.endedAt = null
  delete request.interruptions
  if (!running) request.summary = null
  setWorkErrorTemplate(request, null)
  if (clearArchived) request.archivedAt = null
  delete request.cutAt
  delete request.continuesAt
  delete request.reconnectedAt
  delete request.releasedAt
  delete request.waitingUserSince
  delete request.askedAt
  if (request.waitingTitle !== undefined) request.waitingTitle = null
  if (request.escalatedEntryId !== undefined) request.escalatedEntryId = null
  if (request.escalatedSessionId !== undefined) request.escalatedSessionId = null
  return snapshot
}

export interface WorkSendOptions {
  from?: FromSession
  now?: boolean
  webhookSend?: WebhookWaitingCall['send']
  checkSender?: () => void
  /** Undo only fields this send still owns, before saving or showing the result. */
  undoSend?: (restored: boolean, snapshot: BotRequestReworkSnapshot) => void
}

export type MainTurnSlot = BotMainTurnSlot

/** Per-request runtime tracking for post-reply/delivery stall notices and inactivity timeouts. */
export interface WorkStallMonitor {
  requestId: string
  sessionId: string
  /** Last observed substantive output, tool, or delivery activity timestamp (ms). */
  lastActivityAt: number
  /** Monotonic counter incremented on real output/tool/delivery activity to avoid streaming timer churn. */
  activityEpoch: number
  /** Entry id of the latest user entry bounding the active segment, when known from live thread. */
  segmentEntryId: string | null
  /** Timestamp when `report_delivery` was called during the current turn segment, or null. */
  deliveryReportedAt: number | null
  /** Whether timers were paused while a foreground tool, approval, subagent, or child work ran. */
  paused: boolean
  /** Whether a non-destructive stall notice was already sent for the current quiet episode. */
  stallNoticed: boolean
  /** Lazy timer for the post-reply/post-delivery non-destructive stall notice. */
  noticeTimer: ReturnType<typeof setTimeout> | null
  /** Wall-clock ms when `noticeTimer` is scheduled to fire. */
  noticeDueAt: number
  /** Threshold (ms) used to arm `noticeTimer`. */
  noticeThresholdMs: number
  /** Lazy timer for the Bot's `inactivityLimitMinutes` guardrail. */
  inactivityTimer: ReturnType<typeof setTimeout> | null
  /** Wall-clock ms when `inactivityTimer` is scheduled to fire. */
  inactivityDueAt: number
  /** Configured limit (ms) used to arm `inactivityTimer`. */
  inactivityLimitMs: number
}

/** A map that says when it changes, for state kept across a restart. */
export class WatchedMap<K, V> extends Map<K, V> {
  constructor(private readonly changed: () => void) {
    super()
  }
  override set(key: K, value: V): this {
    super.set(key, value)
    this.changed()
    return this
  }
  override delete(key: K): boolean {
    const had = super.delete(key)
    if (had) this.changed()
    return had
  }
  override clear(): void {
    const had = this.size > 0
    super.clear()
    if (had) this.changed()
  }
}

export class WatchedSet<T> extends Set<T> {
  constructor(private readonly changed: () => void) {
    super()
  }
  override add(value: T): this {
    const had = this.has(value)
    super.add(value)
    if (!had) this.changed()
    return this
  }
  override delete(value: T): boolean {
    const had = super.delete(value)
    if (had) this.changed()
    return had
  }
  override clear(): void {
    const had = this.size > 0
    super.clear()
    if (had) this.changed()
  }
}
