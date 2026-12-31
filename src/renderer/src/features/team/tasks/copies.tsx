// The copies of the code that runs of a task left on this computer. Nothing removes them but the
// member, who first sees what is only in there.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { MembershipScope, TeamProjectSummary, TeamTaskSummary } from '@shared/teams'
import { matchesCopy } from '@shared/teams/task-copies'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { toast } from '@renderer/components/ui/toast'
import { useTeamDetail } from '@renderer/stores/teams'
import { Button, Head, SettingsStyles, TeamCard, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { useAsked } from './asked'
import { ask } from './client'
import { CopyChanges } from './copy-changes'
import { TaskDialog } from './dialogs'
import { findLeft, type Left } from './left'
import { changesText, holdsWork, lookInto, type Look } from './look'
import { mayGoOn } from './model'
import { Banner } from './parts'
import { readRuns, useRuns, useSending, useTaskStore } from './store'
import { failureText, useTaskText } from './text'

interface Kept extends Left {
  runId: string
}

function keptOf(copies: readonly Left[]): Kept[] {
  return copies.flatMap(({ run, look }) =>
    run.runId && run.endedAt !== null && run.run?.worktreePreserved !== false
      ? [{ runId: run.runId, run, look }]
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
  const team = useTeamDetail(task.teamId)
  const runs = useRuns()
  const [looks, setLooks] = useState<Record<string, Look>>({})
  const kept = keptOf(
    (runs ?? [])
      .filter(
        (run) =>
          run.teamId === task.teamId &&
          run.projectId === task.projectId &&
          run.taskId === task.taskId,
      )
      .map((run) => ({ run, look: run.runId ? looks[run.runId] : undefined })),
  )
  const ids = kept.map((one) => one.runId).join('\n')

  useEffect(() => {
    let turn = 0
    const look = () => {
      const latest = ++turn
      for (const runId of ids ? ids.split('\n') : []) {
        void lookInto(runId).then((found) => {
          if (latest === turn) setLooks((prev) => ({ ...prev, [runId]: found }))
        })
      }
    }
    look()
    // What is in them changes elsewhere, while the member works on.
    window.addEventListener('focus', look)
    return () => {
      turn++
      window.removeEventListener('focus', look)
    }
  }, [ids])

  if (!team) return null
  const { teamId, instanceId, myAccountId } = team.summary
  return (
    <CopyList kept={kept} scope={{ teamId, instanceId, myAccountId, projectId: task.projectId }} />
  )
}

/** A missing project can also mean the list is incomplete. These are always local copies. */
export function OtherProjectCopies({
  scope,
  projects,
}: {
  scope: MembershipScope
  projects: readonly TeamProjectSummary[]
}) {
  const t = useTaskText()
  const { teamId, instanceId, myAccountId } = scope
  const projectIds = projects
    .map((project) => project.projectId)
    .sort()
    .join('\n')
  const listed = useMemo(() => new Set(projectIds.split('\n')), [projectIds])
  const [left, setLeft] = useState<Left[] | null>()
  const [retry, setRetry] = useState(0)
  // Run events tell us when to look again, never which account owns the files.
  const ended = useTaskStore((state) =>
    (state.runs ?? [])
      .filter((run) => run.teamId === teamId && run.endedAt !== null && !listed.has(run.projectId))
      .map((run) => run.runId)
      .join('\n'),
  )
  useEffect(() => {
    let turn = 0
    const read = () => {
      const latest = ++turn
      void findLeft({ teamId, instanceId, myAccountId, projectId: null }, listed).then((rows) => {
        if (latest === turn) setLeft(rows)
      })
    }
    read()
    window.addEventListener('focus', read)
    return () => {
      turn++
      window.removeEventListener('focus', read)
    }
  }, [teamId, instanceId, myAccountId, listed, ended, retry])

  if (left === null) {
    return (
      <Banner
        action={
          <Button variant="secondary" size="sm" onClick={() => setRetry((n) => n + 1)}>
            {t('board.retry')}
          </Button>
        }
      >
        {t('copies.otherProjectsFailed')}
      </Banner>
    )
  }
  const kept = keptOf((left ?? []).filter(({ run }) => !listed.has(run.projectId)))
  return <CopyList kept={kept} scope={scope} />
}

function CopyList({ kept, scope }: { kept: Kept[]; scope: MembershipScope }) {
  const t = useTaskText()
  const [deleted, setDeleted] = useState<string[]>([])
  const deleting = useAsked<Kept>()
  const [opening, setOpening] = useState<string | null>(null)
  const [viewing, setViewing] = useState<string | null>(null)
  const other = scope.projectId === null

  // One that somebody already deleted by hand is nothing to clean up.
  const shown = kept.filter(
    ({ runId, look }) => look?.found?.exists !== false && !deleted.includes(runId),
  )
  if (!shown.length) return null
  const copies = (
    <>
      <Head
        title={t(other ? 'copies.otherProjectsTitle' : 'copies.title')}
        note={t(other ? 'copies.otherProjectsNote' : 'copies.note')}
      />
      <TeamCard>
        {shown.map(({ runId, run, look }) => (
          <Fragment key={runId}>
            <TeamItem
              mark={<TeamIcon icon={Folder01Icon} size={18} />}
              name={
                <TeamMono>
                  {look?.found?.branch ?? run.run?.manifest.repository.branch ?? '—'}
                </TeamMono>
              }
              lines={
                <>
                  {changesText(t, look)}
                  {mayGoOn(run) && <span className="block">{t('copies.stuck')}</span>}
                </>
              }
            >
              <Button
                size="md"
                variant="secondary"
                aria-expanded={viewing === runId}
                onClick={() => setViewing(viewing === runId ? null : runId)}
              >
                {t(viewing === runId ? 'changes.close' : 'changes.open')}
              </Button>
              <OpenCopy runId={runId} />
              {!mayGoOn(run) && (
                <Button
                  size="md"
                  variant="secondary"
                  disabled={!look || opening !== null}
                  loading={opening === runId}
                  onClick={async () => {
                    setOpening(runId)
                    const preview = await lookInto(runId)
                    setOpening(null)
                    if (!preview.found?.exists || !preview.found.contentDigest) {
                      return toast(t('copies.unknown'), undefined, { tone: 'warning' })
                    }
                    deleting.ask({ runId, run, look: preview })
                  }}
                >
                  {t('copies.delete')}
                </Button>
              )}
            </TeamItem>
            {viewing === runId && (
              <CopyChanges
                key={scope.myAccountId}
                request={{
                  teamId: scope.teamId,
                  projectId: run.projectId,
                  taskId: run.taskId,
                  myAccountId: scope.myAccountId,
                  attemptId: runId,
                }}
              />
            )}
          </Fragment>
        ))}
      </TeamCard>
      {deleting.asked &&
        shown.some((one) => one.runId === deleting.asked?.about.runId && !mayGoOn(one.run)) && (
          <DeleteCopyDialog
            key={deleting.asked.key}
            copy={deleting.asked.about}
            scope={scope}
            open={deleting.asked.open}
            onClose={deleting.close}
            onDeleted={(runId) => setDeleted((prev) => [...prev, runId])}
          />
        )}
    </>
  )
  // Only a task's own page already has the settings card styles.
  if (!other) return copies
  return (
    <section className="ui-ss kettu-settings" aria-label={t('copies.otherProjectsTitle')}>
      <SettingsStyles />
      {copies}
    </section>
  )
}

const FILES_SHOWN = 8

function DeleteCopyDialog({
  copy,
  scope,
  open,
  onClose,
  onDeleted,
}: {
  copy: Kept
  scope: MembershipScope
  open: boolean
  onClose: () => void
  onDeleted: (runId: string) => void
}) {
  const t = useTaskText()
  const { sending, failure, send } = useSending()
  const [knows, setKnows] = useState(false)
  const { runId, run } = copy
  const found = copy.look?.found ?? null
  const expectedDigest = found?.contentDigest
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = open
    return () => {
      active.current = false
    }
  }, [open])
  const outdated = failure?.code === 'preview_outdated'
  const files = found?.dirtyFiles ?? []
  const commits = found?.aheadCommits ?? 0
  const ignored = found?.ignoredFiles ?? 0
  const stashes = found?.stashCount ?? 0
  const other = found?.otherCommits ?? 0
  const warnings = [
    ['copies.deleteIgnored', ignored],
    ['copies.deleteStashes', stashes],
    ['copies.deleteCommits', commits],
    ['copies.deleteOtherCommits', other],
  ] as const
  const loses = holdsWork(found)
  return (
    <TaskDialog
      open={open}
      title={t('copies.deleteTitle')}
      body={t(
        found === null
          ? 'copies.deleteUnknown'
          : files.length > 0 || ignored > 0 || stashes > 0
            ? 'copies.deleteBody'
            : commits > 0 || other > 0
              ? 'copies.deleteOnlyCommits'
              : 'copies.deleteClean',
      )}
      keep={t('copies.keep')}
      action={t('copies.deleteGo')}
      destructive
      disabled={outdated || !expectedDigest || (loses && !knows)}
      sending={sending !== null}
      failure={failure}
      reason={
        outdated
          ? t('leave.changed')
          : failure?.code === 'not_allowed'
            ? t('copies.stuck')
            : undefined
      }
      onClose={onClose}
      onAct={async () => {
        if (!expectedDigest || !active.current) return
        const result = await send('delete', async () => {
          // The account can change while the dialog is open. Recheck only this copy's contents.
          const latest = await ask((client) => client.runsForLeave(scope))
          if (!latest.ok) return latest
          const current = latest.data.find((item) => item.runId === runId)
          if (
            !active.current ||
            !current ||
            current.teamId !== run.teamId ||
            current.projectId !== run.projectId ||
            current.taskId !== run.taskId ||
            current.attemptId !== run.attemptId ||
            current.endedAt === null ||
            current.run?.worktreePreserved === false ||
            mayGoOn(current) ||
            !matchesCopy(copy, { run: current, look: await lookInto(runId) }, knows) ||
            !active.current
          ) {
            return { ok: false as const, code: 'preview_outdated' as const }
          }
          return ask((client) => client.removeWorktree({ runId, expectedDigest }))
        })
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
      {warnings.map(
        ([key, count]) =>
          count > 0 && (
            <p key={key} className="m-0 text-small text-(--shell-muted)">
              {t(key, { count })}
            </p>
          ),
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
