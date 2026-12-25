// What a routine's runs came to, newest first and by day, the one at work on top. A run opens its
// session; a failure that never had one opens in place.

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Alert02Icon, ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import {
  FAILED_RUN_STATUSES,
  isActiveRun,
  type RoutineView,
  type RunDigest,
  type RunView,
} from '@shared/routines'
import { Icon } from '@renderer/components/affect/app-shell'
import { Button } from '@renderer/components/affect/button'
import { GlideList } from '@renderer/components/glide-list'
import { moveGridFocus } from '@renderer/lib/grid-focus'
import { useNow, useSeconds } from '@renderer/lib/use-now'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openSession } from '@renderer/stores/view'
import { isUnseenRun, resultDays } from './detail-model'
import { FailedRunDetails } from './failed-run'
import { Notice } from './kit'
import {
  clockTime,
  dayDelta,
  dayWord,
  isFailedWithoutSession,
  routineState,
  runAt,
  runDelivery,
  runEntries,
  runningFor,
  stripRuns,
  type RunEntry,
} from './model'
import { Chip } from './routine-row'
import { roughDuration, runSays, whenWords } from './rows-model'
import { useRunAsk } from './run-ask'

/**
 * The runs that were new when the page showed them. It counts them as seen at once, so they are
 * kept here to stay marked until it is left.
 */
function useFresh(
  /** The routine's own last runs, which always say whether they were seen. */
  last: readonly RunDigest[],
  items: readonly RunView[],
): ReadonlySet<string> {
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set())
  // The list from an earlier visit still has as new what was seen then.
  const [earlier] = useState<ReadonlySet<RunDigest>>(() => new Set(items))
  const found = [...last, ...items.filter((run) => !earlier.has(run))].filter(
    (run) => isUnseenRun(run) && !fresh.has(run.id),
  )
  if (found.length > 0) setFresh(new Set([...fresh, ...found.map((run) => run.id)]))
  return fresh
}

/** How the last runs went at a glance, once one of them failed: it shows since when. */
function Strip({ runs }: { runs: readonly RunDigest[] }) {
  const ended = runs.filter((run) => !isActiveRun(run.status))
  if (!ended.some((run) => FAILED_RUN_STATUSES.includes(run.status))) return null
  return (
    <div className="k-ro__strip" aria-hidden>
      {ended.map((run) => (
        <i
          key={run.id}
          data-bad={FAILED_RUN_STATUSES.includes(run.status) || undefined}
          data-quiet={['skipped', 'cancelled', 'interrupted'].includes(run.status) ? '' : undefined}
        />
      ))}
    </div>
  )
}

function Elapsed({ since }: { since: number }) {
  return runningFor(since, useSeconds())
}

interface RowProps {
  routine: RoutineView
  run: RunView
  session: SessionSummary | null
  /** Said before the time, where the days have no headings. */
  day?: string | null
  fresh?: boolean
  tabbable: boolean
  onFocus: () => void
}

/** A row with its parts in the list's columns, a button where it has something to open. */
function Row({
  routine,
  run,
  session,
  day = null,
  fresh = false,
  tabbable,
  onFocus,
  end,
  delivery = null,
  children,
}: RowProps & { end: ReactNode; delivery?: string | null; children: ReactNode }) {
  const { t } = useTranslation('routines')
  const now = useNow()
  const id = useId()
  const [open, setOpen] = useState(false)
  const at = runAt(run)
  const opens = isFailedWithoutSession(run, session)
  const live = isActiveRun(run.status)
  const cells = (
    <>
      <b>
        {day !== null && <i>{day} </i>}
        <span>{at !== null && clockTime(at)}</span>
        {fresh && <span className="sr-only"> {t('tip.new')}</span>}
      </b>
      <span className="k-ro__body">
        <span className="k-ro__said">
          {run.trigger !== 'schedule' && (
            <span className="k-ro__how">
              {t(run.trigger === 'manual' ? 'detail.results.byHand' : 'detail.results.caughtUp')}
            </span>
          )}
          {children}
        </span>
        {delivery && (
          <span className="k-ro__delivery" data-delivery={run.delivery?.state}>
            {delivery}
          </span>
        )}
      </span>
      <small>
        {end}
        {opens && (
          <span data-open={open || undefined} aria-hidden>
            <Icon icon={ArrowDown01Icon} size={13} />
          </span>
        )}
      </small>
    </>
  )
  const marks = {
    className: 'k-ro__run',
    'data-new': fresh || undefined,
    'data-live': live ? (run.status === 'waiting' ? 'ask' : 'run') : undefined,
  }
  if (!session && !opens) {
    return (
      <li>
        <div {...marks}>{cells}</div>
      </li>
    )
  }
  return (
    <li>
      <button
        type="button"
        tabIndex={tabbable ? 0 : -1}
        onFocus={onFocus}
        {...(opens
          ? {
              'aria-expanded': open,
              'aria-controls': open ? id : undefined,
              onClick: () => setOpen(!open),
            }
          : {
              onClick: () => {
                useSessionsStore.getState().upsert(session!)
                openSession(session!.id, session!.projectPath)
              },
            })}
        {...marks}
      >
        {cells}
      </button>
      {open && opens && <FailedRunDetails id={id} routine={routine} run={run} now={now} />}
    </li>
  )
}

/** The run at work, queued, or waiting for the user. */
function LiveRow({ away, ...row }: RowProps & { away: boolean }) {
  const { t } = useTranslation('routines')
  const ask = useRunAsk(row.routine, away)
  const state = routineState(row.routine)
  const since = state.kind === 'running' || state.kind === 'waiting' ? state.since : null
  const { status } = row.run
  return (
    <Row {...row} end={since === null ? null : <Elapsed since={since} />}>
      <Chip tone={status === 'waiting' ? 'ask' : status === 'queued' ? 'quiet' : 'run'}>
        {t(
          status === 'waiting'
            ? 'rows.chip.ask'
            : status === 'queued'
              ? 'rows.chip.queued'
              : status === 'starting'
                ? 'rows.chip.starting'
                : 'rows.chip.running',
        )}
      </Chip>
      {status === 'waiting' && ask}
    </Row>
  )
}

function EndedRow({ skipped, ...row }: RowProps & { skipped: number }) {
  const { t } = useTranslation('routines')
  const { run } = row
  const { word, tone, line } = runSays(run)
  const delivery = runDelivery(run)
  const end =
    run.status === 'skipped'
      ? skipped > 1
        ? t('run.skippedTimes', { count: skipped })
        : t('detail.results.skipped')
      : run.startedAt === null
        ? null
        : roughDuration(run.workingMs)
  return (
    <Row {...row} end={end} delivery={delivery}>
      {word !== null && <Chip tone={tone}>{word}</Chip>}
      {line}
    </Row>
  )
}

/** Never run: Run now tries it, or its first run comes by itself. */
function Never({ next, now }: { next: number | null; now: number }) {
  const { t } = useTranslation('routines')
  return (
    <p className="k-ro__none">
      {next === null
        ? t('detail.results.never')
        : dayDelta(next, now) === 0
          ? t('detail.results.neverToday', { time: clockTime(next) })
          : t('detail.results.neverLater', { when: whenWords(next, now, true) })}
    </p>
  )
}

const NO_RUNS: readonly RunView[] = []

export function RoutineResults({ routine, away }: { routine: RoutineView; away: boolean }) {
  const { t } = useTranslation('routines')
  const now = useNow()
  const state = useRoutinesStore((s) => s.runs[routine.id])
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    if (useRoutinesStore.getState().runs[routine.id]) return
    void useRoutinesStore.getState().loadRuns(routine.id)
  }, [routine.id])

  const items = state?.items ?? NO_RUNS
  const last = stripRuns(routine)
  const fresh = useFresh(last, items)
  const { activeRun } = routine
  // The run at work can be known before the list has it, and how it stands is told there last.
  const live: RunView | null = activeRun && {
    session: null,
    ...items.find((run) => run.id === activeRun.id),
    ...activeRun,
  }
  const { days, flat, entries } = useMemo(() => {
    const entries = runEntries(items).filter(({ run }) => run.id !== activeRun?.id)
    return { ...resultDays(entries, now), entries }
  }, [items, activeRun?.id, now])
  const shown = live ? [live, ...entries.map(({ run }) => run)] : entries.map(({ run }) => run)
  const sessions = useSessionsStore(
    useShallow((s) =>
      shown.map((run) => run.session ?? (run.sessionId ? (s.byId[run.sessionId] ?? null) : null)),
    ),
  )
  const sessionOf = new Map(shown.map((run, i) => [run.id, sessions[i] ?? null]))
  const buttons = shown.filter((run) => sessionOf.get(run.id) || isFailedWithoutSession(run, null))
  const tabStop = buttons.some((run) => run.id === active) ? active : buttons[0]?.id
  const row = (run: RunView): RowProps => ({
    routine,
    run,
    session: sessionOf.get(run.id) ?? null,
    tabbable: run.id === tabStop,
    onFocus: () => setActive(run.id),
  })
  const ended = ({ run, skipped }: RunEntry, day: string | null) => (
    <EndedRow key={run.id} {...row(run)} day={day} fresh={fresh.has(run.id)} skipped={skipped} />
  )
  const read = (more: boolean) => void useRoutinesStore.getState().loadRuns(routine.id, more)

  const reading = !state || (state.loading && items.length === 0)
  const total = Math.max(routine.runs, items.length)
  return (
    <section className="k-ro__main" aria-label={t('detail.results.title')}>
      <Strip runs={last} />
      {state?.error && (
        <Notice
          tone="red"
          mark={<Icon icon={Alert02Icon} size={16} />}
          title={t('routine.runsFailed')}
          action={
            <Button size="md" variant="secondary" onClick={() => read(state.older !== null)}>
              {t('page.retry')}
            </Button>
          }
        >
          {state.error}
        </Notice>
      )}
      <GlideList
        rows="button.k-ro__run"
        className="k-ro__runs"
        glideClassName="k-rl__glide"
        data-flat={flat || undefined}
        onKeyDown={(event) => moveGridFocus(event, 'button.k-ro__run')}
      >
        {live && (
          <ol>
            <LiveRow
              key={live.id}
              {...row(live)}
              day={flat ? dayWord(runAt(live) ?? now, now) : null}
              away={away}
            />
          </ol>
        )}
        {reading ? (
          <ResultBones />
        ) : flat ? (
          <ol>{days.flatMap(({ day, entries }) => entries.map((entry) => ended(entry, day)))}</ol>
        ) : (
          days.map(({ day, entries }) => (
            <section key={day}>
              <h3>{day}</h3>
              <ol>{entries.map((entry) => ended(entry, null))}</ol>
            </section>
          ))
        )}
      </GlideList>
      {!reading && !state.error && !live && total === 0 && (
        <Never next={routine.nextRunAt} now={now} />
      )}
      {!reading && total > 0 && (
        <p className="k-ro__total">
          {state.older === null ? (
            t('detail.results.total', { count: total })
          ) : (
            <>
              {t('routine.runsShown', { shown: items.length, total })}
              <button
                type="button"
                className="k-rl__read"
                disabled={state.loading}
                onClick={() => read(true)}
              >
                {t('routine.showMore')}
              </button>
            </>
          )}
        </p>
      )}
    </section>
  )
}

/** Results being read: the shapes of a few rows. */
export function ResultBones() {
  return (
    <ol aria-hidden>
      {[72, 58, 80, 64].map((width) => (
        <li key={width}>
          <div className="k-ro__run">
            <span className="k-bone" style={{ width: 40 }} />
            <span className="k-bone" style={{ width: `${width}%` }} />
            <span className="k-bone" style={{ width: 32 }} />
          </div>
        </li>
      ))}
    </ol>
  )
}
