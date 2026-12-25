import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Logger } from './log'
import { downloadDiskImage, type DiskImageJob } from './update-dmg'
import { GITHUB_SOURCE, SourceRun, type UpdateSource } from './update-sources'

const KETTU: UpdateSource = { id: 'kettu', url: 'https://download.kettu.sh' }
const IMAGE = Buffer.from('the disk image of a release')
const NAME = 'Kettu-0.1.82-arm64.dmg'
const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} }

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'kettu-disk-image-'))
  // The files are real, so the clock moves only where a test moves it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(folder, { recursive: true, force: true })
})

type Attempt = (
  destination: string,
  options: Parameters<DiskImageJob['download']>[2],
) => Promise<void>

const gives =
  (bytes: Buffer): Attempt =>
  (destination) =>
    writeFile(destination, bytes)
const breaks: Attempt = () => Promise.reject(new Error('net::ERR_CONNECTION_RESET'))
const hangs: Attempt = (_destination, { signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
  })
/** Fast enough for a minute, and then hardly moving. */
const fades: Attempt = (destination, options) => {
  let transferred = 0
  const timer = setInterval(() => {
    const delta = transferred < 12e6 ? 1e6 : 1000
    transferred += delta
    options.onProgress({ total: 1e8, delta, transferred, percent: transferred / 1e6 })
  }, 5_000)
  return hangs(destination, options).finally(() => clearInterval(timer))
}

function start(attempts: Attempt[], ask: DiskImageJob['ask'] = () => Promise.reject(new Error())) {
  const hosts: string[] = []
  // Each attempt and each failure, for a test to wait for before it moves the clock.
  const attempted = vi.fn<() => void>()
  const failed = vi.fn<() => void>()
  const next = (event: typeof attempted): Promise<void> =>
    new Promise((resolve) => event.mockImplementationOnce(resolve))
  const run = (): Promise<string> =>
    downloadDiskImage({
      run: new SourceRun([KETTU, GITHUB_SOURCE], 0, 15_000),
      version: '0.1.82',
      image: { name: NAME, sha512: createHash('sha512').update(IMAGE).digest('base64') },
      folder,
      download: (url, destination, options) => {
        hosts.push(new URL(url).host)
        const attempt = attempts.shift()!(destination, options)
        attempted()
        return attempt
      },
      signal: new AbortController().signal,
      githubOnly: new AbortController().signal,
      ask,
      progress: () => {},
      log: { ...quiet, warn: () => failed() },
    })
  return { hosts, attempted, failed, next, run }
}

describe('downloading the disk image', () => {
  it('tries a source that hangs again before the next one', async () => {
    const { hosts, attempted, failed, next, run } = start([hangs, gives(IMAGE)])
    const hanging = next(attempted)
    const failure = next(failed)
    const done = run()
    await hanging
    await vi.advanceTimersByTimeAsync(15_000)
    await failure
    await vi.advanceTimersByTimeAsync(3_000)

    const file = await done
    expect(hosts).toEqual(['download.kettu.sh', 'download.kettu.sh'])
    expect(await readFile(file)).toEqual(IMAGE)
  })

  it('moves on at once when the bytes are not the listed ones', async () => {
    const { hosts, run } = start([gives(Buffer.from('something else')), gives(IMAGE)])

    const file = await run()
    expect(hosts).toEqual(['download.kettu.sh', 'github.com'])
    expect(await readFile(file)).toEqual(IMAGE)
    expect(existsSync(`${file}.part`)).toBe(false)
  })

  it('goes back from a slow source once an earlier one answers for the image', async () => {
    const ask = vi.fn<DiskImageJob['ask']>(async () => {})
    const { hosts, attempted, failed, next, run } = start(
      [breaks, breaks, breaks, breaks, fades, gives(IMAGE)],
      ask,
    )
    let failure = next(failed)
    const done = run()
    for (const waitMs of [3_000, 6_000, 12_000]) {
      await failure
      failure = next(failed)
      await vi.advanceTimersByTimeAsync(waitMs)
    }
    const later = next(attempted)
    await failure
    await later
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ask).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await readFile(await done)).toEqual(IMAGE)
    expect(hosts).toEqual([
      ...Array<string>(4).fill('download.kettu.sh'),
      'github.com',
      'download.kettu.sh',
    ])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0]![0]).toBe(`${KETTU.url}/download/v0.1.82/${NAME}`)
  })
})
