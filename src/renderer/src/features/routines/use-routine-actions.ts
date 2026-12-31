// What a routine's row and its page do with it. What fails is told to `onError`, which the page
// shows, and cleared by the next thing the user does.

import { useState } from 'react'
import type { RoutineView } from '@shared/routines'
import { errorMessage } from '@renderer/lib/host'
import { useRoutinesStore } from '@renderer/stores/routines'
import { duplicateRoutine, openActiveRun, openLastRun } from './actions'
import { routineUnseenKind } from './model'

export interface RoutineActions {
  toggle: (enabled: boolean) => void
  runNow: () => void
  /** Opens the run at work, or the one that waits for the user. */
  viewActive: () => void
  viewLast: () => void
  stop: () => void
  markRead: () => void
  duplicate: () => void
  /** The session of the run at work is being opened. */
  opening: boolean
  starting: boolean
  /** The run at work is being stopped. */
  stopping: boolean
}

export function useRoutineActions(
  routine: RoutineView,
  onError: (message: string | null) => void,
): RoutineActions {
  const [opening, setOpening] = useState(false)
  const [starting, setStarting] = useState(false)
  const [marking, setMarking] = useState(false)
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null)
  const active = routine.activeRun
  const stopping = active !== null && active.id === stoppingRunId

  const attempt = (work: Promise<unknown>): Promise<void> => {
    onError(null)
    return work.then(
      () => {},
      (error: unknown) => onError(errorMessage(error)),
    )
  }

  return {
    opening,
    starting,
    stopping,
    toggle: (enabled) => void attempt(useRoutinesStore.getState().update(routine.id, { enabled })),
    runNow: () => {
      if (starting) return
      setStarting(true)
      void attempt(useRoutinesStore.getState().runNow(routine.id)).finally(() => setStarting(false))
    },
    viewActive: () => {
      if (!active?.sessionId || opening) return
      setOpening(true)
      void attempt(openActiveRun(routine)).finally(() => setOpening(false))
    },
    viewLast: () => void attempt(openLastRun(routine)),
    stop: () => {
      if (!active || stopping) return
      setStoppingRunId(active.id)
      onError(null)
      useRoutinesStore
        .getState()
        .cancelRun(routine.id, active.id)
        .catch((error: unknown) => {
          setStoppingRunId(null)
          onError(errorMessage(error))
        })
    },
    markRead: () => {
      if (routineUnseenKind(routine) === null || marking) return
      setMarking(true)
      void attempt(useRoutinesStore.getState().markSeen(routine.id)).finally(() =>
        setMarking(false),
      )
    },
    duplicate: () => duplicateRoutine(routine),
  }
}
