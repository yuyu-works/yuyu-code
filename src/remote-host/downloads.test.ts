import { appendFile, open, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ChannelMessage } from '@shared/remote/channel'
import { BYTES_PER_FRAME } from '@shared/remote/channel'
import { tempFolder } from '../agent-host/testing/temp'
import { bytesSource, Downloads, fileSource, type DownloadSource } from './downloads'
import { Outbox, OUTBOX_LIMITS } from './outbox'
import { MAX_WINDOW, RESUME_WINDOW, START_WINDOW } from './stream-window'

const KB = 1024

interface Arrival {
  at: number
  message: ChannelMessage
}

/**
 * A device behind a link of `rate` bytes a second, `delay` ms each way, that acknowledges as the
 * phone apps do, and the outbox and downloads its session has.
 */
function device(rate: number, delay: number) {
  const arrived: Arrival[] = []
  const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
  const downloads = new Downloads({
    channel: { send: (message) => outbox.push(message) },
    transport: { buffered: () => outbox.buffered(), drained: () => outbox.drained() },
    send: (message) => void outbox.push({ kind: 'json', value: message }),
    failed: () => {},
    highWater: () => outbox.highWater(),
  })
  let received = 0
  const connect = (bytesPerSecond: number): void => {
    let open = true
    let free = 0
    let unacked = 0
    let unackedBytes = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const acknowledge = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
      unacked = 0
      unackedBytes = 0
      const count = received
      setTimeout(() => open && outbox.ack(count), delay)
    }
    const arrive = (message: ChannelMessage, size: number): void => {
      if (!open) return
      arrived.push({ at: Date.now(), message })
      received++
      unacked++
      if (message.kind === 'bytes') unackedBytes += size
      if (unacked >= 32 || unackedBytes >= 256 * KB) return acknowledge()
      timer ??= setTimeout(acknowledge, 20)
    }
    disconnect = () => {
      open = false
      outbox.detach()
    }
    outbox.attach(
      {
        channel: {
          send: async (message) => {
            const size =
              message.kind === 'bytes' ? message.data.length : JSON.stringify(message.value).length
            free = Math.max(free, Date.now()) + (size / bytesPerSecond) * 1000
            setTimeout(() => arrive(message, size), free + delay - Date.now())
          },
        },
        transport: { buffered: () => 0, drained: () => Promise.resolve() },
      },
      received,
    )
  }
  let disconnect = (): void => {}
  connect(rate)
  return {
    outbox,
    downloads,
    arrived,
    reconnect: (bytesPerSecond: number) => {
      disconnect()
      connect(bytesPerSecond)
    },
    /** Starts a stream of `bytes` in memory. */
    send: (bytes: number, answer = false): number => {
      const { stream } = downloads.open(bytesSource(new Uint8Array(bytes)), { answer })
      downloads.start(stream)
      return stream
    },
    bytesOf: (stream: number): number =>
      arrived.reduce(
        (sum, { message }) =>
          message.kind === 'bytes' && message.stream === stream ? sum + message.data.length : sum,
        0,
      ),
    streamBytes: (): number =>
      arrived.reduce(
        (sum, { message }) => (message.kind === 'bytes' ? sum + message.data.length : sum),
        0,
      ),
  }
}

/** Steps the clock until `done`, and says how many ms that took. */
async function until(done: () => boolean, limit = 600_000): Promise<number> {
  const from = Date.now()
  while (!done()) {
    if (Date.now() - from > limit) throw new Error(`Not done after ${limit} ms`)
    await vi.advanceTimersByTimeAsync(50)
  }
  return Date.now() - from
}

describe('file download checks', () => {
  const mb = 1024 * KB
  async function fileDownload() {
    const file = path.join(await tempFolder('file-download-'), 'log')
    const original = Buffer.alloc(5 * mb, 3)
    await writeFile(file, original)
    const messages = vi.fn()
    const bytes: Uint8Array[] = []
    let sent: () => Promise<void> = async () => {}
    const downloads = new Downloads({
      channel: {
        send: async (message) => {
          if (message.kind === 'bytes') bytes.push(message.data)
          await sent()
        },
      },
      transport: { buffered: () => 0, drained: async () => {} },
      send: messages,
      failed: () => {},
    })
    const part = async (start: number, length: number) => {
      const handle = await open(file, 'r')
      const info = await handle.stat()
      const source = fileSource(handle, start, length, file, info, downloads.checks)
      const { stream, finished } = downloads.open(source)
      const close = vi.spyOn(handle, 'close')
      return {
        stream,
        handle,
        run: async (onFrame: typeof sent = async () => {}) => {
          sent = onFrame
          downloads.start(stream)
          await finished
          expect(close).toHaveBeenCalledOnce()
          await close.mock.results[0]!.value
        },
      }
    }
    return { file, original, downloads, messages, bytes, part }
  }

  it('reads only once until an append during the last part requires a full check', async () => {
    const { file, original, messages, part, bytes } = await fileDownload()
    const unchanged = await part(0, original.length)
    const reads = vi.spyOn(unchanged.handle, 'read')
    await unchanged.run()
    expect(reads).toHaveBeenCalledTimes(bytes.length)
    bytes.length = 0
    await (await part(0, 2 * mb)).run()
    await (await part(2 * mb, 2 * mb)).run()
    const last = await part(4 * mb, mb)
    const rereads = vi.spyOn(last.handle, 'read')
    let sent = 0
    await last.run(async () => {
      if (!sent) await appendFile(file, 'more')
      sent = rereads.mock.calls.length
    })
    expect(messages).toHaveBeenLastCalledWith({ type: 'stream.end', stream: last.stream })
    expect(Buffer.concat(bytes).equals(original)).toBe(true)
    const extra = await Promise.all(rereads.mock.results.slice(sent).map((result) => result.value))
    expect(extra.reduce((size, block) => size + block.bytesRead, 0)).toBe(original.length)
  })

  it('stops rereading on cancellation and closes without sending an end', async () => {
    const { file, original, downloads, messages, part, bytes } = await fileDownload()
    const all = await part(0, original.length)
    const read = all.handle.read.bind(all.handle)
    const reads = vi.spyOn(all.handle, 'read')
    let sent = 0
    let pending = original.length
    await all.run(async () => {
      pending -= bytes.at(-1)!.length
      if (pending) return
      sent = reads.mock.calls.length
      await appendFile(file, 'more')
      reads.mockImplementationOnce(async () => {
        const block = await read(Buffer.alloc(mb), 0, mb, 0)
        downloads.cancel(all.stream)
        return block
      })
    })
    expect(sent).toBeGreaterThan(0)
    expect(reads).toHaveBeenCalledTimes(sent + 1)
    expect(all.handle.fd).toBe(-1)
    expect(messages).not.toHaveBeenCalled()
  })

  it('drops a cancelled middle part and keeps checking a new download', async () => {
    const { file, original, downloads, messages, part } = await fileDownload()
    await (await part(0, 2 * mb)).run()
    const middle = await part(2 * mb, 2 * mb)
    await middle.run(async () => downloads.cancel(middle.stream))
    const edited = Buffer.concat([original, Buffer.of(4)])
    edited[mb]++
    await writeFile(file, edited)
    const tail = await part(4 * mb, mb)
    await tail.run()
    expect(messages).toHaveBeenLastCalledWith({ type: 'stream.end', stream: tail.stream })
    const resume = await part(2 * mb, 3 * mb)
    await resume.run()
    expect(messages).toHaveBeenLastCalledWith({ type: 'stream.end', stream: resume.stream })
    await (await part(0, 2 * mb)).run()
    edited[mb]++
    await writeFile(file, Buffer.concat([edited, Buffer.of(5)]))
    const last = await part(2 * mb, edited.length - 2 * mb)
    await last.run()
    expect(messages).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'stream.cancel',
        stream: last.stream,
        error: expect.objectContaining({ code: 'conflict' }),
      }),
    )
  })
})

describe('Downloads', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }))
  afterEach(() => void vi.useRealTimers())

  it('keeps what waits for a slow link within its window, however many streams there are', async () => {
    const { outbox, send, streamBytes } = device(20 * KB, 150)
    for (let i = 0; i < 80; i++) send(400 * KB)

    let most = 0
    for (let second = 0; second < 60; second++) {
      await vi.advanceTimersByTimeAsync(1000)
      most = Math.max(most, outbox.buffered())
    }

    expect(most).toBeLessThanOrEqual(START_WINDOW + BYTES_PER_FRAME)
    // Holding back leaves the link no idle time.
    expect(streamBytes()).toBeGreaterThan(0.9 * 60 * 20 * KB)
  })

  it('lets a small answer through a slow link that pictures fill', async () => {
    const { outbox, arrived, send } = device(20 * KB, 150)
    for (let i = 0; i < 20; i++) send(400 * KB)
    await vi.advanceTimersByTimeAsync(30_000)

    await outbox.push({ kind: 'json', value: { type: 'error', id: 7, error: { code: 'busy' } } })
    const waited = await until(() =>
      arrived.some(
        ({ message }) =>
          message.kind === 'json' && (message.value as { id?: unknown } | null)?.id === 7,
      ),
    )

    expect(waited).toBeLessThan(2500)
  })

  describe('on a slow link that the updates of busy sessions fill', () => {
    /** Eight sessions at work, whose summaries change twice a second: six times what the link takes. */
    async function busy() {
      const phone = device(8 * KB, 150)
      const update = (): void => {
        for (let i = 0; i < 8; i++) {
          const summary = { id: `s${i}`, at: Date.now(), text: 'x'.repeat(3 * KB) }
          const event = { type: 'session.summary', summary }
          void phone.outbox.push({ kind: 'json', value: { type: 'event', event } })
        }
      }
      const updates = setInterval(update, 500)
      onTestFinished(() => clearInterval(updates))
      await vi.advanceTimersByTimeAsync(60_000)
      return {
        ...phone,
        answer: async (method: string, bytes: number) => {
          const value = { type: 'response', id: 7, result: 'x'.repeat(bytes) }
          await phone.outbox.push(
            { kind: 'json', value },
            { kind: 'answer', method, startedAt: Date.now() },
          )
          return until(() =>
            phone.arrived.some(({ message }) => message.kind === 'json' && message.value === value),
          )
        },
      }
    }

    it('answers whether a desktop can be opened within a few seconds', async () => {
      const { answer } = await busy()
      expect(await answer('remoteDesktop.status', 200)).toBeLessThan(4000)
    })

    it('gives other answers their turn, short or long', async () => {
      const { answer } = await busy()
      expect(await answer('projects.list', 200)).toBeLessThan(8000)
      expect(await answer('sessions.list', 40 * KB)).toBeLessThan(20_000)
    })

    it('shows what the sessions do now, not what they did a minute ago', async () => {
      const { arrived } = await busy()
      const { at, message } = arrived.at(-1)!
      const { event } = (message as { value: { event: { summary: { at: number } } } }).value
      expect(at - event.summary.at).toBeLessThan(8000)
    })
  })

  it('sends an answer before the pictures that were waiting', async () => {
    const { bytesOf, send } = device(20 * KB, 150)
    const pictures = Array.from({ length: 20 }, () => send(400 * KB))
    await vi.advanceTimersByTimeAsync(30_000)
    const before = pictures.reduce((sum, stream) => sum + bytesOf(stream), 0)

    const answer = send(60 * KB, true)
    await until(() => bytesOf(answer) === 60 * KB)

    // Only what was on its way already came first.
    const between = pictures.reduce((sum, stream) => sum + bytesOf(stream), 0) - before
    expect(between).toBeLessThan(60 * KB)
  })

  it('finishes one picture before it starts the next', async () => {
    const { bytesOf, send } = device(20 * KB, 150)
    const pictures = Array.from({ length: 5 }, () => send(200 * KB))
    await until(() => pictures.some((stream) => bytesOf(stream) === 200 * KB))

    const begun = pictures.filter((stream) => bytesOf(stream) > 0)
    expect(begun.length).toBeLessThanOrEqual(2)
  })

  it('fills a fast link to a device far away', async () => {
    const { outbox, send, bytesOf } = device(20_000 * KB, 100)
    const file = send(40_000 * KB)
    const took = await until(() => bytesOf(file) === 40_000 * KB)

    expect(outbox.highWater()).toBe(MAX_WINDOW)
    // As much as may go unacknowledged does each round trip of 220 ms, after a few smaller ones.
    const trips = (40_000 * KB) / OUTBOX_LIMITS.inFlightBytes
    expect(took).toBeLessThan((trips + 3) * 250)
  })

  it('fills it with answers, too', async () => {
    const { outbox, arrived } = device(20_000 * KB, 100)
    for (let id = 0; id < 200; id++) {
      const value = { type: 'response', id, result: 'x'.repeat(48 * KB) }
      void outbox.push({ kind: 'json', value })
    }
    const took = await until(() => arrived.length === 200)

    const trips = (200 * 48 * KB) / OUTBOX_LIMITS.inFlightBytes
    expect(took).toBeLessThan((trips + 3) * 250)
  })

  it('starts small again on another connection', async () => {
    const { outbox, reconnect, send } = device(20_000 * KB, 20)
    send(4000 * KB)
    await vi.advanceTimersByTimeAsync(2000)
    expect(outbox.highWater()).toBe(MAX_WINDOW)

    reconnect(20 * KB)
    expect(outbox.highWater()).toBe(RESUME_WINDOW)
  })

  it('goes on past a file that cannot be read and a picture that is cancelled', async () => {
    const { downloads, bytesOf, send } = device(200 * KB, 20)
    const stuck: DownloadSource = {
      size: 10,
      read: () => new Promise(() => {}),
      close: async () => {},
    }
    downloads.start(downloads.open(stuck).stream)
    const cancelled = send(300 * KB)
    const picture = send(400 * KB)
    await vi.advanceTimersByTimeAsync(100)
    downloads.cancel(cancelled)

    await until(() => bytesOf(picture) === 400 * KB, 10_000)
    expect(bytesOf(cancelled)).toBeLessThan(300 * KB)
  })
})
