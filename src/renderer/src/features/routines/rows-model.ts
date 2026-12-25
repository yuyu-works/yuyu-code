// What a row of the Routines list, and the line under a routine's name on its own page, say: who
// needs the user, how the list is grouped, and a routine's state and results in plain sentences.

import { FAILED_RUN_STATUSES, type RoutineView, type RunDigest } from '@shared/routines'
import type { Schedule } from '@shared/routines'
import {
  plainSchedule,
  plainScheduleWords,
  type PlainWordOptions,
} from '@shared/yuyu/schedule-words'
import { shortDuration } from '@renderer/lib/format'
import { currentLocale, i18n } from '@renderer/lib/i18n'
import { routineHost } from '@renderer/lib/host'
import {
  clockTime,
  dayDelta,
  dayWord,
  firstLine,
  offRoutines,
  owedNotice,
  pausePercent,
  pauseWindow,
  routineState,
  routineUnseenCount,
  runAt,
  runningFor,
  runStatus,
  stripRuns,
  type RoutinePause,
  type RoutineState,
} from './model'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const HOUR_MINUTES = 60
const DAY_MINUTES = 24 * HOUR_MINUTES

/** A schedule as a person says it. */
export function plainWords(schedule: Schedule, options?: PlainWordOptions): string {
  const translate = (
    i18n.t as (key: string, params?: Record<string, string | number>) => string
  ).bind(i18n)
  return plainScheduleWords(
    schedule,
    (key, params) => translate(`routines:${key}`, params),
    currentLocale(),
    options,
  )
}

/** Its schedule with all there is to know: what it is counted from, and a cron as it was typed. */
function scheduleInFull(schedule: Schedule): string {
  const words = plainWords(schedule, { withTime: true, inText: true })
  if (schedule.kind === 'every') {
    return i18n.t('routines:plain.from', { schedule: words, time: clockTime(schedule.from) })
  }
  if (schedule.kind !== 'cron') return words
  return i18n.t('routines:plain.cron', {
    schedule: words,
    expression: schedule.expression.trim(),
  })
}

/** Its schedule beside its settings, which hold a cron as typed: here only one no words can say. */
function scheduleInText(schedule: Schedule, withTime: boolean): string {
  return plainSchedule(schedule).kind === 'custom'
    ? scheduleInFull(schedule)
    : plainWords(schedule, { withTime, inText: true })
}

/** What a routine that is off would do once on, as one says it where the schedule lets one. */
function onceOn(schedule: Schedule, words: string): string {
  const { kind } = plainSchedule(schedule)
  const plain = words === plainWords(schedule, { withTime: true, inText: true })
  if (plain && kind === 'days') return i18n.t('routines:rows.say.offAt', { schedule: words })
  if (plain && (kind === 'minutes' || kind === 'hours')) {
    return i18n.t('routines:rows.say.offEvery', { schedule: words })
  }
  return i18n.t('routines:rows.say.offThen', { schedule: words })
}

/** A time: the clock alone today, its day before it on another. `inText` is within a sentence. */
export function whenWords(at: number, now: number, inText = false): string {
  const time = clockTime(at)
  switch (dayDelta(at, now)) {
    case 0:
      return time
    case 1:
      return i18n.t(inText ? 'routines:rows.when.tomorrowInText' : 'routines:rows.when.tomorrow', {
        time,
      })
    case -1:
      return i18n.t(
        inText ? 'routines:rows.when.yesterdayInText' : 'routines:rows.when.yesterday',
        { time },
      )
    default:
      return i18n.t('routines:rows.when.day', { day: dayWord(at, now), time })
  }
}

/** How long until a time, to the minute: "in 17 h 47 min". */
function leftWords(at: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((at - now) / MINUTE))
  if (minutes < HOUR_MINUTES) return i18n.t('routines:rows.left.minutes', { count: minutes })
  if (minutes >= DAY_MINUTES) {
    return i18n.t('routines:rows.left.days', { count: Math.round(minutes / DAY_MINUTES) })
  }
  const hours = Math.floor(minutes / HOUR_MINUTES)
  const rest = minutes % HOUR_MINUTES
  return rest === 0
    ? i18n.t('routines:rows.left.hours', { hours })
    : i18n.t('routines:rows.left.hoursMinutes', { hours, minutes: rest })
}

/** A length to the minute, or to the second under one: "8 min", "42s", "1 h", "1h 5m". */
export function roughDuration(ms: number): string {
  if (ms < MINUTE) return shortDuration(ms)
  const minutes = Math.round(ms / MINUTE)
  if (minutes < HOUR_MINUTES) return i18n.t('time.minutesShort', { count: minutes })
  return minutes % HOUR_MINUTES === 0
    ? i18n.t('time.hoursShort', { count: minutes / HOUR_MINUTES })
    : shortDuration(minutes * MINUTE)
}

/** How long something has gone on, in whole hours from one on: "42 min", "8 h". */
export function roughWait(ms: number): string {
  return ms < HOUR ? roughDuration(ms) : i18n.t('time.hoursShort', { count: Math.floor(ms / HOUR) })
}

// ---------- Who needs the user ----------

export type RoutineNeed =
  | { kind: 'waiting'; since: number | null }
  /** The failure nobody has seen, and how many there are in a row up to it. */
  | { kind: 'failed'; run: RunDigest; streak: number }

const isFailed = (run: RunDigest): boolean => FAILED_RUN_STATUSES.includes(run.status)

/** The runs that have come to an end, oldest first; a skipped one never ran, so it is not here. */
function endedRuns(routine: RoutineView): RunDigest[] {
  return stripRuns(routine).filter((run) => run.endedAt !== null && run.status !== 'skipped')
}

/** How many failures in a row the newest of `runs` ends, 0 when it did not fail. */
function failedStreak(runs: readonly RunDigest[]): number {
  let streak = 0
  while (streak < runs.length && isFailed(runs[runs.length - 1 - streak]!)) streak++
  return streak
}

/**
 * Only two things ask for the user: a run that waits for approval, whether its routine is on or
 * not, and a failure nobody has seen while the routine goes on.
 */
export function routineNeed(routine: RoutineView): RoutineNeed | null {
  const state = routineState(routine)
  if (state.kind === 'waiting') return { kind: 'waiting', since: state.since }
  if (routine.activeRun || state.kind === 'off' || state.kind === 'done') return null
  if (routine.unseen.failed === 0) return null
  const runs = endedRuns(routine)
  const streak = failedStreak(runs)
  return streak === 0 ? null : { kind: 'failed', run: runs.at(-1)!, streak }
}

/** Whether the routine is on and its last run failed, seen or not. */
function lastFailed(routine: RoutineView): boolean {
  return failedStreak(endedRuns(routine)) > 0
}

// ---------- The list ----------

const isOn = (routine: RoutineView): boolean => routine.state !== 'off' && routine.state !== 'done'

export interface RoutineGroups {
  /** Those waiting for approval, longest first, then failures, newest first. */
  need: RoutineView[]
  /** Those at work, then by when each runs next. */
  usual: RoutineView[]
  off: RoutineView[]
}

/** When a routine runs next, or its plan limit lets it: what the rows that go on are ordered by. */
function nextMove(routine: RoutineView): number {
  const state = routineState(routine)
  if (state.kind === 'running' || state.kind === 'queued' || state.kind === 'waiting') return 0
  if (state.kind === 'paused' || state.kind === 'owed') return state.pause?.resetsAt ?? Infinity
  return routine.nextRunAt ?? Infinity
}

function needOrder(routine: RoutineView): [number, number] {
  const need = routineNeed(routine)
  if (need?.kind === 'waiting') return [0, need.since ?? 0]
  return [1, -(need?.kind === 'failed' ? (need.run.endedAt ?? 0) : 0)]
}

/** The list's groups. What an `away` computer waits for cannot be answered, so it stays below. */
export function groupRoutines(
  routines: readonly RoutineView[],
  away: (routine: RoutineView) => boolean,
): RoutineGroups {
  const need = routines
    .filter((routine) => routineNeed(routine) !== null && !away(routine))
    .sort((a, b) => {
      const [kindA, atA] = needOrder(a)
      const [kindB, atB] = needOrder(b)
      return kindA - kindB || atA - atB || a.name.localeCompare(b.name)
    })
  const others = routines.filter((routine) => !need.includes(routine))
  const usual = others.filter(isOn).sort((a, b) => {
    const [atA, atB] = [nextMove(a), nextMove(b)]
    return atA === atB ? a.name.localeCompare(b.name) : atA - atB
  })
  return { need, usual, off: offRoutines(others) }
}

/** The words the list opens with: whether anything is wrong, then what is on and what is next. */
export function listSummary(
  routines: readonly RoutineView[],
  groups: RoutineGroups,
  options: { place: string | null; now: number; away: (routine: RoutineView) => boolean },
): { title: string; about: string } {
  const { place, now, away } = options
  const on = routines.filter(isOn)
  const need = groups.need.length
  const failed = groups.usual.filter((routine) => !routine.activeRun && lastFailed(routine)).length
  const title =
    need > 0
      ? i18n.t('routines:rows.title.need', { count: need })
      : on.length === 0
        ? i18n.t('routines:rows.title.off')
        : failed > 0
          ? i18n.t('routines:rows.title.failed', { count: failed })
          : i18n.t('routines:rows.title.fine')

  const count = (of: (routine: RoutineView) => boolean): number => on.filter(of).length
  const isAt = (kind: RoutineState['kind']) => (routine: RoutineView) =>
    !away(routine) && routineState(routine).kind === kind
  const running = count(isAt('running'))
  const held = count(isAt('paused'))
  const offline = count(away)
  const next = on
    .filter(isAt('next'))
    .reduce<number>((at, routine) => Math.min(at, routine.nextRunAt ?? Infinity), Infinity)
  const usual = groups.usual.length
  const about = sentence([
    place,
    on.length === 0
      ? i18n.t('routines:rows.sum.off', { count: routines.length })
      : need === 0
        ? i18n.t('routines:rows.sum.on', { count: on.length })
        : usual > 0
          ? i18n.t('routines:rows.sum.others', { count: usual })
          : null,
    running > 0 ? i18n.t('routines:rows.sum.running', { count: running }) : null,
    held > 0 ? i18n.t('routines:rows.sum.held', { count: held }) : null,
    offline > 0 ? i18n.t('routines:rows.sum.away', { count: offline }) : null,
    next === Infinity
      ? null
      : i18n.t('routines:rows.sum.next', { when: whenWords(next, now, true) }),
  ])
  return { title, about }
}

/** How many results nobody has seen across the routines: what Mark all read is about. */
export function unseenTotal(routines: readonly RoutineView[]): number {
  return routines.reduce((sum, routine) => sum + routineUnseenCount(routine), 0)
}

// ---------- What a run came to ----------

export type RunWordTone = 'bad' | 'quiet'

/** A run's outcome in a word where it did not succeed, and what there is to read of it. */
export interface RunSays {
  word: string | null
  tone: RunWordTone
  line: string
}

export function runSays(run: RunDigest): RunSays {
  const output = run.output ? firstLine(run.output) : ''
  const why = run.error?.message ?? ''
  switch (run.status) {
    case 'succeeded':
      return { word: null, tone: 'quiet', line: output || i18n.t('routines:rows.noAnswer') }
    case 'failed':
      return { word: i18n.t('routines:rows.chip.failed'), tone: 'bad', line: why }
    case 'timed_out':
      return { word: i18n.t('routines:rows.chip.timedOut'), tone: 'bad', line: why }
    case 'cancelled':
      return { word: i18n.t('routines:rows.chip.cancelled'), tone: 'quiet', line: output || why }
    case 'interrupted':
      return { word: i18n.t('routines:rows.chip.interrupted'), tone: 'quiet', line: output || why }
    case 'skipped':
      return { word: null, tone: 'quiet', line: runStatus(run) }
    default:
      return { word: runStatus(run), tone: 'quiet', line: output }
  }
}

/** A run's outcome on one line of text: "Failed: the build broke". */
export function runSaysLine(run: RunDigest): string {
  const { word, line } = runSays(run)
  if (word === null || line === '') return word ?? line
  return i18n.t('routines:rows.said', { word, line })
}

// ---------- Sentences ----------

type Part = string | null

const joined = (key: 'comma' | 'next', parts: readonly Part[]): string =>
  parts
    .filter((part): part is string => !!part)
    .reduce((a, b) => (a ? i18n.t(`routines:rows.${key}`, { a, b }) : b), '')

/** The parts as one sentence with a full stop, or nothing without any. */
export function sentence(parts: readonly Part[]): string {
  const text = joined('comma', parts)
  if (!text) return ''
  const [first = '', ...rest] = Array.from(text)
  return i18n.t('routines:rows.stop', { text: first.toLocaleUpperCase() + rest.join('') })
}

/** Sentences one after another, as the language sets them. */
export function paragraph(sentences: readonly Part[]): string {
  return joined('next', sentences)
}

function heldParts(pause: RoutinePause, routine: RoutineView, now: number): Part[] {
  const limit = pauseWindow(pause, routineHost(routine.id))
  return [
    pause.usedPercent === null
      ? i18n.t('routines:rows.say.limitReached', { limit })
      : i18n.t('routines:rows.say.limitUsed', {
          limit,
          percent: Math.round(pause.usedPercent),
          at: pausePercent(routine),
        }),
    pause.resetsAt === null
      ? null
      : i18n.t('routines:rows.say.resumes', { when: whenWords(pause.resetsAt, now, true) }),
  ]
}

/** How the run at work was started. */
function startedBy(routine: RoutineView): string | null {
  switch (routine.activeRun?.trigger) {
    case 'manual':
      return i18n.t('routines:rows.say.byHand')
    case 'catch-up':
      return i18n.t('routines:rows.say.byCatchUp')
    case 'schedule':
      return i18n.t('routines:rows.say.bySchedule')
    default:
      return null
  }
}

/**
 * What a routine is doing and when it runs, in full: how long until its next run or since it
 * began, who started it, why it holds, and its schedule as it was set. The row's time says it to a
 * pointer and to a screen reader; the routine's page writes it out, a sentence at a time.
 */
export function stateSentences(
  routine: RoutineView,
  now: number,
  /** The computer it is on, by name, while that is offline. */
  offline: string | null,
  /** On the routine's own page. */
  own = false,
): string[] {
  const state = routineState(routine)
  const { schedule } = routine.trigger
  const set = own ? scheduleInText(schedule, true) : scheduleInFull(schedule)
  // After its next run's time, which has the time of day.
  const when = own && routine.nextRunAt !== null ? scheduleInText(schedule, false) : set
  const next =
    routine.nextRunAt === null
      ? null
      : i18n.t('routines:rows.say.then', { when: whenWords(routine.nextRunAt, now, true) })
  const away = offline === null ? null : i18n.t('routines:rows.say.away', { host: offline })
  const about = (): string[] => {
    switch (state.kind) {
      case 'next':
        return [
          sentence([
            i18n.t('routines:rows.say.next', {
              when: whenWords(state.at, now, true),
              left: leftWords(state.at, now),
            }),
            when,
          ]),
        ]
      case 'running':
        return [
          sentence([
            state.status === 'starting' || state.since === null
              ? i18n.t('routines:rows.say.starting')
              : i18n.t('routines:rows.say.running', { duration: runningFor(state.since, now) }),
            startedBy(routine),
          ]),
          sentence([next, when]),
        ]
      case 'waiting':
        return [
          sentence([
            state.since === null
              ? i18n.t('routines:rows.say.waitingNow')
              : i18n.t('routines:rows.say.waiting', {
                  duration: runningFor(state.since, now),
                }),
          ]),
          sentence([next, when]),
        ]
      case 'queued':
        return [sentence([i18n.t('routines:rows.say.queued')]), sentence([next, when])]
      case 'paused':
        return [
          sentence([
            i18n.t('routines:rows.say.held'),
            ...(state.pause ? heldParts(state.pause, routine, now) : []),
          ]),
          sentence([set]),
        ]
      case 'owed':
        return [owedNotice(state, now, routineHost(routine.id))]
      case 'done': {
        const ran = routine.lastRun ? runAt(routine.lastRun) : null
        return [
          sentence([
            ran === null
              ? i18n.t('routines:rows.say.doneNow')
              : i18n.t('routines:rows.say.done', { when: whenWords(ran, now, true) }),
          ]),
        ]
      }
      case 'off':
        return [sentence([i18n.t('routines:rows.say.off'), onceOn(schedule, set)])]
      case 'on':
        return [sentence([i18n.t('routines:rows.say.idle'), set])]
    }
  }
  return [...(away === null ? [] : [sentence([away])]), ...about()]
}
