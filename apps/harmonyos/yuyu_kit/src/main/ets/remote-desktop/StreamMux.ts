import { MAX_CHANNEL_BYTES } from '../protocol/Channel';
import type { ChannelMessage } from '../protocol/Channel';
import type { CancelSignal } from '../transport/Transport';
import {
  DEFAULT_STREAM_WINDOW_BYTES, LANE_CREDIT_THRESHOLD, MAX_LANE_STREAMS, MAX_STREAM_WINDOW_BYTES,
  LaneRequestError, isLaneStreamId, isValidLaneWindow, laneOpenId, parseDataLaneMessage, parseLaneError,
} from './DataLane';
import type { DataLaneControlMessage, LaneError, LaneOpen, LaneTarget } from './DataLane';

export interface StreamMuxTransport {
  send(frame: ChannelMessage, current?: () => boolean): Promise<void>;
}

// A guarded write is one protocol frame. Its owner must retire the stream if
// cancellation leaves a prefix on the wire.
export interface StreamFrameGuard {
  current(): boolean;
  partial(): void;
  committing?(): void;
}

export interface StreamMuxOptions {
  role: 'initiator' | 'responder';
  transport: StreamMuxTransport;
  onActiveCountChange?: (count: number) => void;
  onError?: (error: Error) => void;
  // Incoming streams are refused unless explicitly accepted in this callback.
  onIncoming?: (request: MuxIncomingRequest) => void;
}

export interface MuxIncomingRequest {
  open: LaneOpen;
  accept: (initWindow?: number) => MuxStream;
  reject: (error?: LaneError) => void;
}

export interface OpenStreamOptions {
  initWindow?: number;
  timeoutMs?: number;
  meta?: Record<string, unknown>;
  signal?: CancelSignal;
}

export interface MuxStream {
  readonly id: number;
  readonly target: LaneTarget;
  readonly meta?: Record<string, unknown>;
  readonly sendCredit: number;
  readonly receiveWindow: number;
  readonly localEnded: boolean;
  readonly remoteEnded: boolean;
  readonly closed: boolean;
  readonly done: Promise<void>;
  write(data: Uint8Array, guard?: StreamFrameGuard): Promise<void>;
  end(): Promise<void>;
  cancel(error?: LaneError): Promise<void>;
  consume(bytes: number): void;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onEnd(listener: () => void): () => void;
  onClose(listener: (error?: Error) => void): () => void;
}

interface PendingOpen {
  open: LaneOpen;
  timer: ReturnType<typeof setTimeout>;
  unsubscribe?: () => void;
  resolve: (stream: MuxStream) => void;
  reject: (error: Error) => void;
}

interface PendingWrite {
  data?: Uint8Array;
  offset: number;
  guard?: StreamFrameGuard;
  resolve: () => void;
  reject: (error: Error) => void;
}

const DEFAULT_OPEN_TIMEOUT_MS = 15_000;
const MAX_QUEUED_WRITES = 256;
const MAX_QUEUED_BYTES = 8 * 1024 * 1024;

class LaneStream implements MuxStream {
  readonly id: number;
  readonly target: LaneTarget;
  readonly meta?: Record<string, unknown>;
  readonly receiveWindow: number;
  readonly done: Promise<void>;
  private resolveDone: () => void = () => {};
  private readonly send: (message: ChannelMessage, current?: () => boolean) => Promise<void>;
  private readonly remove: () => void;
  private credit: number;
  private inFlight = 0;
  private consumed = 0;
  private readonly writes: PendingWrite[] = [];
  private queuedBytes = 0;
  private sending = false;
  private ending?: Promise<void>;
  private sentEnd = false;
  private receivedEnd = false;
  private finished = false;
  private failure?: Error;
  private dataListener?: (data: Uint8Array) => void;
  private readonly endListeners = new Set<() => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  private earlyBytes?: Uint8Array;
  private earlyLength = 0;

  constructor(open: LaneOpen, sendCredit: number, receiveWindow: number,
    send: (message: ChannelMessage, current?: () => boolean) => Promise<void>, remove: () => void) {
    this.id = open.stream;
    this.target = open.target;
    this.meta = open.meta;
    this.credit = sendCredit;
    this.receiveWindow = receiveWindow;
    this.send = send;
    this.remove = remove;
    this.done = new Promise<void>((resolve) => { this.resolveDone = resolve; });
  }

  get sendCredit(): number { return this.credit; }
  get localEnded(): boolean { return this.sentEnd; }
  get remoteEnded(): boolean { return this.receivedEnd; }
  get closed(): boolean { return this.finished; }

  write(data: Uint8Array, guard?: StreamFrameGuard): Promise<void> {
    if (this.finished || this.ending) return Promise.reject(this.failure ?? new Error('Stream is not writable'));
    if (data.length === 0) return Promise.resolve();
    if (this.writes.length >= MAX_QUEUED_WRITES || this.queuedBytes + data.length > MAX_QUEUED_BYTES) {
      return Promise.reject(new LaneRequestError({ code: 'busy', message: 'Stream write queue is full' }));
    }
    this.queuedBytes += data.length;
    return new Promise<void>((resolve, reject) => {
      this.writes.push({ data, guard, offset: 0, resolve, reject });
      void this.drain();
    });
  }

  end(): Promise<void> {
    if (this.ending) return this.ending;
    if (this.finished) return Promise.resolve();
    this.ending = new Promise<void>((resolve, reject) => {
      this.writes.push({ offset: 0, resolve, reject });
    });
    void this.drain();
    return this.ending;
  }

  // Reserve credit before sending. An in-memory peer can reply during send().
  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (!this.finished && this.writes.length > 0) {
        const next = this.writes[0];
        if (next.data === undefined) {
          await this.send({ kind: 'json', value: { type: 'stream.end', stream: this.id } });
          this.sentEnd = true;
        } else {
          const guard = next.guard;
          const remaining = next.data.length - next.offset;
          let skipped = false;
          const dequeue = (): boolean => {
            if (this.finished || (guard && !guard.current())) skipped = true;
            if (!skipped) guard?.committing?.();
            return !skipped;
          };
          if (guard && !guard.current()) skipped = true;
          if (!skipped) {
            if (this.credit === 0 || (guard && this.credit < remaining)) break;
            const n = Math.min(this.credit, MAX_CHANNEL_BYTES, remaining);
            this.credit -= n;
            const data = next.data.subarray(next.offset, next.offset + n);
            await this.send({ kind: 'bytes', stream: this.id, data }, guard ? dequeue : undefined);
            if (this.finished) return;
            if (skipped) this.credit += n;
            else {
              next.offset += n;
              if (next.offset < next.data.length) continue;
            }
          }
          if (skipped && next.offset > 0) {
            guard?.partial();
            if (!this.finished) void this.cancel();
            return;
          }
          this.queuedBytes -= next.data.length;
        }
        if (this.finished) return;
        this.writes.shift();
        next.resolve();
        if (this.sentEnd && this.receivedEnd) this.finish();
      }
    } finally {
      this.sending = false;
    }
  }

  async cancel(error?: LaneError): Promise<void> {
    if (this.finished) return;
    const reason = error ? parseLaneError(error) : null;
    this.finish(reason ? new LaneRequestError(reason) : new Error('Stream cancelled'));
    // Releasing the local stream must not wait on a stalled transport.
    void this.send({ kind: 'json', value: { type: 'stream.cancel', stream: this.id, error: reason ?? undefined } });
  }

  addCredit(bytes: number): void {
    if (this.credit + bytes > MAX_STREAM_WINDOW_BYTES) {
      void this.cancel({ code: 'invalid_params', message: 'Stream credit exceeds the maximum window' });
      return;
    }
    this.credit += bytes;
    void this.drain();
  }

  receiveBytes(data: Uint8Array): void {
    if (this.receivedEnd || data.length > MAX_CHANNEL_BYTES || this.inFlight + data.length > this.receiveWindow) {
      void this.cancel({ code: 'invalid_params', message: 'Unexpected stream data or receive window exceeded' });
      return;
    }
    if (data.length === 0) return;
    this.inFlight += data.length;
    if (this.dataListener) {
      this.dataListener(data);
    } else {
      // The peer may start writing immediately after lane.ack. A single buffer bounds
      // the storage even when the peer fragments the window into one-byte writes.
      const needed = this.earlyLength + data.length;
      if (!this.earlyBytes || this.earlyBytes.length < needed) {
        const capacity = Math.max(needed, this.earlyLength * 2);
        const buffer = new Uint8Array(Math.min(this.receiveWindow, capacity));
        if (this.earlyBytes) buffer.set(this.earlyBytes);
        this.earlyBytes = buffer;
      }
      this.earlyBytes.set(data, this.earlyLength);
      this.earlyLength += data.length;
    }
  }

  consume(bytes: number): void {
    if (this.finished || this.receivedEnd || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    this.consumed = Math.min(this.consumed + bytes, this.inFlight - this.earlyLength);
    if (this.consumed < Math.max(1, Math.floor(this.receiveWindow * LANE_CREDIT_THRESHOLD))) return;
    const addBytes = this.consumed;
    this.consumed = 0;
    this.inFlight -= addBytes;
    void this.send({ kind: 'json', value: { type: 'lane.credit', stream: this.id, addBytes } });
  }

  onData(listener: (data: Uint8Array) => void): () => void {
    if (this.dataListener) throw new Error('Stream already has a reader');
    if (this.finished) return () => {};
    this.dataListener = listener;
    if (this.earlyBytes) {
      const bytes = this.earlyBytes.subarray(0, this.earlyLength);
      this.earlyBytes = undefined;
      this.earlyLength = 0;
      listener(bytes);
    }
    return () => { if (this.dataListener === listener) this.dataListener = undefined; };
  }

  onEnd(listener: () => void): () => void {
    if (this.receivedEnd) listener();
    else if (!this.finished) this.endListeners.add(listener);
    return () => { this.endListeners.delete(listener); };
  }

  onClose(listener: (error?: Error) => void): () => void {
    if (this.finished) listener(this.failure);
    else this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  receiveEnd(): void {
    if (this.receivedEnd) return;
    this.receivedEnd = true;
    for (const listener of this.endListeners) listener();
    this.endListeners.clear();
    if (this.sentEnd) this.finish();
  }

  finish(error?: Error): void {
    if (this.finished) return;
    this.finished = true;
    this.failure = error;
    this.earlyBytes = undefined;
    this.dataListener = undefined;
    this.endListeners.clear();
    for (const job of this.writes) job.reject(error ?? new Error('Stream closed'));
    this.writes.length = 0;
    this.resolveDone();
    this.remove();
    for (const listener of this.closeListeners) {
      try {
        listener(error);
      } catch {
        // A reader cannot prevent cleanup of the other streams on the lane.
      }
    }
    this.closeListeners.clear();
  }
}

export class StreamMux {
  private readonly options: StreamMuxOptions;
  private readonly streams = new Map<number, LaneStream>();
  private readonly pending = new Map<number, PendingOpen>();
  private nextId: number;
  private stopped = false;

  constructor(options: StreamMuxOptions) {
    this.options = options;
    this.nextId = options.role === 'initiator' ? 1 : 2;
  }

  get activeCount(): number { return this.pending.size + this.streams.size; }
  get closed(): boolean { return this.stopped; }

  async openStream(target: LaneTarget, options: OpenStreamOptions = {}): Promise<MuxStream> {
    if (this.stopped) throw new Error('Data lane closed');
    if (options.signal?.aborted) throw new Error('Stream open cancelled');
    if (this.activeCount >= MAX_LANE_STREAMS) {
      throw new LaneRequestError({ code: 'busy', message: 'Too many active streams' });
    }
    const id = this.nextId;
    const open = parseDataLaneMessage({
      type: 'lane.open', stream: id, target, initWindow: options.initWindow ?? DEFAULT_STREAM_WINDOW_BYTES,
      meta: options.meta,
    });
    const timeout = options.timeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
    if (open?.type !== 'lane.open' || !Number.isInteger(timeout) || timeout <= 0 || timeout > 0x7fffffff) {
      throw new LaneRequestError({ code: 'invalid_params', message: 'Invalid stream parameters' });
    }
    this.nextId += 2;
    return new Promise<MuxStream>((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = { code: 'timeout', message: 'Timed out waiting for lane.ack' };
        this.rejectOpen(id, new LaneRequestError(error));
        this.control({ type: 'stream.cancel', stream: id, error });
      }, timeout);
      const pending: PendingOpen = { open, timer, resolve, reject };
      this.pending.set(id, pending);
      pending.unsubscribe = options.signal?.onCancel(() => {
        if (!this.pending.has(id)) return;
        this.rejectOpen(id, new Error('Stream open cancelled'));
        this.control({ type: 'stream.cancel', stream: id });
      });
      this.notifyCount();
      if (this.pending.has(id)) this.control(open);
    });
  }

  receive(frame: ChannelMessage): void {
    if (this.stopped) return;
    if (frame.kind === 'bytes') {
      this.streams.get(frame.stream)?.receiveBytes(frame.data);
      return;
    }
    const message = parseDataLaneMessage(frame.value);
    if (!message) {
      const id = laneOpenId(frame.value);
      if (id !== undefined && this.validIncoming(id)) {
        this.rejectIncoming(id, { code: 'unsupported', message: 'Unsupported lane.open parameters' });
      }
      return;
    }
    const id = message.stream;
    switch (message.type) {
      case 'lane.open':
        this.incoming(message);
        break;
      case 'lane.ack': {
        const pending = this.pending.get(id);
        if (!pending) return;
        if (message.ok === false) {
          this.rejectOpen(id, new LaneRequestError(message.error ?? { code: 'unavailable', message: 'Stream rejected' }));
          return;
        }
        this.clearPending(pending);
        pending.resolve(this.activate(pending.open, message.initWindow, pending.open.initWindow));
        break;
      }
      case 'lane.credit':
        this.streams.get(id)?.addCredit(message.addBytes);
        break;
      case 'stream.end':
        this.streams.get(id)?.receiveEnd();
        break;
      case 'stream.cancel': {
        const error = message.error ? new LaneRequestError(message.error) : new Error('Peer cancelled stream');
        this.rejectOpen(id, error);
        this.streams.get(id)?.finish(error);
        break;
      }
    }
  }

  close(error: Error = new Error('Data lane closed')): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const id of this.pending.keys()) this.rejectOpen(id, error);
    for (const stream of this.streams.values()) stream.finish(error);
  }

  private async send(frame: ChannelMessage, current?: () => boolean): Promise<void> {
    if (this.stopped) return;
    let skipped = false;
    try {
      if (!current) await this.options.transport.send(frame);
      else await this.options.transport.send(frame, (): boolean => {
        skipped = !current();
        return !skipped;
      });
    } catch (cause) {
      if (this.stopped || skipped) return;
      const error = cause instanceof Error ? cause : new Error('Data lane transport failed');
      this.close(error);
      this.options.onError?.(error);
    }
  }

  private control(message: DataLaneControlMessage): void {
    void this.send({ kind: 'json', value: message });
  }

  private activate(open: LaneOpen, sendCredit: number, receiveWindow: number): LaneStream {
    const stream = new LaneStream(open, sendCredit, receiveWindow, (frame, current) => this.send(frame, current), () => {
      this.streams.delete(open.stream);
      this.notifyCount();
    });
    this.streams.set(open.stream, stream);
    return stream;
  }

  private clearPending(pending: PendingOpen): void {
    this.pending.delete(pending.open.stream);
    clearTimeout(pending.timer);
    pending.unsubscribe?.();
  }

  private rejectOpen(id: number, error: Error): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.clearPending(pending);
    pending.reject(error);
    this.notifyCount();
  }

  private notifyCount(): void {
    this.options.onActiveCountChange?.(this.activeCount);
  }

  private validIncoming(id: number): boolean {
    return isLaneStreamId(id) && id % 2 !== this.nextId % 2 && !this.streams.has(id);
  }

  private rejectIncoming(stream: number, error?: LaneError): void {
    this.control({ type: 'lane.ack', stream, ok: false, error });
  }

  private incoming(open: LaneOpen): void {
    const id = open.stream;
    if (!this.validIncoming(id)) {
      this.rejectIncoming(id, { code: 'invalid_params', message: 'Invalid stream ID' });
      return;
    }
    if (this.activeCount >= MAX_LANE_STREAMS) {
      this.rejectIncoming(id, { code: 'busy', message: 'Too many active streams' });
      return;
    }
    let settled = false;
    const reject = (error?: LaneError): void => {
      if (settled) return;
      settled = true;
      this.rejectIncoming(id, parseLaneError(error) ?? { code: 'forbidden', message: 'Stream rejected' });
    };
    const accept = (window: number = DEFAULT_STREAM_WINDOW_BYTES): MuxStream => {
      if (settled || this.stopped || !isValidLaneWindow(window)) throw new Error('Cannot accept stream');
      settled = true;
      const stream = this.activate(open, open.initWindow, window);
      this.notifyCount();
      this.control({ type: 'lane.ack', stream: id, ok: true, initWindow: window });
      return stream;
    };
    try {
      this.options.onIncoming?.({ open, accept, reject });
    } finally {
      reject();
    }
  }
}
