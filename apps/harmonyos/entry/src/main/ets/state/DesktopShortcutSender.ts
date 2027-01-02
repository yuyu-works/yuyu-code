import { RemoteDesktopKeyTracker } from '../../../../../yuyu_kit/src/main/ets/index';
import type { RemoteDesktopKeyInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';

// Tracks one in-flight shortcut chord so a release, surface swap or display switch
// stops remaining transitions and lets go of any modifier already sent.
export class DesktopShortcutSender {
  private held?: RemoteDesktopKeyTracker;

  get active(): boolean {
    return this.held !== undefined;
  }

  clear(): void {
    this.held = undefined;
  }

  releaseAll(send: (event: RemoteDesktopKeyInputEvent) => void): void {
    const held = this.held;
    this.held = undefined;
    if (!held) return;
    for (const up of held.releaseAll()) send(up);
  }

  async write(
    events: RemoteDesktopKeyInputEvent[],
    canSend: () => boolean,
    writeInput: (event: RemoteDesktopKeyInputEvent) => Promise<boolean>,
    onFailed: () => void,
  ): Promise<void> {
    if (!canSend()) return;
    const held = new RemoteDesktopKeyTracker();
    this.held = held;
    for (const event of events) {
      if (this.held !== held) return;
      held.recordEvent(event);
      if (!canSend() || !await writeInput(event)) {
        if (this.held === held) onFailed();
        return;
      }
    }
    if (this.held === held) this.held = undefined;
  }
}
