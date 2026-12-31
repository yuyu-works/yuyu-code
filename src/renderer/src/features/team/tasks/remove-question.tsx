// Asks before a company server or a team is taken off this computer. With it goes all that the app
// knows of the runs of its tasks, so the copies of the code they left here are decided on first.

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Folder01Icon } from '@hugeicons/core-free-icons'
import type {
  LeaveMembershipResult,
  TeamRemovalTarget,
  TeamTaskFailure,
  TeamTaskRef,
} from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { toast } from '@renderer/components/ui/toast'
import { CopyAction } from '@renderer/features/settings/controls'
import { useAppInfo } from '@renderer/lib/use-app-info'
import { useViewStore } from '@renderer/stores/view'
import { useTeamText } from '../team-i18n'
import { Button, TeamIcon, TeamItem, TeamMono } from '../team-parts'
import { ask } from './client'
import { OpenCopy } from './copies'
import type { Left } from './left'
import { changesText, holdsWork } from './look'
import { mayGoOn } from './model'
import { removalReport } from './removal-results'
import { useTaskTitle } from './store'
import { failureText, useTaskText } from './text'
import './tasks.css'

const TEXT = {
  membership: {
    body: 'leave.bodyMembership',
    only: 'leave.keepFiles',
    notStopped: 'leave.couldNotStop',
  },
  server: {
    body: 'leave.body',
    only: 'leave.onlyServer',
    notStopped: 'leave.notStopped',
  },
  team: {
    body: 'leave.bodyTeam',
    only: 'leave.onlyTeam',
    notStopped: 'leave.notStoppedTeam',
  },
} as const

type Doing = 'only' | 'all'
type Preview = { previewId: string; copies: Left[] }
type Failure = 'changed' | 'notStopped' | TeamTaskFailure

/** What follows the text of the question: what is left here, and the answers. */
export function RemoveQuestion({
  target,
  dismissIfEmpty = false,
  action,
  onCancel,
  onAnswer,
}: {
  target: TeamRemovalTarget
  /** A removed team without copies has only its original Dismiss button. */
  dismissIfEmpty?: boolean
  /** What the button says when there is nothing to decide on. */
  action: string
  onCancel: () => void
  onAnswer: (answer: LeaveMembershipResult) => void
}) {
  const t = useTaskText()
  const { t: tt } = useTeamText()
  const text = TEXT[target.of]
  const isSignedOut = target.of === 'server' && target.myAccountId === null
  // Undefined while it is being read.
  const [preview, setPreview] = useState<Preview | null | undefined>()
  const [doing, setDoing] = useState<Doing | null>(null)
  const [failure, setFailure] = useState<{ reason: Failure; previewId?: string } | null>(null)
  const [knows, setKnows] = useState(false)
  const latest = useRef<symbol | null>(null)
  const activePreview = useRef<Preview | null>(null)
  const submitting = useRef(false)

  const read = useCallback(async () => {
    if (submitting.current) return
    const turn = Symbol()
    latest.current = turn
    activePreview.current = null
    setPreview(undefined)
    setKnows(false)
    const found = await ask((client) => client.previewRemoval(target))
    if (turn !== latest.current) return
    activePreview.current = found.ok ? found.data : null
    setPreview(activePreview.current)
    return activePreview.current
  }, [target])

  useEffect(() => {
    if (!doing) return
    // Escape closes the question, and what was started cannot be taken back.
    const stay = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault()
    }
    window.addEventListener('keydown', stay, true)
    return () => window.removeEventListener('keydown', stay, true)
  }, [doing])

  useEffect(() => {
    const previewId = failure?.previewId
    if (previewId) void ask((client) => client.ackRemoval({ previewId }))
  }, [failure])

  const isReading = preview === undefined
  const isUnknown = isSignedOut || preview === null
  const copies = preview?.copies ?? []
  const isAsked = isUnknown || copies.length > 0
  const isStuck = copies.some(({ run }) => mayGoOn(run))
  const canDelete =
    !isUnknown &&
    copies.length > 0 &&
    !isStuck &&
    copies.every(({ look }) => look?.found?.exists && look.found.contentDigest)
  // What a run changes until it is stopped is not known yet.
  const loses = copies.some(
    ({ run, look }) => !look || run.endedAt === null || holdsWork(look.found),
  )

  const remove = useCallback(
    async (what: Doing, shown = preview) => {
      if (!shown || activePreview.current !== shown || submitting.current) return
      const deletes = what === 'all'
      if (isStuck || (deletes && (!canDelete || (loses && !knows)))) return
      submitting.current = true
      activePreview.current = null
      setDoing(what)
      setFailure(null)
      const { previewId } = shown
      const turn = latest.current
      const page = useViewStore.getState().main
      const result = await ask((client) =>
        client.finishRemoval({ previewId, deletes, acceptsLoss: deletes && knows }),
      )
      submitting.current = false
      setDoing(null)
      // A successful removal may itself have taken this question off the page via a snapshot.
      // Leave the receipt for a replacement window if the result cannot be shown here.
      if (page !== useViewStore.getState().main) {
        if (turn === latest.current) void read()
        return
      }
      const removed = result.ok && 'answer' in result.data && result.data.answer.ok
      if (turn !== latest.current && !removed) {
        // A new sign-in closes the confirmation before its result can be shown inline.
        if (
          target.of === 'server' &&
          result.ok &&
          'failure' in result.data &&
          result.data.failure === 'changed'
        ) {
          toast(t('leave.changed'), undefined, { tone: 'warning' })
          void ask((client) => client.ackRemoval({ previewId }))
        }
        return
      }
      if (!result.ok) {
        setFailure({ reason: result.code === 'preview_outdated' ? 'changed' : result })
      } else if ('failure' in result.data) {
        setFailure({ reason: result.data.failure, previewId })
      } else {
        const { report, answer } = result.data
        if (report) {
          toast(removalReport(report), undefined, { tone: 'warning' })
        }
        onAnswer(answer)
        void ask((client) => client.ackRemoval({ previewId }))
        return
      }
      void read()
    },
    [preview, isStuck, canDelete, loses, knows, onAnswer, read, t, target.of],
  )
  const dismiss = useEffectEvent((shown: Preview) => void remove('only', shown))
  useEffect(() => {
    void read().then((initial) => {
      if (dismissIfEmpty && initial?.copies.length === 0) dismiss(initial)
    })
    // Only the original Dismiss click can proceed without another question.
    const again = () => void read()
    window.addEventListener('focus', again)
    return () => {
      latest.current = null
      activePreview.current = null
      window.removeEventListener('focus', again)
    }
  }, [dismissIfEmpty, read])

  return (
    <>
      {isReading && <p role="status">{t('leave.reading')}</p>}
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
          {typeof failure.reason === 'string'
            ? t(failure.reason === 'changed' ? 'leave.changed' : text[failure.reason])
            : failureText(t, failure.reason)}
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
        {preview === null && (
          <Button
            size="md"
            variant="secondary"
            disabled={doing !== null}
            onClick={() => void read()}
          >
            {t('leave.again')}
          </Button>
        )}
        <Button
          size="md"
          variant={isAsked ? 'secondary' : 'destructive'}
          disabled={doing !== null || !preview || isStuck}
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
            {t(target.of === 'membership' ? 'leave.deleteFiles' : 'leave.withCopies')}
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
