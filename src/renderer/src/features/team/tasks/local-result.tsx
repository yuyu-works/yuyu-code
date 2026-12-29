// Only the member who ran this attempt reads its result. It never goes into the task or its draft.

import { useEffect, useState } from 'react'
import type {
  TeamSummary,
  TeamTaskAttempt,
  TeamTaskLocalResult,
  TeamTaskResult,
  TeamTaskSummary,
} from '@shared/teams'
import { Head, TeamCard, TeamCardSkeleton } from '../team-parts'
import { ask, taskClient } from './client'
import { mayGoOn } from './model'
import { LongText, ReadFailed } from './parts'
import { useTaskStore } from './store'
import { useTaskText } from './text'

export function useLocalResult(
  { myAccountId, connection }: TeamSummary,
  { teamId, projectId, taskId }: TeamTaskSummary,
  attempt: TeamTaskAttempt | null,
) {
  // A run event can belong to an earlier sign-in. Check the task and member independently.
  const here =
    connection !== 'signed-out' &&
    attempt?.mode === 'agent' &&
    attempt.place === 'this_computer' &&
    attempt.by.isMe &&
    attempt.by.accountId === myAccountId
  const run = useTaskStore((state) =>
    here
      ? state.runs?.find(
          (one) =>
            one.teamId === teamId &&
            one.projectId === projectId &&
            one.taskId === taskId &&
            one.attemptId === attempt.attemptId,
        )
      : null,
  )
  const attemptId =
    run?.runId &&
    run.phase === 'finished' &&
    !mayGoOn(run) &&
    run.run?.worktreePreserved !== false &&
    typeof taskClient()?.localResult === 'function'
      ? run.attemptId
      : null
  const [answer, setAnswer] = useState<{
    key: string
    result: TeamTaskResult<TeamTaskLocalResult | null>
  } | null>(null)
  const [retry, setRetry] = useState(0)
  const key = JSON.stringify([myAccountId, teamId, projectId, taskId, attemptId, retry])
  useEffect(() => {
    if (!attemptId) return
    let over = false
    void ask((client) =>
      client.localResult({ teamId, projectId, taskId, attemptId, myAccountId }),
    ).then((result) => {
      if (!over) setAnswer({ key, result })
    })
    return () => {
      over = true
    }
  }, [teamId, projectId, taskId, attemptId, myAccountId, key])

  const result = answer?.key === key ? answer.result : null
  return {
    run,
    attemptNo: attemptId ? run?.attemptNo : undefined,
    result,
    again: () => setRetry((n) => n + 1),
  }
}

export function LocalResult({ attemptNo, result, again }: ReturnType<typeof useLocalResult>) {
  const t = useTaskText()
  if (!attemptNo) return null
  if (!result) return <TeamCardSkeleton rows={1} />
  if (!result.ok) {
    if (['unsupported', 'not_found', 'account_changed'].includes(result.code)) return null
    return <ReadFailed title={t('run.resultUnread')} failure={result} onRetry={again} />
  }
  if (!result.data) return null
  const { reply, changedFiles } = result.data
  return (
    <>
      <Head title={t('run.result')} note={t('run.resultNote', { n: attemptNo })} />
      <TeamCard>
        <div className="yy-task-words">
          {reply && <LongText text={reply} />}
          <div className="yy-task-words__part">
            <b>{t('run.changedFiles')}</b>
            {changedFiles?.length ? (
              <LongText text={changedFiles.join('\n')} />
            ) : (
              <span className="text-(--muted)">
                {t(changedFiles ? 'run.noChanges' : 'run.filesUnread')}
              </span>
            )}
          </div>
        </div>
      </TeamCard>
    </>
  )
}
