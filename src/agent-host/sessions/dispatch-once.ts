// A task the user delegated to another computer, which one sent again must not start twice.

import { SESSION_ID_CHARS } from '@shared/front-sessions'
import type {
  RemoteDispatchParams,
  RemoteDispatchResult,
  RemoteSessionInspect,
  RemoteStepReceipt,
} from '@shared/host-dispatch'
import { SESSION_CREATE_SCOPE } from '@shared/pending-send'
import type { Sends } from '../sends'

/** An absent receipt can be in flight, lost on restart or evicted. Only a recorded refusal
 * proves a step message was not delivered. Never replay a send to find out. */
export function stepReceipt(
  sends: Sends,
  sessionId: string | null,
  requestId: string,
): RemoteStepReceipt {
  const scope = sessionId ?? SESSION_CREATE_SCOPE
  const receipt = sends.storedReceipt(scope, requestId)
  if (receipt?.scope !== scope || receipt.id !== requestId || !receipt.answer) {
    return { status: 'unknown' }
  }
  if (sessionId === null) {
    const id = receipt.answer
    return id.trim() && id.length <= SESSION_ID_CHARS
      ? { status: 'accepted', sessionId: id }
      : { status: 'unknown' }
  }
  let answer: unknown
  try {
    answer = JSON.parse(receipt.answer)
  } catch {
    return { status: 'unknown' }
  }
  if (typeof answer !== 'object' || !answer || !('delivered' in answer)) {
    return { status: 'unknown' }
  }
  switch (answer.delivered) {
    case 'step_rejected':
      return { status: 'missing', rejected: true }
    case 'step_busy':
      return { status: 'missing' }
    case 'sent':
    case 'queued':
    case 'steered':
    case 'interrupted':
      return { status: 'accepted', sessionId }
    default:
      return { status: 'unknown' }
  }
}

/**
 * Runs the delegation unless one with its id ran, whose card and session it then answers with. One
 * that failed runs again with its id, by which the target computer knows the session it made.
 */
export function dispatchOnce(
  sends: Sends,
  params: RemoteDispatchParams,
  host: {
    dispatch(): Promise<RemoteDispatchResult>
    inspect(hostId: string, sessionId: string): Promise<RemoteSessionInspect>
  },
): Promise<RemoteDispatchResult> {
  const { originSessionId, targetHostId, requestId } = params
  const again = async (answer: string | null): Promise<RemoteDispatchResult> => {
    const made = JSON.parse(answer!) as RemoteDispatchResult
    if (targetHostId === null) return made
    const now = await host.inspect(targetHostId, made.summary.id).catch(() => null)
    return now ? { ...made, summary: { ...made.summary, ...now.summary } } : made
  }
  return sends.onceFor(originSessionId, requestId, host.dispatch, again, (made) =>
    JSON.stringify(made),
  )
}
