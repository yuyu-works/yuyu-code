// The copies of the code that runs of a task left on this computer. Nothing removes them but the
// member, who first sees what is only in there.

import { useCallback, useEffect, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { TeamWorktreeInspection } from '@shared/team-isolation'
import type { TeamTaskRun, TeamTaskSummary } from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { toast } from '@renderer/components/ui/toast'
import { Button, Head, TeamCard, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { useAsked } from './asked'
import { ask } from './client'
import { TaskDialog } from './dialogs'
import { changesText, holdsWork, lookInto, type Look } from './look'
import { mayGoOn } from './model'
import { readRuns, useRuns, useSending } from './store'
import { failureText, useTaskText } from './text'

interface Kept {
  runId: string
  attemptNo: number
  branch: string | null
  /** It stays until the app was opened again. */
  stuck: boolean
}

function keptOf(runs: readonly TeamTaskRun[], taskId: string): Kept[] {
  return runs.flatMap((run) =>
    run.taskId === taskId &&
    run.runId &&
    run.endedAt !== null &&
    run.run?.worktreePreserved !== false
      ? [
          {
            runId: run.runId,
            attemptNo: run.attemptNo,
            branch: run.run?.manifest.repository.branch ?? null,
            stuck: mayGoOn(run),
          },
        ]
      : [],
  )
}

/** Shows a run's copy of the code in the file manager, for the member to look or go on in. */
export function OpenCopy({
  runId,
  size = 'md',
  children,
}: {
  runId: string
  size?: 'sm' | 'md'
  children?: string
}) {
  const t = useTaskText()
  const { sending, send } = useSending()
  return (
    <Button
      size={size}
      variant="secondary"
      loading={sending !== null}
      onClick={async () => {
        const result = await send('open', () => ask((client) => client.openWorktree({ runId })))
        if (!result.ok) toast(failureText(t, result), undefined, { tone: 'warning' })
      }}
    >
      {children ?? t('copies.open')}
    </Button>
  )
}

export function KeptCopies({ task }: { task: TeamTaskSummary }) {
  const t = useTaskText()
  const runs = useRuns()
  const [looks, setLooks] = useState<Record<string, Look>>({})
  const [deleted, setDeleted] = useState<string[]>([])
  const deleting = useAsked<Kept>()

  const kept = keptOf(runs ?? [], task.taskId)
  const ids = kept.map((one) => one.runId).join('\n')

  const show = useCallback(
    (runId: string, look: Look) => setLooks((prev) => ({ ...prev, [runId]: look })),
    [],
  )
  useEffect(() => {
    const look = () => {
      for (const runId of ids ? ids.split('\n') : []) {
        void lookInto(runId).then((found) => show(runId, found))
      }
    }
    look()
    // What is in them changes elsewhere, while the member works on.
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [ids, show])

  // One that somebody already deleted by hand is nothing to clean up.
  const shown = kept.filter(
    ({ runId }) => looks[runId]?.found?.exists !== false && !deleted.includes(runId),
  )
  return (
    <>
      {shown.length > 0 && <Head title={t('copies.title')} note={t('copies.note')} />}
      {shown.length > 0 && (
        <TeamCard>
          {shown.map((one) => (
            <TeamItem
              key={one.runId}
              mark={<TeamIcon icon={Folder01Icon} size={18} />}
              name={<TeamMono>{looks[one.runId]?.found?.branch ?? one.branch ?? '—'}</TeamMono>}
              lines={
                <>
                  {changesText(t, looks[one.runId])}
                  {one.stuck && <span className="block">{t('copies.stuck')}</span>}
                </>
              }
            >
              <OpenCopy runId={one.runId} />
              {!one.stuck && (
                <Button
                  size="md"
                  variant="secondary"
                  disabled={!looks[one.runId]}
                  onClick={() => {
                    // What it holds may have changed since the page opened.
                    void lookInto(one.runId).then((look) => show(one.runId, look))
                    deleting.ask(one)
                  }}
                >
                  {t('copies.delete')}
                </Button>
              )}
            </TeamItem>
          ))}
        </TeamCard>
      )}
      {deleting.asked && (
        <DeleteCopyDialog
          key={deleting.asked.key}
          runId={deleting.asked.about.runId}
          found={looks[deleting.asked.about.runId]?.found ?? null}
          open={deleting.asked.open}
          onClose={deleting.close}
          onDeleted={(runId) => setDeleted((prev) => [...prev, runId])}
        />
      )}
    </>
  )
}

const FILES_SHOWN = 8

function DeleteCopyDialog({
  runId,
  found,
  open,
  onClose,
  onDeleted,
}: {
  runId: string
  /** Null: what is in it could not be seen, which is not the same as nothing. */
  found: TeamWorktreeInspection | null
  open: boolean
  onClose: () => void
  onDeleted: (runId: string) => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const [knows, setKnows] = useState(false)
  const files = found?.dirtyFiles ?? []
  const commits = found?.aheadCommits ?? 0
  const loses = holdsWork(found)
  return (
    <TaskDialog
      open={open}
      title={t('copies.deleteTitle')}
      body={t(
        found === null
          ? 'copies.deleteUnknown'
          : files.length > 0
            ? 'copies.deleteBody'
            : commits > 0
              ? 'copies.deleteOnlyCommits'
              : 'copies.deleteClean',
      )}
      keep={t('copies.keep')}
      action={t('copies.deleteGo')}
      destructive
      disabled={loses && !knows}
      sending={sending !== null}
      failure={failure}
      reason={failure?.code === 'not_allowed' ? t('copies.stuck') : undefined}
      onClose={onClose}
      onAct={async () => {
        const result = await send('delete', () => ask((client) => client.removeWorktree({ runId })))
        if (!result.ok) return
        if (result.data?.recordPending)
          toast(t('copies.recordPending'), undefined, { tone: 'warning' })
        onDeleted(runId)
        onClose()
        void readRuns()
      }}
    >
      {files.length > 0 && (
        <ul className="yy-task-files">
          {files.slice(0, FILES_SHOWN).map((path) => (
            <li key={path}>{path}</li>
          ))}
          {files.length > FILES_SHOWN && (
            <li data-more="">{t('copies.deleteMore', { count: files.length - FILES_SHOWN })}</li>
          )}
        </ul>
      )}
      {commits > 0 && (
        <p className="m-0 text-small text-(--shell-muted)">
          {t('copies.deleteCommits', { count: commits })}
        </p>
      )}
      {loses && (
        <label className="yy-task-ack">
          <Checkbox checked={knows} onCheckedChange={(next) => setKnows(next === true)} />
          {t('copies.deleteAck')}
        </label>
      )}
    </TaskDialog>
  )
}
