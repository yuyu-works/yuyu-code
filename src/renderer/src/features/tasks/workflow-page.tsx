// A workflow's own page: what it does and where it came from, its steps with what each said, and
// beside them what it made. It is drawn from the summary every list holds, so it shows at once and
// also while its computer is away; the full view fills in what the steps said and handed in.

import { useEffect, type ReactNode } from 'react'
import { ArrowRight01Icon, Message01Icon, SparklesIcon, UserIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { githubReferenceOf, type GitHubReference } from '@shared/git'
import type { SessionSummary } from '@shared/agent-host'
import type { TaskStepSummary, TaskSummary, TaskView } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { GlideList } from '@renderer/components/glide-list'
import { useReferenceData } from '@renderer/features/git/gh-reference-data'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, runningFor } from '@renderer/lib/format'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { agentName } from '@renderer/stores/agents'
import { loadReference } from '@renderer/stores/git'
import { sessionTitle, useSessionsStore } from '@renderer/stores/sessions'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { taskPanel } from '@renderer/stores/view'
import { currentStep, stepAt } from './current-step'
import { dayTime, endedText } from './ended-text'
import { latestRound, stepTitle, stuckText, workflowTitle } from './model'
import { OutputRows } from './outputs'
import { useOutputs } from './use-outputs'
import { firstLine, stepAgent, stepDoing, stepLook, stepPurpose, stepReport } from './step-lines'
import { TaskRing } from './task-ring'
import type { SourceState } from './use-workflow-source'
import { withPart } from './with-part'
import './workflow-page.css'

const MINUTE = 60_000

interface PageProps {
  task: TaskSummary
  view: TaskView | undefined
  source: SourceState
}

export function WorkflowPage({
  task,
  view,
  source,
  openStepId,
  onSelectStep,
}: PageProps & {
  /** The step whose details are open beside the page. */
  openStepId: string | null
  onSelectStep: (stepId: string) => void
}) {
  const { t } = useTranslation('tasks')
  return (
    <>
      <div className="k-wfp__main">
        <header className="k-wfp__head">
          <span className="k-wfp__tile">
            <TaskRing task={task} size={24} />
          </span>
          <div>
            <h1>{task.title}</h1>
            <p>
              <Standing task={task} view={view} source={source} />
            </p>
          </div>
        </header>
        {task.from === null && view?.text && <p className="k-wfp__asked">{view.text}</p>}
        <GlideList
          rows=".k-wfs:not(:disabled, [aria-pressed='true'])"
          className="k-wfp__card"
          glideClassName="rounded-none bg-(--thread-hover)"
        >
          {task.steps.map((step) => (
            <StepRow
              key={step.id}
              task={task}
              step={step}
              view={view}
              away={source.kind === 'away'}
              open={openStepId === step.id}
              onSelect={onSelectStep}
            />
          ))}
        </GlideList>
        {view?.notes.map((note) => (
          <p key={note.at} className="k-wfp__note">
            <span>{note.text}</span>
            <small>{t('timeline.noteAdded', { time: clockTime(note.at) })}</small>
          </p>
        ))}
      </div>
      <aside className="k-wfp__side">
        <Made task={task} view={view} source={source} />
        <h3>{t('return.origin')}</h3>
        <Origin task={task} view={view} source={source} />
      </aside>
    </>
  )
}

/** Goes to the conversation the workflow started from, by its name. */
function SourceLink({ session, children }: { session: SessionSummary; children?: ReactNode }) {
  const title = sessionTitle(session)
  return (
    <button
      type="button"
      className="k-wfp__link"
      title={title}
      onClick={() => openSessionHome(session)}
    >
      <span>{title}</span>
      {children}
    </button>
  )
}

/** How it stands and what that means for the conversation it came from, in a sentence each. */
function Standing({ task, view, source }: PageProps) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const session = 'session' in source ? source.session : undefined
  const at = stepAt(task)
  const total = task.steps.length
  const current = currentStep(task)
  const step = current ? stepTitle(view?.workflow, current.id, current.name) : task.title
  const link = session && <SourceLink session={session} />
  if (task.status === 'running') {
    const how =
      source.kind === 'away'
        ? 'return.say.before'
        : task.error
          ? 'return.say.stuck'
          : task.needsYou
            ? 'return.say.waits'
            : 'return.say.running'
    return (
      <>
        {t(how, { step, at, total })}
        {link && withPart((name) => t('return.say.from', { name }), link)}
      </>
    )
  }
  const { endedAt } = task
  if (task.status === 'done') {
    return (
      <>
        {endedAt
          ? t('return.say.done', { total, time: runningFor(endedAt - task.createdAt) })
          : t('return.say.doneSteps', { total })}
        {source.kind === 'here'
          ? withPart((name) => t('return.say.returned', { name }), link)
          : task.from !== null && t('return.say.kept')}
      </>
    )
  }
  const when = endedAt && now - endedAt >= MINUTE ? endedText(endedAt, now) : null
  return (
    <>
      {t(
        task.status === 'dropped'
          ? 'return.say.dropped'
          : when
            ? 'return.say.stoppedAt'
            : 'return.say.stopped',
        { step, at, when },
      )}
      {link && withPart((name) => t('return.say.beside', { name }), link)}
    </>
  )
}

function StepRow({
  task,
  step,
  view,
  away,
  open,
  onSelect,
}: {
  task: TaskSummary
  step: TaskStepSummary
  view: TaskView | undefined
  away: boolean
  open: boolean
  onSelect: (stepId: string) => void
}) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const session = useSessionsStore((s) => (step.sessionId ? s.byId[step.sessionId] : undefined))
  const look = stepLook(task, step, away)
  const name = stepTitle(view?.workflow, step.id, step.name)
  const yours = view?.workflow.steps.find((item) => item.id === step.id)?.by === 'you'
  const agent = yours ? null : stepAgent(step, view)
  const hostId = agent?.hostId ?? hostOfPath(task.projectPath)
  const who = yours ? t('flow.you') : agent && agentName(agent.agentId, hostId)
  const purpose = stepPurpose(view, step.id)
  const line = (): string | null => {
    switch (look) {
      case 'done':
        return stepReport(view, step.id) ?? firstLine(step.generatedTitle) ?? purpose
      case 'now':
        return stepDoing(step, session) ?? purpose
      case 'unseen': {
        const doing = stepDoing(step, session)
        return doing ? t('return.step.before', { doing }) : purpose
      }
      case 'wait':
        return firstLine(step.question) ?? purpose
      case 'stuck': {
        const stuck = latestRound(view, step.id)?.stuck
        return stuck ? stuckText(stuck.reason, name) : purpose
      }
      case 'cut':
        return firstLine(step.generatedTitle) ?? t('return.step.cut')
      case 'ahead':
        return purpose
    }
  }
  const took = step.startedAt === null ? null : (step.endedAt ?? now) - step.startedAt
  const end = (): ReactNode => {
    switch (look) {
      case 'done':
        return step.endedAt !== null && took !== null ? runningFor(took) : null
      case 'now':
        return (
          <>
            <TurnDots phase="working" className="size-3.25" />
            {took === null || took < MINUTE ? t('return.step.fresh') : runningFor(took)}
          </>
        )
      case 'wait':
        return t('return.waiting')
      case 'stuck':
        return t('page.stuck')
      case 'unseen':
        return t('return.step.unseen')
      case 'cut':
        return t('return.step.here')
      case 'ahead':
        return null
    }
  }
  return (
    <button
      type="button"
      className="k-wfs"
      data-look={look}
      aria-pressed={open}
      // Its session cannot be read before its computer is back.
      disabled={away}
      onClick={() => onSelect(step.id)}
    >
      <span className="k-wfs__tile">
        {yours ? (
          <Glyph icon={UserIcon} size={18} />
        ) : agent ? (
          <AgentMark agent={agent.agentId} size={18} hostId={hostId} />
        ) : (
          <Glyph icon={SparklesIcon} size={18} />
        )}
      </span>
      <span className="k-wfs__text">
        <b>
          <span>{name}</span>
          {who && <em>{who}</em>}
          {step.rounds > 1 && <em>{t('round', { n: step.rounds })}</em>}
        </b>
        <small>{line()}</small>
      </span>
      <span className="k-wfs__end">{end()}</span>
    </button>
  )
}

/** What it made so far, each opening where it lives. */
function Made({ task, view, source }: PageProps) {
  const { t } = useTranslation('tasks')
  const outputs = useOutputs(view?.deliverables)
  const running = task.status === 'running'
  const started = task.steps.some((step) => step.state === 'done')
  return (
    <>
      <h3>
        {t('return.output')}
        {outputs.length > 0 && <em>{outputs.length}</em>}
      </h3>
      <div className="k-wfp__card" data-list="">
        {outputs.length > 0 ? (
          <OutputRows
            look="list"
            outputs={outputs}
            panel={taskPanel(task.id)}
            projectPath={task.worktreePath ?? task.projectPath}
            hostId={hostOfPath(task.projectPath)}
          />
        ) : (
          <p className="k-wfp__none">
            {view
              ? t(
                  !running
                    ? 'return.made.none'
                    : started
                      ? 'return.made.later'
                      : 'return.made.soon',
                )
              : source.kind === 'away'
                ? t('return.made.away')
                : null}
          </p>
        )}
      </div>
    </>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="k-wfp__fact">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** Where it came from: the conversation, when, for how long, and the branch it works on. */
function Origin({ task, view, source }: PageProps) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const session = 'session' in source ? source.session : undefined
  const seen = source.kind === 'away' ? source.host.lastOnlineAt : now
  const until = task.status === 'running' ? seen : (task.endedAt ?? null)
  const took = until === null ? null : until - task.createdAt
  return (
    <dl className="k-wfp__card" data-list="">
      {task.from === null ? (
        <Fact name={t('return.recipe')}>{workflowTitle(task, view)}</Fact>
      ) : (
        <Fact name={t('return.source')}>
          {session ? (
            <SourceLink session={session}>
              <Glyph icon={ArrowRight01Icon} size={12} />
            </SourceLink>
          ) : source.kind === 'checking' ? null : (
            <em>
              {t(
                source.kind === 'deleted'
                  ? 'return.goneSource'
                  : source.kind === 'missing'
                    ? 'return.tab.missing'
                    : 'return.unseenSource',
              )}
            </em>
          )}
        </Fact>
      )}
      <Fact name={t('return.started')}>{dayTime(task.createdAt, now)}</Fact>
      {took !== null && took > 0 && (
        <Fact name={t('return.took')}>
          {took < MINUTE && task.status === 'running' ? t('return.step.fresh') : runningFor(took)}
        </Fact>
      )}
      {task.branch && (
        <Fact name={t('return.branch')}>
          <Branch task={task} view={view} branch={task.branch} />
        </Fact>
      )}
    </dl>
  )
}

function Branch({
  task,
  view,
  branch,
}: {
  task: TaskSummary
  view: TaskView | undefined
  branch: string
}) {
  const pull = view?.deliverables?.find((item) => item.kind === 'pull_request')
  const reference = task.status === 'done' && pull ? githubReferenceOf(pull.url) : null
  return (
    <>
      <code title={branch}>{branch}</code>
      {reference && <Merged reference={reference} hostId={hostOfPath(task.projectPath)} />}
    </>
  )
}

function Merged({ reference, hostId }: { reference: GitHubReference; hostId: string | null }) {
  const { t } = useTranslation('tasks')
  const { data } = useReferenceData(reference, hostId)
  useEffect(() => loadReference(reference, false, hostId), [reference, hostId])
  return data?.kind === 'pull' && data.pr.state === 'merged' ? <em>{t('return.merged')}</em> : null
}

/** Over the flowchart, where the page has no room for its head: from where, what and when. */
export function SourceLine({ task, source }: Omit<PageProps, 'view'>) {
  const { t } = useTranslation('tasks')
  const session = 'session' in source ? source.session : undefined
  return (
    <p className="k-wfp__line">
      <Glyph icon={Message01Icon} size={13} />
      {session && (
        <>
          {withPart((name) => t('return.startedFrom', { name }), <SourceLink session={session} />)}
          <span>{t('separator')}</span>
        </>
      )}
      <span title={task.title}>{task.title}</span>
      <span>{t('separator')}</span>
      <time>{clockTime(task.createdAt)}</time>
    </p>
  )
}
