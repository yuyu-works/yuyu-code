import { useTranslation } from 'react-i18next'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { TaskView } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, runningFor } from '@renderer/lib/format'
import { hostOfPath } from '@renderer/lib/host-paths'
import { sessionTitle } from '@renderer/stores/sessions'
import { openSession } from '@renderer/stores/view'
import { DeliverableRows } from './deliverables'
import { latestRound, stepTitle } from './model'
import { TaskRing } from './task-ring'
import { StartedFrom } from './timeline'
import { useWorkflowSource } from './use-workflow-source'
import { ReturnLink } from './workflow-return'

export function ReturnTimeline({
  view,
  onSelectStep,
}: {
  view: TaskView
  onSelectStep: (id: string) => void
}) {
  const { t } = useTranslation('tasks')
  const source = useWorkflowSource(view)
  const host = hostOfPath(view.projectPath)
  const ended = view.status !== 'running'
  const outputs = view.deliverables ?? []
  return (
    <div className="@container w-full">
      <div className="mx-auto grid max-w-5xl gap-6 @min-[48rem]:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <header className="flex items-start gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-(--thread-hover)">
              <TaskRing size={23} task={view} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="mb-1 truncate text-lg font-semibold" title={view.title}>
                {view.title}
              </h2>
              <StartedFrom view={view} />
            </div>
          </header>
          <p className="text-small whitespace-pre-wrap text-(--thread-muted)">{view.text}</p>
          <ol className="divide-y divide-(--thread-line) overflow-hidden rounded-xl border border-(--thread-line)">
            {view.steps.map((step, index) => {
              const round = latestRound(view, step.id)
              const agent = round?.by?.agentId ?? step.agentId
              const active =
                step.state === 'running' || step.state === 'needs_you' || step.state === 'error'
              const waiting = step.state === 'needs_you' || step.state === 'error'
              const label =
                step.state === 'done'
                  ? t('state.done')
                  : ended
                    ? index + 1 === view.at
                      ? t('return.stoppedShort')
                      : t('return.skipped')
                    : waiting
                      ? t('return.waiting')
                      : active
                        ? t('state.running')
                        : t('state.waiting')
              const detail =
                step.question ||
                round?.note ||
                step.generatedTitle ||
                view.workflow.steps.find((item) => item.id === step.id)?.prompt
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    onClick={() => onSelectStep(step.id)}
                    className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-(--thread-hover)"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--thread-chip) text-hint tabular-nums">
                      {agent ? (
                        <AgentMark agent={agent} hostId={round?.hostId ?? host} size={16} />
                      ) : (
                        String(index + 1).padStart(2, '0')
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label font-medium">
                        {stepTitle(view.workflow, step.id, step.name)}
                      </span>
                      {detail && (
                        <span className="block truncate text-small text-(--thread-muted)">
                          {detail}
                        </span>
                      )}
                    </span>
                    <span
                      className={
                        waiting && !ended
                          ? 'text-hint text-warning'
                          : 'text-hint text-(--thread-faint)'
                      }
                    >
                      {step.endedAt && step.startedAt
                        ? runningFor(step.endedAt - step.startedAt)
                        : label}
                    </span>
                    <Glyph icon={ArrowRight01Icon} size={13} className="text-(--thread-faint)" />
                  </button>
                </li>
              )
            })}
          </ol>
          {view.notes.map((note) => (
            <p key={note.at} className="text-small whitespace-pre-wrap text-(--thread-muted)">
              {note.text}
            </p>
          ))}
          <ReturnLink task={view} />
        </div>
        <aside className="flex min-w-0 flex-col gap-3 text-small">
          {!!outputs.length && (
            <>
              <h3 className="font-medium">
                {t('return.output')} <span className="text-(--thread-faint)">{outputs.length}</span>
              </h3>
              <DeliverableRows
                deliverables={outputs}
                panel={view.id}
                projectPath={view.projectPath}
                local={host === null}
                className="rounded-xl border border-(--thread-line) p-2"
              />
            </>
          )}
          <h3 className="font-medium">{t('return.origin')}</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-2 rounded-xl border border-(--thread-line) px-3 py-3 text-(--thread-muted)">
            {source && (
              <>
                <dt>{t('return.source')}</dt>
                <dd className="truncate text-right">
                  <button
                    className="max-w-full truncate text-link"
                    onClick={() => openSession(source.id, source.projectPath)}
                  >
                    {sessionTitle(source)}
                  </button>
                </dd>
              </>
            )}
            <dt>{t('return.started')}</dt>
            <dd className="text-right tabular-nums">{clockTime(view.createdAt)}</dd>
            {view.branch && (
              <>
                <dt>{t('return.branch')}</dt>
                <dd className="truncate text-right" title={view.branch}>
                  {view.branch}
                </dd>
              </>
            )}
          </dl>
        </aside>
      </div>
    </div>
  )
}
