// Asks before a company server or a team is taken off this computer. With it goes all that the app
// knows of the runs of its tasks, so the copies of the code they left here are decided on first.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type { MembershipScope, TeamTaskRef } from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { toast } from '@renderer/components/ui/toast'
import { CopyAction } from '@renderer/features/settings/controls'
import { useAppInfo } from '@renderer/lib/use-app-info'
import { useTeamText } from '../team-i18n'
import { Button, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { OpenCopy } from './copies'
import {
  clearLeft,
  findLeft,
  leaveWithCopies,
  mayBeSome,
  type Left,
  type LeftFailure,
} from './left'
import { changesText, holdsWork } from './look'
import { mayGoOn } from './model'
import { useTaskTitle } from './store'
import { useTaskText } from './text'
import './tasks.css'

const TEXT = {
  membership: {
    body: 'leave.bodyMembership',
    only: 'leave.keepFiles',
    notStopped: 'leave.couldNotStop',
    notDeleted: 'leave.keptSome',
  },
  server: {
    body: 'leave.body',
    only: 'leave.onlyServer',
    notStopped: 'leave.notStopped',
    notDeleted: 'leave.notDeleted',
  },
  team: {
    body: 'leave.bodyTeam',
    only: 'leave.onlyTeam',
    notStopped: 'leave.notStoppedTeam',
    notDeleted: 'leave.notDeletedTeam',
  },
} as const

type Doing = 'only' | 'all'

/** What follows the text of the question: what is left here, and the answers. */
export function RemoveQuestion({
  of,
  scope,
  teams,
  isSignedOut = false,
  action,
  onCancel,
  onRemove,
}: {
  /** The IDs of the teams that go. */
  teams: readonly string[]
  /** The app then knows neither a server's teams nor what their tasks left here. */
  isSignedOut?: boolean
  /** What the button says when there is nothing to decide on. */
  action: string
  onCancel: () => void
  /** Removes it. Answers whether that worked. */
  onRemove: () => Promise<boolean>
} & ({ of: 'membership'; scope: MembershipScope } | { of: 'team' | 'server'; scope?: never })) {
  const t = useTaskText()
  const { t: tt } = useTeamText()
  const text = TEXT[of]
  const ids = teams.join('\n')
  const teamIds = useMemo(() => ids.split('\n'), [ids])
  // Undefined while it is being read.
  const [left, setLeft] = useState<Left[] | null | undefined>()
  const [doing, setDoing] = useState<Doing | null>(null)
  const [failure, setFailure] = useState<LeftFailure | 'changed' | null>(null)
  const [knows, setKnows] = useState(false)
  const latest = useRef(0)

  const read = useCallback(async () => {
    const turn = ++latest.current
    const found = await findLeft(teamIds, scope)
    if (turn !== latest.current) return
    if (scope) setKnows(false)
    setLeft(found)
  }, [teamIds, scope])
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

  const isReading = left === undefined && !isSignedOut
  const isUnknown = (!!scope || mayBeSome) && (isSignedOut || left === null)
  const copies = left ?? []
  const isAsked = isUnknown || copies.length > 0
  const isStuck = copies.some(({ run }) => mayGoOn(run))
  const canDelete =
    copies.length > 0 && !isStuck && (!scope || copies.every(({ look }) => look?.found))
  // What a run changes until it is stopped is not known yet.
  const loses = copies.some(
    ({ run, look }) => !look || run.endedAt === null || holdsWork(look.found),
  )

  const remove = async (what: Doing) => {
    setDoing(what)
    setFailure(null)
    if (scope) {
      const failed = await leaveWithCopies(scope, left ?? null, what === 'all', knows, onRemove)
      if (failed && typeof failed === 'object') {
        toast(t('leave.keptSome', { ...failed }), undefined, { tone: 'warning' })
      } else if (failed) {
        setFailure(failed)
        await read()
      }
      setDoing(null)
      return
    }
    const failed = await clearLeft(copies, teamIds, what === 'all')
    if (failed) {
      setFailure(failed)
      await read()
    } else if (await onRemove()) {
      return
    }
    setDoing(null)
  }

  return (
    <>
      {mayBeSome && isReading && <p role="status">{t('leave.reading')}</p>}
      {isAsked && (
        <div className="yy-task-left">
          {isUnknown ? (
            <p role="status">{t(isSignedOut ? 'leave.signedOut' : 'leave.unknown')}</p>
          ) : (
            <>
              <b role="status">{t('leave.title', { count: copies.length })}</b>
              <p>{t(text.body)}</p>
            </>
          )}
          <RunsFolder />
          {copies.map((one) => (
            <LeftCopy
              key={one.run.attemptId}
              {...one}
              isOneOfMany={copies.filter(({ run }) => run.taskId === one.run.taskId).length > 1}
            />
          ))}
        </div>
      )}
      {failure && (
        <p role="alert" className="yy-task-left__failed">
          {t(failure === 'changed' ? 'leave.changed' : text[failure])}
        </p>
      )}
      {canDelete && loses && (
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
          disabled={doing !== null || isReading || (!!scope && (isStuck || isUnknown))}
          loading={doing === 'only'}
          onClick={() => void remove('only')}
        >
          {isAsked ? t(text.only) : action}
        </Button>
        {canDelete && (
          <Button
            size="md"
            variant="destructive"
            disabled={doing !== null || (loses && !knows)}
            loading={doing === 'all'}
            onClick={() => void remove('all')}
          >
            {t(scope ? 'leave.deleteFiles' : 'leave.withCopies')}
          </Button>
        )}
      </div>
    </>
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

/** A task that was tried more than once left as many, which only their numbers tell apart. */
function LeftCopy({ run, look, isOneOfMany }: Left & { isOneOfMany: boolean }) {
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
          {isOneOfMany && <span className="block">{t('leave.attempt', { n: run.attemptNo })}</span>}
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
