import { createContext, useContext } from 'react'
import {
  classifyOverviewAnswerError,
  type OverviewAnswerHint,
  type OverviewAnswerResolution,
} from '@shared/overview-own-answer'

export type OverviewAnswerFinalResolution = Exclude<OverviewAnswerResolution, 'pending'>

export interface OverviewAnswerObserver {
  /**
   * Starts tracking an answer request sent from Overview and returns a callback to report its
   * final outcome (`succeeded`, `answered_elsewhere`, or `failed`).
   */
  begin(
    hint?: OverviewAnswerHint,
    note?: string,
  ): (resolution: OverviewAnswerFinalResolution) => void
}

export const OverviewAnswerObserverContext = createContext<OverviewAnswerObserver | null>(null)

export function useOverviewAnswerObserver(): OverviewAnswerObserver | null {
  return useContext(OverviewAnswerObserverContext)
}

/** Runs an answer request while reporting its outcome to an enclosing Overview observer, if any. */
export async function observeOverviewAnswer<T>(
  observer: OverviewAnswerObserver | null,
  request: () => Promise<T>,
  options?: {
    hint?: OverviewAnswerHint
    note?: string
    isSuccess?: (value: T) => boolean
  },
): Promise<T> {
  const finish = observer?.begin(options?.hint, options?.note)
  try {
    const value = await request()
    finish?.(options?.isSuccess && !options.isSuccess(value) ? 'failed' : 'succeeded')
    return value
  } catch (error) {
    finish?.(classifyOverviewAnswerError(error))
    throw error
  }
}
