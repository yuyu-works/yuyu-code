// One routine, opened from the list: what its runs came to, with its settings beside them, a line
// each. New routine keeps the page of its own that it has.

import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  Alert02Icon,
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowUpRight01Icon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  StopCircleIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  canRunRoutineNow,
  keptRunFields,
  keptRunsOf,
  ROUTINE_NAME_CHARS,
  type KeptRuns,
  type KeptRunSessions,
  type RoutineView,
} from '@shared/routines'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { WaitDots } from '@renderer/features/session/turn-dots'
import { TopBar } from '@renderer/features/shell/top-bar'
import { AwayContent, WindowHostAway } from '@renderer/features/shell/window-host-away'
import { errorMessage } from '@renderer/lib/host'
import { useNow, useSeconds } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { agentName } from '@renderer/stores/agents'
import {
  disposeRoutineDraftSaver,
  loadRoutinePage,
  routinesRead,
  useRoutinesStore,
} from '@renderer/stores/routines'
import { openRoutines } from '@renderer/stores/view'
import { useHostName } from '@renderer/stores/window-host'
import { DeleteRoutineDialog } from './delete-routine-dialog'
import { tallySentences } from './detail-model'
import { useHoldText } from './hold-text'
import { Notice, SettingsStyles, Toggle } from './kit'
import { pauseNotice, pausePercent, routineState } from './model'
import { RoutineMenuItems } from './routine-menu'
import { ResultBones, RoutineResults } from './routine-results'
import { OwnerMark } from './routine-row'
import { RoutineSettings } from './routine-settings'
import { leaveRoutine, useBackOnEscape, useKeptScroll, useVisit } from './routine-visit'
import { stateSentences } from './rows-model'
import { RunAnnouncements } from './run-history'
import { useKeptFocus } from './use-kept-focus'
import { useRoutineActions, type RoutineActions } from './use-routine-actions'
import { useRoutineBots } from './use-routine-bots'
import { useRoutineEdits, type RoutineEdits } from './use-routine-edits'
import { useRoutineOwner } from './use-routine-owner'
import './routine-detail.css'

export default function RoutineDetail({ routineId }: { routineId: string }) {
  const { t } = useTranslation('routines')
  const routine = useRoutinesStore((s) => s.byId[routineId])
  // Until every host's routines are read, a routine of one not read yet is not known to be gone.
  const loaded = useRoutinesStore(
    (s) => s.loaded && Object.values(s.others).every((other) => other.loaded),
  )
  const loadError = useRoutinesStore((s) => s.error)
  const unseen = routine ? routine.unseen.ended + routine.unseen.failed : 0

  useBackOnEscape()
  useVisit(routineId)
  useEffect(() => {
    loadRoutinePage(routineId)
  }, [routineId])
  // Showing the page counts its ended runs as seen, as new ones end while it shows.
  useEffect(() => {
    if (unseen === 0) return
    useRoutinesStore
      .getState()
      .markSeen(routineId)
      .catch((failure: unknown) => {
        console.warn(`Could not mark the routine's runs seen: ${errorMessage(failure)}`)
      })
  }, [routineId, unseen])

  if (routine) return <Opened key={routine.id} routine={routine} />
  return (
    <Shell acts={null}>
      {loaded ? (
        <div className="k-routine__missing">
          <span>{loadError ? t('page.loadFailed') : t('routine.deleted')}</span>
          <Button size="md" variant="secondary" onClick={leaveRoutine}>
            {t('routine.backToRoutines')}
          </Button>
        </div>
      ) : (
        <Bones />
      )}
    </Shell>
  )
}

function Shell({
  routineId,
  acts,
  children,
}: {
  routineId?: string
  acts: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation('routines')
  const { ref, onScroll } = useKeptScroll(
    routineId,
    routineId === undefined ? undefined : { kind: 'routine', routineId },
  )
  return (
    <div data-kettu-region="routines" className="flex h-full flex-col">
      <SettingsStyles />
      <TopBar className="k-routine__bar">
        <button
          type="button"
          className="k-back"
          aria-label={t('routine.back')}
          onClick={leaveRoutine}
        >
          <Icon icon={ArrowLeft01Icon} size={15} />
          <span>{t('routine.back')}</span>
        </button>
        {acts}
      </TopBar>
      <div ref={ref} className="k-scroll" onScroll={onScroll}>
        <div className="ui-as-page k-ro">{children}</div>
      </div>
    </div>
  )
}

function Opened({ routine }: { routine: RoutineView }) {
  const owner = useRoutineOwner(routine)
  const { hostId, away } = owner
  const hostName = useHostName()
  const read = useRoutinesStore((s) => routinesRead(s, hostId).read)
  const edits = useRoutineEdits(routine)
  const actions = useRoutineActions(routine, edits.setError)
  const nameField = useRef<HTMLTextAreaElement>(null)
  const [deleting, setDeleting] = useState(false)
  // A lower number of kept sessions that would remove some, until it is confirmed.
  const [trimming, setTrimming] = useState<KeptRunSessions | null>(null)
  useRoutineBots(hostId, away, NO_ROUTINES)

  const keep = (kept: KeptRuns) => {
    if (kept !== 'all' && kept < routine.sessions) setTrimming(kept)
    else edits.save(keptRunFields(kept, routine))
  }

  return (
    <Shell
      routineId={routine.id}
      acts={
        <Acts
          routine={routine}
          away={away}
          actions={actions}
          nameField={nameField}
          onDelete={() => setDeleting(true)}
        />
      }
    >
      <RunAnnouncements />
      <Notices
        routine={routine}
        away={away}
        read={read}
        edits={edits}
        actions={actions}
        keep={keep}
      />
      <AwayContent away={away}>
        <div className="k-ro__grid">
          <header className="k-ro__head">
            <OwnerMark owner={owner} size={44} />
            <div>
              <Name edits={edits} field={nameField} />
              <About routine={routine} offline={away ? hostName(hostId) : null} />
            </div>
          </header>
          <RoutineSettings routine={routine} owner={owner} edits={edits} onKept={keep} />
          <RoutineResults routine={routine} away={away} />
        </div>
      </AwayContent>
      {deleting && (
        <DeleteRoutineDialog
          routine={routine}
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(false)
          }}
          onDeleted={() => {
            disposeRoutineDraftSaver(routine.id)
            openRoutines({ toList: true, restoreScroll: true })
          }}
        />
      )}
      <KeptDialog
        routine={routine}
        kept={trimming}
        onClose={() => setTrimming(null)}
        onConfirm={(kept) => edits.save(keptRunFields(kept, routine))}
      />
    </Shell>
  )
}

const NO_ROUTINES: readonly RoutineView[] = []

/** What can be done with it, at the end of the title row: run it or stop it, its switch, More. */
function Acts({
  routine,
  away,
  actions,
  nameField,
  onDelete,
}: {
  routine: RoutineView
  away: boolean
  actions: RoutineActions
  nameField: RefObject<HTMLTextAreaElement | null>
  onDelete: () => void
}) {
  const { t } = useTranslation('routines')
  const { activeRun: active } = routine
  const { stopping } = actions
  const renaming = useRef(false)
  const acts = useRef<HTMLSpanElement>(null)
  // A parent waiting for reports can be stopped even while Run now is available.
  const kept = useKeptFocus(() => acts.current?.querySelector<HTMLElement>('[data-run]'))
  return (
    <span ref={acts} inert={away} className={cn('k-routine__acts', away && 'opacity-50')} {...kept}>
      {active && (
        <>
          {(active.status !== 'queued' || active.sessionId) && (
            <Button
              size="sm"
              variant="secondary"
              className="k-ro__look"
              iconRight={<Icon icon={ArrowUpRight01Icon} size={13} />}
              disabled={!active.sessionId || actions.opening}
              onClick={actions.viewActive}
            >
              {t('routine.viewRunningSession')}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            className="k-routine-stop"
            data-run=""
            icon={
              stopping ? (
                <WaitDots className="text-current" />
              ) : (
                <Icon icon={StopCircleIcon} size={13} />
              )
            }
            aria-label={t(stopping ? 'routine.stoppingRun' : 'routine.stopRun')}
            disabled={stopping}
            onClick={actions.stop}
          >
            {t(stopping ? 'routine.stoppingRun' : 'routine.stopRun')}
          </Button>
        </>
      )}
      {canRunRoutineNow(routine) && (
        <Button
          size="sm"
          variant="secondary"
          data-run=""
          icon={<Icon icon={PlayIcon} size={13} />}
          aria-label={t('routine.runNow')}
          disabled={actions.starting}
          onClick={actions.runNow}
        >
          {t('routine.runNow')}
        </Button>
      )}
      <Toggle
        on={routine.enabled}
        label={t(routine.enabled ? 'page.switchOff' : 'page.switchOn', { name: routine.name })}
        onChange={actions.toggle}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className="ui-as-icon-btn"
              aria-label={t('routine.more')}
              title={t('routine.more')}
            />
          }
        >
          <Icon icon={MoreHorizontalIcon} size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-48"
          finalFocus={() => {
            if (!renaming.current) return true
            renaming.current = false
            nameField.current?.select()
            return nameField.current
          }}
        >
          <RoutineMenuItems
            routine={routine}
            onViewRun={actions.viewActive}
            onRunNow={active?.waitingForChildren ? actions.runNow : undefined}
            onViewLastRun={routine.lastRun?.sessionId ? actions.viewLast : undefined}
            onRename={() => {
              renaming.current = true
            }}
            onDuplicate={actions.duplicate}
            onDelete={onDelete}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

/** Its name as the page's title, edited where it stands. */
function Name({
  edits,
  field,
}: {
  edits: RoutineEdits
  field: RefObject<HTMLTextAreaElement | null>
}) {
  const { t } = useTranslation('routines')
  const { name } = edits
  const cancelled = useRef(false)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancelled.current = event.key === 'Escape'
    event.currentTarget.blur()
  }
  return (
    // The heading grows with a copy of the text, and the field fills it.
    <h2 className="ui-as-page-title k-ro__name" aria-label={name} data-text={name}>
      <textarea
        ref={field}
        rows={1}
        value={name}
        maxLength={ROUTINE_NAME_CHARS}
        aria-label={t('routine.name')}
        title={t('routine.rename')}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => edits.editName(event.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (cancelled.current) edits.cancelName()
          else edits.saveName()
          cancelled.current = false
        }}
      />
    </h2>
  )
}

/** How it stands, its schedule and how its last runs went; by the second while a run is on. */
function About(props: { routine: RoutineView; offline: string | null }) {
  const { kind } = routineState(props.routine)
  return kind === 'running' || kind === 'waiting' ? (
    <TickingWords {...props} />
  ) : (
    <Words {...props} now={null} />
  )
}

function TickingWords(props: { routine: RoutineView; offline: string | null }) {
  return <Words {...props} now={useSeconds()} />
}

function Words({
  routine,
  offline,
  now,
}: {
  routine: RoutineView
  offline: string | null
  /** The time to the second, or null for the page's slower clock. */
  now: number | null
}) {
  const { t } = useTranslation('routines')
  const slow = useNow()
  const said = [
    ...stateSentences(routine, now ?? slow, offline, true),
    ...tallySentences(routine, slow),
  ]
  return (
    <p className="ui-as-page-sub">
      {said.map((words, i) => (
        <Fragment key={i}>
          {/* The space the language puts between two sentences. */}
          {i > 0 && t('rows.next', { a: '', b: '' })}
          <span>{words}</span>
        </Fragment>
      ))}
    </p>
  )
}

/** What the page has to say before anything else, over both columns. */
function Notices({
  routine,
  away,
  read,
  edits,
  actions,
  keep,
}: {
  routine: RoutineView
  away: boolean
  read: boolean
  edits: RoutineEdits
  actions: RoutineActions
  keep: (kept: KeptRuns) => void
}) {
  const { t } = useTranslation('routines')
  const { hostId } = useRoutineOwner(routine)
  const now = useNow()
  const list = useRef<HTMLDivElement>(null)
  const state = routineState(routine)
  const holdText = useHoldText(routine)
  const asked = routine.syncedKeptRunSessions
  const { error } = edits
  // A setting far down the page can fail to save, and why is said up here.
  useLayoutEffect(() => {
    if (error) list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [error])

  return (
    <div ref={list} className="k-ro__notices">
      {away && <WindowHostAway hostId={hostId} read={read} />}
      {state.kind === 'waiting' && (
        <Notice
          tone="amber"
          mark={<Icon icon={AlertCircleIcon} size={16} />}
          title={t('routine.waitingTitle')}
          action={
            routine.activeRun?.sessionId && (
              <Button size="md" variant="secondary" onClick={actions.viewActive}>
                {t('routine.openRun')}
              </Button>
            )
          }
        >
          {t('routine.waitingDescription')}
        </Notice>
      )}
      {state.kind === 'paused' && state.pause && (
        <Notice
          tone="amber"
          mark={<Icon icon={PauseIcon} size={16} />}
          title={t('pause.title', { agent: agentName(state.pause.agentId, hostId) })}
        >
          {pauseNotice(state.pause, pausePercent(routine), now, hostId)}
        </Notice>
      )}
      {holdText && (
        <Notice tone="amber" mark={<Icon icon={Alert02Icon} size={16} />}>
          {holdText}
        </Notice>
      )}
      {asked !== undefined && (
        <Notice
          tone="amber"
          mark={<Icon icon={Alert02Icon} size={16} />}
          title={t('routine.keptAskedTitle', { count: asked })}
          action={
            <>
              <Button
                size="md"
                variant="secondary"
                onClick={() => edits.save(keptRunFields(keptRunsOf(routine), routine))}
              >
                {t('routine.keptAskedDecline')}
              </Button>
              <Button size="md" variant="secondary" onClick={() => keep(asked)}>
                {t('routine.keptAskedAccept', { count: asked })}
              </Button>
            </>
          }
        >
          {t('routine.keptAskedDescription')}
        </Notice>
      )}
      {error && (
        <Notice tone="red" mark={<Icon icon={Alert02Icon} size={16} />}>
          {error}
        </Notice>
      )}
    </div>
  )
}

/** Asks before keeping fewer sessions removes some. */
function KeptDialog({
  routine,
  kept,
  onClose,
  onConfirm,
}: {
  routine: RoutineView
  kept: KeptRunSessions | null
  onClose: () => void
  onConfirm: (kept: KeptRunSessions) => void
}) {
  const { t } = useTranslation('routines')
  return (
    <AlertDialog
      protected
      surface="confirm"
      open={kept !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {kept !== null && (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('routine.keptConfirmTitle', { count: routine.sessions - kept })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('routine.keptConfirm', { count: kept })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('routine.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                onConfirm(kept)
                onClose()
              }}
            >
              {t('routine.keptConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
}

/** The page being read: the shapes of its two columns. */
function Bones() {
  return (
    <div aria-hidden className="k-ro__grid">
      <div className="k-ro__head">
        <span className="k-bone" style={{ width: 44, height: 44 }} />
        <div className="grid gap-2.5">
          <span className="k-bone" style={{ width: 180, height: 16 }} />
          <span className="k-bone" style={{ width: '70%' }} />
        </div>
      </div>
      <div className="k-ro__side" data-open="">
        <div className="k-rl__card" style={{ height: 150 }} />
        <div className="k-rl__card" style={{ height: 420 }} />
      </div>
      <div className="k-ro__main">
        <div className="k-ro__runs">
          <ResultBones />
        </div>
      </div>
    </div>
  )
}
