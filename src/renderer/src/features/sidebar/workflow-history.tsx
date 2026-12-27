import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock01Icon } from '@hugeicons/core-free-icons'
import type { TaskSummary } from '@shared/workflow'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@renderer/components/ui/dropdown-menu'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostOfPath } from '@renderer/lib/host-paths'
import { sessionTitle, useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'

function RecordItem({ task }: { task: TaskSummary }) {
  const { t, i18n } = useTranslation('tasks')
  const source = useSessionsStore((s) => (task.from ? s.byId[task.from.sessionId] : undefined))
  return (
    <DropdownMenuItem
      className="h-auto! min-h-12! py-1.5!"
      onClick={() => openTaskOn(task.id, hostOfPath(task.projectPath))}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{task.title}</div>
        <div className="truncate text-hint text-tertiary">
          {task.status === 'done'
            ? t('return.complete', { steps: task.steps.length })
            : t('return.cut', { at: task.at ?? 1 })}
          {source && ' · ' + t('return.historySource', { name: sessionTitle(source) })}
        </div>
      </div>
      <span className="text-hint text-tertiary">
        {new Date(task.endedAt ?? task.updatedAt).toLocaleDateString(i18n.language, {
          month: 'short',
          day: 'numeric',
        })}
      </span>
    </DropdownMenuItem>
  )
}

export function WorkflowHistory({ history }: { history: TaskSummary[] }) {
  const { t } = useTranslation('tasks')
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={t('return.history') + ' (' + history.length + ')'}
            title={t('return.history')}
            className="absolute right-14 z-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-hint text-(--muted) tabular-nums hover:bg-(--thread-hover)"
          />
        }
      >
        <Glyph icon={Clock01Icon} size={13} />
        {history.length}
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent className="max-h-80 w-72 overflow-y-auto" align="start">
          <div className="px-2 py-1 text-hint text-tertiary">{t('return.history')}</div>
          {history.map((task) => (
            <RecordItem key={task.id} task={task} />
          ))}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}

const hintKey = 'workflow-history-hint'
const openedAt = Date.now()
let showing = false

export function WorkflowHistoryHint({ history }: { history: TaskSummary[] }) {
  const { t } = useTranslation('tasks')
  const [show, setShow] = useState(false)
  const old = history.some((task) => (task.endedAt ?? task.updatedAt) < openedAt)
  useEffect(() => {
    if (!old || showing || localStorage.getItem(hintKey)) return
    showing = true
    const timer = window.setTimeout(() => setShow(true), 0)
    return () => {
      window.clearTimeout(timer)
      showing = false
    }
  }, [old])
  if (!show || !old) return null
  return (
    <div className="mx-2 mb-1 rounded-lg bg-(--thread-hover) px-2 py-1.5 text-hint text-(--muted)">
      {t('return.hint')}
      <button
        type="button"
        className="ml-1 text-link"
        onClick={() => {
          localStorage.setItem(hintKey, '1')
          setShow(false)
        }}
      >
        {t('return.dismiss')}
      </button>
    </div>
  )
}
