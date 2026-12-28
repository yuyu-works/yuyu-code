import { useMemo } from 'react'
import { SparklesIcon, UserIcon } from '@hugeicons/core-free-icons'
import { motion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { NESTED_STEP, TREE_LINE_OFFSET } from '@shared/sidebar-tree'
import type { TaskStepSummary, TaskSummary, TaskView } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Glyph } from '@renderer/features/shell/glyph'
import { stepAgent } from '@renderer/features/tasks/step-lines'
import { StepTitleDisplay } from '@renderer/features/tasks/step-title'
import { useStepTitleParts } from '@renderer/features/tasks/use-step-title'
import { hostOfPath } from '@renderer/lib/host-paths'
import { openTask } from '@renderer/stores/view'
import { rowVariants } from './row-exit'
import { RowBody } from './session-indicator'
import { TreeLine } from './tree-line'

/** A step that has not started, after the ones that did: there is no session to open yet, so it opens the workflow. */
export function StepAheadRow({
  task,
  view,
  step,
  base,
  indent,
  last,
}: {
  task: TaskSummary
  view: TaskView | undefined
  step: TaskStepSummary
  base: number
  indent: boolean
  last: boolean
}) {
  const { t } = useTranslation('tasks')
  const id = `${task.id}/${step.id}`
  const variants = useMemo(() => rowVariants(id), [id])
  const parts = useStepTitleParts({ density: 'tree', step, task, view })
  const yours = view?.workflow.steps.find((item) => item.id === step.id)?.by === 'you'
  const agent = yours ? null : stepAgent(step, view)
  return (
    <motion.li
      className="relative flex flex-col"
      variants={variants}
      initial={false}
      animate="shown"
      exit="exit"
    >
      <div className="ui-as-chat-row" data-indent={indent || undefined}>
        <button
          type="button"
          className="ui-as-side__item ui-as-chat-row__link"
          data-sidebar-row=""
          tabIndex={-1}
          aria-label={t('row.step', { step: parts.full, task: task.title })}
          onClick={() => openTask(task.id)}
          style={{ paddingLeft: base + NESTED_STEP }}
        >
          <RowBody>
            <span className="ui-as-chat-row__logo relative text-(--faint)">
              {agent ? (
                <AgentMark
                  agent={agent.agentId}
                  size={14}
                  hostId={agent.hostId ?? hostOfPath(task.projectPath)}
                  className="opacity-50 grayscale"
                />
              ) : (
                <Glyph icon={yours ? UserIcon : SparklesIcon} size={14} />
              )}
            </span>
            <span className="ui-as-side__text min-w-0 flex-1 overflow-hidden">
              <StepTitleDisplay parts={{ ...parts, suffix: '' }} />
            </span>
          </RowBody>
        </button>
      </div>
      <TreeLine last={last} left={base + TREE_LINE_OFFSET} />
    </motion.li>
  )
}
