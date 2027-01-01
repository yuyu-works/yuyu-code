import type {
  RemoteDesktopKeyInputEvent, RemoteDesktopModifier,
} from '../../../../../yuyu_kit/src/main/ets/index';

const REPEAT_EVERY = 70;

const REPEATING = ['Backspace', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'];

export function desktopKeyRepeats(code: string): boolean {
  return REPEATING.includes(code);
}

export class DesktopKeyRepeat {
  private timer = -1;

  start(send: (repeated: boolean) => void): void {
    this.stop();
    this.timer = setInterval((): void => send(true), REPEAT_EVERY);
    send(false);
  }

  stop(): void {
    if (this.timer !== -1) clearInterval(this.timer);
    this.timer = -1;
  }
}

// A field hears of one Backspace from an external keyboard twice, as a key and as text to delete. The deletion comes
// right before the key, or some milliseconds behind it while a word is being put together. The phone's keyboard only
// asks to delete, so either one may also come alone.
export class DesktopBackspace {
  private heard = '';
  private timer = -1;

  // Whether this is a press or a repeat of its own, not the other half of the last one.
  take(from: 'key' | 'delete'): boolean {
    const twice = this.heard !== '' && this.heard !== from;
    this.clear();
    if (twice) return false;
    this.heard = from;
    // Nothing tells when a deletion is over, while a key goes up.
    if (from === 'delete') this.timer = setTimeout((): void => this.clear(), 0);
    return true;
  }

  clear(): void {
    if (this.timer !== -1) clearTimeout(this.timer);
    this.timer = -1;
    this.heard = '';
  }
}

// On an external keyboard, Ctrl and Command both stand for the computer's own shortcut key, so that
// Ctrl+C and Command+C copy on every computer. Holding both sends both.
export function desktopKeyModifiers(held: RemoteDesktopModifier[], mac: boolean): RemoteDesktopModifier[] {
  if (held.includes('ctrl') && held.includes('meta')) return held;
  const own: RemoteDesktopModifier = mac ? 'meta' : 'ctrl';
  return held.map((key): RemoteDesktopModifier => key === 'ctrl' || key === 'meta' ? own : key);
}

export class DesktopKeyboardMap {
  private readonly sent = new Map<string, string>();

  apply(event: RemoteDesktopKeyInputEvent, mac: boolean): RemoteDesktopKeyInputEvent {
    const modifiers = desktopKeyModifiers(event.modifiers ?? [], mac);
    return { kind: 'key', code: this.code(event, mac), action: event.action, modifiers };
  }

  clear(): void {
    this.sent.clear();
  }

  // A key goes up as the key that went down, even when the other one was pressed in between.
  private code(event: RemoteDesktopKeyInputEvent, mac: boolean): string {
    const code = event.code;
    const key = /^(Control|Meta)(Left|Right)$/.exec(code);
    if (!key) return code;
    let target = this.sent.get(code);
    if (target === undefined) {
      const both = Array.from(this.sent.keys()).some(other => !other.startsWith(key[1]));
      target = (mac !== both ? 'Meta' : 'Control') + key[2];
    }
    if (event.action === 'down') this.sent.set(code, target);
    else this.sent.delete(code);
    return target;
  }
}
