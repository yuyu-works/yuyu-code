// The copies of the code that runs of a task left on this computer. Nothing removes them but the
// member, who first sees what is only in there.

import { useCallback, useEffect, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { TeamTaskRun, TeamTaskSummary } from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { toast } from '@renderer/components/ui/toast'
import { Button, Head, TeamCard, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { useAsked } from './asked'
import { ask, taskClient, type CopyInspection } from './client'
import { TaskDialog } from './dialogs'
import { readRuns, useRuns, useSending } from './store'
import { failureText, useTaskText, type TaskTranslate } from './text'

/** What a copy holds. Null while it is being looked at; `found` is null when it could not be. */
interface Look {
  found: CopyInspection | null
}

interface Kept {
  runId: string
  attemptNo: number
  branch: string | null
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
          },
        ]
      : [],
  )
}

async function lookInto(runId: string): Promise<Look> {
  const result = await ask((client) => client.inspectWorktree({ runId }))
  return { found: result.ok ? result.data : null }
}

function changesText(t: TaskTranslate, look: Look | undefined): string {
  if (!look) return t('copies.checking')
  if (!look.found) return t('copies.unknown')
  const { dirtyFiles, aheadCommits } = look.found
  return (
    [
      dirtyFiles.length > 0 && t('copies.dirty', { count: dirtyFiles.length }),
      aheadCommits > 0 && t('copies.ahead', { count: aheadCommits }),
    ]
      .filter(Boolean)
      .join(' · ') || t('copies.clean')
  )
}

export function KeptCopies({ task }: { task: TeamTaskSummary }) {
  const t = useTaskText()
  const runs = useRuns()
  const [looks, setLooks] = useState<Record<string, Look>>({})
  const [deleted, setDeleted] = useState<string[]>([])
  const deleting = useAsked<Kept>()
  const opens = taskClient()?.openWorktree !== undefined
  const { sending, send } = useSending()

  const kept = keptOf(runs ?? [], task.taskId)
  const ids = kept.map((one) => one.runId).join('\n')

  const show = useCallback(
    (runId: string, look: Look) => setLooks((prev) => ({ ...prev, [runId]: look })),
    [],
  )
  useEffect(() => {
    for (const runId of ids ? ids.split('\n') : []) {
      void lookInto(runId).then((look) => show(runId, look))
    }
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
              lines={changesText(t, looks[one.runId])}
            >
              {opens && (
                <Button
                  size="md"
                  variant="secondary"
                  loading={sending === one.runId}
                  onClick={async () => {
                    const result = await send(one.runId, () =>
                      ask(async (client) =>
                        client.openWorktree
                          ? client.openWorktree({ runId: one.runId })
                          : { ok: false, code: 'unsupported' },
                      ),
                    )
                    if (!result.ok) toast(failureText(t, result), undefined, { tone: 'warning' })
                  }}
                >
                  {t('copies.open')}
                </Button>
              )}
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
  found: CopyInspection | null
  open: boolean
  onClose: () => void
  onDeleted: (runId: string) => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const [knows, setKnows] = useState(false)
  const files = found?.dirtyFiles ?? []
  const commits = found?.aheadCommits ?? 0
  const loses = found === null || files.length > 0 || commits > 0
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
      onClose={onClose}
      onAct={async () => {
        const result = await send('delete', () => ask((client) => client.removeWorktree({ runId })))
        if (!result.ok) return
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
