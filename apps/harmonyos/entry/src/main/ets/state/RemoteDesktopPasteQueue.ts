import { sanitizeRemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { RemoteDesktopInputEvent, RemoteDesktopKeyInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopPaste, DesktopPasteReader } from './RemoteDesktopViewer';

const MAX_WAITING = 128;
const READ_TIMEOUT_MS = 10_000;
// Per axis, as accepted by sanitizeRemoteDesktopInputEvent.
const MAX_DELTA = 10_000;

interface WaitingPaste {
  kind: 'paste';
  platform: string;
  held: Promise<DesktopPaste | undefined> | DesktopPaste | undefined;
  order: number;
  target: number;
  revision: number;
}

interface WaitingShortcut {
  kind: 'shortcut';
  events: RemoteDesktopKeyInputEvent[];
}

type WaitingInput = RemoteDesktopInputEvent | WaitingPaste | WaitingShortcut;
type Press = Extract<RemoteDesktopInputEvent, { kind: 'key' | 'mouseButton' }>;

function pressId(event: Press): string {
  return event.kind === 'key' ? 'key:' + event.code : event.button;
}

function delta(total: number): number {
  return Math.max(-MAX_DELTA, Math.min(MAX_DELTA, total));
}

// A paste and the input that follows it share one order, even across a second tap.
export class RemoteDesktopPasteQueue {
  private waiting: WaitingInput[] = [];
  private extraKeys = 0;
  private readonly reads = new Set<() => void>();
  // Each unsent down reserves a slot for its up, even if other input fills the queue.
  private readonly downs = new Map<string, RemoteDesktopInputEvent>();
  private readonly onDrop?: () => void;
  private notifiedDrop = false;

  constructor(onDrop?: () => void) {
    this.onDrop = onDrop;
  }

  private room(): number {
    return MAX_WAITING - this.waiting.length - this.downs.size - this.extraKeys;
  }

  private reportDrop(): void {
    if (this.notifiedDrop) return;
    this.notifiedDrop = true;
    this.onDrop?.();
  }

  paste(platform: string, share: boolean, read: DesktopPasteReader, failed: () => void,
    order: number, target: number, revision: number): void {
    if (this.room() < 1) {
      this.reportDrop();
      return;
    }
    // Every gesture has its own short-lived system grant, even for the same copy.
    const held = new Promise<DesktopPaste | undefined>(resolve => {
      const cancel = (): void => finish(undefined);
      const finish = (data?: DesktopPaste, failure = false): void => {
        if (!this.reads.delete(cancel)) return;
        clearTimeout(timer);
        resolve(data && !share ? (data.notice ? { text: '', shareable: false, notice: data.notice } : { text: data.text, shareable: false }) : data);
        if (failure) failed();
      };
      const fail = (): void => finish(undefined, true);
      const timer = setTimeout(fail, READ_TIMEOUT_MS);
      this.reads.add(cancel);
      try {
        read(() => this.reads.has(cancel)).then(data => finish(data), fail);
      } catch {
        fail();
      }
    });
    const item: WaitingPaste = { kind: 'paste', platform, held, order, target, revision };
    void held.then(data => { item.held = data; });
    this.waiting.push(item);
  }

  // The entire chord is one queue item but each transition costs a slot.
  shortcut(events: RemoteDesktopKeyInputEvent[]): void {
    if (!events.length) return;
    if (this.room() < events.length) {
      this.reportDrop();
      return;
    }
    this.waiting.push({ kind: 'shortcut', events: events.slice() });
    this.extraKeys += events.length - 1;
  }

  input(value: RemoteDesktopInputEvent): void {
    const event = sanitizeRemoteDesktopInputEvent(value);
    if (!event) return;
    const last = this.waiting[this.waiting.length - 1];
    if (event.kind === 'mouseMove' && last?.kind === 'mouseMove') {
      this.waiting[this.waiting.length - 1] = event;
      return;
    }
    if (event.kind === 'mouseMoveRel' && last?.kind === 'mouseMoveRel') {
      last.dx += event.dx;
      last.dy += event.dy;
      return;
    }
    if (event.kind === 'wheel' && last?.kind === 'wheel') {
      last.deltaX += event.deltaX;
      last.deltaY += event.deltaY;
      last.x = event.x;
      last.y = event.y;
      return;
    }
    if (event.kind === 'key' || event.kind === 'mouseButton') {
      const id = pressId(event);
      if (event.action === 'up') {
        if (!this.downs.delete(id)) return;
      } else if (event.action === 'down') {
        if (this.room() < (this.downs.has(id) ? 1 : 2)) {
          this.reportDrop();
          return;
        }
        this.downs.set(id, event);
      }
    }
    if (this.room() > 0) this.waiting.push(event);
    else this.reportDrop();
  }

  next(): WaitingInput | undefined {
    const first = this.waiting[0];
    if (!first) return undefined;
    // Leave any excess at the front, ahead of the click or key that followed the motion.
    if (first.kind === 'mouseMoveRel') {
      const dx = delta(first.dx);
      const dy = delta(first.dy);
      if (dx !== first.dx || dy !== first.dy) {
        first.dx -= dx;
        first.dy -= dy;
        return { kind: 'mouseMoveRel', dx, dy };
      }
    } else if (first.kind === 'wheel') {
      const deltaX = delta(first.deltaX);
      const deltaY = delta(first.deltaY);
      if (deltaX !== first.deltaX || deltaY !== first.deltaY) {
        first.deltaX -= deltaX;
        first.deltaY -= deltaY;
        return { kind: 'wheel', deltaX, deltaY, x: first.x, y: first.y };
      }
    } else if (first.kind === 'shortcut') {
      this.extraKeys -= first.events.length - 1;
    } else if (first.kind === 'key' || first.kind === 'mouseButton') {
      const id = pressId(first);
      if (this.downs.get(id) === first) this.downs.delete(id);
    }
    return this.waiting.shift();
  }

  dropShortcuts(): void {
    this.waiting = this.waiting.filter(event => event.kind !== 'shortcut');
    this.extraKeys = 0;
  }

  release(only?: Press): void {
    if (only === undefined) this.dropShortcuts();
    const selected = only && pressId(only);
    if (selected !== undefined && !this.downs.has(selected)) return;
    // Only the unpaired downs (including repeats) after the last up are held.
    for (let i = this.waiting.length - 1; i >= 0 && this.downs.size; i--) {
      const event = this.waiting[i];
      if (event.kind !== 'key' && event.kind !== 'mouseButton') continue;
      const id = pressId(event);
      if (selected !== undefined && id !== selected) continue;
      if (event.action === 'up') this.downs.delete(id);
      if (event.action === 'down' && this.downs.has(id)) this.waiting.splice(i, 1);
    }
    if (selected === undefined) this.downs.clear();
    else this.downs.delete(selected);
  }

  clear(): void {
    this.reads.forEach(cancel => cancel());
    this.downs.clear();
    this.extraKeys = 0;
    this.waiting = [];
    this.notifiedDrop = false;
  }
}
