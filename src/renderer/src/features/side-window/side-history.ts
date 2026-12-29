// Only the side window offers rename and undoable deletion. Load them with that window.
import { deleteSession, renameSession } from '@renderer/app/actions'
import { undoToast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import { pageIsKept } from '@renderer/stores/kept-page'
import { sideChatsOf, useSessionsStore } from '@renderer/stores/sessions'
import { askedAmong, useSidesStore } from '@renderer/stores/sides'
import { newSide, pickSide, sideName, tellSideError } from './side-actions'

/** How long a deleted side chat can be brought back. */
const UNDO_MS = 6_000

export function nameSide(sideId: string, title: string): void {
  const mainId = useSessionsStore.getState().byId[sideId]?.side?.of
  if (pageIsKept(sideId) || (mainId !== undefined && pageIsKept(mainId))) return
  const name = title.trim()
  if (name) renameSession(sideId, name).catch(tellSideError)
}

/** Deletes a side chat once it can no longer be brought back. */
export function deleteSide(sessionId: string, sideId: string): void {
  const { byId } = useSessionsStore.getState()
  if (pageIsKept(sessionId) || pageIsKept(sideId) || byId[sideId]?.side?.of !== sessionId) return
  const back = (): void =>
    useSidesStore.setState((s) => ({ leaving: s.leaving.filter((id) => id !== sideId) }))
  useSidesStore.setState((s) => ({ leaving: [...s.leaving, sideId] }))
  const [next] = askedAmong(sideChatsOf(byId, sessionId), useSidesStore.getState().leaving)
  if (next) pickSide(sessionId, next.id)
  else newSide(sessionId)
  let kept = false
  undoToast(
    { title: i18n.t('session:side.deleted', { name: sideName(byId[sideId]) }) },
    {
      label: i18n.t('common:actions.undo'),
      onClick: () => {
        kept = true
        back()
        pickSide(sessionId, sideId)
      },
    },
    {
      duration: UNDO_MS,
      onDismiss: () => {
        if (kept) return
        if (
          pageIsKept(sessionId) ||
          pageIsKept(sideId) ||
          useSessionsStore.getState().byId[sideId]?.side?.of !== sessionId
        )
          return back()
        deleteSession(sideId).catch(tellSideError).finally(back)
      },
    },
  )
}
