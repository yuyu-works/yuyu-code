import type { RemoteDesktopMuteStatus } from '../../../../../yuyu_kit/src/main/ets/index';

export type DesktopMuteNotice = 'local' | 'unsupported' | 'denied' | 'timeout';

export interface DesktopMuteContext {
  listening: boolean;
  control: boolean;
  capable: boolean;
}

export interface DesktopMuteStep {
  visible: boolean;
  active: boolean;
  pending: boolean;
  send?: boolean;
  notice?: DesktopMuteNotice;
  save?: boolean;
}

// Pure per-connection coordinator for muting the remote computer's speakers.
// Lit state follows the host's requested flag alone, never the shared output state.
export class DesktopMuteThere {
  private listening = false;
  private control = false;
  private capable = false;
  private saved: boolean;
  private requested = false;
  private pendingTarget?: boolean;
  private pendingManual = false;
  private wantedOff = false;
  private unsupported = false;
  private deniedShown = false;
  private autoSent = false;

  constructor(saved = false) {
    this.saved = saved;
  }

  get visible(): boolean {
    return this.listening && this.control && this.capable && !this.unsupported;
  }

  get active(): boolean {
    return this.visible && this.requested;
  }

  get pending(): boolean {
    return this.pendingTarget !== undefined;
  }

  get remembered(): boolean {
    return this.saved;
  }

  get turnedOff(): boolean {
    return this.wantedOff;
  }

  load(saved: boolean, turnedOff?: boolean): void {
    this.saved = saved;
    if (turnedOff !== undefined) this.wantedOff = turnedOff;
  }

  clearPending(): void {
    this.pendingTarget = undefined;
    this.pendingManual = false;
  }

  timeout(): DesktopMuteStep {
    if (this.pendingTarget === undefined) return this.step();
    const manual = this.pendingManual;
    this.pendingTarget = undefined;
    this.pendingManual = false;
    return this.step(undefined, manual && this.visible ? 'timeout' : undefined);
  }

  private step(send?: boolean, notice?: DesktopMuteNotice, save?: boolean): DesktopMuteStep {
    const out: DesktopMuteStep = {
      visible: this.visible,
      active: this.active,
      pending: this.pending,
    };
    if (send !== undefined) out.send = send;
    if (notice !== undefined) out.notice = notice;
    if (save !== undefined) out.save = save;
    return out;
  }

  sync(context: DesktopMuteContext): DesktopMuteStep {
    const wasVisible = this.visible;
    const wasListening = this.listening;
    const hadControl = this.control;
    this.listening = context.listening;
    this.control = context.control;
    this.capable = context.capable;
    const nowVisible = this.visible;
    if (!nowVisible) {
      if (wasVisible || (wasListening && !this.listening) || (hadControl && !this.control) || !this.capable) {
        this.requested = false;
        this.pendingTarget = undefined;
        this.pendingManual = false;
        this.autoSent = false;
        this.deniedShown = false;
      }
      return this.step();
    }
    if (!wasVisible && this.saved && !this.wantedOff && !this.requested &&
      this.pendingTarget === undefined && !this.autoSent) {
      this.autoSent = true;
      this.pendingTarget = true;
      this.pendingManual = false;
      this.deniedShown = false;
      return this.step(true);
    }
    return this.step();
  }

  toggle(): DesktopMuteStep {
    if (!this.visible || this.pendingTarget !== undefined) return this.step();
    const next = !this.requested;
    this.pendingTarget = next;
    this.pendingManual = true;
    this.wantedOff = !next;
    this.autoSent = true;
    this.deniedShown = false;
    return this.step(next);
  }

  receive(status: RemoteDesktopMuteStatus): DesktopMuteStep {
    if (!this.capable) return this.step();
    if (!this.listening) {
      if (this.wantedOff && status.state !== 'unsupported' && !status.denied && !status.requested) {
        this.wantedOff = false;
        if (this.saved) {
          this.saved = false;
          return this.step(undefined, undefined, false);
        }
      }
      return this.step();
    }
    const wasRequested = this.requested;
    const affected = wasRequested || this.pendingTarget === true || (this.visible && this.saved);

    if (status.state === 'unsupported') {
      const first = !this.unsupported;
      this.requested = status.requested;
      this.unsupported = true;
      this.pendingTarget = undefined;
      this.pendingManual = false;
      this.deniedShown = false;
      return this.step(undefined, first && affected ? 'unsupported' : undefined);
    }

    if (status.denied) {
      const first = !this.deniedShown;
      this.requested = status.requested;
      this.deniedShown = true;
      this.pendingTarget = undefined;
      this.pendingManual = false;
      return this.step(undefined, first ? 'denied' : undefined);
    }

    this.deniedShown = false;

    if (status.state === 'local' && !status.requested) {
      this.requested = false;
      if (!wasRequested) {
        let save: boolean | undefined;
        if (this.wantedOff) {
          this.wantedOff = false;
          if (this.saved) {
            this.saved = false;
            save = false;
          }
        }
        if (this.pendingTarget === false) {
          this.pendingTarget = undefined;
          this.pendingManual = false;
        }
        return this.step(undefined, undefined, save);
      }
      this.pendingTarget = undefined;
      this.pendingManual = false;
      this.wantedOff = false;
      let save: boolean | undefined;
      if (this.saved) {
        this.saved = false;
        save = false;
      }
      return this.step(undefined, 'local', save);
    }

    this.requested = this.control ? status.requested : false;

    let save: boolean | undefined;
    if (this.pendingTarget !== undefined && status.requested === this.pendingTarget) {
      const confirmed = this.pendingTarget;
      this.pendingTarget = undefined;
      this.pendingManual = false;
      if (!confirmed) this.wantedOff = false;
      if (confirmed !== this.saved) {
        this.saved = confirmed;
        save = confirmed;
      }
    } else if (this.wantedOff && !status.requested) {
      this.wantedOff = false;
      if (this.saved) {
        this.saved = false;
        save = false;
      }
    }
    return this.step(undefined, undefined, save);
  }
}
