// What leaves this computer, chosen field by field. Nothing is sent before the member has seen it,
// and nothing that names a path or a credential of theirs can be.

import { useEffect, useId, useState, type ReactNode } from 'react'
import { Alert02Icon, FileExportIcon, SquareLock02Icon } from '@hugeicons/core-free-icons'
import type { TeamWorktreeInspection } from '@shared/team-isolation'
import {
  TEAM_TASK_LIMITS,
  type TeamTaskDeliveryDraft,
  type TeamTaskDeliveryProblem,
  type TeamTaskDetail,
  type TeamTaskErrorCode,
  type TeamTaskRef,
  type TeamTaskResult,
} from '@shared/teams'
import { Notice, Toggle } from '@renderer/features/routines/kit'
import { openTeamTasks, placeOf, useViewStore } from '@renderer/stores/view'
import {
  Button,
  Head,
  SetInput,
  TeamCard,
  TeamIcon,
  TeamMarks,
  TeamPageLayout,
  TeamSideCard,
} from '../team-parts'
import { ask } from './client'
import { OpenCopy } from './copies'
import { LocalResult } from './local-result'
import {
  codeNow,
  isFullCommit,
  isMine,
  isViewOnly,
  lastAttempt,
  peopleOf,
  utf8Bytes,
  withoutSentence,
} from './model'
import {
  Banner,
  DockNote,
  PeopleList,
  ScopeNotices,
  TaskNotices,
  TaskSheet,
  type TaskScope,
} from './parts'
import { viewOnlyText } from './say'
import {
  command,
  keepResultDraft,
  offerRunDetails,
  selectedReport,
  useLocalResult,
  useSending,
  useTaskStore,
  type ResultDraft,
} from './store'
import { failureText, useTaskText, type TaskTextKey } from './text'

type TextField = 'summary' | 'files' | 'tests' | 'unfinished'
type Switched = keyof ResultDraft['on']

const NEW_DRAFT: ResultDraft = {
  summary: '',
  tests: '',
  unfinished: '',
  branch: '',
  commit: '',
  typed: {},
  pullRequest: '',
  on: {},
}

const PROBLEM_TEXT = {
  local_path: ['deliver.pathTitle', 'deliver.pathBody'],
  credential: ['deliver.secretTitle', 'deliver.secretBody'],
  link: ['deliver.linkTitle', 'deliver.linkBody'],
} as const satisfies Record<TeamTaskDeliveryProblem['kind'], readonly [TaskTextKey, TaskTextKey]>

/**
 * What a run's copy of the code holds. Undefined until looked at, null when there is none. The
 * member commits and pushes elsewhere, so it is looked at again when they are back.
 */
function useCopy(runId: string | null | undefined): TeamWorktreeInspection | null | undefined {
  const [copy, setCopy] = useState<{
    runId: string
    found: TeamWorktreeInspection | null
  } | null>(null)
  useEffect(() => {
    if (!runId) return
    let over = false
    const look = () =>
      void ask((client) => client.inspectWorktree({ runId })).then((result) => {
        if (over) return
        if (result.ok) setCopy({ runId, found: result.data })
        // What was seen of it before still holds.
        else setCopy((last) => (last?.runId === runId ? last : { runId, found: null }))
      })
    look()
    window.addEventListener('focus', look)
    return () => {
      over = true
      window.removeEventListener('focus', look)
    }
  }, [runId])
  if (!runId) return null
  return copy?.runId === runId ? copy.found : undefined
}

function textAt(draft: TeamTaskDeliveryDraft, { field, index = 0 }: TeamTaskDeliveryProblem) {
  return field === 'repositories' ? draft.repositories?.[index]?.pullRequestUrl : draft[field]
}

const CHECK_AFTER_MS = 400

/** Finds what would have to go first, again whenever the draft has rested for a moment. */
function useCheck({ teamId, projectId, taskId }: TeamTaskRef, draft: TeamTaskDeliveryDraft) {
  const wanted = JSON.stringify(draft)
  const [times, setTimes] = useState(0)
  const [answer, setAnswer] = useState<{
    of: string
    problems: TeamTaskDeliveryProblem[]
    error: TeamTaskErrorCode | null
  } | null>(null)
  useEffect(() => {
    let over = false
    const timer = window.setTimeout(async () => {
      const result = await ask((client) =>
        client.checkDelivery({
          teamId,
          projectId,
          taskId,
          draft: JSON.parse(wanted) as TeamTaskDeliveryDraft,
        }),
      )
      if (over) return
      setAnswer({
        of: wanted,
        problems: result.ok ? result.data : [],
        error: result.ok ? null : result.code,
      })
    }, CHECK_AFTER_MS)
    return () => {
      over = true
      window.clearTimeout(timer)
    }
  }, [teamId, projectId, taskId, wanted, times])

  const isFresh = answer?.of === wanted
  const checked = answer && (JSON.parse(answer.of) as TeamTaskDeliveryDraft)
  return {
    // Those in a text that has not changed since still hold while the rest is checked again.
    problems: (answer?.problems ?? []).filter(
      (problem) => checked && textAt(checked, problem) === textAt(draft, problem),
    ),
    error: isFresh ? answer.error : null,
    checking: !isFresh,
    again: () => {
      setAnswer(null)
      setTimes((n) => n + 1)
    },
    /** What the main process found when the draft was already on its way. */
    found: (problems: TeamTaskDeliveryProblem[]) =>
      setAnswer({ of: wanted, problems, error: null }),
  }
}

export function ResultPage({ scope, detail }: { scope: TaskScope; detail: TeamTaskDetail }) {
  const t = useTaskText()
  const { team, project, lead, names } = scope
  const { task, content, allowed } = detail
  const { teamId, projectId, taskId } = task
  const { sending, failure, send } = useSending()

  const drafts = useTaskStore((s) => s.resultDrafts)
  const isOpen = isMine(task) && ['pending_publish', 'manual_active'].includes(task.status)
  const attempt = isOpen
    ? lastAttempt(detail)
    : (detail.attempts.findLast((one) => one.by.isMe && drafts[one.attemptId]) ?? null)
  const attemptId = attempt?.attemptId ?? ''
  const local = useLocalResult(team.summary, task, attempt)
  const { run } = local
  const copy = useCopy(run?.runId)

  const repoId = content?.repositories[0]?.repoId ?? project.repo?.repoId ?? null
  const saved = codeNow(
    drafts[attemptId] ?? { ...NEW_DRAFT, branch: run?.run?.manifest.repository.branch ?? '' },
    copy,
  )
  const offered = local.result?.ok ? local.result.data : null
  const draft = offerRunDetails(saved, offered, t)
  // Suggestions stay outside the saved draft until chosen. Switching them on keeps exactly the
  // text the member saw, even if a later read of the run is different.
  const set = (change: Partial<ResultDraft>) => keepResultDraft(attemptId, { ...saved, ...change })
  // Not switched yet, the branch comes on with the first commit in it, and the link with it.
  const isOn = (field: Switched): boolean =>
    draft.on[field] ??
    (field === 'pullRequest'
      ? isOn('branch')
      : field !== 'files' && (field !== 'branch' || draft.commit !== ''))
  const turn = (field: Switched, on: boolean) =>
    set({
      ...(field === 'files' || field === 'tests' ? { [field]: draft[field] } : {}),
      on: { ...saved.on, [field]: on },
    })
  const typeCode = (field: keyof ResultDraft['typed'], value: string) =>
    set({
      [field]: value,
      typed: { ...draft.typed, [field]: true },
      // It stays open while the member empties it to type another.
      on: { ...saved.on, branch: true },
    })

  const branch = draft.branch.trim()
  const commit = draft.commit.trim()
  const pullRequest = isOn('pullRequest') ? draft.pullRequest.trim() : ''
  const sendsBranch = repoId !== null && isOn('branch')
  const isBranchGood = branch !== '' && isFullCommit(commit)
  const toSend: TeamTaskDeliveryDraft = {
    ...selectedReport(draft),
    repositories:
      sendsBranch && isBranchGood
        ? [
            {
              repoId,
              branch,
              commit: commit.toLowerCase(),
              pullRequestUrl: pullRequest || null,
            },
          ]
        : [],
  }
  const { problems, error, checking, again, found } = useCheck(task, toSend)

  const tooLong = (
    [
      ['deliver.summary', toSend.summary, TEAM_TASK_LIMITS.summary],
      ['deliver.tests', toSend.tests, TEAM_TASK_LIMITS.tests],
      ['deliver.unfinished', toSend.unfinished, TEAM_TASK_LIMITS.unfinished],
    ] as const
  ).find(([, text, most]) => text && utf8Bytes(text) > most)
  const viewOnly = isViewOnly(team.summary, project, detail)
  const canSend = allowed.includes('deliver') || allowed.includes('finish_manual')
  const missing =
    viewOnly || !canSend
      ? viewOnlyText(t, team, detail)
      : !draft.summary.trim()
        ? t('deliver.needsSummary')
        : tooLong
          ? t('make.tooLong', { field: t(tooLong[0]) })
          : sendsBranch && !isBranchGood
            ? t('deliver.branchMissing')
            : !sendsBranch && pullRequest
              ? t('deliver.prNeedsBranch')
              : problems.length > 0
                ? t('deliver.fixFirst', { count: problems.length })
                : null

  const back = () => openTeamTasks(teamId, { projectId, taskId })
  const deliver = async (): Promise<TeamTaskResult<TeamTaskDetail>> => {
    let current = task
    if (!allowed.includes('deliver')) {
      const finished = await command(current, 'finishManual', { attemptId })
      if (!finished.ok) return finished
      current = finished.data.task
    }
    return command(current, 'deliver', { attemptId, draft: toSend })
  }
  const submit = async () => {
    // History can restore the same page object. Remember leaving even if the member comes back.
    const page = placeOf(useViewStore.getState())
    let stayed =
      page.kind === 'team-tasks' &&
      page.teamId === teamId &&
      page.projectId === projectId &&
      page.taskId === taskId &&
      page.page === 'result'
    const stop = useViewStore.subscribe((state) => {
      if (placeOf(state) !== page) stayed = false
    })
    try {
      const result = await send('deliver', deliver)
      if (result.ok) {
        // Each edit replaces the stored draft. Suggestions shown above are not part of its identity.
        if (useTaskStore.getState().resultDrafts[attemptId] !== drafts[attemptId]) return
        keepResultDraft(attemptId, null)
        if (stayed) back()
      } else if (result.deliveryProblems?.length) found(result.deliveryProblems)
    } finally {
      stop()
    }
  }

  // The checker returns offsets in the combined summary. Mark each part in its own editor.
  const filesStart = draft.summary.trimEnd().length + 2
  const textField = (field: TextField, title: TaskTextKey, hint: TaskTextKey) => (
    <ResultField
      title={t(title)}
      hint={t(hint)}
      note={
        (field === 'files' || (field === 'tests' && offered?.tests?.length)) &&
        draft[field] &&
        !isOn(field)
          ? t('deliver.prepared')
          : undefined
      }
      value={draft[field] ?? ''}
      problems={problems.flatMap((problem) => {
        if (problem.field !== 'summary') return problem.field === field ? [problem] : []
        const { start, end } = problem
        if (field === 'files' && end > filesStart) {
          return [{ ...problem, start: Math.max(0, start - filesStart), end: end - filesStart }]
        }
        if (field === 'summary' && start < filesStart) {
          return [{ ...problem, end: Math.min(end, draft.summary.trimEnd().length) }]
        }
        return []
      })}
      on={field === 'summary' || isOn(field)}
      onTurn={field === 'summary' ? undefined : (on) => turn(field, on)}
      onChange={(value) =>
        set({
          [field]: value,
          ...(field === 'tests' ? { on: { ...saved.on, tests: true } } : {}),
        })
      }
    />
  )
  const uncommitted = copy?.dirtyFiles.length ?? 0
  const readers = peopleOf(team, project).filter((person) => !person.isMe)
  const roleOf = (accountId: string) =>
    accountId === task.reviewer?.accountId
      ? t('deliver.reviewer')
      : t(
          project.members.find((m) => m.accountId === accountId)?.role === 'lead'
            ? 'deliver.lead'
            : 'deliver.member',
        )

  return (
    <TaskSheet>
      <div className="yy-task-page h-full">
        <TeamPageLayout
          backLabel={t('task.facts')}
          onBack={back}
          glyph={FileExportIcon}
          title={t('deliver.title')}
          state={attempt && t('deliver.state', { no: task.shortNo, n: attempt.attemptNo })}
          notice={
            <>
              <ScopeNotices team={team} project={project} read={detail} />
              <TaskNotices detail={detail} lead={lead} />
              {!isOpen && attempt && (
                <Banner icon={Alert02Icon} tone="warn">
                  {t('deliver.gone')}
                </Banner>
              )}
            </>
          }
          aside={
            attempt && (
              <>
                <TeamSideCard title={t('deliver.seenBy')}>
                  <PeopleList
                    items={readers.map((person) => ({
                      id: person.accountId,
                      name: names.startName(person),
                      word: roleOf(person.accountId),
                    }))}
                  />
                </TeamSideCard>
                <TeamSideCard title={t('deliver.stays')}>
                  <TeamMarks
                    items={[
                      ...(attempt.mode === 'agent'
                        ? [
                            {
                              kind: 'info' as const,
                              glyph: SquareLock02Icon,
                              text: t('deliver.staysTalk'),
                            },
                          ]
                        : []),
                      {
                        kind: 'info',
                        glyph: SquareLock02Icon,
                        text:
                          uncommitted > 0 && copy?.aheadCommits === 0
                            ? t('deliver.staysCode', { count: uncommitted })
                            : t('deliver.staysCodePlain'),
                      },
                      { kind: 'info', glyph: SquareLock02Icon, text: t('deliver.staysPaths') },
                    ]}
                  />
                </TeamSideCard>
              </>
            )
          }
          dock={
            isOpen && (
              <>
                <DockNote failure={failure}>
                  {missing ?? t(checking ? 'deliver.checking' : 'deliver.ready')}
                </DockNote>
                <span className="yy-team-dock-actions">
                  <Button size="md" variant="secondary" onClick={back}>
                    {t('deliver.later')}
                  </Button>
                  <Button
                    size="md"
                    disabled={missing !== null || checking || error !== null}
                    loading={sending !== null}
                    onClick={() => void submit()}
                  >
                    {t('deliver.send')}
                  </Button>
                </span>
              </>
            )
          }
        >
          {!attempt && (
            <div className="yy-task-empty" role="status">
              <TeamIcon icon={FileExportIcon} size={22} />
              <b>{t('deliver.notYet')}</b>
              <Button size="md" variant="secondary" onClick={back}>
                {t('task.backHere')}
              </Button>
            </div>
          )}
          {attempt && (
            <>
              <LocalResult {...local} />
              <Head title={t('deliver.head')} note={t('deliver.headNote')} />
              {error && (
                <Banner
                  icon={Alert02Icon}
                  tone="warn"
                  title={t('deliver.checkFailed')}
                  action={
                    <Button size="sm" variant="secondary" onClick={again}>
                      {t('board.retry')}
                    </Button>
                  }
                >
                  {failureText(t, { code: error })}
                </Banner>
              )}
              <TeamCard className="yy-task-form">
                {textField('summary', 'deliver.summary', 'deliver.summaryHint')}
                {draft.files !== undefined &&
                  textField('files', 'run.changedFiles', 'deliver.filesHint')}
                {textField('tests', 'deliver.tests', 'deliver.testsHint')}
                {textField('unfinished', 'deliver.unfinished', 'deliver.unfinishedHint')}
                <FieldFrame
                  title={t('deliver.branch')}
                  note={t(repoId ? 'deliver.branchNote' : 'deliver.noRepo')}
                  on={sendsBranch}
                  onTurn={repoId ? (on) => turn('branch', on) : undefined}
                  below={
                    repoId &&
                    run?.runId &&
                    uncommitted > 0 && (
                      <div className="yy-task-uncommitted">
                        <p className="yy-team-inline-hint">
                          {t(copy?.aheadCommits ? 'deliver.uncommitted' : 'deliver.commitFirst', {
                            count: uncommitted,
                          })}
                        </p>
                        <OpenCopy runId={run.runId} size="sm" />
                      </div>
                    )
                  }
                >
                  <div className="yy-task-pair">
                    <SetInput
                      type="text"
                      className="yy-task-wide font-mono"
                      spellCheck={false}
                      aria-label={t('deliver.branchHint')}
                      placeholder={t('deliver.branchHint')}
                      value={draft.branch}
                      onChange={(event) => typeCode('branch', event.target.value)}
                    />
                    <SetInput
                      type="text"
                      className="yy-task-wide font-mono"
                      spellCheck={false}
                      aria-label={t('deliver.commitHint')}
                      aria-invalid={commit !== '' && !isFullCommit(commit)}
                      placeholder={t('deliver.commitHint')}
                      value={draft.commit}
                      onChange={(event) => typeCode('commit', event.target.value)}
                    />
                  </div>
                  {commit !== '' && !isFullCommit(commit) && (
                    <p className="yy-team-inline-error">{t('deliver.commitBad')}</p>
                  )}
                </FieldFrame>
                {repoId && (
                  <FieldFrame
                    title={t('deliver.pr')}
                    on={isOn('pullRequest')}
                    onTurn={(on) => turn('pullRequest', on)}
                  >
                    <SetInput
                      type="url"
                      className="yy-task-wide font-mono"
                      spellCheck={false}
                      aria-label={t('deliver.prHint')}
                      placeholder={t('deliver.prHint')}
                      value={draft.pullRequest}
                      onChange={(event) => set({ pullRequest: event.target.value })}
                    />
                    {problems
                      .filter((problem) => problem.field === 'repositories')
                      .slice(0, 1)
                      .map((problem) => (
                        <ProblemNotice key="link" problem={problem} text={pullRequest} />
                      ))}
                  </FieldFrame>
                )}
              </TeamCard>
            </>
          )}
        </TeamPageLayout>
      </div>
    </TaskSheet>
  )
}

/** One thing that can be sent. Switched off, it folds to its name and keeps what was typed. */
function FieldFrame({
  title,
  note,
  on,
  labelFor,
  onTurn,
  below,
  children,
}: {
  title: string
  note?: string
  on: boolean
  labelFor?: string
  /** Left out where there is nothing to choose. */
  onTurn?: (on: boolean) => void
  /** Stays when it is switched off. */
  below?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="k-prompt" data-off={on ? undefined : ''}>
      <div className="k-prompt__head">
        <label htmlFor={labelFor} className="ui-sg-label">
          <b>{title}</b>
          {note && <small>{note}</small>}
        </label>
        {onTurn && <Toggle on={on} label={title} onChange={onTurn} />}
      </div>
      {on && children}
      {below}
    </div>
  )
}

function ProblemNotice({
  problem,
  text,
  onRemove,
}: {
  problem: TeamTaskDeliveryProblem
  text: string
  onRemove?: () => void
}) {
  const t = useTaskText()
  const [title, body] = PROBLEM_TEXT[problem.kind]
  return (
    <Notice
      tone="red"
      mark={<TeamIcon icon={Alert02Icon} size={16} />}
      title={t(title)}
      action={
        onRemove && (
          <Button size="md" variant="secondary" onClick={onRemove}>
            {t('deliver.removeSentence')}
          </Button>
        )
      }
    >
      {t(body, { text: text.slice(problem.start, problem.end) })}
    </Notice>
  )
}

function ResultField({
  title,
  hint,
  note,
  value,
  problems,
  on,
  onTurn,
  onChange,
}: {
  title: string
  hint: string
  note?: string
  value: string
  problems: readonly TeamTaskDeliveryProblem[]
  on: boolean
  onTurn?: (on: boolean) => void
  onChange: (value: string) => void
}) {
  const id = useId()
  const first = problems[0]
  return (
    <FieldFrame title={title} note={note} on={on} labelFor={id} onTurn={onTurn}>
      <div className="yy-task-marked">
        <div aria-hidden>{markedText(value, problems)}</div>
        <textarea
          id={id}
          className="k-prompt__textarea"
          placeholder={hint}
          aria-invalid={first ? true : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      {first && (
        <ProblemNotice
          problem={first}
          text={value}
          onRemove={() => onChange(withoutSentence(value, first.start, first.end))}
        />
      )}
    </FieldFrame>
  )
}

/** The text again, to lie under its field, with what cannot be sent lit. */
function markedText(text: string, problems: readonly TeamTaskDeliveryProblem[]): ReactNode {
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end } of problems.toSorted((a, b) => a.start - b.start)) {
    if (start < from) continue
    parts.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>)
    from = end
  }
  return [...parts, text.slice(from)]
}
