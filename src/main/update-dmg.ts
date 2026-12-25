// Link mode's update: the release's disk image for this Mac, downloaded from the same sources as
// the update check and handed to the system only once its SHA-512 matches the one the signed
// update file lists for it. Kept free of Electron so the checks can be tested.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { t, tEnglish } from './i18n'
import type { Logger } from './log'
import { downloadAlongSources, type DownloadProgress, type SourcesJob } from './update-retry'
import { releaseFileUrl, type SourceRun } from './update-sources'
import { errorMessage } from './update-state'

/** The disk image an update file lists, with the base64 SHA-512 it must have. */
export interface DiskImage {
  name: string
  sha512: string
}

/** Downloads one file into `destination` and rejects when it cannot; aborting `signal` stops it. */
export type DownloadFile = (
  url: string,
  destination: string,
  options: { signal: AbortSignal; onProgress(progress: DownloadProgress): void; sha512?: string },
) => Promise<void>

export interface DiskImageJob {
  /** The sources of the check, from the one that answered it. */
  run: SourceRun
  version: string
  image: DiskImage
  /** Where images are kept, a folder of the app's own. */
  folder: string
  download: DownloadFile
  /** Stops the whole download: the user's cancel. */
  signal: AbortSignal
  /** Aborted once GitHub only is chosen, which sends nothing more to another source. */
  githubOnly: AbortSignal
  /** Resolves once the first bytes of the file at `url` come; rejects with why they do not. */
  ask(url: string, signal: AbortSignal): Promise<void>
  progress(percent: number): void
  log: Logger
}

// A name from the signed update file still becomes a path, so it holds nothing but a plain name.
const FILE_NAME = /^[A-Za-z0-9._-]+$/

/** The update file's .dmg for this Mac, picked by the architecture in its name, or null. */
export function diskImageFor(
  files: readonly { url: string; sha512?: string }[],
  arch: string,
): DiskImage | null {
  if (arch !== 'arm64' && arch !== 'x64') return null
  for (const { url, sha512 } of files) {
    if (sha512 && FILE_NAME.test(url) && url.endsWith(`-${arch}.dmg`)) {
      return { name: url, sha512 }
    }
  }
  return null
}

async function sha512Of(file: string): Promise<string> {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('base64')
}

/** A file whose bytes are not the ones the signed update file lists. */
class ChecksumMismatch extends Error {
  /** The message in English, for logs; `message` is in the user's language. */
  readonly log = tEnglish('updater.diskImageMismatch')

  constructor() {
    super(t('updater.diskImageMismatch'))
  }
}

/** Removes the disk images and half-written files kept earlier, except the one `keep` names. */
async function removeOthers(folder: string, keep: string): Promise<void> {
  for (const entry of await readdir(folder)) {
    if (entry !== keep && (entry.endsWith('.dmg') || entry.endsWith('.part'))) {
      await rm(join(folder, entry), { force: true })
    }
  }
}

/** Whether an image kept from an earlier click still matches; one that does not is deleted. */
async function keptMatches(file: string, sha512: string, log: Logger): Promise<boolean> {
  try {
    if ((await sha512Of(file)) === sha512) return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    log.warn(`Could not read the kept image: ${errorMessage(error)}`)
  }
  await rm(file, { force: true })
  return false
}

/**
 * Downloads the disk image from the sources of the check, moving between them as
 * `downloadAlongSources` does. Resolves with the path of a file that matched; rejects once no
 * source is left.
 */
export async function downloadDiskImage(job: DiskImageJob): Promise<string> {
  const { image, folder, log } = job
  await mkdir(folder, { recursive: true })
  await removeOthers(folder, image.name)
  const final = join(folder, image.name)
  if (await keptMatches(final, image.sha512, log)) {
    log.info(`Using the kept ${image.name}`)
    job.progress(100)
    return final
  }
  const partial = `${final}.part`
  const downloadOnce: SourcesJob<string>['attempt'] = async (run, { signal, onProgress }) => {
    const { current: source, stallMs } = run
    const attempt = new AbortController()
    const stop = (): void => attempt.abort()
    signal.addEventListener('abort', stop, { once: true })
    let stalled = false
    let maxPercent = 0
    let finalized = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const watch = (timeoutMs = stallMs): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stalled = true
        attempt.abort()
      }, timeoutMs)
    }
    log.info(`Downloading ${image.name} from ${source.id}`)
    watch()
    try {
      await job.download(releaseFileUrl(source, job.version, image.name), partial, {
        signal: attempt.signal,
        sha512: image.sha512,
        // Reset the stall timer only when progress actually advances; after 100% keep a bounded
        // finalization guard until the download stream resolves.
        onProgress: (progress) => {
          const { percent } = progress
          if (Number.isFinite(percent)) {
            if (percent >= 100) {
              if (!finalized) {
                finalized = true
                watch(Math.max(stallMs, 60_000))
              }
            } else if (percent > maxPercent) {
              maxPercent = percent
              watch(stallMs)
            }
          }
          onProgress(progress)
          job.progress(percent)
        },
      })
      clearTimeout(timer)
      if ((await sha512Of(partial)) !== image.sha512) throw new ChecksumMismatch()
      await rename(partial, final)
      return { ok: true, value: final }
    } catch (error) {
      await rm(partial, { force: true })
      return { ok: false, error, stalled }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }
  return downloadAlongSources({
    run: job.run,
    signal: job.signal,
    githubOnly: job.githubOnly,
    attempt: downloadOnce,
    ask: (source, signal) => job.ask(releaseFileUrl(source, job.version, image.name), signal),
    log,
  })
}
