import type {
  RemoteDesktopMuteState, RemoteDesktopMuteStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';

export type DesktopMuteNotice = 'local' | 'unsupported' | 'denied';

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
  private unsupported = false;
  private lastState: RemoteDesktopMuteState = 'off';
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

  load(saved: boolean): void {
    this.saved = saved;
  }

  clearPending(): void {
    this.pendingTarget = undefined;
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
    const hadControl = this.control;
    this.listening = context.listening;
    this.control = context.control;
    this.capable = context.capable;
    const nowVisible = this.visible;
    if (!nowVisible) {
      if (wasVisible || (hadControl && !this.control) || !this.capable) {
        this.requested = false;
        this.pendingTarget = undefined;
        this.autoSent = false;
        this.deniedShown = false;
      }
      return this.step();
    }
    if (!wasVisible && this.saved && !this.requested && this.pendingTarget === undefined && !this.autoSent) {
      this.autoSent = true;
      this.pendingTarget = true;
      this.deniedShown = false;
      return this.step(true);
    }
    return this.step();
  }

  toggle(): DesktopMuteStep {
    if (!this.visible || this.pendingTarget !== undefined) return this.step();
    const next = !this.requested;
    this.pendingTarget = next;
    this.autoSent = true;
    this.deniedShown = false;
    let save: boolean | undefined;
    if (!next && this.saved) {
      this.saved = false;
      save = false;
    }
    return this.step(next, undefined, save);
  }

  receive(status: RemoteDesktopMuteStatus): DesktopMuteStep {
    if (!this.capable || !this.listening) return this.step();
    const prevState = this.lastState;
    const wasPendingOn = this.pendingTarget === true;
    const affected = this.requested || wasPendingOn || (this.visible && this.saved);
    this.lastState = status.state === 'local' && status.requested ? 'on' : status.state;
    this.requested = status.requested;

    if (status.state === 'unsupported') {
      const first = !this.unsupported;
      this.unsupported = true;
      this.pendingTarget = undefined;
      this.deniedShown = false;
      return this.step(undefined, first && affected ? 'unsupported' : undefined);
    }

    if (status.denied) {
      const first = !this.deniedShown;
      this.deniedShown = true;
      this.pendingTarget = undefined;
      return this.step(undefined, first ? 'denied' : undefined);
    }

    this.deniedShown = false;

    if (status.state === 'local' && !status.requested) {
      this.pendingTarget = undefined;
      if (!affected) return this.step();
      let save: boolean | undefined;
      if (this.saved) {
        this.saved = false;
        save = false;
      }
      return this.step(undefined, prevState !== 'local' || wasPendingOn ? 'local' : undefined, save);
    }

    let save: boolean | undefined;
    if (this.pendingTarget !== undefined && status.requested === this.pendingTarget) {
      const confirmed = this.pendingTarget;
      this.pendingTarget = undefined;
      if (confirmed && !this.saved) {
        this.saved = true;
        save = true;
      }
    }
    return this.step(undefined, undefined, save);
  }
}
