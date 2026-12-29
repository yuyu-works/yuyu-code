// Helpers for committing open streaming entries and patches before a mid-turn steer boundary.

import type { Patch } from '@shared/thread'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import type { Live, SteerOutcome } from './live'

/**
 * Builds `entry.update` patches that freeze every currently streaming agent and thought entry
 * in `live.thread`, recording thought durations and clearing active thought timers. Explicit
 * message IDs stay bound so an agent can still send a final snapshot of the same message.
 */
export function closeStreamingPatches(live: Live, now: number): Patch[] {
  const patches: Patch[] = []
  for (const id of live.thread.order) {
    const entry = live.thread.byId[id]
    if ((entry?.kind === 'agent' || entry?.kind === 'thought') && entry.streaming) {
      const startedAt = live.scope.thoughts.get(id)
      patches.push({
        op: 'entry.update',
        id,
        changes:
          entry.kind === 'thought' && startedAt !== undefined
            ? { streaming: false, durationMs: Math.max(0, now - startedAt) }
            : { streaming: false },
      })
    }
  }
  live.scope.thoughts.clear()
  live.scope.thoughtStarts.clear()
  return patches
}

/**
 * Marks `live.handoffSendNext` when `endTurn` is immediately handing off a `sendNext` cancel
 * into a queued prompt or inter-session batch, keeping Bot `workPending` true across the
 * intermediate cancelled state until the follow-up turn starts.
 */
export function markChosenTurnHandoff(
  live: Live,
  chosen: boolean,
  chosenInterSession: boolean,
): void {
  if (
    (chosen && live.thread.session.queue.some((item) => item.id === live.sendNext)) ||
    (chosenInterSession && live.pendingInterSession.length > 0)
  ) {
    live.handoffSendNext = true
  }
}

/** An in-flight delivery that still blocks the queue. */
export function sendingSteer(live: Live): Promise<SteerOutcome> | undefined {
  for (const attempt of live.steeringInFlight?.values() ?? []) {
    if (attempt.phase === 'sending') return attempt.promise
  }
  return undefined
}

/** Clear the handoff after dispatch, publishing a settled summary if no turn started. */
export function settleChosenTurnHandoff(live: Live, touch: (sessionId: string) => void): void {
  const finish = (): void => {
    if (!live.handoffSendNext) return
    // yuyu: A reorder or another steer can delay the selected prompt beyond a model switch.
    const queued = live.sendNext && (live.queueMoveWrite ?? sendingSteer(live))
    const pending = live.applyingPendingSwitch ?? queued
    if (pending) {
      void pending.then(finish, finish)
      return
    }
    live.handoffSendNext = false
    if (live.turn === null && !live.closing) touch(live.id)
  }
  finish()
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
import type { Live } from './live'

/**
 * Builds `entry.update` patches that freeze every currently streaming agent and thought entry
 * in `live.thread`, recording thought durations and clearing active thought timers so later
 * chunks after a steer or background wait never merge back into pre-boundary bubbles.
 */
export function closeStreamingPatches(live: Live, now: number): Patch[] {
  const patches: Patch[] = []
  for (const id of live.thread.order) {
    const entry = live.thread.byId[id]
    if ((entry?.kind === 'agent' || entry?.kind === 'thought') && entry.streaming) {
      const startedAt = live.scope.thoughts.get(id)
      patches.push({
        op: 'entry.update',
        id,
        changes:
          entry.kind === 'thought' && startedAt !== undefined
            ? { streaming: false, durationMs: Math.max(0, now - startedAt) }
            : { streaming: false },
      })
    }
  }
  live.scope.thoughts.clear()
  live.scope.thoughtStarts.clear()
  return patches
}

/**
 * Marks `live.handoffSendNext` when `endTurn` is immediately handing off a `sendNext` cancel
 * into a queued prompt or inter-session batch, keeping Bot `workPending` true across the
 * intermediate cancelled state until the follow-up turn starts.
 */
export function markChosenTurnHandoff(
  live: Live,
  chosen: boolean,
  chosenInterSession: boolean,
): void {
  if (
    (chosen && live.thread.session.queue.length > 0) ||
    (chosenInterSession && live.pendingInterSession.length > 0)
  ) {
    live.handoffSendNext = true
  }
}

/**
 * Clears `live.handoffSendNext` once the chosen follow-up turn has been dispatched (or after any
 * pending model/provider switch finishes), re-touching the session if no follow-up turn started.
 */
export function settleChosenTurnHandoff(live: Live, touch: (sessionId: string) => void): void {
  if (!live.handoffSendNext) return
  const finish = (): void => {
    if (!live.handoffSendNext) return
    live.handoffSendNext = false
    if (live.turn === null && !live.closing) touch(live.id)
  }
  if (live.applyingPendingSwitch) void live.applyingPendingSwitch.finally(finish)
  else finish()
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
}
