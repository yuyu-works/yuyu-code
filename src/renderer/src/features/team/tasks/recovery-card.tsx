import { useEffect, useState, type ReactNode } from 'react'
import type {
  TeamConnection,
  TeamTaskDetail,
  TeamTaskRecoveryList,
  TeamTaskResult,
  TeamTaskLocalResult,
  TeamTaskErrorCode,
} from '@shared/teams'
import type { TeamWorktreeInspection } from '@shared/team-isolation'
import { openTeamTasks } from '@renderer/stores/view'
import { Head, TeamLine, TeamQuiet, TeamCard, Button } from '../team-parts'
import { ask } from './client'
import { OpenCopy } from './copies'
import { CopyChanges } from './copy-changes'
import { LongText } from './parts'
import { keepTaskDraft, useTaskStore } from './store'
import { useTaskText } from './text'

function Failure({ code, retry }: { code: TeamTaskErrorCode; retry: () => void }) {
  const t = useTaskText()
  const message =
    code === 'signed_out' || code === 'reauth_required'
      ? 'signIn'
      : ['not_allowed', 'no_access', 'account_changed', 'device_not_allowed'].includes(code)
        ? 'denied'
        : code === 'not_found'
          ? 'where'
          : 'failed'
  return (
    <TeamQuiet text={<span role="alert">{t(`recover.${message}`)}</span>}>
      <Button size="sm" variant="secondary" onClick={retry}>
        {t('recover.retry')}
      </Button>
    </TeamQuiet>
  )
}

function Text({ title, text }: { title: string; text: string }) {
  const t = useTaskText()
  const [status, setStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  return (
    <>
      <TeamLine title={title}>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('recover.copy') + ' ' + title}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              setStatus('copied')
            } catch {
              setStatus('copyFailed')
            }
          }}
        >
          <span aria-live="polite">{t(`recover.${status}`)}</span>
        </Button>
      </TeamLine>
      <div className="yy-task-words">
        <LongText text={text} />
      </div>
    </>
  )
}
interface Copy {
  attemptId: string
  attemptNo: number
  path?: string
}

function Attempt({
  copy,
  detail,
  account,
}: {
  copy: Copy
  detail: TeamTaskDetail
  account: string
}) {
  const t = useTaskText()
  const { attemptId, attemptNo, path } = copy
  const { teamId, projectId, taskId } = detail.task
  const [reload, setReload] = useState(0)
  const [viewing, setViewing] = useState(false)
  const [result, setResult] = useState<TeamTaskResult<TeamTaskLocalResult | null>>()
  const [look, setLook] = useState<TeamTaskResult<TeamWorktreeInspection>>()
  const draft = useTaskStore((s) => s.resultDrafts[attemptId])
  useEffect(() => {
    let live = true
    void ask((client) =>
      client.localResult({ teamId, projectId, taskId, attemptId, myAccountId: account }),
    ).then((answer) => {
      if (live) setResult(answer)
    })
    if (path)
      void ask((client) =>
        client.inspectWorktree({
          runId: attemptId,
          recovery: { teamId, projectId, taskId, myAccountId: account },
        }),
      ).then((answer) => {
        if (live) setLook(answer)
      })
    return () => {
      live = false
    }
  }, [teamId, projectId, taskId, attemptId, account, path, reload])
  const retry = () => setReload((n) => n + 1)
  const report = draft
    ? [
        draft.summary,
        draft.files,
        draft.tests,
        draft.unfinished,
        draft.branch,
        draft.commit,
        draft.pullRequest,
      ]
        .filter(Boolean)
        .join('\n')
    : ''
  if (!result || (path && !look)) return <TeamQuiet text={t('recover.read')} />
  if (!result.ok && result.code !== 'service') return <Failure code={result.code} retry={retry} />
  const data = result.ok ? result.data : null
  const files = data?.changedFiles
  const answer = data?.reply
  const found = look?.ok ? look.data : null
  if (look && !look.ok && look.code !== 'service') return <Failure code={look.code} retry={retry} />
  return (
    <>
      {found?.exists && path ? (
        <TeamLine
          title={t('recover.folder', { n: attemptNo })}
          note={
            <>
              <span className="yy-team-mono block">{path}</span>
              {files && t('recover.count', { n: files.length })}
              {files ? ' · ' : ''}
              {found.dirtyFiles.length
                ? t('copies.dirty', { count: found.dirtyFiles.length })
                : t('recover.clean')}
            </>
          }
        >
          <Button
            size="sm"
            variant="secondary"
            aria-expanded={viewing}
            onClick={() => setViewing((open) => !open)}
          >
            {t(viewing ? 'changes.close' : 'changes.open')}
          </Button>
          <OpenCopy runId={attemptId} size="sm" />
        </TeamLine>
      ) : look && !look.ok ? (
        <Failure code={look.code} retry={retry} />
      ) : (
        <TeamQuiet text={t('recover.gone')} />
      )}
      {found?.exists && path && viewing && (
        <CopyChanges
          request={{ teamId, projectId, taskId, attemptId, myAccountId: account }}
          secondary
        />
      )}
      {answer && <Text title={t('recover.reply')} text={answer} />}
      {!!files?.length && (
        <Text title={t('recover.files', { n: files.length })} text={files.join('\n')} />
      )}
      {report && <Text title={t('recover.draft')} text={report} />}
      {!result.ok || data?.saveFailed ? (
        <Failure code="service" retry={retry} />
      ) : (
        !report && !files?.length && !answer && <TeamQuiet text={t('recover.empty')} />
      )}
    </>
  )
}

// The server may no longer know about this attempt. Only the running member’s local journal
// can identify it. Never use a task’s current assignee as evidence of ownership.
export function RecoveryCard({
  detail,
  account,
  recheck,
  connection,
}: {
  detail: TeamTaskDetail
  account: string
  recheck: ReactNode
  connection?: TeamConnection
}) {
  const t = useTaskText()
  const { task, content } = detail
  const { teamId, projectId, taskId } = task
  const [answer, setAnswer] = useState<TeamTaskResult<TeamTaskRecoveryList>>()
  const [selected, setSelected] = useState<string>()
  const [reload, setReload] = useState(0)
  const expired = connection === 'signed-out' || detail.connection === 'signed-out'
  const offline = connection === 'offline' || detail.connection === 'offline'
  useEffect(() => {
    if (expired) return
    let live = true
    void ask((client) =>
      client.recoveryCopies({ teamId, projectId, myAccountId: account, includeMissing: true }),
    ).then((result) => {
      if (live) setAnswer(result)
    })
    return () => {
      live = false
    }
  }, [account, teamId, projectId, expired, reload])
  const row = answer?.ok ? answer.data.rows.find((r) => r.taskId === taskId) : undefined
  const copies: Copy[] = [...(row?.copies ?? []), ...(row?.missingCopies ?? [])].sort(
    (a, b) => b.attemptNo - a.attemptNo,
  )
  const copy = copies.find((c) => c.attemptId === selected) ?? copies[0]
  const retry = () => setReload((n) => n + 1)
  function create() {
    if (!content) return
    const id = 'recovery:' + taskId
    // Keep a half-written new task in the same project and any edits on an earlier visit.
    if (!useTaskStore.getState().taskDrafts[id])
      keepTaskDraft(id, {
        title: content.title,
        description: content.description,
        acceptance: content.acceptance ?? '',
        repositories: content.repositories,
        assigneeId: null,
        reviewerId: null,
        permission: 'read',
        priority: task.priority,
        base: null,
      })
    openTeamTasks(teamId, { projectId, page: 'new', recoverFrom: taskId })
  }
  return (
    <>
      <Head title={t('recover.title')} />
      <TeamCard>
        {offline && <TeamQuiet text={t('recover.offline')} />}
        {expired ? (
          <TeamQuiet text={t('recover.signIn')} />
        ) : !answer ? (
          <TeamQuiet text={<span role="status">{t('recover.read')}</span>} />
        ) : !answer.ok ? (
          <Failure code={answer.code} retry={retry} />
        ) : !copy || !row ? (
          answer.data.unreadable ? (
            <Failure code="service" retry={retry} />
          ) : (
            <TeamQuiet text={t('recover.where')} />
          )
        ) : (
          <>
            <TeamQuiet text={t('recover.why', { n: copy.attemptNo, steps: row.missingSteps })} />
            {copies.length > 1 && (
              <div className="yy-team-fields">
                {copies.map((one) => (
                  <Button
                    key={one.attemptId}
                    variant="secondary"
                    aria-pressed={one === copy}
                    onClick={() => setSelected(one.attemptId)}
                  >
                    {t('recover.attempt', { n: one.attemptNo })}
                  </Button>
                ))}
              </div>
            )}
            <Attempt key={copy.attemptId} copy={copy} detail={detail} account={account} />
            <TeamQuiet text={t(content ? 'recover.hint' : 'recover.missing')}>
              {content && (
                <Button size="sm" onClick={create}>
                  {t('recover.new')}
                </Button>
              )}
            </TeamQuiet>
          </>
        )}
        <TeamQuiet text="">{recheck}</TeamQuiet>
      </TeamCard>
    </>
  )
}
