import { CancelController } from '../transport/Transport';
import { MAX_CHANNEL_BYTES } from './Channel';
import type { ChannelMessage, ChannelSendCheck, EncryptedChannel } from './Channel';
import type { PathPings } from './PathTimes';
import { UploadPace } from './RelayPace';
import type { PaceClock, RelayPace } from './RelayPace';

const MAX_ACTIVE = 6;
const REPLY_HOLD_MS = 30000;

export interface UploadGate {
  current: () => boolean;
  paused: () => boolean;
  watch: (wake: () => void) => () => void;
}

export interface UploadRequest {
  id: number;
  draft: boolean;
  message: object;
  submitId?: () => number;
}

interface HostUpload {
  request: number;
  cut: CancelController;
  refused?: boolean;
  stage?: 'open' | 'submitted';
  timer?: ReturnType<typeof setTimeout>;
  wake?: () => void;
}

export class HostUploadError extends Error {}

interface Probe {
  path: PathPings | null | undefined;
  pace: RelayPace | null;
}

// One FIFO per socket, including its time on standby. Padded trials have a separate FIFO.
export class ConnectionPings {
  private readonly pending: Probe[] = [];

  sent(path: PathPings | null | undefined, uploads: HostUploads): void {
    if (uploads.paced && uploads.sending) path?.hold();
    this.pending.push({ path, pace: uploads.pace?.pinged() ?? null });
  }

  answered(path: PathPings | null): boolean {
    const probe = this.pending.shift();
    // Preserve the path handler for unsolicited plain pongs.
    if (!probe) return true;
    probe.pace?.answered();
    return probe.path === path;
  }
}

// HostLink keeps the waiting requests in its existing queue. Only opened streams
// occupy slots here, including the time the host needs to read a finished file.
export class HostUploads {
  private readonly streams = new Map<number, HostUpload>();
  private readonly ready: () => void;
  private readonly discard: (stream: number) => Promise<void>;
  private readonly failure: () => Error | null;
  private held = false;
  private blocked = false;
  pace: UploadPace | null = null;
  sending = 0;

  constructor(ready: () => void, discard: (stream: number) => Promise<void>, failure: () => Error | null) {
    this.ready = ready;
    this.discard = discard;
    this.failure = failure;
  }

  get paced(): boolean { return this.pace !== null; }

  canStart(): boolean {
    // A paused share may still have its open in the channel. The host rejects
    // stream IDs below the last one it saw, even when the uploads are unrelated.
    let opening = false;
    for (const pending of this.streams.values()) {
      if (pending.stage === undefined) opening = true;
    }
    this.blocked = opening || this.streams.size >= MAX_ACTIVE;
    return !this.blocked;
  }

  private notify(): void {
    if (!this.blocked) return;
    this.blocked = false;
    void Promise.resolve().then(this.ready);
  }

  enable(ping: () => void, now: () => number = (): number => Date.now()): void {
    const clock: PaceClock = {
      now,
      after: (ms: number, wake: () => void): (() => void) => {
        const timer = setTimeout(wake, ms);
        return (): void => clearTimeout(timer);
      },
    };
    this.pace = new UploadPace(clock, ping);
  }

  private release(stream: number): HostUpload | undefined {
    const pending = this.streams.get(stream);
    if (!pending) return undefined;
    clearTimeout(pending.timer);
    this.streams.delete(stream);
    this.notify();
    return pending;
  }

  answered(request: number): void {
    for (const [stream, pending] of this.streams) {
      if (pending.request === request) this.release(stream);
    }
  }

  refused(stream: number, byHost: boolean = true): number | undefined {
    const pending = this.release(stream);
    if (pending) pending.refused = byHost;
    pending?.cut.abort();
    pending?.wake?.();
    return pending?.request;
  }

  cancel(request: number): void {
    for (const [stream, pending] of this.streams) {
      if (pending.request !== request || pending.stage === 'submitted') continue;
      this.refused(stream, false);
      if (pending.stage === 'open') void this.discard(stream);
      return;
    }
  }

  // A move may fail and leave this connection in use. Freeze unsent parts until
  // the welcome decides whether they should continue here or replay elsewhere.
  hold(): void {
    this.held = this.paced;
  }

  resume(): void {
    if (!this.held) return;
    this.held = false;
    for (const pending of this.streams.values()) pending.wake?.();
  }

  close(): void {
    this.blocked = false;
    this.held = false;
    this.pace?.close();
    this.pace = null;
    for (const pending of this.streams.values()) {
      clearTimeout(pending.timer);
      pending.cut.abort();
      pending.wake?.();
    }
    this.streams.clear();
  }

  private uploadActive(upload: HostUpload): boolean {
    const ended = this.failure();
    if (ended !== null) throw ended;
    return !upload.cut.signal.aborted;
  }

  async send(channel: EncryptedChannel, stream: number, request: UploadRequest,
    upload: Uint8Array, canSend?: ChannelSendCheck, gate?: UploadGate): Promise<void> {
    const pending: HostUpload = { request: request.id, cut: new CancelController() };
    this.streams.set(stream, pending);
    this.sending++;
    const pace = this.pace;
    const sendPart = (part: ChannelMessage, submit: boolean = false): Promise<void> => {
      if (!this.uploadActive(pending)) return Promise.resolve();
      if (gate && !gate.current()) throw new HostUploadError('Upload cancelled');
      if (this.held || gate?.paused()) {
        return new Promise<void>((resolve): void => {
          const off = gate?.watch((): void => pending.wake?.());
          pending.wake = (): void => {
            pending.wake = undefined;
            off?.();
            resolve();
          };
        }).then((): Promise<void> => sendPart(part, submit));
      }
      if (submit && request.submitId) pending.request = request.submitId();
      // A heartbeat may hold this part in the channel. Only retry before its first write.
      let deferred = false;
      let since = 0;
      const canWrite = (writing: boolean): boolean => {
        // A sealed byte frame has consumed its channel counter. The host ignores
        // in-flight bytes after a refusal. Never waive access or submission checks.
        const sealed = writing && part.kind === 'bytes' && pending.refused;
        if ((pending.cut.signal.aborted && !sealed) || (gate && !gate.current())) return false;
        if ((!writing && this.held) || gate?.paused()) {
          deferred = !writing;
          return false;
        }
        // A draft starts at stream.open. File and Bot changes remain staged until submission.
        if (!gate && canSend && !canSend(writing && (submit || request.draft))) return false;
        if (writing) {
          pending.stage = submit ? 'submitted' : 'open';
          if (pace && part.kind === 'bytes') since = pace.now();
        }
        return true;
      };
      return channel.send(part, { canSend: canWrite }).then((): void => {
        // FrameTransport awaits the native write itself and exposes no separate buffered count.
        if (pace && part.kind === 'bytes') pace.written(part.data.length, since);
      }).catch((error: Error): Promise<void> => {
        if (!this.uploadActive(pending)) return Promise.resolve();
        if (gate && !gate.current()) throw new HostUploadError('Upload cancelled');
        if (deferred) return sendPart(part, submit);
        throw error;
      });
    };
    try {
      await sendPart({ kind: 'json', value: { type: 'stream.open', stream, size: upload.length } });
      this.notify();
      for (let offset = 0; offset < upload.length;) {
        if (!this.uploadActive(pending)) return;
        if (gate && !gate.current()) throw new HostUploadError('Upload cancelled');
        const left = upload.length - offset;
        const size = pace ? await pace.acquire(left, pending.cut.signal) : Math.min(left, MAX_CHANNEL_BYTES);
        if (!this.uploadActive(pending) || size === 0) return;
        await sendPart({ kind: 'bytes', stream, data: upload.subarray(offset, offset + size) });
        offset += size;
      }
      if (!this.uploadActive(pending)) return;
      await sendPart({ kind: 'json', value: { type: 'stream.end', stream } });
      if (!this.uploadActive(pending)) return;
      await sendPart({ kind: 'json', value: request.message }, true);
      if (this.streams.get(stream) === pending) {
        // Release capacity only. A slow agent may answer much later.
        pending.timer = setTimeout((): void => { this.release(stream); }, REPLY_HOLD_MS);
      }
    } catch (error) {
      if (this.release(stream) && pending.stage !== undefined && this.failure() === null) await this.discard(stream);
      throw error;
    } finally {
      this.sending--;
    }
  }
}
