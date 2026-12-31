import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { createStore, useStore } from 'zustand'
import { sameFormDraft } from '@shared/form-draft-match'
import type { NewRoutineFormDraft } from '@shared/routine-new-draft'
import {
  DEFAULT_ROUTINE_REPORT_POLICY,
  ROUTINE_NAME_FROM_PROMPT,
  keptRunsOf,
  type RoutineDraft,
  type RoutineView,
} from '@shared/routines'
import { withScheduleTimeZone } from '@shared/schedule'
import { errorMessage, hostAt, isAnswerLost, routineHost } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useRoutinesStore } from '@renderer/stores/routines'

interface Form {
  draft: NewRoutineFormDraft
  discarding: RefObject<boolean>
  setError: (error: string | null) => void
}

interface Progress {
  creating: boolean
  retry: { message: string; check: () => void } | null
}

function newSubmission() {
  let form: Form | null = null
  return {
    progress: createStore<Progress>(() => ({ creating: false, retry: null })),
    current: () => form,
    attach(next: Form) {
      form = next
      return () => {
        form = null
      }
    },
  }
}

// Only in-flight web submissions survive leaving the page, including the delivery write.
const pending = new Map<string, ReturnType<typeof newSubmission>>()

export function useRoutineCreation(form: Form) {
  const key = isWeb ? JSON.stringify([form.draft.hostId, form.draft.key]) : null
  const submission = useMemo(() => (key && pending.get(key)) || newSubmission(), [key])
  const progress = useStore(submission.progress)
  useLayoutEffect(() => submission.attach(form))

  function begin() {
    if (submission.progress.getState().creating || (key && pending.has(key))) return false
    if (key) pending.set(key, submission)
    submission.progress.setState({ creating: true })
    return true
  }

  function finish() {
    if (key) pending.delete(key)
    submission.progress.setState({ creating: false, retry: null })
  }

  async function create(draft: RoutineDraft, hostId: string | null): Promise<RoutineView> {
    const store = useRoutinesStore.getState()
    if (!key) return store.create(draft, hostId)
    const known = new Set(Object.keys(store.byId))
    try {
      return await store.create(draft, hostId)
    } catch (failure) {
      if (!isAnswerLost(failure)) throw failure
      // A failed read is not evidence that the write failed. Retry only the read.
      for (;;) {
        try {
          const list = await hostAt(hostId, 'routines.list', undefined)
          if (list.problem) throw new Error(list.problem.reason, { cause: failure })
          const match = list.routines.find(
            (routine) =>
              routineHost(routine.id) === hostId &&
              !known.has(routine.id) &&
              !routine.syncedFrom &&
              !routine.startedOutside &&
              matchesDraft(routine, draft),
          )
          if (!match) break
          store.receive(match, hostId)
          return match
        } catch (readError) {
          await new Promise<void>((resolve) => {
            const check = () => {
              submission.progress.setState({ retry: null })
              resolve()
            }
            submission.progress.setState({ retry: { message: errorMessage(readError), check } })
          })
        }
      }
      throw failure
    }
  }

  return { ...progress, current: submission.current, begin, create, finish }
}

// The host derives a missing name from the prompt and omits default settings.
function matchesDraft(routine: RoutineView, draft: RoutineDraft): boolean {
  const line =
    draft.prompt
      .split('\n')
      .find((part) => part.trim())
      ?.trim() ?? ''
  const name = draft.name || Array.from(line).slice(0, ROUTINE_NAME_FROM_PROMPT).join('').trimEnd()
  return (
    routine.name === name &&
    routine.prompt === draft.prompt &&
    routine.agentId === draft.agentId &&
    routine.projectPath === draft.projectPath &&
    (routine.botId ?? null) === (draft.botId ?? null) &&
    !!routine.inheritBotAgent === !!draft.inheritBotAgent &&
    !!routine.botFullAccess === !!draft.botFullAccess &&
    !!routine.allowSubsessions === !!draft.allowSubsessions &&
    (routine.permissionMode ?? null) === (draft.botId ? null : (draft.permissionMode ?? null)) &&
    (routine.reportPolicy ?? DEFAULT_ROUTINE_REPORT_POLICY) ===
      (draft.reportPolicy ?? DEFAULT_ROUTINE_REPORT_POLICY) &&
    routine.timeLimitMinutes === draft.timeLimitMinutes &&
    keptRunsOf(routine) === keptRunsOf(draft) &&
    sameFormDraft(routine.trigger.schedule, withScheduleTimeZone(draft.trigger.schedule)) &&
    sameFormDraft(routine.options, draft.options) &&
    sameFormDraft(routine.scope, draft.scope) &&
    sameFormDraft(routine.readRoots ?? [], draft.readRoots ?? [])
  )
}
