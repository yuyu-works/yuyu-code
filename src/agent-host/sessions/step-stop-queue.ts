// Identify and track immediate stop messages for a running local workflow step.

import type { UserContent } from '@shared/thread'
import { isStopIntent } from '@shared/workflow-stop-intent'
import type { Live } from './live'
import { isOwnPrompt } from './prompt-sender'
import { userContentText } from './step-user-text'

/** True when `content` is a plain-text stop request with no attachments or comment batches. */
export function isPlainTextStopPrompt(
  content: readonly UserContent[],
  comments?: unknown,
  commentBatch?: unknown,
): boolean {
  if (comments !== undefined || commentBatch !== undefined) return false
  if (content.length === 0 || content.some((block) => block.type !== 'text')) return false
  return isStopIntent(userContentText(content))
}

/**
 * Whether an incoming `sessions.queue` call should immediately stop an active local workflow step
 * instead of sitting in the FIFO queue until the current turn ends.
 */
export function isActiveStepStopPrompt(params: {
  sessionId: string
  content: readonly UserContent[]
  options?: { kettu?: true; from?: unknown; channel?: unknown; commentBatch?: unknown }
  comments?: unknown
  workflowStepActive?: (sessionId: string) => boolean
}): boolean {
  const { sessionId, content, options, comments, workflowStepActive } = params
  if (!isOwnPrompt(options as Parameters<typeof isOwnPrompt>[0])) return false
  if (!workflowStepActive?.(sessionId)) return false
  return isPlainTextStopPrompt(content, comments, options?.commentBatch)
}

/** Whether an ending turn is handing off directly to a queued step-stop prompt. */
export function isPreemptedByStepStop(
  live: Pick<Live, 'sendNext' | 'stepStopItemId'>,
  chosen: boolean,
): boolean {
  return chosen && live.sendNext !== null && live.sendNext === live.stepStopItemId
}

/** Transfers step-stop tracking from the queued item onto the newly opened follow-up turn. */
export function markStepStopTurn(live: Live, itemId: string): void {
  if (live.stepStopItemId !== itemId) return
  live.stepStopItemId = null
  if (live.turn) live.turn.stepStopped = true
}
