import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FlowIcon } from '@hugeicons/core-free-icons'
import type { TaskSummary, TaskView } from '@shared/workflow'
import { unarchiveSession } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import {
  newSessionDraftId,
  readDraft,
  writeDraft,
} from '@renderer/features/session/composer/drafts'
import { Glyph } from '@renderer/features/shell/glyph'
import { errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hydrateSessionSummaryResult } from '@renderer/stores/archived-sessions'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { useWorkflowSource } from './use-workflow-source'
import { sessionTitle } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { openNewSession, openSession } from '@renderer/stores/view'
import { TaskRing } from './task-ring'

export function WorkflowTabs({
  task,
  selected,
}: {
  task: TaskSummary
  selected: 'source' | 'workflow'
}) {
  const { t } = useTranslation('tasks')
  const source = useWorkflowSource(task)
  if (task.from === null) return null
  const name = source ? sessionTitle(source) : t('return.source')
  const progress =
    task.status === 'running' && task.steps.length ? ` ${task.at ?? 1}/${task.steps.length}` : ''
  return (
    <div className="app-region-no-drag min-w-0 max-w-full">
      <SegmentedControl
        variant="tray"
        size="sm"
        value={selected}
        aria-label={t('return.tabs')}
        onChange={(value) => {
          if (value === 'source' && source) openSession(source.id, source.projectPath)
          if (value === 'workflow') openTaskOn(task.id, hostOfPath(task.projectPath))
        }}
        options={[
          {
            value: 'source',
            disabled: !source,
            label: (
              <span className="block max-w-44 truncate" title={name}>
                {name}
              </span>
            ),
          },
          {
            value: 'workflow',
            icon: <TaskRing task={task} size={13} />,
            label: (
              <span className="tabular-nums">
                {t('return.workflow')}
                {progress}
                {(task.needsYou || task.error) && task.status === 'running'
                  ? ' · ' + t('return.waiting')
                  : ''}
              </span>
            ),
          },
        ]}
      />
    </div>
  )
}

export function ReturnLink({ task }: { task: TaskSummary }) {
  const source = useWorkflowSource(task)
  const { t } = useTranslation('tasks')
  if (!source) return null
  return (
    <button
      type="button"
      onClick={() => openSession(source.id, source.projectPath)}
      className="mx-auto flex max-w-full items-center gap-1.5 truncate rounded-lg bg-(--thread-chip) px-3 py-1.5 text-small text-(--thread-muted) hover:text-(--thread-ink)"
    >
      <Glyph icon={FlowIcon} size={14} />
      <span className="truncate">
        {t(task.status === 'running' ? 'return.returnTo' : 'return.back', {
          name: sessionTitle(source),
        })}
      </span>
    </button>
  )
}

export function WorkflowSourceNotice({ task, view }: { task: TaskSummary; view?: TaskView }) {
  const { t } = useTranslation('tasks')
  const hostId = hostOfPath(task.projectPath)
  const computer = useOtherHost(hostId)
  const offline = isAway(computer?.connection ?? null)
  const source = useWorkflowSource(task)
  const id = task.from?.sessionId
  const [lookup, setLookup] = useState<{ id: string; state: string }>()
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!id || source || offline) return
    let active = true
    void hydrateSessionSummaryResult(id, hostId, { force: true }).then((result) => {
      if (active) setLookup({ id, state: result.status })
    })
    return () => {
      active = false
    }
  }, [id, hostId, source, offline, attempt])
  const restore = async () => {
    if (!source || busy) return
    setBusy(true)
    try {
      await unarchiveSession(source)
      openSession(source.id, source.projectPath)
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const carry = () => {
    if (!view) return
    const draft = newSessionDraftId({ projectPath: task.projectPath })
    const outputs = (view.deliverables ?? []).map((item) => {
      switch (item.kind) {
        case 'pull_request':
          return item.url
        case 'file':
          return item.title + ' — ' + item.path
        case 'link':
          return item.title + ' — ' + item.url
        case 'document':
          return item.title + ' (artifact_id: ' + item.artifactId + ')'
      }
    })
    const line = [
      t('return.draft', { title: task.title }),
      ...outputs,
      'get_task: ' + task.id,
    ].join('\n')
    const existing = readDraft(draft)
    if (!existing.includes(line)) writeDraft(draft, [existing, line].filter(Boolean).join('\n\n'))
    openNewSession(task.projectPath, null, false, hostId)
    emitAppEvent({ kind: 'draft-written', draft, focus: true })
  }
  if (task.from === null || (!offline && source && source.archivedAt == null)) return null
  const state = id && lookup?.id === id ? lookup.state : undefined
  if (!offline && !source && id && !state) return null
  const unknown = !source && id && state !== 'not_found'
  return (
    <div className="mx-5 mt-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl bg-(--thread-hover) px-3 py-2 text-small">
      {offline ? (
        <div>
          <strong>{t('return.offline', { name: computer?.name })}</strong> {t('return.snapshot')}
        </div>
      ) : source ? (
        <>
          <div className="min-w-0 flex-1">
            <strong>{t('return.archived')}</strong> {t('return.restoreBody')}
          </div>
          <Button variant="outline" size="xs" disabled={busy} onClick={() => void restore()}>
            {t('return.restore')}
          </Button>
        </>
      ) : unknown ? (
        <>
          {t('return.checkSource')}
          <Button variant="quiet" size="xs" onClick={() => setAttempt((n) => n + 1)}>
            {t('page.retry')}
          </Button>
        </>
      ) : (
        <>
          <span className="flex-1">{id ? t('return.deleted') : t('return.missing')}</span>
          <Button variant="outline" size="xs" disabled={!view} onClick={carry}>
            {t('return.carry')}
          </Button>
        </>
      )}
    </div>
  )
}
