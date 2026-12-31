import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { createStore, useStore } from 'zustand'
import { isPortError } from '@shared/port-rpc'
import type { NewRoutineFormDraft } from '@shared/routine-new-draft'
import { isAnswerLost } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { getNewRoutineDraft } from '@renderer/stores/routines'
import { useViewStore, type MainView } from '@renderer/stores/view'

// Only the in-memory draft carries this identity. Copies and templates start without it.
export type CreationDraft = NewRoutineFormDraft & {
  draftId?: number
  submissions?: Map<string | null, ReturnType<typeof newSubmission>>
}

interface Form {
  view: MainView | null
  draft: CreationDraft
  discarding: RefObject<boolean>
  setError: (error: string | null) => void
}

function newSubmission() {
  let form: Form | null = null
  const progress = createStore(() => ({ creating: false, noReply: false }))
  return {
    progress,
    current: () => (!form?.view || useViewStore.getState().main === form.view ? form : null),
    attach(next: Form) {
      form = next
      return () => {
        if (form === next) form = null
      }
    },
    lostReply(error: unknown) {
      if (!isWeb || !isAnswerLost(error) || (isPortError(error) && error.data === 'not_sent'))
        return false
      progress.setState({ noReply: true })
      return true
    },
    begin() {
      if (progress.getState().creating) return false
      progress.setState({ creating: true, noReply: false })
      return true
    },
  }
}

let nextId = 0

// History can show the same saved draft on different pages. Only the form remounts.
function newPage(
  key: string,
  fixedHost: string | null | undefined,
  view: MainView | null = useViewStore.getState().main,
) {
  const saved: CreationDraft | null = getNewRoutineDraft(key, fixedHost)
  const submissions =
    saved?.submissions ?? new Map<string | null, ReturnType<typeof newSubmission>>()
  return {
    key: view ? ++nextId : key,
    view,
    saved,
    identity: view ? { draftId: saved?.draftId ?? ++nextId, submissions } : {},
    draftFor(hostId: string | null) {
      // The all-computers form can change targets while a request is pending.
      const target = view ? hostId : null
      let submission = submissions.get(target)
      if (!submission) {
        submission = newSubmission()
        submissions.set(target, submission)
      }
      return submission
    },
  }
}

export function useRoutineDraft(
  key: string,
  fixedHost: string | null | undefined,
  rendered?: MainView,
) {
  const page = isWeb ? rendered : null
  return useMemo(() => newPage(key, fixedHost, page), [key, fixedHost, page])
}

export function useRoutineCreation(submission: ReturnType<typeof newSubmission>, form: Form) {
  useLayoutEffect(() => submission.attach(form))
  return useStore(submission.progress)
}
