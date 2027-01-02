// Byte streams the host sends a device: the binary values of the agent host's results and the
// media files it reads. Each goes a frame at a time, so the channel's JSON slips in between, and
// waits while the transport holds more than a little, so a device that stops reading stops it.
// What waits in memory goes one at a time, an answer before a picture, so a slow link finishes
// some of it instead of carrying a little of everything.

import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { words } from '@shared/hosts-text'
import type { PortError } from '@shared/port-rpc'
import { streamBytesWithin, type Channel } from '@shared/remote/channel'
import type { StreamCancel, StreamEnd } from '@shared/remote/streams'
import type { Transport } from '@shared/remote/transport'
import { isZipGrownError } from './zip-stream'
import { DownloadChecks, downloadStat, FileChanged, SAMPLE_BYTES } from './download-checks'

/** What the transport may hold before a stream waits for it to drain. */
export const HIGH_WATER = 256 * 1024

export interface DownloadSource {
  readonly size: number
  /** Whether the bytes are in memory, so reading them never keeps another stream waiting. */
  readonly held?: boolean
  /** `length` bytes from `offset`; fewer only when a file ends early. */
  read(offset: number, length: number): Promise<Uint8Array>
  verify?(): Promise<void>
  finish?(cancelled: () => boolean): Promise<void>
  close(sent?: boolean): Promise<void>
}

/** An unknown-length streaming source (e.g. a live ZIP archive) sent frame-by-frame until EOF. */
export interface StreamDownloadSource {
  readonly size: null
  readonly held?: false
  readonly stream: AsyncIterable<Uint8Array>
  /** Optional immediate abort hook invoked when the receiver cancels the download. */
  abort?(): void
  close(): Promise<void>
}

export type AnyDownloadSource = DownloadSource | StreamDownloadSource

/** Wraps an `AsyncIterable<Uint8Array>` as a streaming download source with backpressure and cancel support. */
export function chunkStreamSource(
  stream: AsyncIterable<Uint8Array>,
  options?: { abort?: () => void; close?: () => Promise<void> | void },
): StreamDownloadSource {
  return {
    size: null,
    stream,
    ...(options?.abort ? { abort: options.abort } : {}),
    close: async () => {
      await options?.close?.()
    },
  }
}

/** Bytes already in memory, as a result holds them. */
export function bytesSource(data: Uint8Array): DownloadSource {
  return {
    size: data.length,
    held: true,
    read: async (offset, length) => data.subarray(offset, offset + length),
    close: async () => {},
  }
}

/** `length` bytes of an open file from `start`, read as they go; the file closes with it. */
export function fileSource(
  handle: FileHandle,
  start: number,
  length: number,
  path: string,
  initial: Stats,
  checks?: DownloadChecks,
): DownloadSource {
  let previous = initial
  const window = SAMPLE_BYTES
  const part = checks?.begin(path, handle, initial, start, length)
  const head = Buffer.allocUnsafe(Math.min(length, window))
  const tail = length > window ? Buffer.allocUnsafe(window) : null
  let received = 0

  // Sample reads bypass the stream cursor and never change the bytes kept for comparison.
  async function readRange(offset: number, count: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafe(count)
    let filled = 0
    while (filled < count) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        count - filled,
        start + offset + filled,
      )
      if (bytesRead === 0) throw new FileChanged()
      filled += bytesRead
    }
    return buffer
  }

  return {
    size: length,
    async read(offset, count) {
      const bytes = await readRange(offset, count)
      part?.hash.update(bytes)
      if (offset < head.length) head.set(bytes.subarray(0, head.length - offset), offset)
      if (tail) {
        tail.copyWithin(0, count)
        tail.set(bytes.subarray(-window), Math.max(0, window - count))
      }
      received = offset + count
      return bytes
    },
    async verify() {
      // A rename can leave the open handle pointing at an unchanged, unlinked file.
      const current = await downloadStat(path)
      if (
        current.dev !== previous.dev ||
        current.ino !== previous.ino ||
        current.size < previous.size
      ) {
        throw new FileChanged()
      }
      if (current.size === previous.size) {
        if (current.mtimeMs !== previous.mtimeMs) throw new FileChanged()
        return
      }

      // Include the pending frame: the file can change halfway through that read.
      const first = head.subarray(0, received)
      if (!(await readRange(0, first.length)).equals(first)) throw new FileChanged()
      if (tail && received > window && !(await readRange(received - window, window)).equals(tail)) {
        throw new FileChanged()
      }
      previous = current
    },
    finish: part?.finish,
    close: (sent = false) => {
      part?.close(sent)
      return handle.close()
    },
  }
}

interface Download {
  stream: number
  source: AnyDownloadSource
  /** An answer's own text, which its user waits for, rather than something it shows. */
  answer: boolean
  /** Bytes not sent yet, or more than any source has when it cannot tell. */
  left: number
  started: boolean
  over: boolean
  /** Settles when the download is cancelled, so a wait for the transport ends with it. */
  cancelled: Promise<void>
  cancel(): void
  finish(): void
}

export interface DownloadsOptions {
  channel: Pick<Channel, 'send'>
  transport: Pick<Transport, 'buffered' | 'drained'>
  /** Sends a JSON message on the connection, in order with everything else. */
  send(message: StreamEnd | StreamCancel): void
  /** The host gave a download up, for the log; `reason` never names the file. */
  failed(reason: string): void
  /** What the transport may hold now before a stream waits for it to drain. */
  highWater?: () => number
}

/** A file that is shorter than when it was opened. */
class EndedEarly extends Error {}

/** What went wrong, as a system error's code or an error's name, which hold no path. */
function errorCode(error: unknown): string {
  return (
    (error as NodeJS.ErrnoException | undefined)?.code ??
    (error as Error | undefined)?.name ??
    'unknown'
  )
}

/** Whether `other`, whose bytes are in memory, goes before `download`. */
function goesBefore(other: Download, download: Download): boolean {
  if (!download.source.held) return true
  if (other.answer !== download.answer) return other.answer
  if (other.left !== download.left) return other.left < download.left
  return other.stream < download.stream
}

/** One connection's downloads; the host's stream ids are even, from 2 up. */
export class Downloads {
  readonly checks = new DownloadChecks()
  private readonly downloads = new Map<number, Download>()
  private next = 2
  /** Those waiting for another to be over, called as one is. */
  private readonly behind = new Set<() => void>()
  private readonly highWater: () => number

  constructor(private readonly options: DownloadsOptions) {
    this.highWater = options.highWater ?? (() => HIGH_WATER)
  }

  /**
   * A stream for `source`, which sends nothing until `start`, so the message that names it goes
   * first; `finished` settles once it is over, sent, cancelled or failed. An `answer` goes before
   * everything that is none.
   */
  open(
    source: AnyDownloadSource,
    { answer = false }: { answer?: boolean } = {},
  ): { stream: number; finished: Promise<void> } {
    const stream = this.next
    this.next += 2
    let cancel!: () => void
    const cancelled = new Promise<void>((resolve) => (cancel = resolve))
    let finish!: () => void
    const finished = new Promise<void>((resolve) => (finish = resolve))
    this.downloads.set(stream, {
      stream,
      source,
      answer,
      left: source.size ?? Number.POSITIVE_INFINITY,
      started: false,
      over: false,
      cancelled,
      cancel,
      finish,
    })
    return { stream, finished }
  }

  start(stream: number): void {
    const download = this.downloads.get(stream)
    if (!download || download.started || download.over) return
    download.started = true
    void this.pump(download)
  }

  /** The device no longer wants a stream; bytes already on their way still reach it. */
  cancel(stream: number): void {
    const download = this.downloads.get(stream)
    if (!download || download.over) return
    download.over = true
    if (download.source.size === null) download.source.abort?.()
    download.cancel()
    // One never started has no pump to close its source.
    if (!download.started) void this.settle(download)
  }

  /** The connection ended: every stream stops, saying nothing more. */
  closeAll(): void {
    this.checks.clear()
    for (const stream of [...this.downloads.keys()]) this.cancel(stream)
  }

  /** What the next frame carries: several fit on the way, even on a link that takes little. */
  private frameBytes(): number {
    return streamBytesWithin(this.highWater() / 4)
  }

  /** Whether another download goes first, as long as it has bytes to send. */
  private isBehind(download: Download): boolean {
    for (const other of this.downloads.values()) {
      if (other === download || !other.started || other.over || !other.source.held) continue
      if (goesBefore(other, download)) return true
    }
    return false
  }

  /**
   * Sends a download's next frame once its turn comes and the transport has room. Both are looked
   * at again after every wait: one acknowledgement wakes all that wait, with room for a few.
   */
  private async sendFrame(download: Download, data: Uint8Array): Promise<void> {
    const { channel, transport } = this.options
    while (!download.over) {
      if (this.isBehind(download)) {
        const turn = new Promise<void>((resolve) => this.behind.add(resolve))
        await Promise.race([turn, download.cancelled])
      } else if (transport.buffered() > this.highWater()) {
        await Promise.race([transport.drained(), download.cancelled])
      } else {
        const { source } = download
        if (source.size !== null && source.verify) {
          // Check after any backpressure wait, before handing even the last frame to the channel.
          await source.verify()
          if (download.over) return
          if (this.isBehind(download) || transport.buffered() > this.highWater()) continue
        }
        download.left -= data.length
        return channel.send({ kind: 'bytes', stream: download.stream, data })
      }
    }
  }

  private async pump(download: Download): Promise<void> {
    const { stream, source } = download
    let complete = false
    try {
      if (source.size === null) {
        for await (const chunk of source.stream) {
          if (download.over) return
          for (let offset = 0; offset < chunk.length;) {
            const data = chunk.subarray(offset, offset + this.frameBytes())
            await this.sendFrame(download, data)
            if (download.over) return
            offset += data.length
          }
        }
      } else {
        let sent = 0
        while (sent < source.size) {
          const want = Math.min(this.frameBytes(), source.size - sent)
          const data = await source.read(sent, want)
          if (download.over) return
          if (data.length < want) throw new EndedEarly()
          await this.sendFrame(download, data)
          if (download.over) return
          sent += data.length
        }
        if (source.finish) await source.finish(() => download.over)
      }
      if (!download.over) {
        this.options.send({ type: 'stream.end', stream })
        complete = true
      }
    } catch (error) {
      if (download.over) return
      const ended = error instanceof EndedEarly
      // Never the error's own message, which may name the file.
      const changed = error instanceof FileChanged
      const key = changed
        ? 'remote.fileChanged'
        : ended
          ? 'remote.fileShort'
          : isZipGrownError(error)
            ? 'remote.archiveFileGrew'
            : 'remote.bytesUnreadable'
      const { message, log } = words(key, { size: source.size ?? 0 })
      const failed: PortError = { code: changed ? 'conflict' : 'internal', message }
      this.options.send({ type: 'stream.cancel', stream, error: failed })
      this.options.failed(ended || changed ? log : `${log} (${errorCode(error)})`)
    } finally {
      download.over = true
      await this.settle(download, complete)
    }
  }

  /** Ends a download's turn before its source closes, so its place is free at once. */
  private async settle(download: Download, complete = false): Promise<void> {
    this.downloads.delete(download.stream)
    for (const resolve of this.behind) resolve()
    this.behind.clear()
    download.finish()
    await download.source.close(complete).catch(() => {})
  }
}
