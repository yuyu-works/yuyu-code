import type {
  DesktopAudioError, RemoteDesktopAudioPacket, RemoteDesktopBinarySession,
} from '../../../../../yuyu_kit/src/main/ets/index';

export interface DesktopAudioEvents {
  unplug(): void;
  interrupt(paused: boolean): void;
  failed(): void;
}

export interface DesktopAudioPlayer {
  suspend?(held: boolean): void;
  start(): void;
  packet(packet: RemoteDesktopAudioPacket, receivedMs: number, done: () => void): void;
  pause(): Promise<void>;
  close(): void;
}

export interface DesktopAudioOutput {
  supported(): boolean;
  watchScreen?(sync: () => void): () => void;
  screenBlocked?(): boolean;
  visibilityChanged?(): void;
  load(hostId: string): boolean;
  save(hostId: string, enabled: boolean): void;
  notice(code: DesktopAudioError): void;
  create(events: DesktopAudioEvents): DesktopAudioPlayer;
}

// Only the full desktop page supplies a player. Its choice survives a
// connection, while a player, its callbacks and any retry belong to one viewer.
export class DesktopListening {
  private readonly session: RemoteDesktopBinarySession;
  private readonly output: DesktopAudioOutput;
  private readonly hostId: string;
  private readonly now: () => number;
  private readonly publish: () => void;
  private player?: DesktopAudioPlayer;
  private retry?: ReturnType<typeof setTimeout>;
  private retried = false;
  private wanted = false;
  private suspended = false;
  private silencing?: Promise<void>;
  private interrupted = false;
  private unwatchScreen?: () => void;
  private receiving = false;
  private generation = 0;

  constructor(session: RemoteDesktopBinarySession, output: DesktopAudioOutput, hostId: string,
    now: () => number, publish: () => void) {
    this.session = session;
    this.output = output;
    this.hostId = hostId;
    this.now = now;
    this.publish = publish;
  }

  get listening(): boolean { return this.wanted; }

  restore(): void {
    try { this.wanted = this.output.load(this.hostId); } catch { return; }
    this.sync();
  }

  toggle(): void {
    if (this.wanted) this.close();
    else {
      this.wanted = true;
      this.retried = false;
      this.sync();
    }
    this.output.save(this.hostId, this.wanted);
    this.publish();
  }

  suspend(active: boolean): Promise<void> | undefined {
    this.suspended = active;
    this.sync();
    return this.silencing;
  }

  private sync(): void {
    if (!this.wanted || this.retry !== undefined || !this.session.canListen) return;
    if (!this.unwatchScreen && this.output.watchScreen) {
      try { this.unwatchScreen = this.output.watchScreen(() => this.sync()); }
      catch { this.ended('audio_failed'); return; }
    }
    // A silent local probe can be running even when the audio lane is closed.
    const held = this.suspended || !!this.output.screenBlocked?.();
    this.player?.suspend?.(held);
    if (held || this.interrupted) {
      if (this.receiving) {
        this.receiving = false;
        this.session.listen();
        this.silencing = this.player?.pause();
      }
      return;
    }
    if (this.receiving) return;
    this.silencing = undefined;
    // Constructing a player can fail before the stream even opens.
    this.receiving = true;
    try {
      if (!this.player) {
        const id = ++this.generation;
        this.player = this.output.create({
          unplug: () => { if (id === this.generation) this.toggle(); },
          interrupt: paused => {
            if (id !== this.generation) return;
            this.interrupted = paused;
            this.sync();
          },
          failed: () => { if (id === this.generation) this.playbackFailed(); },
        });
      }
      const player = this.player;
      this.session.listen({
        opened: () => {
          try { player.start(); } catch { this.playbackFailed(); }
        },
        nowMs: this.now,
        packet: (packet, done, receivedMs) => {
          try { player.packet(packet, receivedMs, done); } catch { this.playbackFailed(); }
        },
        ended: code => this.ended(code),
      });
    } catch {
      this.playbackFailed();
    }
  }

  private playbackFailed(): void {
    if ((this.receiving || this.interrupted) && !this.suspended && !this.output.screenBlocked?.()) {
      this.ended('audio_failed');
    }
  }

  private ended(code?: DesktopAudioError): void {
    if (!this.wanted || !this.session.canListen) return;
    this.release();
    if (code === 'audio_failed' && !this.retried) {
      this.retried = true;
      this.retry = setTimeout(() => {
        this.retry = undefined;
        this.sync();
      }, 1000);
      return;
    }
    this.stopWatching();
    this.publish();
    // A clean end changes this viewer only. The next viewer restores the user's choice.
    if (!code) return;
    this.output.save(this.hostId, false);
    this.output.notice(code);
  }

  private release(): void {
    this.generation++;
    this.receiving = false;
    this.interrupted = false;
    this.session.listen();
    this.player?.close();
    this.player = undefined;
  }

  private stopWatching(): void {
    this.wanted = false;
    this.unwatchScreen?.();
    this.unwatchScreen = undefined;
  }

  close(): void {
    this.stopWatching();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.release();
  }
}
