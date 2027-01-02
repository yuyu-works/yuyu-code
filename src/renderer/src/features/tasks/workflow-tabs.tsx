import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TaskSummary } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hostOfSession, sessionTitle } from '@renderer/stores/sessions'
import { openTaskOn } from '@renderer/stores/task-absence'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { openSession } from '@renderer/stores/view'
import { stepAt } from './current-step'
import { TaskRing } from './task-ring'
import type { SourceState } from './use-workflow-source'
import './workflow-tabs.css'

type Half = 'source' | 'workflow'

/** What is not as usual about the conversation, beside its name. */
const TAGS = {
  archived: 'return.tab.archived',
  away: 'return.tab.offline',
  deleted: 'return.tab.deleted',
  missing: 'return.tab.missing',
} as const

const tagOf = (kind: SourceState['kind']) => (kind in TAGS ? TAGS[kind as keyof typeof TAGS] : null)

/** The half just left by a click: each page draws its own switch, and the new one glides from it. */
let left: { taskId: string; half: Half } | null = null

/** A conversation and the workflow it started, in the title's place: it only goes between the two. */
export function WorkflowTabs({
  task,
  source,
  selected,
  onLost,
}: {
  task: TaskSummary
  source: SourceState
  selected: Half
  /** With the conversation gone, its half shows what is left to do about it on this same page. */
  onLost?: (shown: boolean) => void
}) {
  const { t } = useTranslation('tasks')
  const [from, setFrom] = useState(() => (left?.taskId === task.id ? left.half : null))
  useEffect(() => {
    left = null
    const frame = requestAnimationFrame(() => setFrom(null))
    return () => cancelAnimationFrame(frame)
  }, [])
  const session = 'session' in source ? source.session : undefined
  const lost = source.kind === 'deleted' || source.kind === 'missing'
  const name = session ? sessionTitle(session) : t('return.source')
  const tag = tagOf(source.kind)
  const id = task.from?.sessionId
  const running = task.status === 'running'
  const go = (to: Half) => {
    if (lost) return onLost?.(to === 'source')
    left = { taskId: task.id, half: selected }
    if (to === 'workflow') return openTaskOn(task.id, hostOfPath(task.projectPath))
    if (session) openSessionHome(session)
    else if (id) openSession(id, task.projectPath)
  }
  return (
    <SegmentedControl
      variant="tray"
      kind="tabs"
      className="k-tabs app-region-no-drag"
      value={from ?? selected}
      aria-label={t('return.tabs')}
      onChange={go}
      options={[
        {
          value: 'source',
          icon: session && (
            <AgentMark
              agent={session.agentId}
              size={14}
              hostId={hostOfSession(session)}
              className="k-tabs__mark"
            />
          ),
          label: (
            <span className="k-tabs__label">
              <span title={name}>{name}</span>
              {tag && <em>{t(tag)}</em>}
            </span>
          ),
        },
        {
          value: 'workflow',
          icon: <TaskRing task={task} size={14} />,
          label: (
            <span className="k-tabs__label">
              {running
                ? t('return.tab.running', { at: stepAt(task), total: task.steps.length })
                : t(task.status === 'done' ? 'return.tab.done' : 'return.tab.stopped')}
              {running && (task.error || task.needsYou) && (
                <em data-tone={task.error ? 'bad' : 'wait'}>
                  {t(task.error ? 'page.stuck' : 'return.waiting')}
                </em>
              )}
            </span>
          ),
        },
      ]}
    />
  )
}
