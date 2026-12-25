// The Routines page as rows: a line on how things stand, then the routines that need the user,
// those that go on by themselves, and those that are off; with none yet, examples to start from.

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  Alert02Icon,
  Calendar03Icon,
  InboxIcon,
  Link01Icon,
  NewsIcon,
  PackageIcon,
  PlusSignIcon,
  TestTube01Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { newRoutineDraftKey } from '@shared/routine-new-draft'
import {
  countRoutinesByOwnership,
  filterRoutinesByOwnership,
  type RoutineOwnershipFilter,
  type RoutineView,
} from '@shared/routines'
import { nextRuns } from '@shared/schedule'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { Trans } from '@renderer/components/trans'
import { useNarrowWindow, usePhoneWindow } from '@renderer/features/shell/narrow'
import { PageHead } from '@renderer/features/shell/top-bar'
import { AwayContent, WindowHostAway } from '@renderer/features/shell/window-host-away'
import { basename } from '@renderer/lib/format'
import { moveGridFocus } from '@renderer/lib/grid-focus'
import { errorMessage, routineHost } from '@renderer/lib/host'
import { isMac } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import { isAway, useOtherHosts } from '@renderer/stores/hosts'
import { clearNewRoutineDraft, useRoutinesStore } from '@renderer/stores/routines'
import { ONLINE_HOSTS, openRoutine, returnedTo, useViewStore } from '@renderer/stores/view'
import { useActiveHostWorkspace, useHostName, useNamesHosts } from '@renderer/stores/window-host'
import { DeleteRoutineDialog } from './delete-routine-dialog'
import { ROUTINE_EXAMPLES, routineExample, type RoutineExampleId } from './examples'
import { Notice, SettingsStyles } from './kit'
import { clockTime, pausePercentsText, routineUnseenKind } from './model'
import { RoutineRow, RowGroup } from './routine-row'
import { takeVisit } from './routine-visit'
import { groupRoutines, listSummary, plainWords, unseenTotal } from './rows-model'
import { RunAnnouncements } from './run-history'
import { focusIsLost, useKeptFocus } from './use-kept-focus'
import { useRoutineBots } from './use-routine-bots'
import { useWindowRoutines } from './window-routines'

/** Where the list was scrolled to, for coming back to it from a routine or another page. */
let listTop = 0

/** The rows in order, for finding the place of one now gone. */
let listRows: readonly string[] = []

const ROW_CONTROLS = ['.k-rl__open', '.k-rl__go', '.k-rl__more', '[role=switch]']

/** Where the keyboard goes on in the list from a row: there, or in the one that took its place. */
function rowControl(
  list: HTMLElement | null,
  id: string | null,
  selector = '[data-routine-row]',
): HTMLElement | null {
  if (!list) return null
  const rows = [...list.querySelectorAll<HTMLElement>('[data-routine]')]
  const row = rows.find(({ dataset }) => dataset.routine === id)
  if (row) {
    return (
      row.querySelector<HTMLElement>(`${selector}:not(:disabled)`) ??
      row.querySelector<HTMLElement>('[data-routine-row]')
    )
  }
  const at = id === null ? 0 : Math.max(0, listRows.indexOf(id))
  // With the last routine gone, the examples are what the list has.
  return (rows[Math.min(at, rows.length - 1)] ?? list).querySelector('[data-routine-row]')
}

/** The rows are one Tab stop: the arrow keys, Home and End move between them, across the groups. */
const moveRowFocus = (event: KeyboardEvent<HTMLElement>): void =>
  moveGridFocus(event, '[data-routine-row]')

/** The words for the computers whose routines the page lists; none while there is only this one. */
function usePlace(hostId: string | null | undefined): string | null {
  const { t } = useTranslation('routines')
  const workspace = useActiveHostWorkspace()
  const online = useViewStore((s) => s.hostFilter === ONLINE_HOSTS)
  const hostName = useHostName()
  if (!useNamesHosts()) return null
  if (hostId === null) return t(isMac ? 'rows.sum.thisMac' : 'rows.sum.thisComputer')
  if (hostId !== undefined) return t('rows.sum.host', { host: hostName(hostId) })
  if (workspace) return t('rows.sum.host', { host: workspace.name })
  return t(online ? 'rows.sum.onlineHosts' : 'rows.sum.allHosts')
}

export default function RoutineRowsPage() {
  const { t } = useTranslation('routines')
  const { routines, read, hostId, away } = useWindowRoutines()
  const phone = usePhoneWindow()
  const narrow = useNarrowWindow()
  const now = useNow()
  const place = usePlace(hostId)
  const namesHosts = useNamesHosts()
  const hostName = useHostName()
  const others = useOtherHosts()
  const scroller = useRef<HTMLDivElement>(null)
  // An away computer's list is what was last read; why its reads fail is the notice above it.
  const loaded = read.loaded || away
  const problem = away ? null : read.problem
  const loadError = away ? null : read.error
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [marking, setMarking] = useState(false)
  const [filter, setFilter] = useState<RoutineOwnershipFilter>('all')

  useEffect(() => {
    if (!useRoutinesStore.getState().loaded) void useRoutinesStore.getState().load()
  }, [])
  useRoutineBots(hostId, away, routines)

  useLayoutEffect(() => {
    if (loaded && returnedTo({ kind: 'routines' })) scroller.current?.scrollTo({ top: listTop })
  }, [loaded])
  // Routines in the sidebar, chosen again while its page shows, goes back to the top.
  const resetSeq = useViewStore((s) => s.sidebarResetSeq.routines)
  const seenReset = useRef(resetSeq)
  useEffect(() => {
    if (resetSeq === seenReset.current) return
    seenReset.current = resetSeq
    listTop = 0
    scroller.current?.scrollTo({ top: 0 })
  }, [resetSeq])

  const offline = useMemo(() => {
    const ids = new Set(others.filter((o) => isAway(o.connection)).map((o) => o.id))
    return (routine: RoutineView) => {
      const on = routineHost(routine.id)
      return on !== null && ids.has(on)
    }
  }, [others])
  const counts = useMemo(() => countRoutinesByOwnership(routines), [routines])
  const shown = useMemo(() => filterRoutinesByOwnership(routines, filter), [routines, filter])
  const groups = useMemo(() => groupRoutines(shown, offline), [shown, offline])
  const all = [...groups.need, ...groups.usual, ...groups.off]
  const tabStop = all.some((routine) => routine.id === active) ? active : all[0]?.id
  const kept = useKeptFocus((gone) =>
    rowControl(
      scroller.current,
      gone.closest<HTMLElement>('[data-routine]')?.dataset.routine ?? null,
      ROW_CONTROLS.find((selector) => gone.matches(selector)),
    ),
  )
  // Back from a routine, the keyboard goes on from its row.
  useLayoutEffect(() => {
    if (!loaded) return
    const visited = takeVisit()
    if (visited === null || !returnedTo({ kind: 'routines' }) || !focusIsLost()) return
    rowControl(scroller.current, visited)?.focus({ preventScroll: true })
  }, [loaded])
  useLayoutEffect(() => {
    listRows = all.map((routine) => routine.id)
  })
  const target = useRoutinesStore((s) => (deleting ? s.byId[deleting] : undefined))

  const listed = loaded && routines.length > 0
  const empty = loaded && !listed && !loadError && !problem && !away
  // A filter that leaves none has nothing to sum up, so the head still speaks of them all.
  const summed = shown.length > 0 ? shown : routines
  const unseen = unseenTotal(summed)
  const head = ((): { title: string; about: string | null } => {
    if (listed) {
      const grouped = summed === shown ? groups : groupRoutines(summed, offline)
      return listSummary(summed, grouped, { place, now, away: offline })
    }
    if (loadError) return { title: t('rows.error.title'), about: t('rows.error.about') }
    if (problem) return { title: t('rows.error.title'), about: null }
    if (away) return { title: t('page.title'), about: null }
    return { title: t('rows.empty.title'), about: t('rows.empty.about') }
  })()

  const markAll = () => {
    setError(null)
    setMarking(true)
    useRoutinesStore
      .getState()
      .markAllSeen(summed.filter((r) => routineUnseenKind(r) !== null).map((r) => r.id))
      .catch((caught: unknown) => setError(errorMessage(caught)))
      .finally(() => setMarking(false))
  }

  const newButton = away ? null : (
    <Button
      size="sm"
      icon={<Icon icon={PlusSignIcon} size={14} />}
      onClick={() => {
        clearNewRoutineDraft(newRoutineDraftKey({ fixedHost: hostId }))
        openRoutine(null)
      }}
    >
      {t('page.new')}
    </Button>
  )
  const filterControl = listed ? (
    <SegmentedControl<RoutineOwnershipFilter>
      size="sm"
      variant="tray"
      aria-label={t('page.filterLabel')}
      value={filter}
      onChange={setFilter}
      options={[
        { value: 'all', label: t('rows.filter.all'), count: counts.all },
        { value: 'bot', label: t('rows.filter.bot'), count: counts.bot },
        { value: 'standalone', label: t('rows.filter.standalone'), count: counts.standalone },
      ]}
    />
  ) : null

  const notices: ReactNode[] = []
  const alert = <Icon icon={Alert02Icon} size={16} />
  if (problem) {
    notices.push(
      <Notice key="problem" tone="red" mark={alert} title={t('page.unreadableTitle')}>
        {problem.backup
          ? t('page.unreadable', { backup: basename(problem.backup) })
          : t('page.unreadableGone')}
      </Notice>,
    )
  }
  if (loadError) {
    notices.push(
      <Notice
        key="load"
        tone="red"
        mark={alert}
        title={loadError}
        action={
          <Button
            size="md"
            variant="secondary"
            onClick={() => void useRoutinesStore.getState().load(hostId ?? null)}
          >
            {t('page.retry')}
          </Button>
        }
      >
        {listed ? t('rows.error.stale') : t('rows.error.advice')}
      </Notice>,
    )
  }
  if (error) {
    notices.push(
      <Notice key="error" tone="red" mark={alert}>
        {error}
      </Notice>,
    )
  }

  const row = (routine: RoutineView) => (
    <RoutineRow
      key={routine.id}
      routine={routine}
      host={namesHosts && hostId === undefined ? hostName(routineHost(routine.id)) : null}
      tabbable={routine.id === tabStop}
      onFocus={() => setActive(routine.id)}
      onDelete={() => setDeleting(routine.id)}
      onError={setError}
    />
  )
  const { need, usual, off } = groups
  const alone = [need, usual, off].filter((group) => group.length > 0).length === 1
  const usualTitle = t(need.length > 0 ? 'rows.group.usual' : 'rows.group.on')

  return (
    <div data-kettu-region="routines" className="flex h-full flex-col">
      <PageHead page="routines" title={t('page.title')}>
        {filterControl && !narrow && (
          <span className="k-rl-bar__mid" inert={away}>
            {filterControl}
          </span>
        )}
        {newButton && <span className="k-rl-bar__end">{newButton}</span>}
      </PageHead>
      <div
        ref={scroller}
        className="k-scroll"
        {...kept}
        onScroll={(event) => {
          listTop = event.currentTarget.scrollTop
        }}
      >
        <SettingsStyles />
        <div className="ui-as-page k-rl">
          <RunAnnouncements />
          {!loaded ? (
            <Loading />
          ) : (
            <header className="k-rl__head">
              <h2 className="ui-as-page-title">{head.title}</h2>
              {head.about !== null && (
                <p className="ui-as-page-sub">
                  {listed && unseen > 0 && !away ? (
                    <>
                      {t('rows.next', { a: head.about, b: '' })}
                      <span className="k-rl__fresh">
                        <Trans
                          t={t}
                          i18nKey="rows.sum.fresh"
                          count={unseen}
                          components={{
                            read: (
                              <button
                                type="button"
                                className="k-rl__read"
                                disabled={marking}
                                onClick={markAll}
                              />
                            ),
                          }}
                        />
                      </span>
                    </>
                  ) : (
                    head.about
                  )}
                </p>
              )}
            </header>
          )}
          {narrow && (filterControl || (phone && newButton)) && (
            <div className="k-rl__tools" inert={away}>
              {filterControl}
              {phone && newButton}
            </div>
          )}
          <WindowHostAway read={read.read} className="mt-5" />
          {notices.length > 0 && <div className="k-rl__notices">{notices}</div>}
          <AwayContent away={away}>
            {empty && <Examples />}
            {listed && (
              <div onKeyDown={moveRowFocus}>
                {need.length > 0 && (
                  <RowGroup
                    title={t('rows.group.need')}
                    label={t('rows.group.need')}
                    count={need.length}
                    tone="need"
                  >
                    {need.map(row)}
                  </RowGroup>
                )}
                {usual.length > 0 && (
                  <RowGroup
                    title={alone ? null : usualTitle}
                    label={usualTitle}
                    count={usual.length}
                  >
                    {usual.map(row)}
                  </RowGroup>
                )}
                {off.length > 0 && (
                  <RowGroup
                    title={t(
                      off.some((routine) => routine.state === 'done')
                        ? 'rows.group.offDone'
                        : 'rows.group.off',
                    )}
                    label={t('rows.group.off')}
                    count={off.length}
                  >
                    {off.map(row)}
                  </RowGroup>
                )}
                {all.length === 0 && (
                  <p className="k-rl__none">
                    {t(filter === 'bot' ? 'rows.filter.noBot' : 'rows.filter.noStandalone')}
                  </p>
                )}
                <p className="k-rl__foot">
                  {t('rows.foot', { percent: pausePercentsText(routines) })}
                </p>
              </div>
            )}
          </AwayContent>
        </div>
        {target && (
          <DeleteRoutineDialog
            routine={target}
            open
            onOpenChange={(open) => {
              if (!open) setDeleting(null)
            }}
          />
        )}
      </div>
    </div>
  )
}

/** The page's shapes while the routines are read. */
function Loading() {
  return (
    <div aria-hidden>
      <header className="k-rl__head">
        <span className="k-bone" style={{ width: 132, height: 20, margin: '6px 0 14px' }} />
        <span className="k-bone" style={{ width: 280 }} />
      </header>
      <div className="k-rl__group">
        <div className="k-rl__card">
          {[42, 58, 36, 50].map((width) => (
            <div key={width} className="k-rl__row">
              <span className="k-bone" style={{ width: 36, height: 36, borderRadius: 10 }} />
              <span className="k-rl__bones">
                <span className="k-bone" style={{ width: `${width / 2}%`, height: 11 }} />
                <span className="k-bone" style={{ width: `${width + 24}%`, height: 9 }} />
              </span>
              <span className="k-bone" style={{ width: 62, height: 11 }} />
              <span className="k-bone" style={{ width: 32, height: 20 }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

const EXAMPLE_ICON: Record<RoutineExampleId, IconSvgElement> = {
  triage: InboxIcon,
  tests: TestTube01Icon,
  dependencies: PackageIcon,
  changelog: NewsIcon,
  links: Link01Icon,
  review: Calendar03Icon,
}

/** With no routines, ones to start from: each opens New routine filled in. */
function Examples() {
  const { t } = useTranslation('routines')
  const [active, setActive] = useState<RoutineExampleId>(ROUTINE_EXAMPLES[0])
  return (
    <div onKeyDown={moveRowFocus}>
      <RowGroup title={t('rows.empty.start')} label={t('rows.empty.start')}>
        {ROUTINE_EXAMPLES.map((id) => (
          <Example key={id} id={id} tabbable={id === active} onFocus={() => setActive(id)} />
        ))}
      </RowGroup>
    </div>
  )
}

function Example({
  id,
  tabbable,
  onFocus,
}: {
  id: RoutineExampleId
  tabbable: boolean
  onFocus: () => void
}) {
  const { t } = useTranslation('routines')
  const { name, prompt, schedule, scope } = routineExample(id)
  const level = t(`permission.level.${scope.level}.name`)
  const [first] = nextRuns(schedule, useNow(), { count: 1 })
  const open = () => openRoutine(null, { example: id })
  return (
    <div role="listitem" className="k-rl__row" data-example="" data-brief="">
      <button
        type="button"
        className="k-rl__open"
        data-routine-row=""
        tabIndex={tabbable ? 0 : -1}
        aria-label={t('examples.open', { name })}
        aria-describedby={`k-rl-example-${id}`}
        onClick={open}
        onFocus={onFocus}
      />
      <span className="k-rl__mark" aria-hidden>
        <span className="k-rl__agent">
          <Icon icon={EXAMPLE_ICON[id]} size={18} />
        </span>
      </span>
      <div id={`k-rl-example-${id}`} className="k-rl__main">
        <div className="k-rl__title">
          <h4>{name}</h4>
          <span className="k-rl__who">{scope.web ? t('examples.web', { level }) : level}</span>
        </div>
        <div className="k-rl__said">
          <span className="k-rl__text">{prompt}</span>
        </div>
      </div>
      <div className="k-rl__end">
        <div className="k-rl__time" onClick={open}>
          {schedule.kind !== 'every' && first && <b>{clockTime(first.at)}</b>}
          {schedule.kind === 'every' ? (
            <b>{plainWords(schedule)}</b>
          ) : (
            <small>{plainWords(schedule)}</small>
          )}
        </div>
        <div className="k-rl__acts">
          <Button size="sm" variant="secondary" className="k-rl__go" tabIndex={-1} onClick={open}>
            {t('rows.act.use')}
          </Button>
        </div>
      </div>
    </div>
  )
}
