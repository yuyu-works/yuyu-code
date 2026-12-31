import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { createStore, useStore } from 'zustand'
import { isPortError } from '@shared/port-rpc'
import type { NewRoutineFormDraft } from '@shared/routine-new-draft'
import { isAnswerLost } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useViewStore, type MainView } from '@renderer/stores/view'

// The saved snapshot includes this id so an older completion cannot clear an
// identical draft or navigate away from it. It never goes to the host.
export type CreationDraft = NewRoutineFormDraft & { draftId?: number }

interface Form {
  draft: CreationDraft
  discarding: RefObject<boolean>
  setError: (error: string | null) => void
}

function newSubmission(page: MainView | null) {
  let form: Form | null = null
  const progress = createStore(() => ({ creating: false, noReply: false }))
  return {
    id: page ? ++nextId : undefined,
    progress,
    current: () => (!page || useViewStore.getState().main === page ? form : null),
    attach(next: Form) {
      form = next
      return () => {
        form = null
      }
    },
    lostReply(error: unknown) {
      if (!page || !isAnswerLost(error) || (isPortError(error) && error.data === 'not_sent'))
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

// Each explicit New, copy or template opens a new page. Sidebar and history
// restore the original page, so the drafts live just as long as that page.
let nextId = 0
const pages = new WeakMap<MainView, ReturnType<typeof newPage>>()

function newPage(page: MainView | null, key: string) {
  const drafts = new Map<string, ReturnType<typeof newSubmission>>()
  return {
    key: page ? ++nextId : key,
    draftFor(entry: string, hostId: string | null) {
      // In the all-computers view the target can change without changing the entry key.
      const scope = page ? JSON.stringify([entry, hostId]) : key
      let draft = drafts.get(scope)
      if (!draft) {
        draft = newSubmission(page)
        drafts.set(scope, draft)
      }
      return draft
    },
    cancel() {
      if (page) pages.delete(page)
    },
  }
}

export function useRoutineDraft(key: string) {
  const page = useViewStore((s) => (isWeb ? s.main : null))
  return useMemo(() => {
    if (!page) return newPage(null, key)
    let stored = pages.get(page)
    if (!stored) {
      stored = newPage(page, key)
      pages.set(page, stored)
    }
    return stored
  }, [key, page])
}

export function useRoutineCreation(submission: ReturnType<typeof newSubmission>, form: Form) {
  useLayoutEffect(() => submission.attach(form))
  return useStore(submission.progress)
}
