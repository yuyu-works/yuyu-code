// How a download moves between the sources of an update. One that stalls or drops the line is tried
// again before the next has its turn, and a later one that is very slow gives way to an earlier one
// that answers again. electron-updater's packages and link mode's disk image go by the same rules,
// which `SourceRoute` keeps apart from the network and the clock.

import { t } from './i18n'
import type { Logger } from './log'
import { UnsafeResumePathError } from './update-range-resume'
import { GITHUB_SOURCE, SourceRun, type UpdateSource } from './update-sources'
import { errorMessage } from './update-state'

// Before each of the tries in a row that bring nothing new; after the last comes the next source.
const RETRY_WAITS_MS = [3_000, 6_000, 12_000]
// A download of only the changed parts starts over each time, so progress alone would never end it.
const MAX_ATTEMPTS_FROM_ZERO = 6
// Some networks let the first kilobytes of every connection through and then hold it. While another
// source is left that is no progress, or an update would take days.
const MIN_PROGRESS_BYTES = 1024 * 1024
const SLOW_BYTES_PER_SECOND = 100 * 1024
const SLOW_WINDOW_MS = 60_000
const MAX_RETURNS = 2
const ANSWER_TIMEOUT_MS = 10_000

// The line failed, as Chromium, electron-updater, the resumable download and Node.js put it. Any
// other error, such as an HTTP status or bytes that do not match, would only come again.
const LINE_ERROR =
  /^(?:net::ERR_|Response aborted|Request has been aborted by the server|Request timed out|Incomplete download from )/
const LINE_ERROR_CODE =
  /^(?:ECONN|ETIMEDOUT|EPIPE|ENETDOWN|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN)/

/** What a download reports as it goes on, in electron-updater's terms. */
export interface DownloadProgress {
  total: number
  /** Bytes since the last report. */
  delta: number
  /** Bytes of the file so far, with those kept from an earlier attempt. */
  transferred: number
  percent: number
}

/** What follows an attempt that failed. */
export type Move =
  { kind: 'again'; waitMs: number } | { kind: 'next'; source: UpdateSource } | { kind: 'give-up' }

/** What a download knows of one source. */
interface SourceRecord {
  attempts: number
  /** Tries again in a row that brought nothing new. */
  retries: number
  gaveBytes: boolean
  /** An attempt began at the first byte although an earlier one had brought some. */
  startsOver: boolean
  /** It answered with an error or with other bytes, so no line that recovers makes it any use. */
  refused: boolean
}

/** The rules: where one download goes next, by how its attempts ended and what they brought. */
export class SourceRoute {
  private readonly records = new Map<UpdateSource, SourceRecord>()
  private returns = 0
  /** Where the current attempt picked the file up; null until it reports. */
  private began: number | null = null
  private position = 0
  private total = 0
  private gained = 0
  private minute = 0

  constructor(public run: SourceRun) {}

  get source(): UpdateSource {
    return this.run.current
  }

  get complete(): boolean {
    return this.total > 0 && this.position >= this.total
  }

  /** How far the download is, for the log. */
  get soFar(): string {
    return this.total > 0 ? `${this.position} of ${this.total} bytes so far` : 'no bytes so far'
  }

  /** What the current source gave in the last minute, for the log. */
  get speed(): string {
    return `${Math.round(this.minute / (SLOW_WINDOW_MS / 1000) / 1024)} KB/s`
  }

  attemptStarted(): void {
    this.record(this.source).attempts++
    this.began = null
    this.gained = 0
  }

  received({ total, transferred, delta }: DownloadProgress): void {
    if (![total, transferred, delta].every(Number.isFinite)) return
    // One attempt can take several files or parts in turn, each with a count of its own.
    if (this.began === null || total !== this.total || transferred < this.position) {
      this.began = this.position = Math.max(0, transferred - delta)
      this.total = total
    }
    this.gained += transferred - this.position
    this.minute += transferred - this.position
    this.position = transferred
  }

  /** Where to go after an attempt that failed; `line` when it stalled or the connection broke. */
  failed(line: boolean): Move {
    const record = this.record(this.source)
    if (this.gained > 0) {
      record.startsOver = record.gaveBytes && this.began === 0
      record.gaveBytes = true
    }
    if (this.progressed()) record.retries = 0
    record.refused = !line
    if (this.usable(this.source) && record.retries < RETRY_WAITS_MS.length) {
      return { kind: 'again', waitMs: RETRY_WAITS_MS[record.retries++]! }
    }
    let next = this.run.next()
    while (next && !this.usable(next)) next = this.run.next()
    if (!next) return { kind: 'give-up' }
    this.record(next).retries = 0
    return { kind: 'next', source: next }
  }

  startMinute(): void {
    this.minute = 0
  }

  /** The earlier sources worth asking again at the end of a minute: none unless it was slow. */
  earlierAfterMinute(): UpdateSource[] {
    const slow = this.minute < SLOW_BYTES_PER_SECOND * (SLOW_WINDOW_MS / 1000)
    if (!slow || this.returns >= MAX_RETURNS) return []
    return this.run.earlier.filter((source) => this.usable(source))
  }

  goBack(source: UpdateSource): void {
    this.returns++
    this.run.backTo(source)
    this.record(source).retries = 0
  }

  /** Leaves every other source for good; false when the download was on GitHub already. */
  onlyGitHub(): boolean {
    const moves = this.source !== GITHUB_SOURCE
    this.run = SourceRun.githubOnly(this.run.stallMs)
    if (moves) this.record(GITHUB_SOURCE).retries = 0
    return moves
  }

  private record(source: UpdateSource): SourceRecord {
    let record = this.records.get(source)
    if (!record) {
      record = { attempts: 0, retries: 0, gaveBytes: false, startsOver: false, refused: false }
      this.records.set(source, record)
    }
    return record
  }

  private usable(source: UpdateSource): boolean {
    const { attempts, startsOver, refused } = this.record(source)
    return !refused && !(startsOver && attempts >= MAX_ATTEMPTS_FROM_ZERO)
  }

  private progressed(): boolean {
    if (this.source === GITHUB_SOURCE) return this.gained > 0
    return this.gained > 0 && this.gained >= Math.min(MIN_PROGRESS_BYTES, this.total / 100)
  }
}

export type AttemptEnd<T> =
  | { ok: true; value: T }
  | {
      ok: false
      error: unknown
      /** Stopped for making no progress for the list's stall time. */
      stalled: boolean
      /** The download is over, since the same file would fail the same from any source. */
      final?: boolean
    }

export interface SourcesJob<T> {
  /** The sources of the check, from the one that answered it. */
  run: SourceRun
  /** Stops the whole download: the user's cancel. */
  signal: AbortSignal
  /** Aborted once GitHub only is chosen, which sends nothing more to another source. */
  githubOnly: AbortSignal
  /** Downloads from `run.current`, going on from what is there; aborting `signal` stops it. */
  attempt(
    run: SourceRun,
    options: { signal: AbortSignal; onProgress(progress: DownloadProgress): void },
  ): Promise<AttemptEnd<T>>
  /** Resolves once `source` gives the first bytes of the file; rejects with why it does not. */
  ask(source: UpdateSource, signal: AbortSignal): Promise<void>
  log: Logger
}

function isLineFailure(error: unknown): boolean {
  const { code } = Object(error) as { code?: unknown }
  return LINE_ERROR.test(errorMessage(error)) || LINE_ERROR_CODE.test(String(code))
}

/** Why something failed, for the log: in English, and without the path of a half-written file. */
function reasonOf(error: unknown): string {
  if (error instanceof UnsafeResumePathError) return 'the file kept to resume from is not safe'
  const { log, code, syscall, path } = Object(error) as Record<string, unknown>
  if (typeof log === 'string') return log
  return path === undefined ? errorMessage(error) : `${String(code)} on ${String(syscall)}`
}

/** Waits for `ms`, or until `signal` is aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
    if (signal.aborted) end()
  })
}

/**
 * Downloads from the sources of a check by the rules of `SourceRoute`, starting with the one that
 * answered it. Resolves with what the attempt that worked gave; rejects once cancelled or once no
 * source is left.
 */
export async function downloadAlongSources<T>(job: SourcesJob<T>): Promise<T> {
  const { signal, githubOnly, log } = job
  const route = new SourceRoute(job.run.again())
  // The attempt now running or the wait before the next, and the watch for a slow source beside it.
  let step = new AbortController()
  let watch = new AbortController()
  let answered = null as UpdateSource | null

  const cancel = (): void => {
    step.abort()
    watch.abort()
  }
  const leave = (): void => {
    watch.abort()
    answered = null
    const { id } = route.source
    if (!route.onlyGitHub()) return
    log.info(`Moving the download from ${id} to GitHub, now the only source, ${route.soFar}`)
    step.abort()
  }

  const answers = async (source: UpdateSource, stop: AbortSignal): Promise<boolean> => {
    const question = new AbortController()
    try {
      await Promise.race([
        job.ask(source, question.signal),
        pause(ANSWER_TIMEOUT_MS, stop).then(() => {
          throw new Error(`no answer for ${ANSWER_TIMEOUT_MS / 1000} s`)
        }),
      ])
      return !stop.aborted
    } catch (error) {
      if (!stop.aborted) log.info(`${source.id} does not answer yet: ${reasonOf(error)}`)
      return false
    } finally {
      question.abort()
    }
  }

  const watchSpeed = async (): Promise<void> => {
    watch.abort()
    watch = new AbortController()
    const stop = watch.signal
    while (!stop.aborted) {
      route.startMinute()
      await pause(SLOW_WINDOW_MS, stop)
      if (stop.aborted) return
      const earlier = route.earlierAfterMinute()
      if (earlier.length === 0) continue
      log.info(
        `${route.source.id} gave ${route.speed} in the last minute, ${route.soFar}; ` +
          `asking ${earlier.map(({ id }) => id).join(', ')} again`,
      )
      for (const source of earlier) {
        if (!(await answers(source, stop)) || route.complete) continue
        answered = source
        step.abort()
        return
      }
    }
  }

  signal.addEventListener('abort', cancel)
  githubOnly.addEventListener('abort', leave)
  try {
    if (githubOnly.aborted) route.onlyGitHub()
    void watchSpeed()
    for (;;) {
      if (signal.aborted) throw new Error('Download cancelled')
      step = new AbortController()
      const { source, run } = route
      route.attemptStarted()
      const end = await job.attempt(run, {
        signal: step.signal,
        onProgress: (progress) => route.received(progress),
      })
      if (end.ok) return end.value
      if (signal.aborted || end.final) throw end.error
      if (!step.signal.aborted) {
        const move = route.failed(end.stalled || isLineFailure(end.error))
        const seconds = run.stallMs / 1000
        const reason = end.stalled ? `no progress for ${seconds} s` : reasonOf(end.error)
        const failure = `Could not download from ${source.id}: ${reason}, ${route.soFar}`
        if (move.kind === 'give-up') {
          log.warn(`${failure}; no source is left`)
          throw end.stalled ? new Error(t('updater.stalled', { seconds })) : end.error
        }
        if (move.kind === 'next') {
          log.warn(`${failure}; moving on to ${move.source.id}`)
          void watchSpeed()
        } else {
          log.warn(`${failure}; trying it again in ${move.waitMs / 1000} s`)
          await pause(move.waitMs, step.signal)
        }
      }
      if (answered) {
        log.info(`Moving the download back to ${answered.id}, which answers again, ${route.soFar}`)
        route.goBack(answered)
        answered = null
        void watchSpeed()
      }
    }
  } finally {
    watch.abort()
    signal.removeEventListener('abort', cancel)
    githubOnly.removeEventListener('abort', leave)
  }
}
