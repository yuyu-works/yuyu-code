import { Cancel01Icon, FlowIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { revealSession } from '@renderer/features/sidebar/reveal-session'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostOfPath } from '@renderer/lib/host-paths'
import { openTaskOn } from '@renderer/stores/task-absence'
import { useTasksStore } from '@renderer/stores/tasks'
import {
  movedToRecord,
  openWorkflowRecord,
  recordKnown,
  useWorkflowRecord,
} from './workflow-record'
import './record-notice.css'

/** Said once: the stopped workflows that used to stand over this conversation are in the record. */
export function RecordNotice({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('tasks')
  const since = useWorkflowRecord((s) => s.since)
  const moved = useTasksStore(useShallow((s) => movedToRecord(s.summaries, sessionId, since)))
  const latest = moved[0]
  if (!latest) return null
  const see = () => {
    recordKnown()
    // With the project out of the sidebar's lists, its record is too; the workflow itself is not.
    if (revealSession(sessionId).ok) openWorkflowRecord(latest.id)
    else openTaskOn(latest.id, hostOfPath(latest.projectPath))
  }
  return (
    <div role="status" className="k-recn">
      <Glyph icon={FlowIcon} size={15} className="shrink-0" />
      <span>{t('return.moved', { count: moved.length })}</span>
      <button type="button" className="k-recn__see" onClick={see}>
        {t('return.seeRecord')}
      </button>
      <button
        type="button"
        className="k-recn__close"
        aria-label={t('return.dismiss')}
        title={t('return.dismiss')}
        onClick={recordKnown}
      >
        <Glyph icon={Cancel01Icon} size={13} />
      </button>
    </div>
  )
}
