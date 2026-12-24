// What a routine's page changes: its settings are saved at once, its name and prompt are drafts
// until they are left, and stay drafts when the save fails or the page is left before it.

import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  activeRoutineEditingError,
  displayedRoutineFields,
  type RoutineSaveOutcome,
} from '@shared/routine-editing-draft'
import type { RoutineChanges, RoutineView } from '@shared/routines'
import { errorMessage } from '@renderer/lib/host'
import { acquireRoutineDraftSaver, useRoutinesStore } from '@renderer/stores/routines'

export interface RoutineEdits {
  name: string
  prompt: string
  /** The prompt was changed, and nothing is saving it. */
  promptUnsaved: boolean
  /** Why the prompt's last save failed. */
  promptError: string | null
  /** What failed last on the page, whatever it was. */
  error: string | null
  setError: (message: string | null) => void
  save: (changes: RoutineChanges) => void
  editName: (name: string) => void
  saveName: () => void
  cancelName: () => void
  editPrompt: (prompt: string) => void
  savePrompt: () => Promise<RoutineSaveOutcome>
  revertPrompt: (previous: string) => void
}

export function useRoutineEdits(routine: RoutineView): RoutineEdits {
  const [saver] = useState(() => acquireRoutineDraftSaver(routine.id))
  const drafts = useSyncExternalStore(saver.subscribe, saver.getState)
  const [failure, setFailure] = useState<string | null>(null)

  // What another device saves of them meanwhile is no longer a change to keep.
  useEffect(() => {
    saver.syncDraft()
  }, [saver, routine.name, routine.prompt])

  const setError = (message: string | null) => {
    saver.clearErrors()
    setFailure(message)
  }
  return {
    ...displayedRoutineFields(drafts, routine),
    promptUnsaved: drafts.prompt.draft !== null && drafts.prompt.inFlight === 0,
    promptError: drafts.prompt.error,
    error: activeRoutineEditingError(drafts) ?? failure,
    setError,
    save: (changes) => {
      setError(null)
      useRoutinesStore
        .getState()
        .update(routine.id, changes)
        .catch((error: unknown) => setError(errorMessage(error)))
    },
    editName: (name) => saver.edit('name', name),
    saveName: () => {
      setFailure(null)
      void saver.commit('name')
    },
    cancelName: () => {
      setFailure(null)
      void saver.cancelName()
    },
    editPrompt: (prompt) => saver.edit('prompt', prompt),
    savePrompt: () => {
      setFailure(null)
      return saver.commit('prompt')
    },
    revertPrompt: (previous) => {
      setFailure(null)
      void saver.revertPrompt(previous)
    },
  }
}
