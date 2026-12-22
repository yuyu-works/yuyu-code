import { ArrowMoveUpLeftIcon } from '@hugeicons/core-free-icons'
import type { SessionSummary } from '@shared/agent-host'
import { canShowAtTopLevel } from '@shared/session-top-level'
import { setSessionTopLevel } from '@renderer/app/actions'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { listedSubSessions, sessionTitle } from '@renderer/stores/sessions'
import { settle } from './session-menu-model'

type ById = Record<string, SessionSummary>

export function canMoveToTopLevel(byId: ById, summary: SessionSummary): boolean {
  return canShowAtTopLevel(summary, summary.parentId ? byId[summary.parentId] : undefined)
}

/** The sub-sessions a session lists that may leave it. */
export function movableSubSessions(byId: ById, sessionId: string): SessionSummary[] {
  return listedSubSessions(byId, sessionId).filter((child) => canMoveToTopLevel(byId, child))
}

/** Shows sub-sessions at the top level, with an Undo that puts each back under its parent. */
export function moveToTopLevelWithUndo(summaries: readonly SessionSummary[]): void {
  const ids = summaries.map((summary) => summary.id)
  void settle(ids, (id) => setSessionTopLevel(id, true)).then(({ done, errors }) => {
    const error = errors.length > 0 ? errorMessage(errors[0]) : null
    if (done.length === 0) {
      if (error) toast(error)
      return
    }
    const label = error
      ? i18n.t('yuyu:topLevel.movedSome', { done: done.length, total: ids.length, error })
      : summaries.length === 1
        ? i18n.t('yuyu:topLevel.moved', { title: sessionTitle(summaries[0]!) })
        : i18n.t('yuyu:topLevel.movedMany', { count: done.length })
    const undo = () => {
      void settle(done, (id) => setSessionTopLevel(id, false)).then(({ errors: failed }) => {
        if (failed.length > 0) toast(errorMessage(failed[0]))
      })
    }
    toast(
      label,
      { label: i18n.t('sidebar:row.undo'), onClick: undo },
      { icon: ArrowMoveUpLeftIcon },
    )
  })
}
