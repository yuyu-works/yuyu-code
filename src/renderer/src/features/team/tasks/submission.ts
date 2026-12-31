import type { TeamSummary } from '@shared/teams'
import { useTeamsStore } from '@renderer/stores/teams'
import { placeOf, useViewStore } from '@renderer/stores/view'
import { useTaskStore, type ResultDraft, type TaskDraft } from './store'

type Submission = { projectId: string } & (
  | { page: 'new' | 'edit'; taskId?: string; draftId?: string; draft: TaskDraft | undefined }
  | { page: 'result'; taskId: string; attemptId: string; draft: ResultDraft | undefined }
)

/** A receipt belongs to one member, one visit to a page and one draft on it. */
export function watchSubmission(
  { teamId, instanceId, myAccountId }: TeamSummary,
  form: Submission,
) {
  const signedIn = () => {
    const current = useTeamsStore.getState().snapshot?.byTeamId[teamId]?.summary
    return (
      current?.instanceId === instanceId &&
      current.myAccountId === myAccountId &&
      current.connection !== 'signed-out'
    )
  }
  const page = placeOf(useViewStore.getState())
  let stayed =
    page.kind === 'team-tasks' &&
    page.teamId === teamId &&
    page.projectId === form.projectId &&
    page.taskId === form.taskId &&
    page.page === form.page
  // History can restore the very same page object. A member can also switch away and back.
  const stopPage = useViewStore.subscribe((state) => {
    if (placeOf(state) !== page) stayed = false
  })
  let sameMember = signedIn()
  const stopMember = useTeamsStore.subscribe(() => {
    if (!signedIn()) sameMember = false
  })
  return {
    // A toast may be clicked after the subscriptions have been removed.
    isMine: () => sameMember && signedIn(),
    get stayed() {
      return stayed
    },
    get unchanged() {
      // Each keystroke replaces the stored draft. Suggestions are outside its identity.
      const state = useTaskStore.getState()
      return form.page === 'result'
        ? state.resultDrafts[form.attemptId] === form.draft
        : state.taskDrafts[form.draftId ?? form.taskId ?? form.projectId] === form.draft
    },
    stop() {
      stopPage()
      stopMember()
    },
  }
}
