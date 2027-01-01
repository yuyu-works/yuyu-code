import { isDeepStrictEqual } from 'node:util'
import type { Project } from '@shared/agent-host'
import { shouldAutoArchiveFinishedBotWork } from '@shared/session-auto-archive'
import {
  BOT_TERMINAL_STATUSES,
  isBotRequestWaitingLimit,
  type Bot,
  type BotRemoteAnswer,
  type BotRemoteCall,
  type BotRequest,
  type BotView,
  type BotWorkSessionState,
} from '@shared/bots'
import {
  botDeliveryCanAct,
  botDeliveryInto,
  botDeliveryMerged,
  botDeliveryWaits,
  isBotDeliveryPendingDecision,
  type BotDelivery,
  type BotDeliveryAction,
} from '@shared/bot-delivery'
import type { WorktreeInspection } from '@shared/git'
import { normalizeWorktreeBaseBranch } from '@shared/branch-name'
import { HostError, isHostError, notFound } from '../errors'
import { samePath } from '../paths'
import {
  deliveryActionText,
  deliveryAfterAction,
  deliveryChangesTarget,
  deliveryCleaned,
  DeliveryGoesOnError,
  deliveryMerged,
  isMissingWorktreeOrRepoError,
} from './delivery'
import type { RequestLedger } from './request-ledger'
import { assertNotReplaced } from './replaced-work'
import { HeldCleanups } from './held-cleanups'
import type {
  WatchedMap,
  BotRequestReworkBoundary,
  BotRequestReworkSnapshot,
} from './manager-state'
import type { BotManagerDeps } from './manager-deps'
import {
  DELIVERY_WATCH_MS,
  FINISHED_WORK_DELAY_MS,
  LEFT_WORK_RETRY_MS,
  UNDELIVERED_KEEP_MS,
} from './manager-timings'
import { fetchRepositoriesOnce } from './delivery-fetch'
import { DELIVERY_CLEANUP_MAX_RETRIES, isPermanentDeliveryCleanupError } from './delivery-cleanup'
import {
  DeliveryRecheckScheduler,
  deliveryProjectKey,
  deliveryRecheckFingerprint,
  type DeliveryCleanupFailureState,
  type StoredDeliveryRecheckEntry,
} from './delivery-recheck'
import { buildBotWorkAutoArchiveSummary } from './work-auto-archive-summary'
import { plannedLimitContinueAt } from './work-state'

export interface RemoveWorkOptions {
  explain?: boolean
  fresh?: boolean
  turnEndedAt?: number
  onUnread?: () => void
  onRemoteFailure?: (answer: Extract<BotRemoteAnswer, { ok: false }>) => void
  expected?: WorktreeInspection
}

/** What it needs of the Bot manager. */
export interface DeliveryActionsHost {
  readonly deps: BotManagerDeps
  readonly bots: Map<string, Bot>
  readonly requests: RequestLedger
  readonly pendingReports: WatchedMap<string, BotRequest[]>
  disposed(): boolean
  workUnread(): boolean
  readonly pendingRework: Map<string, BotRequestReworkBoundary>
  readonly wakeBoundaries: Map<string, { wokeAt: number; priorTurnEndedAt: number | null }>
  readonly deliveryCleaning: Set<string>
  readonly finishingRequests: ReadonlyMap<string, symbol>
  readonly reportingRequests: Map<string, number>
  readonly autoArchivingWork: Set<string>
  readonly cleanedUndeliveredWorktrees: Set<string>
  readonly deliveryCleanupFailures: Map<string, DeliveryCleanupFailureState>
  readonly deliveryRechecks?: Map<string, boolean>
  readonly lastWorkTurnEndedAt?: Map<string, number>
  /** Whether a webhook's or a channel's next message goes on in this work's session. */
  goesOn(request: BotRequest): boolean
  isSessionUnreadable?(request: BotRequest): boolean
  now(): number
  load(): Promise<void>
  refreshReleaseForRequest(bot: Bot | undefined, request: BotRequest): void
  findLatestRequestForSession(
    targetHostId: string | null,
    sessionId: string,
  ): BotRequest | undefined
  emitBotChanged(bot: Bot, options?: { refreshRole?: boolean }): Promise<BotView>
  emitRequest(request: BotRequest): void
  persistRequests(): Promise<void>
  callRemote(call: BotRemoteCall): Promise<BotRemoteAnswer>
  isStoppingSession(hostId: string | null, sessionId: string): boolean
  sendDeliveryAction(
    requestId: string,
    text: string,
    undoDelivery: (snapshot?: BotRequestReworkSnapshot) => boolean,
  ): Promise<void>
  syncDeliveryCard(bot: Bot, request: BotRequest): void
  requestHasWorktree(request: BotRequest): boolean
  removeWorkWorktree(
    request: BotRequest,
    why: 'merged' | 'discarded',
    options?: RemoveWorkOptions,
  ): Promise<'removed' | 'merged_kept' | 'kept' | 'gone'>
  readWorkStateProbe?(
    request: BotRequest,
    options?: { applied?: true },
  ): Promise<
    | { kind: 'found'; state: BotWorkSessionState }
    | { kind: 'damaged' }
    | { kind: 'missing' }
    | { kind: 'offline'; message: string }
    | { kind: 'failed'; message: string }
    | { kind: 'unavailable' }
  >
  recheckProjectDeliveries(
    projectPath: string,
    targetHostId: string | null,
    excludeRequestId?: string,
  ): Promise<void>
  syncRemoteDelivery(request: BotRequest): Promise<void>
  hasOpenChildWork(request: BotRequest): boolean
  saveRuntimeSoon(): void
}

/** Whether a work session runs, waits for an answer or a background task, or is pinned. */
export function isWorkStateInUse(state: BotWorkSessionState): boolean {
  return (
    plannedLimitContinueAt(state) !== null ||
    state.pinnedAt != null ||
    state.permissionCount > 0 ||
    state.workPending === true ||
    state.interrupted != null ||
    state.status === 'starting' ||
    state.status === 'running' ||
    state.status === 'awaiting_permission'
  )
}

/** What becomes of a finished work's folder: merging, keeping and cleaning up. */
export class DeliveryActions {
  private deliverySweepInFlight = false
  private readonly leftWorkRetryAt = new Map<string, number>()
  private deliveriesSweptAt = 0
  private readonly localProjectRechecks = new Map<string, boolean>()
  private readonly inFlightCleanups = new Map<string, Promise<void>>()

  /** Per-request backoff, project coalescing, and restart staggering for delivery checks. */
  readonly rechecks: DeliveryRecheckScheduler

  /** Undelivered work whose worktree was in use when it was to be cleaned up. */
  readonly heldCleanups: HeldCleanups

  constructor(private readonly host: DeliveryActionsHost) {
    this.rechecks = new DeliveryRecheckScheduler({
      failures: host.deliveryCleanupFailures,
      now: () => host.now(),
      changed: () => host.saveRuntimeSoon(),
    })
    this.heldCleanups = new HeldCleanups({
      requests: host.requests,
      now: () => host.now(),
      disposed: () => host.disposed(),
      log: (message) => host.deps.log('info', message),
      inUse: (request) => this.workSessionInUse(request),
      cleanUp: async (request) => {
        await this.cleanUpUndelivered(request, 'hold-ended')
      },
      changed: () => host.saveRuntimeSoon(),
    })
  }

  /** Clears transient retry tracking on manager disposal (after runtime snapshot is captured). */
  clearRetryState(): void {
    this.leftWorkRetryAt.clear()
    this.rechecks.clearTransient()
    this.localProjectRechecks.clear()
    this.inFlightCleanups.clear()
  }

  /** Resets backoff for a request whose work or delivery just changed. */
  resetRequest(requestId: string): void {
    this.rechecks.reset(requestId)
  }

  /** Drops all delivery recheck and retry tracking for a deleted or removed-Bot request. */
  forgetRequest(requestId: string): void {
    this.rechecks.forget(requestId)
    this.leftWorkRetryAt.delete(requestId)
    this.heldCleanups.drop(requestId)
  }

  snapshotRechecks(): Record<string, StoredDeliveryRecheckEntry> {
    return this.rechecks.snapshot()
  }

  restoreRechecks(saved?: Readonly<Record<string, StoredDeliveryRecheckEntry>>): void {
    const candidates: { request: BotRequest; fingerprint: string }[] = []
    for (const request of this.host.requests.values()) {
      const delivered =
        request.delivery !== undefined &&
        request.delivery.cleanedAt === undefined &&
        this.host.requestHasWorktree(request) &&
        BOT_TERMINAL_STATUSES.has(request.status)
      if (!delivered && !this.isRecheckableUndeliveredWork(request)) continue
      const savedEntry = saved?.[request.id]
      candidates.push({
        request,
        fingerprint: this.fingerprintOf(request, savedEntry?.wasHeld === true),
      })
    }
    this.rechecks.restore(saved ?? {}, candidates, this.host.now())
  }

  private fingerprintOf(request: BotRequest, held: boolean): string {
    const here = request.targetHostId === null && request.sessionId !== null
    const state = here ? this.host.deps.sessions.workState?.(request.sessionId!) : null
    const lastTurnEndedAt =
      (here ? state?.lastTurnEndedAt : null) ??
      this.host.lastWorkTurnEndedAt?.get(request.id) ??
      null
    const localWorktreeState = here
      ? (this.host.deps.sessions.worktreeState?.(request.sessionId!) ?? null)
      : null
    const localSessionMark = here
      ? [
          state?.pinnedAt ?? '',
          state?.archivedAt ?? '',
          state?.restoredAt ?? '',
          state?.status ?? '',
          state?.permissionCount ?? '',
          state?.workPending ? 1 : 0,
          state?.interrupted != null ? 1 : 0,
          this.workSessionCleanupHold(request) ?? '',
        ].join('|')
      : null
    return deliveryRecheckFingerprint(request, {
      lastTurnEndedAt,
      localWorktreeState,
      localSessionMark,
      held,
    })
  }

  private async canCheckRequest(request: BotRequest, now: number): Promise<boolean> {
    if (this.host.disposed() || this.host.requests.get(request.id) !== request) return false
    if (request.targetHostId === null && this.rechecks.wasHeld(request.id)) {
      const held = (await this.deliveredWorkHold(request)) !== null
      if (this.host.disposed() || this.host.requests.get(request.id) !== request) return false
      return this.rechecks.canAttempt(request.id, this.fingerprintOf(request, held), now)
    }
    return this.rechecks.canAttempt(request.id, this.fingerprintOf(request, false), now)
  }

  /** Whether a local work session is there but the record of its worktree did not read. */
  private isWorktreeUnread({ targetHostId, sessionId }: BotRequest): boolean {
    if (targetHostId !== null || !sessionId) return false
    const { sessions } = this.host.deps
    return sessions.worktreeState?.(sessionId) === null && sessions.workState?.(sessionId) != null
  }

  /** Read-only check for whether a local worktree is cleanly merged without attempting removal. */
  private async inspectWorkWorktreeMerged(request: BotRequest): Promise<boolean> {
    if (
      !request.sessionId ||
      request.targetHostId !== null ||
      !this.host.requestHasWorktree(request)
    ) {
      return false
    }
    return (
      (await this.host.deps.sessions
        .isBotWorktreeMerged?.(request.sessionId, botDeliveryInto(request.delivery))
        .catch(() => false)) ?? false
    )
  }

  /** Converges a delivery card to merged or cleaned state, syncing storage and chats. */
  private async convergeDeliveryMerged(
    requestId: string,
    outcome: 'removed' | 'merged_kept' | 'gone',
  ): Promise<boolean> {
    const latest = this.host.requests.get(requestId)
    if (
      !latest?.delivery ||
      latest.delivery.cleanedAt !== undefined ||
      latest.delivery.choice === 'discard'
    ) {
      return false
    }
    if (outcome === 'merged_kept') {
      if (botDeliveryMerged(latest.delivery)) return false
      latest.delivery = deliveryMerged(latest.delivery)
    } else {
      latest.delivery = deliveryCleaned(latest.delivery, this.host.now(), outcome === 'removed')
    }
    await this.settleDelivery(latest)
    return true
  }

  /** Stores a delivery that changed and shows it everywhere. */
  private async settleDelivery(request: BotRequest): Promise<void> {
    request.updatedAt = Math.max(request.updatedAt, this.host.now())
    await this.host.persistRequests()
    await this.host.syncRemoteDelivery(request)
    const bot = this.host.bots.get(request.botId)
    if (bot) this.host.syncDeliveryCard(bot, request)
    this.host.emitRequest(request)
    if (bot) await this.host.emitBotChanged(bot)
  }

  /** Shows a delivery as it is now, for a client that acted on an older state. */
  private showDelivery(bot: Bot, request: BotRequest): void {
    this.host.syncDeliveryCard(bot, request)
    this.host.emitRequest(request)
  }

  /**
   * Refuses what the user picked on the card of a change its session already went on with. A
   * discard is also refused while the session works; for work on another computer that is what is
   * known here, and that computer checks again.
   */
  private assertDecides(
    bot: Bot,
    request: BotRequest,
    delivery: BotDelivery,
    action: BotDeliveryAction,
  ): void {
    const reworked =
      (delivery.passedAt !== undefined && delivery.passedInChat !== true) ||
      delivery.triaging === true
    const running =
      action === 'discard' &&
      (this.host.pendingRework.has(request.id) ||
        (delivery.passedInChat &&
          delivery.stoppedAt === undefined &&
          delivery.steps.some((step) => step.state === 'running')) ||
        (request.targetHostId !== null && !BOT_TERMINAL_STATUSES.has(request.status)))
    if (!reworked && !running) return
    this.showDelivery(bot, request)
    throw new DeliveryGoesOnError(running ? 'running' : 'reworked')
  }

  /**
   * The user's answer on a delivery card: hold the merge or let it go on, or, for a change its role
   * file says nothing about, discard it, push it with a pull request or merge it.
   */
  async deliveryAction(
    requestId: string,
    action: BotDeliveryAction,
    expected?: WorktreeInspection,
    note?: string,
  ): Promise<BotRequest> {
    await this.host.load()
    this.rechecks.reset(requestId)
    const request = this.host.requests.get(requestId)
    if (!request) throw notFound(`Bot request ${requestId} not found`)
    const delivery = request.delivery
    if (!delivery) throw new HostError('conflict', 'This work has no change to deliver.')
    if (!this.host.requestHasWorktree(request)) {
      throw new HostError(
        'conflict',
        'This work does not change code in a worktree of its own, so it has nothing to deliver.',
      )
    }
    if (this.isWorktreeUnread(request)) {
      throw new HostError('conflict', 'The worktree of this work could not be read, so it stays.')
    }
    const bot = this.host.bots.get(request.botId)
    if (!bot) throw notFound(`Bot ${request.botId} not found`)
    if (action === 'discard') {
      if (delivery.cleanedAt !== undefined) {
        this.host.syncDeliveryCard(bot, request)
        this.host.emitRequest(request)
        return this.host.requests.get(request.id) ?? request
      }
      if (botDeliveryMerged(delivery)) {
        throw new HostError('conflict', 'This change was already merged or discarded.')
      }
      this.assertDecides(bot, request, delivery, action)
      let result: 'removed' | 'merged_kept' | 'kept' | 'gone'
      try {
        result = await this.host.removeWorkWorktree(
          request,
          'discarded',
          expected ? { expected } : {},
        )
      } catch (error) {
        if (error instanceof DeliveryGoesOnError) {
          this.showDelivery(bot, request)
          throw error
        }
        // It changed since the user looked, so they look again.
        if (expected && isHostError(error) && error.code === 'conflict') throw error
        if (isMissingWorktreeOrRepoError(error)) {
          this.host.deps.log(
            'warn',
            `Worktree for ${request.id} is already missing during discard; clearing delivery card state: ${error instanceof Error ? error.message : String(error)}`,
          )
          result = 'gone'
        } else {
          this.host.deps.log(
            'warn',
            `Could not remove worktree for ${request.id} during discard; clearing delivery card state with worktree kept: ${error instanceof Error ? error.message : String(error)}`,
          )
          result = 'kept'
        }
      }
      const discarded = deliveryAfterAction(delivery, 'discard')
      request.delivery =
        result === 'kept' || result === 'merged_kept'
          ? discarded
          : { ...discarded, cleanedAt: this.host.now() }
      await this.host.syncRemoteDelivery(request)
    } else {
      assertNotReplaced(request)
      if (delivery.cleanedAt !== undefined || delivery.choice === 'discard') {
        throw new HostError('conflict', 'This change was already merged or discarded.')
      }
      const choosing = action === 'push_pr' || action === 'merge'
      if (choosing) this.assertDecides(bot, request, delivery, action)
      if (choosing && !botDeliveryCanAct(delivery)) {
        throw new HostError('conflict', 'This change already has a way to be delivered.')
      }
      const fallbackBase = normalizeWorktreeBaseBranch(request.worktreeBase ?? request.baseBranch)
      const effectiveBase = normalizeWorktreeBaseBranch(delivery.base) ?? fallbackBase
      const baseAwareDelivery =
        effectiveBase !== delivery.base ? { ...delivery, base: effectiveBase } : delivery
      // The cleanup probe also accepts a merge into the last reported target.
      if (
        action === 'merge' &&
        request.worktree &&
        request.sessionId &&
        !deliveryChangesTarget(baseAwareDelivery)
      ) {
        const { branch, sessionId } = request
        const { reportedAt } = delivery
        // A different device can replace the delivery during either fetch or inspection.
        const assertCurrent = () => {
          const current = this.host.requests.get(request.id)
          if (
            current !== request ||
            current.sessionId !== sessionId ||
            current.branch !== branch ||
            !current.delivery ||
            current.delivery.reportedAt !== reportedAt ||
            !isDeepStrictEqual(current.delivery.steps, delivery.steps) ||
            current.delivery.base !== delivery.base ||
            current.delivery.choice !== delivery.choice ||
            current.delivery.held !== delivery.held ||
            !botDeliveryCanAct(current.delivery)
          ) {
            if (current) this.showDelivery(bot, current)
            throw new HostError('conflict', 'This delivery changed while checking the merge.')
          }
        }
        if (request.targetHostId === null && this.host.deps.fetchProject) {
          await this.fetchProjectOnce(request, new Set(), undefined, { fresh: true })
          assertCurrent()
        }
        const held = this.workSessionCleanupHold(request)
        const precheck: 'removed' | 'merged_kept' | 'kept' | 'gone' =
          held !== null
            ? (await this.inspectWorkWorktreeMerged(request))
              ? 'merged_kept'
              : 'kept'
            : await this.host
                .removeWorkWorktree(request, 'merged', { fresh: true })
                .catch(() => 'kept' as const)
        assertCurrent()
        if (precheck === 'removed' || precheck === 'merged_kept' || precheck === 'gone') {
          await this.convergeDeliveryMerged(request.id, precheck)
          if (request.projectPath) {
            void this.host.recheckProjectDeliveries(
              request.projectPath,
              request.targetHostId,
              request.id,
            )
          }
          if (precheck === 'removed' || precheck === 'gone') {
            const latest = this.host.requests.get(request.id)
            if (latest && this.canAutoArchiveFinishedWork(latest)) {
              await this.maybeAutoArchiveFinishedWork(latest)
            }
          }
          return this.host.requests.get(request.id) ?? request
        }
      }
      assertNotReplaced(request)
      const next = deliveryAfterAction(baseAwareDelivery, action)
      const text = deliveryActionText(action, next, note)
      request.delivery = next
      // The session there answers its next report with what the user chose here.
      await this.host.syncRemoteDelivery(request)
      if (text) {
        // Undo the choice before a visible send rollback is saved and shown.
        const undoDelivery = (snapshot?: BotRequestReworkSnapshot) => {
          if (this.host.requests.get(request.id) !== request) return false
          // Rearm may have marked this choice passed, making a copy that cancellation kept.
          const copied =
            snapshot?.delivery === next && request.delivery === snapshot.rearmedDelivery
          if (request.delivery !== next && !copied) return false
          request.delivery = delivery
          return true
        }
        try {
          await this.host.sendDeliveryAction(request.id, text, undoDelivery)
        } catch (error) {
          // Cancellation can keep its result while still carrying this failed choice.
          if (undoDelivery()) await this.settleDelivery(request)
          throw error
        }
      }
    }
    request.updatedAt = Math.max(request.updatedAt, this.host.now())
    await this.host.persistRequests()
    this.host.syncDeliveryCard(bot, request)
    this.host.emitRequest(request)
    await this.host.emitBotChanged(this.host.bots.get(bot.id) ?? bot)
    if (action === 'discard' && request.delivery?.cleanedAt !== undefined) {
      const latest = this.host.requests.get(request.id)
      if (latest && this.canAutoArchiveFinishedWork(latest)) {
        await this.maybeAutoArchiveFinishedWork(latest)
      }
    }
    return this.host.requests.get(request.id) ?? request
  }

  /** 检查本地工作会话是否仍被后台任务、定时唤醒或活跃运行持有，持有期间禁止自动清理工作树。 */
  private workSessionCleanupHold(request: BotRequest): string | null {
    if (isBotRequestWaitingLimit(request)) return 'limit-continue'
    if (!request.sessionId || request.targetHostId !== null) return null
    const held = this.host.deps.sessions.sessionHoldReason?.(request.sessionId) ?? null
    if (held !== null) return held
    if (this.host.deps.sessions.isSessionRunning(request.sessionId)) return 'running'
    if (this.host.deps.sessions.isSessionWaiting?.(request.sessionId)) return 'waiting'
    const state = this.host.deps.sessions.workState?.(request.sessionId)
    if (state?.workPending === true) return 'workPending'
    if (plannedLimitContinueAt(state) !== null) return 'limit-continue'
    return null
  }

  /**
   * As `workSessionCleanupHold`, for a later try: by then the user may run something in the
   * worktree, or a restart may have cut off work the user is still to decide on.
   */
  private workSessionInUse(request: BotRequest): string | null {
    const held = this.workSessionCleanupHold(request)
    if (held !== null || !request.sessionId || request.targetHostId !== null) return held
    const { sessions } = this.host.deps
    if (sessions.hasRunningWork?.(request.sessionId) === true) return 'running work'
    return sessions.workState?.(request.sessionId)?.interrupted != null ? 'interrupted' : null
  }

  /**
   * Why the session of delivered work is left alone for now: it goes on, the user pinned it or took
   * it back from the archive, or someone has it open. Of a session on another computer only what is
   * known here counts, since that one looks as well before it cleans up.
   */
  private async deliveredWorkHold(request: BotRequest): Promise<string | null> {
    if (this.host.goesOn(request)) return 'goes on'
    const held = this.workSessionCleanupHold(request)
    if (held !== null || !request.sessionId) return held
    const { sessions } = this.host.deps
    const here = request.targetHostId === null
    const state = here ? sessions.workState?.(request.sessionId) : null
    // Nobody has a session that was deleted.
    if (here && !state) return null
    if (state && isWorkStateInUse(state)) return 'in use'
    if (state?.archivedAt == null) {
      // The Tasks panel takes work back too, and clears it again, without its session.
      const listedAt = request.archivedAt === null ? (request.restoredAt ?? 0) : 0
      const restoredAt = Math.max(state?.restoredAt ?? 0, listedAt)
      if (restoredAt > (state?.lastTurnEndedAt ?? request.endedAt ?? 0)) return 'taken back'
    }
    return here && (await sessions.workHeldOpen?.(request.sessionId)) ? 'open' : null
  }

  canAttemptDeliveryCleanup(requestId: string, now: number): boolean {
    const request = this.host.requests.get(requestId)
    if (!request) return false
    return this.rechecks.canAttempt(
      requestId,
      this.fingerprintOf(request, this.rechecks.wasHeld(requestId)),
      now,
    )
  }

  private recordDeliveryCleanupFailure(requestId: string, error: unknown, startGen: number): void {
    if (this.host.disposed() || !this.host.requests.has(requestId)) return
    const message = error instanceof Error ? error.message : String(error)
    const outcome = this.rechecks.recordError(requestId, error, startGen)
    if (outcome.permanent) {
      this.host.deps.log(
        'warn',
        `Stopping automatic worktree cleanup retries for ${requestId} (permanent error): ${message}`,
      )
      return
    }
    if (outcome.stopped) {
      this.host.deps.log(
        'warn',
        `Stopping automatic worktree cleanup retries for ${requestId} after ${outcome.failures} failed attempts: ${message}`,
      )
      return
    }
    if (outcome.delayMs > 0) {
      this.host.deps.log(
        'warn',
        `Could not clean up the worktree of ${requestId} (attempt ${outcome.failures}/${DELIVERY_CLEANUP_MAX_RETRIES}, next retry in ${Math.round(outcome.delayMs / 60_000)}m): ${message}`,
      )
    }
  }

  private recordRemoteFailure(
    requestId: string,
    answer: Extract<BotRemoteAnswer, { ok: false }>,
    startGen: number,
  ): void {
    if (this.host.disposed() || !this.host.requests.has(requestId)) return
    if (answer.code === 'offline') {
      const delayMs = this.rechecks.recordOffline(requestId, startGen)
      if (delayMs > 0) {
        this.host.deps.log(
          'info',
          `Deferred delivery check for ${requestId}: peer is offline (next retry in ${Math.round(delayMs / 60_000)}m)`,
        )
      }
      return
    }
    if (answer.code === 'not_found') {
      const delayMs = this.rechecks.recordNotFound(requestId, startGen)
      if (delayMs > 0) {
        this.host.deps.log(
          'info',
          `Deferred delivery check for ${requestId}: peer session not found (next retry in ${Math.round(delayMs / 60_000)}m)`,
        )
      }
      return
    }
    this.recordDeliveryCleanupFailure(requestId, new Error(answer.message), startGen)
  }

  /** Immediately checks one delivery regardless of backoff, using the fresh inspection path. */
  async recheckDelivery(
    requestId: string,
    options: { fresh?: boolean; recheckSiblings?: boolean } = {},
  ): Promise<BotRequest | null> {
    await this.host.load()
    const request = this.host.requests.get(requestId)
    if (!request) return null
    await this.cleanUpDelivery(request, {
      fresh: options.fresh ?? true,
      recheckSiblings: options.recheckSiblings,
    })
    return this.host.requests.get(requestId) ?? null
  }

  /**
   * Removes the worktree of ended work whose change is merged, here or on the computer it ran on,
   * and converges its delivery card immediately even when worktree deletion is deferred.
   */
  async cleanUpDelivery(
    request: BotRequest,
    options?: { recheckSiblings?: boolean; fresh?: boolean; onChecked?: () => void },
  ): Promise<void> {
    if (this.host.disposed() || this.host.workUnread()) return
    if (this.host.requests.get(request.id) !== request) return
    const delivery = request.delivery
    if (!delivery || delivery.cleanedAt !== undefined || delivery.choice === 'discard') return
    if (!request.sessionId || !this.host.requestHasWorktree(request)) return
    if (!BOT_TERMINAL_STATUSES.has(request.status)) return
    if (options?.fresh) {
      this.rechecks.reset(request.id)
      while (this.host.deliveryCleaning.has(request.id)) {
        const existing = this.inFlightCleanups.get(request.id)
        if (!existing) return
        await existing
        if (this.host.disposed() || this.host.requests.get(request.id) !== request) return
        const currentDelivery = request.delivery
        if (
          !currentDelivery ||
          currentDelivery.cleanedAt !== undefined ||
          currentDelivery.choice === 'discard' ||
          !BOT_TERMINAL_STATUSES.has(request.status)
        ) {
          return
        }
      }
    } else {
      if (this.host.deliveryCleaning.has(request.id)) return
      if (!(await this.canCheckRequest(request, this.host.now()))) return
      if (
        this.host.disposed() ||
        this.host.requests.get(request.id) !== request ||
        this.host.deliveryCleaning.has(request.id)
      ) {
        return
      }
    }
    if (this.host.deliveryCleaning.has(request.id)) return
    this.host.deliveryCleaning.add(request.id)
    const startGen = this.rechecks.generation(request.id)
    let shouldAutoArchive = false
    let releaseInFlight!: () => void
    const inFlight = new Promise<void>((resolve) => {
      releaseInFlight = resolve
    })
    this.inFlightCleanups.set(request.id, inFlight)
    try {
      const held = await this.deliveredWorkHold(request)
      // It may have gone on, been deleted, or the host may be shutting down while that was asked.
      if (
        this.host.disposed() ||
        this.host.requests.get(request.id) !== request ||
        !BOT_TERMINAL_STATUSES.has(request.status)
      ) {
        return
      }
      // With its worktree gone, only the card is left to do.
      if (held !== null && !this.isWorktreeGone(request)) {
        options?.onChecked?.()
        if (!botDeliveryMerged(delivery) && (await this.inspectWorkWorktreeMerged(request))) {
          if (this.host.disposed() || this.host.requests.get(request.id) !== request) return
          const changed = await this.convergeDeliveryMerged(request.id, 'merged_kept')
          const current = this.host.requests.get(request.id)
          if (current && current.delivery?.cleanedAt === undefined && !this.host.disposed()) {
            this.rechecks.recordKept(current.id, this.fingerprintOf(current, true), startGen, {
              held: true,
            })
          }
          if (
            changed &&
            options?.recheckSiblings !== false &&
            request.projectPath &&
            !this.host.disposed()
          ) {
            void this.host.recheckProjectDeliveries(
              request.projectPath,
              request.targetHostId,
              request.id,
            )
          }
        } else if (!this.host.disposed() && this.host.requests.get(request.id) === request) {
          this.rechecks.recordKept(request.id, this.fingerprintOf(request, true), startGen, {
            held: true,
          })
        }
        this.host.deps.log(
          'info',
          `Skipped delivered worktree cleanup for request ${request.id} (session=${request.sessionId}, branch=${request.branch ?? 'none'}, reason=delivery-merged): held (${held})`,
        )
        return
      }
      if (options?.fresh && request.targetHostId === null && this.host.deps.fetchProject) {
        await this.fetchProjectOnce(request, new Set(), undefined, { fresh: true })
        if (
          this.host.disposed() ||
          this.host.requests.get(request.id) !== request ||
          !BOT_TERMINAL_STATUSES.has(request.status)
        ) {
          return
        }
      }
      options?.onChecked?.()
      let remoteFailure: Extract<BotRemoteAnswer, { ok: false }> | null = null
      const result = await this.host.removeWorkWorktree(request, 'merged', {
        ...(options?.fresh ? { fresh: true } : {}),
        onRemoteFailure: (answer) => {
          remoteFailure = answer
        },
      })
      if (this.host.disposed() || this.host.requests.get(request.id) !== request) return
      if (remoteFailure) {
        this.recordRemoteFailure(request.id, remoteFailure, startGen)
        return
      }
      if (result === 'removed') {
        this.host.deps.log(
          'info',
          `Cleaned up delivered worktree for request ${request.id} (session=${request.sessionId}, branch=${request.branch ?? 'none'}, reason=delivery-merged)`,
        )
      }
      if (result === 'removed' || result === 'gone') {
        this.rechecks.forget(request.id)
        const changed = await this.convergeDeliveryMerged(request.id, result)
        shouldAutoArchive = true
        if (
          changed &&
          options?.recheckSiblings !== false &&
          request.projectPath &&
          !this.host.disposed()
        ) {
          void this.host.recheckProjectDeliveries(
            request.projectPath,
            request.targetHostId,
            request.id,
          )
        }
      } else if (result === 'merged_kept') {
        const changed = await this.convergeDeliveryMerged(request.id, result)
        const current = this.host.requests.get(request.id)
        if (current && current.delivery?.cleanedAt === undefined && !this.host.disposed()) {
          this.rechecks.recordKept(current.id, this.fingerprintOf(current, false), startGen)
        }
        if (
          changed &&
          options?.recheckSiblings !== false &&
          request.projectPath &&
          !this.host.disposed()
        ) {
          void this.host.recheckProjectDeliveries(
            request.projectPath,
            request.targetHostId,
            request.id,
          )
        }
      } else if (
        request.delivery?.cleanedAt === undefined &&
        request.delivery?.choice !== 'discard'
      ) {
        this.rechecks.recordKept(request.id, this.fingerprintOf(request, false), startGen)
      }
    } catch (error) {
      if (!this.host.disposed() && this.host.requests.get(request.id) === request) {
        this.recordDeliveryCleanupFailure(request.id, error, startGen)
      }
    } finally {
      this.host.deliveryCleaning.delete(request.id)
      if (this.inFlightCleanups.get(request.id) === inFlight) {
        this.inFlightCleanups.delete(request.id)
      }
      releaseInFlight()
    }
    if (shouldAutoArchive && !this.host.disposed()) {
      const latest = this.host.requests.get(request.id)
      if (latest && (await this.deliveredWorkHold(latest)) === null) {
        await this.maybeAutoArchiveFinishedWork(latest, true)
      }
    }
  }

  /**
   * Tries again for work the user discarded whose worktree could not be removed then. Nobody is
   * asked now, so it goes only when it holds nothing that would be lost.
   */
  private async cleanUpDiscarded(request: BotRequest): Promise<void> {
    if (this.host.disposed() || this.host.workUnread()) return
    if (this.host.requests.get(request.id) !== request) return
    if (this.host.deliveryCleaning.has(request.id) || this.workSessionInUse(request) !== null) {
      return
    }
    if (!(await this.canCheckRequest(request, this.host.now()))) return
    if (
      this.host.disposed() ||
      this.host.requests.get(request.id) !== request ||
      this.host.deliveryCleaning.has(request.id)
    ) {
      return
    }
    this.host.deliveryCleaning.add(request.id)
    const startGen = this.rechecks.generation(request.id)
    try {
      let remoteFailure: Extract<BotRemoteAnswer, { ok: false }> | null = null
      const result = await this.host.removeWorkWorktree(request, 'merged', {
        onRemoteFailure: (answer) => {
          remoteFailure = answer
        },
      })
      if (this.host.disposed() || this.host.requests.get(request.id) !== request) return
      if (remoteFailure) {
        this.recordRemoteFailure(request.id, remoteFailure, startGen)
        return
      }
      const latest = this.host.requests.get(request.id)
      if (result !== 'removed' && result !== 'gone') {
        if (latest?.delivery?.cleanedAt === undefined) {
          this.rechecks.recordKept(request.id, this.fingerprintOf(request, false), startGen)
        }
        return
      }
      this.rechecks.forget(request.id)
      if (latest?.delivery?.choice !== 'discard' || latest.delivery.cleanedAt !== undefined) {
        return
      }
      latest.delivery = { ...latest.delivery, cleanedAt: this.host.now() }
      await this.settleDelivery(latest)
    } catch (error) {
      if (!this.host.disposed() && this.host.requests.get(request.id) === request) {
        this.recordDeliveryCleanupFailure(request.id, error, startGen)
      }
    } finally {
      this.host.deliveryCleaning.delete(request.id)
    }
    if (this.host.disposed()) return
    const latest = this.host.requests.get(request.id)
    if (latest?.delivery?.cleanedAt !== undefined && this.canAutoArchiveFinishedWork(latest)) {
      await this.maybeAutoArchiveFinishedWork(latest)
    }
  }

  /**
   * Removes the worktree of ended work that reported no delivery once nothing in it is left to
   * keep: no commit outside its base and no uncommitted file. One holding a change stays. One in
   * use is tried again once it no longer is. `left` is the last turn of a session nobody waits for
   * any more, which `archiveFinishedWork` archives. Resolves to whether the worktree is gone.
   */
  async cleanUpUndelivered(
    request: BotRequest,
    reason = 'undelivered',
    left?: { turnEndedAt?: number },
  ): Promise<boolean> {
    if (this.host.workUnread()) return false
    if (!request.sessionId || !this.host.requestHasWorktree(request)) {
      this.heldCleanups.drop(request.id)
      return false
    }
    // What comes next goes on in the same worktree; it is cleaned up once nothing leads to it.
    if (this.host.deliveryCleaning.has(request.id) || this.host.goesOn(request)) {
      if (this.heldCleanups.has(request.id)) this.heldCleanups.wait(request.id, true)
      return false
    }
    const held = this.workSessionCleanupHold(request)
    if (held !== null) {
      this.host.deps.log(
        'info',
        `Skipped undelivered worktree cleanup for request ${request.id} (session=${request.sessionId}, branch=${request.branch ?? 'none'}, reason=${reason}): held (${held})`,
      )
      this.heldCleanups.wait(request.id, false)
      return false
    }
    this.host.deliveryCleaning.add(request.id)
    let cleaned = false
    const { status } = request
    // One that cannot be looked at now, such as on a computer that is offline, may still go later.
    let unread = false
    const waitsOn = () => unread && this.heldCleanups.has(request.id)
    try {
      const result = await this.host.removeWorkWorktree(request, 'merged', {
        explain: left === undefined,
        ...left,
        onUnread: () => (unread = true),
      })
      // Nothing in it would be lost, but it came to be in use, or is on the computer it is on.
      if (result === 'merged_kept' || waitsOn()) this.heldCleanups.wait(request.id, true)
      else this.heldCleanups.drop(request.id)
      if (result === 'removed') {
        this.host.deps.log(
          'info',
          `Cleaned up undelivered worktree for request ${request.id} (session=${request.sessionId}, branch=${request.branch ?? 'none'}, reason=${reason})`,
        )
      }
      if ((result === 'removed' || result === 'gone') && request.status === status) {
        cleaned = true
        this.host.cleanedUndeliveredWorktrees.add(request.id)
      }
    } catch (error) {
      if (waitsOn() && !isPermanentDeliveryCleanupError(error)) {
        this.heldCleanups.wait(request.id, true)
      } else this.heldCleanups.drop(request.id)
      this.host.deps.log(
        'warn',
        `Could not clean up the worktree of ${request.id}: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.host.deliveryCleaning.delete(request.id)
    }
    if (cleaned && !left) {
      const latest = this.host.requests.get(request.id)
      if (latest && this.canAutoArchiveFinishedWork(latest)) {
        await this.maybeAutoArchiveFinishedWork(latest)
      }
    }
    return cleaned
  }

  /** Whether a finished undelivered Bot work request may need an external worktree-removal check. */
  private isRecheckableUndeliveredWork(request: BotRequest): boolean {
    if (
      request.delivery !== undefined ||
      request.archivedAt !== null ||
      Boolean(request.supersededBy) ||
      !request.sessionId ||
      !BOT_TERMINAL_STATUSES.has(request.status) ||
      !this.host.requestHasWorktree(request) ||
      isBotRequestWaitingLimit(request)
    ) {
      return false
    }
    if (request.targetHostId === null) {
      const state = this.host.deps.sessions.worktreeState?.(request.sessionId)
      if (state === 'none') return false
      if (state === 'removed' && this.host.deps.settings().autoArchiveFinishedBotWork !== true) {
        return false
      }
    }
    return true
  }

  /** Finds the local project entry matching `projectPath`, scanning once per pass when needed. */
  private async findProjectFor(
    projectPath: string,
    projectsCache?: { scanned: readonly Project[] | null },
  ): Promise<Project | null> {
    const platform = this.host.deps.platform
    const match = (list: readonly Project[]): Project | null =>
      list.find((project) => samePath(project.path, projectPath, platform)) ?? null
    const current = this.host.deps.projects?.() ?? []
    const found = match(current)
    if (found?.repositories !== undefined || !this.host.deps.projectsScanned) return found
    if (projectsCache) {
      projectsCache.scanned ??= await this.host.deps.projectsScanned().catch(() => current)
      return match(projectsCache.scanned) ?? found
    }
    const scanned = await this.host.deps.projectsScanned().catch(() => current)
    return match(scanned) ?? found
  }

  private fetchSince(request: BotRequest): number {
    const state = request.sessionId ? this.host.deps.sessions.workState?.(request.sessionId) : null
    return Math.max(request.delivery?.reportedAt ?? 0, state?.lastTurnEndedAt ?? 0)
  }

  /** Fetches each local repository of a work request at most once per sweep/recheck pass. */
  private async fetchProjectOnce(
    request: BotRequest,
    fetched: Set<string>,
    projectsCache?: { scanned: readonly Project[] | null },
    { fresh = false, since = this.fetchSince(request) }: { fresh?: boolean; since?: number } = {},
  ): Promise<void> {
    const fetch = this.host.deps.fetchProject
    if (!fetch || this.host.disposed() || !request.projectPath) return
    const worktreeRepositories =
      request.sessionId !== null
        ? (this.host.deps.sessions.worktreeRepositories?.(request.sessionId) ?? null)
        : null
    const project = worktreeRepositories?.some(Boolean)
      ? null
      : await this.findProjectFor(request.projectPath, projectsCache)
    await fetchRepositoriesOnce({
      projectPath: request.projectPath,
      worktreeRepositories,
      project,
      platform: this.host.deps.platform,
      fetched,
      fetch: (repo) => fetch(repo, fresh, since),
      disposed: () => this.host.disposed(),
      log: (level, message) => this.host.deps.log(level, message),
    })
  }

  /**
   * Non-destructively checks whether a finished undelivered worktree was already deleted externally
   * (with its commits merged or branch deleted) and, if so, reconciles `worktree.removed` and
   * re-runs `maybeAutoArchiveFinishedWork`.
   */
  private async recheckExternallyRemovedWorkWorktree(
    request: BotRequest,
    fetched?: Set<string>,
    projectsCache?: { scanned: readonly Project[] | null },
  ): Promise<{
    result: 'gone' | 'kept'
    remoteFailure?: Extract<BotRemoteAnswer, { ok: false }>
  }> {
    if (!request.sessionId) return { result: 'kept' }
    const { status, endedAt } = request
    const stoppedShort = status === 'failed' || status === 'cancelled'
    if (request.targetHostId === null) {
      if (this.host.isSessionUnreadable?.(request)) return { result: 'kept' }
      const result =
        (await this.host.deps.sessions.recheckExternallyRemovedBotWorktree?.(request.sessionId, {
          ...(stoppedShort && endedAt !== null ? { workEndedAt: endedAt } : {}),
          ...(fetched
            ? { beforeInspect: () => this.fetchProjectOnce(request, fetched, projectsCache) }
            : {}),
        })) ?? 'kept'
      return { result }
    }
    const turnEndedAt = this.host.lastWorkTurnEndedAt?.get(request.id)
    const answer = await this.host.callRemote({
      kind: 'work_delivery',
      hostId: request.targetHostId,
      sessionId: request.sessionId,
      op: 'recheck_gone',
      ...(turnEndedAt !== undefined ? { turnEndedAt } : {}),
    })
    if (!answer.ok) return { result: 'kept', remoteFailure: answer }
    const data = answer.data as { result?: unknown } | null
    return { result: data?.result === 'gone' ? 'gone' : 'kept' }
  }

  async recheckUndeliveredWorktree(
    request: BotRequest,
    fetched?: Set<string>,
    duringSweep = false,
    projectsCache?: { scanned: readonly Project[] | null },
  ): Promise<boolean> {
    if (this.host.disposed() || this.host.requests.get(request.id) !== request) return false
    if (!this.isRecheckableUndeliveredWork(request)) return false
    if (this.host.deliveryCleaning.has(request.id) || this.host.goesOn(request)) return false
    if (this.workSessionCleanupHold(request) !== null) return false
    const alreadyRemoved =
      this.host.cleanedUndeliveredWorktrees.has(request.id) ||
      (request.targetHostId === null &&
        this.host.deps.sessions.worktreeState?.(request.sessionId!) === 'removed')
    // A sweep archives once, after the complete session-use and restore checks.
    if (alreadyRemoved) {
      this.rechecks.forget(request.id)
      if (!duringSweep) await this.archiveRecheckedWork(request)
      return false
    }
    if (
      !this.rechecks.canAttempt(request.id, this.fingerprintOf(request, false), this.host.now())
    ) {
      return false
    }
    this.host.deliveryCleaning.add(request.id)
    const startGen = this.rechecks.generation(request.id)
    let gone = false
    const { status } = request
    try {
      const outcome = await this.recheckExternallyRemovedWorkWorktree(
        request,
        fetched,
        projectsCache,
      )
      if (this.host.disposed() || this.host.requests.get(request.id) !== request) return true
      if (outcome.remoteFailure) {
        this.recordRemoteFailure(request.id, outcome.remoteFailure, startGen)
      } else if (outcome.result === 'gone' && request.status === status) {
        gone = true
        this.rechecks.forget(request.id)
        this.heldCleanups.drop(request.id)
        this.host.cleanedUndeliveredWorktrees.add(request.id)
      } else {
        this.rechecks.recordKept(request.id, this.fingerprintOf(request, false), startGen)
      }
    } catch (error) {
      if (!this.host.disposed() && this.host.requests.get(request.id) === request) {
        this.recordDeliveryCleanupFailure(request.id, error, startGen)
      }
      this.host.deps.log(
        'warn',
        `Could not recheck undelivered worktree of ${request.id}: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.host.deliveryCleaning.delete(request.id)
    }
    if (gone && !duringSweep && !this.host.disposed()) await this.archiveRecheckedWork(request)
    return true
  }

  private async archiveRecheckedWork(request: BotRequest): Promise<void> {
    if (!this.canAutoArchiveFinishedWork(request)) return
    const state = await this.freeWorkState(request)
    if (state && (state.restoredAt ?? 0) <= (state.lastTurnEndedAt ?? 0)) {
      await this.maybeAutoArchiveFinishedWork(request, true)
    }
  }

  /** Coalesces and throttles turn-end sibling rechecks per (host, project). */
  async recheckProjectDeliveries(
    projectPath: string,
    targetHostId: string | null,
    excludeRequestId?: string,
  ): Promise<void> {
    if (this.host.disposed() || !projectPath) return
    const key = deliveryProjectKey(projectPath, targetHostId, this.host.deps.platform)
    const inFlight = this.host.deliveryRechecks ?? this.localProjectRechecks
    if (inFlight.has(key)) return
    if (!this.rechecks.canRecheckProject(key, this.host.now())) return
    inFlight.set(key, false)
    try {
      const checked = await this.recheckProjectDeliveriesOnce(
        projectPath,
        targetHostId,
        excludeRequestId,
      )
      if (checked > 0 && !this.host.disposed()) {
        this.rechecks.markProjectRechecked(key, this.host.now())
      }
    } finally {
      inFlight.delete(key)
    }
  }

  async recheckProjectDeliveriesOnce(
    projectPath: string,
    targetHostId: string | null,
    excludeRequestId?: string,
  ): Promise<number> {
    let checked = 0
    const delivered = [...this.host.requests.values()].filter(
      (request) =>
        request.id !== excludeRequestId &&
        request.targetHostId === targetHostId &&
        this.host.requestHasWorktree(request) &&
        request.delivery !== undefined &&
        request.delivery.cleanedAt === undefined &&
        request.delivery.choice !== 'discard' &&
        BOT_TERMINAL_STATUSES.has(request.status) &&
        samePath(request.projectPath, projectPath, this.host.deps.platform),
    )
    for (const candidate of delivered) {
      if (this.host.disposed()) return checked
      if (this.host.requests.get(candidate.id) !== candidate) continue
      if (!(await this.canCheckRequest(candidate, this.host.now()))) continue
      if (this.host.disposed() || this.host.requests.get(candidate.id) !== candidate) continue
      await this.cleanUpDelivery(candidate, {
        recheckSiblings: false,
        onChecked: () => {
          checked += 1
        },
      })
    }
    const undelivered = [...this.host.requests.values()].filter(
      (request) =>
        request.id !== excludeRequestId &&
        request.targetHostId === targetHostId &&
        this.isRecheckableUndeliveredWork(request) &&
        samePath(request.projectPath, projectPath, this.host.deps.platform),
    )
    const fetched = new Set<string>()
    const projectsCache = { scanned: null as readonly Project[] | null }
    for (const candidate of undelivered) {
      if (this.host.disposed()) return checked
      if (this.host.requests.get(candidate.id) !== candidate) continue
      if (await this.recheckUndeliveredWorktree(candidate, fetched, false, projectsCache)) {
        checked += 1
      }
    }
    return checked
  }

  hasPendingMainReport(request: BotRequest): boolean {
    if ((this.host.reportingRequests.get(request.id) ?? 0) > 0) return true
    const pending = this.host.pendingReports.get(request.botId)
    return pending?.some((item) => item.id === request.id) === true
  }

  private isWorkSessionBlockedForAutoArchive(request: BotRequest): boolean {
    if (this.isWorkSessionInUse(request)) return true
    if (request.targetHostId !== null || !request.sessionId) return false
    return this.host.deps.sessions.workState?.(request.sessionId)?.archivedAt != null
  }

  /**
   * Whether something still uses the session of ended work, or the user pinned it or took it over.
   * Of a session on another computer only what is known here counts.
   */
  private isWorkSessionInUse(request: BotRequest): boolean {
    const sessionId = request.sessionId
    if (!sessionId) return true
    if (this.host.findLatestRequestForSession(request.targetHostId, sessionId)?.id !== request.id) {
      return true
    }
    if (isBotRequestWaitingLimit(request)) return true
    if (request.targetHostId !== null) return false
    if (this.host.deps.sessions.botRefOf) {
      const ref = this.host.deps.sessions.botRefOf(sessionId)
      if (!ref || ref.role !== 'work' || ref.botId !== request.botId) return true
    }
    if (this.host.deps.sessions.isSessionRunning(sessionId)) return true
    if (this.host.deps.sessions.isSessionWaiting?.(sessionId) === true) return true
    if (this.host.deps.sessions.isWorkSessionActive?.(sessionId) === true) return true
    if (this.host.deps.sessions.hasRunningWork?.(sessionId) === true) return true
    const held = this.host.deps.sessions.sessionHoldReason?.(sessionId) ?? null
    if (held !== null && held !== 'context') return true
    if (this.host.deps.sessions.workState) {
      const state = this.host.deps.sessions.workState(sessionId)
      if (!state || isWorkStateInUse(state)) return true
    }
    return false
  }

  /**
   * How the session of ended work is, once nobody goes on with it and nothing waits on it; null
   * otherwise, and when that cannot be told.
   */
  private async freeWorkState(request: BotRequest): Promise<BotWorkSessionState | null> {
    if (this.host.goesOn(request) || this.isWorkSessionInUse(request)) return null
    if (this.host.workUnread()) return null
    const { damaged } = this.host.deps
    // Later work in it, or work that came out of it, may be what did not read, on any start.
    if (damaged?.mayBe('bot-requests', request.sessionId!)) return null
    if (damaged?.mayUse('bot-requests', request.id)) return null
    const here = request.targetHostId === null
    if (here && (await this.host.deps.sessions.workHeldOpen?.(request.sessionId!))) return null
    if (!this.host.readWorkStateProbe) return null
    const probe = await this.host.readWorkStateProbe(request)
    if (probe.kind !== 'found' || isWorkStateInUse(probe.state)) return null
    // Clearing work from the Tasks panel does not archive its session, so only the record tells
    // that the user took it back.
    const restoredAt = Math.max(probe.state.restoredAt ?? 0, request.restoredAt ?? 0)
    return { ...probe.state, restoredAt }
  }

  canAutoArchiveFinishedWork(request: BotRequest): boolean {
    if (this.host.disposed() || this.host.requests.get(request.id) !== request) return false
    if (this.host.workUnread()) return false
    if (this.host.goesOn(request)) return false
    const hasWorktree = this.host.requestHasWorktree(request)
    const worktreeCleaned =
      !hasWorktree ||
      this.host.cleanedUndeliveredWorktrees.has(request.id) ||
      this.isWorktreeGone(request)
    const lifecycleBusy =
      this.host.finishingRequests.has(request.id) ||
      this.host.deliveryCleaning.has(request.id) ||
      this.host.autoArchivingWork.has(request.id) ||
      this.host.pendingRework.has(request.id) ||
      this.host.wakeBoundaries.has(request.id) ||
      (request.sessionId !== null &&
        this.host.isStoppingSession(request.targetHostId, request.sessionId))
    return shouldAutoArchiveFinishedBotWork({
      enabled: this.host.deps.settings().autoArchiveFinishedBotWork === true,
      status: request.status,
      sourceKind: request.source.kind,
      archivedAt: request.archivedAt,
      supersededBy: request.supersededBy,
      sessionId: request.sessionId,
      hasWorktree,
      delivery: request.delivery,
      worktreeCleaned,
      reportPending: this.hasPendingMainReport(request),
      lifecycleBusy,
      hasOpenChildWork: this.host.hasOpenChildWork(request),
      sessionBlocked: this.isWorkSessionBlockedForAutoArchive(request),
    })
  }

  /**
   * Auto-archives a normally finished Bot work session once reporting and any worktree cleanup
   * are complete when `general.autoArchiveFinishedBotWork` is turned on. `late`: nobody waits for
   * it any more, so another computer first looks whether its session is still used there, as
   * `freeWorkState` does here.
   */
  async maybeAutoArchiveFinishedWork(request: BotRequest, late = false): Promise<boolean> {
    if (!this.canAutoArchiveFinishedWork(request)) return false
    const sessionId = request.sessionId!
    const targetHostId = request.targetHostId
    const summary = buildBotWorkAutoArchiveSummary(request)
    this.host.autoArchivingWork.add(request.id)
    try {
      if (targetHostId === null) {
        await this.host.deps.sessions.archiveSession(sessionId, { summary })
      } else {
        const res = await this.host.callRemote({
          kind: 'archive_session',
          hostId: targetHostId,
          sessionId,
          summary,
          ...(late ? { ifUnused: true as const } : {}),
        })
        if (!res.ok) {
          this.host.deps.log(
            'warn',
            `Could not auto-archive remote Bot work session ${sessionId} for request ${request.id}: ${res.message}`,
          )
          this.leftWorkRetryAt.set(request.id, this.host.now() + LEFT_WORK_RETRY_MS)
          return false
        }
      }
    } catch (error) {
      this.host.deps.log(
        'warn',
        `Could not auto-archive Bot work session ${sessionId} for request ${request.id}: ${error instanceof Error ? error.message : String(error)}`,
      )
      // An unavailable local Inbox write leaves the session intact. Check again on
      // the next sweep, which verifies that nobody has taken the work back.
      const delay =
        targetHostId === null && isHostError(error) && error.code === 'unavailable'
          ? FINISHED_WORK_DELAY_MS
          : LEFT_WORK_RETRY_MS
      this.leftWorkRetryAt.set(request.id, this.host.now() + delay)
      return false
    } finally {
      this.host.autoArchivingWork.delete(request.id)
    }
    if (this.host.disposed()) return true
    const latest = this.host.requests.get(request.id)
    if (
      latest &&
      latest.archivedAt === null &&
      latest.status === 'delivered' &&
      latest.sessionId === sessionId &&
      latest.targetHostId === targetHostId
    ) {
      const now = this.host.now()
      latest.archivedAt = now
      latest.updatedAt = Math.max(latest.updatedAt, now)
      await this.host.persistRequests()
      this.host.emitRequest(latest)
      const bot = this.host.bots.get(latest.botId)
      if (bot) await this.host.emitBotChanged(bot)
      this.host.refreshReleaseForRequest(this.host.bots.get(latest.botId) ?? bot, latest)
    }
    return true
  }

  /**
   * Archives finished work whose session could not go as the work ended, or whose worktree went by
   * another way since. One the user took back from the archive stays until it is gone on with.
   */
  async archiveFinishedWork(): Promise<void> {
    if (this.host.deps.settings().autoArchiveFinishedBotWork !== true) return
    for (const request of [...this.host.requests.values()]) {
      if (this.host.disposed()) return
      if (request.status !== 'delivered' || request.archivedAt !== null) continue
      if (this.host.goesOn(request)) continue
      if ((this.leftWorkRetryAt.get(request.id) ?? 0) > this.host.now()) continue
      const unmarked = this.lostDeliveredWorktree(request)
      if (!unmarked && !this.canAutoArchiveFinishedWork(request)) continue
      const state = await this.freeWorkState(request)
      if (!state || (state.restoredAt ?? 0) > (state.lastTurnEndedAt ?? 0)) continue
      // Marks its delivery as cleaned up, then archives it.
      if (unmarked) await this.cleanUpDelivery(request)
      else await this.maybeAutoArchiveFinishedWork(request, true)
    }
  }

  /** Whether delivered work here lost its worktree unseen, with nothing left to decide on it. */
  private lostDeliveredWorktree(request: BotRequest): boolean {
    const { delivery } = request
    if (!delivery || delivery.cleanedAt !== undefined || delivery.choice === 'discard') return false
    if (botDeliveryWaits(delivery) || isBotDeliveryPendingDecision(delivery)) return false
    return this.isWorktreeGone(request)
  }

  /** Whether work here is known to have its worktree no more. */
  isWorktreeGone({ sessionId, targetHostId }: BotRequest): boolean {
    if (targetHostId !== null || !sessionId) return false
    return this.host.deps.sessions.worktreeState?.(sessionId) === 'removed'
  }

  /** Whether work that ended a day ago reported no delivery and may still have its worktree. */
  private mayBeLeft(request: BotRequest, now: number): boolean {
    const { id, sessionId, targetHostId } = request
    if (this.host.deps.settings().autoArchiveFinishedBotWork !== true) return false
    if (this.host.goesOn(request)) return false
    if ((this.leftWorkRetryAt.get(id) ?? 0) > now) return false
    if (!BOT_TERMINAL_STATUSES.has(request.status) || request.delivery !== undefined) return false
    if (!sessionId || !this.host.requestHasWorktree(request)) return false
    if (now - (request.endedAt ?? request.updatedAt) < UNDELIVERED_KEEP_MS) return false
    return targetHostId === null
      ? this.host.deps.sessions.worktreeState?.(sessionId) === 'active'
      : request.archivedAt === null && !this.host.cleanedUndeliveredWorktrees.has(id)
  }

  /**
   * How the session of work without a delivery is, once it was left alone for a day and may still
   * have its worktree; null otherwise.
   */
  private async leftWorkState(
    request: BotRequest,
    now: number,
  ): Promise<BotWorkSessionState | null> {
    if (!this.mayBeLeft(request, now)) return null
    const state = await this.freeWorkState(request)
    if (!state) return null
    const last = Math.max(state.lastTurnEndedAt ?? 0, state.restoredAt ?? 0)
    return now - last < UNDELIVERED_KEEP_MS ? null : state
  }

  /**
   * Looks again at delivered work whose change may have been merged since, after fetching each of
   * their projects once, so a merge done on the remote is seen; then at ended work that delivered
   * nothing and was left alone, and at the sessions both leave to archive.
   */
  async sweepDeliveries(): Promise<void> {
    if (this.host.disposed() || this.deliverySweepInFlight || this.host.workUnread()) return
    this.deliverySweepInFlight = true
    try {
      const now = this.host.now()
      const since = now - DELIVERY_WATCH_MS
      const sweptAt = this.deliveriesSweptAt
      this.deliveriesSweptAt = now
      // A shared fetch can miss a merge just before the deadline. Check once across it,
      // even for archived work, without reviving old deliveries on the first sweep.
      const inWindow = (request: BotRequest): boolean => {
        const endedAt = request.endedAt ?? request.updatedAt
        return (
          endedAt >= since ||
          (sweptAt > 0 &&
            endedAt >= sweptAt - DELIVERY_WATCH_MS &&
            request.delivery?.choice !== 'discard' &&
            !botDeliveryMerged(request.delivery))
        )
      }
      // Merged work may wait for whoever has its session, however long, and is asked for daily.
      const isWatched = (request: BotRequest): boolean => {
        if (inWindow(request)) return true
        if (!botDeliveryMerged(request.delivery)) return false
        const endedAt = request.endedAt ?? request.updatedAt
        const days = (at: number): number => Math.floor((at - endedAt) / LEFT_WORK_RETRY_MS)
        return days(now) > days(sweptAt)
      }
      // Prune backoff entries for requests that were removed, cleaned, or are no longer recheckable.
      this.rechecks.prune((requestId) => {
        const req = this.host.requests.get(requestId)
        if (!req || !this.host.requestHasWorktree(req)) return false
        if (req.delivery !== undefined) return req.delivery.cleanedAt === undefined
        return this.isRecheckableUndeliveredWork(req)
      })
      for (const [requestId, retryAt] of this.leftWorkRetryAt) {
        if (retryAt <= now || !this.host.requests.has(requestId)) {
          this.leftWorkRetryAt.delete(requestId)
        }
      }
      const watchedCandidates = [...this.host.requests.values()].filter(
        (request) =>
          request.delivery !== undefined &&
          request.delivery.cleanedAt === undefined &&
          this.host.requestHasWorktree(request) &&
          BOT_TERMINAL_STATUSES.has(request.status) &&
          isWatched(request),
      )
      const watched: BotRequest[] = []
      for (const request of watchedCandidates) {
        if (this.host.disposed()) return
        if (await this.canCheckRequest(request, now)) watched.push(request)
      }
      const fetched = new Set<string>()
      const projectsCache = { scanned: null as readonly Project[] | null }
      // Check the newest local work first so a sibling cannot reuse an older fetch for it.
      const local = watched
        .filter((request) => request.targetHostId === null)
        .map((request) => ({ request, since: this.fetchSince(request) }))
        .sort((a, b) => b.since - a.since)
      for (const { request, since } of local) {
        if (this.host.disposed()) return
        await this.fetchProjectOnce(request, fetched, projectsCache, { since })
      }
      for (const request of watched) {
        if (this.host.disposed()) return
        if (request.delivery?.choice === 'discard') await this.cleanUpDiscarded(request)
        else await this.cleanUpDelivery(request)
      }
      const undelivered = [...this.host.requests.values()].filter((request) =>
        this.isRecheckableUndeliveredWork(request),
      )
      for (const request of undelivered) {
        if (this.host.disposed()) return
        await this.recheckUndeliveredWorktree(request, fetched, true, projectsCache)
      }
      for (const request of [...this.host.requests.values()]) {
        if (this.host.disposed()) return
        let state = await this.leftWorkState(request, now)
        if (state && request.targetHostId === null) {
          await this.fetchProjectOnce(request, fetched, projectsCache)
          // Asked again: the fetch took a while, and the work may have gone on meanwhile.
          state = await this.leftWorkState(request, now)
        }
        if (!state) continue
        // Fetching or asking for the session state can take long enough for the setting to change.
        if (this.host.deps.settings().autoArchiveFinishedBotWork !== true) continue
        const turnEndedAt = state.lastTurnEndedAt ?? undefined
        if (!(await this.cleanUpUndelivered(request, 'left-alone', { turnEndedAt }))) {
          this.leftWorkRetryAt.set(request.id, now + LEFT_WORK_RETRY_MS)
        }
      }
      await this.archiveFinishedWork()
    } finally {
      this.deliverySweepInFlight = false
    }
  }

  /**
   * Archives the underlying session of a Bot request. When `ifUnused` is true, skips active local
   * sessions (`isWorkSessionActive`) and passes `ifUnused: true` to remote hosts while always
   * letting the local request be marked archived regardless of remote refusals or offline state.
   */
  async archiveSessionForRequest(req: BotRequest, ifUnused: boolean): Promise<boolean> {
    const sessionId = req.sessionId
    if (!sessionId) return true
    if (req.targetHostId === null) {
      if (ifUnused && this.host.deps.sessions.isWorkSessionActive?.(sessionId) === true) {
        return false
      }
      await this.host.deps.sessions.archiveSession(sessionId).catch(() => {})
      return true
    }
    await this.host
      .callRemote({
        kind: 'archive_session',
        hostId: req.targetHostId,
        sessionId,
        ...(ifUnused ? { ifUnused: true as const } : {}),
      })
      .catch(() => {})
    return true
  }
}
