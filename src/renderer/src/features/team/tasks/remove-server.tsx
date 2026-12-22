// Asks before a company server is removed. With it goes all that the app knows of the runs of its
// tasks, so the copies of the code they left on this computer have to be decided on first.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { TeamTaskRef, TeamTaskRun } from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { CopyAction } from '@renderer/features/settings/controls'
import { platform } from '@renderer/lib/platform'
import { useAppInfo } from '@renderer/lib/use-app-info'
import { useTeamsForInstance } from '@renderer/stores/teams'
import { useTeamText } from '../team-i18n'
import { Button, TeamCard, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { ask } from './client'
import { OpenCopy } from './copies'
import { changesText, holdsWork, lookInto, type Look } from './look'
import { mayGoOn } from './model'
import { useTaskTitle } from './store'
import { useTaskText } from './text'
import './tasks.css'

interface Left {
  run: TeamTaskRun
  /** Not of a run that is still starting, which has no copy yet. */
  look?: Look
}

/** What these teams' tasks left here or still run here. Null when that could not be read. */
async function findLeft(teamIds: readonly string[]): Promise<Left[] | null> {
  const runs = await ask((client) => client.runs())
  if (!runs.ok) return null
  const left = runs.data.map(async (run): Promise<Left[]> => {
    if (!teamIds.includes(run.teamId)) return []
    const look = run.runId ? await lookInto(run.runId) : undefined
    const isKept = look && look.found?.exists !== false && run.run?.worktreePreserved !== false
    return isKept || run.endedAt === null ? [{ run, look }] : []
  })
  return (await Promise.all(left)).flat()
}

type Doing = 'server' | 'all'
type Failure = 'leave.notStopped' | 'leave.notDeleted'

/** Stops what still runs, since nothing could afterwards, and deletes the copies when asked to. */
async function clear(
  left: readonly Left[],
  teamIds: readonly string[],
  deletes: boolean,
): Promise<Failure | null> {
  for (const { run } of left) {
    if (run.endedAt !== null) continue
    const { teamId, projectId, taskId, attemptId } = run
    const stopped = await ask((client) => client.stop({ teamId, projectId, taskId, attemptId }))
    if (!stopped.ok) return 'leave.notStopped'
  }
  if (!deletes) return null
  // One that was still starting may have its copy by now.
  const now = await findLeft(teamIds)
  if (!now) return 'leave.notDeleted'
  for (const { runId } of now.map(({ run }) => run)) {
    if (!runId) continue
    const deleted = await ask((client) => client.removeWorktree({ runId }))
    if (!deleted.ok && deleted.code !== 'not_found') return 'leave.notDeleted'
  }
  return null
}

export function RemoveServer({
  instanceId,
  name,
  isSignedOut,
  onCancel,
  onRemove,
}: {
  instanceId: string
  name: string
  /** The app then knows neither its teams nor what their tasks left here. */
  isSignedOut: boolean
  onCancel: () => void
  /** Removes the server. Answers whether that worked. */
  onRemove: () => Promise<boolean>
}) {
  const t = useTaskText()
  const { t: tt } = useTeamText()
  const ids = useTeamsForInstance(instanceId)
    .map((team) => team.teamId)
    .join('\n')
  const teamIds = useMemo(() => ids.split('\n'), [ids])
  // Undefined while it is being read.
  const [left, setLeft] = useState<Left[] | null | undefined>()
  const [doing, setDoing] = useState<Doing | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [knows, setKnows] = useState(false)

  const read = useCallback(async () => setLeft(await findLeft(teamIds)), [teamIds])
  useEffect(() => {
    const again = () => void read()
    again()
    // The member may have looked into one meanwhile, and committed what was in it.
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [read])

  useEffect(() => {
    if (!doing) return
    // Escape closes the question, and what was started cannot be taken back.
    const stay = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault()
    }
    window.addEventListener('keydown', stay, true)
    return () => window.removeEventListener('keydown', stay, true)
  }, [doing])

  // Tasks run on Linux only, so elsewhere there is nothing to miss.
  const mayBeSome = platform === 'linux'
  const isReading = left === undefined && !isSignedOut
  const isUnknown = mayBeSome && (isSignedOut || left === null)
  const copies = left ?? []
  const isAsked = isUnknown || copies.length > 0
  const isStuck = copies.some(({ run }) => mayGoOn(run))
  // What a run changes until it is stopped is not known yet.
  const loses = copies.some(
    ({ run, look }) => !look || run.endedAt === null || holdsWork(look.found),
  )

  const remove = async (what: Doing) => {
    setDoing(what)
    setFailure(null)
    const failed = await clear(copies, teamIds, what === 'all')
    if (failed) {
      setFailure(failed)
      await read()
    } else if (await onRemove()) {
      return
    }
    setDoing(null)
  }

  return (
    <TeamCard>
      <div
        className="yy-team-remove-box"
        role="alertdialog"
        aria-labelledby="yy-remove-title"
        aria-describedby="yy-remove-body"
      >
        <b id="yy-remove-title">{tt('teamInstances.info.removeTitle', { server: name })}</b>
        <p id="yy-remove-body">{tt('teamInstances.info.removeBody')}</p>
        {mayBeSome && isReading && <p role="status">{t('leave.reading')}</p>}
        {isAsked && (
          <div className="yy-task-left">
            {isUnknown ? (
              <p role="status">{t(isSignedOut ? 'leave.signedOut' : 'leave.unknown')}</p>
            ) : (
              <>
                <b role="status">{t('leave.title', { count: copies.length })}</b>
                <p>{t('leave.body')}</p>
              </>
            )}
            <RunsFolder />
            {copies.map((one) => (
              <LeftCopy key={one.run.attemptId} {...one} />
            ))}
          </div>
        )}
        {failure && (
          <p role="alert" className="yy-task-left__failed">
            {t(failure)}
          </p>
        )}
        {copies.length > 0 && !isStuck && loses && (
          <label className="yy-task-ack">
            <Checkbox
              checked={knows}
              disabled={doing !== null}
              onCheckedChange={(next) => setKnows(next === true)}
            />
            {t('copies.deleteAck')}
          </label>
        )}
        <div className="yy-team-buttons">
          <Button
            autoFocus
            size="md"
            variant="secondary"
            disabled={doing !== null}
            onClick={onCancel}
          >
            {tt('teamInstances.common.cancel')}
          </Button>
          {isUnknown && !isSignedOut && (
            <Button
              size="md"
              variant="secondary"
              disabled={doing !== null}
              onClick={() => {
                setLeft(undefined)
                void read()
              }}
            >
              {t('leave.again')}
            </Button>
          )}
          <Button
            size="md"
            variant={isAsked ? 'secondary' : 'destructive'}
            disabled={doing !== null || isReading}
            loading={doing === 'server'}
            onClick={() => void remove('server')}
          >
            {isAsked ? t('leave.onlyServer') : tt('teamInstances.info.removeConfirm')}
          </Button>
          {copies.length > 0 && !isStuck && (
            <Button
              size="md"
              variant="destructive"
              disabled={doing !== null || (loses && !knows)}
              loading={doing === 'all'}
              onClick={() => void remove('all')}
            >
              {t('leave.withCopies')}
            </Button>
          )}
        </div>
      </div>
    </TeamCard>
  )
}

/** Where they all are, as the agent host lays them out: each in a folder named after its run. */
function RunsFolder() {
  const { t } = useTeamText()
  const folder = useAppInfo()?.userDataPath
  if (!folder) return null
  const path = [folder, 'team-isolation', 'runs'].join(folder.includes('\\') ? '\\' : '/')
  return (
    <div className="yy-task-left__place">
      <TeamMono>{path}</TeamMono>
      <CopyAction text={path} label={t('teamInstances.common.copy')} />
    </div>
  )
}

function LeftCopy({ run, look }: Left) {
  const t = useTaskText()
  const ref: TeamTaskRef = run
  const title = useTaskTitle(ref)
  const branch = look?.found?.branch ?? run.run?.manifest.repository.branch
  return (
    <TeamItem
      mark={<TeamIcon icon={Folder01Icon} size={18} />}
      name={title || (branch ? <TeamMono>{branch}</TeamMono> : t('busy.plain'))}
      lines={
        <>
          {look && changesText(t, look)}
          {run.endedAt === null && <span className="block">{t('leave.running')}</span>}
          {mayGoOn(run) && <span className="block">{t('copies.stuck')}</span>}
        </>
      }
    >
      {run.runId && <OpenCopy runId={run.runId}>{t('leave.look')}</OpenCopy>}
    </TeamItem>
  )
}
