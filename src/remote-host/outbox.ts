// What the host sends one device session, in order. A device of version 2 acknowledges what it
// applies: each message is numbered as it is written and kept until then, so what a connection may
// have lost waits again, before all else, for the one that takes the session over. Past a window of
// messages it has not acknowledged the rest wait, what the user asked for, word that a session needs
// the user and the sessions on screen before everything else; session patches waiting merge, go at
// the pace the device asks for, and are dropped once too much waits, the device told to fetch its
// sessions again. Without acknowledgements, as with a version 1 device, messages go straight to the
// channel.

import { MAX_MESSAGE, type Channel, type ChannelMessage } from '@shared/remote/channel'
import { MAX_PACE_MS, type Resync } from '@shared/remote/protocol'
import type { Transport } from '@shared/remote/transport'
import { coalescePatches, sameEpoch, type Patch } from '@shared/thread'
import { HIGH_WATER } from './downloads'
import { START_WINDOW, StreamWindow, type Departure } from './stream-window'

export interface OutboxLimits {
  /** Messages written and not acknowledged, past which the next ones wait. */
  inFlight: number
  /** 在途未确认字节上限，超出后普通与大块消息等待设备确认释放窗口。 */
  inFlightBytes: number
  /** 高优小消息在普通字节窗口被大消息占满时可额外使用的在途预留字节预算。 */
  highPriorityReserveBytes: number
  /** Extra in-flight bytes reserved exclusively for connection signaling. */
  controlPriorityReserveBytes: number
  /** 认定为高优小消息的单条字节阈值（小回答与小补丁批次）。 */
  smallMessageBytes: number
  /** Messages waiting, past which the patches among them are dropped. */
  queued: number
  /** 排队总字节上限，超出后丢弃待发补丁并下发 resync。 */
  queuedBytes: number
  /** Messages waiting or not acknowledged, past which the device cannot keep up at all. */
  kept: number
  /** Hard ceiling on queued bytes after dropping patches and stale states. */
  keptBytes: number
  /** Bytes of patches that merge into one batch at most. */
  mergedBytes: number
}

export const OUTBOX_LIMITS: OutboxLimits = {
  inFlight: 256,
  inFlightBytes: 512 * 1024,
  highPriorityReserveBytes: 64 * 1024,
  controlPriorityReserveBytes: 64 * 1024,
  smallMessageBytes: 16 * 1024,
  queued: 1024,
  queuedBytes: 8 * 1024 * 1024,
  kept: 4096,
  keptBytes: 32 * 1024 * 1024,
  mergedBytes: 256 * 1024,
}

/** 视为大块消息的字节阈值，高于该值的 JSON 回答排入低优大块通道。 */
const BULK_MESSAGE_BYTES = 64 * 1024

/** Let small text deltas of recently closed phone sessions share a padded frame. */
const OFFSCREEN_TEXT_MS = 120
const OFFSCREEN_TEXT_BYTES = 4096

/**
 * Where a message waits, most urgent first, as a slow link may take minutes for all that waits:
 * - `control`: signaling of other connections.
 * - `asked`: short answers and the channel's own words.
 * - `long`: answers of up to `BULK_MESSAGE_BYTES`.
 * - `front`: what happens in the sessions the device shows.
 * - `stream`: the bytes of files, pictures and longer answers.
 * - `list`: the numbered events of the session list, which stay in order.
 * - `rest`: everything else, which passes nothing.
 */
const LANES = ['control', 'asked', 'long', 'front', 'stream', 'list', 'rest'] as const
type Lane = (typeof LANES)[number]

/** The same while there is news in `list`: that a session needs its user, or no longer does. */
const NEWS_LANES: readonly Lane[] = ['control', 'asked', 'list', 'long', 'front', 'stream', 'rest']

/** The lanes that share what the ones before them leave, in equal parts. */
const BEHIND: ReadonlySet<Lane> = new Set(['stream', 'list', 'rest'])

/**
 * What waits is owed a part of the bytes that go ahead of it, so that nothing waits for good: the
 * lanes `BEHIND` share the first of what the others send, and each of those is owed the second.
 */
const SHARE_BEHIND = 1 / 8
const SHARE_ALIKE = 1 / 2

/**
 * Answers clients put under what they already show, without a number to tell which patches are in
 * them. Their session's earlier patches go first, or the text of those would be added twice.
 */
const AFTER_PATCHES: ReadonlySet<string> = new Set([
  'sessions.page',
  'sessions.pageWindow',
  'sessions.entry',
])

/**
 * Answers that stay among the events when they are long, as an event from before one of them does
 * harm after it: work of a Bot that ended would run again, inbox items marked read would be read
 * again, a canvas would repeat an edit and a terminal its output. Short ones go ahead all the same.
 */
const IN_PLACE: ReadonlySet<string> = new Set([
  'bots.list',
  'agentInbox.list',
  'artifacts.canvas',
  'terminals.attach',
])

export interface OutboxConnection {
  channel: Pick<Channel, 'send'>
  transport: Pick<Transport, 'buffered' | 'drained'>
}

/** 发件箱追踪上下文：区分请求回答与实时事件更新。 */
export type OutboxTrace =
  | {
      kind: 'answer'
      method: string
      /** 回答所属会话 ID（若该请求作用于特定会话，防止同会话补丁越过自身回答）。 */
      sessionId?: string
      /** The terminal a `terminals.*` request named. */
      terminalId?: string
      /** 请求完成解密的时刻（毫秒）。 */
      startedAt: number
      error?: string
    }
  | {
      kind: 'live'
      eventType: string
      sessionId?: string
      /** 实时更新刷出进入发件箱的时刻（毫秒）。 */
      startedAt: number
    }
  | {
      kind: 'control'
      eventType: string
      startedAt: number
    }

/** 单条消息最后一帧写出完成后的送达计时指标。 */
export interface OutboxWriteTiming {
  trace: OutboxTrace
  enqueuedAt: number
  sendStartedAt: number
  writtenAt: number
  /** 入队时排在该消息前面的待发与在途字节数。 */
  queuedBytes: number
  bytes: number
  /** 若经过补丁合并，为合并的批次数。 */
  merged: number
}

export interface OutboxOptions {
  /** Whether the device acknowledges what it applies, as it does from version 2. */
  acks: boolean
  /** Even what is kept after dropping the patches is too much: the device cannot keep up. */
  overflowed(): void
  /** Messages dropped for a device that fell behind, for the log. */
  dropped(count: number): void
  /** 每条带追踪上下文的消息最后一帧首次写出完成时回调。 */
  onWritten?: (timing: OutboxWriteTiming) => void
  limits?: Partial<OutboxLimits>
  now?: () => number
}

/** A session's patches from one flush of the agent host, with their length as they came. */
interface Part {
  from: number
  seq: number
  epoch?: string
  patches: Patch[]
  size: number
}

const ALL_TERMINALS = Symbol('all terminals')

interface Batch {
  sessionId: string
  epoch?: string
  /** What merged into it, in order; a slow link takes it in pieces of these. */
  parts: Part[]
  /** What comes now may not go with it: an answer about the session did, or it goes in pieces. */
  closed: boolean
  /** That answer waits for it, whether or not the device shows the session. */
  awaited: boolean
}

interface PatchGap {
  seq: number
  deferred: boolean
}

interface Entry {
  message: ChannelMessage
  /** A JSON message's length as text, or a bytes message's bytes. */
  size: number
  stream: boolean
  /** Where it waits. A batch's follows what the device shows, and is set as the batch leaves. */
  lane: Lane
  /** A short update, or one of something the user has to allow, which goes beside a full window. */
  quick: boolean
  /** An event of `list` that is the first to say that its session needs the user, or no longer. */
  news: boolean
  /** A refreshed summary keeps its original position and revision. */
  renewed?: boolean
  streamId: number | null
  /** 所属会话 ID（补丁或作用于某会话的回答），用于禁止同会话补丁越过自身回答。 */
  sessionId: string | null
  /** 是否为针对设备请求的回答（response/error）。 */
  isAnswer: boolean
  /** An answer of `AFTER_PATCHES`. */
  afterPatches: boolean
  /** The bytes of later messages of `asked` that went before it. */
  passed: number
  /** An event, which never passes an answer from before it: the answer may say what was then. */
  event: boolean
  /** The terminal a `terminal.*` event is about. */
  terminalEvent: string | null
  /** The terminal an answer to `terminals.*` is about, `ALL_TERMINALS` when it names none. */
  terminalAnswer: string | typeof ALL_TERMINALS | null
  /** Its number once written, counted from 1. */
  seq: number
  /** Still counts towards the current connection's ACKs, but will not be replayed. */
  cancelled?: boolean
  /** A `session.patches` event's batch, which later ones of its session may merge into. */
  batch: Batch | null
  /** For a message that says the whole of some state: only the latest of its key is kept. */
  key: string | null
  resync: boolean
  /** 可选送达计时追踪信息。 */
  trace: OutboxTrace | null
  /** 入队时刻（毫秒）。 */
  enqueuedAt: number
  /** 入队时排在前面的待发与在途字节数。 */
  queuedBytes: number
  /** 合并的批次数（默认为 1）。 */
  merged: number
  /** 是否已上报首次写出完成，避免断线重传重复记录。 */
  recorded: boolean
  /** When it was written to the connection that has it now, as either window saw it. */
  departure: { all: Departure; streams: Departure } | null
}

export class Outbox {
  private connection: OutboxConnection | null = null
  private readonly limits: OutboxLimits
  private readonly now: () => number
  /** Written and not acknowledged, oldest first. */
  private unacked: Entry[] = []
  /** Not written yet, in order. */
  private queued: Entry[] = []
  /** Entries waiting that are not patches, whose turn ends a wait for the pace. */
  private queuedOther = 0
  /** 当前排队中尚未开始写出的总字节数。 */
  private queuedBytes = 0
  /** 已写出但尚未收到设备确认的总字节数。 */
  private unackedBytes = 0
  /** Those of each lane, and those of short updates. */
  private unackedOf = perLane()
  private unackedQuick = 0
  /** The bytes each lane is owed, and goes first for once they cover its next message or a window. */
  private readonly owed = perLane()
  /** The bytes each lane `BEHIND` had. One that had nothing to send starts where the last went. */
  private readonly had = perLane()
  private lastHad = 0
  /** 已交给 channel.send 但最后一帧尚未写完的总字节数。 */
  private writingBytes = 0
  private written = 0
  private acked = 0
  /** Stream bytes waiting or not acknowledged. */
  private streamBytes = 0
  /** How many of them the device's link takes without holding up everything else. */
  private readonly streamWindow = new StreamWindow()
  /** The same for all that is on its way, so an answer waits for little of it on a slow link. */
  private readonly window = new StreamWindow()
  private paceMs = 0
  private lastPatches = Number.NEGATIVE_INFINITY
  private paceTimer: ReturnType<typeof setTimeout> | null = null
  private overflowAt: number
  private overflowBytesAt: number
  private readonly drains = new Set<() => void>()
  private readonly flushes = new Set<() => void>()
  /** Null until a phone reports its first screen. An empty set means no session is visible. */
  private shown: ReadonlySet<string> | null = null
  /** The sessions the device shows; null until it says, when it may be any. */
  private front: ReadonlySet<string> | null = null
  /** The streams of `IN_PLACE` answers, whose end is when the device reads them. */
  private readonly inPlace = new Set<unknown>()
  // Keep the watermark for the watch. A transport ACK does not mean a snapshot was applied.
  private readonly gaps = new Map<string, PatchGap>()
  /** The Bots, by state key, that had work queued. */
  private readonly workedBots = new Set<string>()
  /** The sessions, by state key, that need their user by their last event in `list`. */
  private readonly needUser = new Set<string>()
  /** Without acknowledgements, the latest message given to the channel. */
  private sending: Promise<void> = Promise.resolve()
  /** Streams of interactive reads queued ahead of bulk transfers. */
  private readonly priorityStreams = new Set<number>()
  private closed = false

  constructor(private readonly options: OutboxOptions) {
    this.limits = { ...OUTBOX_LIMITS, ...options.limits }
    this.now = options.now ?? Date.now
    this.overflowAt = Math.min(this.limits.queued, this.limits.kept)
    this.overflowBytesAt = Math.min(this.limits.queuedBytes, this.limits.keptBytes)
  }

  /**
   * Whether a connection whose device received the first `received` messages can take over: it
   * acknowledged no fewer before and cannot have more than were written.
   */
  canResume(received: number): boolean {
    return this.options.acks && received >= this.acked && received <= this.written
  }

  /** Writes through a connection from now on, again too what it wrote after `received`. */
  attach(connection: OutboxConnection, received = 0): void {
    if (this.closed) return
    this.connection = connection
    if (!this.options.acks) return
    if (this.written > 0) {
      // How long the last connection's messages took says nothing about this one.
      for (const entry of this.unacked) entry.departure = null
      this.streamWindow.moved()
      this.window.moved()
      this.trim(received)
      this.requeue()
    }
    this.pump()
  }

  /**
   * What the device did not get waits again, before what waited, as if it had never been written:
   * the user may ask for something that goes first. The device only counts what comes, and what the
   * last connection still brings it does not count, so the numbers are given out again.
   */
  private requeue(): void {
    if (this.unacked.length === 0) return
    const entries = [...this.unacked, ...this.queued]
    this.written = this.acked
    this.unacked = []
    this.unackedBytes = 0
    this.unackedOf = perLane()
    this.unackedQuick = 0
    this.queued = []
    this.queuedOther = 0
    this.queuedBytes = 0
    this.streamBytes = 0
    this.workedBots.clear()
    for (const entry of entries) {
      if (entry.cancelled) continue
      if (entry.batch) {
        entry.size = entry.batch.parts.reduce((sum, part) => sum + part.size, 0)
        entry.quick = false
      }
      this.place(entry)
    }
    if (this.queued.length === 0) this.flushed()
  }

  /** The connection is gone; what comes waits for the next. */
  detach(): void {
    this.connection = null
    this.stopPace()
    this.flushed()
  }

  /** 当前排在队列中、正在写帧及底层传输缓冲中的待发字节总数。 */
  private pendingBytes(): number {
    return this.queuedBytes + this.writingBytes + (this.connection?.transport.buffered() ?? 0)
  }

  /** A resumed phone may have changed screens offline. Deliver normally until it reports again. */
  showSessions(shown: ReadonlySet<string> | null): void {
    if (!this.options.acks || this.closed) return
    this.shown = shown
    if (shown) {
      // The device counts the numbered ones, which may be on their way. Only prune unsent batches.
      this.queued = this.queued.filter((entry) => {
        if (!entry.batch || !this.skipPatch(entry.batch, entry.size)) return true
        this.queuedBytes -= entry.size
        return false
      })
    }
    for (const [id, gap] of this.gaps) {
      if (!shown || (shown.has(id) && gap.deferred)) {
        this.resync(id, gap)
      }
    }
    if (this.queued.length === 0 && this.unacked.length === 0) this.flushed()
    else this.pump()
  }

  /** The sessions the device shows from now on, whose patches go before what it does not show. */
  setFront(sessionIds: ReadonlySet<string>): void {
    this.front = sessionIds
    this.pump()
  }

  unwatch(sessionId: string): void {
    this.gaps.delete(sessionId)
  }

  private skipPatch(batch: Batch, size: number): PatchGap | null {
    const { sessionId } = batch
    const { seq } = batch.parts.at(-1)!
    if (!this.shown) return null
    const visible = this.shown.has(sessionId)
    const gap = this.gaps.get(sessionId)
    // Once a hidden stream has a gap, a small delta would make it reload off screen.
    const budget = visible ? this.limits.mergedBytes : BULK_MESSAGE_BYTES
    if (size <= budget && !gap?.deferred) return null
    const skipped = { seq: Math.max(gap?.seq ?? seq, seq), deferred: true }
    this.gaps.set(sessionId, skipped)
    return skipped
  }

  private cancelEvents(matches: (entry: Entry) => boolean): void {
    // Retain the sequence and byte counts of numbered entries until the peer's last receipt.
    for (const entry of this.unacked) {
      if (!matches(entry)) continue
      entry.cancelled = true
      entry.message = { kind: 'json', value: null }
    }
    this.queued = this.queued.filter((entry) => {
      if (!matches(entry)) return true
      this.queuedBytes -= entry.size
      this.queuedOther--
      return false
    })
    if (this.queued.length === 0 && this.unacked.length === 0) this.flushed()
    else this.pump()
  }

  /** Sends a message after every one before it; rejects when it cannot go, as when too long. */
  push(message: ChannelMessage, trace?: OutboxTrace): Promise<void> {
    if (this.closed) return Promise.reject(new Error('The device session ended'))
    let size: number
    let batch: Batch | null = null
    if (message.kind === 'bytes') {
      size = message.data.length
    } else {
      const { type, event, viewerId } = (message.value ?? {}) as {
        type?: unknown
        viewerId?: unknown
        event?: { type?: unknown; sessionId?: unknown }
      }
      if (type === 'event' && event?.type === 'browser.cancelTabSelection') {
        if (typeof event.sessionId === 'string') {
          const key = `browser.selectTab:${event.sessionId}`
          this.cancelEvents((entry) => entry.key === key)
        }
        return Promise.resolve()
      }
      if (type === 'remoteDesktop.discardPictures') {
        if (typeof viewerId === 'string') {
          this.cancelEvents(({ message: queued }) => {
            if (queued.kind !== 'json') return false
            const rpc = queued.value as {
              type?: unknown
              event?: { type?: unknown; viewerId?: unknown }
            } | null
            return (
              rpc?.type === 'event' &&
              rpc.event?.type === 'remoteDesktop.frame' &&
              rpc.event.viewerId === viewerId
            )
          })
        }
        return Promise.resolve()
      }
      if (this.options.acks) batch = batchOf(message.value)
      if (batch) {
        const gap = this.gaps.get(batch.sessionId)
        if (gap?.deferred) {
          gap.seq = Math.max(gap.seq, batch.parts[0]!.seq)
          return Promise.resolve()
        }
      }
      const text = JSON.stringify(message.value) as string | undefined
      if (text === undefined) return Promise.reject(new TypeError('Channel message is not JSON'))
      // Checked here, as the channel would, so a message that cannot go never takes a number.
      size = Buffer.byteLength(text)
      if (batch) {
        batch.parts[0]!.size = size
        const gap = this.skipPatch(batch, size)
        if (gap) {
          if (this.shown?.has(batch.sessionId)) this.resync(batch.sessionId, gap)
          return Promise.resolve()
        }
      }
      if (size > MAX_MESSAGE) {
        return Promise.reject(new RangeError('Channel message is longer than 32 MiB'))
      }
    }
    const enqueuedAt = this.now()
    const aheadBytes = this.pendingBytes()
    if (!this.options.acks) {
      const connection = this.connection
      if (!connection) return Promise.reject(new Error('The device is not connected'))
      this.writingBytes += size
      const sent = connection.channel.send(message)
      sent.then(
        () => {
          this.writingBytes = Math.max(0, this.writingBytes - size)
          if (trace) {
            this.options.onWritten?.({
              trace,
              enqueuedAt,
              sendStartedAt: enqueuedAt,
              writtenAt: this.now(),
              queuedBytes: aheadBytes,
              bytes: size,
              merged: 1,
            })
          }
        },
        () => {
          this.writingBytes = Math.max(0, this.writingBytes - size)
        },
      )
      this.sending = sent.catch(() => {})
      return sent
    }
    const entry = entryOf(
      message,
      size,
      trace ?? null,
      enqueuedAt,
      aheadBytes,
      this.limits.smallMessageBytes,
      batch,
      this.priorityStreams,
    )
    this.enqueue(entry)
    return Promise.resolve()
  }

  /** The device applied the first `received` messages. */
  ack(received: unknown): void {
    if (!this.options.acks || typeof received !== 'number' || !Number.isSafeInteger(received)) {
      return
    }
    if (this.trim(received)) this.pump()
  }

  /** Forgets what the device has; whether that was more than it said before. */
  private trim(received: number): boolean {
    if (received <= this.acked || received > this.written) return false
    this.acked = received
    let done = 0
    let bytes = 0
    let freed = 0
    let departure: Entry['departure'] = null
    while (done < this.unacked.length && this.unacked[done]!.seq <= received) {
      const entry = this.unacked[done++]!
      departure = entry.departure
      bytes += entry.size
      this.unackedBytes = Math.max(0, this.unackedBytes - entry.size)
      this.unackedOf[entry.lane] -= entry.size
      if (entry.quick) this.unackedQuick -= entry.size
      if (entry.stream) {
        this.streamBytes -= entry.size
        freed += entry.size
      }
    }
    this.unacked = this.unacked.slice(done)
    if (departure) {
      const now = this.now()
      this.window.acknowledged(departure.all, bytes, now)
      this.streamWindow.acknowledged(departure.streams, freed, now)
    }
    if (freed > 0) this.wake()
    if (this.unacked.length === 0 && this.queued.length === 0) this.flushed()
    return true
  }

  /** The device wants patches at most every `ms`; 0 sends them as they come. */
  pace(ms: unknown): void {
    if (!this.options.acks || typeof ms !== 'number' || !Number.isFinite(ms)) return
    this.paceMs = Math.min(MAX_PACE_MS, Math.max(0, Math.round(ms)))
    this.stopPace()
    this.pump()
  }

  /** Stream bytes on their way, as a transport's buffered says, which downloads pace on. */
  buffered(): number {
    if (this.options.acks) return this.streamBytes
    return this.connection?.transport.buffered() ?? 0
  }

  /** The stream bytes past which streams wait for some to arrive, as the device's link goes. */
  highWater(): number {
    if (!this.options.acks) return HIGH_WATER
    const { bytes } = this.streamWindow
    // Beside all else streams may never fill their window, nor show in it that the link is slow.
    return this.slow ? Math.min(bytes, this.window.bytes) : bytes
  }

  /** Settles once some stream bytes on their way have arrived, or the session ended. */
  drained(): Promise<void> {
    if (!this.options.acks) return this.connection?.transport.drained() ?? Promise.resolve()
    if (this.closed || this.streamBytes === 0) return Promise.resolve()
    return new Promise((resolve) => this.drains.add(resolve))
  }

  /**
   * Settles once everything pushed so far has reached the device: acknowledged by a device that
   * acknowledges, otherwise sent and drained from the transport. Settles at once without a
   * connection, or once the connection is gone, since nothing more can arrive on it.
   */
  flush(): Promise<void> {
    const connection = this.connection
    if (this.closed || !connection) return Promise.resolve()
    if (!this.options.acks) {
      return this.sending.then(() =>
        this.connection === connection ? connection.transport.drained() : undefined,
      )
    }
    if (this.unacked.length === 0 && this.queued.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.flushes.add(resolve))
  }

  /** The session ended: nothing more is sent, and what waited goes. */
  close(): void {
    this.closed = true
    this.detach()
    this.queued = []
    this.unacked = []
    this.gaps.clear()
    this.queuedOther = 0
    this.queuedBytes = 0
    this.unackedBytes = 0
    this.unackedOf = perLane()
    this.unackedQuick = 0
    this.writingBytes = 0
    this.streamBytes = 0
    this.priorityStreams.clear()
    this.wake()
    this.flushed()
  }

  private enqueue(entry: Entry): void {
    this.placeEnd(entry)
    this.markNews(entry)
    this.place(entry)
    if (
      this.queued.length > this.overflowAt ||
      this.queuedBytes > this.overflowBytesAt ||
      this.queued.length + this.unacked.length > this.limits.kept ||
      this.exceedsKeptBytes()
    ) {
      this.overflow()
    }
    if (this.queued.length + this.unacked.length > this.limits.kept || this.exceedsKeptBytes()) {
      return this.options.overflowed()
    }
    this.pump()
  }

  /**
   * Whether queued bytes still exceed the hard ceiling after dropping patches and stale states.
   * A single valid message alone in the queue (at most with a resync marker beside it) stays
   * deliverable so a large file or session answer up to MAX_MESSAGE is not rejected.
   */
  private exceedsKeptBytes(): boolean {
    if (this.queuedBytes <= this.limits.keptBytes) return false
    let nonResync = 0
    for (const entry of this.queued) {
      if (!entry.resync && ++nonResync > 1) return true
    }
    return false
  }

  /** Adds an entry to what waits: patches to those they follow, a state in place of its last one. */
  private place(entry: Entry): void {
    if (entry.batch && this.merge(entry.batch, entry.size, entry.trace)) return
    if (entry.isAnswer) this.answered(entry)
    // 对带 stateKey 的全量状态覆盖类事件（如 session.summary / browser.tabs / git.changed）在入队时即移除同 key 旧状态，
    // 防止在触发 8 MiB overflow 前长期积压几十条过时状态。
    if (entry.key !== null) this.coalesceQueuedState(entry)
    else this.keepBotBeforeWork(entry.message)
    this.queued.push(entry)
    this.queuedBytes += entry.size
    if (!entry.batch) this.queuedOther++
    if (entry.stream) this.streamBytes += entry.size
  }

  /** The end of a streamed answer of `IN_PLACE` stays among the events, as the answer would. */
  private placeEnd(entry: Entry): void {
    if (entry.message.kind !== 'json') return
    const { type, stream } = (entry.message.value ?? {}) as { type?: unknown; stream?: unknown }
    if (type === 'response.stream') {
      if (entry.trace?.kind === 'answer' && IN_PLACE.has(entry.trace.method)) {
        this.inPlace.add(stream)
      }
    } else if (entry.lane === 'stream' && this.inPlace.delete(stream)) {
      entry.lane = 'rest'
    }
  }

  /**
   * That a session needs its user is news once. It may wait for hours while its subagents work, and
   * what its states say meanwhile is no more urgent than what those of others do.
   */
  private markNews(entry: Entry): void {
    const { key, lane } = entry
    if (lane !== 'list' || key === null) return
    const needed = needsUser(listed(entry).event)
    entry.news = needed !== this.needUser.has(key)
    if (needed) this.needUser.add(key)
    else this.needUser.delete(key)
  }

  /**
   * An answer about a session may hold what its waiting patches say and go before them. What comes
   * after the answer then merges into none of those: the device would take the lot for a gap.
   */
  private answered(answer: Entry): void {
    if (answer.sessionId === null) return
    for (const { batch } of this.queued) {
      if (batch?.sessionId !== answer.sessionId) continue
      batch.closed = true
      if (answer.afterPatches) batch.awaited = true
    }
  }

  /**
   * Keep the newest state after intervening answers and patches. Only expiry snapshots replace
   * older ones across a resync, since their contents are independent of session state.
   *
   * News keeps its place while it holds, as on a slow link a state that goes on changing would be
   * last again before its turn came. It says what the newest does, or it would undo an answer that
   * has that and went first. Behind an answer that may hold an older state it waits at the end too.
   */
  private coalesceQueuedState(incoming: Entry): void {
    const { key, sessionId } = incoming
    if (key === null) return
    let answered = false
    for (let i = this.queued.length - 1; i >= 0; i--) {
      const waiting = this.queued[i]!
      if (waiting.resync && key !== 'subscription-expiry') break
      answered ||= holdsEvents(waiting) && [null, sessionId].includes(waiting.sessionId)
      if (waiting.key !== key) continue
      if (waiting.news && !incoming.news && !answered) {
        this.renew(waiting, incoming)
        break
      }
      this.queued.splice(i, 1)
      this.queuedBytes = Math.max(0, this.queuedBytes - waiting.size)
      if (!waiting.batch) this.queuedOther = Math.max(0, this.queuedOther - 1)
      if (waiting.stream) this.streamBytes = Math.max(0, this.streamBytes - waiting.size)
      incoming.merged += waiting.merged
      // Over before the device heard of it, or still to be told.
      if (waiting.news) incoming.news = !incoming.news
    }
  }

  /**
   * Has news say what the newest state does. It keeps its revision, as that tells the device how far
   * its list is complete, and the newest state waits at the end with its own.
   */
  private renew(news: Entry, newest: Entry): void {
    const value = listed(newest)
    const event = { ...value.event, rev: listed(news).event.rev }
    this.queuedBytes += newest.size - news.size
    news.message = { kind: 'json', value: { ...value, event } }
    news.size = newest.size
    news.quick = newest.quick
    news.renewed = true
  }

  /**
   * The desktop app ignores the work of a Bot it has not heard of. The state that waits when a
   * Bot's first work comes may be the one that tells of the Bot, so no newer one replaces it.
   */
  private keepBotBeforeWork(message: ChannelMessage): void {
    const bot = message.kind === 'json' ? botOfWork(message.value) : null
    if (bot === null || this.workedBots.has(bot)) return
    this.workedBots.add(bot)
    for (const waiting of this.queued) if (waiting.key === bot) waiting.key = null
  }

  /**
   * Adds a batch to the waiting one of its session it follows, before all that waits after that
   * one. No event says anything of a session's content, and `answered` sees to the answers.
   */
  private merge(batch: Batch, size: number, trace: OutboxTrace | null): boolean {
    for (let i = this.queued.length - 1; i >= 0; i--) {
      const waiting = this.queued[i]!
      if (waiting.resync) return false
      if (waiting.batch?.sessionId !== batch.sessionId) continue
      if (waiting.batch.closed) return false
      if (waiting.batch.parts.at(-1)!.seq + 1 !== batch.parts[0]!.from) return false
      if (!sameEpoch(waiting.batch, batch)) return false
      if (waiting.size + size > this.limits.mergedBytes) return false
      if (
        this.shown &&
        !this.shown.has(batch.sessionId) &&
        waiting.size + size > BULK_MESSAGE_BYTES
      )
        return false
      waiting.batch.parts.push(...batch.parts)
      waiting.size += size
      waiting.merged += 1
      if (!waiting.trace && trace) waiting.trace = trace
      this.queuedBytes += size
      return true
    }
    return false
  }

  private resync(sessionId: string, gap: PatchGap): void {
    gap.deferred = false
    const value: Resync = { type: 'resync', sessionId, seq: gap.seq }
    // Never mutate a numbered notification. Its replacement needs its own delivery and ACK.
    const waiting = this.queued.find((entry) => entry.resync && entry.sessionId === sessionId)
    if (!waiting) return this.enqueue(this.resyncEntry(value))
    const size = Buffer.byteLength(JSON.stringify(value))
    this.queuedBytes += size - waiting.size
    waiting.size = size
    waiting.message = { kind: 'json', value }
    this.pump()
  }

  private resyncEntry(value: Resync = { type: 'resync' }): Entry {
    return {
      ...entryOf(
        { kind: 'json', value },
        Buffer.byteLength(JSON.stringify(value)),
        null,
        this.now(),
        0,
        this.limits.smallMessageBytes,
        null,
        this.priorityStreams,
      ),
      sessionId: 'sessionId' in value ? value.sessionId : null,
      resync: true,
    }
  }

  /**
   * Too much waits: the patches go, each state keeps only its latest and what is news, and the
   * device is told to fetch its sessions again.
   */
  private overflow(): void {
    const latest = new Map<string, Entry>()
    for (const entry of this.queued) if (entry.key) latest.set(entry.key, entry)
    let patches = 0
    const kept = this.queued.filter((entry) => {
      if (entry.batch) {
        patches++
        return false
      }
      return entry.key === null || entry.news || latest.get(entry.key) === entry
    })
    const dropped = this.queued.length - kept.length
    this.queued = kept
    if (patches > 0 && !kept.some((entry) => entry.resync && entry.sessionId === null)) {
      kept.push(this.resyncEntry())
    }
    this.queuedOther = kept.length
    this.queuedBytes = kept.reduce((sum, item) => sum + item.size, 0)
    if (dropped > 0) this.options.dropped(dropped)
    // What is left stays until the device reads it, so the next look waits for twice as much,
    // capped at the hard ceilings so droppable patches still purge before disconnecting.
    this.overflowAt = Math.min(
      this.limits.kept,
      Math.max(this.limits.queued, this.queued.length * 2),
    )
    this.overflowBytesAt = Math.min(
      this.limits.keptBytes,
      Math.max(this.limits.queuedBytes, this.queuedBytes * 2),
    )
  }

  private pump(): void {
    const connection = this.connection
    if (!connection || this.closed || !this.options.acks) return
    while (this.queued.length > 0 && this.unacked.length < this.limits.inFlight) {
      if (this.queuedOther === 0) {
        const due = this.patchDelay()
        if (due > 0) return this.schedulePace(due)
      }
      const entry = this.next()
      if (!entry) break
      entry.seq = ++this.written
      this.unacked.push(entry)
      this.unackedBytes += entry.size
      this.unackedOf[entry.lane] += entry.size
      if (entry.quick) this.unackedQuick += entry.size
      this.transmit(connection, entry)
    }
    if (this.queued.length <= this.limits.queued) {
      this.overflowAt = Math.min(this.limits.queued, this.limits.kept)
    }
    if (this.queuedBytes <= this.limits.queuedBytes) {
      this.overflowBytesAt = Math.min(this.limits.queuedBytes, this.limits.keptBytes)
    }
  }

  private patchDelay(): number {
    if (this.paceMs > 0) return this.lastPatches + this.paceMs - this.now()
    if (!this.shown || this.queuedBytes > OFFSCREEN_TEXT_BYTES) return 0
    const wait = this.queued[0]!.enqueuedAt + OFFSCREEN_TEXT_MS - this.now()
    if (wait <= 0 || wait > OFFSCREEN_TEXT_MS) return 0
    for (const entry of this.queued) {
      const batch = entry.batch
      if (!batch || entry.seq || batch.closed || this.isFront(batch.sessionId)) return 0
      for (const part of batch.parts) {
        if (part.patches.some((patch) => patch.op !== 'entry.appendText')) return 0
      }
    }
    return wait
  }

  /**
   * Takes what goes next out of the queue, when the link has room for it: a lane that is owed its
   * message, then the most urgent. Of those `BEHIND` only the one that had the least may go, so a
   * long message there waits for room and not for all the short ones of the others. While it has
   * news, `list` is none of those.
   */
  private next(): Entry | null {
    const ready = this.ready()
    const news = this.queued.some((entry) => entry.news)
    const isBehind = (lane: Lane) => BEHIND.has(lane) && !(news && lane === 'list')
    const waiting = (news ? NEWS_LANES : LANES).filter((lane) => ready.has(lane))
    const start = (lane: Lane) => Math.max(this.had[lane], this.lastHad)
    const [behind] = waiting.filter(isBehind).sort((a, b) => start(a) - start(b))
    // On a link that is not slow, what is short in the list needs no turn.
    const lanes = waiting.filter(
      (lane) => !isBehind(lane) || lane === behind || (!this.slow && ready.get(lane)!.quick),
    )
    const most = this.window.bytes
    const owed = lanes.filter(
      (lane) => this.owed[lane] >= Math.min(most, firstBytes(ready.get(lane)!)),
    )
    let turn = true
    for (const lane of new Set([...owed, ...lanes])) {
      const first = ready.get(lane)!
      const shares = isBehind(lane)
      const mayPass = turn || (shares && owed.includes(lane))
      const room = this.roomFor(first, lane, mayPass)
      if (room === 0) {
        turn &&= shares
        continue
      }
      if (lane === 'asked') {
        const before = this.queued.slice(0, this.queued.indexOf(first))
        for (const passed of before) passed.passed += first.size
      }
      // A priority summary can pass short list updates without advancing the delta cursor.
      if (
        lane === 'list' &&
        first.news &&
        this.queued
          .slice(0, this.queued.indexOf(first))
          .some((other) => listRevision(other.message) !== null)
      ) {
        first.message = withoutListRevision(first.message)
      }
      const entry = this.take(first, lane, room)
      this.owed[lane] = Math.max(0, this.owed[lane] - entry.size)
      if (shares) {
        const from = start(lane)
        if (lane === behind) this.lastHad = from
        this.had[lane] = from + entry.size
        return entry
      }
      for (const other of lanes) {
        if (other === lane) continue
        const share = isBehind(other) ? SHARE_BEHIND : SHARE_ALIKE
        this.owed[other] = Math.min(most, this.owed[other] + entry.size * share)
      }
      return entry
    }
    return null
  }

  private get slow(): boolean {
    return this.window.bytes < START_WINDOW
  }

  private laneOf(entry: Entry): Lane {
    const { batch } = entry
    if (!batch) return entry.lane
    return batch.awaited || this.isFront(batch.sessionId) ? 'front' : 'rest'
  }

  private isFront(sessionId: string): boolean {
    return !this.front || this.front.has(sessionId)
  }

  /**
   * The first waiting message of each lane that may go before all that came before it:
   * - A state never passes an older one of its key, nor does a list revision pass an earlier one.
   * - A session's patches stay in order, and pass no resync and no answer about the session.
   * - The answers about a session stay in order, those of `AFTER_PATCHES` behind its patches too.
   * - An event passes no answer that came first and may hold an older state, as one about another
   *   session does not, and a stream none at all, as that may be what opens it.
   *
   * A short answer that waits for room lets later ones that need less go first, up to its length.
   */
  private ready(): Map<Lane, Entry> {
    const ready = new Map<Lane, Entry>()
    const seen = new Set<Lane>()
    const keys = new Set<string>()
    const patched = new Set<string>()
    const streams = new Set<number>()
    const terminalEvents = new Set<string>()
    const answered = new Set<string | null>()
    const room = this.roomForShort()
    let resync = false
    for (const entry of this.queued) {
      const { batch, key, sessionId } = entry
      const lane = this.laneOf(entry)
      let held = (key !== null && keys.has(key)) || (entry.resync && seen.has('asked'))
      if (entry.streamId !== null) {
        held ||= streams.has(entry.streamId)
        streams.add(entry.streamId)
      }
      if (batch) {
        held ||= resync || patched.has(batch.sessionId) || answered.has(batch.sessionId)
      } else if (entry.isAnswer && sessionId !== null) {
        held ||= answered.has(sessionId) || (entry.afterPatches && patched.has(sessionId))
      } else if (entry.event && sessionId !== null) {
        held ||= answered.has(sessionId) || answered.has(null)
      } else if (entry.event || BEHIND.has(lane)) {
        held ||= answered.size > 0
      }
      // A terminal's output before the answer to `terminals.attach` is in the answer's replay, which
      // devices tell by the order alone.
      if (entry.terminalAnswer !== null) {
        held ||=
          entry.terminalAnswer === ALL_TERMINALS
            ? terminalEvents.size > 0
            : terminalEvents.has(entry.terminalAnswer)
      }
      // Within these three the next may go when the first is held; the others stay in order.
      const loose = lane === 'asked' || lane === 'long' || lane === 'front'
      if (lane === 'rest') held ||= entry !== this.queued[0]
      const first = ready.get(lane)
      const goes = first
        ? lane === 'asked' && first.size > room && first.passed < first.size
        : loose || !seen.has(lane)
      const urgent =
        lane === 'list' &&
        entry.news &&
        !entry.renewed &&
        first?.quick &&
        !first.news &&
        needsUser(listed(entry).event)
      if ((goes || urgent) && !held) ready.set(lane, entry)
      seen.add(lane)
      if (key !== null) keys.add(key)
      if (batch) patched.add(batch.sessionId)
      if (entry.terminalEvent !== null) terminalEvents.add(entry.terminalEvent)
      if (holdsEvents(entry)) answered.add(sessionId)
      if (entry.resync) resync = true
    }
    return ready
  }

  /**
   * The bytes an entry may put on the link now, at least those of its first part, or 0. The window
   * follows the link: an update once written holds up every answer after it, and a newer one can no
   * longer take its place. Past a full window go signaling, short answers and short updates, each
   * out of a reserve, and whatever has its `turn`, one of its kind at a time: a message longer than
   * the window would wait for good.
   */
  private roomFor(entry: Entry, lane: Lane, turn: boolean): number {
    const { limits, unackedOf } = this
    const size = firstBytes(entry)
    const link = this.window.bytes
    const free = Math.min(limits.inFlightBytes, link) - this.unackedBytes
    if (size <= free) return free
    if (this.unacked.length === 0) return size
    if (lane === 'control') {
      return unackedOf.control + size <= limits.controlPriorityReserveBytes ? size : 0
    }
    if (lane === 'asked' && size <= this.roomForShort()) return size
    // Short updates too, but few of them on a slow link, where an answer would wait for them.
    const reserve = Math.min(limits.highPriorityReserveBytes, link)
    const left = (this.slow ? link / 4 : reserve) - this.unackedQuick
    if (size <= left && isQuick(entry, lane, size, limits.smallMessageBytes)) return left
    const alike = BEHIND.has(lane)
      ? unackedOf.stream + unackedOf.list + unackedOf.rest
      : unackedOf[lane]
    return turn && alike === 0 ? Math.max(size, link / 2) : 0
  }

  /** The bytes a short answer may put on the link now, any number while no other is on its way. */
  private roomForShort(): number {
    const { inFlightBytes, highPriorityReserveBytes } = this.limits
    const link = this.window.bytes
    const { asked } = this.unackedOf
    if (asked === 0) return Infinity
    return Math.max(
      Math.min(inFlightBytes, link) - this.unackedBytes,
      Math.min(highPriorityReserveBytes, link) - asked,
    )
  }

  /**
   * Takes an entry out of the queue, or of a merged batch the first parts that fit in `room`, so it
   * never holds a slow link up for long; the others keep its place.
   */
  private take(entry: Entry, lane: Lane, room: number): Entry {
    const { batch } = entry
    const small = this.limits.smallMessageBytes
    let { message, size } = entry
    let count = batch?.parts.length ?? 1
    if (batch && count > 1) {
      message = messageOf(batch.sessionId, batch.parts, batch.epoch)
      size = Buffer.byteLength(JSON.stringify(message.value))
      if (size > room) {
        // Text that merges takes less than its parts did, and a part as much less as the whole.
        let left = room * (entry.size / size)
        count = Math.max(
          1,
          batch.parts.findIndex((part) => (left -= part.size) < 0),
        )
      }
    }
    if (!batch || count === batch.parts.length) {
      this.queued.splice(this.queued.indexOf(entry), 1)
      this.queuedBytes = Math.max(0, this.queuedBytes - entry.size)
      if (batch) this.lastPatches = this.now()
      else this.queuedOther--
      return Object.assign(entry, { message, size, lane, quick: isQuick(entry, lane, size, small) })
    }
    // Closed, or a session with much to say would keep its place here and all others from theirs.
    batch.closed = true
    const parts = batch.parts.splice(0, count)
    const taken = parts.reduce((sum, part) => sum + part.size, 0)
    entry.size -= taken
    entry.merged -= count
    this.queuedBytes -= taken
    if (batch.parts.length === 1) {
      entry.message = messageOf(batch.sessionId, batch.parts, batch.epoch)
    }
    message = messageOf(batch.sessionId, parts, batch.epoch)
    size = Buffer.byteLength(JSON.stringify(message.value))
    const quick = isQuick(entry, lane, size, small)
    return { ...entry, batch: { ...batch, parts }, message, size, lane, quick, merged: count }
  }

  private transmit(connection: OutboxConnection, entry: Entry): void {
    const sendStartedAt = this.now()
    const bytes = entry.size
    entry.departure = {
      all: this.window.departed(bytes, sendStartedAt),
      streams: this.streamWindow.departed(entry.stream ? bytes : 0, sendStartedAt),
    }
    this.writingBytes += bytes
    // A channel fails only as its connection ends, and the entry waits for the next one.
    connection.channel.send(entry.message).then(
      () => {
        this.writingBytes = Math.max(0, this.writingBytes - bytes)
        if (!entry.recorded && entry.trace) {
          entry.recorded = true
          this.options.onWritten?.({
            trace: entry.trace,
            enqueuedAt: entry.enqueuedAt,
            sendStartedAt,
            writtenAt: this.now(),
            queuedBytes: entry.queuedBytes,
            bytes,
            merged: entry.merged,
          })
        }
      },
      () => {
        this.writingBytes = Math.max(0, this.writingBytes - bytes)
      },
    )
  }

  private schedulePace(due: number): void {
    if (this.paceTimer) return
    this.paceTimer = setTimeout(() => {
      this.paceTimer = null
      this.pump()
    }, due)
  }

  private stopPace(): void {
    if (this.paceTimer) clearTimeout(this.paceTimer)
    this.paceTimer = null
  }

  private flushed(): void {
    const flushes = [...this.flushes]
    this.flushes.clear()
    for (const resolve of flushes) resolve()
  }

  private wake(): void {
    const drains = [...this.drains]
    this.drains.clear()
    for (const resolve of drains) resolve()
  }
}

function perLane(): Record<Lane, number> {
  return { control: 0, asked: 0, long: 0, front: 0, stream: 0, list: 0, rest: 0 }
}

function streamIdOf(message: ChannelMessage): number | null {
  if (message.kind === 'bytes') return message.stream
  const value = message.value
  if (typeof value !== 'object' || value === null) return null
  const { type, stream } = value as { type?: unknown; stream?: unknown }
  if (
    (type === 'response.stream' || type === 'stream.end' || type === 'stream.cancel') &&
    typeof stream === 'number'
  ) {
    return stream
  }
  return null
}

/** Interactive session-read methods whose responses stay ahead of bulk transfers like `files.list`. */
const INTERACTIVE_SESSION_READ_METHODS: ReadonlySet<string> = new Set([
  'sessions.open',
  'sessions.snapshot',
  'sessions.page',
  'sessions.pageWindow',
  'sessions.entry',
])

function entryOf(
  message: ChannelMessage,
  size: number,
  trace: OutboxTrace | null,
  enqueuedAt: number,
  queuedBytes: number,
  smallMessageBytes: number,
  batch: Batch | null,
  priorityStreams: Set<number>,
): Entry {
  const value = message.kind === 'json' ? message.value : null
  const { type } = (value ?? {}) as { type?: unknown }
  const sessionId =
    batch?.sessionId ??
    (trace?.kind === 'control' ? null : trace?.sessionId) ??
    eventSessionId(value)
  const method = trace?.kind === 'answer' ? trace.method : null
  const streamId = streamIdOf(message)
  const reading = method !== null && INTERACTIVE_SESSION_READ_METHODS.has(method)
  if (type === 'response.stream' && reading && streamId !== null) priorityStreams.add(streamId)
  let lane = laneFor(message, size, method, smallMessageBytes)
  if (lane === 'stream' && (reading || (streamId !== null && priorityStreams.has(streamId)))) {
    lane = 'long'
  }
  if ((type === 'stream.end' || type === 'stream.cancel') && streamId !== null) {
    priorityStreams.delete(streamId)
  }
  const { event } = (value ?? {}) as { event?: unknown }
  const isAnswer = ANSWER_TYPES.has(type)
  return {
    message,
    size,
    stream: message.kind === 'bytes',
    lane,
    quick: lane === 'list' && isPressing(event, size, smallMessageBytes),
    news: false,
    streamId,
    sessionId,
    isAnswer,
    afterPatches: method !== null && AFTER_PATCHES.has(method),
    passed: 0,
    event: type === 'event' && batch === null,
    terminalEvent: terminalOfEvent(value),
    terminalAnswer: isAnswer ? terminalOfAnswer(value, trace) : null,
    seq: 0,
    batch,
    key: stateKey(value),
    resync: false,
    trace,
    enqueuedAt,
    queuedBytes,
    merged: 1,
    recorded: false,
    departure: null,
  }
}

/** Connection signaling shares one FIFO and a dedicated byte reserve. */
export const CONTROL_SIGNAL_TYPES: ReadonlySet<string> = new Set([
  'p2p.answer',
  'p2p.candidate',
  'p2p.close',
  'rd.prepared',
  'computer.live.status',
])

/** 通道控制类高优消息类型。 */
const HIGH_CONTROL_TYPES: ReadonlySet<string> = new Set([
  'resync',
  'relay',
  'addresses',
  'terminal',
  'renamed',
  'host.renamed',
  'notifications.withdrawn',
])

const ANSWER_TYPES: ReadonlySet<unknown> = new Set(['response', 'response.stream', 'error'])

/** Where a message waits, unless it is a session's patches. */
function laneFor(
  message: ChannelMessage,
  size: number,
  method: string | null,
  smallMessageBytes: number,
): Lane {
  if (message.kind === 'bytes') return 'stream'
  const { type, event } = (message.value ?? {}) as { type?: unknown; event?: unknown }
  if (typeof type !== 'string') return 'rest'
  if (CONTROL_SIGNAL_TYPES.has(type)) return 'control'
  if (HIGH_CONTROL_TYPES.has(type)) return 'asked'
  if (type === 'stream.end' || type === 'stream.cancel') return 'stream'
  if (ANSWER_TYPES.has(type)) {
    if (size <= smallMessageBytes) return 'asked'
    if (method === null || IN_PLACE.has(method)) return 'rest'
    return size <= BULK_MESSAGE_BYTES ? 'long' : 'stream'
  }
  if (type !== 'event') return 'rest'
  const { type: kind, rev } = (event ?? {}) as { type?: unknown; rev?: unknown }
  if (kind === 'workflows.suggestion') return 'asked'
  if (kind !== 'session.summary' && kind !== 'session.removed') return 'rest'
  if (typeof rev === 'number') return 'list'
  // A New session page's summary has no `rev` and moves no delta cursor, so nothing waits for it.
  return isPressing(event, size, smallMessageBytes) ? 'asked' : 'rest'
}

function isQuick(entry: Entry, lane: Lane, size: number, smallMessageBytes: number): boolean {
  return lane === 'front' ? size <= smallMessageBytes : entry.quick
}

/** Whether the events that come after an entry stay behind it: an answer may say what was before. */
function holdsEvents({ isAnswer, sessionId, lane }: Entry): boolean {
  return isAnswer && (sessionId === null ? !BEHIND.has(lane) : lane !== 'rest')
}

/** What an entry of `list` says. */
function listed({ message }: Entry): { event: { rev: number } } {
  return (message as { value: unknown }).value as { event: { rev: number } }
}

/** How long the least of an entry is that may go: a merged batch goes in parts on a slow link. */
function firstBytes({ batch, size }: Entry): number {
  return batch && batch.parts.length > 1 ? batch.parts[0]!.size : size
}

/** Whether an event of the session list is short, or tells of something the user has to allow. */
function isPressing(event: unknown, size: number, smallMessageBytes: number): boolean {
  if (size <= smallMessageBytes) return true
  return (event as { type?: unknown }).type === 'session.removed' || needsUser(event)
}

/** Whether an event of the session list tells of something the user has to allow. */
function needsUser(event: unknown): boolean {
  const { summary } = event as {
    summary?: { permissionCount?: unknown; attention?: unknown } | null
  }
  const count = summary?.permissionCount
  return (typeof count === 'number' && count > 0) || summary?.attention === 'permission'
}

/** Whether an event carries a session's whole state, listed or in a side chat. */
const isSummaryEvent = (event: Record<string, unknown>): boolean =>
  event.type === 'session.summary' || event.type === 'session.side'

/** 提取事件体中绑定的会话 ID（供未显式传入 trace 时兜底保持同会话顺序）。 */
function eventSessionId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const { type, event } = value as { type?: unknown; event?: unknown }
  if (type !== 'event' || typeof event !== 'object' || event === null) return null
  const ev = event as Record<string, unknown>
  if (typeof ev.sessionId === 'string') return ev.sessionId
  if (
    isSummaryEvent(ev) &&
    typeof ev.summary === 'object' &&
    ev.summary !== null &&
    typeof (ev.summary as { id?: unknown }).id === 'string'
  ) {
    return (ev.summary as { id: string }).id
  }
  return null
}

/** The session list revision an event brings the device to, or null when it carries none. */
function listRevision(message: ChannelMessage): number | null {
  if (message.kind !== 'json') return null
  const { type, event } = (message.value ?? {}) as { type?: unknown; event?: unknown }
  if (type !== 'event' || typeof event !== 'object' || event === null) return null
  const { type: kind, rev } = event as { type?: unknown; rev?: unknown }
  if (kind !== 'session.summary' && kind !== 'session.removed') return null
  return typeof rev === 'number' ? rev : null
}

/**
 * The event without its list revision. One sent ahead of earlier changes must not say the device
 * has the list up to it: should the connection end before those arrive, the device would ask only
 * for what came after them.
 */
function withoutListRevision(message: ChannelMessage): ChannelMessage {
  if (listRevision(message) === null) return message
  const value = (message as Extract<ChannelMessage, { kind: 'json' }>).value as {
    event: Record<string, unknown>
  }
  const event = { ...value.event }
  delete event.rev
  return { kind: 'json', value: { ...value, event } }
}

/** The terminal a `terminal.*` event is about. */
function terminalOfEvent(value: unknown): string | null {
  const event = (value as { type?: unknown; event?: unknown } | null)?.event as
    { type?: unknown; id?: unknown; info?: { id?: unknown } } | null | undefined
  if (typeof event?.type !== 'string' || !event.type.startsWith('terminal.')) return null
  const id = event.id ?? event.info?.id
  return typeof id === 'string' ? id : null
}

/** The terminal an answer is about: the one its request named, or the one it made. */
function terminalOfAnswer(
  value: unknown,
  trace: OutboxTrace | null,
): string | typeof ALL_TERMINALS | null {
  if (trace?.kind !== 'answer' || !trace.method.startsWith('terminals.')) return null
  const made = (value as { result?: { id?: unknown } | null }).result?.id
  return trace.terminalId ?? (typeof made === 'string' ? made : ALL_TERMINALS)
}

/** The message of batches that go as one, which says the first seq it covers. */
function messageOf(
  sessionId: string,
  parts: Part[],
  epoch?: string,
): { kind: 'json'; value: unknown } {
  const patches = coalescePatches(parts.flatMap((part) => part.patches))
  const batch = {
    sessionId,
    seq: parts.at(-1)!.seq,
    from: parts[0]!.from,
    ...(epoch === undefined ? {} : { epoch }),
    patches,
  }
  return { kind: 'json', value: { type: 'event', event: { type: 'session.patches', batch } } }
}

/** The batch of a `session.patches` event, copied so merging leaves the message as it was. */
function batchOf(value: unknown): Batch | null {
  if (typeof value !== 'object' || value === null) return null
  const { type, event } = value as { type?: unknown; event?: unknown }
  if (type !== 'event' || typeof event !== 'object' || event === null) return null
  const { type: kind, batch } = event as { type?: unknown; batch?: unknown }
  if (kind !== 'session.patches' || typeof batch !== 'object' || batch === null) return null
  const { sessionId, seq, from, epoch, patches } = batch as Record<string, unknown>
  if (typeof sessionId !== 'string' || typeof seq !== 'number' || !Number.isSafeInteger(seq))
    return null
  if (from !== undefined && (typeof from !== 'number' || !Number.isSafeInteger(from) || from > seq))
    return null
  if (!Array.isArray(patches)) return null
  const part = { from: from ?? seq, seq, patches: [...(patches as Patch[])], size: 0 }
  return {
    sessionId,
    ...(typeof epoch === 'string' ? { epoch } : {}),
    parts: [part],
    closed: false,
    awaited: false,
  }
}

/**
 * Events whose newest one says all their kind does, of the agent host's and the host's own. Not
 * these, which clients compare with the one before: `host.load` adds to a graph, `host.shortage`
 * ends a dismissal once there is room, `bot.request` tells the user of work that just ended, and an
 * error in `migration.progress` does not name its step. Nor a `providers.changed` with `moved`,
 * which later ones do not repeat.
 */
const WHOLE_STATES: ReadonlySet<string> = new Set([
  'projects.changed',
  'projects.folderChangeChanged',
  'environment.changed',
  'proxy.healthChanged',
  'git.tools',
  'star.changed',
  'letter.changed', // yuyu: ours
  'usage.changed',
  'usage.status',
  'usage.externalQuotasChanged',
  'idleRelease.changed',
  'idleArchive.changed', // yuyu: ours
  'providers.changed',
  'protocolBridge.changed',
  'ssh.leases',
  'ssh.forwards',
  'market.discoveryChanged',
  'market.skillTerminalChanged',
  'market.keysChanged',
  'plugins.changed',
  'artifacts.changed',
  'artifacts.consentsChanged',
  'memory.changed',
  'cards.changed',
  'workflows.changed',
  'bot.personalChanged',
  'bot.orderChanged',
  'bot.channelsChanged',
  'bot.targetsChanged',
  'settings.changed',
  'remote.changed',
  'sharing.changed',
  'updates.changed',
  'diagnostics.changed',
  'themes.changed',
  'sshVault.changed',
  'forwards.changed',
  'inbox.changed',
  'sync.changed',
])

/** The channel's own messages whose newest one says all their kind does. */
const CHANNEL_STATES: ReadonlySet<string> = new Set([
  'addresses',
  'terminal',
  'renamed',
  'host.renamed',
])

function idKey(kind: string, id: unknown): string | null {
  return typeof id === 'string' ? `${kind}:${id}` : null
}

/** The state key of the Bot whose work a message tells of. */
function botOfWork(value: unknown): string | null {
  const { event } = (value ?? {}) as { event?: { type?: unknown; request?: { botId?: unknown } } }
  return event?.type === 'bot.request' ? idKey('bot', event.request?.botId) : null
}

/** What a message says the whole of, when the newest one makes the ones before it worthless. */
export function stateKey(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const { type, event } = value as { type?: unknown; event?: unknown }
  if (typeof type === 'string' && CHANNEL_STATES.has(type)) return type
  if (type !== 'event' || typeof event !== 'object' || event === null) return null
  const fields = event as Record<string, unknown>
  const of = (key: string): Record<string, unknown> =>
    (typeof fields[key] === 'object' && fields[key] !== null ? fields[key] : {}) as Record<
      string,
      unknown
    >
  const kind = fields.type
  if (kind === 'providers.changed' && fields.moved) return null
  switch (kind) {
    case 'attention': {
      const { kind: alert, recovered } = of('attention')
      if (alert !== 'subscription-expiry') return null
      // Later snapshots do not repeat one-time recovery records.
      return Array.isArray(recovered) && recovered.length > 0 ? null : alert
    }
    case 'session.summary':
    case 'session.side':
      return idKey('session', of('summary').id)
    case 'session.removed':
      return idKey('session', fields.sessionId)
    case 'session.returned':
      return fields.sessionId === null ? 'returned' : idKey('returned', fields.sessionId)
    case 'session.returnedCleared':
      return idKey('returnedCleared', fields.sessionId)
    case 'session.viewers':
      return idKey('viewers', fields.sessionId)
    case 'browser.tabs':
      return idKey('browser.tabs', fields.sessionId)
    case 'browser.selectTab':
      return idKey('browser.selectTab', fields.sessionId)
    case 'agent.status':
      return idKey('agent', of('status').id)
    case 'agent.removed':
      return idKey('agent', fields.agentId)
    case 'agent.options':
      return idKey('agent.options', of('options').agentId)
    case 'agentProviders.changed':
      return idKey('agentProviders', fields.agentId)
    case 'git.changed':
      return idKey('git', of('status').projectPath)
    case 'git.pr':
      return idKey('git.pr', fields.projectPath)
    case 'git.reference':
      return idKey('git.reference', fields.url)
    case 'files.changed':
      return idKey('files', fields.projectPath)
    case 'artifacts.version':
    case 'artifacts.seen':
    case 'artifacts.writing':
    case 'artifacts.activity':
    case 'artifacts.comments':
      return idKey(kind, fields.id)
    case 'routine.changed':
      return idKey('routine', of('routine').id)
    case 'routine.removed':
      return idKey('routine', fields.routineId)
    case 'routine.run':
      return idKey('routine.run', of('run').id)
    case 'bot.changed':
      return idKey('bot', of('bot').id)
    case 'bot.removed':
      return idKey('bot', fields.botId)
    case 'bot.memoryProposals':
      return idKey(kind, fields.botId)
    case 'market.mcpCheckChanged':
    case 'market.mcpToolsChanged':
      return idKey(kind, fields.serverId)
    case 'autofix.changed':
      return idKey('autofix', of('watch').prUrl)
    case 'projects.deepScanProgress':
      return idKey('deepScan', of('progress').scanId)
    case 'task.changed':
      return idKey('task', of('task').id)
    case 'task.removed':
      return idKey('task', fields.taskId)
    case 'workflows.suggestion':
      return idKey('workflows.suggestion', of('suggestion').id)
    case 'agentInbox.changed': {
      const itemId = of('item').id
      if (typeof itemId === 'string') return idKey('agentInbox', itemId)
      if (typeof fields.removedId === 'string') return idKey('agentInbox', fields.removedId)
      if (Array.isArray(fields.muted)) return 'agentInbox:muted'
      return null
    }
    case 'reminder.changed':
      return idKey('reminder', of('reminder').id ?? fields.removedId)
    default:
      return typeof kind === 'string' && WHOLE_STATES.has(kind) ? kind : null
  }
}
