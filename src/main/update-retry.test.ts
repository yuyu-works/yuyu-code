import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Logger } from './log'
import { CorruptDesktopPartError } from './update-http'
import { UnsafeResumePathError } from './update-range-resume'
import { downloadAlongSources, SourceRoute, type Move, type SourcesJob } from './update-retry'
import { GITHUB_SOURCE, SourceRun, type UpdateSource } from './update-sources'

const KETTU: UpdateSource = { id: 'kettu', url: 'https://download.kettu.sh' }
const MIRROR: UpdateSource = { id: 'mirror', url: 'https://mirror.kettu.sh' }
const MB = 1024 * 1024
const TOTAL = 200 * MB

describe('the rules a download moves between its sources by', () => {
  /** An attempt that brings `bytes`, going on from the byte `from`, and then fails. */
  function attempt(route: SourceRoute, { bytes = 0, from = 0, line = true } = {}): Move {
    route.attemptStarted()
    if (bytes > 0)
      route.received({ total: TOTAL, delta: bytes, transferred: from + bytes, percent: 0 })
    return route.failed(line)
  }

  it('waits longer before each try again, and counts anew once one brought something', () => {
    const route = new SourceRoute(new SourceRun([KETTU, GITHUB_SOURCE], 0, 15_000))
    expect(attempt(route, { bytes: 10 * MB })).toEqual({ kind: 'again', waitMs: 3_000 })
    expect(attempt(route)).toEqual({ kind: 'again', waitMs: 6_000 })
    expect(attempt(route, { bytes: 10 * MB, from: 10 * MB })).toEqual({
      kind: 'again',
      waitMs: 3_000,
    })
    expect(attempt(route)).toEqual({ kind: 'again', waitMs: 6_000 })
    expect(attempt(route)).toEqual({ kind: 'again', waitMs: 12_000 })
    expect(attempt(route)).toEqual({ kind: 'next', source: GITHUB_SOURCE })
  })

  it('leaves a source that answered with an error or other bytes at once, and for good', () => {
    const route = new SourceRoute(new SourceRun([KETTU, MIRROR, GITHUB_SOURCE], 0, 15_000))
    for (let i = 0; i < 3; i++) expect(attempt(route).kind).toBe('again')
    expect(attempt(route)).toEqual({ kind: 'next', source: MIRROR })
    expect(attempt(route, { bytes: 10 * MB, line: false })).toEqual({
      kind: 'next',
      source: GITHUB_SOURCE,
    })

    route.startMinute()
    expect(route.earlierAfterMinute()).toEqual([KETTU])
    route.goBack(KETTU)
    for (let i = 0; i < 3; i++) expect(attempt(route).kind).toBe('again')
    expect(attempt(route)).toEqual({ kind: 'next', source: GITHUB_SOURCE })
  })

  it('gives a source six attempts at a download that starts over each time', () => {
    const route = new SourceRoute(new SourceRun([KETTU, GITHUB_SOURCE], 0, 15_000))
    for (let i = 0; i < 5; i++) expect(attempt(route, { bytes: 10 * MB }).kind).toBe('again')
    expect(attempt(route, { bytes: 10 * MB })).toEqual({ kind: 'next', source: GITHUB_SOURCE })

    route.startMinute()
    expect(route.earlierAfterMinute()).toEqual([])
    for (let i = 0; i < 5; i++) expect(attempt(route, { bytes: 10 * MB }).kind).toBe('again')
    expect(attempt(route, { bytes: 10 * MB })).toEqual({ kind: 'give-up' })
  })

  it('does not take the first kilobytes of each connection for progress, except from GitHub', () => {
    const route = new SourceRoute(new SourceRun([KETTU, GITHUB_SOURCE], 0, 15_000))
    const trickle = (i: number): Move => attempt(route, { bytes: 16 * 1024, from: i * 16 * 1024 })
    for (let i = 0; i < 3; i++) expect(trickle(i).kind).toBe('again')
    expect(trickle(3)).toEqual({ kind: 'next', source: GITHUB_SOURCE })
    for (let i = 4; i < 20; i++) expect(trickle(i)).toEqual({ kind: 'again', waitMs: 3_000 })
  })

  it('goes back from a slow source twice at most, and never from one fast enough', () => {
    const route = new SourceRoute(new SourceRun([KETTU, GITHUB_SOURCE], 0, 15_000))
    let have = 0
    const toGitHub = (): void => {
      while (attempt(route).kind !== 'next');
      route.attemptStarted()
      route.startMinute()
    }
    const receive = (bytes: number): void => {
      have += bytes
      route.received({ total: TOTAL, delta: bytes, transferred: have, percent: 0 })
    }
    toGitHub()
    receive(6 * MB)
    expect(route.earlierAfterMinute()).toEqual([])
    for (let i = 0; i < 2; i++) {
      route.startMinute()
      receive(5 * MB)
      expect(route.earlierAfterMinute()).toEqual([KETTU])
      route.goBack(KETTU)
      toGitHub()
    }
    receive(MB)
    expect(route.earlierAfterMinute()).toEqual([])
  })
})

describe('downloading along the sources', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  type Attempt = SourcesJob<string>['attempt']

  /** A download whose attempts from each source go as told. */
  function start(attempts: Record<string, Attempt>, ask: SourcesJob<string>['ask']) {
    const tried: string[] = []
    const logged: string[] = []
    const write = (message: string): void => void logged.push(message)
    const log: Logger = { debug: write, info: write, warn: write, error: write }
    const cancel = new AbortController()
    const done = downloadAlongSources<string>({
      run: new SourceRun([KETTU, MIRROR, GITHUB_SOURCE], 0, 15_000),
      signal: cancel.signal,
      githubOnly: new AbortController().signal,
      attempt: (run, options) => {
        tried.push(run.current.id)
        return attempts[run.current.id]!(run, options)
      },
      ask,
      log,
    })
    return { tried, logged, cancel, done }
  }

  const fails =
    (error: unknown, stalled = false): Attempt =>
    async (_run, { onProgress }) => {
      onProgress({ total: TOTAL, delta: 0, transferred: 7 * MB, percent: 3.5 })
      return { ok: false, error, stalled }
    }
  const works: Attempt = async () => ({ ok: true, value: 'the file' })
  const crawls: Attempt = (_run, { signal }) =>
    new Promise((resolve) => {
      signal.addEventListener('abort', () =>
        resolve({ ok: false, error: new Error('cancelled'), stalled: false }),
      )
    })
  const silent = (): Promise<void> => Promise.reject(new Error('net::ERR_TIMED_OUT'))

  it.each([
    new Error('Cannot download "https://download.kettu.sh/download/v1/a.zip", status 404: '),
    Object.assign(new Error('503 Request timed out'), { statusCode: 503 }),
    new CorruptDesktopPartError('sha512 checksum mismatch', 'ERR_CHECKSUM_MISMATCH'),
    Object.assign(new Error('no space'), { code: 'ENOSPC' }),
  ])('moves on at once after "$message"', async (error) => {
    const { tried, done } = start({ kettu: fails(error), mirror: works }, silent)
    expect(await done).toBe('the file')
    expect(tried).toEqual(['kettu', 'mirror'])
  })

  it.each([
    new Error('net::ERR_CONNECTION_RESET'),
    new Error('Response aborted'),
    new Error('Request timed out'),
    new Error('Incomplete download from "https://download.kettu.sh/a": received 1 of 2 bytes'),
    Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
  ])('tries the same source again after "$message"', async (error) => {
    const { tried, done } = start({ kettu: fails(error), mirror: works }, silent)
    await vi.advanceTimersByTimeAsync(20_999)
    expect(tried).toEqual(['kettu', 'kettu', 'kettu'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await done).toBe('the file')
    expect(tried).toEqual(['kettu', 'kettu', 'kettu', 'kettu', 'mirror'])
  })

  it('asks the earlier sources in turn, ten seconds each and once a minute', async () => {
    const asked: string[] = []
    const { tried, done } = start(
      {
        kettu: fails(new Error('net::ERR_CONNECTION_RESET')),
        mirror: (run, options) =>
          asked.length < 4
            ? fails(new Error('net::ERR_CONNECTION_RESET'))(run, options)
            : works(run, options),
        github: crawls,
      },
      (source) => {
        asked.push(source.id)
        if (source === KETTU) return new Promise(() => {})
        return asked.length < 4 ? silent() : Promise.resolve()
      },
    )
    await vi.advanceTimersByTimeAsync(2 * 21_000 + 59_999)
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(asked).toEqual(['kettu'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked).toEqual(['kettu', 'mirror'])
    await vi.advanceTimersByTimeAsync(59_999)
    expect(asked).toEqual(['kettu', 'mirror'])
    await vi.advanceTimersByTimeAsync(10_001)
    expect(asked).toEqual(['kettu', 'mirror', 'kettu', 'mirror'])
    expect(await done).toBe('the file')
    expect(tried.slice(-2)).toEqual(['github', 'mirror'])
  })

  /** GitHub is slow while the only other source worth asking has not answered yet. */
  async function startAsking(github: Attempt) {
    let answer!: () => void
    let question!: AbortSignal
    const download = start(
      {
        kettu: fails(new Error('net::ERR_CONNECTION_RESET')),
        mirror: fails(new Error('status 404')),
        github,
      },
      (_source, signal) => {
        question = signal
        return new Promise((resolve) => (answer = resolve))
      },
    )
    await vi.advanceTimersByTimeAsync(21_000 + 60_000)
    return { ...download, answer, question }
  }

  it('keeps a file that is whole by the time an earlier source answers', async () => {
    let whole!: () => void
    let checked!: () => void
    const { tried, done, answer } = await startAsking((run, options) => {
      whole = () =>
        options.onProgress({ total: TOTAL, delta: MB, transferred: TOTAL, percent: 100 })
      return Promise.race([
        crawls(run, options),
        new Promise<void>((resolve) => (checked = resolve)).then(() => works(run, options)),
      ])
    })
    whole()
    answer()
    await vi.advanceTimersByTimeAsync(0)
    checked()
    expect(await done).toBe('the file')
    expect(tried).toEqual([...Array<string>(4).fill('kettu'), 'mirror', 'github'])
  })

  it('stops asking at once when cancelled, however long the attempt takes to end', async () => {
    const { cancel, question } = await startAsking(() => new Promise(() => {}))
    expect(question.aborted).toBe(false)
    cancel.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(question.aborted).toBe(true)
  })

  it('fails as the last source did once all of them have', async () => {
    const reset = fails(new Error('net::ERR_CONNECTION_RESET'))
    const stalls = fails(new Error('cancelled'), true)
    for (const [github, message] of [
      [reset, 'net::ERR_CONNECTION_RESET'],
      [stalls, 'The download made no progress for 15 s'],
    ] as const) {
      const { tried, done } = start({ kettu: stalls, mirror: reset, github }, silent)
      const failure = expect(done).rejects.toThrow(message)
      await vi.advanceTimersByTimeAsync(3 * 21_000)
      await failure
      expect(tried).toHaveLength(12)
    }
  })

  it('logs why it stopped, where it goes and how far it is, without the path of the file', async () => {
    const path = '/Users/me/Library/Caches/kettu-updater/resume/Kettu.zip.1a2b.part'
    const { logged, done } = start(
      {
        kettu: fails(new Error('cancelled'), true),
        mirror: fails(new UnsafeResumePathError(`Refusing symlink resume part file: ${path}`)),
        github: fails(
          Object.assign(new Error(`ENOSPC: no space left on device, write '${path}'`), {
            code: 'ENOSPC',
            syscall: 'write',
            path,
          }),
        ),
      },
      silent,
    )
    const failure = expect(done).rejects.toThrow('ENOSPC')
    await vi.advanceTimersByTimeAsync(21_000)
    await failure
    const far = `${7 * MB} of ${TOTAL} bytes so far`
    expect(logged).toEqual([
      `Could not download from kettu: no progress for 15 s, ${far}; trying it again in 3 s`,
      `Could not download from kettu: no progress for 15 s, ${far}; trying it again in 6 s`,
      `Could not download from kettu: no progress for 15 s, ${far}; trying it again in 12 s`,
      `Could not download from kettu: no progress for 15 s, ${far}; moving on to mirror`,
      `Could not download from mirror: the file kept to resume from is not safe, ${far}; moving on to github`,
      `Could not download from github: ENOSPC on write, ${far}; no source is left`,
    ])
  })
})
