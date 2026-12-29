// Main-connection variant of src/shared/remote/relay-pace.ts. Older relays queue a
// whole message per sender, so both the rate and the padded frame size matter.
import type { CancelSignal } from '../transport/Transport';
import { MAX_CHANNEL_BYTES } from './Channel';

export interface PaceClock {
  now(): number;
  after(ms: number, wake: () => void): () => void;
}

const START_PACE = 128; // bytes per millisecond
const LATE_MS = 60;
const LATE_FOR_MS = 300;
const MEMORY_MS = 8000;
const CATCH_UP_MS = 30;
const PIECE_MS = 70;
const MIN_PIECE = 2048;
const MAX_PIECE = 65536;
const MAX_GROWTH = 10;
const IDLE_MS = 60000;
const WRITE_SAMPLE_BYTES = 256 * 1024;

interface Ping {
  at: number;
  sent: number;
  busyFrom: number;
}

interface Answer {
  ping: Ping;
  at: number;
  took: number;
  jump: number;
}

export class RelayPace {
  private readonly clock: PaceClock;
  private readonly ping: () => void;
  private pace = START_PACE;
  private growth = MAX_GROWTH;
  private grewAt = 0;
  private held = false;
  private nextAt = -Infinity;
  private sent = 0;
  private busyFrom = -Infinity;
  private readonly pings: Ping[] = [];
  private pingedAt = -Infinity;
  private pingedAfter = 0;
  private answers: Answer[] = [];
  private usual = Infinity;
  private slack = LATE_MS;
  private quickest = Infinity;
  private lateFrom: number | null = null;
  private changedAt = -Infinity;
  private everFell = false;
  private falling = false;
  private turns: Promise<void> = Promise.resolve();
  private wake: (() => void) | null = null;
  private closed = false;

  constructor(clock: PaceClock, ping: () => void) {
    this.clock = clock;
    this.ping = ping;
  }

  acquire(bytes: number, signal: CancelSignal): Promise<number> {
    const turn = this.turns.then(async (): Promise<number> => {
      this.lookForBreak();
      await this.turn(signal);
      if (this.closed || signal.aborted) return 0;
      const piece = this.piece(bytes, this.quickest === Infinity ? START_PACE : this.pace);
      this.nextAt = Math.max(this.nextAt, this.clock.now() - CATCH_UP_MS) + piece / this.pace;
      const closely = !this.everFell || this.falling || this.lateFrom !== null;
      const waited = this.clock.now() - this.pingedAt;
      if (waited >= (closely ? 50 : 100) &&
        (this.sent - this.pingedAfter >= (closely ? 8192 : 16384) || waited > 1000)) this.ping();
      this.sent += piece;
      return piece;
    });
    this.turns = turn.then((): void => {}, (): void => {});
    return turn;
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  pinged(): void {
    this.lookForBreak();
    this.pingedAt = this.clock.now();
    this.pingedAfter = this.sent;
    this.pings.push({ at: this.pingedAt, sent: this.sent, busyFrom: this.busyFrom });
  }

  answered(): void {
    if (this.closed) return;
    const ping = this.pings.shift();
    if (!ping) return;
    const now = this.clock.now();
    const took = now - ping.at;
    const last = this.answers[this.answers.length - 1];
    this.answers = this.answers.filter((answer: Answer): boolean => answer.at >= now - MEMORY_MS);
    this.answers.push({
      ping, at: now, took, jump: last ? took - last.took - (ping.at - last.ping.at) / 2 : 0,
    });
    let jump = 0;
    this.usual = Infinity;
    for (const answer of this.answers) {
      this.usual = Math.min(this.usual, answer.took);
      jump = Math.max(jump, answer.jump);
    }
    this.slack = LATE_MS + Math.min(LATE_MS, jump);
    this.quickest = Math.min(this.quickest, took);
    if (took > this.usual + this.slack) return this.late(ping);
    this.lateFrom = null;
    if (ping.at < this.changedAt) return;
    this.falling = false;
    if (took > this.usual + this.slack / 2) return;
    if (this.held) this.grow(Math.min(1000, now - this.grewAt));
    this.held = false;
    this.grewAt = now;
    if (!this.everFell) this.changedAt = now;
  }

  private async turn(signal: CancelSignal): Promise<void> {
    let busy = false;
    while (!this.closed && !signal.aborted) {
      // A late timer held up replies too. Wait for them before judging the line.
      if (!busy) {
        const at = this.clock.now();
        for (const ping of this.pings) {
          if (at - ping.at <= this.usual + this.slack) break;
          this.late(ping);
        }
      }
      const now = this.clock.now();
      const oldest = this.pings[0];
      const queued = this.falling && oldest !== undefined && oldest.at < this.changedAt &&
        now - oldest.at > this.usual + this.slack;
      const wait = queued ? 20 : this.nextAt - now;
      if (wait <= 0) return;
      this.held = true;
      const ms = Math.ceil(Math.min(wait, 100));
      await new Promise<void>((resolve): void => {
        const wake = (): void => {
          cancel();
          off();
          this.wake = null;
          resolve();
        };
        const cancel = this.clock.after(ms, wake);
        const off = signal.onCancel(wake);
        this.wake = wake;
      });
      busy = this.clock.now() - now - ms > CATCH_UP_MS;
    }
  }

  private piece(left: number, pace: number): number {
    const most = Math.min(MAX_PIECE, Math.max(MIN_PIECE, pace * PIECE_MS));
    let size = 2 ** Math.floor(Math.log2(most));
    while (size > MIN_PIECE && left <= 0.75 * size) size /= 2;
    // Three bytes of channel header and four of stream ID precede the payload.
    return Math.min(left, MAX_CHANNEL_BYTES, size - 7);
  }

  private lookForBreak(): void {
    const now = this.clock.now();
    if (now - this.nextAt > CATCH_UP_MS) this.busyFrom = now;
  }

  private grow(ms: number): void {
    this.pace += Math.min(this.pace, (4 + this.pace * this.growth) * (ms / 1000));
    this.growth = Math.min(MAX_GROWTH, this.growth * 2 ** (ms / 500));
    // Recompute the wait for a piece admitted at the slower rate.
    this.nextAt = Math.min(this.nextAt, this.clock.now() + Math.max(PIECE_MS, MIN_PIECE / this.pace));
  }

  private late(ping: Ping): void {
    if (ping.at < this.changedAt) return;
    if (this.lateFrom === null) this.lateFrom = ping.at;
    if (ping.at - this.lateFrom < LATE_FOR_MS) return;
    const now = this.clock.now();
    const through = this.gotThrough(now);
    if (through === null) {
      if (this.pace <= START_PACE) return;
      this.pace = START_PACE;
      this.changedAt = now;
      this.lateFrom = null;
      return;
    }
    const last = this.answers[this.answers.length - 1];
    const queued = (this.sent - last.ping.sent) / through - (now - last.at) - this.quickest;
    this.nextAt = Math.max(this.nextAt, now + Math.min(2000, Math.max(0, queued)));
    this.fall(through, now);
  }

  drained(bytes: number, since: number): void {
    const now = this.clock.now();
    if (this.closed || since < this.changedAt || now - since < LATE_FOR_MS) return;
    const through = bytes / (now - since);
    if (through >= this.pace) return;
    this.nextAt = now;
    this.fall(through, now);
  }

  private fall(through: number, now: number): void {
    this.pace = through * 0.9;
    this.growth = Math.max(0.05, this.growth / 64);
    this.grewAt = now;
    this.changedAt = this.nextAt;
    this.busyFrom = this.nextAt;
    this.lateFrom = null;
    this.everFell = true;
    this.falling = true;
  }

  // Across a gap, a low measured speed only says how little there was to send.
  private gotThrough(now: number): number | null {
    let best = 0;
    for (const answer of this.answers) {
      if (answer.at < now - 1500) continue;
      for (let i = this.answers.length - 1; i >= 0; i--) {
        const from = this.answers[i];
        const elapsed = answer.at - from.at;
        if (elapsed < 500) continue;
        const speed = (answer.ping.sent - from.ping.sent) / elapsed;
        if (speed > START_PACE || from.ping.at >= answer.ping.busyFrom) best = Math.max(best, speed);
        break;
      }
    }
    return best ? Math.min(this.pace, best) : null;
  }
}

// A new pace has its own ping history, even when the socket is reused.
export class UploadPace {
  private readonly clock: PaceClock;
  private readonly ping: () => void;
  private current: RelayPace | null = null;
  private cancelIdle?: () => void;
  private waiting = 0;
  private writeBytes = 0;
  private writeStart = 0;
  private writeEnd = 0;

  constructor(clock: PaceClock, ping: () => void) {
    this.clock = clock;
    this.ping = ping;
  }

  pinged(): RelayPace | null {
    this.current?.pinged();
    return this.current;
  }

  async acquire(bytes: number, signal: CancelSignal): Promise<number> {
    if (this.current === null) this.current = new RelayPace(this.clock, this.ping);
    const pace = this.current;
    this.waiting++;
    try {
      const size = await pace.acquire(bytes, signal);
      if (this.current !== pace || signal.aborted) return 0;
      this.cancelIdle?.();
      this.cancelIdle = this.clock.after(IDLE_MS, (): void => {
        this.cancelIdle = undefined;
        if (!this.waiting) this.close();
      });
      return size;
    } finally {
      this.waiting--;
      if (!this.waiting && !this.cancelIdle && this.current === pace) this.close();
    }
  }

  now(): number { return this.clock.now(); }

  // Only a sustained run of native writes is comparable to draining a full buffer.
  // A slow final byte or a pause between files says nothing about throughput.
  written(bytes: number, since: number): void {
    if (this.writeBytes === 0 || since - this.writeEnd > CATCH_UP_MS) {
      this.writeStart = since;
      this.writeBytes = 0;
    }
    this.writeEnd = this.clock.now();
    this.writeBytes += bytes;
    if (this.writeBytes >= WRITE_SAMPLE_BYTES) {
      this.current?.drained(this.writeBytes, this.writeStart);
      this.writeBytes = 0;
    }
  }

  close(): void {
    this.writeBytes = 0;
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    this.current?.close();
    this.current = null;
  }
}
