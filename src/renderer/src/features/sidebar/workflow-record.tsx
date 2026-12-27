import { useEffect, useRef } from 'react'
import { FlowIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TaskSummary } from '@shared/workflow'
import { lazySoon } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Glyph } from '@renderer/features/shell/glyph'
import { openWorkflowRecord, useWorkflowRecord } from '@renderer/features/tasks/workflow-record'
import './workflow-record.css'

const RecordList = lazySoon(() =>
  import('./workflow-record-list').then((module) => ({ default: module.RecordList })),
)

/** The workflows of a project that ended, behind a count at the end of the project's row. */
export function WorkflowRecord({ tasks }: { tasks: TaskSummary[] }) {
  const { t } = useTranslation('tasks')
  const button = useRef<HTMLButtonElement>(null)
  const open = useWorkflowRecord((s) => s.open !== null && tasks.some(({ id }) => id === s.open))
  useEffect(() => {
    if (open) button.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const name = t('return.history')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => openWorkflowRecord(next ? (tasks[0]?.id ?? null) : null)}
    >
      <PopoverTrigger
        render={
          <button
            ref={button}
            type="button"
            className="k-rec"
            title={name}
            aria-label={t('return.historyCount', { count: tasks.length })}
          />
        }
      >
        <Glyph icon={FlowIcon} size={14} />
        {tasks.length}
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        alignOffset={-8}
        aria-label={name}
        className="k-recs"
      >
        <PartBoundary>
          <RecordList tasks={tasks} />
        </PartBoundary>
      </PopoverContent>
    </Popover>
  )
}
