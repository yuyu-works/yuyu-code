// Match src/shared/remote-desktop-copies.ts. Only the reliable control stream owns sequence numbers.
import { utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import type { DesktopEvent } from './RemoteDesktopClient';
import type { RemoteDesktopInputEvent } from './RemoteDesktopInput';

export interface CopyClock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

interface InputCopy {
  n: number;
  after: number;
  event: RemoteDesktopInputEvent;
}

interface RecentInput {
  at: number;
  move: boolean;
  copy: InputCopy;
}

const LIMIT = 1000;
const BARRIERS = ['clipboard', 'clipboard.target', 'clipboard.cancel', 'input.releaseAll',
  'session.setMode', 'session.takeOver', 'session.selectDisplay', 'video.pause'];
const SHAPES = ['arrow', 'ibeam', 'pointingHand', 'crosshair', 'resizeHorizontal', 'resizeVertical'];

function encode(inputs: InputCopy[]): Uint8Array {
  let json = JSON.stringify(inputs);
  // As in wholeJson, replace escaped lone halves but skip an escaped backslash.
  if (json.includes('\\ud')) {
    json = json.replace(/\\(u[dD][89a-fA-F][0-9a-fA-F]{2}|[^])/g,
      (escape: string, kind: string): string => kind.length > 1 ? '\ufffd' : escape);
  }
  return utf8Encode(json);
}

export class InputCopies {
  private readonly clock: CopyClock;
  private readonly send: (data: Uint8Array) => void;
  private readonly buttons = new Set<string>();
  private timers: (() => void)[] = [];
  private recent: RecentInput[] = [];
  private n?: number;
  private after = 0;
  private open = false;

  constructor(clock: CopyClock, send: (data: Uint8Array) => void) {
    this.clock = clock;
    this.send = send;
  }

  setOpen(open: boolean): void {
    this.open = open;
    if (open) {
      if (this.n === undefined) this.n = 0;
    } else {
      this.repeat();
    }
  }

  /** Number before coalescing moves, even while the media line is reconnecting. */
  take(message: DesktopEvent): DesktopEvent {
    const type = message.type;
    if (typeof type !== 'string' || (type !== 'input' && !BARRIERS.includes(type))) return message;
    const event = type === 'input' ? message.event as RemoteDesktopInputEvent : undefined;
    if (type === 'input.releaseAll') this.buttons.clear();
    if (event?.kind === 'mouseButton') {
      if (event.action === 'down') this.buttons.add(event.button);
      if (event.action === 'up') this.buttons.delete(event.button);
    }
    if (this.n === undefined) return message;
    const n = ++this.n;
    const after = this.after;
    const move = event?.kind === 'mouseMove';
    // A copy must never overtake the unnumbered writes before this line opened.
    if (n === 1 || !move) this.after = n;
    if (event && n > 1 && this.open) {
      const at = this.clock.now();
      this.recent = this.recent.filter((r: RecentInput): boolean =>
        at - r.at < 100 && (!move || this.buttons.size > 0 || !r.move));
      const copy: InputCopy = { n, after, event };
      this.recent.push({ at, move, copy });
      if (this.recent.length > 8) this.recent.shift();
      this.repeat(this.packet());
    }
    const numbered: DesktopEvent = {};
    for (const key of Object.keys(message)) numbered[key] = message[key];
    numbered.n = n;
    return numbered;
  }

  private packet(): Uint8Array | undefined {
    while (this.recent.length > 0) {
      const data = encode(this.recent.map((r: RecentInput): InputCopy => r.copy));
      if (data.length <= LIMIT) return data;
      this.recent.shift();
    }
    return undefined;
  }

  private repeat(data?: Uint8Array): void {
    for (const stop of this.timers) stop();
    this.timers = [];
    if (!data) return;
    for (const delay of [20, 50, 100]) {
      this.timers.push(this.clock.after(delay, (): void => this.send(data)));
    }
    this.send(data);
  }
}

export class CursorGate {
  private latest = 0;
  private readonly images: string[] = [];

  image(id: string): void {
    if (this.images.includes(id)) return;
    this.images.push(id);
    if (this.images.length > 64) this.images.shift();
  }

  reliable(message: DesktopEvent): boolean {
    const n = message.n;
    if (n === undefined) return this.latest === 0;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= this.latest) return false;
    this.latest = n;
    return true;
  }

  copy(data: Uint8Array): DesktopEvent | null {
    if (data.length > LIMIT) return null;
    let state: DesktopEvent | null;
    try {
      const text = utf8Decode(data);
      state = JSON.parse(text.startsWith('\ufeff') ? text.slice(1) : text) as DesktopEvent | null;
    } catch {
      return null;
    }
    if (state?.type !== 'cursor.state' || state.n === undefined ||
      !Number.isFinite(state.x) || !Number.isFinite(state.y) || typeof state.visible !== 'boolean' ||
      typeof state.shape !== 'string' || !SHAPES.includes(state.shape) ||
      (state.image !== undefined && (typeof state.image !== 'string' || !this.images.includes(state.image)))) {
      return null;
    }
    return this.reliable(state) ? state : null;
  }
}
