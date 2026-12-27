import { memo } from 'react'
import {
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  MinusSignCircleIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Glyph } from '@renderer/features/shell/glyph'
import { DeliverableRows } from '@renderer/features/tasks/deliverables'
import { runningFor } from '@renderer/lib/format'
import { cn } from '@renderer/lib/utils'
import { agentName } from '@renderer/stores/agents'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { useEntry, useEntryAnimation } from '../use-thread'
import { useHasWorkflowCard } from './use-workflow-card'
import { WorkflowReturnCard } from './workflow-return-card'
import type { EntryProps } from './basic'
import { WrittenWorkflow } from './written-workflow'

const ENDED = {
  done: { icon: CheckmarkCircle02Icon, tone: 'text-success' },
  dropped: { icon: MinusSignCircleIcon, tone: 'text-tertiary' },
  cancelled: { icon: CancelCircleIcon, tone: 'text-tertiary' },
} as const

/**
 * Where a task this conversation started came back: a quiet block with how it ended, Open task
 * and what it delivered; for a workflow the agent wrote that worked, its chart with Save as my
 * workflow and Publish to the Marketplace.
 */
export const TaskDeliveryEntry = memo(function TaskDeliveryEntry({
  sessionId,
  entryId,
}: EntryProps) {
  const { t } = useTranslation('session')
  const entry = useEntry(sessionId, entryId, 'task_delivery')
  const animation = useEntryAnimation(sessionId, entryId)
  const summary = useSessionsStore((s) => s.byId[sessionId])
  const inPlace = useHasWorkflowCard(sessionId, entry?.taskId)
  if (!entry || !summary) return null
  const hostId = hostOfSession(summary)
  if (inPlace) return null
  if (entry.heldForUser)
    return (
      <WorkflowReturnCard
        sessionId={sessionId}
        taskId={entry.taskId}
        hostId={hostId}
        delivery={entry}
      />
    )
  const ended = ENDED[entry.status]
  return (
    <section
      className={cn(
        'my-1 flex min-w-0 flex-col gap-2.5 rounded-xl bg-(--thread-hover) px-3.5 py-3',
        animation,
      )}
    >
      <header className="flex min-w-0 items-center gap-2 text-small">
        <Glyph icon={ended.icon} size={15} className={cn('shrink-0', ended.tone)} />
        <span className="min-w-0 flex-1 truncate font-medium text-(--thread-ink)">
          {t(`workflow.delivery.${entry.status}`, {
            count: entry.steps,
            time: runningFor(entry.durationMs),
          })}
        </span>
        <button
          type="button"
          className="shrink-0 text-link hover:underline"
          onClick={() => openTaskOn(entry.taskId, hostId)}
        >
          {t('workflow.delivery.openTask')}
        </button>
      </header>
      <DeliverableRows
        deliverables={entry.deliverables}
        panel={sessionId}
        projectPath={summary.projectPath}
        local={hostId === null}
        className="pl-6"
      />
      {entry.written && (
        <WrittenWorkflow
          sessionId={sessionId}
          entry={entry}
          hostId={hostId}
          agent={agentName(entry.written.agentId, hostId)}
        />
      )}
    </section>
  )
})
